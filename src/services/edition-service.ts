import { db } from '../database/db';
import { sha256Sync } from '../database/hash';
import { createVersionInCurrentTransaction } from '../database/version-repository';
import { editionPayloadSchema, editionRevisionSchema } from '../database/schemas';
import type { AICandidate, EditionRevision, SourceAnchor } from '../v2-types';
import type { EditionMode } from '../utils/edition-prompts';

export interface TextRange { start: number; end: number }
export interface EditionBase {
  projectId: string; chapterId: string; projectHash: string; sourceHash: string;
  source: SourceAnchor; targetId?: string; targetHash: string; range: TextRange; partial: boolean;
}

const tables = [db.projects, db.chapters, db.documentVersions, db.editionRevisions, db.aiCandidates];
const stale = '原文、译稿版本或作品设定已变化，请重新载入。';
const latest = (projectId: string, chapterId: string) => db.editionRevisions.where('[projectId+chapterId]')
  .equals([projectId, chapterId]).sortBy('revision').then(rows => rows.at(-1));

export async function editionHistory(projectId: string, chapterId: string) {
  return (await db.editionRevisions.where('[projectId+chapterId]').equals([projectId, chapterId]).sortBy('revision')).reverse();
}

function validateRange(text: string, range: TextRange, empty = false) {
  if (!Number.isSafeInteger(range.start) || !Number.isSafeInteger(range.end) || range.start < 0 || range.end > text.length
    || range.start > range.end || (!empty && !text.slice(range.start, range.end).trim())) throw new Error('请重新选择有效的文本范围');
}

export function beginEdition(projectId: string, chapterId: string, expected: string, targetId?: string,
  sourceRange?: TextRange, targetRange?: TextRange, expectedProjectHash?: string): Promise<EditionBase> {
  return db.transaction('rw', tables, async () => {
    const [project, chapter, target] = await Promise.all([db.projects.get(projectId), db.chapters.get(chapterId), latest(projectId, chapterId)]);
    if (!project || project.deletedAt !== undefined || !chapter || chapter.projectId !== projectId) throw new Error('目标章节不属于当前作品');
    if (chapter.content !== expected || target?.id !== targetId || (expectedProjectHash && project.aggregateHash !== expectedProjectHash)) throw new Error(stale);
    if (Boolean(sourceRange) !== Boolean(targetRange) || (targetRange && !target)) throw new Error('局部重译须同时选择原文和已有译稿');
    const source = sourceRange ?? { start: 0, end: expected.length };
    const range = targetRange ?? { start: 0, end: target?.content.length ?? 0 };
    validateRange(expected, source);
    validateRange(target?.content ?? '', range, !target);
    let version = chapter.currentVersionId && await db.documentVersions.get(chapter.currentVersionId);
    if (chapter.currentVersionId && (!version || version.chapterId !== chapterId || version.projectId !== projectId)) throw new Error('原稿版本引用无效');
    if (chapter.contentHash !== sha256Sync(expected)) throw new Error('原稿校验失败');
    if (!version || version.contentHash !== chapter.contentHash || version.content !== expected) {
      version = await createVersionInCurrentTransaction(db, {
        projectId, chapterId, content: expected, reason: 'manual_snapshot', note: '双语对照原文',
        parentVersionId: chapter.currentVersionId, chapterTitle: chapter.title, chapterOrder: chapter.order, volumeId: chapter.volumeId,
      });
      await db.chapters.update(chapterId, { currentVersionId: version.id });
    }
    const quote = expected.slice(source.start, source.end);
    return {
      projectId, chapterId, projectHash: project.aggregateHash, sourceHash: chapter.contentHash,
      source: { documentVersionId: version.id, chapterId, startOffset: source.start, endOffset: source.end,
        paragraphIndex: expected.slice(0, source.start).split('\n').length - 1, quote, quoteHash: sha256Sync(quote) },
      targetId: target?.id, targetHash: target?.contentHash ?? sha256Sync(''), range, partial: !!sourceRange,
    };
  });
}

export async function verifyEdition(base: EditionBase, original = false) {
  const { projectId, chapterId, source } = base;
  const [project, chapter, version, target] = await Promise.all([db.projects.get(projectId), db.chapters.get(chapterId),
    db.documentVersions.get(source.documentVersionId), latest(projectId, chapterId)]);
  if (!project || project.lang !== (original ? 'ja' : 'zh') || project.deletedAt !== undefined || project.aggregateHash !== base.projectHash
    || !chapter || chapter.projectId !== projectId || chapter.contentHash !== base.sourceHash || chapter.currentVersionId !== source.documentVersionId
    || version?.chapterId !== chapterId || version.projectId !== projectId || version.content !== chapter.content || source.chapterId !== chapterId
    || source.endOffset > chapter.content.length || chapter.content.slice(source.startOffset, source.endOffset) !== source.quote
    || !source.quote.trim() || sha256Sync(source.quote) !== source.quoteHash || chapter.content.slice(0, source.startOffset).split('\n').length - 1 !== source.paragraphIndex
    || target?.id !== base.targetId || (target?.contentHash ?? sha256Sync('')) !== base.targetHash) throw new Error(stale);
  if (base.partial && !target) throw new Error('没有可替换的日文修订');
  validateRange(target?.content ?? '', base.range, !target);
  if (!base.partial && (base.range.start !== 0 || base.range.end !== (target?.content.length ?? 0) || source.quote !== chapter.content)) throw new Error('整章范围不一致');
  return target;
}

export function proposeEdition(base: EditionBase, replacement: string, mode: EditionMode | 'proofread',
  info?: Pick<AICandidate, 'modelInfo' | 'usage'>, note = ''): Promise<AICandidate> {
  return db.transaction('rw', tables, async () => {
    await verifyEdition(base);
    if (!replacement.trim()) throw new Error('译文为空，未创建候选');
    const payload = editionPayloadSchema.parse({ base, replacement, mode, note });
    const candidate: AICandidate = {
      id: crypto.randomUUID(), projectId: base.projectId, targetId: base.chapterId, targetType: 'edition',
      taskType: mode === 'proofread' ? 'jp_proofread' : 'jp_translation', status: 'pending', payload,
      baseVersionId: base.source.documentVersionId, baseContentHash: base.sourceHash, baseProjectHash: base.projectHash,
      createdAt: Date.now(), updatedAt: Date.now(), modelInfo: info?.modelInfo, usage: info?.usage,
    };
    await db.aiCandidates.add(candidate);
    return candidate;
  });
}

async function append(base: EditionBase, replacement: string, reason: EditionRevision['reason'], candidateId?: string, restoreId?: string) {
  const parent = await verifyEdition(base);
  const restored = restoreId ? await db.editionRevisions.get(restoreId) : undefined;
  if (restoreId && (!restored || restored.projectId !== base.projectId || restored.chapterId !== base.chapterId)) throw new Error('历史修订不属于当前章节');
  const old = parent?.content ?? '';
  const content = restored?.content ?? (old.slice(0, base.range.start) + replacement + old.slice(base.range.end));
  if (!content.trim() || (!restored && !replacement.trim())) throw new Error('不能保存空白译文');
  const inherited = restored ?? (reason === 'manual' || reason === 'proofread' ? parent : undefined);
  const revision = editionRevisionSchema.parse({
    id: crypto.randomUUID(), projectId: base.projectId, chapterId: base.chapterId, revision: (parent?.revision ?? 0) + 1,
    parentId: parent?.id, source: inherited?.source ?? base.source, createdAt: Date.now(), reason, candidateId,
    targetStart: inherited ? 0 : base.range.start, targetEnd: inherited ? content.length : base.range.start + replacement.length,
    content, contentHash: sha256Sync(content), partial: inherited?.partial ?? base.partial,
  });
  await db.editionRevisions.add(revision);
  await db.aiCandidates.where('targetId').equals(base.chapterId).and(c => c.projectId === base.projectId && c.targetType === 'edition'
    && c.id !== candidateId && c.status === 'pending').modify({ status: 'stale', updatedAt: Date.now() });
  return revision;
}

export function saveEdition(base: EditionBase, content: string, restoreId?: string): Promise<EditionRevision> {
  return db.transaction('rw', tables, () => append(base, content, restoreId ? 'restore' : 'manual', undefined, restoreId));
}

export function acceptEdition(projectId: string, candidateId: string): Promise<EditionRevision> {
  return db.transaction('rw', tables, async () => {
    const c = await db.aiCandidates.get(candidateId);
    if (!c || c.projectId !== projectId || c.targetType !== 'edition' || !c.targetId) throw new Error('译稿候选不属于当前作品');
    if (c.status === 'accepted') {
      const previous = await db.editionRevisions.where('chapterId').equals(c.targetId).and(r => r.projectId === projectId && r.candidateId === candidateId).first();
      if (previous) return previous;
    }
    if (c.status !== 'pending') throw new Error('候选已过期或已处理');
    const { base, replacement, mode } = editionPayloadSchema.parse(c.payload);
    if (base.projectId !== projectId || base.chapterId !== c.targetId || base.source.documentVersionId !== c.baseVersionId
      || c.baseContentHash !== base.sourceHash || c.baseProjectHash !== base.projectHash) throw new Error('候选基准不匹配');
    const revision = await append(base, replacement, mode === 'proofread' ? 'proofread' : 'translation', c.id);
    await db.aiCandidates.update(c.id, { status: 'accepted', acceptedAt: Date.now(), updatedAt: Date.now() });
    return revision;
  });
}
