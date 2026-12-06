import { afterEach, describe, expect, it } from 'vitest';
import { LightNovelStudioDatabase } from '../../src/database/db';
import { BackupService } from '../../src/services/backup-service';
import { LegacyService } from '../../src/services/legacy-service';
import { makeProject } from '../database/fixtures';

const databases: LightNovelStudioDatabase[] = [];
afterEach(async () => Promise.all(databases.splice(0).map(value => value.delete())));

describe('legacy read-only conversion', () => {
  it('converts once, preserves counts, and returns the same V2 project on retry', async () => {
    const data = new LightNovelStudioDatabase(`legacy-${crypto.randomUUID()}`);
    databases.push(data);
    const values = new Map<string, string>([['ln_studio_projects', JSON.stringify([makeProject(2)])]]);
    const storage = {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => { values.set(key, value); },
      removeItem: (key: string) => { values.delete(key); },
    };
    const backups = new BackupService(data, async () => undefined);
    const service = new LegacyService(data, backups, storage);
    const first = await service.convert('project-1');
    const second = await service.convert('project-1');
    expect(second.projectId).toBe(first.projectId);
    expect(await data.chapters.where('projectId').equals(first.projectId).count()).toBe(2);
    expect(await data.scenes.where('projectId').equals(first.projectId).count()).toBe(2);
    expect((await service.list())[0].convertedProjectId).toBe(first.projectId);
    await service.clearConverted();
    expect(values.has('ln_studio_projects')).toBe(false);
  });
});
