import { beforeEach, expect, it } from 'vitest';
import { db } from '../../src/database/db';
import { projectService } from '../../src/services/project-service';
import { candidateService } from '../../src/services/candidate-service';
import { resumeChapter, resumePlan } from '../../src/services/workshop-progress';
import { captureWritingBase, saveDraftCandidate } from '../../src/services/ai-candidate-helpers';
import { makeProject } from '../database/fixtures';

const book = makeProject();
beforeEach(async () => {
  await db.delete();
  await db.open();
  await projectService.saveAggregate(book);
});
it('resumes only a matching pending outline checkpoint, never the accepted book', async () => {
  const hash = (await db.projects.get(book.id))!.aggregateHash;
  const snapshot = { ...book, title: '下一班车' };
  const c = await candidateService.create({ projectId: book.id, targetId: book.id, targetType: 'outline', taskType: 'one_click_planning', baseProjectHash: hash, payload: { kind: 'project_snapshot', project: snapshot } });
  expect((await resumePlan(book.id, c.id, hash)).title).toBe(snapshot.title);
  await expect(resumePlan('another', c.id, hash)).rejects.toThrow();
  await expect(resumePlan(book.id, c.id, 'other')).rejects.toThrow();
  await candidateService.reject(c.id);
  await expect(resumePlan(book.id, c.id, hash)).rejects.toThrow();
  expect((await db.projects.get(book.id))?.title).toBe(book.title);
});
it('does not reuse a chapter after editing or assign a late result to a newer base', async () => {
  const session = { getCurrent: () => book, saveNow: async () => undefined, reload: async () => undefined, runExclusive: async <T>(work: () => Promise<T>) => work(), onError: (e: unknown) => { throw e; } };
  const base = await captureWritingBase(book.id, book.chapters[0]);
  const id = await saveDraftCandidate(session, base, 'chapter_draft', '草稿', '草稿');
  expect(await resumeChapter(book.id, base.id, id)).toBe('草稿');
  await expect(resumeChapter('other', base.id, id)).rejects.toThrow();
  const changed = structuredClone(book);
  changed.chapters[0].content = '手工改写';
  await projectService.saveAggregate(changed);
  await expect(resumeChapter(book.id, base.id, id)).rejects.toThrow();
  await expect(saveDraftCandidate(session, base, 'chapter_draft', '旧结果', '旧结果')).rejects.toThrow(/变化/);
});
