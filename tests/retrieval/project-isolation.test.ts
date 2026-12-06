import { beforeEach, describe, expect, it } from 'vitest';
import { db } from '../../src/database/db';
import { retrievalService } from '../../src/services/retrieval-service';
import { chapter, project, resetDatabase, version } from '../memory/fixtures';

describe('retrieval project isolation and incremental indexing', () => {
  beforeEach(async () => { await resetDatabase(); retrievalService.invalidateProject('project-a'); retrievalService.invalidateProject('project-b'); });

  it('never returns another project and indexes only each chapter current version', async () => {
    const aOld = await version('旧稿写着月光港。', 'project-a', 'chapter-a', 'a-v1', 1);
    const aCurrent = await version('新版写着星辉列车。', 'project-a', 'chapter-a', 'a-v2', 2);
    const bCurrent = await version('另一作品也有星辉列车秘密。', 'project-b', 'chapter-b', 'b-v1', 1);
    await db.projects.bulkPut([project('project-a'), project('project-b')]);
    await db.chapters.bulkPut([
      { ...chapter('project-a', 'chapter-a', aCurrent.content), currentVersionId: 'a-v2' },
      { ...chapter('project-b', 'chapter-b', bCurrent.content), currentVersionId: 'b-v1' },
    ]);
    await db.documentVersions.bulkPut([aOld, aCurrent, bCurrent]);
    const hits = await retrievalService.searchExcerpts({ projectId: 'project-a', query: '星辉列车' });
    expect(hits).toHaveLength(1);
    expect(hits[0].documentVersionId).toBe('a-v2');
    expect(hits[0].text).not.toContain('另一作品');
    expect(retrievalService.getIndexedVersionIds('project-a')).toEqual(['a-v2']);
  });

  it('notices a changed currentVersionId and replaces all old chapter documents', async () => {
    const oldVersion = await version('旧稿只提到蓝鸟。', 'project-a', 'chapter-a', 'a-v1', 1);
    const nextVersion = await version('新稿改成白鲸。', 'project-a', 'chapter-a', 'a-v2', 2);
    await db.projects.put(project());
    await db.chapters.put({ ...chapter('project-a', 'chapter-a', oldVersion.content), currentVersionId: oldVersion.id });
    await db.documentVersions.bulkPut([oldVersion, nextVersion]);
    await retrievalService.searchExcerpts({ projectId: 'project-a', query: '蓝鸟' });
    await db.chapters.update('chapter-a', { currentVersionId: nextVersion.id, content: nextVersion.content });
    expect(await retrievalService.searchExcerpts({ projectId: 'project-a', query: '蓝鸟' })).toEqual([]);
    expect((await retrievalService.searchExcerpts({ projectId: 'project-a', query: '白鲸' }))[0].documentVersionId).toBe(nextVersion.id);
  });
});

