import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { db } from '../../src/database/db';
import * as generation from '../../src/generation';
import * as llm from '../../src/llm';
import { candidateService } from '../../src/services/candidate-service';
import { projectService } from '../../src/services/project-service';
import { editEpisodePlan, episodePreview, planNextEpisodes, reviewEpisodePlan } from '../../src/services/rolling-planner';
import type { ProjectSession } from '../../src/store/ProjectStoreContext';
import { workshopAction } from '../../src/utils/workshop-guide';
import { makeProject } from '../database/fixtures';

const book = { ...makeProject(5), writingMode: 'web' as const };
const arc = book.volumes[0];
const batch = Array.from({ length: 5 }, (_, i) => ({ number: 6 + i, title: `新话${i + 6}`, summary: '调查星轨' }));
const session: ProjectSession = {
  getCurrent: () => book,
  saveNow: async () => undefined,
  reload: async () => undefined,
  runExclusive: action => action(),
  onError: error => { throw error; },
};

beforeEach(async () => {
  await db.delete();
  await db.open();
  await projectService.saveAggregate(book);
});
afterEach(() => { vi.restoreAllMocks(); });

async function pendingBatch() {
  vi.spyOn(generation, 'generateNextEpisodeOutlines').mockResolvedValue(batch);
  const { id } = await planNextEpisodes(session, book, arc, 5);
  return (await candidateService.get(id))!;
}

it('原地确认只预览追加话纲，刷新失败仍返回首话 ID，不重复采纳', async () => {
  const candidate = await pendingBatch();
  const before = (await projectService.loadView(book.id))!;
  const added = episodePreview(before, arc.id, candidate)!;
  expect(added.map(c => c.number)).toEqual([6, 7, 8, 9, 10]);
  const broken = { ...session, reload: async () => { throw new Error('读取失败'); } };
  const result = await reviewEpisodePlan(broken, book.id, arc.id, candidate, 'accept');
  expect(result).toMatchObject({ chapterId: added[0].id, reloadFailed: true });
  await expect(reviewEpisodePlan(session, book.id, arc.id, candidate, 'accept')).rejects.toThrow();
  const after = (await projectService.loadView(book.id))!;
  expect(after.chapters).toHaveLength(10);
  expect(after.chapters[5]).toMatchObject({ id: added[0].id, content: '' });
  expect(after.chapters.slice(0, 5)).toEqual(before.chapters);
});

it('跨作品、跨篇、非续排候选不得原地操作，放弃本批保留旧稿', async () => {
  const candidate = await pendingBatch();
  const before = (await projectService.loadView(book.id))!;
  for (const other of [{ ...candidate, projectId: 'other' }, { ...candidate, targetId: 'other' }, { ...candidate, taskType: 'outline_import' }]) {
    expect(episodePreview(before, arc.id, other)).toBeUndefined();
    await expect(reviewEpisodePlan(session, book.id, arc.id, other, 'reject')).rejects.toThrow();
  }
  await reviewEpisodePlan(session, book.id, arc.id, candidate, 'reject');
  expect((await candidateService.get(candidate.id))?.status).toBe('rejected');
  expect((await projectService.loadView(book.id))?.chapters).toEqual(before.chapters);
});

it('预览之后候选变更、快照暗改前文、基准已过期，均不采纳', async () => {
  const candidate = await pendingBatch();
  const before = (await projectService.loadView(book.id))!;
  const { project } = structuredClone(candidate.payload) as { project: Project };
  project.chapters[5].title = '未看过的新标题';
  await candidateService.updateProjectSnapshot(candidate.id, project);
  await expect(reviewEpisodePlan(session, book.id, arc.id, candidate, 'accept')).rejects.toThrow();
  project.chapters[0].content = '篡改旧稿';
  const mixed = await candidateService.updateProjectSnapshot(candidate.id, project);
  expect(episodePreview(before, arc.id, mixed)).toBeUndefined();
  await expect(reviewEpisodePlan(session, book.id, arc.id, mixed, 'accept')).rejects.toThrow();
  await projectService.saveAggregate({ ...before, title: '新书名' });
  await expect(reviewEpisodePlan(session, book.id, arc.id, candidate, 'accept')).rejects.toThrow();
  expect((await projectService.loadView(book.id))?.chapters).toEqual(before.chapters);
});

it('调整只更新待审标题和梗概，旧预览或错号不能覆盖新版候选', async () => {
  const shown = await pendingBatch();
  const before = (await projectService.loadView(book.id))!;
  const changes = episodePreview(before, arc.id, shown)!.map(c => ({ ...c, title: '新标题', content: '不应成为正文' }));
  await expect(editEpisodePlan(session, book.id, arc.id, shown, changes.slice(1))).rejects.toThrow();
  await expect(editEpisodePlan(session, book.id, arc.id, shown, [...changes].reverse())).rejects.toThrow();
  await editEpisodePlan(session, book.id, arc.id, shown, changes);
  await expect(editEpisodePlan(session, book.id, arc.id, shown, changes)).rejects.toThrow();
  const row = (await candidateService.get(shown.id))!;
  expect(episodePreview(before, arc.id, row)?.[0]).toMatchObject({ title: '新标题', content: '', number: 6 });
  expect(await projectService.loadView(book.id)).toEqual(before);
});

it('确认到落库之间另一页修改候选时，保留新版待审且不追加旧话纲', async () => {
  const shown = await pendingBatch();
  const { project } = structuredClone(shown.payload) as { project: Project };
  project.chapters[5].summary = '另一页修改的梗概';
  const save = projectService.saveAggregate.bind(projectService);
  vi.spyOn(projectService, 'saveAggregate').mockImplementationOnce(async (view, options) => {
    await candidateService.updateProjectSnapshot(shown.id, project);
    return save(view, options);
  });
  await expect(reviewEpisodePlan(session, book.id, arc.id, shown, 'accept')).rejects.toThrow(/候选已变化/);
  expect((await candidateService.get(shown.id))?.status).toBe('pending');
  expect((await projectService.loadView(book.id))?.chapters).toHaveLength(5);
});

it('损坏的续排候选不能使编辑器预览崩溃', async () => {
  const shown = await pendingBatch();
  const before = (await projectService.loadView(book.id))!;
  const { project } = shown.payload as { project: Project };
  Object.assign(project.chapters[5], { scenes: null });
  expect(episodePreview(before, arc.id, shown)).toBeUndefined();
});

it('取消发送不误报格式错误，模型返回错号不替换为预期号', async () => {
  const send = vi.spyOn(llm, 'gen').mockRejectedValueOnce(new DOMException('取消', 'AbortError'))
    .mockResolvedValueOnce(JSON.stringify([{ ...batch[0], number: 1 }]));
  await expect(planNextEpisodes(session, book, arc, 1)).rejects.toMatchObject({ name: 'AbortError' });
  await expect(planNextEpisodes(session, book, arc, 1)).rejects.toThrow(/编号/);
  expect(send).toHaveBeenCalledTimes(2);
  expect(await candidateService.list(book.id)).toHaveLength(0);
});

it('续排断网保留连接原因，不自动重发或创建候选', async () => {
  const send = vi.spyOn(llm, 'gen').mockRejectedValueOnce(new Error('无法连接本地代理'));
  await expect(planNextEpisodes(session, book, arc, 1)).rejects.toThrow(/无法连接本地代理/);
  expect(send).toHaveBeenCalledTimes(1);
  expect(await candidateService.list(book.id)).toHaveLength(0);
});

it('话纲修复失败只提示格式问题，不展示模型原文', async () => {
  const send = vi.spyOn(llm, 'gen').mockResolvedValue('不应展示的原始片段');
  await expect(planNextEpisodes(session, book, arc, 1)).rejects.toThrow(/^第1篇第6话大纲格式不正确，请重试$/);
  expect(send).toHaveBeenCalledTimes(2);
  expect(await candidateService.list(book.id)).toHaveLength(0);
});

it('模型返回前停止续排，迟到的响应不创建待审', async () => {
  const controller = new AbortController();
  vi.spyOn(generation, 'generateNextEpisodeOutlines').mockImplementation(async () => {
    controller.abort();
    return batch;
  });
  await expect(planNextEpisodes(session, book, arc, 5, controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
  expect(await candidateService.list(book.id)).toHaveLength(0);
});

it.each(['zh', 'ja'] as const)('保存后按 ID 重新取得 %s 篇纲，不能用错误话号覆盖前文', async lang => {
  const current = { ...book, lang, volumes: [{ ...arc, outline: '新しい旅' }] };
  await projectService.saveAggregate(current);
  const generate = vi.spyOn(generation, 'generateNextEpisodeOutlines').mockResolvedValue([{ ...batch[0], number: 1 }]);
  await expect(planNextEpisodes({ ...session, getCurrent: () => current }, book, { ...arc }, 1)).rejects.toThrow(/编号/);
  expect(generate).toHaveBeenCalledWith(expect.objectContaining({ lang }), expect.objectContaining({ outline: '新しい旅' }), 1, []);
  expect(await candidateService.list(book.id)).toHaveLength(0);
});

it('保存失败、作品切换、编号不连续、目标篇不在末尾均不请求模型', async () => {
  const generate = vi.spyOn(generation, 'generateNextEpisodeOutlines').mockResolvedValue(batch);
  await expect(planNextEpisodes({ ...session, saveNow: async () => { throw new Error('保存失败'); } }, book, arc, 5)).rejects.toThrow(/保存失败/);
  for (const current of [{ ...book, id: 'other' }, { ...book, chapters: book.chapters.slice(1) },
    { ...book, volumes: [arc, { ...arc, number: 2, id: 'new' }] }]) {
    await expect(planNextEpisodes({ ...session, getCurrent: () => current }, book, arc, 5)).rejects.toThrow();
  }
  expect(generate).not.toHaveBeenCalled();
});

it('续排只产生候选，重复点击不调用模型，确认后保留前五话并引导撰写第六话', async () => {
  const generate = vi.spyOn(generation, 'generateNextEpisodeOutlines').mockResolvedValue(batch);
  const before = await projectService.loadView(book.id);
  const { id } = await planNextEpisodes(session, book, arc, 5);
  expect(await candidateService.get(id)).toMatchObject({ projectId: book.id, targetId: arc.id, status: 'pending' });
  expect((await projectService.loadView(book.id))?.chapters).toEqual(before?.chapters);
  await expect(planNextEpisodes(session, book, arc, 5)).rejects.toThrow(/待审/);
  expect(generate).toHaveBeenCalledTimes(1);
  await candidateService.accept(id);
  const after = (await projectService.loadView(book.id))!;
  expect(after.chapters).toHaveLength(10);
  expect(after.chapters.slice(0, 5)).toEqual(before?.chapters);
  expect(after.volumes[0].targetChapterCount).toBe(10);
  expect(workshopAction(after)).toMatchObject({ kind: 'draft', chapter: { number: 6, title: '新话6' } });
});

it('生成中另处调整篇幅，过期的续排不能写入，也不能用旧配置再次发起', async () => {
  const generate = vi.spyOn(generation, 'generateNextEpisodeOutlines').mockImplementation(async () => {
    await projectService.saveAggregate({ ...book, targetLength: '50000' });
    return batch;
  });
  await expect(planNextEpisodes(session, book, arc, 5)).rejects.toThrow(/变化/);
  await expect(planNextEpisodes(session, book, arc, 5)).rejects.toThrow(/变化/);
  expect(generate).toHaveBeenCalledTimes(1);
  expect(await candidateService.list(book.id)).toHaveLength(0);
  expect((await projectService.loadView(book.id))?.targetLength).toBe('50000');
});
