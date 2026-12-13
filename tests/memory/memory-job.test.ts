import 'fake-indexeddb/auto';
import { beforeEach, expect, it, vi } from 'vitest';
import { db } from '../../src/database/db';
import { sha256Sync } from '../../src/database/hash';
import { genWithMeta } from '../../src/llm';
import { newChapter, newProject, newVolume } from '../../src/storage';
import { projectService } from '../../src/services/project-service';
import { versionService } from '../../src/services/version-service';
import { CreationJobs } from '../../src/services/creation-jobs';
import { createMemoryWorker } from '../../src/services/memory-job';
import { OperationGate } from '../../src/store/operation-gate';
import type { ProjectSession } from '../../src/store/ProjectStoreContext';

vi.mock('../../src/llm', () => ({ genWithMeta: vi.fn(), clearGenerationResults: vi.fn(), consumeGenerationResults: () => ({}) }));
beforeEach(async () => {
  await db.delete();
  await db.open();
  vi.mocked(genWithMeta).mockReset();
});

async function setup() {
  const volume = newVolume(1);
  const chapter = { ...newChapter(1, volume.id), status: 'complete' as const, content: '雨停了。', wordCount: 4 };
  let project = await projectService.saveAggregate({ ...newProject(), volumes: [volume], chapters: [chapter] });
  const gate = new OperationGate(() => {});
  const saveNow = vi.fn(async () => { project = await projectService.saveAggregate(project); });
  const reload = vi.fn(async () => { project = (await projectService.loadView(project.id))!; });
  const session: ProjectSession = { saveNow, reload, getCurrent: () => project, runExclusive: gate.run.bind(gate), onError: vi.fn() };
  const jobs = new CreationJobs(() => () => {});
  jobs.setProject({ id: project.id, collaborationMode: project.collaborationMode });
  const response = Promise.withResolvers<void>();
  vi.mocked(genWithMeta).mockImplementationOnce(async () => {
    await response.promise;
    return { text: '{"proposals":[]}', model: 'mock', provider: 'custom', durationMs: 12 };
  });
  const id = jobs.enqueue({ projectId: project.id, chapterId: chapter.id, volumeId: volume.id, number: 1,
    contentHash: sha256Sync(chapter.content), status: chapter.status, automatic: true, mode: 'auto' }, createMemoryWorker(session));
  await vi.waitFor(() => expect(genWithMeta).toHaveBeenCalledTimes(1));
  return { session, jobs, gate, id, reload, saveNow, finish: response.resolve };
}

it.each(['auto_checkpoint', 'manual_snapshot'] as const)('checks the same-text %s created while queued', async reason => {
  const volume = newVolume(1);
  const chapter = { ...newChapter(1, volume.id), content: '雨停了。', wordCount: 4 };
  let project = await projectService.saveAggregate({ ...newProject(), volumes: [volume], chapters: [chapter] });
  const reload = async () => { project = (await projectService.loadView(project.id))!; };
  const gate = new OperationGate(() => {});
  const jobs = new CreationJobs(() => () => {});
  jobs.setProject({ id: project.id, collaborationMode: project.collaborationMode });
  const release = jobs.holdImmediate()!;
  const session: ProjectSession = { getCurrent: () => project, saveNow: vi.fn(), reload, runExclusive: gate.run.bind(gate), onError: vi.fn() };
  vi.mocked(genWithMeta).mockResolvedValueOnce({ text: '{"proposals":[]}', model: 'mock', provider: 'custom', durationMs: 12 });
  jobs.enqueue({ projectId: project.id, chapterId: chapter.id, volumeId: volume.id, number: 1, contentHash: sha256Sync(chapter.content),
    baseVersionId: project.chapters[0].currentVersionId, status: chapter.status, automatic: false, mode: 'auto' }, createMemoryWorker(session));
  await versionService.createSnapshot(project.id, chapter.id, reason);
  await reload();
  release();
  await vi.waitFor(() => expect(jobs.snapshot().notice).toBeDefined());
  if (reason === 'auto_checkpoint') {
    expect(jobs.snapshot().notice?.candidateId).toBeTruthy();
    expect(genWithMeta).toHaveBeenCalledOnce();
  } else {
    expect(jobs.snapshot().notice?.message).toContain('版本已变化');
    expect(genWithMeta).not.toHaveBeenCalled();
  }
});

it('releases the gate for editing, preserves unsaved input on save failure and retries only submission', async () => {
  const { jobs, session, reload, gate, saveNow, finish } = await setup();
  await gate.run(async () => {
    const project = session.getCurrent()!;
    project.chapters.push({ ...newChapter(2, project.volumes[0].id), content: '下一话。', wordCount: 4 });
  });
  saveNow.mockRejectedValueOnce(new Error('磁盘已满'));
  finish();
  await vi.waitFor(() => expect(jobs.snapshot().active?.phase).toBe('retry'));
  expect(reload).toHaveBeenCalledTimes(1);
  expect(await db.aiCandidates.count()).toBe(0);
  expect(session.getCurrent()?.chapters[1].content).toBe('下一话。');
  jobs.retry();
  await vi.waitFor(() => expect(jobs.snapshot().notice?.candidateId).toBeTruthy());
  expect(session.getCurrent()?.chapters[1].content).toBe('下一话。');
  expect(await db.aiCandidates.count()).toBe(1);
  expect(genWithMeta).toHaveBeenCalledTimes(1);
});

it('discards a late response even if the transport ignores cancellation', async () => {
  const { jobs, id, finish } = await setup();
  jobs.cancel(id);
  finish();
  await vi.waitFor(() => expect(jobs.snapshot().notice?.message).toContain('已取消'));
  expect(await db.aiCandidates.count()).toBe(0);
});

it('keeps a direct link to the saved candidate if the view cannot reload', async () => {
  const { jobs, session, reload, finish } = await setup();
  reload.mockRejectedValueOnce(new Error('读取失败'));
  finish();
  await vi.waitFor(() => expect(jobs.snapshot().notice?.message).toContain('候选已保存'));
  const candidates = await db.aiCandidates.toArray();
  expect(candidates).toHaveLength(1);
  expect(jobs.snapshot().notice?.candidateId).toBe(candidates[0].id);
  expect(session.onError).toHaveBeenCalledOnce();
  expect(genWithMeta).toHaveBeenCalledOnce();
});

it('does not accept a response after the source changes during inference', async () => {
  const { jobs, session, finish } = await setup();
  session.getCurrent()!.chapters[0].content = '雨没停。';
  finish();
  await vi.waitFor(() => expect(jobs.snapshot().notice?.message).toContain('变化'));
  expect(await db.aiCandidates.count()).toBe(0);
});
