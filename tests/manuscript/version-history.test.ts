import { afterEach, describe, expect, it } from 'vitest';
import { LightNovelStudioDatabase } from '../../src/database/db';
import { ProjectRepository } from '../../src/database/project-repository';
import { ManuscriptService, StaleCandidateError } from '../../src/services/manuscript-service';
import { VersionService } from '../../src/services/version-service';
import { sha256 } from '../../src/database/hash';
import type { AICandidate } from '../../src/v2-types';
import { makeProject } from '../database/fixtures';

const databases: LightNovelStudioDatabase[] = [];
function database(): LightNovelStudioDatabase {
  const value = new LightNovelStudioDatabase(`versions-${crypto.randomUUID()}`);
  databases.push(value);
  return value;
}
afterEach(async () => Promise.all(databases.splice(0).map(value => value.delete())));

describe('immutable version history', () => {
  it('Web 已完稿话修改正文后恢复草稿，原版本保持不变', async () => {
    const data = database();
    const project = makeProject(1);
    project.writingMode = 'web';
    project.chapters[0].status = 'complete';
    await new ProjectRepository(data).saveAggregate(project);
    const original = await new VersionService(data).createSnapshot(project.id, 'chapter-1', 'manual_snapshot');
    await new ManuscriptService(data).commitChapter({ projectId: project.id, chapterId: 'chapter-1', content: '新稿', origin: 'user_edit' });
    expect((await data.chapters.get('chapter-1'))?.status).toBe('draft');
    expect((await data.documentVersions.get(original))?.content).toBe(project.chapters[0].content);
    expect((await data.projects.get(project.id))?.statistics.completedChapterCount).toBe(0);
  });
  it('serializes concurrent revision allocation and restores by creating a new revision', async () => {
    const data = database();
    const repository = new ProjectRepository(data);
    const versions = new VersionService(data);
    const manuscript = new ManuscriptService(data);
    const project = makeProject(1);
    await repository.saveAggregate(project);
    await Promise.all(Array.from({ length: 5 }, (_, index) => (
      versions.createSnapshot(project.id, 'chapter-1', 'manual_snapshot', `snapshot ${index}`)
    )));
    const history = await versions.listByChapter('chapter-1');
    expect(history.map(version => version.revision).sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5]);
    const source = history.find(version => version.revision === 2)!;
    await data.chapters.update('chapter-1', { content: '后来正文', contentHash: await sha256('后来正文') });
    const restored = await manuscript.restoreVersion(source.id);
    expect(restored.revision).toBe(7);
    expect((await data.chapters.get('chapter-1'))?.content).toBe(source.content);
    expect(await data.documentVersions.get(source.id)).toEqual(source);
    const safetySnapshot = (await versions.listByChapter('chapter-1'))
      .find(version => version.note === '恢复版本前自动保留当前正文');
    expect(safetySnapshot?.content).toBe('后来正文');
    expect((await data.documentVersions.get(restored.versionId))?.parentVersionId).toBe(safetySnapshot?.id);
  });

  it('atomically accepts an AI draft with before and accepted snapshots', async () => {
    const data = database();
    const repository = new ProjectRepository(data);
    const versions = new VersionService(data);
    const manuscript = new ManuscriptService(data);
    const project = makeProject(1);
    await repository.saveAggregate(project);
    await versions.createSnapshot(project.id, 'chapter-1', 'manual_snapshot');
    const chapter = (await data.chapters.get('chapter-1'))!;
    const candidate: AICandidate = {
      id: 'candidate-1', projectId: project.id, taskType: 'chapter_draft', targetType: 'chapter',
      targetId: chapter.id, baseVersionId: chapter.currentVersionId, baseContentHash: chapter.contentHash,
      payload: { content: 'AI 正文' }, status: 'pending', createdAt: 1, updatedAt: 1,
    };
    await data.aiCandidates.add(candidate);
    const accepted = await manuscript.commitChapter({
      projectId: project.id,
      chapterId: chapter.id,
      content: 'AI 正文',
      origin: 'ai_accept',
      candidateId: candidate.id,
      expectedBaseVersionId: chapter.currentVersionId,
      expectedBaseContentHash: chapter.contentHash,
    });
    const history = await versions.listByChapter(chapter.id);
    expect(history.sort((a, b) => a.revision - b.revision).slice(-2).map(version => version.reason))
      .toEqual(['before_ai_rewrite', 'accepted_ai_draft']);
    expect((await data.aiCandidates.get(candidate.id))?.acceptedVersionId).toBe(accepted.versionId);
    expect((await data.chapters.get(chapter.id))?.content).toBe('AI 正文');
  });

  it('commits stale status without changing正文 when the content hash moved', async () => {
    const data = database();
    const repository = new ProjectRepository(data);
    const manuscript = new ManuscriptService(data);
    const project = makeProject(1);
    await repository.saveAggregate(project);
    const chapter = (await data.chapters.get('chapter-1'))!;
    await data.aiCandidates.add({
      id: 'candidate-stale', projectId: project.id, taskType: 'chapter_draft', targetType: 'chapter',
      targetId: chapter.id, baseVersionId: chapter.currentVersionId, baseContentHash: chapter.contentHash,
      payload: { content: '候选' }, status: 'pending', createdAt: 1, updatedAt: 1,
    });
    await data.chapters.update(chapter.id, { content: '作者新编辑', contentHash: 'f'.repeat(64) });
    await expect(manuscript.commitChapter({
      projectId: project.id, chapterId: chapter.id, content: '候选', origin: 'ai_accept',
      candidateId: 'candidate-stale', expectedBaseContentHash: chapter.contentHash,
    })).rejects.toBeInstanceOf(StaleCandidateError);
    expect((await data.aiCandidates.get('candidate-stale'))?.status).toBe('stale');
    expect((await data.chapters.get(chapter.id))?.content).toBe('作者新编辑');
    expect(await data.documentVersions.where('chapterId').equals(chapter.id).count()).toBe(0);
  });

  it('rolls candidate, versions, chapter and project back on an acceptance write error', async () => {
    const data = database();
    const repository = new ProjectRepository(data);
    const manuscript = new ManuscriptService(data);
    const project = makeProject(1);
    await repository.saveAggregate(project);
    const chapter = (await data.chapters.get('chapter-1'))!;
    await data.aiCandidates.add({
      id: 'candidate-fail', projectId: project.id, taskType: 'chapter_draft', targetType: 'chapter',
      targetId: chapter.id, baseContentHash: chapter.contentHash, payload: {}, status: 'pending',
      createdAt: 1, updatedAt: 1,
    });
    const fail = () => { throw new Error('version write failed'); };
    data.documentVersions.hook('creating').subscribe(fail);
    await expect(manuscript.commitChapter({
      projectId: project.id, chapterId: chapter.id, content: 'AI', origin: 'ai_accept',
      candidateId: 'candidate-fail', expectedBaseContentHash: chapter.contentHash,
    })).rejects.toThrow('version write failed');
    data.documentVersions.hook('creating').unsubscribe(fail);
    expect((await data.aiCandidates.get('candidate-fail'))?.status).toBe('pending');
    expect((await data.chapters.get(chapter.id))?.content).toBe(chapter.content);
    expect(await data.documentVersions.count()).toBe(0);
  });
});
