import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/llm', () => ({
  gen: vi.fn(), genWithMeta: vi.fn(), clearGenerationResults: vi.fn(), consumeGenerationResults: vi.fn(() => ({})),
}));

import { genWithMeta } from '../src/llm';
import { db } from '../src/database/db';
import { sha256 } from '../src/database/hash';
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
});
