import { beforeEach, expect, it, vi } from 'vitest';
import { gen } from '../../src/llm';
import { planStory } from '../../src/services/story-plan';
import { needsTitle } from '../../src/utils/project-title';
import { makeProject } from '../database/fixtures';

vi.mock('../../src/llm', () => ({ gen: vi.fn() }));
const model = vi.mocked(gen);
beforeEach(() => model.mockReset());

it.each(['', '　 ', '新建作品', '导入作品', 'インポート作品'])('recognizes an unset title: %s', title => {
  expect(needsTitle(title)).toBe(true);
  expect(needsTitle('新建作品的第七天')).toBe(false);
});

it.each(['bunko', 'web'] as const)('generates the title in the same %s outline call without mutating the original', async writingMode => {
  const book = { ...makeProject(), writingMode, title: '新建作品', storyOutline: '', summary: '末班车只接走被遗忘的人' };
  model.mockResolvedValueOnce('【书名】《遗忘站的末班车》\r\n\r\n雨夜，站台上多了一张车票。');
  const result = await planStory(book, 'fill', '使用双线叙事');
  expect(model).toHaveBeenCalledOnce();
  const prompt = model.mock.calls[0][0];
  expect(prompt).toContain('【书名】');
  expect(prompt).toContain(book.summary);
  expect(prompt).toContain('使用双线叙事');
  expect(prompt).not.toContain('新建作品');
  expect(result.title).toBe('遗忘站的末班车');
  expect(result.storyOutline).toBe('雨夜，站台上多了一张车票。');
  expect(book.title).toBe('新建作品');
  expect(book.storyOutline).toBe('');
});

it('asks for natural Japanese titles in Japanese mode even with a Chinese concept', async () => {
  model.mockResolvedValueOnce('【作品名】『忘れものは終電で』\n雨の降る夜。');
  const result = await planStory({ ...makeProject(), lang: 'ja', title: '', storyOutline: '' }, 'rewrite');
  expect(model.mock.calls[0][0]).toContain('【作品名】');
  expect(result).toMatchObject({ title: '忘れものは終電で', storyOutline: '雨の降る夜。' });
});

it('fills only the missing name without rewriting or staling a hand-written plan', async () => {
  const book = { ...makeProject(), title: '  ' };
  model.mockResolvedValueOnce('《遗忘站》');
  const result = await planStory(book, 'fill');
  expect(result).toEqual({ ...book, title: '遗忘站' });
  expect(model.mock.calls[0][0]).toContain(book.storyOutline);
  expect(await planStory(result, 'fill')).toBe(result);
  expect(model).toHaveBeenCalledOnce();
});

it('keeps a real title when rewriting, even when a model volunteers a different one', async () => {
  const book = makeProject();
  model.mockResolvedValueOnce('【书名】另一部作品\n新总纲');
  const result = await planStory(book, 'rewrite');
  expect(result.title).toBe(book.title);
  expect(result.storyOutline).toBe('新总纲');
  expect(result.volumes[0].outlineStale).toBe(true);
  expect(model.mock.calls[0][0]).not.toContain('【书名】');
});

it('preserves unlabeled prose and never mistakes a chapter heading for a title', async () => {
  const book = { ...makeProject(), title: '', storyOutline: '' };
  model.mockResolvedValueOnce('第一卷：迟到的人\n开端');
  expect(await planStory(book, 'fill')).toMatchObject({ title: '', storyOutline: '第一卷：迟到的人\n开端' });
  model.mockResolvedValueOnce('【书名】只有名字');
  await expect(planStory(book, 'fill')).rejects.toThrow(/总纲/);
  model.mockResolvedValueOnce('第一种\n第二种');
  await expect(planStory({ ...book, storyOutline: '手写' }, 'fill')).rejects.toThrow(/书名/);
});
