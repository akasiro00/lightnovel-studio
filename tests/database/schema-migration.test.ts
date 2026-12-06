import Dexie, { type Table } from 'dexie';
import { afterEach, describe, expect, it } from 'vitest';
import { LightNovelStudioDatabase } from '../../src/database/db';
import { MigrationService } from '../../src/services/migration-service';
import type { DocumentVersion, SchemaMigrationRun } from '../../src/v2-types';

const names: string[] = [];
afterEach(async () => Promise.all(names.splice(0).map(name => Dexie.delete(name))));

class VersionOneDatabase extends Dexie {
  documentVersions!: Table<DocumentVersion, string>;
  schemaMigrations!: Table<SchemaMigrationRun, string>;
  constructor(name: string) {
    super(name);
    this.version(1).stores({
      documentVersions: 'id, projectId, chapterId, revision, createdAt, &[chapterId+revision], [projectId+createdAt]',
      schemaMigrations: 'id, status, startedAt',
    });
  }
}

async function oldDatabase(name: string): Promise<VersionOneDatabase> {
  const old = new VersionOneDatabase(name);
  await old.open();
  await old.documentVersions.add({
    id: 'version-1', projectId: 'project-1', chapterId: 'chapter-1', revision: 1,
    content: '正文', contentHash: '0'.repeat(64), wordCount: 2, reason: 'import',
    createdAt: 1, createdBy: 'system',
  });
  old.close();
  return old;
}

describe('schema migration gate', () => {
  it('rejects empty, future, and physically inconsistent database packages', () => {
    const service = new MigrationService(new LightNovelStudioDatabase(`migration-validate-${crypto.randomUUID()}`), async () => undefined);
    expect(() => service.parseDatabaseBackup(JSON.stringify({
      format: 'lightnovel-studio-database', formatVersion: 1, schemaVersion: 999,
      physicalVersion: 9990, exportedAt: new Date().toISOString(), stores: {}, counts: {},
    }))).toThrow('格式或版本无效');
    expect(() => service.parseDatabaseBackup(JSON.stringify({
      format: 'lightnovel-studio-database', formatVersion: 1, schemaVersion: 1,
      physicalVersion: 20, exportedAt: new Date().toISOString(), stores: {}, counts: {},
    }))).toThrow('物理版本');
    expect(() => service.parseDatabaseBackup(JSON.stringify({
      format: 'lightnovel-studio-database', formatVersion: 1, schemaVersion: 1,
      physicalVersion: 10, exportedAt: new Date().toISOString(), stores: {}, counts: {},
    }))).toThrow('必需的对象仓库');
  });

  it('downloads the physical old database before upgrading and remains idempotent', async () => {
    const name = `migration-${crypto.randomUUID()}`;
    names.push(name);
    await oldDatabase(name);
    const current = new LightNovelStudioDatabase(name);
    const downloads: { filename: string; contents: string }[] = [];
    const service = new MigrationService(current, async (filename, contents) => {
      downloads.push({ filename, contents });
    });
    const first = await service.initializeDatabase();
    expect(first.status).toBe('upgraded');
    expect(downloads).toHaveLength(1);
    expect(JSON.parse(downloads[0].contents).stores.documentVersions.rows).toHaveLength(1);
    expect(await current.documentVersions.get('version-1')).toBeDefined();
    const second = await service.initializeDatabase();
    expect(second.status).toBe('current');
    expect(downloads).toHaveLength(1);
    current.close();
  });

  it('blocks without changing the physical version when pre-upgrade download fails', async () => {
    const name = `migration-blocked-${crypto.randomUUID()}`;
    names.push(name);
    await oldDatabase(name);
    const current = new LightNovelStudioDatabase(name);
    const service = new MigrationService(current, async () => { throw new Error('download denied'); });
    await expect(service.initializeDatabase()).rejects.toThrow('升级前备份失败');
    expect(current.isOpen()).toBe(false);
    const old = new VersionOneDatabase(name);
    await old.open();
    expect(await old.documentVersions.get('version-1')).toBeDefined();
    expect((await old.schemaMigrations.toArray()).some(run => run.status === 'blocked')).toBe(true);
    old.close();
  });

  it('preflights and restores an automatic database backup after downloading the current database', async () => {
    const name = `migration-restore-${crypto.randomUUID()}`;
    names.push(name);
    await oldDatabase(name);
    const current = new LightNovelStudioDatabase(name);
    const downloads: { filename: string; contents: string }[] = [];
    const service = new MigrationService(current, async (filename, contents) => {
      downloads.push({ filename, contents });
    });
    await service.initializeDatabase();
    const oldBackup = service.parseDatabaseBackup(downloads[0].contents);
    await service.restoreDatabaseBackup(oldBackup);
    expect(downloads).toHaveLength(2);
    expect(downloads[1].filename).toContain('prerestore');
    const restored = new VersionOneDatabase(name);
    await restored.open();
    expect(await restored.documentVersions.get('version-1')).toBeDefined();
    restored.close();
  });
});
