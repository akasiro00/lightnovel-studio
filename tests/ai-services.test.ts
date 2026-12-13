import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/llm', () => ({
  gen: vi.fn(), genWithMeta: vi.fn(), clearGenerationResults: vi.fn(), consumeGenerationResults: vi.fn(() => ({})),
}));

import { genWithMeta } from '../src/llm';
import { db } from '../src/database/db';
import { sha256, sha256Sync } from '../src/database/hash';
import { candidateService } from '../src/services/candidate-service';
import { taskRunner } from '../src/services/task-runner';
import { projectService } from '../src/services/project-service';
import { memoryService } from '../src/services/memory-service';
import type { ChapterRecord, ProjectRecord } from '../src/v2-types';
import type { Project } from '../src/types';

const projectRecord = (aggregateHash = 'hash'): ProjectRecord => ({
  id: 'p1', schemaVersion: 3, title: 'Test', genre: 'fantasy', lang: 'zh', summary: '', aggregateHash,
  planning: { storyOutline: '', theme: '', emotionCurve: '', foreshadowing: '', targetLength: '' },
  world: { overview: '', geography: '', organizations: '', magicSystem: '', constraints: '', era: '', notes: '' },
  metadata: {}, statistics: { volumeCount: 0, chapterCount: 1, sceneCount: 0, characterCount: 0, wordCount: 3, completedChapterCount: 0 },
  createdAt: 1, updatedAt: 1,
});

const projectView = (): Project => ({
  id: 'p1', title: 'Test', genre: 'fantasy', lang: 'zh', summary: '', theme: '', storyOutline: '',
  emotionCurve: '', targetLength: '', foreshadowing: '', createdAt: new Date(1).toISOString(), updatedAt: new Date(1).toISOString(),
  world: { overview: '', geography: '', organizations: '', magicSystem: '', constraints: '', era: '', notes: '' },
  characters: [],
  volumes: [{ id: 'vol1', number: 1, title: 'Volume', outline: '', targetChapterCount: 1 }],
  chapters: [{ id: 'c1', volumeId: 'vol1', number: 1, title: 'Chapter', summary: '', content: 'old', wordCount: 3,
    createdAt: new Date(1).toISOString(), scenes: [{ id: 's1', title: 'Scene', location: '', time: '', pov: '', characters: '',
      events: '', emotion: '', keyDialogue: '', foreshadowing: '' }] }],
});

describe('AI candidates and task validation', () => {
  beforeEach(async () => {
    await db.delete(); await db.open(); vi.mocked(genWithMeta).mockReset();
  });

  it('marks a prose candidate stale when manual content changed without a new version id', async () => {
    const oldHash = await sha256('old');
    const chapter: ChapterRecord = {
      id: 'c1', projectId: 'p1', volumeId: 'v1', order: 0, title: 'Chapter', summary: '', outlineStale: false,
      content: 'old', contentHash: oldHash, wordCount: 3, status: 'draft', currentVersionId: 'v-current', createdAt: 1, updatedAt: 1,
    };
    await db.projects.put(projectRecord()); await db.chapters.put(chapter);
    const candidate = await candidateService.create({ projectId: 'p1', taskType: 'draft_scene', targetType: 'chapter', targetId: 'c1', payload: { content: 'AI' } });
    await db.chapters.update('c1', { content: 'manual edit', contentHash: await sha256('manual edit') });
    await expect(candidateService.accept(candidate.id)).rejects.toThrow();
    expect((await db.aiCandidates.get(candidate.id))?.status).toBe('stale');
    expect((await db.chapters.get('c1'))?.content).toBe('manual edit');
  });

  it('blocks candidate creation in editor mode before validation or persistence', async () => {
    const record = projectRecord();
    record.planning.collaborationMode = 'editor';
    await db.projects.put(record);
    await expect(candidateService.create({ projectId: 'p1', taskType: 'chapter_draft', targetType: 'chapter',
      targetId: 'missing', payload: { content: 'AI draft' } })).rejects.toThrow(/编辑陪写/);
    expect(await db.aiCandidates.count()).toBe(0);
  });

  it('blocks applying an older draft after collaboration mode changes to editor', async () => {
    const record = projectRecord();
    await db.projects.put(record);
    const content = 'old';
    await db.chapters.put({ id: 'c1', projectId: 'p1', volumeId: 'v1', order: 0, title: 'Chapter', summary: '',
      outlineStale: false, content, contentHash: await sha256(content), wordCount: 3, status: 'draft',
      currentVersionId: 'v-current', createdAt: 1, updatedAt: 1 });
    const candidate = await candidateService.create({ projectId: 'p1', taskType: 'chapter_draft', targetType: 'chapter',
      targetId: 'c1', payload: { content: 'AI draft' } });
    await db.projects.update('p1', { planning: { ...record.planning, collaborationMode: 'editor' } });
    await expect(candidateService.accept(candidate.id)).rejects.toThrow(/编辑陪写/);
    expect((await db.aiCandidates.get(candidate.id))?.status).toBe('pending');
    expect((await db.chapters.get('c1'))?.content).toBe(content);
  });

  it('repairs invalid memory extraction once and fills immutable source ids and hashes in code', async () => {
    const content = 'Alice owns the key.';
    await db.projects.put(projectRecord());
    await db.documentVersions.put({ id: 'v1', projectId: 'p1', chapterId: 'c1', revision: 1, content,
      contentHash: await sha256(content), wordCount: content.length, reason: 'manual_snapshot', createdAt: 1, createdBy: 'user' });
    const resultMeta = (text: string) => ({ text, model: 'fake', provider: 'custom' as const, durationMs: 1 });
    vi.mocked(genWithMeta)
      .mockResolvedValueOnce(resultMeta('{"proposals":[{"proposedRecordType":"canon_fact"}]}'))
      .mockResolvedValueOnce(resultMeta(JSON.stringify({ proposals: [{ proposedRecordType: 'canon_fact',
        proposedPayload: { subjectEntityId: 'alice', predicate: 'owns', objectValue: 'key' },
        sources: [{ quote: 'Alice owns the key.', startOffset: 0, endOffset: content.length }] }] })));
    const result = await taskRunner.run('memory_extract', { documentVersionId: 'v1', chapterId: 'c1', content }, { projectId: 'p1' }, { targetType: 'memory' });
    expect(genWithMeta).toHaveBeenCalledTimes(2);
    expect(result.warnings).toHaveLength(1);
    const source = (result.output as any).proposals[0].sources[0];
    expect(source.documentVersionId).toBe('v1');
    expect(source.chapterId).toBe('c1');
    expect(source.quoteHash).toBe(await sha256(source.quote));
    expect((await db.aiCandidates.get(result.candidateId!))?.status).toBe('pending');
  });

  it('rejects a malformed project snapshot without persisting a candidate', async () => {
    await db.projects.put(projectRecord());
    await expect(candidateService.create({
      projectId: 'p1', taskType: 'story_outline', targetType: 'outline',
      payload: { kind: 'project_snapshot', project: { id: 'p1', title: 'broken' } },
    })).rejects.toThrow();
    expect(await db.aiCandidates.count()).toBe(0);
  });

  it('accepting a scene plan refreshes the aggregate hash and stales older outline candidates', async () => {
    const view = await projectService.saveAggregate(projectView());
    const beforeHash = await projectService.getAggregateHash(view.id);
    const outline = await candidateService.create({ projectId: view.id, taskType: 'story_outline', targetType: 'outline',
      targetId: view.id, baseProjectHash: beforeHash, payload: { kind: 'project_snapshot', project: { ...view, storyOutline: 'older plan' } } });
    const scene = await candidateService.create({ projectId: view.id, taskType: 'scene_plan', targetType: 'scene', targetId: 's1',
      payload: { goal: 'enter', conflict: 'guard', turn: 'key', result: 'escape' } });
    await candidateService.accept(scene.id);
    expect(await projectService.getAggregateHash(view.id)).not.toBe(beforeHash);
    expect((await db.scenes.get('s1'))?.objective).toBe('enter');
    expect((await db.aiCandidates.get(outline.id))?.status).toBe('stale');
    await expect(candidateService.accept(outline.id)).rejects.toThrow();
  });

  it('accepts only the registered structured continuity-review payload shape', async () => {
    await db.projects.put(projectRecord());
    const valid = await candidateService.create({ projectId: 'p1', taskType: 'continuity_review', targetType: 'memory',
      payload: { issues: [{ severity: 'high', category: 'time', description: 'conflict' }] } });
    expect(valid.status).toBe('pending');
    await expect(candidateService.create({ projectId: 'p1', taskType: 'continuity_review', targetType: 'memory',
      payload: { review: 'unstructured' } })).rejects.toThrow();
  });

  it('rolls back all memory proposals when candidate expansion fails part way through', async () => {
    await db.projects.put(projectRecord());
    const source = { documentVersionId: 'missing', chapterId: 'c1', paragraphIndex: 0, startOffset: 0, endOffset: 1,
      quote: 'x', quoteHash: '0'.repeat(64) };
    const candidate = await candidateService.create({ projectId: 'p1', taskType: 'memory_extract', targetType: 'memory',
      payload: { proposals: [1, 2].map(index => ({ proposedRecordType: 'canon_fact',
        proposedPayload: { subjectEntityId: `e${index}`, predicate: 'owns', objectValue: 'key' }, sources: [source] })) } });
    const original = memoryService.createProposal.bind(memoryService);
    let calls = 0;
    const spy = vi.spyOn(memoryService, 'createProposal').mockImplementation(async input => {
      calls += 1;
      if (calls === 2) throw new Error('simulated write failure');
      return original(input);
    });
    await expect(candidateService.accept(candidate.id)).rejects.toThrow('simulated write failure');
    spy.mockRestore();
    expect(await db.memoryProposals.count()).toBe(0);
    expect((await db.aiCandidates.get(candidate.id))?.status).toBe('pending');
  });

  it('auto-computes offsets, normalizes aliases, strips [P#] prefix, and tolerates punctuation variance across blank lines', async () => {
    const content = '晨光中，林夜紧握「霜刃」，望向高塔。\n\n“我们必须阻止仪式。”苏晴低声说道。';
    await db.projects.put(projectRecord());
    await db.entities.put({
      id: 'linye', projectId: 'p1', type: 'character', canonicalName: '林夜', aliases: [], createdAt: 1, updatedAt: 1,
    });
    await db.entities.put({
      id: 'suqing', projectId: 'p1', type: 'character', canonicalName: '苏晴', aliases: [], createdAt: 1, updatedAt: 1,
    });
    await db.documentVersions.put({
      id: 'v1', projectId: 'p1', chapterId: 'c1', revision: 1, content,
      contentHash: await sha256(content), wordCount: content.length, reason: 'manual_snapshot', createdAt: 1, createdBy: 'user',
    });

    vi.mocked(genWithMeta).mockResolvedValueOnce({
      text: JSON.stringify({
        proposals: [
          {
            proposedRecordType: 'canon_fact',
            proposedPayload: { subjectEntityId: 'linye', predicate: '持有武器', objectValue: '霜刃', importance: 'high' },
            sources: [{ paragraphIndex: 0, quote: '[P0] 林夜紧握「霜刃」' }],
          },
          {
            type: 'story_event',
            payload: { title: '阻止仪式', summary: '两人决定阻止高塔仪式', storyTime: { timelineId: 'main', order: 1 }, participantEntityIds: ['suqing'] },
            source: '"我们必须阻止仪式"苏晴低声说道',
          },
        ],
      }),
      model: 'fake', provider: 'custom' as const, durationMs: 1,
    });

    const result = await taskRunner.run(
      'memory_extract',
      { documentVersionId: 'v1', chapterId: 'c1', chapterNumber: 1, content },
      { projectId: 'p1' },
      { targetType: 'memory', targetId: 'v1', baseVersionId: 'v1' },
    );

    expect(genWithMeta).toHaveBeenCalledTimes(1);
    const proposals = (result.output as any).proposals;
    expect(proposals).toHaveLength(2);

    const s0 = proposals[0].sources[0];
    expect(s0.paragraphIndex).toBe(0);
    expect(content.slice(s0.startOffset, s0.endOffset)).toBe(s0.quote);
    expect(s0.quote).toBe('林夜紧握「霜刃」');
    expect(s0.quoteHash).toBe(await sha256(s0.quote));

    const s1 = proposals[1].sources[0];
    expect(s1.paragraphIndex).toBe(1);
    expect(content.slice(s1.startOffset, s1.endOffset)).toBe(s1.quote);
    expect(s1.quote).toContain('我们必须阻止仪式');
    expect(s1.quoteHash).toBe(await sha256(s1.quote));

    await candidateService.accept(result.candidateId!);
    const storedProposals = await db.memoryProposals.where('projectId').equals('p1').toArray();
    expect(storedProposals).toHaveLength(2);
    expect(storedProposals.every(p => p.status === 'pending')).toBe(true);
    await expect(memoryService.validateEvidence('p1', s0)).resolves.toMatchObject({ valid: true });
    await expect(memoryService.validateEvidence('p1', s1)).resolves.toMatchObject({ valid: true });
  });

  it('repairs missing sources with schema + text context, and formats human-readable error if retry still lacks sources', async () => {
    const content = '第一段：少女在雨夜走进古宅。';
    await db.projects.put(projectRecord());
    await db.documentVersions.put({
      id: 'v1', projectId: 'p1', chapterId: 'c1', revision: 1, content,
      contentHash: await sha256(content), wordCount: content.length, reason: 'manual_snapshot', createdAt: 1, createdBy: 'user',
    });
    const broken = JSON.stringify({
      proposals: [{
        proposedRecordType: 'story_event',
        proposedPayload: { title: '进入古宅', summary: '雨夜进入古宅', storyTime: { timelineId: 'main', order: 1 }, participantEntityIds: [] },
      }],
    });
    const fixed = JSON.stringify({
      proposals: [{
        proposedRecordType: 'story_event',
        proposedPayload: { title: '进入古宅', summary: '雨夜进入古宅', storyTime: { timelineId: 'main', order: 1 }, participantEntityIds: [] },
        sources: [{ paragraphIndex: 0, quote: '少女在雨夜走进古宅。' }],
      }],
    });
    const resultMeta = (text: string) => ({ text, model: 'fake', provider: 'custom' as const, durationMs: 1 });

    // 首次失败 -> 第二次修复成功
    vi.mocked(genWithMeta)
      .mockResolvedValueOnce(resultMeta(broken))
      .mockResolvedValueOnce(resultMeta(fixed));
    const ok = await taskRunner.run('memory_extract', { documentVersionId: 'v1', chapterId: 'c1', content }, { projectId: 'p1' }, { targetType: 'memory' });
    expect(genWithMeta).toHaveBeenCalledTimes(2);
    const repairPrompt = vi.mocked(genWithMeta).mock.calls[1][0];
    expect(repairPrompt).toContain('少女在雨夜走进古宅');
    expect(repairPrompt).toContain('sources');
    expect((ok.output as any).proposals[0].sources[0].quote).toBe('少女在雨夜走进古宅。');

    // 连续两次都缺 sources -> 抛出可读中文报错，不暴露原始 invalid_type JSON 倾倒
    vi.mocked(genWithMeta).mockReset();
    vi.mocked(genWithMeta)
      .mockResolvedValueOnce(resultMeta(broken))
      .mockResolvedValueOnce(resultMeta(broken));
    let caughtMessage = '';
    try {
      await taskRunner.run('memory_extract', { documentVersionId: 'v1', chapterId: 'c1', content }, { projectId: 'p1' }, { targetType: 'memory' });
    } catch (error) {
      caughtMessage = error instanceof Error ? error.message : String(error);
    }
    expect(caughtMessage).toContain('AI 输出结构校验失败');
    expect(caughtMessage).toContain('proposals.0.sources');
    expect(caughtMessage).not.toContain('"code": "invalid_type"');
  });

  it('filters partially hallucinated proposals with a warning, and triggers repair when all quotes are hallucinated', async () => {
    const content = '真实段落：凯尔推开沉重的铁门。';
    await db.projects.put(projectRecord());
    await db.documentVersions.put({
      id: 'v1', projectId: 'p1', chapterId: 'c1', revision: 1, content,
      contentHash: await sha256(content), wordCount: content.length, reason: 'manual_snapshot', createdAt: 1, createdBy: 'user',
    });
    const resultMeta = (text: string) => ({ text, model: 'fake', provider: 'custom' as const, durationMs: 1 });

    // 2 条中 1 条真实、1 条幻觉 -> 保留真实并提示 skipped warning
    vi.mocked(genWithMeta).mockResolvedValueOnce(resultMeta(JSON.stringify({
      proposals: [
        {
          proposedRecordType: 'canon_fact',
          proposedPayload: { subjectEntityId: 'kyle', predicate: 'action', objectValue: 'push' },
          sources: [{ quote: '凯尔推开沉重的铁门。' }],
        },
        {
          proposedRecordType: 'canon_fact',
          proposedPayload: { subjectEntityId: 'kyle', predicate: 'action', objectValue: 'fly' },
          sources: [{ quote: '这段原文根本不存在于正文中' }],
        },
      ],
    })));
    const partial = await taskRunner.run('memory_extract', { documentVersionId: 'v1', chapterId: 'c1', content }, { projectId: 'p1' }, { targetType: 'memory' });
    expect(genWithMeta).toHaveBeenCalledTimes(1);
    expect((partial.output as any).proposals).toHaveLength(1);
    expect(partial.warnings.some(w => w.includes('已跳过 1 条无法在正文精确定位的提取项'))).toBe(true);

    // 全部幻觉 -> 触发自动 repair
    vi.mocked(genWithMeta).mockReset();
    vi.mocked(genWithMeta)
      .mockResolvedValueOnce(resultMeta(JSON.stringify({
        proposals: [{
          proposedRecordType: 'canon_fact',
          proposedPayload: { subjectEntityId: 'kyle', predicate: 'action', objectValue: 'fly' },
          sources: [{ quote: '完全虚构的句子' }],
        }],
      })))
      .mockResolvedValueOnce(resultMeta(JSON.stringify({
        proposals: [{
          proposedRecordType: 'canon_fact',
          proposedPayload: { subjectEntityId: 'kyle', predicate: 'action', objectValue: 'push' },
          sources: [{ quote: '凯尔推开沉重的铁门。' }],
        }],
      })));
    const repaired = await taskRunner.run('memory_extract', { documentVersionId: 'v1', chapterId: 'c1', content }, { projectId: 'p1' }, { targetType: 'memory' });
    expect(genWithMeta).toHaveBeenCalledTimes(2);
    expect(repaired.warnings).toContain('模型首次输出未通过结构校验，已自动修复一次');
    expect((repaired.output as any).proposals).toHaveLength(1);
  });

  it('includes full schema guide, [P0] indexed paragraphs, and flashback time rule in memory_extract prompt', async () => {
    const content = '回忆起三年前的雪夜，他立下誓言。';
    await db.projects.put(projectRecord());
    await db.documentVersions.put({
      id: 'v1', projectId: 'p1', chapterId: 'c1', revision: 1, content,
      contentHash: await sha256(content), wordCount: content.length, reason: 'manual_snapshot', createdAt: 1, createdBy: 'user',
    });
    vi.mocked(genWithMeta).mockResolvedValueOnce({
      text: JSON.stringify({
        proposals: [{
          proposedRecordType: 'story_event',
          proposedPayload: { title: '雪夜立誓', summary: '回忆三年前立誓', storyTime: { timelineId: 'main', order: 1, label: '回忆·三年前' }, participantEntityIds: [] },
          sources: [{ paragraphIndex: 0, quote: '回忆起三年前的雪夜，他立下誓言。' }],
        }],
      }),
      model: 'fake', provider: 'custom' as const, durationMs: 1,
    });

    await taskRunner.run(
      'memory_extract',
      { documentVersionId: 'v1', chapterId: 'c1', chapterNumber: 6, content },
      { projectId: 'p1' },
      { targetType: 'memory' },
    );

    const prompt = vi.mocked(genWithMeta).mock.calls[0][0];
    expect(prompt).toContain('proposedRecordType');
    expect(prompt).toContain('proposedPayload');
    expect(prompt).toContain('sources');
    expect(prompt).toContain('[P0] 回忆起三年前的雪夜，他立下誓言。');
    expect(prompt).toContain('回忆');
  });

  it('matches WebCrypto SHA-256 byte-for-byte in sha256Sync and accepts 20 multi-source memory proposals without transaction deadlock', async () => {
    const samples = [
      '',
      'abc',
      '轻小说记忆中心测试：林夜与苏晴。',
      '時間逆行直前の年齢・職業・住居：29歳。',
      '🌙✨🚀 surrogate pair test & repeated padding boundary 0123456789abcdef0123456789abcdef',
      '长文本'.repeat(400),
    ];
    for (const sample of samples) {
      const digestBuffer = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(sample));
      const expectedHex = [...new Uint8Array(digestBuffer)].map(b => b.toString(16).padStart(2, '0')).join('');
      expect(sha256Sync(sample)).toBe(expectedHex);
    }

    const lines = Array.from({ length: 20 }, (_, i) => `第${i + 1}段：林夜在第${i + 1}次轮回获得了线索${i + 1}，并告知了苏晴。`);
    const content = lines.join('\n\n');
    await db.projects.put(projectRecord());
    await db.entities.put({
      id: 'linye', projectId: 'p1', type: 'character', canonicalName: '林夜', aliases: [], createdAt: 1, updatedAt: 1,
    });
    await db.documentVersions.put({
      id: 'v1', projectId: 'p1', chapterId: 'c1', revision: 1, content,
      contentHash: sha256Sync(content), wordCount: content.length, reason: 'manual_snapshot', createdAt: 1, createdBy: 'user',
    });

    const paragraphs = lines.map((textLine, i) => {
      const startOffset = content.indexOf(textLine);
      return {
        documentVersionId: 'v1',
        chapterId: 'c1',
        paragraphIndex: i,
        startOffset,
        endOffset: startOffset + textLine.length,
        quote: textLine,
        quoteHash: sha256Sync(textLine),
      };
    });

    const proposalsPayload = Array.from({ length: 20 }, (_, i) => ({
      proposedRecordType: 'canon_fact' as const,
      proposedPayload: { subjectEntityId: 'linye', predicate: `线索${i + 1}`, objectValue: `第${i + 1}次轮回获得` },
      sources: [paragraphs[i], paragraphs[(i + 1) % 20]],
    }));

    const candidate = await candidateService.create({
      projectId: 'p1',
      taskType: 'memory_extract',
      targetType: 'memory',
      targetId: 'v1',
      baseVersionId: 'v1',
      payload: { proposals: proposalsPayload },
    });

    const accepted = await candidateService.accept(candidate.id);
    expect(accepted.status).toBe('partially_accepted');
    const savedProposals = await db.memoryProposals.where('projectId').equals('p1').toArray();
    expect(savedProposals).toHaveLength(20);
    expect(savedProposals.every(p => p.status === 'pending')).toBe(true);
    expect(await db.memorySources.where('projectId').equals('p1').count()).toBe(40);
  });

  it('acceptMany accepts multiple memory extraction candidates in chronological order and reports progress', async () => {
    const content1 = '第一段：林夜收到了一封神秘邀请函。';
    const content2 = '第二段：苏晴在图书馆发现了旧日日记。';
    await db.projects.put(projectRecord());
    await db.entities.bulkPut([
      { id: 'linye', projectId: 'p1', type: 'character', canonicalName: '林夜', aliases: [], createdAt: 1, updatedAt: 1 },
      { id: 'suqing', projectId: 'p1', type: 'character', canonicalName: '苏晴', aliases: [], createdAt: 1, updatedAt: 1 },
    ]);
    await db.documentVersions.bulkPut([
      {
        id: 'v1', projectId: 'p1', chapterId: 'c1', revision: 1, content: content1,
        contentHash: sha256Sync(content1), wordCount: content1.length, reason: 'manual_snapshot', createdAt: 1, createdBy: 'user',
      },
      {
        id: 'v2', projectId: 'p1', chapterId: 'c2', revision: 1, content: content2,
        contentHash: sha256Sync(content2), wordCount: content2.length, reason: 'manual_snapshot', createdAt: 2, createdBy: 'user',
      },
    ]);

    const older = await candidateService.create({
      projectId: 'p1',
      taskType: 'memory_extract',
      targetType: 'memory',
      targetId: 'v1',
      baseVersionId: 'v1',
      payload: {
        proposals: [{
          proposedRecordType: 'canon_fact',
          proposedPayload: { subjectEntityId: 'linye', predicate: '持有', objectValue: '神秘邀请函' },
          sources: [{
            documentVersionId: 'v1', chapterId: 'c1', paragraphIndex: 0, startOffset: 0,
            endOffset: content1.length, quote: content1, quoteHash: sha256Sync(content1),
          }],
        }],
      },
    });
    await db.aiCandidates.update(older.id, { createdAt: 100 });

    const newer = await candidateService.create({
      projectId: 'p1',
      taskType: 'memory_extract',
      targetType: 'memory',
      targetId: 'v2',
      baseVersionId: 'v2',
      payload: {
        proposals: [{
          proposedRecordType: 'canon_fact',
          proposedPayload: { subjectEntityId: 'suqing', predicate: '发现', objectValue: '旧日日记' },
          sources: [{
            documentVersionId: 'v2', chapterId: 'c2', paragraphIndex: 0, startOffset: 0,
            endOffset: content2.length, quote: content2, quoteHash: sha256Sync(content2),
          }],
        }],
      },
    });
    await db.aiCandidates.update(newer.id, { createdAt: 200 });

    const progressEvents: Array<{ completed: number; total: number; candidateId: string }> = [];
    const result = await candidateService.acceptMany('p1', [newer.id, older.id], {
      onProgress: progress => progressEvents.push(progress),
    });

    expect(result.accepted).toHaveLength(2);
    expect(result.stale).toHaveLength(0);
    expect(result.failed).toHaveLength(0);
    expect(progressEvents).toEqual([
      { completed: 1, total: 2, candidateId: older.id },
      { completed: 2, total: 2, candidateId: newer.id },
    ]);
    expect((await db.aiCandidates.get(older.id))?.status).toBe('partially_accepted');
    expect((await db.aiCandidates.get(newer.id))?.status).toBe('partially_accepted');
    expect(await db.memoryProposals.where('projectId').equals('p1').count()).toBe(2);
  });

  it('acceptMany continues after stale conflicts without aborting remaining candidates', async () => {
    const view = await projectService.saveAggregate(projectView());
    const baseProjectHash = await projectService.getAggregateHash(view.id);
    const content = '林夜确认了钟塔的约定。';
    await db.entities.put({
      id: 'linye', projectId: view.id, type: 'character', canonicalName: '林夜', aliases: [], createdAt: 1, updatedAt: 1,
    });
    await db.documentVersions.put({
      id: 'v1', projectId: view.id, chapterId: 'c1', revision: 1, content,
      contentHash: sha256Sync(content), wordCount: content.length, reason: 'manual_snapshot', createdAt: 1, createdBy: 'user',
    });

    const outline1 = await candidateService.create({
      projectId: view.id,
      taskType: 'story_outline',
      targetType: 'outline',
      targetId: view.id,
      baseProjectHash,
      payload: { kind: 'project_snapshot', project: { ...view, storyOutline: '方案一' } },
    });
    await db.aiCandidates.update(outline1.id, { createdAt: 100 });

    const outline2 = await candidateService.create({
      projectId: view.id,
      taskType: 'story_outline',
      targetType: 'outline',
      targetId: view.id,
      baseProjectHash,
      payload: { kind: 'project_snapshot', project: { ...view, storyOutline: '方案二' } },
    });
    await db.aiCandidates.update(outline2.id, { createdAt: 200 });

    const memory = await candidateService.create({
      projectId: view.id,
      taskType: 'memory_extract',
      targetType: 'memory',
      targetId: 'v1',
      baseVersionId: 'v1',
      payload: {
        proposals: [{
          proposedRecordType: 'canon_fact',
          proposedPayload: { subjectEntityId: 'linye', predicate: '约定地点', objectValue: '钟塔' },
          sources: [{
            documentVersionId: 'v1', chapterId: 'c1', paragraphIndex: 0, startOffset: 0,
            endOffset: content.length, quote: content, quoteHash: sha256Sync(content),
          }],
        }],
      },
    });
    await db.aiCandidates.update(memory.id, { createdAt: 300 });

    const result = await candidateService.acceptMany(view.id, [outline1.id, outline2.id, memory.id]);
    expect(result.accepted.map(c => c.id)).toEqual([outline1.id, memory.id]);
    expect(result.stale).toHaveLength(1);
    expect(result.stale[0].candidateId).toBe(outline2.id);
    expect(result.failed).toHaveLength(0);
    expect((await db.aiCandidates.get(outline2.id))?.status).toBe('stale');
    expect((await db.aiCandidates.get(memory.id))?.status).toBe('partially_accepted');
    expect((await projectService.loadView(view.id))?.storyOutline).toBe('方案一');
  });

  it('acceptMany enforces project isolation and reports missing candidates as failed', async () => {
    await db.projects.put(projectRecord());
    await db.projects.put({ ...projectRecord(), id: 'p2', title: 'Other Project' });
    const p2Candidate = await candidateService.create({
      projectId: 'p2',
      taskType: 'continuity_review',
      targetType: 'memory',
      payload: { issues: [] },
    });

    const result = await candidateService.acceptMany('p1', [p2Candidate.id, 'missing-id']);
    expect(result.accepted).toHaveLength(0);
    expect(result.stale).toHaveLength(0);
    expect(result.failed).toHaveLength(2);
    expect(result.failed.map(f => f.candidateId)).toEqual([p2Candidate.id, 'missing-id']);
    expect((await db.aiCandidates.get(p2Candidate.id))?.status).toBe('pending');
  });
});
