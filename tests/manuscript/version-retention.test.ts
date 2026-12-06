import { afterEach, describe, expect, it } from 'vitest';
import { LightNovelStudioDatabase } from '../../src/database/db';
import { ProjectRepository } from '../../src/database/project-repository';
import { VersionService } from '../../src/services/version-service';
import { makeProject } from '../database/fixtures';

const databases: LightNovelStudioDatabase[] = [];
afterEach(async () => Promise.all(databases.splice(0).map(value => value.delete())));

describe('version retention', () => {
  it('keeps 20 auto checkpoints while never pruning manual snapshots', async () => {
    const data = new LightNovelStudioDatabase(`retention-${crypto.randomUUID()}`);
    databases.push(data);
    const repository = new ProjectRepository(data);
    const service = new VersionService(data);
    const project = makeProject(1);
    await repository.saveAggregate(project);
    await service.createSnapshot(project.id, 'chapter-1', 'manual_snapshot');
    for (let index = 0; index < 25; index += 1) {
      await data.chapters.update('chapter-1', { content: `检查点 ${index}` });
      await service.createSnapshot(project.id, 'chapter-1', 'auto_checkpoint');
    }
    const history = await service.listByChapter('chapter-1');
    expect(history.filter(version => version.reason === 'auto_checkpoint')).toHaveLength(20);
    expect(history.filter(version => version.reason === 'manual_snapshot')).toHaveLength(1);
  });
});
