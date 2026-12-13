import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../src/llm', () => ({
  gen: vi.fn(),
  genWithMeta: vi.fn(),
  clearGenerationResults: vi.fn(),
  consumeGenerationResults: vi.fn(() => ({})),
}));

import { genWithMeta } from '../../src/llm';
import { db } from '../../src/database/db';
import { sha256Sync } from '../../src/database/hash';
import {
  extractChaptersMemoryBatch,
  extractSingleChapterMemory,
  prepareMemoryExtraction,
  inferMemoryExtraction,
  commitMemoryExtraction,
  getChapterMemoryDiff,
  getProjectMemorySyncStatuses,
} from '../../src/services/memory-extract-workflow';
import { memoryService } from '../../src/services/memory-service';
import type { Chapter } from '../../src/types';
import type { ChapterRecord, DocumentVersion, ProjectRecord, VolumeRecord } from '../../src/v2-types';

const makeProject = (id = 'p1'): ProjectRecord => ({
  id,
  schemaVersion: 3,
  title: 'Test Novel',
  genre: 'fantasy',
  lang: 'zh',
  summary: '',
  aggregateHash: 'h',
  planning: { storyOutline: '', theme: '', emotionCurve: '', foreshadowing: '', targetLength: '' },
  world: { overview: '', geography: '', organizations: '', magicSystem: '', constraints: '', era: '', notes: '' },
  metadata: {},
  statistics: { volumeCount: 1, chapterCount: 3, sceneCount: 0, characterCount: 1, wordCount: 0, completedChapterCount: 0 },
  createdAt: 1,
  updatedAt: 1,
});

const makeVolume = (id = 'vol1', projectId = 'p1'): VolumeRecord => ({
  id,
  projectId,
  order: 0,
  viewNumber: 1,
  title: '第一卷',
  outline: '',
  outlineStale: false,
  targetChapterCount: 3,
  createdAt: 1,
  updatedAt: 1,
});

const makeVersion = (id: string, chapterId: string, revision: number, content: string): DocumentVersion => ({
  id,
  projectId: 'p1',
  chapterId,
  revision,
  content,
  contentHash: sha256Sync(content),
  wordCount: content.length,
  reason: 'manual_snapshot',
  createdAt: revision * 1000,
  createdBy: 'user',
});

const makeChapterRecord = (id: string, order: number, title: string, content: string, versionId?: string, status: ChapterRecord['status'] = 'draft'): ChapterRecord => ({
  id,
  projectId: 'p1',
  volumeId: 'vol1',
  order,
  viewNumber: order + 1,
  title,
  summary: '',
  outlineStale: false,
  content,
  contentHash: sha256Sync(content),
  wordCount: content.length,
  status,
  currentVersionId: versionId,
  createdAt: 1,
  updatedAt: 1,
});

const toViewChapter = (row: ChapterRecord): Chapter => ({
  id: row.id,
  volumeId: row.volumeId,
  number: row.viewNumber ?? row.order + 1,
  title: row.title,
  summary: row.summary,
  content: row.content,
  wordCount: row.wordCount,
  status: row.status === 'complete' ? 'complete' : 'draft',
  createdAt: new Date(row.createdAt).toISOString(),
  scenes: [],
});

describe('memory-extract-workflow (batch + diff incremental)', () => {
  beforeEach(async () => {
    await db.delete();
    await db.open();
    vi.mocked(genWithMeta).mockReset();
  });

  it('tracks chapter sync statuses (never / synced / modified), computes diff indices, and detects affected confirmed facts', async () => {
    await db.projects.put(makeProject());
    await db.entities.put({
      id: 'linye',
      projectId: 'p1',
      type: 'character',
      canonicalName: '林夜',
      aliases: [],
      createdAt: 1,
      updatedAt: 1,
    });

    const c1Old = '第一段：清晨出发。\n\n第二段：林夜手持生锈的铁剑。';
    const c1New = '第一段：清晨出发。\n\n第二段：林夜换上了璀璨的星银长剑。\n\n第三段：苏晴在城门外等待。';
    const c2Text = '第二章内容保持不变。';
    const c3Text = '第三章从未提取过。';

    const v1 = makeVersion('v1', 'c1', 1, c1Old);
    const v2 = makeVersion('v2', 'c2', 1, c2Text);
    const v3 = makeVersion('v3', 'c3', 1, c3Text);
    await db.documentVersions.bulkPut([v1, v2, v3]);

    const c1Row = makeChapterRecord('c1', 0, '第一章', c1New, 'v1', 'complete');
    const c2Row = makeChapterRecord('c2', 1, '第二章', c2Text, 'v2', 'complete');
    const c3Row = makeChapterRecord('c3', 2, '第三章', c3Text, 'v3', 'draft');
    await db.chapters.bulkPut([c1Row, c2Row, c3Row]);

    await db.aiCandidates.bulkPut([
      {
        id: 'cand-c1',
        projectId: 'p1',
        taskType: 'memory_extract',
        targetType: 'memory',
        targetId: 'v1',
        baseVersionId: 'v1',
        payload: { proposals: [] },
        status: 'partially_accepted',
        createdAt: 5000,
        updatedAt: 5000,
      },
      {
        id: 'cand-c2',
        projectId: 'p1',
        taskType: 'memory_extract',
        targetType: 'memory',
        targetId: 'v2',
        baseVersionId: 'v2',
        payload: { proposals: [] },
        status: 'pending',
        createdAt: 6000,
        updatedAt: 6000,
      },
    ]);

    const brokenQuote = '林夜手持生锈的铁剑。';
    await db.canonFacts.put({
      id: 'fact-sword',
      projectId: 'p1',
      subjectEntityId: 'linye',
      predicate: '武器',
      objectValue: '生锈的铁剑',
      status: 'confirmed',
      importance: 'high',
      sourceIds: ['src-sword'],
      createdAt: 100,
      updatedAt: 100,
    });
    await db.memorySources.put({
      id: 'src-sword',
      projectId: 'p1',
      documentVersionId: 'v1',
      chapterId: 'c1',
      paragraphIndex: 1,
      recordType: 'canon_fact',
      recordId: 'fact-sword',
      anchor: {
        documentVersionId: 'v1',
        chapterId: 'c1',
        paragraphIndex: 1,
        startOffset: c1Old.indexOf(brokenQuote),
        endOffset: c1Old.indexOf(brokenQuote) + brokenQuote.length,
        quote: brokenQuote,
        quoteHash: sha256Sync(brokenQuote),
      },
      createdAt: 100,
      updatedAt: 100,
    });

    const statuses = await getProjectMemorySyncStatuses('p1', [
      toViewChapter(c1Row),
      toViewChapter(c2Row),
      toViewChapter(c3Row),
    ]);
    expect(statuses.map(s => [s.chapterId, s.syncStatus])).toEqual([
      ['c1', 'modified'],
      ['c2', 'synced'],
      ['c3', 'never'],
    ]);
    expect(statuses[0].addedParagraphs).toBe(2);
    expect(statuses[0].removedParagraphs).toBe(1);

    const detail = await getChapterMemoryDiff('p1', 'c1');
    expect(detail?.syncStatus).toBe('modified');
    expect(detail?.addedParagraphIndices).toEqual([1, 2]);
    expect(detail?.removedExcerpts).toEqual(['第二段：林夜手持生锈的铁剑。']);
    expect(detail?.affectedMemories).toHaveLength(1);
    expect(detail?.affectedMemories[0]).toMatchObject({
      recordId: 'fact-sword',
      quotedText: brokenQuote,
    });
  });

  async function prepareResult(signal?: AbortSignal) {
    await db.projects.put(makeProject());
    await db.chapters.put(makeChapterRecord('c1', 0, '雨', '雨停了。', 'v1', 'complete'));
    await db.documentVersions.put(makeVersion('v1', 'c1', 1, '雨停了。'));
    const prepared = await prepareMemoryExtraction('p1', 'c1', { signal });
    if ('skipped' in prepared) throw new Error('unexpected skip');
    vi.mocked(genWithMeta).mockResolvedValueOnce({ text: '{"proposals":[]}', model: 'mock', provider: 'custom', durationMs: 12 });
    return prepared;
  }

  async function pendingResult() {
    return inferMemoryExtraction(await prepareResult());
  }

  it('retains cancellation from preparation even if inference is passed a different signal', async () => {
    const controller = new AbortController();
    const prepared = await prepareResult(controller.signal);
    controller.abort();
    await expect(inferMemoryExtraction(prepared, new AbortController().signal)).rejects.toMatchObject({ name: 'AbortError' });
    expect(genWithMeta).not.toHaveBeenCalled();
  });

  it.each(['prepare', 'infer'])('keeps the %s signal when committing without a signal', async stage => {
    const controller = new AbortController();
    const prepared = await prepareResult(stage === 'prepare' ? controller.signal : undefined);
    const result = await inferMemoryExtraction(prepared, stage === 'infer' ? controller.signal : undefined);
    controller.abort();
    await expect(commitMemoryExtraction(result)).rejects.toMatchObject({ name: 'AbortError' });
    expect(await db.aiCandidates.count()).toBe(0);
  });

  it.each(['language', 'deletion'])('blocks requests after a project %s change between stages', async change => {
    const prepared = await prepareResult();
    await db.projects.update('p1', change === 'language' ? { lang: 'ja' } : { deletedAt: 1 });
    await expect(inferMemoryExtraction(prepared)).rejects.toThrow(/变化|不存在/);
    expect(genWithMeta).not.toHaveBeenCalled();
  });

  it('does not send a repair request if the project changed while awaiting invalid output', async () => {
    const prepared = await prepareResult();
    vi.mocked(genWithMeta).mockReset().mockImplementationOnce(async () => {
      await db.projects.update('p1', { lang: 'ja' });
      return { text: 'not JSON', model: 'mock', provider: 'custom', durationMs: 1 };
    });
    await expect(inferMemoryExtraction(prepared)).rejects.toThrow(/变化/);
    expect(genWithMeta).toHaveBeenCalledOnce();
  });

  it('does not reinsert an already reused candidate rejected before commit', async () => {
    const prepared = await prepareResult();
    const first = await commitMemoryExtraction(await inferMemoryExtraction(prepared));
    const reused = await inferMemoryExtraction(prepared);
    expect(reused.run.candidateId).toBe(first.candidateId);
    expect(genWithMeta).toHaveBeenCalledOnce();
    await db.aiCandidates.update(first.candidateId!, { status: 'rejected' });
    await expect(commitMemoryExtraction(reused)).rejects.toThrow(/候选/);
    expect(await db.aiCandidates.count()).toBe(1);
  });

  it('defers persistence, allows other chapter edits, and commits concurrent results once', async () => {
    const result = await pendingResult();
    expect(await db.aiCandidates.count()).toBe(0);
    await db.chapters.put(makeChapterRecord('c2', 1, '晴', '新稿'));
    await db.projects.update('p1', { aggregateHash: 'changed' });
    const [a, b] = await Promise.all([commitMemoryExtraction(result), commitMemoryExtraction(result)]);
    expect(a.candidateId).toBe(b.candidateId);
    expect(await db.aiCandidates.count()).toBe(1);
    expect((await db.aiCandidates.get(a.candidateId!))?.modelInfo?.model).toBe('mock');
    expect(await db.memoryProposals.count()).toBe(0);
    expect(genWithMeta).toHaveBeenCalledTimes(1);
  });

  it('rejects cancellation, revoked completion, changed input dependencies and outdated source', async () => {
    const result = await pendingResult();
    await expect(commitMemoryExtraction(result, AbortSignal.abort())).rejects.toMatchObject({ name: 'AbortError' });
    await db.chapters.update('c1', { status: 'draft' });
    await expect(commitMemoryExtraction(result)).rejects.toThrow(/变化/);
    await db.chapters.update('c1', { status: 'complete' });
    await db.entities.put({ id: 'e', projectId: 'p1', type: 'character', canonicalName: '夜', aliases: [], createdAt: 1, updatedAt: 1 });
    await expect(commitMemoryExtraction(result)).rejects.toThrow(/变化/);
    await db.entities.delete('e');
    await db.chapters.update('c1', { content: '改稿' });
    await expect(commitMemoryExtraction(result)).rejects.toThrow(/变化/);
    expect(await db.aiCandidates.count()).toBe(0);
  });

  it('rejects renumbering, moving and same-text version changes at commit', async () => {
    const result = await pendingResult();
    await db.chapters.update('c1', { viewNumber: 2 });
    await expect(commitMemoryExtraction(result)).rejects.toThrow(/变化/);
    await db.chapters.update('c1', { viewNumber: 1, volumeId: 'vol2' });
    await expect(commitMemoryExtraction(result)).rejects.toThrow(/变化/);
    await db.documentVersions.put(makeVersion('v2', 'c1', 2, '雨停了。'));
    await db.chapters.update('c1', { volumeId: 'vol1', currentVersionId: 'v2' });
    await expect(commitMemoryExtraction(result)).rejects.toThrow(/变化/);
    expect(await db.aiCandidates.count()).toBe(0);
  });

  it('does not commit an incremental result after its baseline is rejected', async () => {
    const first = await commitMemoryExtraction(await pendingResult());
    const version = makeVersion('v2', 'c1', 2, '又下雨了。');
    await db.documentVersions.add(version);
    await db.chapters.update('c1', { currentVersionId: version.id, content: version.content, contentHash: version.contentHash });
    const prepared = await prepareMemoryExtraction('p1', 'c1');
    if ('skipped' in prepared) throw new Error('unexpected skip');
    expect(prepared.input.diffContext?.previousVersionId).toBe('v1');
    vi.mocked(genWithMeta).mockResolvedValueOnce({ text: '{"proposals":[]}', model: 'mock', provider: 'custom', durationMs: 12 });
    const result = await inferMemoryExtraction(prepared);
    await db.aiCandidates.update(first.candidateId!, { status: 'rejected' });
    await expect(commitMemoryExtraction(result)).rejects.toThrow(/增量提取基准/);
    expect(await db.aiCandidates.count()).toBe(1);
  });

  it('runs incremental extraction with diffContext and anchors evidence onto the new immutable version', async () => {
    await db.projects.put(makeProject());
    await db.volumes.put(makeVolume());
    await db.entities.put({
      id: 'linye',
      projectId: 'p1',
      type: 'character',
      canonicalName: '林夜',
      aliases: [],
      createdAt: 1,
      updatedAt: 1,
    });

    const oldText = '旧正文第一段：雨停了。\n\n旧正文第二段：林夜决定离开王城。';
    const newText = '旧正文第一段：雨停了。\n\n新正文第二段：林夜决定留在王城调查真相。';
    const vOld = makeVersion('v-old', 'c1', 1, oldText);
    await db.documentVersions.put(vOld);
    await db.chapters.put(makeChapterRecord('c1', 0, '雨后抉择', newText, 'v-old'));
    await db.aiCandidates.put({
      id: 'cand-old',
      projectId: 'p1',
      taskType: 'memory_extract',
      targetType: 'memory',
      targetId: 'v-old',
      baseVersionId: 'v-old',
      payload: { proposals: [] },
      status: 'pending',
      createdAt: 4000,
      updatedAt: 4000,
    });

    vi.mocked(genWithMeta).mockResolvedValueOnce({
      text: JSON.stringify({
        proposals: [{
          proposedRecordType: 'canon_fact',
          proposedPayload: { subjectEntityId: 'linye', predicate: '动向', objectValue: '留在王城调查真相' },
          sources: [{ paragraphIndex: 1, quote: '新正文第二段：林夜决定留在王城调查真相。' }],
        }],
      }),
      model: 'mock',
      provider: 'custom',
      durationMs: 12,
    });

    const result = await extractSingleChapterMemory('p1', 'c1', { mode: 'auto' });
    expect(result.skipped).toBe(false);
    expect(result.modeUsed).toBe('incremental');
    expect(result.proposalCount).toBe(1);
    expect(result.diffSummary).toMatchObject({ addedParagraphs: 1, removedParagraphs: 1 });
    const repeated = await extractSingleChapterMemory('p1', 'c1', { mode: 'full' });
    expect(repeated.skipReason).toBe('synced');
    expect(vi.mocked(genWithMeta)).toHaveBeenCalledTimes(1);

    const prompt = vi.mocked(genWithMeta).mock.calls[0][0];
    expect(prompt).toContain('增量变更比对模式');
    expect(prompt).toContain('[P1]');
    expect(prompt).toContain('旧正文第二段：林夜决定离开王城。');

    const candidate = await db.aiCandidates.get(result.candidateId!);
    const anchor = (candidate!.payload as { proposals: Array<{ sources: Array<any> }> }).proposals[0].sources[0];
    expect(anchor.documentVersionId).not.toBe('v-old');
    await expect(memoryService.validateEvidence('p1', anchor)).resolves.toMatchObject({ valid: true });
  });

  it('batch-extracts chapters, skips synced chapters, isolates errors, and respects AbortSignal', async () => {
    await db.projects.put(makeProject());
    await db.volumes.put(makeVolume());
    const c1Text = '第一章已提取且未改。';
    const c2Text = '第二章等待提取，主人公捡起一枚金币。';
    const c3Text = '第三章等待提取，夜幕降临钟楼。';
    const v1 = makeVersion('v1', 'c1', 1, c1Text);
    const v2 = makeVersion('v2', 'c2', 1, c2Text);
    const v3 = makeVersion('v3', 'c3', 1, c3Text);
    await db.documentVersions.bulkPut([v1, v2, v3]);
    await db.chapters.bulkPut([
      makeChapterRecord('c1', 0, '第一章', c1Text, 'v1', 'complete'),
      makeChapterRecord('c2', 1, '第二章', c2Text, 'v2', 'complete'),
      makeChapterRecord('c3', 2, '第三章', c3Text, 'v3', 'draft'),
    ]);
    await db.aiCandidates.put({
      id: 'cand-c1',
      projectId: 'p1',
      taskType: 'memory_extract',
      targetType: 'memory',
      targetId: 'v1',
      baseVersionId: 'v1',
      payload: { proposals: [] },
      status: 'pending',
      createdAt: 2000,
      updatedAt: 2000,
    });

    vi.mocked(genWithMeta)
      .mockRejectedValueOnce(new Error('模拟第二章网络超时'))
      .mockResolvedValueOnce({
        text: JSON.stringify({
          proposals: [{
            proposedRecordType: 'story_event',
            proposedPayload: { title: '夜幕钟楼', summary: '夜幕降临钟楼', storyTime: { timelineId: 'main', order: 3 }, participantEntityIds: [] },
            sources: [{ paragraphIndex: 0, quote: '第三章等待提取，夜幕降临钟楼。' }],
          }],
        }),
        model: 'mock',
        provider: 'custom',
        durationMs: 10,
      });

    const progressTitles: string[] = [];
    const batch = await extractChaptersMemoryBatch('p1', ['c1', 'c2', 'c3'], {
      skipSynced: true,
      onProgress: p => progressTitles.push(p.chapterTitle),
    });

    expect(progressTitles).toEqual(['第一章', '第二章', '第三章']);
    expect(batch.skippedChapters).toBe(1);
    expect(batch.failedChapters).toBe(1);
    expect(batch.processedChapters).toBe(1);
    expect(batch.totalProposals).toBe(1);
    expect(batch.warnings).toHaveLength(1);
    expect(batch.warnings[0]).toContain('第二章');

    // AbortSignal stops immediately before calling LLM
    vi.mocked(genWithMeta).mockReset();
    const controller = new AbortController();
    controller.abort();
    const aborted = await extractChaptersMemoryBatch('p1', ['c2', 'c3'], { signal: controller.signal });
    expect(aborted.processedChapters).toBe(0);
    expect(genWithMeta).not.toHaveBeenCalled();
  });

  it('normalizes date-encoded storyTime.order emitted by LLM back to chapter number while keeping label', async () => {
    await db.projects.put(makeProject());
    await db.volumes.put(makeVolume());
    const content = '初诣这一天，悠真与莉央并肩走在神社石阶上。';
    const v30 = makeVersion('v30', 'c30', 1, content);
    await db.documentVersions.put(v30);
    await db.chapters.put({
      ...makeChapterRecord('c30', 29, '第三十章', content, 'v30', 'complete'),
      viewNumber: 30,
    });

    vi.mocked(genWithMeta).mockResolvedValueOnce({
      text: JSON.stringify({
        proposals: [{
          proposedRecordType: 'character_state',
          proposedPayload: {
            characterEntityId: 'char-yuma',
            storyTime: { timelineId: 'main', order: 20170101, label: '2017年1月1日午後・初詣中' },
            emotionalCondition: '安らぎを感じている',
            currentGoals: [],
            inventoryEntityIds: [],
          },
          sources: [{ paragraphIndex: 0, quote: '初诣这一天，悠真与莉央并肩走在神社石阶上。' }],
        }],
      }),
      model: 'mock',
      provider: 'custom',
      durationMs: 12,
    });

    const result = await extractSingleChapterMemory('p1', 'c30', { mode: 'full' });
    const prompt = vi.mocked(genWithMeta).mock.calls[0][0];
    expect(prompt).toContain('严禁将日期写成整数填入 order');
    expect(result.warnings.some(w => w.includes('故事序值'))).toBe(true);

    const candidate = await db.aiCandidates.get(result.candidateId!);
    const payload = candidate!.payload as {
      proposals: Array<{ proposedPayload: { storyTime: { order: number; label?: string } } }>;
    };
    expect(payload.proposals[0].proposedPayload.storyTime.order).toBe(30);
    expect(payload.proposals[0].proposedPayload.storyTime.label).toBe('2017年1月1日午後・初詣中');
  });
});
