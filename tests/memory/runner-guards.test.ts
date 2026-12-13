import 'fake-indexeddb/auto';
import { beforeEach, expect, it, vi } from 'vitest';
import { db } from '../../src/database/db';
import { genWithMeta } from '../../src/llm';
import { taskRunner, type TaskRunOptions } from '../../src/services/task-runner';
import { chapter, entity, project, resetDatabase, version } from './fixtures';

vi.mock('../../src/llm', () => ({ genWithMeta: vi.fn(), clearGenerationResults: vi.fn(), consumeGenerationResults: () => ({}) }));

const input = { documentVersionId: 'version-a', chapterId: 'chapter-a', content: '雨停了。' };
const ctx = { projectId: 'project-a' };
const explicit = { targetId: input.documentVersionId, baseVersionId: input.documentVersionId };
const response = { text: '{"proposals":[]}', provider: 'custom' as const, model: 'mock', durationMs: 1 };
const run = (options: TaskRunOptions = {}) => taskRunner.run('memory_extract', input, ctx, options);

beforeEach(async () => {
  await resetDatabase();
  await db.projects.add(project());
  await db.documentVersions.add(await version(input.content));
  await db.chapters.add({ ...chapter(ctx.projectId, input.chapterId, input.content), currentVersionId: input.documentVersionId });
  vi.mocked(genWithMeta).mockReset().mockResolvedValue(response);
});

it('rejects contradictory targets and foreign or mismatched sources before sending text', async () => {
  await expect(run({ targetId: 'other' })).rejects.toThrow(/版本/);
  await expect(run({ baseVersionId: 'other' })).rejects.toThrow(/版本/);
  await expect(run({ ...explicit, targetType: 'scene' })).rejects.toThrow(/目标/);
  await expect(taskRunner.run('memory_extract', { ...input, content: '未保存' }, ctx)).rejects.toThrow(/版本/);
  await db.projects.add(project('other'));
  await expect(taskRunner.run('memory_extract', input, { projectId: 'other' })).rejects.toThrow(/版本/);
  expect(genWithMeta).not.toHaveBeenCalled();
  expect(await db.aiCandidates.count()).toBe(0);
});

it('binds missing ids, reuses the stored result before sending, and allows a rejected version to run again', async () => {
  const first = await run();
  expect(await db.aiCandidates.get(first.candidateId!)).toMatchObject({ ...explicit, targetType: 'memory' });
  for (const options of [explicit, { targetId: explicit.targetId }, { baseVersionId: explicit.baseVersionId }, {}]) {
    expect(await run(options)).toMatchObject({ candidateId: first.candidateId, output: first.output });
  }
  expect(genWithMeta).toHaveBeenCalledOnce();
  await db.aiCandidates.update(first.candidateId!, { status: 'rejected' });
  expect((await run()).candidateId).not.toBe(first.candidateId);
  expect(genWithMeta).toHaveBeenCalledTimes(2);
});

it('reuses legacy candidates that only have a base version id', async () => {
  const first = await run(explicit);
  await db.aiCandidates.update(first.candidateId!, { targetId: undefined });
  expect((await run(explicit)).candidateId).toBe(first.candidateId);
  expect(genWithMeta).toHaveBeenCalledOnce();
});

it('allows explicit historical extraction without relaxing current-only checks', async () => {
  await db.documentVersions.add(await version('晴天。', ctx.projectId, input.chapterId, 'new', 2));
  await db.chapters.update(input.chapterId, { content: '晴天。', currentVersionId: 'new' });
  await expect(run({ ...explicit, requireCurrentChapter: true })).rejects.toThrow(/变化/);
  const result = await run(explicit);
  expect(await db.aiCandidates.get(result.candidateId!)).toMatchObject(explicit);
  expect(genWithMeta).toHaveBeenCalledOnce();
});

it('rejects a stale dependency snapshot before sending', async () => {
  await db.entities.add(entity('alice', '爱丽丝'));
  await expect(taskRunner.run('memory_extract', { ...input, entities: [], confirmedFacts: [] }, ctx, explicit)).rejects.toThrow(/设定/);
  expect(genWithMeta).not.toHaveBeenCalled();
});

it.each(['entities', 'language', 'chapter', 'version'])('rechecks %s in the write transaction without model repair', async change => {
  vi.mocked(genWithMeta).mockImplementationOnce(async () => {
    if (change === 'entities') await db.entities.add(entity('alice', '爱丽丝'));
    if (change === 'language') await db.projects.update(ctx.projectId, { lang: 'ja' });
    if (change === 'chapter') await db.chapters.update(input.chapterId, { viewNumber: 2 });
    if (change === 'version') await db.documentVersions.delete(input.documentVersionId);
    return response;
  });
  await expect(run()).rejects.toThrow(/变化|版本/);
  expect(genWithMeta).toHaveBeenCalledOnce();
  expect(await db.aiCandidates.count()).toBe(0);
});

it('never forwards a local read failure to model repair', async () => {
  vi.mocked(genWithMeta).mockImplementationOnce(async () => {
    vi.spyOn(db.documentVersions, 'get').mockRejectedValueOnce(new Error('local read failed'));
    return response;
  });
  try {
    await expect(run(explicit)).rejects.toThrow('local read failed');
    expect(genWithMeta).toHaveBeenCalledOnce();
    expect(await db.aiCandidates.count()).toBe(0);
  } finally {
    vi.restoreAllMocks();
  }
});
