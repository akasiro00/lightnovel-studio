import type { ChapterRecord, DocumentVersion, VersionReason } from '../v2-types';
import Dexie from 'dexie';
import { db, type LightNovelStudioDatabase } from '../database/db';
import { countWords, sha256 } from '../database/hash';
import { createVersionInCurrentTransaction } from '../database/version-repository';
import { assertCollaboration, candidateCollaborationIntent } from './collaboration';

export type ManuscriptOrigin = 'user_edit' | 'ai_accept' | 'restore' | 'import';

export interface CommitChapterInput {
  projectId?: string;
  chapterId: string;
  content: string;
  origin: ManuscriptOrigin;
  candidateId?: string;
  expectedBaseVersionId?: string;
  expectedBaseContentHash?: string;
  markSceneDraftedId?: string;
}

export interface CommitChapterResult {
  versionId: string;
  revision: number;
}

export class StaleCandidateError extends Error {
  constructor() {
    super('章节正文已在候选生成后发生变化，候选已标记为过期。');
    this.name = 'StaleCandidateError';
  }
}

function reasonForOrigin(origin: ManuscriptOrigin): VersionReason {
  if (origin === 'ai_accept') return 'accepted_ai_draft';
  if (origin === 'restore') return 'restore';
  if (origin === 'import') return 'import';
  return 'manual_snapshot';
}

export class ManuscriptService {
  constructor(readonly database: LightNovelStudioDatabase = db) {}

  async commitChapter(input: CommitChapterInput): Promise<CommitChapterResult> {
    let stale = false;
    const result = await this.database.transaction(
      'rw',
      [
        this.database.chapters,
        this.database.documentVersions,
        this.database.aiCandidates,
        this.database.projects,
        this.database.volumes,
        this.database.scenes,
      ],
      async () => {
        const chapter = await this.database.chapters.get(input.chapterId);
        if (!chapter || (input.projectId && chapter.projectId !== input.projectId)) {
          throw new Error('章节不存在，无法提交正文。');
        }
        const volume = await this.database.volumes.get(chapter.volumeId);
        if (!volume || volume.projectId !== chapter.projectId) throw new Error('章节所属卷不存在。');

        const candidate = input.candidateId
          ? await this.database.aiCandidates.get(input.candidateId)
          : undefined;
        if (input.origin === 'ai_accept') {
          if (!candidate || candidate.targetType !== 'chapter' || candidate.projectId !== chapter.projectId
            || candidate.targetId !== chapter.id || candidate.status !== 'pending') {
            throw new Error('AI 候选不存在、目标不匹配或已处理。');
          }
          const expected = input.expectedBaseVersionId ?? candidate.baseVersionId;
          const expectedHash = input.expectedBaseContentHash ?? candidate.baseContentHash;
          if (expected !== chapter.currentVersionId || candidate.baseVersionId !== chapter.currentVersionId
            || (expectedHash !== undefined && expectedHash !== chapter.contentHash)
            || (candidate.baseContentHash !== undefined && candidate.baseContentHash !== chapter.contentHash)) {
            candidate.status = 'stale';
            candidate.updatedAt = Date.now();
            await this.database.aiCandidates.put(candidate);
            stale = true;
            return undefined;
          }
        }

        const project = await this.database.projects.get(chapter.projectId);
        if (!project) throw new Error('章节所属作品不存在。');
        if (candidate) assertCollaboration(project, candidateCollaborationIntent(candidate));

        let parentVersionId = chapter.currentVersionId;
        if (input.origin === 'ai_accept') {
          const before = await createVersionInCurrentTransaction(this.database, {
            projectId: chapter.projectId,
            chapterId: chapter.id,
            content: chapter.content,
            reason: 'before_ai_rewrite',
            parentVersionId,
            chapterTitle: chapter.title,
            volumeId: chapter.volumeId,
            chapterOrder: chapter.order,
            volumeTitle: volume.title,
            volumeOrder: volume.order,
            volumeTargetChapterCount: volume.targetChapterCount,
          });
          parentVersionId = before.id;
        }

        const accepted = await createVersionInCurrentTransaction(this.database, {
          projectId: chapter.projectId,
          chapterId: chapter.id,
          content: input.content,
          reason: reasonForOrigin(input.origin),
          parentVersionId,
          sourceCandidateId: input.candidateId,
          chapterTitle: chapter.title,
          volumeId: chapter.volumeId,
          chapterOrder: chapter.order,
          volumeTitle: volume.title,
          volumeOrder: volume.order,
          volumeTargetChapterCount: volume.targetChapterCount,
        });
        const revisedEpisode = project.planning.writingMode === 'web' && input.content !== chapter.content;
        const nextStatus: ChapterRecord['status'] = input.content
          ? (chapter.status === 'complete' && !revisedEpisode ? 'complete' : 'draft')
          : 'planned';
        const updated: Partial<ChapterRecord> = {
          content: input.content,
          contentHash: accepted.contentHash,
          wordCount: countWords(input.content),
          currentVersionId: accepted.id,
          updatedAt: Date.now(),
          status: nextStatus,
        };
        await this.database.chapters.update(chapter.id, updated);
        if (input.markSceneDraftedId) {
          const targetScene = await this.database.scenes.get(input.markSceneDraftedId);
          if (targetScene && targetScene.projectId === chapter.projectId && targetScene.chapterId === chapter.id) {
            await this.database.scenes.update(targetScene.id, { drafted: true, updatedAt: Date.now() });
          }
        }
        const completedDelta = Number(nextStatus === 'complete') - Number(chapter.status === 'complete');
        project.statistics = {
          ...project.statistics,
          wordCount: project.statistics.wordCount - chapter.wordCount + accepted.wordCount,
          completedChapterCount: project.statistics.completedChapterCount + completedDelta,
        };
        project.updatedAt = Date.now();
        project.aggregateHash = await Dexie.waitFor(sha256(
          `${project.aggregateHash}:${chapter.id}:${accepted.contentHash}:${project.updatedAt}`,
        ));
        await this.database.projects.put(project);
        if (candidate) {
          candidate.status = 'accepted';
          candidate.acceptedAt = Date.now();
          candidate.acceptedVersionId = accepted.id;
          candidate.updatedAt = Date.now();
          await this.database.aiCandidates.put(candidate);
        }
        return { versionId: accepted.id, revision: accepted.revision };
      },
    );
    if (stale) throw new StaleCandidateError();
    if (!result) throw new Error('正文提交未完成。');
    return result;
  }

  saveChapterContent(input: CommitChapterInput): Promise<CommitChapterResult> {
    return this.commitChapter(input);
  }

  async restoreVersion(versionId: string): Promise<CommitChapterResult> {
    const source = await this.database.documentVersions.get(versionId);
    if (!source) throw new Error('要恢复的版本不存在。');
    const recoveryMetadata = source.volumeId && source.chapterOrder !== undefined
      ? source
      : (await this.database.documentVersions.where('chapterId').equals(source.chapterId).toArray())
        .find(version => version.volumeId && version.chapterOrder !== undefined);
    return this.database.transaction(
      'rw',
      this.database.documentVersions,
      this.database.chapters,
      this.database.volumes,
      this.database.projects,
      async () => {
        let chapter = await this.database.chapters.get(source.chapterId);
        const recreated = !chapter;
        let recreatedVolume = false;
        if (!chapter) {
          if (!recoveryMetadata?.volumeId || recoveryMetadata.chapterOrder === undefined) {
            throw new Error('该历史版本缺少章节归属信息，无法重建已删除章节。');
          }
          let volume = await this.database.volumes.get(recoveryMetadata.volumeId);
          if (!volume) {
            if (recoveryMetadata.volumeTitle === undefined || recoveryMetadata.volumeOrder === undefined) {
              throw new Error('原章节所属卷已不存在，且版本缺少卷元数据，无法自动重建章节。');
            }
            const now = Date.now();
            volume = {
              id: recoveryMetadata.volumeId,
              projectId: source.projectId,
              order: recoveryMetadata.volumeOrder,
              title: recoveryMetadata.volumeTitle,
              outline: '',
              outlineStale: true,
              targetChapterCount: recoveryMetadata.volumeTargetChapterCount ?? 10,
              createdAt: now,
              updatedAt: now,
            };
            await this.database.volumes.add(volume);
            recreatedVolume = true;
          } else if (volume.projectId !== source.projectId) {
            throw new Error('原章节所属卷 ID 已被其他作品占用，无法自动重建章节。');
          }
          const now = Date.now();
          chapter = {
            id: source.chapterId,
            projectId: source.projectId,
            volumeId: recoveryMetadata.volumeId,
            order: recoveryMetadata.chapterOrder,
            title: recoveryMetadata.chapterTitle ?? source.chapterTitle ?? '恢复的章节',
            summary: '',
            outlineStale: true,
            content: '',
            contentHash: await Dexie.waitFor(sha256('')),
            wordCount: 0,
            status: 'planned',
            createdAt: now,
            updatedAt: now,
          };
          await this.database.chapters.add(chapter);
        }
        const metadataVolume = await this.database.volumes.get(chapter.volumeId);
        if (!metadataVolume || metadataVolume.projectId !== source.projectId) {
          throw new Error('章节所属卷不存在，无法恢复版本。');
        }
        const currentVersion = chapter.currentVersionId
          ? await this.database.documentVersions.get(chapter.currentVersionId)
          : undefined;
        let restoreParentId = chapter.currentVersionId;
        if (!recreated && chapter.content
          && (!currentVersion || currentVersion.contentHash !== chapter.contentHash)) {
          const safetySnapshot = await createVersionInCurrentTransaction(this.database, {
            projectId: source.projectId,
            chapterId: source.chapterId,
            content: chapter.content,
            reason: 'manual_snapshot',
            note: '恢复版本前自动保留当前正文',
            parentVersionId: chapter.currentVersionId,
            chapterTitle: chapter.title,
            volumeId: chapter.volumeId,
            chapterOrder: chapter.order,
            volumeTitle: metadataVolume.title,
            volumeOrder: metadataVolume.order,
            volumeTargetChapterCount: metadataVolume.targetChapterCount,
          });
          restoreParentId = safetySnapshot.id;
        }
        const restored = await createVersionInCurrentTransaction(this.database, {
          projectId: source.projectId,
          chapterId: source.chapterId,
          content: source.content,
          reason: 'restore',
          parentVersionId: restoreParentId,
          chapterTitle: chapter.title,
          volumeId: chapter.volumeId,
          chapterOrder: chapter.order,
          volumeTitle: metadataVolume.title,
          volumeOrder: metadataVolume.order,
          volumeTargetChapterCount: metadataVolume.targetChapterCount,
        });
        await this.database.chapters.update(chapter.id, {
          content: source.content,
          contentHash: restored.contentHash,
          wordCount: restored.wordCount,
          currentVersionId: restored.id,
          status: source.content ? 'draft' : 'planned',
          updatedAt: Date.now(),
        });
        const project = await this.database.projects.get(source.projectId);
        if (!project) throw new Error('版本所属作品不存在。');
        project.statistics = {
          ...project.statistics,
          chapterCount: project.statistics.chapterCount + Number(recreated),
          volumeCount: project.statistics.volumeCount + Number(recreatedVolume),
          wordCount: project.statistics.wordCount - chapter.wordCount + restored.wordCount,
          completedChapterCount: project.statistics.completedChapterCount
            - Number(!recreated && chapter.status === 'complete'),
        };
        project.updatedAt = Date.now();
        project.aggregateHash = await Dexie.waitFor(sha256(
          `${project.aggregateHash}:${chapter.id}:${restored.contentHash}:${project.updatedAt}`,
        ));
        await this.database.projects.put(project);
        return { versionId: restored.id, revision: restored.revision };
      },
    );
  }

  async verifyChapterHash(chapterId: string): Promise<boolean> {
    const chapter = await this.database.chapters.get(chapterId);
    return !!chapter && chapter.contentHash === await sha256(chapter.content);
  }
}

export const manuscriptService = new ManuscriptService();
