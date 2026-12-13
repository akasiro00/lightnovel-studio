import { afterEach, describe, expect, it } from 'vitest';
import { LightNovelStudioDatabase } from '../../src/database/db';
import { ProjectRepository } from '../../src/database/project-repository';
import { BackupService } from '../../src/services/backup-service';
import { LocalStorageSyncService, type SyncFetcher } from '../../src/services/local-storage-sync';
import { VersionService } from '../../src/services/version-service';
import type { ProjectBackupV1 } from '../../src/v2-types';
import type { LocalDiskProjectMeta } from '../../server/local-storage';
import { makeCharacter, makeProject } from '../database/fixtures';
import { sha256Sync } from '../../src/database/hash';

const databases: LightNovelStudioDatabase[] = [];
function createDb() {
  const instance = new LightNovelStudioDatabase(`local-sync-${crypto.randomUUID()}`);
  databases.push(instance);
  return instance;
}

afterEach(async () => Promise.all(databases.splice(0).map(value => value.delete())));

function jsonRes(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  });
}

function createMemoryDisk() {
  const store = new Map<string, { meta: LocalDiskProjectMeta; raw: string }>();

  const fetcher: SyncFetcher = async (input, init) => {
    const url = typeof input === 'string' ? input : input.toString();
    const method = (init?.method ?? 'GET').toUpperCase();

    if (method === 'GET' && url === '/api/local-storage/projects') {
      return jsonRes(200, {
        available: true,
        dataDir: 'D:/mock/local-data',
        projects: [...store.values()].map(entry => entry.meta),
      });
    }

    const prefix = '/api/local-storage/projects/';
    if (url.startsWith(prefix)) {
      const projectId = decodeURIComponent(url.slice(prefix.length));
      if (method === 'GET') {
        const entry = store.get(projectId);
        if (!entry) return jsonRes(404, { error: { message: 'missing' } });
        return new Response(entry.raw, {
          status: 200,
          headers: { 'content-type': 'application/json; charset=utf-8' },
        });
      }
      if (method === 'PUT') {
        const payload = JSON.parse(String(init?.body ?? '{}')) as { backup: ProjectBackupV1 };
        const p = payload.backup.project.project;
        const meta: LocalDiskProjectMeta = {
          id: p.id,
          title: p.title,
          genre: p.genre,
          lang: p.lang,
          createdAt: p.createdAt,
          updatedAt: p.updatedAt,
          aggregateHash: p.aggregateHash,
          checksum: payload.backup.checksum?.value,
          wordCount: p.statistics.wordCount,
          volumeCount: p.statistics.volumeCount,
          chapterCount: p.statistics.chapterCount,
          ...(p.deletedAt !== undefined ? { deletedAt: p.deletedAt } : {}),
        };
        store.set(p.id, { meta, raw: JSON.stringify(payload.backup) });
        return jsonRes(200, { ok: true, dataDir: 'D:/mock/local-data', meta });
      }
    }

    return jsonRes(404, { error: { message: 'not found' } });
  };

  return { store, fetcher };
}

describe('local storage bidirectional sync', () => {
  it('syncs author-note and legacy relationships together and restores their original IDs', async () => {
    const database = createDb();
    const project = makeProject(1);
    project.characters.push({ ...makeCharacter('character-2'), name: '明夏' });
    await new ProjectRepository(database).saveAggregate(project);
    const common = { projectId: project.id, createdAt: 1, updatedAt: 1, currentStatus: 'active' as const };
    const rows = [
      { ...common, id: 'r1', fromEntityId: 'character-1', toEntityId: 'character-2', relationType: '盟友',
        provenance: { kind: 'author_note' as const, entityId: 'character-1' } },
      { ...common, id: 'r2', fromEntityId: 'character-2', toEntityId: 'character-1', relationType: '友人' },
    ];
    await database.relationships.bulkAdd(rows);
    const { fetcher } = createMemoryDisk();
    const sync = new LocalStorageSyncService({ database, backup: new BackupService(database), fetcher });
    expect(await sync.syncAll()).toEqual({ uploaded: 1, downloaded: 0, skipped: 0, failed: 0 });
    const other = createDb();
    const restore = new LocalStorageSyncService({ database: other, backup: new BackupService(other), fetcher });
    expect(await restore.syncAll()).toEqual({ uploaded: 0, downloaded: 1, skipped: 0, failed: 0 });
    expect(await other.relationships.toArray()).toEqual(rows);
    expect(await restore.syncAll()).toEqual({ uploaded: 0, downloaded: 0, skipped: 1, failed: 0 });
  });

  it('syncs historical memory after blank lines and rejects incorrect evidence without touching disk', async () => {
    const database = createDb();
    const repo = new ProjectRepository(database);
    const project = makeProject(1);
    const content = '\r\n钟声\r\n\r\n \n\n　🌸钟声\n';
    project.chapters[0].content = content;
    await repo.saveAggregate(project);
    const chapterId = project.chapters[0].id;
    const documentVersionId = await new VersionService(database).createSnapshot(project.id, chapterId, 'manual_snapshot');
    const common = { projectId: project.id, createdAt: 1, updatedAt: 1 };
    const startOffset = content.lastIndexOf('钟声');
    const anchor = { chapterId, documentVersionId, paragraphIndex: 2, startOffset, endOffset: startOffset + 2, quote: '钟声', quoteHash: sha256Sync('钟声') };
    await database.plotThreads.add({ ...common, id: 'thread', type: 'mystery', title: '钟', description: '', introducedAt: { timelineId: 'main', order: 1 }, status: 'open', sourceIds: ['source'], payoffSourceIds: [] });
    const source = { ...common, id: 'source', recordId: 'thread', recordType: 'plot_thread', chapterId, documentVersionId, paragraphIndex: 2, anchor };
    await database.memorySources.add(source);
    project.chapters[0].content = '新稿';
    await repo.saveAggregate(project);
    const backup = new BackupService(database);
    const disk = createMemoryDisk();
    const sync = new LocalStorageSyncService({ database, backup, fetcher: disk.fetcher });
    const original = await backup.exportProject(project.id);
    expect((await backup.parseBackup(JSON.stringify(original))).warnings).toEqual([]);
    expect((await sync.syncAll()).uploaded).toBe(1);
    const saved = disk.store.get(project.id)?.raw;
    await database.memorySources.put({ ...source, paragraphIndex: 0, anchor: { ...anchor, paragraphIndex: 0 } });
    expect((await sync.syncAll()).failed).toBe(1);
    expect(disk.store.get(project.id)?.raw).toBe(saved);
    await database.memorySources.put({ ...source, anchor: { ...anchor, quoteHash: sha256Sync('错') } });
    await expect(backup.exportProject(project.id)).rejects.toThrow('引用哈希');
    await database.memorySources.put(source);
    expect((await sync.syncAll()).skipped).toBe(1);
    const fresh = createDb();
    const restore = new LocalStorageSyncService({ database: fresh, backup: new BackupService(fresh), fetcher: disk.fetcher });
    expect((await restore.syncAll()).downloaded).toBe(1);
    expect((await fresh.memorySources.get('source'))?.anchor).toEqual(anchor);
    expect((await restore.syncAll()).skipped).toBe(1);
  });
  it('does not fork an unchanged pre-edition disk backup solely because the table is new', async () => {
    const database = createDb();
    const project = makeProject(1);
    await new ProjectRepository(database).saveAggregate(project);
    const disk = createMemoryDisk();
    const service = new LocalStorageSyncService({ database, backup: new BackupService(database), fetcher: disk.fetcher });
    await service.syncAll();
    const entry = disk.store.get(project.id)!;
    const old = JSON.parse(entry.raw);
    delete old.project.editionRevisions;
    delete old.counts.editionRevisions;
    old.schemaVersion = 3;
    old.checksum.value = sha256Sync(JSON.stringify(old.project));
    entry.meta.checksum = old.checksum.value;
    entry.raw = JSON.stringify(old);
    await database.syncBases.clear();
    expect((await service.syncAll()).skipped).toBe(1);
    expect(await database.projects.count()).toBe(1);
  });
  it('uploads browser-only project (with versions) to empty disk and restores to a fresh browser with exact IDs', async () => {
    const dbA = createDb();
    const repoA = new ProjectRepository(dbA);
    const versionsA = new VersionService(dbA);
    const backupA = new BackupService(dbA, async () => undefined);
    const project = makeProject(2);
    await repoA.saveAggregate(project);
    await versionsA.createSnapshot(project.id, 'chapter-1', 'manual_snapshot', '手动快照');

    const disk = createMemoryDisk();
    const syncA = new LocalStorageSyncService({ database: dbA, backup: backupA, fetcher: disk.fetcher });
    const first = await syncA.syncAll();
    expect(first).toEqual({ uploaded: 1, downloaded: 0, skipped: 0, failed: 0 });
    expect(disk.store.has(project.id)).toBe(true);

    const dbB = createDb();
    const backupB = new BackupService(dbB, async () => undefined);
    const syncB = new LocalStorageSyncService({ database: dbB, backup: backupB, fetcher: disk.fetcher });
    const second = await syncB.syncAll();
    expect(second).toEqual({ uploaded: 0, downloaded: 1, skipped: 0, failed: 0 });

    const restoredProject = await dbB.projects.get(project.id);
    expect(restoredProject?.title).toBe('星轨');
    expect(await dbB.documentVersions.where('projectId').equals(project.id).count()).toBe(1);

    const third = await syncB.syncAll();
    expect(third).toEqual({ uploaded: 0, downloaded: 0, skipped: 1, failed: 0 });
  });

  it('resolves conflicts by newer updatedAt in both directions', async () => {
    const disk = createMemoryDisk();

    const dbA = createDb();
    const repoA = new ProjectRepository(dbA);
    const backupA = new BackupService(dbA, async () => undefined);
    const p1 = makeProject(1);
    await repoA.saveAggregate(p1);
    const syncA = new LocalStorageSyncService({ database: dbA, backup: backupA, fetcher: disk.fetcher });
    await syncA.syncAll();

    // Case 1: browser becomes newer -> uploads to disk
    const updatedView = (await repoA.loadView(p1.id))!;
    updatedView.title = '浏览器较新版本';
    await repoA.saveAggregate(updatedView);
    const pushRes = await syncA.syncAll();
    expect(pushRes.uploaded).toBe(1);
    expect(disk.store.get(p1.id)?.meta.title).toBe('浏览器较新版本');

    // Case 2: disk has newer timestamp than a second browser -> downloads from disk
    const dbB = createDb();
    const repoB = new ProjectRepository(dbB);
    const backupB = new BackupService(dbB, async () => undefined);
    const older = makeProject(1);
    older.title = '旧本地版本';
    await repoB.saveAggregate(older);
    await dbB.projects.update(p1.id, { updatedAt: disk.store.get(p1.id)!.meta.updatedAt - 10_000 });

    const syncB = new LocalStorageSyncService({ database: dbB, backup: backupB, fetcher: disk.fetcher });
    const pullRes = await syncB.syncAll();
    expect(pullRes.downloaded).toBe(1);
    expect((await dbB.projects.get(p1.id))?.title).toBe('浏览器较新版本');
    expect((await dbB.projects.toArray()).map(p => p.title)).toContain('旧本地版本（同步冲突副本）');
  });

  it('preserves both branches when two browsers edit from the same baseline', async () => {
    const disk = createMemoryDisk();
    const a = createDb(), b = createDb();
    const project = makeProject(1);
    const setup = (database: LightNovelStudioDatabase) => new LocalStorageSyncService({ database, backup: new BackupService(database), fetcher: disk.fetcher });
    const first = setup(a), second = setup(b);
    await new ProjectRepository(a).saveAggregate(project);
    await first.syncAll();
    await second.syncAll();
    await new ProjectRepository(a).saveAggregate({ ...project, title: '甲稿' });
    await new ProjectRepository(b).saveAggregate({ ...project, title: '乙稿' });
    await first.syncAll();
    expect((await second.syncAll()).failed).toBe(0);
    expect((await b.projects.toArray()).map(p => p.title).sort()).toEqual(['甲稿', '乙稿（同步冲突副本）'].sort());
    expect(second.getState().errorMessage).toContain('冲突副本');
  });

  it('syncs soft-deleted trash state to disk without erasing disk copy', async () => {
    const disk = createMemoryDisk();
    const dbA = createDb();
    const repoA = new ProjectRepository(dbA);
    const backupA = new BackupService(dbA, async () => undefined);
    const p = makeProject(1);
    await repoA.saveAggregate(p);
    await repoA.softDelete(p.id);

    const syncA = new LocalStorageSyncService({ database: dbA, backup: backupA, fetcher: disk.fetcher });
    const res = await syncA.syncAll();
    expect(res.uploaded).toBe(1);
    expect(disk.store.get(p.id)?.meta.deletedAt).toBeTypeOf('number');

    const dbB = createDb();
    const syncB = new LocalStorageSyncService({
      database: dbB,
      backup: new BackupService(dbB, async () => undefined),
      fetcher: disk.fetcher,
    });
    await syncB.syncAll();
    expect((await dbB.projects.get(p.id))?.deletedAt).toBeTypeOf('number');
  });

  it('degrades gracefully when local storage middleware is unavailable (static build)', async () => {
    const data = createDb();
    const htmlFetcher: SyncFetcher = async () => new Response('<!doctype html><html></html>', {
      status: 200,
      headers: { 'content-type': 'text/html' },
    });
    const sync = new LocalStorageSyncService({
      database: data,
      backup: new BackupService(data, async () => undefined),
      fetcher: htmlFetcher,
    });
    const summary = await sync.syncAll();
    expect(summary).toEqual({ uploaded: 0, downloaded: 0, skipped: 0, failed: 0 });
    expect(sync.getState().available).toBe(false);
    expect(sync.getState().status).toBe('unavailable');
  });

  it('deduplicates rapid scheduleProjectSync calls and persists the latest edit', async () => {
    const disk = createMemoryDisk();
    const data = createDb();
    const repo = new ProjectRepository(data);
    const p = makeProject(1);
    await repo.saveAggregate(p);

    const sync = new LocalStorageSyncService({
      database: data,
      backup: new BackupService(data, async () => undefined),
      fetcher: disk.fetcher,
    });

    p.title = '第一版';
    await repo.saveAggregate(p);
    sync.scheduleProjectSync(p.id);
    p.title = '最终版';
    await repo.saveAggregate(p);
    sync.scheduleProjectSync(p.id);

    await sync.waitForIdle();
    expect(disk.store.get(p.id)?.meta.title).toBe('最终版');
  });
});
