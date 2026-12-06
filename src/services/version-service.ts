import type { Project } from '../types';
import type { DocumentVersion, VersionReason } from '../v2-types';
import { db, type LightNovelStudioDatabase } from '../database/db';
import {
  VersionRepository,
  createVersionInCurrentTransaction,
  versionRepository,
} from '../database/version-repository';

const AUTO_CHECKPOINT_KEEP = 20;
const AUTO_CHECKPOINT_MIN_CHANGE = 200;
const AUTO_CHECKPOINT_MIN_AGE = 10 * 60 * 1000;

function changedCharacterCount(before: string, after: string): number {
  let prefix = 0;
  const shortest = Math.min(before.length, after.length);
  while (prefix < shortest && before[prefix] === after[prefix]) prefix += 1;
  let suffix = 0;
  while (suffix < shortest - prefix
    && before[before.length - 1 - suffix] === after[after.length - 1 - suffix]) suffix += 1;
  return Math.max(before.length - prefix - suffix, after.length - prefix - suffix);
}

export class VersionService {
  private readonly repository: VersionRepository;

  constructor(readonly database: LightNovelStudioDatabase = db) {
    this.repository = database === db ? versionRepository : new VersionRepository(database);
  }

  async createSnapshot(
    projectOrId: Project | string,
    chapterId: string,
    reason: VersionReason,
    note?: string,
  ): Promise<string> {
    const projectId = typeof projectOrId === 'string' ? projectOrId : projectOrId.id;
    const viewChapter = typeof projectOrId === 'string'
      ? undefined
      : projectOrId.chapters.find(chapter => chapter.id === chapterId);

    const version = await this.database.transaction(
      'rw',
      this.database.chapters,
      this.database.volumes,
      this.database.documentVersions,
      async () => {
        const chapter = await this.database.chapters.get(chapterId);
        if (!chapter || chapter.projectId !== projectId) throw new Error('章节不存在，无法创建版本快照。');
        const volume = await this.database.volumes.get(chapter.volumeId);
        if (!volume || volume.projectId !== projectId) throw new Error('章节所属卷不存在，无法创建版本快照。');
        const created = await createVersionInCurrentTransaction(this.database, {
          projectId,
          chapterId,
          content: viewChapter?.content ?? chapter.content,
          reason,
          note,
          parentVersionId: reason === 'auto_checkpoint' ? undefined : chapter.currentVersionId,
          chapterTitle: chapter.title,
          volumeId: chapter.volumeId,
          chapterOrder: chapter.order,
          volumeTitle: volume.title,
          volumeOrder: volume.order,
          volumeTargetChapterCount: volume.targetChapterCount,
        });
        await this.database.chapters.update(chapterId, { currentVersionId: created.id });
        return created;
      },
    );
    if (reason === 'auto_checkpoint') {
      await this.repository.pruneAutoCheckpoints(chapterId, AUTO_CHECKPOINT_KEEP);
    }
    return version.id;
  }

  getById(versionId: string): Promise<DocumentVersion | undefined> {
    return this.repository.getById(versionId);
  }

  listByChapter(chapterId: string): Promise<DocumentVersion[]> {
    return this.repository.listByChapter(chapterId);
  }

  async listDeletedChapterSnapshots(projectId: string): Promise<DocumentVersion[]> {
    const [versions, chapterIds] = await Promise.all([
      this.database.documentVersions.where('projectId').equals(projectId).toArray(),
      this.database.chapters.where('projectId').equals(projectId).primaryKeys() as Promise<string[]>,
    ]);
    const existing = new Set(chapterIds);
    return versions
      .filter(version => !existing.has(version.chapterId))
      .sort((a, b) => b.createdAt - a.createdAt || b.revision - a.revision);
  }

  countProjectVersions(projectId: string): Promise<number> {
    return this.repository.countProjectVersions(projectId);
  }

  async cleanupAutoCheckpoints(projectId: string): Promise<number> {
    const chapterIds = (await this.database.chapters.where('projectId').equals(projectId).primaryKeys()) as string[];
    let removed = 0;
    for (const chapterId of chapterIds) {
      removed += await this.repository.pruneAutoCheckpoints(chapterId, AUTO_CHECKPOINT_KEEP);
    }
    return removed;
  }

  async createAutoCheckpointIfNeeded(projectId: string, chapterId: string): Promise<string | undefined> {
    const [chapter, latest] = await Promise.all([
      this.database.chapters.get(chapterId),
      this.repository.latestByChapter(chapterId),
    ]);
    if (!chapter || chapter.projectId !== projectId || !chapter.content) return undefined;
    if (latest && Date.now() - latest.createdAt < AUTO_CHECKPOINT_MIN_AGE) return undefined;
    if (latest && changedCharacterCount(latest.content, chapter.content) < AUTO_CHECKPOINT_MIN_CHANGE) {
      return undefined;
    }
    return this.createSnapshot(projectId, chapterId, 'auto_checkpoint');
  }
}

export const versionService = new VersionService();
