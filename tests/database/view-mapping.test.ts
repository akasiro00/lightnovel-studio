import { afterEach, describe, expect, it } from 'vitest';
import { LightNovelStudioDatabase } from '../../src/database/db';
import { ProjectRepository } from '../../src/database/project-repository';
import { makeProject } from './fixtures';

const databases: LightNovelStudioDatabase[] = [];
function database(): LightNovelStudioDatabase {
  const value = new LightNovelStudioDatabase(`view-${crypto.randomUUID()}`);
  databases.push(value);
  return value;
}
afterEach(async () => Promise.all(databases.splice(0).map(value => value.delete())));

describe('project view mapping', () => {
  it('round-trips every existing panel field through normalized rows', async () => {
    const repository = new ProjectRepository(database());
    const original = { ...makeProject(), subversionOps: ['保留选择'], customSubversionOps: ['自定义方向'] };
    const saved = await repository.saveAggregate(original);
    expect({ ...saved, updatedAt: original.updatedAt }).toEqual(original);
  });

  it('loads ordered children through compound parent/order indexes', async () => {
    const repository = new ProjectRepository(database());
    const original = makeProject(3);
    original.chapters.reverse();
    await repository.saveAggregate(original);
    const loaded = await repository.loadView(original.id);
    expect(loaded?.chapters.map(chapter => chapter.id)).toEqual(original.chapters.map(chapter => chapter.id));
    expect(loaded?.chapters[0].scenes[0].id).toBe(original.chapters[0].scenes[0].id);
  });
});
