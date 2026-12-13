import { db } from '../database/db';
import type { Chapter } from '../types';
import type {
  AICandidate,
  CanonFact,
  CharacterKnowledge,
  CharacterState,
  DocumentVersion,
  ID,
  MemorySource,
  PlotThread,
  ProposedRecordType,
  Relationship,
  StoryEvent,
} from '../v2-types';
import { computeParagraphDiff, type ParagraphDiffEntry } from '../utils/text-diff';
import { splitParagraphs } from './memory-service';
import { taskRunner, type MemoryExtractInput, type TaskRunResult } from './task-runner';
import { versionService } from './version-service';

export type ChapterMemorySyncStatus = 'never' | 'synced' | 'modified';

export interface AffectedMemoryItem {
  recordType: ProposedRecordType;
  recordId: string;
  summary: string;
  quotedText: string;
  paragraphIndex: number;
}

export interface MemoryExtractDiffContext {
  previousVersionId: string;
  addedParagraphIndices: number[];
  removedExcerpts: string[];
  affectedMemories: Array<{
    recordType: string;
    recordId: string;
    summary: string;
    quotedText: string;
  }>;
}

export interface ChapterMemoryDiffInfo {
  chapterId: string;
  chapterNumber: number;
  chapterTitle: string;
  volumeId: string;
  wordCount: number;
  chapterStatus: 'planned' | 'draft' | 'complete';
  syncStatus: ChapterMemorySyncStatus;
  lastExtractedAt?: number;
  lastExtractedVersionId?: string;
  lastCandidateId?: string;
  addedParagraphs: number;
  removedParagraphs: number;
  diffEntries: ParagraphDiffEntry[];
  addedParagraphIndices: number[];
  removedExcerpts: string[];
  affectedMemories: AffectedMemoryItem[];
}

export interface SingleChapterExtractResult {
  chapterId: string;
  chapterTitle: string;
  skipped: boolean;
  skipReason?: 'empty' | 'synced';
  modeUsed: 'full' | 'incremental';
  candidateId?: string;
  proposalCount: number;
  warnings: string[];
  diffSummary?: {
    addedParagraphs: number;
    removedParagraphs: number;
    affectedCount: number;
  };
}

export interface BatchExtractProgress {
  current: number;
  total: number;
  chapterId: string;
  chapterTitle: string;
  processedCount: number;
  skippedCount: number;
  failedCount: number;
  totalProposals: number;
}

export interface BatchExtractSummary {
  processedChapters: number;
  skippedChapters: number;
  failedChapters: number;
  createdCandidateIds: string[];
  totalProposals: number;
  warnings: string[];
}

interface BaselineEntry {
  candidate: AICandidate;
  version: DocumentVersion;
}

interface DiffMetrics {
  diffEntries: ParagraphDiffEntry[];
  addedParagraphs: number;
  removedParagraphs: number;
  addedParagraphIndices: number[];
  removedExcerpts: string[];
}

export function computeMemoryDiffMetrics(previousContent: string, currentContent: string): DiffMetrics {
  if (previousContent === currentContent) {
    return {
      diffEntries: [],
      addedParagraphs: 0,
      removedParagraphs: 0,
      addedParagraphIndices: [],
      removedExcerpts: [],
    };
  }
  const diffEntries = computeParagraphDiff(previousContent, currentContent);
  const currentParagraphs = splitParagraphs(currentContent);
  let cursor = 0;
  let addedParagraphs = 0;
  let removedParagraphs = 0;
  const addedParagraphIndices: number[] = [];
  const removedExcerpts: string[] = [];

  for (const entry of diffEntries) {
    const trimmed = entry.text.trim();
    if (!trimmed) continue;
    if (entry.kind === 'removed') {
      removedParagraphs += 1;
      removedExcerpts.push(trimmed);
      continue;
    }
    // 顺序对齐到派生段落索引，保证多段文本相同也不会重复指向同一段
    let matchedIndex = -1;
    for (let i = cursor; i < currentParagraphs.length; i += 1) {
      if (currentParagraphs[i].text === entry.text) {
        matchedIndex = currentParagraphs[i].index;
        cursor = i + 1;
        break;
      }
    }
    if (entry.kind === 'added') {
      addedParagraphs += 1;
      if (matchedIndex !== -1) addedParagraphIndices.push(matchedIndex);
    }
  }

  return {
    diffEntries,
    addedParagraphs,
    removedParagraphs,
    addedParagraphIndices,
    removedExcerpts,
  };
}

function usableExtraction(candidate: AICandidate) {
  return candidate.taskType === 'memory_extract' && candidate.targetType === 'memory'
    && (!candidate.targetId || !candidate.baseVersionId || candidate.targetId === candidate.baseVersionId)
    && !['rejected', 'invalid', 'stale'].includes(candidate.status);
}

async function loadChapterBaselines(projectId: ID): Promise<Map<string, BaselineEntry>> {
  const candidates = await db.aiCandidates.where('projectId').equals(projectId).toArray();
  const validCandidates = candidates
    .filter(usableExtraction)
    .sort((a, b) => b.createdAt - a.createdAt);

  if (!validCandidates.length) return new Map();

  const versionIds = [...new Set(
    validCandidates
      .map(c => c.baseVersionId ?? c.targetId)
      .filter((id): id is string => typeof id === 'string' && id.length > 0),
  )];
  if (!versionIds.length) return new Map();

  const versions = await db.documentVersions.bulkGet(versionIds);
  const versionMap = new Map<string, DocumentVersion>();
  versions.forEach(version => {
    if (version && version.projectId === projectId) versionMap.set(version.id, version);
  });

  const baselines = new Map<string, BaselineEntry>();
  for (const candidate of validCandidates) {
    const versionId = candidate.baseVersionId ?? candidate.targetId;
    if (!versionId) continue;
    const version = versionMap.get(versionId);
    if (!version) continue;
    if (!baselines.has(version.chapterId)) {
      baselines.set(version.chapterId, { candidate, version });
    }
  }
  return baselines;
}

const VALID_CANON_RECORD_TYPES = new Set<ProposedRecordType>([
  'canon_fact',
  'story_event',
  'character_state',
  'character_knowledge',
  'relationship',
  'plot_thread',
]);

function summarizeAffectedRecord(
  recordType: ProposedRecordType,
  record: CanonFact | StoryEvent | CharacterState | CharacterKnowledge | Relationship | PlotThread,
  entityNames: Map<string, string>,
): string | null {
  const nameOf = (id: string) => entityNames.get(id) ?? id;
  if (recordType === 'canon_fact') {
    const fact = record as CanonFact;
    if (fact.status !== 'confirmed') return null;
    return `正典事实：${nameOf(fact.subjectEntityId)} · ${fact.predicate} = ${fact.objectValue}`;
  }
  if (recordType === 'story_event') {
    const ev = record as StoryEvent;
    if (ev.status !== 'confirmed') return null;
    return `剧情事件：${ev.title}${ev.summary ? `（${ev.summary}）` : ''}`;
  }
  if (recordType === 'character_state') {
    const st = record as CharacterState;
    if (st.status !== 'confirmed') return null;
    const detail = [st.physicalCondition, st.emotionalCondition].filter(Boolean).join(' / ') || '状态记录';
    return `人物状态：${nameOf(st.characterEntityId)} · ${detail}`;
  }
  if (recordType === 'character_knowledge') {
    const kn = record as CharacterKnowledge;
    if (kn.status !== 'confirmed') return null;
    return `人物认知：${nameOf(kn.characterEntityId)} · ${kn.knowledgeStatus}`;
  }
  if (recordType === 'relationship') {
    const rel = record as Relationship;
    if (rel.currentStatus === 'ended') return null;
    return `人物关系：${nameOf(rel.fromEntityId)} → ${nameOf(rel.toEntityId)}（${rel.relationType}）`;
  }
  const thread = record as PlotThread;
  if (thread.status === 'abandoned') return null;
  return `伏笔线索：${thread.title}（${thread.status}）`;
}

export async function findAffectedMemories(
  projectId: ID,
  chapterId: ID,
  currentContent: string,
): Promise<AffectedMemoryItem[]> {
  const allSources = await db.memorySources.where('projectId').equals(projectId).toArray();
  const brokenSources: MemorySource[] = [];
  const seenRecordKeys = new Set<string>();

  for (const source of allSources) {
    if (source.anchor.chapterId !== chapterId) continue;
    if (!VALID_CANON_RECORD_TYPES.has(source.recordType as ProposedRecordType)) continue;
    if (currentContent.includes(source.anchor.quote)) continue;
    const key = `${source.recordType}:${source.recordId}`;
    if (seenRecordKeys.has(key)) continue;
    seenRecordKeys.add(key);
    brokenSources.push(source);
  }

  if (!brokenSources.length) return [];

  const byType = new Map<ProposedRecordType, MemorySource[]>();
  for (const source of brokenSources) {
    const recordType = source.recordType as ProposedRecordType;
    const list = byType.get(recordType) ?? [];
    list.push(source);
    byType.set(recordType, list);
  }

  const [entities, facts, events, states, knowledge, relationships, threads] = await Promise.all([
    db.entities.where('projectId').equals(projectId).toArray(),
    byType.has('canon_fact') ? db.canonFacts.bulkGet(byType.get('canon_fact')!.map(s => s.recordId)) : Promise.resolve([]),
    byType.has('story_event') ? db.storyEvents.bulkGet(byType.get('story_event')!.map(s => s.recordId)) : Promise.resolve([]),
    byType.has('character_state') ? db.characterStates.bulkGet(byType.get('character_state')!.map(s => s.recordId)) : Promise.resolve([]),
    byType.has('character_knowledge') ? db.characterKnowledge.bulkGet(byType.get('character_knowledge')!.map(s => s.recordId)) : Promise.resolve([]),
    byType.has('relationship') ? db.relationships.bulkGet(byType.get('relationship')!.map(s => s.recordId)) : Promise.resolve([]),
    byType.has('plot_thread') ? db.plotThreads.bulkGet(byType.get('plot_thread')!.map(s => s.recordId)) : Promise.resolve([]),
  ]);

  const toProjectMap = <T extends { id: string; projectId: string }>(rows: Array<T | undefined>): Map<string, T> => {
    const out = new Map<string, T>();
    for (const row of rows) {
      if (row && row.projectId === projectId) out.set(row.id, row);
    }
    return out;
  };

  const entityNames = new Map(entities.map(e => [e.id, e.canonicalName]));
  const recordMaps: Record<ProposedRecordType, Map<string, CanonFact | StoryEvent | CharacterState | CharacterKnowledge | Relationship | PlotThread>> = {
    canon_fact: toProjectMap(facts),
    story_event: toProjectMap(events),
    character_state: toProjectMap(states),
    character_knowledge: toProjectMap(knowledge),
    relationship: toProjectMap(relationships),
    plot_thread: toProjectMap(threads),
  };

  const affected: AffectedMemoryItem[] = [];
  for (const source of brokenSources) {
    const recordType = source.recordType as ProposedRecordType;
    const record = recordMaps[recordType].get(source.recordId);
    if (!record) continue;
    const summary = summarizeAffectedRecord(recordType, record, entityNames);
    if (!summary) continue;
    affected.push({
      recordType,
      recordId: source.recordId,
      summary,
      quotedText: source.anchor.quote,
      paragraphIndex: source.anchor.paragraphIndex,
    });
  }
  return affected;
}

export async function getProjectMemorySyncStatuses(
  projectId: ID,
  chapters: Chapter[],
): Promise<ChapterMemoryDiffInfo[]> {
  const baselines = await loadChapterBaselines(projectId);
  return chapters.map(chapter => {
    const baseline = baselines.get(chapter.id);
    if (!baseline) {
      return {
        chapterId: chapter.id,
        chapterNumber: chapter.number,
        chapterTitle: chapter.title,
        volumeId: chapter.volumeId,
        wordCount: chapter.wordCount,
        chapterStatus: chapter.status ?? 'draft',
        syncStatus: 'never',
        addedParagraphs: 0,
        removedParagraphs: 0,
        diffEntries: [],
        addedParagraphIndices: [],
        removedExcerpts: [],
        affectedMemories: [],
      };
    }

    const sameContent = baseline.version.content === chapter.content;
    if (sameContent) {
      return {
        chapterId: chapter.id,
        chapterNumber: chapter.number,
        chapterTitle: chapter.title,
        volumeId: chapter.volumeId,
        wordCount: chapter.wordCount,
        chapterStatus: chapter.status ?? 'draft',
        syncStatus: 'synced',
        lastExtractedAt: baseline.candidate.createdAt,
        lastExtractedVersionId: baseline.version.id,
        lastCandidateId: baseline.candidate.id,
        addedParagraphs: 0,
        removedParagraphs: 0,
        diffEntries: [],
        addedParagraphIndices: [],
        removedExcerpts: [],
        affectedMemories: [],
      };
    }

    const metrics = computeMemoryDiffMetrics(baseline.version.content, chapter.content);
    const hasMeaningfulChange = metrics.addedParagraphs > 0 || metrics.removedParagraphs > 0;
    return {
      chapterId: chapter.id,
      chapterNumber: chapter.number,
      chapterTitle: chapter.title,
      volumeId: chapter.volumeId,
      wordCount: chapter.wordCount,
      chapterStatus: chapter.status ?? 'draft',
      syncStatus: hasMeaningfulChange ? 'modified' : 'synced',
      lastExtractedAt: baseline.candidate.createdAt,
      lastExtractedVersionId: baseline.version.id,
      lastCandidateId: baseline.candidate.id,
      addedParagraphs: metrics.addedParagraphs,
      removedParagraphs: metrics.removedParagraphs,
      diffEntries: [],
      addedParagraphIndices: metrics.addedParagraphIndices,
      removedExcerpts: metrics.removedExcerpts,
      affectedMemories: [],
    };
  });
}

export async function getChapterMemoryDiff(
  projectId: ID,
  chapterId: ID,
  currentContentOverride?: string,
): Promise<ChapterMemoryDiffInfo | null> {
  const chapter = await db.chapters.get(chapterId);
  if (!chapter || chapter.projectId !== projectId) return null;
  const content = currentContentOverride ?? chapter.content;
  const baselines = await loadChapterBaselines(projectId);
  const baseline = baselines.get(chapterId);
  const chapterNumber = chapter.viewNumber ?? chapter.order + 1;

  if (!baseline) {
    return {
      chapterId: chapter.id,
      chapterNumber,
      chapterTitle: chapter.title,
      volumeId: chapter.volumeId,
      wordCount: content.replace(/\s/g, '').length,
      chapterStatus: chapter.status,
      syncStatus: 'never',
      addedParagraphs: 0,
      removedParagraphs: 0,
      diffEntries: [],
      addedParagraphIndices: [],
      removedExcerpts: [],
      affectedMemories: [],
    };
  }

  if (baseline.version.content === content) {
    return {
      chapterId: chapter.id,
      chapterNumber,
      chapterTitle: chapter.title,
      volumeId: chapter.volumeId,
      wordCount: content.replace(/\s/g, '').length,
      chapterStatus: chapter.status,
      syncStatus: 'synced',
      lastExtractedAt: baseline.candidate.createdAt,
      lastExtractedVersionId: baseline.version.id,
      lastCandidateId: baseline.candidate.id,
      addedParagraphs: 0,
      removedParagraphs: 0,
      diffEntries: [],
      addedParagraphIndices: [],
      removedExcerpts: [],
      affectedMemories: [],
    };
  }

  const metrics = computeMemoryDiffMetrics(baseline.version.content, content);
  const affectedMemories = await findAffectedMemories(projectId, chapterId, content);
  const hasMeaningfulChange = metrics.addedParagraphs > 0 || metrics.removedParagraphs > 0 || affectedMemories.length > 0;

  return {
    chapterId: chapter.id,
    chapterNumber,
    chapterTitle: chapter.title,
    volumeId: chapter.volumeId,
    wordCount: content.replace(/\s/g, '').length,
    chapterStatus: chapter.status,
    syncStatus: hasMeaningfulChange ? 'modified' : 'synced',
    lastExtractedAt: baseline.candidate.createdAt,
    lastExtractedVersionId: baseline.version.id,
    lastCandidateId: baseline.candidate.id,
    addedParagraphs: metrics.addedParagraphs,
    removedParagraphs: metrics.removedParagraphs,
    diffEntries: metrics.diffEntries,
    addedParagraphIndices: metrics.addedParagraphIndices,
    removedExcerpts: metrics.removedExcerpts,
    affectedMemories,
  };
}

async function resolveOrCreateChapterSnapshot(projectId: ID, chapterId: ID): Promise<DocumentVersion> {
  const chapter = await db.chapters.get(chapterId);
  if (!chapter || chapter.projectId !== projectId) {
    throw new Error('目标章节不存在或属于其他作品');
  }
  const current = chapter.currentVersionId
    ? await versionService.getById(chapter.currentVersionId)
    : undefined;
  if (current && current.content === chapter.content) return current;
  const versionId = await versionService.createSnapshot(projectId, chapter.id, 'manual_snapshot', '记忆提取前快照');
  const created = await versionService.getById(versionId);
  if (!created) throw new Error('无法读取已创建的章节版本快照');
  return created;
}

export interface MemoryBasis {
  projectId: string;
  volumeId?: string;
  status?: string;
  lang: 'zh' | 'ja';
  input: MemoryExtractInput;
  requireCurrentChapter: boolean;
  signal?: AbortSignal;
}

interface PreparedExtraction extends MemoryBasis {
  volumeId: string;
  chapterTitle: string;
  status: string;
  diffSummary?: SingleChapterExtractResult['diffSummary'];
}

interface InferredExtraction {
  prepared: PreparedExtraction;
  run: TaskRunResult<unknown>;
}

export async function prepareMemoryExtraction(
  projectId: ID,
  chapterId: ID,
  options: {
    mode?: 'auto' | 'full' | 'incremental';
    signal?: AbortSignal;
    ensureSnapshot?: () => Promise<DocumentVersion>;
  } = {},
): Promise<SingleChapterExtractResult | PreparedExtraction> {
  options.signal?.throwIfAborted();
  const project = await db.projects.get(projectId);
  if (!project || project.deletedAt !== undefined) throw new Error('作品已不存在。');
  const chapter = await db.chapters.get(chapterId);
  if (!chapter || chapter.projectId !== projectId) {
    throw new Error('目标章节不存在或属于其他作品');
  }

  const version = options.ensureSnapshot
    ? await options.ensureSnapshot()
    : await resolveOrCreateChapterSnapshot(projectId, chapterId);

  const currentChapter = await db.chapters.get(chapterId);
  if (version.projectId !== projectId || version.chapterId !== chapterId || currentChapter?.projectId !== projectId
    || currentChapter.content !== version.content || currentChapter.currentVersionId !== version.id) throw new Error('提取基准已变化，请重新载入章节。');
  if (!version.content.trim()) {
    return {
      chapterId,
      chapterTitle: chapter.title,
      skipped: true,
      skipReason: 'empty',
      modeUsed: 'full',
      proposalCount: 0,
      warnings: [],
    };
  }

  const requestedMode = options.mode ?? 'auto';
  const diffInfo = await getChapterMemoryDiff(projectId, chapterId, version.content);

  if (diffInfo?.lastExtractedVersionId === version.id || (requestedMode !== 'full' && diffInfo?.syncStatus === 'synced')) {
    return {
      chapterId,
      chapterTitle: chapter.title,
      skipped: true,
      skipReason: 'synced',
      modeUsed: requestedMode === 'full' ? 'full' : 'incremental',
      proposalCount: 0,
      warnings: [],
    };
  }

  const diffContext = buildDiffContext(diffInfo, requestedMode);
  const dependencies = await memoryInputs(projectId);
  options.signal?.throwIfAborted();
  return {
    projectId, volumeId: currentChapter.volumeId, chapterTitle: currentChapter.title, status: currentChapter.status, lang: project.lang,
    signal: options.signal, requireCurrentChapter: true,
    input: {
      documentVersionId: version.id, chapterId, chapterNumber: currentChapter.viewNumber ?? currentChapter.order + 1,
      content: version.content, ...dependencies, diffContext,
    },
    diffSummary: diffContext && diffInfo ? {
      addedParagraphs: diffInfo.addedParagraphs, removedParagraphs: diffInfo.removedParagraphs,
      affectedCount: diffInfo.affectedMemories.length,
    } : undefined,
  };
}

function buildDiffContext(diffInfo: ChapterMemoryDiffInfo | null | undefined, requestedMode: string) {
  const useIncremental = requestedMode !== 'full'
    && diffInfo?.syncStatus === 'modified'
    && Boolean(diffInfo.lastExtractedVersionId)
    && (diffInfo.addedParagraphIndices.length > 0 || diffInfo.removedExcerpts.length > 0 || diffInfo.affectedMemories.length > 0);

  const diffContext: MemoryExtractDiffContext | undefined = useIncremental && diffInfo
    ? {
        previousVersionId: diffInfo.lastExtractedVersionId!,
        addedParagraphIndices: diffInfo.addedParagraphIndices,
        removedExcerpts: diffInfo.removedExcerpts.slice(0, 8).map(text => text.slice(0, 200)),
        affectedMemories: diffInfo.affectedMemories.slice(0, 10).map(item => ({
          recordType: item.recordType,
          recordId: item.recordId,
          summary: item.summary,
          quotedText: item.quotedText.slice(0, 160),
        })),
      }
    : undefined;

  return diffContext;
}

async function memoryInputs(projectId: string) {
  const [entities, facts, threads, relationships] = await Promise.all([
    db.entities.where('projectId').equals(projectId).toArray(), db.canonFacts.where('projectId').equals(projectId).toArray(),
    db.plotThreads.where('projectId').equals(projectId).toArray(), db.relationships.where('projectId').equals(projectId).toArray(),
  ]);
  const snapshot = { entities, facts, threads, relationships };
  const entityNames = new Map(snapshot.entities.map(e => [e.id, e.canonicalName]));
  const openThreads = snapshot.threads
    .filter(t => t.milestone !== 'planned' && (t.status === 'open' || t.status === 'developing'))
    .slice(-40)
    .map(t => ({
      id: t.id,
      title: t.title,
      status: t.status,
      introducedAt: t.introducedAt.label ?? `${t.introducedAt.timelineId}:${t.introducedAt.order}`,
    }));
  const activeRelationships = snapshot.relationships
    .filter(r => r.currentStatus !== 'ended')
    .slice(-40)
    .map(r => ({
      from: entityNames.get(r.fromEntityId) ?? r.fromEntityId,
      to: entityNames.get(r.toEntityId) ?? r.toEntityId,
      relationType: r.relationType,
      currentStage: r.currentStage,
    }));
  return {
    entities: entities.map(e => ({ id: e.id, type: e.type, name: e.canonicalName, aliases: e.aliases })),
    confirmedFacts: facts.filter(f => f.status === 'confirmed').map(f => ({
      id: f.id, subjectEntityId: f.subjectEntityId, predicate: f.predicate, objectValue: f.objectValue,
    })),
    openThreads: openThreads.length ? openThreads : undefined,
    activeRelationships: activeRelationships.length ? activeRelationships : undefined,
  };
}

export function memoryExtractionTables() {
  return [db.projects, db.chapters, db.documentVersions, db.aiCandidates, db.entities, db.canonFacts, db.plotThreads,
    db.relationships, db.memorySources, db.storyEvents, db.characterStates, db.characterKnowledge];
}

// Called inside one read transaction before sending, or the write transaction that inserts the candidate.
export async function checkMemoryExtraction(projectId: string, input: MemoryExtractInput, requireCurrentChapter: boolean,
  signal?: AbortSignal, expected?: Pick<MemoryBasis, 'lang' | 'volumeId' | 'status'>) {
  signal?.throwIfAborted();
  const { chapterId, chapterNumber, content, documentVersionId, diffContext } = input;
  if (!documentVersionId || !chapterId || typeof content !== 'string') throw new Error('记忆提取缺少原稿版本、章节或正文。');
  const [project, chapter, version] = await Promise.all([
    db.projects.get(projectId), db.chapters.get(chapterId), db.documentVersions.get(documentVersionId),
  ]);
  if (!project || project.deletedAt !== undefined) throw new Error('作品已不存在。');
  if (!version || version.projectId !== projectId || version.chapterId !== chapterId || version.content !== content
    || (chapter && chapter.projectId !== projectId)) throw new Error('记忆提取的原稿版本不匹配。');
  const number = chapter ? chapter.viewNumber ?? chapter.order + 1 : chapterNumber;
  const current = chapter?.currentVersionId === documentVersionId && chapter.content === content;
  if ((expected && (project.lang !== expected.lang || chapter?.volumeId !== expected.volumeId || chapter?.status !== expected.status))
    || (requireCurrentChapter && !current) || (chapterNumber !== undefined && number !== chapterNumber)) {
    throw new Error('作品语言、正文或完稿状态已变化，请重新提取。');
  }
  const dependencies = await memoryInputs(projectId);
  for (const key of ['entities', 'confirmedFacts', 'openThreads', 'activeRelationships'] as const) {
    if ((input[key] !== undefined || input.entities !== undefined || input.confirmedFacts !== undefined)
      && JSON.stringify(input[key] ?? []) !== JSON.stringify(dependencies[key] ?? [])) {
      throw new Error('相关设定已变化，请重新提取。');
    }
  }
  // Older candidates may only carry baseVersionId, which has no index.
  const prior = await db.aiCandidates.where('projectId').equals(projectId)
    .and(c => usableExtraction(c) && (c.baseVersionId ?? c.targetId) === documentVersionId).first();
  if (diffContext && !prior) {
    const latest = await getChapterMemoryDiff(projectId, chapterId, content);
    if (JSON.stringify(diffContext) !== JSON.stringify(buildDiffContext(latest, 'auto'))) {
      throw new Error('增量提取基准已变化，请重新提取。');
    }
  }
  signal?.throwIfAborted();
  const basis: MemoryBasis = {
    projectId, lang: project.lang, volumeId: chapter?.volumeId, status: chapter?.status, signal,
    requireCurrentChapter: requireCurrentChapter || current,
    input: { ...input, chapterNumber: number, ...dependencies },
  };
  return { basis, prior, project };
}

function bindSignal(original?: AbortSignal, extra?: AbortSignal) {
  return original && extra && original !== extra ? AbortSignal.any([original, extra]) : original ?? extra;
}

export async function inferMemoryExtraction(prepared: PreparedExtraction, signal?: AbortSignal): Promise<InferredExtraction> {
  const bound = bindSignal(prepared.signal, signal);
  bound?.throwIfAborted();
  const snapshot = { ...prepared, input: structuredClone(prepared.input), signal: bound };
  const run = await taskRunner.run('memory_extract', snapshot.input, { projectId: snapshot.projectId, signal: bound, lang: snapshot.lang },
    { persistCandidate: false, requireCurrentChapter: true, memoryBasis: snapshot });
  return { prepared: snapshot, run };
}

export async function commitMemoryExtraction({ prepared, run }: InferredExtraction, signal?: AbortSignal): Promise<SingleChapterExtractResult> {
  const bound = bindSignal(prepared.signal, signal);
  bound?.throwIfAborted();
  const { input, chapterTitle, diffSummary } = prepared;
  const { candidate, duplicate } = await taskRunner.persistMemory({ ...prepared, signal: bound }, run);
  const proposals = (candidate.payload as { proposals?: unknown[] }).proposals;
  return { chapterId: input.chapterId, chapterTitle, skipped: false, modeUsed: input.diffContext ? 'incremental' : 'full',
    candidateId: candidate.id, proposalCount: Array.isArray(proposals) ? proposals.length : 0, diffSummary,
    warnings: duplicate && !run.candidateId ? [...run.warnings, '此版本已提取，保留已有候选'] : run.warnings };
}

export async function extractSingleChapterMemory(projectId: ID, chapterId: ID,
  options: Parameters<typeof prepareMemoryExtraction>[2] = {}): Promise<SingleChapterExtractResult> {
  const prepared = await prepareMemoryExtraction(projectId, chapterId, options);
  if ('skipped' in prepared) return prepared;
  return commitMemoryExtraction(await inferMemoryExtraction(prepared, options.signal), options.signal);
}

export async function extractChaptersMemoryBatch(
  projectId: ID,
  chapterIds: string[],
  options: {
    mode?: 'auto' | 'full';
    skipSynced?: boolean;
    signal?: AbortSignal;
    ensureSnapshot?: (chapterId: string) => Promise<DocumentVersion>;
    onProgress?: (progress: BatchExtractProgress) => void;
  } = {},
): Promise<BatchExtractSummary> {
  const uniqueIds = [...new Set(chapterIds)];
  const createdCandidateIds: string[] = [];
  const warnings: string[] = [];
  let processedChapters = 0;
  let skippedChapters = 0;
  let failedChapters = 0;
  let totalProposals = 0;
  const skipSynced = options.skipSynced !== false;
  const extractMode = options.mode ?? 'auto';

  for (let i = 0; i < uniqueIds.length; i += 1) {
    if (options.signal?.aborted) break;
    const chapterId = uniqueIds[i];
    const chapter = await db.chapters.get(chapterId);
    if (!chapter || chapter.projectId !== projectId) continue;

    options.onProgress?.({
      current: i + 1,
      total: uniqueIds.length,
      chapterId,
      chapterTitle: chapter.title,
      processedCount: processedChapters,
      skippedCount: skippedChapters,
      failedCount: failedChapters,
      totalProposals,
    });

    if (!chapter.content.trim()) {
      skippedChapters += 1;
      continue;
    }

    if (skipSynced) {
      const diff = await getChapterMemoryDiff(projectId, chapterId);
      if (diff?.syncStatus === 'synced') {
        skippedChapters += 1;
        continue;
      }
    }

    try {
      const result = await extractSingleChapterMemory(projectId, chapterId, {
        mode: extractMode,
        signal: options.signal,
        ensureSnapshot: options.ensureSnapshot ? () => options.ensureSnapshot!(chapterId) : undefined,
      });

      if (result.skipped) {
        skippedChapters += 1;
        continue;
      }

      processedChapters += 1;
      if (result.candidateId) createdCandidateIds.push(result.candidateId);
      totalProposals += result.proposalCount;
      if (result.warnings.length) {
        warnings.push(`《${chapter.title}》：${result.warnings.join('；')}`);
      }
    } catch (error) {
      if (options.signal?.aborted) break;
      failedChapters += 1;
      warnings.push(`《${chapter.title}》记忆提取失败：${error instanceof Error ? error.message : String(error)}`);
    }
  }

  return {
    processedChapters,
    skippedChapters,
    failedChapters,
    createdCandidateIds,
    totalProposals,
    warnings,
  };
}
