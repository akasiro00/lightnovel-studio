import { beforeEach, expect, it } from 'vitest';
import { db } from '../../src/database/db';
import { candidateService } from '../../src/services/candidate-service';
import { projectService } from '../../src/services/project-service';
import { capturePlanningBase, savePlanningCandidate } from '../../src/services/ai-candidate-helpers';
import type { ProjectSession } from '../../src/store/ProjectStoreContext';
import { makeProject } from '../database/fixtures';

const book = { ...makeProject(), title: '新建作品', storyOutline: '' };
const plan = { ...book, title: '无人站的末班车', storyOutline: '有人在站台等了十年。' };
const operations: string[] = [];
const session: ProjectSession = {
  getCurrent: () => book,
  saveNow: async () => { operations.push('save'); },
  reload: async () => { operations.push('reload'); },
  runExclusive: async action => { operations.push('lock'); return action(); },
  onError: error => { throw error; },
};

beforeEach(async () => {
  operations.length = 0;
  await db.delete();
  await db.open();
  await projectService.saveAggregate(book);
});

it('keeps a proposed title through checkpoints but only changes the book on approval', async () => {
  const hash = await capturePlanningBase(session, book);
  const id = await savePlanningCandidate(session, plan, 'one_click_planning', hash);
  expect(operations).toEqual(['save', 'lock', 'save', 'reload']);
  const updated = { ...plan, world: { ...plan.world, overview: '每晚只来一班车' } };
  expect(await savePlanningCandidate(session, updated, 'one_click_planning', hash, id)).toBe(id);
  expect(await projectService.loadView(book.id)).toMatchObject({ title: book.title, storyOutline: '' });
  await candidateService.accept(id);
  expect(await projectService.loadView(book.id)).toMatchObject({ title: plan.title, storyOutline: plan.storyOutline, world: updated.world });
});

it('does not overwrite a title entered while the AI was running or after the preview', async () => {
  const hash = await capturePlanningBase(session, book);
  const id = await savePlanningCandidate(session, plan, 'story_outline', hash);
  await projectService.saveAggregate({ ...book, title: '作者手填的新名字' });
  await expect(savePlanningCandidate(session, plan, 'story_outline', hash)).rejects.toThrow(/变化/);
  await expect(candidateService.accept(id)).rejects.toThrow();
  await expect(capturePlanningBase(session, book)).rejects.toThrow(/变化/);
  expect((await projectService.loadView(book.id))?.title).toBe('作者手填的新名字');
});
