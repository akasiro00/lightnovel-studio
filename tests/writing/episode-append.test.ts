import { beforeEach, expect, it, vi } from 'vitest';
import { db } from '../../src/database/db';
import * as generation from '../../src/generation';
import { candidateService } from '../../src/services/candidate-service';
import { projectService } from '../../src/services/project-service';
import { episodePreview, editEpisodePlan, reviewEpisodePlan, rollingIntent, createRollingWorker } from '../../src/services/rolling-planner';
import { CreationJobs } from '../../src/services/creation-jobs';
import { backupService } from '../../src/services/backup-service';
import { makeProject } from '../database/fixtures';
import type { ProjectSession } from '../../src/store/ProjectStoreContext';
const book = { ...makeProject(5), writingMode: 'web' as const };
const arc = book.volumes[0];
const batch = [{number: 6, title:'新话', summary:'星轨'}];
const intent = () => rollingIntent(book, arc, 1);
const session: ProjectSession = { getCurrent: () => book, saveNow: async () => undefined, reload: async () => undefined,
  runExclusive: action => action(), onError: error => { throw error; } };
const run = () => createRollingWorker(session)(intent(), { signal:new AbortController().signal, phase:vi.fn(), waitForRetry: vi.fn() });
beforeEach(async () => {
  vi.restoreAllMocks(); await db.delete(); await db.open(); await projectService.saveAggregate(book);
  vi.spyOn(generation,'generateNextEpisodeOutlines').mockResolvedValue(batch);
});
it('预约去重，排队期间手写建话则不发送', async () => {
  const jobs = new CreationJobs(() => () => undefined); jobs.setProject({ id: book.id, collaborationMode: book.collaborationMode });
  const release = jobs.holdImmediate()!;
  const id = jobs.enqueueRolling(intent(), createRollingWorker(session));
  expect(() => jobs.enqueueRolling({...intent(),count:2},createRollingWorker(session))).toThrow(/取消旧任务/);
  await projectService.saveAggregate({...makeProject(6),writingMode:'web'});
  release(); await vi.waitFor(()=>expect(jobs.snapshot().notice?.message).toMatch(/变化/));
  expect(generation.generateNextEpisodeOutlines).not.toHaveBeenCalled();
});
it('两标签提交查重，改正文后仅追加空话，保留新稿和旧章 ID', async () => {
  await Promise.allSettled([run(),run()]);
  const rows = await candidateService.list(book.id,['pending']); expect(rows).toHaveLength(1);
  const row = rows[0]; expect(row.payload).toMatchObject({ kind:'episode_append', episodes:batch });
  const view = (await projectService.loadView(book.id))!;
  view.chapters[0].content += '！'; await projectService.saveAggregate(view);
  const added = episodePreview(view,arc.id,row)!;
  await editEpisodePlan(session, book.id,arc.id,row,[{...added[0], title:'改过'}]);
  const updated = (await candidateService.get(row.id))!;
  await expect(candidateService.accept(row.id,row)).rejects.toThrow();
  const outcome = await reviewEpisodePlan(session,book.id,arc.id,updated,'accept');
  const saved = (await projectService.loadView(book.id))!;
  expect(saved.chapters[0].content).toBe(view.chapters[0].content);
  expect(saved.chapters.at(-1)).toMatchObject({id:outcome.chapterId, content:'',title:'改过',number:6});
  await expect(candidateService.accept(row.id)).rejects.toThrow();
});
it('版本错误或正文补丁不得导入，复制重映射并失效，原样恢复可审核',async()=>{
  await run(); const data = await backupService.exportProject(book.id);
  for (const bad of [{version:2},{content:'补丁'},{count:4}]) {
    const copy=structuredClone(data); Object.assign(copy.project.aiCandidates[0].payload as object,bad);
    await expect(backupService.importBackup(copy,{mode:'copy'})).rejects.toThrow();
  }
  const copy = await backupService.importBackup(data,{mode:'copy'});
  const [row]=await candidateService.list(copy.projectId);
  expect(row.status).toBe('stale'); expect(row.targetId).not.toBe(arc.id);
  expect(row.payload).toMatchObject({tailChapterId:(await projectService.loadView(copy.projectId))?.chapters.at(-1)?.id});
  await db.delete(); await db.open();
  await backupService.restoreExactBackup(data);
  const [exact]=await candidateService.list(book.id,['pending']);
  expect(episodePreview(book,arc.id,exact)).toHaveLength(1);
  await reviewEpisodePlan(session,book.id,arc.id,exact,'reject');
  expect((await candidateService.get(exact.id))?.status).toBe('rejected');
});
it('接受事务前新增伏笔使旧结果失效',async()=>{
  const {candidateId}=await run();
  const save=projectService.saveAggregate.bind(projectService);
  vi.spyOn(projectService,'saveAggregate').mockImplementationOnce(async (next,opt)=>{
    await db.plotThreads.add({ id:'relevant',projectId:book.id,status:'open',title:'星轨',description:'追查',type:'mystery',introducedAt:{timelineId:'main',order:1},payoffSourceIds:[],sourceIds:[],createdAt:1,updatedAt:1 });
    return save(next,opt);
  });
  await expect(candidateService.accept(candidateId!)).rejects.toThrow();
  expect((await projectService.loadView(book.id))?.chapters).toHaveLength(5);
});
