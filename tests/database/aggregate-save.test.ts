import { afterEach, describe, expect, it } from 'vitest';
import { LightNovelStudioDatabase } from '../../src/database/db';
import { ProjectRepository } from '../../src/database/project-repository';
import { projectViewToRows } from '../../src/database/view-mapper';
import { hashProjectView, sha256Sync } from '../../src/database/hash';
import { ProjectService } from '../../src/services/project-service';
import type { CanonFact } from '../../src/v2-types';
import { makeProject } from './fixtures';

const databases: LightNovelStudioDatabase[] = [];
function database(): LightNovelStudioDatabase {
  const value = new LightNovelStudioDatabase(`aggregate-${crypto.randomUUID()}`);
  databases.push(value);
  return value;
}
afterEach(async () => Promise.all(databases.splice(0).map(value => value.delete())));

describe('aggregate saving', () => {
  it('keeps chapter and project hashes identical before and within a transaction', async () => {
    const data = database();
    const project = makeProject(2);
    project.chapters[0].content = '星轨。\n「雨だ」🌙'.repeat(500);
    const rows = await projectViewToRows(project, 1);
    expect(rows.project.aggregateHash).toBe(await hashProjectView(project));
    expect(rows.chapters[0].contentHash).toBe(sha256Sync(project.chapters[0].content));
    await data.transaction('rw', data.projects, async () => {
      const nested = await projectViewToRows(project, 1);
      expect(nested).toEqual(rows);
      await data.projects.put(nested.project);
    });
  });

  it('bulk puts only the changed child row and preserves entity aliases', async () => {
    const data = database();
    const repository = new ProjectRepository(data);
    const original = makeProject();
    await repository.saveAggregate(original);
    await data.entities.update('character-1', { aliases: ['小晴'] });
    const chapterUpdates: string[] = [];
    const volumeUpdates: string[] = [];
    const chapterHook = (_changes: unknown, key: unknown) => { chapterUpdates.push(String(key)); };
    const volumeHook = (_changes: unknown, key: unknown) => { volumeUpdates.push(String(key)); };
    data.chapters.hook('updating').subscribe(chapterHook);
    data.volumes.hook('updating').subscribe(volumeHook);
    const changed = structuredClone(original);
    changed.chapters[1].title = '唯一改动';
    await repository.saveAggregate(changed);
    data.chapters.hook('updating').unsubscribe(chapterHook);
    data.volumes.hook('updating').unsubscribe(volumeHook);
    expect(chapterUpdates).toEqual(['chapter-2']);
    expect(volumeUpdates).toEqual([]);
    expect((await data.entities.get('character-1'))?.aliases).toEqual(['小晴']);
  });

  it('synchronizes removals and keeps a recoverable deletion snapshot', async () => {
    const data = database();
    const service = new ProjectService(data);
    const project = makeProject();
    await service.saveAggregate(project);
    const changed = structuredClone(project);
    changed.chapters.splice(0, 1);
    await service.saveAggregate(changed);
    expect(await data.chapters.get('chapter-1')).toBeUndefined();
    expect(await data.scenes.get('scene-1')).toBeUndefined();
    const versions = await data.documentVersions.where('chapterId').equals('chapter-1').toArray();
    expect(versions).toMatchObject([{ reason: 'manual_snapshot', chapterTitle: '第1章', volumeId: 'volume-1' }]);
  });

  it('rolls the entire aggregate transaction back when one table fails', async () => {
    const data = database();
    const repository = new ProjectRepository(data);
    const project = makeProject(1);
    await repository.saveAggregate(project);
    const failure = () => { throw new Error('simulated write failure'); };
    data.scenes.hook('creating').subscribe(failure);
    const changed = structuredClone(project);
    changed.volumes[0].title = '不应提交';
    changed.chapters[0].scenes.push({
      id: 'scene-new', title: '', location: '', time: '', pov: '', characters: '', events: '',
      emotion: '', keyDialogue: '', foreshadowing: '',
    });
    await expect(repository.saveAggregate(changed)).rejects.toThrow('simulated write failure');
    data.scenes.hook('creating').unsubscribe(failure);
    expect((await data.volumes.get('volume-1'))?.title).toBe('第一卷');
    expect(await data.scenes.get('scene-new')).toBeUndefined();
  });

  it('rejects deleting an entity still referenced by canon', async () => {
    const data = database();
    const repository = new ProjectRepository(data);
    const project = makeProject(1);
    await repository.saveAggregate(project);
    const fact: CanonFact = {
      id: 'fact-1', projectId: project.id, subjectEntityId: 'character-1', predicate: 'age',
      objectValue: '17', status: 'confirmed', importance: 'normal', sourceIds: [],
      createdAt: 1, updatedAt: 1,
    };
    await data.canonFacts.add(fact);
    const changed = structuredClone(project);
    changed.characters = [];
    await expect(repository.saveAggregate(changed)).rejects.toThrow('已被场景或正典记忆引用');
    expect(await data.entities.get('character-1')).toBeDefined();
  });

  it('measures the required warm single-chapter save on 500 chapters / 300k characters', async () => {
    const repository = new ProjectRepository(database());
    const project = makeProject(500);
    project.chapters.forEach(chapter => { chapter.content = '星轨'.repeat(300); });
    await repository.saveAggregate(project);
    const changed = structuredClone(project);
    changed.chapters[249].content += '改';
    const start = performance.now();
    await repository.saveAggregate(changed);
    const elapsed = performance.now() - start;
    console.info(`aggregate-save-warm-500-chapters-300k-ms=${elapsed.toFixed(1)}`);
    expect(elapsed).toBeLessThan(150);
  });
});
