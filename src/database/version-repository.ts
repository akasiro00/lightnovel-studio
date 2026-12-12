import Dexie from 'dexie';
import type { DocumentVersion, VersionReason } from '../v2-types';
import { db, type LightNovelStudioDatabase } from './db';
import { countWords, sha256 } from './hash';

export interface CreateVersionInput {
  projectId: string;
  chapterId: string;
  content: string;
  reason: VersionReason;
  note?: string;
  parentVersionId?: string;
  createdBy?: DocumentVersion['createdBy'];
  sourceCandidateId?: string;
  chapterTitle?: string;
  volumeId?: string;
  chapterOrder?: number;
  volumeTitle?: string;
  volumeOrder?: number;
  volumeTargetChapterCount?: number;
}

export function versionCreator(reason: VersionReason): DocumentVersion['createdBy'] {
  if (reason === 'accepted_ai_draft') return 'ai';
  if (reason === 'auto_checkpoint' || reason === 'import') return 'system';
  return 'user';
}

export async function createVersionInCurrentTransaction(
  database: LightNovelStudioDatabase,
  input: CreateVersionInput,
): Promise<DocumentVersion> {
  const latest = await database.documentVersions
    .where('[chapterId+revision]')
    .between([input.chapterId, Dexie.minKey], [input.chapterId, Dexie.maxKey])
    .last();
  const version: DocumentVersion = {
    id: crypto.randomUUID(),
    projectId: input.projectId,
    chapterId: input.chapterId,
    revision: (latest?.revision ?? 0) + 1,
    content: input.content,
    contentHash: await Dexie.waitFor(sha256(input.content)),
    wordCount: countWords(input.content),
    reason: input.reason,
    note: input.note,
    parentVersionId: input.parentVersionId,
    createdAt: Date.now(),
    createdBy: input.createdBy ?? versionCreator(input.reason),
    sourceCandidateId: input.sourceCandidateId,
    chapterTitle: input.chapterTitle,
    volumeId: input.volumeId,
    chapterOrder: input.chapterOrder,
    volumeTitle: input.volumeTitle,
    volumeOrder: input.volumeOrder,
    volumeTargetChapterCount: input.volumeTargetChapterCount,
  };
  await database.documentVersions.add(version);
  return version;
}

export class VersionRepository {
  constructor(readonly database: LightNovelStudioDatabase = db) {}

  async create(input: CreateVersionInput): Promise<DocumentVersion> {
    return this.database.transaction('rw', this.database.documentVersions, () => (
      createVersionInCurrentTransaction(this.database, input)
    ));
  }

  getById(id: string): Promise<DocumentVersion | undefined> {
    return this.database.documentVersions.get(id);
  }

  async listByChapter(chapterId: string): Promise<DocumentVersion[]> {
    return this.database.documentVersions.where('chapterId').equals(chapterId).reverse().sortBy('revision');
  }

  async latestByChapter(chapterId: string): Promise<DocumentVersion | undefined> {
    return this.database.documentVersions
      .where('[chapterId+revision]')
      .between([chapterId, Dexie.minKey], [chapterId, Dexie.maxKey])
      .last();
  }

  async nextRevision(chapterId: string): Promise<number> {
    return ((await this.latestByChapter(chapterId))?.revision ?? 0) + 1;
  }

  async pruneAutoCheckpoints(chapterId: string, keep = 20): Promise<number> {
    return this.database.transaction(
      'rw',
      this.database.documentVersions,
      this.database.chapters,
      this.database.memorySources,
      this.database.aiCandidates,
      this.database.editionRevisions,
      async () => {
        const versions = await this.database.documentVersions.where('chapterId').equals(chapterId).toArray();
        const checkpoints = versions
          .filter(version => version.reason === 'auto_checkpoint')
          .sort((a, b) => b.createdAt - a.createdAt || b.revision - a.revision);
        const [chapter, sources, candidates, editions] = await Promise.all([
          this.database.chapters.get(chapterId),
          this.database.memorySources.where('chapterId').equals(chapterId).toArray(),
          this.database.aiCandidates.where('targetId').equals(chapterId).toArray(),
          this.database.editionRevisions.where('chapterId').equals(chapterId).toArray(),
        ]);
        const protectedIds = new Set<string>([
          ...(chapter?.currentVersionId ? [chapter.currentVersionId] : []),
          ...sources.map(source => source.documentVersionId),
          ...editions.map(edition => edition.source.documentVersionId),
          ...candidates.flatMap(candidate => candidate.baseVersionId ? [candidate.baseVersionId] : []),
          ...versions
            .filter(version => version.reason !== 'auto_checkpoint' && version.parentVersionId)
            .map(version => version.parentVersionId!),
        ]);
        const keepIds = new Set(checkpoints.slice(0, keep).map(version => version.id));
        const ids = checkpoints
          .filter(version => !keepIds.has(version.id) && !protectedIds.has(version.id))
          .map(version => version.id);
        if (ids.length) await this.database.documentVersions.bulkDelete(ids);
        return ids.length;
      },
    );
  }

  countProjectVersions(projectId: string): Promise<number> {
    return this.database.documentVersions.where('projectId').equals(projectId).count();
  }
}

export const versionRepository = new VersionRepository();
