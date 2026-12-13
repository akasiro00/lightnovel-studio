import { episodeAppendSchema, isAppend } from '../database/episode-schema';
import type { Project } from '../types';
import type {
  BackupPreview,
  ParsedBackup,
  ProjectBackupV1,
  ProjectData,
  ProjectRecord,
  CharacterEntityRecord,
  StoryEntity,
} from '../v2-types';
import { CURRENT_SCHEMA_VERSION, db, PROJECT_DATA_TABLES, type LightNovelStudioDatabase } from '../database/db';
import { hashProjectView, sha256, sha256Sync } from '../database/hash';
import { editionPayloadSchema, projectBackupSchema } from '../database/schemas';
import { splitParagraphs } from '../database/paragraphs';
import { projectViewToRows, rowsToProjectView } from '../database/view-mapper';

export type BackupDownload = (filename: string, contents: string) => void | Promise<void>;

export interface ImportBackupOptions {
  mode: 'copy' | 'overwrite';
  targetProjectId?: string;
  copyTitle?: string;
}

const DATA_ARRAY_KEYS = [
  'volumes', 'chapters', 'scenes', 'entities', 'documentVersions', 'canonFacts',
  'storyEvents', 'characterStates', 'characterKnowledge', 'relationships',
  'relationshipEvents', 'plotThreads', 'memorySources', 'aiCandidates',
  'memoryProposals', 'memoryConflicts', 'editionRevisions',
] as const satisfies readonly (Exclude<keyof ProjectData, 'project'>)[];

function defaultDownload(filename: string, contents: string): void {
  if (typeof document === 'undefined' || typeof URL === 'undefined') {
    throw new Error('当前环境无法触发浏览器下载，请注入 BackupDownload。');
  }
  const url = URL.createObjectURL(new Blob([contents], { type: 'application/json;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}

function sanitizeFilename(value: string): string {
  const sanitized = value.replace(/[\x00-\x1f\\/:*?"<>|]/g, '').trim();
  return sanitized || '未命名作品';
}

function fileTimestamp(date = new Date()): string {
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}_${pad(date.getHours())}${pad(date.getMinutes())}`;
}

function backupFilename(backup: ProjectBackupV1, prefix = ''): string {
  const suffix = backup.warnings?.length ? '_EMERGENCY_INCOMPLETE' : '';
  return `${prefix}${sanitizeFilename(backup.project.project.title)}_backup_${fileTimestamp(new Date(backup.exportedAt))}${suffix}.json`;
}

function countsFor(data: ProjectData): Record<string, number> {
  return {
    projects: 1,
    ...Object.fromEntries(DATA_ARRAY_KEYS.map(key => [key, data[key].length])),
  };
}

function previewFor(data: ProjectData): BackupPreview {
  return {
    projectId: data.project.id,
    title: data.project.title,
    volumeCount: data.volumes.length,
    chapterCount: data.chapters.length,
    sceneCount: data.scenes.length,
    characterCount: data.entities.filter(entity => entity.type === 'character').length,
    wordCount: data.chapters.reduce((sum, chapter) => sum + chapter.wordCount, 0),
    versionCount: data.documentVersions.length,
    createdAt: data.project.createdAt,
    updatedAt: data.project.updatedAt,
  };
}

function canonicalizeProjectData(data: ProjectData): ProjectData {
  const result = structuredClone(data);
  result.volumes.sort((left, right) => left.order - right.order || left.id.localeCompare(right.id));
  const volumeOrder = new Map(result.volumes.map((volume, index) => [volume.id, index]));
  result.chapters.sort((left, right) => (
    (volumeOrder.get(left.volumeId) ?? Number.MAX_SAFE_INTEGER)
      - (volumeOrder.get(right.volumeId) ?? Number.MAX_SAFE_INTEGER)
    || left.order - right.order
    || left.id.localeCompare(right.id)
  ));
  const chapterOrder = new Map(result.chapters.map((chapter, index) => [chapter.id, index]));
  result.scenes.sort((left, right) => (
    (chapterOrder.get(left.chapterId) ?? Number.MAX_SAFE_INTEGER)
      - (chapterOrder.get(right.chapterId) ?? Number.MAX_SAFE_INTEGER)
    || left.order - right.order
    || left.id.localeCompare(right.id)
  ));
  result.documentVersions.sort((left, right) => (
    (chapterOrder.get(left.chapterId) ?? Number.MAX_SAFE_INTEGER)
      - (chapterOrder.get(right.chapterId) ?? Number.MAX_SAFE_INTEGER)
    || left.revision - right.revision
    || left.id.localeCompare(right.id)
  ));
  result.entities.sort((left, right) => left.type.localeCompare(right.type)
    || left.canonicalName.localeCompare(right.canonicalName) || left.id.localeCompare(right.id));
  for (const key of DATA_ARRAY_KEYS) {
    if (key === 'volumes' || key === 'chapters' || key === 'scenes'
      || key === 'entities' || key === 'documentVersions') continue;
    result[key].sort((left, right) => {
      const leftTime = 'createdAt' in left && typeof left.createdAt === 'number' ? left.createdAt : 0;
      const rightTime = 'createdAt' in right && typeof right.createdAt === 'number' ? right.createdAt : 0;
      return leftTime - rightTime || left.id.localeCompare(right.id);
    });
  }
  return result;
}

function assertCounts(backup: ProjectBackupV1): void {
  const actual = countsFor(backup.project);
  const actualKeys = Object.keys(actual).sort();
  const declaredKeys = Object.keys(backup.counts).sort();
  if (actualKeys.length !== declaredKeys.length
    || actualKeys.some((key, index) => key !== declaredKeys[index] || actual[key] !== backup.counts[key])) {
    throw new Error('备份表计数与实际数据不一致。');
  }
}

function compatibleBackup(input: ProjectBackupV1): ProjectBackupV1 {
  if (input.schemaVersion > CURRENT_SCHEMA_VERSION) throw new Error('备份数据库版本高于当前支持版本。');
  if (input.project.editionRevisions) return input;
  if (input.schemaVersion >= 4 || 'editionRevisions' in input.counts) throw new Error('备份缺少译稿修订表。');
  const project = { ...input.project, editionRevisions: [] };
  return { ...input, project, counts: { ...input.counts, editionRevisions: 0 },
    checksum: input.checksum && input.checksum.value === sha256Sync(JSON.stringify(input.project))
      ? { algorithm: 'SHA-256', value: sha256Sync(JSON.stringify(project)) } : input.checksum };
}

function assertUniqueIds(data: ProjectData): void {
  const seen = new Set<string>();
  const ids = [data.project.id, ...DATA_ARRAY_KEYS.flatMap(key => data[key].map(row => row.id))];
  for (const id of ids) {
    if (seen.has(id)) throw new Error(`备份包含重复 ID：${id}`);
    seen.add(id);
  }
}

function requireReference(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

async function assertReferences(data: ProjectData): Promise<void> {
  assertUniqueIds(data);
  const projectId = data.project.id;
  for (const key of DATA_ARRAY_KEYS) {
    for (const row of data[key]) {
      requireReference(row.projectId === projectId, `${key} 中存在跨作品记录。`);
    }
  }

  const volumes = new Set(data.volumes.map(row => row.id));
  const chapters = new Set(data.chapters.map(row => row.id));
  const scenes = new Set(data.scenes.map(row => row.id));
  const entities = new Set(data.entities.map(row => row.id));
  const people = new Set(data.entities.filter(e => e.type === 'character').map(e => e.id));
  for (const entity of data.entities) {
    if (entity.type !== 'character' || !entity.profile) continue;
    for (const rule of (entity as CharacterEntityRecord).profile.addressRules ?? []) {
      requireReference(people.has(rule.targetId) && rule.targetId !== entity.id, '角色称呼引用无效。');
    }
  }
  const versions = new Map(data.documentVersions.map(row => [row.id, row]));
  const historicalChapterIds = new Set([
    ...chapters,
    ...data.documentVersions.filter(row => row.chapterTitle && row.volumeId).map(row => row.chapterId),
  ]);
  const historicalSceneIds = new Set([
    ...scenes,
    ...data.documentVersions.flatMap(row => row.sceneId ? [row.sceneId] : []),
    ...data.memorySources.flatMap(row => row.sceneId ? [row.sceneId] : []),
  ]);
  const facts = new Set(data.canonFacts.map(row => row.id));
  const events = new Set(data.storyEvents.map(row => row.id));
  const relationships = new Set(data.relationships.map(row => row.id));
  const sources = new Set(data.memorySources.map(row => row.id));
  const candidates = new Set(data.aiCandidates.map(row => row.id));
  const proposals = new Set(data.memoryProposals.map(row => row.id));
  const conflicts = new Set(data.memoryConflicts.map(row => row.id));
  const knownRecordIds = new Set([
    ...facts, ...events, ...data.characterStates.map(row => row.id),
    ...data.characterKnowledge.map(row => row.id), ...relationships,
    ...data.relationshipEvents.map(row => row.id), ...data.plotThreads.map(row => row.id),
    ...proposals,
  ]);

  data.chapters.forEach(row => requireReference(volumes.has(row.volumeId), `章节 ${row.id} 引用了不存在的卷。`));
  data.scenes.forEach(row => requireReference(chapters.has(row.chapterId), `场景 ${row.id} 引用了不存在的章节。`));
  data.scenes.forEach(row => {
    requireReference(!row.povEntityId || entities.has(row.povEntityId), `场景 ${row.id} 的 POV 实体不存在。`);
    requireReference(!row.locationEntityId || entities.has(row.locationEntityId), `场景 ${row.id} 的地点实体不存在。`);
    (row.participantEntityIds ?? []).forEach(value => requireReference(entities.has(value), `场景 ${row.id} 的参与实体不存在。`));
  });
  data.documentVersions.forEach(row => {
    const isDeletedChapterSnapshot = !chapters.has(row.chapterId) && historicalChapterIds.has(row.chapterId);
    requireReference(chapters.has(row.chapterId) || isDeletedChapterSnapshot, `版本 ${row.id} 引用了不存在的章节。`);
    requireReference(!row.parentVersionId || versions.has(row.parentVersionId), `版本 ${row.id} 的父版本不存在。`);
    requireReference(!row.sourceCandidateId || candidates.has(row.sourceCandidateId), `版本 ${row.id} 的候选来源不存在。`);
  });
  data.chapters.forEach(row => requireReference(!row.currentVersionId || versions.get(row.currentVersionId)?.chapterId === row.id, `章节 ${row.id} 的当前版本不存在或不匹配。`));
  const editions = new Map(data.editionRevisions.map(row => [row.id, row]));
  const revisionKeys = new Set<string>();
  for (const row of data.editionRevisions) {
    const source = row.source;
    const original = versions.get(source.documentVersionId);
    const key = `${row.chapterId}:${row.revision}`;
    requireReference(!revisionKeys.has(key), '译稿修订编号重复。');
    revisionKeys.add(key);
    requireReference(original?.chapterId === row.chapterId && source.chapterId === row.chapterId
      && source.endOffset <= original.content.length && source.quote.trim().length > 0
      && original.content.slice(source.startOffset, source.endOffset) === source.quote
      && original.content.slice(0, source.startOffset).split('\n').length - 1 === source.paragraphIndex
      && sha256Sync(source.quote) === source.quoteHash && sha256Sync(original.content) === original.contentHash, '译稿原文锚点不匹配。');
    const parent = row.parentId ? editions.get(row.parentId) : undefined;
    requireReference(row.revision === 1 ? !row.parentId : parent?.chapterId === row.chapterId && parent.revision === row.revision - 1, '译稿父修订无效。');
    requireReference(row.targetStart < row.targetEnd && row.targetEnd <= row.content.length && sha256Sync(row.content) === row.contentHash, '译稿内容或范围无效。');
    requireReference(!row.candidateId || data.aiCandidates.some(c => c.id === row.candidateId && c.targetType === 'edition' && c.targetId === row.chapterId && c.status === 'accepted'), '译稿候选引用无效。');
  }

  data.canonFacts.forEach(row => {
    requireReference(entities.has(row.subjectEntityId), `事实 ${row.id} 的主体实体不存在。`);
    requireReference(!row.objectEntityId || entities.has(row.objectEntityId), `事实 ${row.id} 的客体实体不存在。`);
    requireReference(!row.supersedesFactId || facts.has(row.supersedesFactId), `事实 ${row.id} 的被取代事实不存在。`);
    row.sourceIds.forEach(value => requireReference(sources.has(value), `事实 ${row.id} 的来源不存在。`));
  });
  data.storyEvents.forEach(row => {
    row.participantEntityIds.forEach(value => requireReference(entities.has(value), `事件 ${row.id} 的参与实体不存在。`));
    requireReference(!row.locationEntityId || entities.has(row.locationEntityId), `事件 ${row.id} 的地点不存在。`);
    row.sourceIds.forEach(value => requireReference(sources.has(value), `事件 ${row.id} 的来源不存在。`));
  });
  data.characterStates.forEach(row => {
    requireReference(entities.has(row.characterEntityId), `人物状态 ${row.id} 的人物不存在。`);
    requireReference(!row.eventId || events.has(row.eventId), `人物状态 ${row.id} 的事件不存在。`);
    requireReference(!row.locationEntityId || entities.has(row.locationEntityId), `人物状态 ${row.id} 的地点不存在。`);
    row.inventoryEntityIds.forEach(value => requireReference(entities.has(value), `人物状态 ${row.id} 的物品不存在。`));
    row.sourceIds.forEach(value => requireReference(sources.has(value), `人物状态 ${row.id} 的来源不存在。`));
  });
  data.characterKnowledge.forEach(row => {
    requireReference(entities.has(row.characterEntityId), `人物认知 ${row.id} 的人物不存在。`);
    requireReference(!row.targetFactId || facts.has(row.targetFactId), `人物认知 ${row.id} 的事实不存在。`);
    requireReference(!row.targetEventId || events.has(row.targetEventId), `人物认知 ${row.id} 的事件不存在。`);
    requireReference(!row.acquiredAtEventId || events.has(row.acquiredAtEventId), `人物认知 ${row.id} 的获得事件不存在。`);
    row.learnedFromEntityIds.forEach(value => requireReference(entities.has(value), `人物认知 ${row.id} 的信息来源实体不存在。`));
    row.sourceIds.forEach(value => requireReference(sources.has(value), `人物认知 ${row.id} 的原文来源不存在。`));
  });
  data.relationships.forEach(row => {
    requireReference(entities.has(row.fromEntityId) && entities.has(row.toEntityId), `关系 ${row.id} 的实体不存在。`);
    if (row.provenance) {
      requireReference(row.provenance.entityId === row.fromEntityId && people.has(row.fromEntityId),
        `关系 ${row.id} 的备注来源必须是本作品中发起该关系的角色。`);
    }
  });
  data.relationshipEvents.forEach(row => {
    requireReference(relationships.has(row.relationshipId), `关系事件 ${row.id} 的关系不存在。`);
    requireReference(!row.eventId || events.has(row.eventId), `关系事件 ${row.id} 的事件不存在。`);
    requireReference(!row.perspectiveEntityId || entities.has(row.perspectiveEntityId), `关系事件 ${row.id} 的视角人物不存在。`);
    row.sourceIds.forEach(value => requireReference(sources.has(value), `关系事件 ${row.id} 的来源不存在。`));
  });
  data.plotThreads.forEach(row => {
    requireReference(!row.introducedInChapterId || historicalChapterIds.has(row.introducedInChapterId), `剧情线 ${row.id} 的引入章节不存在。`);
    requireReference(!row.introducedInSceneId || historicalSceneIds.has(row.introducedInSceneId), `剧情线 ${row.id} 的引入场景不存在。`);
    [...row.sourceIds, ...row.payoffSourceIds].forEach(value => requireReference(sources.has(value), `剧情线 ${row.id} 的来源不存在。`));
  });
  const paragraphCache = new Map<string, ReturnType<typeof splitParagraphs>>();
  data.memorySources.forEach(row => {
    const version = versions.get(row.documentVersionId);
    requireReference(version, `来源 ${row.id} 的正文版本不存在。`);
    requireReference(row.anchor.documentVersionId === row.documentVersionId
      && row.anchor.chapterId === row.chapterId && row.anchor.paragraphIndex === row.paragraphIndex,
    `来源 ${row.id} 的冗余索引字段不一致。`);
    requireReference(version.chapterId === row.chapterId, `来源 ${row.id} 的章节与正文版本不一致。`);
    requireReference(row.anchor.sceneId === row.sceneId && row.sceneId === version.sceneId, `来源 ${row.id} 的场景冗余字段不一致。`);
    requireReference(knownRecordIds.has(row.recordId), `来源 ${row.id} 指向的记忆记录不存在。`);
    requireReference(version.content.slice(row.anchor.startOffset, row.anchor.endOffset) === row.anchor.quote,
      `来源 ${row.id} 的原文位置不匹配。`);
    const paragraphs = paragraphCache.get(version.id) ?? splitParagraphs(version.content);
    paragraphCache.set(version.id, paragraphs);
    const paragraph = paragraphs[row.paragraphIndex];
    requireReference(!!paragraph && row.anchor.startOffset >= paragraph.start && row.anchor.endOffset <= paragraph.end,
      `来源 ${row.id} 的段落序号与正文偏移不匹配。`);
  });
  data.memoryProposals.forEach(row => {
    requireReference(candidates.has(row.candidateId), `提案 ${row.id} 的候选不存在。`);
    row.sourceIds.forEach(value => requireReference(sources.has(value), `提案 ${row.id} 的来源不存在。`));
    row.conflictIds.forEach(value => requireReference(conflicts.has(value), `提案 ${row.id} 的冲突不存在。`));
    requireReference(!row.acceptedRecordId || knownRecordIds.has(row.acceptedRecordId), `提案 ${row.id} 的接受记录不存在。`);
  });
  data.memoryConflicts.forEach(row => {
    requireReference(proposals.has(row.proposalId), `冲突 ${row.id} 的提案不存在。`);
    row.conflictingRecordIds.forEach(value => requireReference(knownRecordIds.has(value), `冲突 ${row.id} 的冲突记录不存在。`));
  });
  data.aiCandidates.forEach(row => {
    if (isAppend(row.payload)) {
      const payload = episodeAppendSchema.parse(row.payload);
      requireReference(row.targetType === 'outline' && row.taskType === 'web_episode_outlines' && !!row.baseProjectHash
        && !!row.targetId && (row.status !== 'pending' || (volumes.has(row.targetId)
          && (!payload.tailChapterId || chapters.has(payload.tailChapterId)))), '续排候选目标或末话无效。');
    }
    if (row.targetType === 'edition') {
      const { base, replacement, mode } = editionPayloadSchema.parse(row.payload);
      const { source, range } = base;
      const original = versions.get(source.documentVersionId);
      const target = base.targetId ? editions.get(base.targetId) : undefined;
      const length = target?.content.length ?? 0;
      requireReference(base.projectId === projectId && base.chapterId === row.targetId && source.chapterId === row.targetId
        && original?.chapterId === base.chapterId && source.documentVersionId === row.baseVersionId
        && base.sourceHash === original.contentHash && base.sourceHash === row.baseContentHash && base.projectHash === row.baseProjectHash
        && source.endOffset <= original.content.length && original.content.slice(source.startOffset, source.endOffset) === source.quote
        && source.quote.trim() && sha256Sync(source.quote) === source.quoteHash
        && original.content.slice(0, source.startOffset).split('\n').length - 1 === source.paragraphIndex, '译稿候选来源不匹配。');
      requireReference((!base.targetId || target?.chapterId === base.chapterId) && base.targetHash === (target?.contentHash ?? sha256Sync(''))
        && range.start <= range.end && range.end <= length && replacement.trim()
        && (base.partial ? !!target && range.start < range.end : range.start === 0 && range.end === length && source.quote === original.content)
        && row.taskType === (mode === 'proofread' ? 'jp_proofread' : 'jp_translation'), '译稿候选目标不匹配。');
    }
    requireReference(!row.acceptedVersionId || versions.has(row.acceptedVersionId), `候选 ${row.id} 的接受版本不存在。`);
    requireReference(!row.baseVersionId || versions.has(row.baseVersionId), `候选 ${row.id} 的基准版本不存在。`);
    if (row.targetType === 'chapter' && row.targetId) {
      requireReference(historicalChapterIds.has(row.targetId), `候选 ${row.id} 的目标章节不存在。`);
    }
    if (row.targetType === 'scene' && row.targetId) {
      requireReference(historicalSceneIds.has(row.targetId), `候选 ${row.id} 的目标场景不存在。`);
    }
    if (row.targetType === 'memory' && row.targetId) {
      requireReference(historicalChapterIds.has(row.targetId) || versions.has(row.targetId), `候选 ${row.id} 的记忆目标不存在。`);
    }
  });

  await Promise.all(data.documentVersions.map(async row => {
    requireReference(await sha256(row.content) === row.contentHash, `版本 ${row.id} 的正文哈希不匹配。`);
  }));
  await Promise.all(data.chapters.map(async row => {
    requireReference(await sha256(row.content) === row.contentHash, `章节 ${row.id} 的正文哈希不匹配。`);
  }));
  await Promise.all(data.memorySources.map(async row => {
    requireReference(await sha256(row.anchor.quote) === row.anchor.quoteHash, `来源 ${row.id} 的引用哈希不匹配。`);
  }));
}

function remapProjectData(input: ProjectData, targetProjectId?: string): ProjectData {
  const copy = structuredClone(input) as ProjectData;
  const mapping = new Map<string, string>();
  mapping.set(copy.project.id, targetProjectId ?? crypto.randomUUID());
  for (const key of DATA_ARRAY_KEYS) {
    for (const row of copy[key]) mapping.set(row.id, crypto.randomUUID());
  }
  for (const version of copy.documentVersions) {
    if (!mapping.has(version.chapterId)) mapping.set(version.chapterId, crypto.randomUUID());
    if (version.volumeId && !mapping.has(version.volumeId)) mapping.set(version.volumeId, crypto.randomUUID());
    if (version.sceneId && !mapping.has(version.sceneId)) mapping.set(version.sceneId, crypto.randomUUID());
  }

  const remap = (value: unknown, key?: string): unknown => {
    if (typeof value === 'string' && (key === 'id' || key?.endsWith('Id'))) {
      return mapping.get(value) ?? value;
    }
    if (Array.isArray(value)) {
      const shouldMap = key?.endsWith('Ids');
      return value.map(item => shouldMap && typeof item === 'string' ? mapping.get(item) ?? item : remap(item));
    }
    if (value && typeof value === 'object') {
      return Object.fromEntries(Object.entries(value).map(([childKey, child]) => [childKey, remap(child, childKey)]));
    }
    return value;
  };
  return remap(copy) as ProjectData;
}

async function collectProjectData(database: LightNovelStudioDatabase, projectId: string): Promise<ProjectData | undefined> {
  const project = await database.projects.get(projectId);
  if (!project) return undefined;
  const [
    volumes, chapters, scenes, entities, documentVersions, canonFacts, storyEvents,
    characterStates, characterKnowledge, relationships, relationshipEvents, plotThreads,
    memorySources, aiCandidates, memoryProposals, memoryConflicts, editionRevisions,
  ] = await Promise.all([
    database.volumes.where('projectId').equals(projectId).toArray(),
    database.chapters.where('projectId').equals(projectId).toArray(),
    database.scenes.where('projectId').equals(projectId).toArray(),
    database.entities.where('projectId').equals(projectId).toArray(),
    database.documentVersions.where('projectId').equals(projectId).toArray(),
    database.canonFacts.where('projectId').equals(projectId).toArray(),
    database.storyEvents.where('projectId').equals(projectId).toArray(),
    database.characterStates.where('projectId').equals(projectId).toArray(),
    database.characterKnowledge.where('projectId').equals(projectId).toArray(),
    database.relationships.where('projectId').equals(projectId).toArray(),
    database.relationshipEvents.where('projectId').equals(projectId).toArray(),
    database.plotThreads.where('projectId').equals(projectId).toArray(),
    database.memorySources.where('projectId').equals(projectId).toArray(),
    database.aiCandidates.where('projectId').equals(projectId).toArray(),
    database.memoryProposals.where('projectId').equals(projectId).toArray(),
    database.memoryConflicts.where('projectId').equals(projectId).toArray(),
    database.editionRevisions.where('projectId').equals(projectId).toArray(),
  ]);
  return canonicalizeProjectData({
    project, volumes, chapters, scenes, entities, documentVersions, canonFacts, storyEvents,
    characterStates, characterKnowledge, relationships, relationshipEvents, plotThreads,
    memorySources, aiCandidates, memoryProposals, memoryConflicts, editionRevisions,
  });
}

async function overlayCurrentView(data: ProjectData | undefined, currentView: Project): Promise<ProjectData> {
  const rows = await projectViewToRows(currentView);
  const existingChapters = new Map(data?.chapters.map(row => [row.id, row]) ?? []);
  rows.project.metadata = data?.project.metadata ?? {};
  rows.project.createdAt = data?.project.createdAt ?? rows.project.createdAt;
  rows.chapters = rows.chapters.map(row => ({
    ...row,
    currentVersionId: data
      ? (existingChapters.get(row.id)?.currentVersionId ?? row.currentVersionId)
      : undefined,
  }));
  const persistedCharacters = new Map(
    (data?.entities ?? []).filter((entity): entity is CharacterEntityRecord => entity.type === 'character')
      .map(entity => [entity.id, entity]),
  );
  rows.entities = rows.entities.map(entity => ({
    ...entity,
    aliases: persistedCharacters.get(entity.id)?.aliases ?? entity.aliases,
  }));
  const currentCharacterIds = new Set(rows.entities.map(entity => entity.id));
  const omittedPersistedCharacters = [...persistedCharacters.values()]
    .filter(entity => !currentCharacterIds.has(entity.id));
  const nonCharacterEntities = data?.entities.filter(entity => entity.type !== 'character') ?? [];
  const allEntities: StoryEntity[] = [...rows.entities, ...omittedPersistedCharacters, ...nonCharacterEntities];
  const documentVersions = data?.documentVersions ?? [];
  if (!data) {
    const createdAt = Date.now();
    const volumeById = new Map(rows.volumes.map(volume => [volume.id, volume]));
    for (const chapter of rows.chapters) {
      const volume = volumeById.get(chapter.volumeId);
      const versionId = crypto.randomUUID();
      chapter.currentVersionId = versionId;
      documentVersions.push({
        id: versionId,
        projectId: currentView.id,
        chapterId: chapter.id,
        revision: 1,
        content: chapter.content,
        contentHash: chapter.contentHash,
        wordCount: chapter.wordCount,
        reason: 'import',
        createdAt,
        createdBy: 'system',
        chapterTitle: chapter.title,
        volumeId: chapter.volumeId,
        chapterOrder: chapter.order,
        volumeTitle: volume?.title,
        volumeOrder: volume?.order,
        volumeTargetChapterCount: volume?.targetChapterCount,
      });
    }
  }
  const result: ProjectData = {
    project: rows.project,
    volumes: rows.volumes,
    chapters: rows.chapters,
    scenes: rows.scenes,
    entities: allEntities,
    documentVersions,
    canonFacts: data?.canonFacts ?? [],
    storyEvents: data?.storyEvents ?? [],
    characterStates: data?.characterStates ?? [],
    characterKnowledge: data?.characterKnowledge ?? [],
    relationships: data?.relationships ?? [],
    relationshipEvents: data?.relationshipEvents ?? [],
    plotThreads: data?.plotThreads ?? [],
    memorySources: data?.memorySources ?? [],
    aiCandidates: data?.aiCandidates ?? [],
    memoryProposals: data?.memoryProposals ?? [],
    memoryConflicts: data?.memoryConflicts ?? [],
    editionRevisions: data?.editionRevisions ?? [],
  };
  result.project.statistics.characterCount = allEntities.filter(entity => entity.type === 'character').length;
  result.project.aggregateHash = await hashProjectView(rowsToProjectView({
    project: result.project,
    volumes: result.volumes,
    chapters: result.chapters,
    scenes: result.scenes,
    entities: allEntities.filter((entity): entity is CharacterEntityRecord => entity.type === 'character'),
  }));
  return canonicalizeProjectData(result);
}

export class BackupService {
  constructor(
    readonly database: LightNovelStudioDatabase = db,
    private readonly downloader: BackupDownload = defaultDownload,
  ) {}

  async exportProject(
    projectId: string,
    currentView?: Project,
    options?: { includeDeleted?: boolean },
  ): Promise<ProjectBackupV1> {
    if (currentView && currentView.id !== projectId) throw new Error('当前内存作品与导出目标不一致。');
    let persisted: ProjectData | undefined;
    const warnings: string[] = [];
    try {
      persisted = await this.database.transaction('r', PROJECT_DATA_TABLES.map(name => this.database.table(name)),
        () => collectProjectData(this.database, projectId));
    } catch (error) {
      if (!currentView) throw error;
      warnings.push('数据库不可读：该应急备份仅包含当前内存作品，不包含历史版本与记忆。');
    }
    if (!persisted && !currentView) throw new Error('作品不存在，无法导出。');
    if (persisted?.project.deletedAt !== undefined && !currentView && !options?.includeDeleted) {
      throw new Error('回收站作品默认不导出。');
    }
    if (persisted && currentView) {
      const currentIds = new Set(currentView.characters.map(character => character.id));
      const retainedDeleted = persisted.entities.filter(entity => entity.type === 'character' && !currentIds.has(entity.id));
      if (retainedDeleted.length) {
        warnings.push('当前内存稿删除了仍在数据库中的角色；为保持正典引用完整，备份保留了这些角色。');
      }
    }
    const data = currentView ? await overlayCurrentView(persisted, currentView) : persisted!;
    await assertReferences(data);
    const backup: ProjectBackupV1 = {
      format: 'lightnovel-studio-project',
      formatVersion: 1,
      schemaVersion: CURRENT_SCHEMA_VERSION,
      exportedAt: new Date().toISOString(),
      appVersion: data.project.metadata.appVersion,
      counts: countsFor(data),
      project: data,
      checksum: { algorithm: 'SHA-256', value: await sha256(JSON.stringify(data)) },
      ...(warnings.length ? { warnings } : {}),
    };
    projectBackupSchema.parse(backup);
    return backup;
  }

  async createBackupFromView(project: Project, warnings: string[] = []): Promise<ProjectBackupV1> {
    const data = await overlayCurrentView(undefined, project);
    const backup: ProjectBackupV1 = {
      format: 'lightnovel-studio-project',
      formatVersion: 1,
      schemaVersion: CURRENT_SCHEMA_VERSION,
      exportedAt: new Date().toISOString(),
      counts: countsFor(data),
      project: data,
      checksum: { algorithm: 'SHA-256', value: await sha256(JSON.stringify(data)) },
      ...(warnings.length ? { warnings } : {}),
    };
    projectBackupSchema.parse(backup);
    await assertReferences(data);
    return backup;
  }

  async parseBackup(text: string): Promise<ParsedBackup> {
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      throw new Error('备份不是有效的 JSON 文件。');
    }
    // checksum 的协议明确基于 JSON.parse 后保留的原始键序；Zod 只做校验，
    // 不能用它按 schema 重建后的对象复算，否则合法的浏览器导出会误报。
    projectBackupSchema.parse(json);
    const backup = compatibleBackup(json as ProjectBackupV1);
    if (backup.schemaVersion > CURRENT_SCHEMA_VERSION) {
      throw new Error(`备份数据库版本 ${backup.schemaVersion} 高于当前支持版本 ${CURRENT_SCHEMA_VERSION}。`);
    }
    assertCounts(backup);
    await assertReferences(backup.project);
    const warnings = [...(backup.warnings ?? [])];
    if (backup.checksum) {
      const actual = await sha256(JSON.stringify(backup.project));
      if (actual !== backup.checksum.value) warnings.push('备份校验和不匹配，但结构与引用校验已通过。');
    }
    return { backup, warnings, preview: previewFor(backup.project) };
  }

  async importBackup(backup: ProjectBackupV1, options: ImportBackupOptions): Promise<{ projectId: string }> {
    projectBackupSchema.parse(backup);
    backup = compatibleBackup(backup);
    assertCounts(backup);
    await assertReferences(backup.project);
    if (options.mode === 'overwrite' && !options.targetProjectId) {
      throw new Error('覆盖导入必须明确指定目标作品。');
    }

    if (options.mode === 'overwrite') {
      const before = await this.exportProject(options.targetProjectId!);
      await this.downloadBackup(before, 'overwrite_');
    }

    const data = remapProjectData(backup.project, options.mode === 'overwrite' ? options.targetProjectId : undefined);
    if (options.mode === 'copy' && options.copyTitle) data.project.title = options.copyTitle;
    data.project.deletedAt = undefined;
    data.project.updatedAt = Date.now();
    const characterEntities = data.entities.filter((entity): entity is CharacterEntityRecord => (
      entity.type === 'character' && !!entity.profile
    ));
    data.project.aggregateHash = await hashProjectView(rowsToProjectView({
      project: data.project,
      volumes: data.volumes,
      chapters: data.chapters,
      scenes: data.scenes,
      entities: characterEntities,
    }));
    for (const c of data.aiCandidates) {
      if (isAppend(c.payload) && c.status === 'pending') c.status = 'stale';
      if (c.targetType !== 'edition' || c.status !== 'pending') continue;
      if (c.baseProjectHash !== backup.project.project.aggregateHash) { c.status = 'stale'; continue; }
      const payload = editionPayloadSchema.parse(c.payload);
      payload.base.projectHash = data.project.aggregateHash;
      c.baseProjectHash = data.project.aggregateHash;
      c.payload = payload;
    }
    await assertReferences(data);

    const tables = PROJECT_DATA_TABLES.map(name => this.database.table(name));
    await this.database.transaction('rw', tables, async () => {
      if (options.mode === 'overwrite') {
        for (const name of PROJECT_DATA_TABLES) {
          const table = this.database.table(name);
          if (name === 'projects') await table.delete(options.targetProjectId!);
          else await table.where('projectId').equals(options.targetProjectId!).delete();
        }
      }
      await this.database.projects.add(data.project);
      for (const key of DATA_ARRAY_KEYS) {
        if (data[key].length) await this.database.table(key).bulkAdd(data[key]);
      }
    });
    return { projectId: data.project.id };
  }

  /**
   * 按原样 ID、时间戳与回收站状态恢复完整备份，用于本地磁盘与浏览器双向同步。
   */
  async restoreExactBackup(backup: ProjectBackupV1, guard?: { expectedLocal?: string; diskChecksum?: string }): Promise<{ projectId: string }> {
    projectBackupSchema.parse(backup);
    backup = compatibleBackup(backup);
    assertCounts(backup);
    await assertReferences(backup.project);

    const data = canonicalizeProjectData(backup.project);
    const projectId = data.project.id;
    const tables = PROJECT_DATA_TABLES.map(name => this.database.table(name));
    await this.database.transaction('rw', [...tables, this.database.syncBases], async () => {
      if (guard) {
        const current = await collectProjectData(this.database, projectId);
        const fingerprint = current && sha256Sync(JSON.stringify(current));
        if (fingerprint !== guard.expectedLocal) throw new Error('同步时浏览器稿件发生变化，已阻止覆盖。');
        if (guard.diskChecksum) await this.database.syncBases.put({ projectId, checksum: guard.diskChecksum, localChecksum: sha256Sync(JSON.stringify(data)) });
      }
      for (const name of PROJECT_DATA_TABLES) {
        const table = this.database.table(name);
        if (name === 'projects') await table.delete(projectId);
        else await table.where('projectId').equals(projectId).delete();
      }
      await this.database.projects.add(data.project);
      for (const key of DATA_ARRAY_KEYS) {
        if (data[key].length) await this.database.table(key).bulkAdd(data[key]);
      }
    });
    return { projectId };
  }

  async downloadBackup(backup: ProjectBackupV1, prefix = ''): Promise<void> {
    projectBackupSchema.parse(backup);
    await this.downloader(backupFilename(backup, prefix), JSON.stringify(backup, null, 2));
  }

  preview(backup: ProjectBackupV1): BackupPreview {
    return previewFor(backup.project);
  }
}

export const backupService = new BackupService();
