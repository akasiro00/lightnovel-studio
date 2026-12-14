import { beforeEach, expect, it, vi } from 'vitest';
import { gen } from '../../src/llm';
import { generateEpisodeOutlineBatches, generateVolumeChapterOutlines, generateVolumeOutline } from '../../src/generation';
import { mergeVolumeOutlines } from '../../src/planning';
import { planStory } from '../../src/services/story-plan';
import { makeProject } from '../database/fixtures';

vi.mock('../../src/llm', () => ({ gen: vi.fn() }));
const model = vi.mocked(gen);
beforeEach(() => model.mockReset());

it.each(['bunko', 'web'] as const)('limits the first %s request to the main story while keeping scale and ending rules', async writingMode => {
  const project = { ...makeProject(0), writingMode, title: '', storyOutline: '', volumes: [] };
  const checkpoints: string[] = [];
  model.mockResolvedValueOnce('站长为找回记忆，交出了最后一张车票。').mockResolvedValueOnce('末班车');
  const draft = await planStory(project, 'fill', '使用双线叙事', undefined, async snapshot => {
    checkpoints.push(snapshot.storyOutline ? (snapshot.title ? 'titled' : 'outlined') : 'empty');
  });
  expect(model).toHaveBeenCalledTimes(2);
  expect(checkpoints).toEqual(['outlined', 'titled']);
  const prompt = model.mock.calls[0][0];
  expect(prompt).toContain('长篇，全书约 300000 字');
  expect(prompt).toContain('使用双线叙事');
  expect(prompt).toContain(writingMode === 'web' ? '不得完结全书' : '最终结局');
  expect(prompt).not.toMatch(/按卷说明每卷|同时规划前几篇/);
  expect(draft.title).toBe('末班车');
});

it('does not mask a transport timeout in structured planning as invalid JSON', async () => {
  const project = makeProject(3);
  const timeout = new Error('上游网关等待模型响应超时（HTTP 524）');
  model.mockRejectedValueOnce(timeout);
  await expect(generateVolumeOutline(project, project.volumes[0])).rejects.toThrow(/HTTP 524/);
  model.mockRejectedValueOnce(timeout);
  await expect(generateVolumeOutline({ ...project, writingMode: 'web' }, project.volumes[0])).rejects.toThrow(/HTTP 524/);
  const empty = { ...makeProject(0), volumes: [{ ...project.volumes[0], targetChapterCount: 5 }] };
  model.mockRejectedValueOnce(timeout);
  await expect(generateVolumeChapterOutlines(empty, empty.volumes[0])).rejects.toThrow(/HTTP 524/);
  expect(model).toHaveBeenCalledTimes(3);
});

it('uses smaller batches, waits for each save and carries the previous batch forward without duplicating manuscript context', async () => {
  const project = { ...makeProject(0), volumes: [{ ...makeProject(0).volumes[0], targetChapterCount: 5 }] };
  const saved: number[] = [];
  let allowNextRequest!: () => void;
  let firstBatchSaved!: () => void;
  const saveBarrier = new Promise<void>(resolve => { allowNextRequest = resolve; });
  const firstSaved = new Promise<void>(resolve => { firstBatchSaved = resolve; });
  model.mockResolvedValueOnce(JSON.stringify([1, 2, 3].map(number => ({ number, title: `章${number}`, summary: `线索${number}` }))))
    .mockResolvedValueOnce(JSON.stringify([4, 5].map(number => ({ number, title: `章${number}`, summary: `线索${number}` }))));
  const generation = generateVolumeChapterOutlines(project, project.volumes[0], async batch => {
    saved.push(batch.length);
    if (saved.length === 1) { firstBatchSaved(); await saveBarrier; }
  }, [], { batchSize: 3 });
  await firstSaved;
  expect(model.mock.calls).toHaveLength(1);
  allowNextRequest();
  await generation;
  expect(saved).toEqual([3, 5]);
  expect(model.mock.calls[0][0]).toContain('卷内章号 1, 2, 3');
  expect(model.mock.calls[1][0]).toContain('卷内章号 4, 5');
  expect(model.mock.calls[1][0]).toContain('线索3');
  expect(model.mock.calls.every(([prompt]) => typeof prompt === 'string' && (prompt.match(/已写正文正典进度/g) ?? []).length <= 1)).toBe(true);
});

it('fills incomplete Web episode slots without overwriting authored fields or manuscript content', async () => {
  const base = makeProject(3);
  const project = {
    ...base,
    writingMode: 'web' as const,
    volumes: [{ ...base.volumes[0], targetChapterCount: 5 }],
    chapters: base.chapters.map((chapter, index) => index === 0
      ? { ...chapter, title: '作者保留的标题', summary: '' }
      : index === 2 ? { ...chapter, title: '第三话手工标题', summary: '', outlineStale: true } : chapter),
  };
  const generatedSlots = [1, 3, 4, 5];
  model.mockResolvedValueOnce(JSON.stringify(generatedSlots.map(number => ({
    number, title: `AI 标题${number}`, summary: `AI 话纲${number}`,
  }))));

  const result = await generateEpisodeOutlineBatches(project, project.volumes[0], 5);
  const prompt = model.mock.calls[0][0];
  const chapters = result.chapters.filter(chapter => chapter.volumeId === project.volumes[0].id);

  expect(model.mock.calls).toHaveLength(1);
  expect(prompt).toContain('篇内话号 1, 3, 4, 5');
  expect(chapters).toHaveLength(5);
  expect(chapters[0]).toMatchObject({ title: '作者保留的标题', summary: 'AI 话纲1', content: '正文1' });
  expect(chapters[1]).toMatchObject({ title: '第2章', summary: '章纲2', content: '正文2' });
  expect(chapters[2]).toMatchObject({ title: '第三话手工标题', summary: 'AI 话纲3', content: '正文3', outlineStale: true });
  expect(chapters[3]).toMatchObject({ title: 'AI 标题4', summary: 'AI 话纲4' });
  expect(chapters[4]).toMatchObject({ title: 'AI 标题5', summary: 'AI 话纲5' });

  const completedAgain = await generateEpisodeOutlineBatches(result, project.volumes[0], 5);
  expect(completedAgain).toBe(result);
  expect(model.mock.calls).toHaveLength(1);
});

it('checkpoints web episode batches before the next request and resumes the missing range', async () => {
  const base = makeProject(0);
  const project = { ...base, writingMode: 'web' as const, volumes: [{ ...base.volumes[0], targetChapterCount: 7 }] };
  let allowNextRequest!: () => void;
  let firstBatchSaved!: () => void;
  const saveBarrier = new Promise<void>(resolve => { allowNextRequest = resolve; });
  const firstSaved = new Promise<void>(resolve => { firstBatchSaved = resolve; });
  const saved: number[] = [];
  model.mockResolvedValueOnce(JSON.stringify([1, 2, 3, 4, 5].map(number => ({ number, title: `话${number}`, summary: `钩子${number}` }))))
    .mockResolvedValueOnce(JSON.stringify([6, 7].map(number => ({ number, title: `话${number}`, summary: `钩子${number}` }))));
  const generation = generateEpisodeOutlineBatches(project, project.volumes[0], 7, [], async snapshot => {
    const completed = snapshot.chapters.filter(chapter => chapter.volumeId === project.volumes[0].id).length;
    saved.push(completed);
    if (saved.length === 1) { firstBatchSaved(); await saveBarrier; }
  });
  await firstSaved;
  expect(model.mock.calls).toHaveLength(1);
  allowNextRequest();
  const result = await generation;
  expect(saved).toEqual([5, 7]);
  expect(result.chapters).toHaveLength(7);
  expect(model.mock.calls).toHaveLength(2);
  expect(model.mock.calls[0][0]).toContain('篇内话号 1, 2, 3, 4, 5');
  expect(model.mock.calls[1][0]).toContain('篇内话号 6, 7');
  expect(model.mock.calls[1][0]).toContain('钩子5');

  model.mockReset();
  const partial = mergeVolumeOutlines(project, project.volumes[0].id,
    [1, 2, 3].map(number => ({ number, title: `话${number}`, summary: `钩子${number}` })));
  model.mockResolvedValueOnce(JSON.stringify([4, 5].map(number => ({ number, title: `话${number}`, summary: `钩子${number}` }))));
  const resumed = await generateEpisodeOutlineBatches(partial, project.volumes[0], 5);
  expect(model.mock.calls).toHaveLength(1);
  expect(model.mock.calls[0][0]).toContain('篇内话号 4, 5');
  expect(resumed.chapters).toHaveLength(5);
});