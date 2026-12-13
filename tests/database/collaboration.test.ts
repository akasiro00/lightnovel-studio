import { afterEach, expect, it } from 'vitest';
import { LightNovelStudioDatabase } from '../../src/database/db';
import { hashProjectView } from '../../src/database/hash';
import { projectRecordSchema } from '../../src/database/schemas';
import { BackupService } from '../../src/services/backup-service';
import { ProjectService } from '../../src/services/project-service';
import { newProject } from '../../src/storage';
import { makeProject } from './fixtures';

const data = new LightNovelStudioDatabase(`collaboration-${crypto.randomUUID()}`);
const projects = new ProjectService(data);
const backups = new BackupService(data);
afterEach(async () => { await data.delete({ disableAutoOpen: false }); });

it('starts new books in coauthor mode without upgrading an old book on save', async () => {
  expect(newProject().collaborationMode).toBe('coauthor');
  const old = makeProject();
  const saved = await projects.saveAggregate(old);
  expect(saved).not.toHaveProperty('collaborationMode');
  expect(await projects.getAggregateHash(old.id)).toBe(await hashProjectView(old));
  const backup = await backups.exportProject(old.id);
  const { projectId } = await backups.importBackup(backup, { mode: 'copy' });
  expect(await projects.loadView(projectId)).not.toHaveProperty('collaborationMode');
  expect(() => projectRecordSchema.parse({ ...backup.project.project, planning: {
    ...backup.project.project.planning, collaborationMode: 'unknown',
  } })).toThrow();
});

it.each(['editor', 'coauthor', 'smart'] as const)('retains %s on switching books, copying and exact restore', async collaborationMode => {
  const baseline = await projects.saveAggregate(makeProject());
  const book = { ...baseline, collaborationMode };
  const saved = await projects.saveAggregate(book, { collaborationModeChange: { expectedMode: baseline.collaborationMode, nextMode: collaborationMode } });
  expect(saved.collaborationMode).toBe(collaborationMode);
  expect(await hashProjectView(saved)).toBe(await projects.getAggregateHash(book.id));
  const backup = await backups.exportProject(book.id);
  const { projectId } = await backups.importBackup(backup, { mode: 'copy' });
  expect(projectId).not.toBe(book.id);
  expect((await projects.loadView(projectId))?.collaborationMode).toBe(collaborationMode);
  const nextMode = collaborationMode === 'smart' ? 'editor' : 'smart';
  const changed = await projects.saveAggregate({ ...saved, collaborationMode: nextMode }, { collaborationModeChange: { expectedMode: collaborationMode, nextMode } });
  expect(await hashProjectView(changed)).not.toBe(await hashProjectView(saved));
  await backups.restoreExactBackup(backup);
  expect((await projects.loadView(book.id))?.collaborationMode).toBe(collaborationMode);
  expect((await projects.loadView(projectId))?.collaborationMode).toBe(collaborationMode);
});

it.each([undefined, 'smart'] as const)('applying a snapshot with mode %s cannot grant batch permission', async mode => {
  const current = await projects.saveAggregate({ ...makeProject(), collaborationMode: 'coauthor' });
  const baseProjectHash = await projects.getAggregateHash(current.id);
  const snapshot = { ...current, summary: '新的简介', collaborationMode: mode };
  const id = crypto.randomUUID();
  await data.aiCandidates.add({ id, projectId: current.id, targetId: current.id, targetType: 'outline',
    taskType: 'story_outline', status: 'pending', baseProjectHash, payload: { kind: 'project_snapshot', project: snapshot },
    createdAt: 1, updatedAt: 1 });
  await projects.saveAggregate(snapshot, { acceptCandidateId: id, expectedAggregateHash: baseProjectHash });
  expect(await projects.loadView(current.id)).toMatchObject({ summary: '新的简介', collaborationMode: 'coauthor' });
});

it('a stale tab saving its manuscript cannot silently restore a broader permission', async () => {
  const initial = { ...makeProject(), collaborationMode: 'smart' as const };
  const first = await projects.saveAggregate(initial, { collaborationModeChange: { expectedMode: undefined, nextMode: 'smart' } });
  const otherTab = new ProjectService(data);
  const stale = await otherTab.loadView(first.id);
  await projects.saveAggregate({ ...first, collaborationMode: 'editor' }, { collaborationModeChange: { expectedMode: 'smart', nextMode: 'editor' } });
  await expect(otherTab.saveAggregate({ ...stale!, title: '过期页面' })).rejects.toThrow(/协作/);
  expect((await projects.loadView(first.id))?.collaborationMode).toBe('editor');
});
