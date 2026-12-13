import { isAppend } from './episode-schema';
import { appendToCurrent } from '../services/episode-append';
import Dexie, { type Table } from 'dexie';
import type { CollaborationMode, Project } from '../types';
import type {
  AICandidate,
  ChapterRecord,
  CharacterEntityRecord,
  ProjectRecord,
  ProjectSummary,
  SceneRecord,
  StoryEntity,
  VolumeRecord,
} from '../v2-types';
import { db, PROJECT_DATA_TABLES, type LightNovelStudioDatabase } from './db';
import { projectViewToRows, rowsToProjectView, type AggregateRows } from './view-mapper';
import { hashProjectView } from './hash';
import { assertCollaboration, candidateCollaborationIntent } from '../services/collaboration';

export class StaleAggregateError extends Error {
  constructor() {
    super('作品已在候选生成后发生变化，已拒绝覆盖。');
    this.name = 'StaleAggregateError';
  }
}

export interface SaveAggregateOptions {
  expectedAggregateHash?: string;
  acceptCandidateId?: string;
  reviewedCandidate?: AICandidate;
  collaborationModeChange?: { expectedMode: CollaborationMode | undefined; nextMode: CollaborationMode | undefined };
}

function equalRows(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

async function assertRemovedEntitiesAreUnreferenced(
  database: LightNovelStudioDatabase,
  projectId: string,
  removedIds: Set<string>,
  retainedScenes: SceneRecord[],
): Promise<void> {
  if (!removedIds.size) return;
  const includesRemoved = (ids: (string | undefined)[]) => ids.some(id => id && removedIds.has(id));
  const [facts, events, states, knowledge, relationships, relationshipEvents] = await Promise.all([
    database.canonFacts.where('projectId').equals(projectId).toArray(),
    database.storyEvents.where('projectId').equals(projectId).toArray(),
    database.characterStates.where('projectId').equals(projectId).toArray(),
    database.characterKnowledge.where('projectId').equals(projectId).toArray(),
    database.relationships.where('projectId').equals(projectId).toArray(),
    database.relationshipEvents.where('projectId').equals(projectId).toArray(),
  ]);
  const referenced = facts.some(row => includesRemoved([row.subjectEntityId, row.objectEntityId]))
    || events.some(row => includesRemoved([...row.participantEntityIds, row.locationEntityId]))
    || states.some(row => includesRemoved([
      row.characterEntityId, row.locationEntityId, ...row.inventoryEntityIds,
    ]))
    || knowledge.some(row => includesRemoved([row.characterEntityId, ...row.learnedFromEntityIds]))
    || relationships.some(row => includesRemoved([row.fromEntityId, row.toEntityId]))
    || relationshipEvents.some(row => includesRemoved([row.perspectiveEntityId]))
    || retainedScenes.some(row => includesRemoved([
      row.povEntityId, row.locationEntityId, ...(row.participantEntityIds ?? []),
    ]));
  if (referenced) {
    throw new Error('角色已被场景或正典记忆引用。请先处理相关引用，再删除角色。');
  }
}

function withoutTimestamps<T extends { createdAt: number; updatedAt: number }>(row: T): Omit<T, 'createdAt' | 'updatedAt'> {
  const { createdAt: _createdAt, updatedAt: _updatedAt, ...value } = row;
  return value;
}

function reconcileRows<T extends { id: string; createdAt: number; updatedAt: number }>(
  next: T[],
  current: T[],
): T[] {
  const byId = new Map(current.map(row => [row.id, row]));
  return next.map(row => {
    const previous = byId.get(row.id);
    if (!previous) return row;
    const unchanged = equalRows(withoutTimestamps(row), withoutTimestamps(previous));
    return {
      ...row,
      createdAt: previous.createdAt,
      updatedAt: unchanged ? previous.updatedAt : row.updatedAt,
    };
  });
}

async function dirtyPut<T extends { id: string }>(table: Table<T, string>, next: T[], current: T[]): Promise<void> {
  const currentById = new Map(current.map(row => [row.id, row]));
  const changed = next.filter(row => !equalRows(row, currentById.get(row.id)));
  if (changed.length) await table.bulkPut(changed);
}

async function deleteMissing<T extends { id: string }>(table: Table<T, string>, next: T[], current: T[]): Promise<void> {
  const nextIds = new Set(next.map(row => row.id));
  const removed = current.filter(row => !nextIds.has(row.id)).map(row => row.id);
  if (removed.length) await table.bulkDelete(removed);
}

export class ProjectRepository {
  constructor(readonly database: LightNovelStudioDatabase = db) {}

  async getById(id: string): Promise<ProjectRecord | undefined> {
    return this.database.projects.get(id);
  }

  async listSummaries(includeDeleted = false): Promise<ProjectSummary[]> {
    const records = await this.database.projects.orderBy('updatedAt').reverse().toArray();
    return records
      .filter(record => includeDeleted || record.deletedAt === undefined)
      .map(record => ({
        id: record.id,
        title: record.title,
        genre: record.genre,
        lang: record.lang,
        summary: record.summary,
        updatedAt: record.updatedAt,
        createdAt: record.createdAt,
        deletedAt: record.deletedAt,
        ...record.statistics,
      }));
  }

  async loadView(id: string): Promise<Project | undefined> {
    const project = await this.database.projects.get(id);
    if (!project) return undefined;
    const volumes = await this.database.volumes
      .where('[projectId+order]').between([id, Dexie.minKey], [id, Dexie.maxKey]).toArray();
    const chapters = (await Promise.all(volumes.map(volume => this.database.chapters
      .where('[volumeId+order]').between([volume.id, Dexie.minKey], [volume.id, Dexie.maxKey]).toArray()))).flat();
    const scenes = (await Promise.all(chapters.map(chapter => this.database.scenes
      .where('[chapterId+order]').between([chapter.id, Dexie.minKey], [chapter.id, Dexie.maxKey]).toArray()))).flat();
    const entities = await this.database.entities.where('projectId').equals(id).toArray();
    return rowsToProjectView({
      project,
      volumes,
      chapters,
      scenes,
      entities: entities.filter((entity): entity is CharacterEntityRecord => entity.type === 'character'),
    });
  }

  async saveAggregate(view: Project, options: SaveAggregateOptions = {}): Promise<Project> {
    const now = Date.now();
    const next = await projectViewToRows({ ...view, updatedAt: new Date(now).toISOString() }, now);
    const volumeIds = new Set(next.volumes.map(volume => volume.id));
    const invalidChapter = next.chapters.find(chapter => !volumeIds.has(chapter.volumeId));
    if (invalidChapter) throw new Error(`章节「${invalidChapter.title}」引用了不存在的卷，已阻止保存。`);

    let staleAcceptedCandidate = false;
    const transactionTables = PROJECT_DATA_TABLES.map(name => this.database.table(name));
    await this.database.transaction('rw', transactionTables, async () => {
        const currentProject = await this.database.projects.get(view.id);
        const acceptingCandidate = options.acceptCandidateId
          ? await this.database.aiCandidates.get(options.acceptCandidateId)
          : undefined;
        if (options.acceptCandidateId && (!acceptingCandidate
          || acceptingCandidate.projectId !== view.id || acceptingCandidate.status !== 'pending')) {
          throw new Error('要接受的作品候选不存在、目标不匹配或已处理。');
        }
        if (options.reviewedCandidate && !equalRows(acceptingCandidate, options.reviewedCandidate)) {
          throw new Error('候选已变化，请重新审核');
        }
        if (acceptingCandidate) {
          if (!currentProject || currentProject.deletedAt !== undefined) throw new Error('候选所属作品不存在');
          assertCollaboration(currentProject, candidateCollaborationIntent(acceptingCandidate));
        }
        const currentMode = currentProject?.planning.collaborationMode;
        const requestedMode = view.collaborationMode;
        const modeChange = options.collaborationModeChange;
        if (modeChange) {
          if (acceptingCandidate || modeChange.expectedMode !== currentMode || modeChange.nextMode !== requestedMode) {
            throw new Error('协作方式已变化，请重新载入后调整。');
          }
        } else if (currentProject && !acceptingCandidate && currentMode !== requestedMode) {
          throw new Error('协作方式已变化，请重新载入后调整。');
        }
        if (acceptingCandidate && currentProject && currentMode !== requestedMode) {
          const planning = { ...next.project.planning };
          if (currentMode === undefined) delete planning.collaborationMode;
          else planning.collaborationMode = currentMode;
          next.project.planning = planning;
          next.project.aggregateHash = await hashProjectView({ ...view, collaborationMode: currentMode });
        }
        if (acceptingCandidate && isAppend(acceptingCandidate.payload)) {
          const latest = await this.loadView(view.id);
          if (!latest || !currentProject || currentProject.deletedAt !== undefined || !options.reviewedCandidate
            || currentProject.aggregateHash !== options.expectedAggregateHash) throw new StaleAggregateError();
          const threads = await this.database.plotThreads.where('projectId').equals(view.id).toArray();
          const expected = appendToCurrent(latest, acceptingCandidate, threads);
          const ids = expected.chapters.slice(latest.chapters.length).map(c => c.id);
          if (!equalRows(expected,view) || (await this.database.chapters.bulkGet(ids)).some(Boolean)) {
            throw new Error('追加内容不匹配，请重新审核');
          }
        }
        const expectedHash = options.expectedAggregateHash ?? acceptingCandidate?.baseProjectHash;
        if (expectedHash && currentProject?.aggregateHash !== expectedHash) {
          if (!acceptingCandidate) throw new StaleAggregateError();
          acceptingCandidate.status = 'stale';
          acceptingCandidate.updatedAt = now;
          await this.database.aiCandidates.put(acceptingCandidate);
          staleAcceptedCandidate = true;
          return;
        }

        const [currentVolumes, currentChapters, currentScenes, currentEntities] = await Promise.all([
          this.database.volumes.where('projectId').equals(view.id).toArray(),
          this.database.chapters.where('projectId').equals(view.id).toArray(),
          this.database.scenes.where('projectId').equals(view.id).toArray(),
          this.database.entities.where('projectId').equals(view.id).toArray(),
        ]);

        next.project.createdAt = currentProject?.createdAt ?? next.project.createdAt;
        next.project.metadata = currentProject?.metadata ?? next.project.metadata;
        next.project.deletedAt = currentProject?.deletedAt;
        const currentCharacters = currentEntities.filter((entity): entity is CharacterEntityRecord => entity.type === 'character');
        const entityById = new Map(currentCharacters.map(entity => [entity.id, entity]));
        next.entities = next.entities.map(entity => ({
          ...entity,
          aliases: entityById.get(entity.id)?.aliases ?? entity.aliases,
        }));
        next.volumes = reconcileRows(next.volumes, currentVolumes);
        next.scenes = reconcileRows(next.scenes, currentScenes);
        next.entities = reconcileRows(next.entities, currentCharacters);
        const nextEntityIds = new Set(next.entities.map(entity => entity.id));
        const removedEntityIds = new Set(currentCharacters
          .filter(entity => !nextEntityIds.has(entity.id))
          .map(entity => entity.id));
        await assertRemovedEntitiesAreUnreferenced(
          this.database,
          view.id,
          removedEntityIds,
          next.scenes,
        );
        const chapterById = new Map(currentChapters.map(chapter => [chapter.id, chapter]));
        next.chapters = reconcileRows(next.chapters.map(chapter => ({
          ...chapter,
          currentVersionId: chapterById.get(chapter.id)?.currentVersionId ?? chapter.currentVersionId,
          status: (view.chapters.find(item => item.id === chapter.id) as unknown as { status?: ChapterRecord['status'] })?.status
            ?? chapterById.get(chapter.id)?.status
            ?? chapter.status,
        })), currentChapters);
        if (currentProject?.aggregateHash === next.project.aggregateHash) {
          next.project.updatedAt = currentProject.updatedAt;
        }

        if (currentProject && currentProject.aggregateHash !== next.project.aggregateHash) {
          const pendingOutlineCandidates = await this.database.aiCandidates
            .where('projectId').equals(view.id)
            .and(candidate => candidate.status === 'pending'
              && candidate.targetType === 'outline' && !isAppend(candidate.payload)
              && candidate.id !== options.acceptCandidateId)
            .toArray();
          if (pendingOutlineCandidates.length) {
            await this.database.aiCandidates.bulkPut(pendingOutlineCandidates.map(candidate => ({
              ...candidate,
              status: 'stale' as const,
              updatedAt: now,
            })));
          }
        }

        for (const chapter of next.chapters) {
          const before = chapterById.get(chapter.id);
          if (!before || before.contentHash === chapter.contentHash) continue;
          const pending = await this.database.aiCandidates
            .where('targetId').equals(chapter.id)
            .and(candidate => candidate.status === 'pending')
            .toArray();
          if (pending.length) {
            await this.database.aiCandidates.bulkPut(pending.map(candidate => ({
              ...candidate,
              status: 'stale' as const,
              updatedAt: now,
            })));
          }
        }

        await dirtyPut(this.database.volumes, next.volumes, currentVolumes);
        await dirtyPut(this.database.chapters, next.chapters, currentChapters);
        await dirtyPut(this.database.scenes, next.scenes, currentScenes);
        await dirtyPut(this.database.entities, next.entities as StoryEntity[], currentCharacters);

        await deleteMissing(this.database.scenes, next.scenes, currentScenes);
        await deleteMissing(this.database.chapters, next.chapters, currentChapters);
        await deleteMissing(this.database.volumes, next.volumes, currentVolumes);
        await deleteMissing(this.database.entities, next.entities as StoryEntity[], currentCharacters);
        await this.database.projects.put(next.project);
        if (acceptingCandidate) {
          acceptingCandidate.status = 'accepted';
          acceptingCandidate.acceptedAt = now;
          acceptingCandidate.updatedAt = now;
          await this.database.aiCandidates.put(acceptingCandidate);
        }
      });

    if (staleAcceptedCandidate) throw new StaleAggregateError();

    return rowsToProjectView(next);
  }

  async softDelete(id: string): Promise<void> {
    const updated = await this.database.projects.update(id, { deletedAt: Date.now(), updatedAt: Date.now() });
    if (!updated) throw new Error('作品不存在，无法移入回收站。');
  }

  async restore(id: string): Promise<void> {
    const record = await this.database.projects.get(id);
    if (!record) throw new Error('回收站中不存在此作品。');
    delete record.deletedAt;
    record.updatedAt = Date.now();
    await this.database.projects.put(record);
  }

  async purge(id: string): Promise<void> {
    const projectTables = PROJECT_DATA_TABLES.map(name => this.database.table(name));
    await this.database.transaction('rw', [...projectTables, this.database.syncBases], async () => {
      await this.database.syncBases.delete(id);
      for (const name of PROJECT_DATA_TABLES) {
        const table = this.database.table(name);
        if (name === 'projects') await table.delete(id);
        else await table.where('projectId').equals(id).delete();
      }
    });
  }

  async currentRows(id: string): Promise<AggregateRows | undefined> {
    const project = await this.database.projects.get(id);
    if (!project) return undefined;
    const [volumes, chapters, scenes, entities] = await Promise.all([
      this.database.volumes.where('projectId').equals(id).toArray(),
      this.database.chapters.where('projectId').equals(id).toArray(),
      this.database.scenes.where('projectId').equals(id).toArray(),
      this.database.entities.where('projectId').equals(id).toArray(),
    ]);
    return {
      project,
      volumes,
      chapters,
      scenes,
      entities: entities.filter((entity): entity is CharacterEntityRecord => entity.type === 'character'),
    };
  }
}

export const projectRepository = new ProjectRepository();
