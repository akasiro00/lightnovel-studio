import { afterEach, describe, expect, it } from 'vitest';
import { LightNovelStudioDatabase } from '../../src/database/db';
import { ProjectRepository } from '../../src/database/project-repository';
import { BackupService } from '../../src/services/backup-service';
import { VersionService } from '../../src/services/version-service';
import { makeProject } from '../database/fixtures';

const databases: LightNovelStudioDatabase[] = [];
afterEach(async () => Promise.all(databases.splice(0).map(value => value.delete())));

describe('complete project backup', () => {
  it('round-trips every table with fresh IDs and unchanged content hashes', async () => {
    const data = new LightNovelStudioDatabase(`backup-${crypto.randomUUID()}`);
    databases.push(data);
    const repository = new ProjectRepository(data);
    const versions = new VersionService(data);
    const downloads: string[] = [];
    const backups = new BackupService(data, async filename => { downloads.push(filename); });
    const project = makeProject(2);
    await repository.saveAggregate(project);
    await versions.createSnapshot(project.id, 'chapter-1', 'manual_snapshot');
    const exported = await backups.exportProject(project.id);
    const parsed = await backups.parseBackup(JSON.stringify(exported));
    expect(parsed.warnings).toEqual([]);
    expect(parsed.preview.versionCount).toBe(1);
    const result = await backups.importBackup(exported, { mode: 'copy' });
    expect(result.projectId).not.toBe(project.id);
    const copied = await backups.exportProject(result.projectId);
    expect(copied.counts).toEqual(exported.counts);
    expect(copied.project.chapters.map(row => row.contentHash)).toEqual(
      exported.project.chapters.map(row => row.contentHash),
    );
    expect(new Set(copied.project.chapters.map(row => row.id))).not.toContain('chapter-1');
    await backups.downloadBackup(copied);
    expect(downloads[0]).toContain('_backup_');
  });

  it('automatically downloads the target backup before overwrite', async () => {
    const data = new LightNovelStudioDatabase(`overwrite-${crypto.randomUUID()}`);
    databases.push(data);
    const repository = new ProjectRepository(data);
    const filenames: string[] = [];
    const backups = new BackupService(data, async filename => { filenames.push(filename); });
    const target = makeProject(1);
    await repository.saveAggregate(target);
    const incoming = structuredClone(target);
    incoming.id = 'incoming-project';
    incoming.title = '覆盖内容';
    incoming.volumes[0].id = 'incoming-volume';
    incoming.chapters[0].id = 'incoming-chapter';
    incoming.chapters[0].volumeId = 'incoming-volume';
    incoming.chapters[0].scenes[0].id = 'incoming-scene';
    const packageToImport = await backups.createBackupFromView(incoming);
    await backups.importBackup(packageToImport, { mode: 'overwrite', targetProjectId: target.id });
    expect(filenames).toHaveLength(1);
    expect(filenames[0]).toContain('overwrite_');
    expect((await repository.loadView(target.id))?.title).toBe('覆盖内容');
  });

  it('preserves aliases and referenced persisted characters in an emergency current-view export', async () => {
    const data = new LightNovelStudioDatabase(`emergency-export-${crypto.randomUUID()}`);
    databases.push(data);
    const repository = new ProjectRepository(data);
    const backups = new BackupService(data, async () => undefined);
    const project = makeProject(1);
    await repository.saveAggregate(project);
    await data.entities.update('character-1', { aliases: ['晴'] });
    const current = structuredClone(project);
    current.characters = [];
    const backup = await backups.exportProject(project.id, current);
    expect(backup.project.entities).toMatchObject([{ id: 'character-1', aliases: ['晴'] }]);
    expect(backup.warnings?.join('')).toContain('备份保留了这些角色');
  });

  it('parses an unchanged current-view export without a checksum warning', async () => {
    const data = new LightNovelStudioDatabase(`current-view-checksum-${crypto.randomUUID()}`);
    databases.push(data);
    const repository = new ProjectRepository(data);
    const backups = new BackupService(data, async () => undefined);
    const project = makeProject(2);
    await repository.saveAggregate(project);
    const currentView = (await repository.loadView(project.id))!;
    currentView.chapters[0].content += '尚未保存的内存修改';
    const backup = await backups.exportProject(project.id, currentView);
    const parsed = await backups.parseBackup(JSON.stringify(backup));
    expect(parsed.warnings).toEqual([]);
    expect(parsed.backup.checksum).toEqual(backup.checksum);
  });
});
