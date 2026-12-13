import { afterEach, describe, expect, it } from 'vitest';
import { LightNovelStudioDatabase } from '../../src/database/db';
import { ProjectRepository } from '../../src/database/project-repository';
import { BackupService } from '../../src/services/backup-service';
import { makeCharacter, makeProject } from '../database/fixtures';

const databases: LightNovelStudioDatabase[] = [];
afterEach(async () => Promise.all(databases.splice(0).map(value => value.delete())));

describe('backup validation', () => {
  it('rejects malformed relationship provenance and notes attributed to the wrong character', async () => {
    const data = new LightNovelStudioDatabase(`reject-note-${crypto.randomUUID()}`);
    databases.push(data);
    const service = new BackupService(data);
    const project = makeProject(1);
    project.characters.push({ ...makeCharacter('character-2'), name: '明夏' });
    const backup = await service.createBackupFromView(project);
    backup.counts.relationships = 1;
    const parse = (provenance: unknown) => service.parseBackup(JSON.stringify({
      ...backup, project: { ...backup.project, relationships: [{
        id: 'r1', projectId: project.id, fromEntityId: 'character-1', toEntityId: 'character-2',
        relationType: '盟友', currentStatus: 'active', createdAt: 1, updatedAt: 1, provenance,
      }] },
    }));
    await expect(parse({ kind: 'unknown', entityId: 'character-1' })).rejects.toThrow('kind');
    await expect(parse({ kind: 'author_note', entityId: 'character-1', extra: true })).rejects.toThrow('extra');
    await expect(parse({ kind: 'author_note', entityId: 'foreign' })).rejects.toThrow('备注来源');
    await expect(parse({ kind: 'author_note', entityId: 'character-2' })).rejects.toThrow('备注来源');
  });

  it('rejects malformed JSON, duplicate IDs, dangling references, hashes and counts', async () => {
    const data = new LightNovelStudioDatabase(`reject-${crypto.randomUUID()}`);
    databases.push(data);
    const repository = new ProjectRepository(data);
    const service = new BackupService(data, async () => undefined);
    const project = makeProject(1);
    await repository.saveAggregate(project);
    const valid = await service.exportProject(project.id);
    await expect(service.parseBackup('{')).rejects.toThrow('有效的 JSON');

    const duplicate = structuredClone(valid);
    duplicate.project.volumes[0].id = duplicate.project.project.id;
    await expect(service.parseBackup(JSON.stringify(duplicate))).rejects.toThrow('重复 ID');

    const dangling = structuredClone(valid);
    dangling.project.chapters[0].volumeId = 'missing';
    await expect(service.parseBackup(JSON.stringify(dangling))).rejects.toThrow('不存在的卷');

    const badHash = structuredClone(valid);
    badHash.project.chapters[0].contentHash = 'f'.repeat(64);
    await expect(service.parseBackup(JSON.stringify(badHash))).rejects.toThrow('正文哈希不匹配');

    const badCount = structuredClone(valid);
    badCount.counts.chapters = 99;
    await expect(service.parseBackup(JSON.stringify(badCount))).rejects.toThrow('表计数');
    expect(await data.projects.count()).toBe(1);
  });

  it('warns rather than rejects on a checksum-only mismatch', async () => {
    const data = new LightNovelStudioDatabase(`checksum-${crypto.randomUUID()}`);
    databases.push(data);
    const repository = new ProjectRepository(data);
    const service = new BackupService(data, async () => undefined);
    const project = makeProject(1);
    await repository.saveAggregate(project);
    const backup = await service.exportProject(project.id);
    backup.checksum!.value = '0'.repeat(64);
    const parsed = await service.parseBackup(JSON.stringify(backup));
    expect(parsed.warnings).toContain('备份校验和不匹配，但结构与引用校验已通过。');
  });

  it('rolls all imported rows back when a table write fails', async () => {
    const data = new LightNovelStudioDatabase(`import-rollback-${crypto.randomUUID()}`);
    databases.push(data);
    const repository = new ProjectRepository(data);
    const service = new BackupService(data, async () => undefined);
    const project = makeProject(1);
    await repository.saveAggregate(project);
    const backup = await service.exportProject(project.id);
    const failure = () => { throw new Error('chapter import failed'); };
    data.chapters.hook('creating').subscribe(failure);
    await expect(service.importBackup(backup, { mode: 'copy' })).rejects.toThrow('chapter import failed');
    data.chapters.hook('creating').unsubscribe(failure);
    expect(await data.projects.count()).toBe(1);
  });
});
