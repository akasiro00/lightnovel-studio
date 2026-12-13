import { isAppend, episodeAppendSchema } from '../database/episode-schema';
import { appendToCurrent } from './episode-append';
import { db } from '../database/db';
import { sumUsage } from './llm-usage';
import type { AICandidate, CandidateStatus, Project, ProposedRecordType, SourceAnchor } from '../v2-types';
import type { LLMResult } from '../llm';
import { manuscriptService } from './manuscript-service';
import { checkTextVoices } from './book-health';
import { projectService, StaleAggregateError } from './project-service';
import { memoryService } from './memory-service';
import { resolveMemoryCandidateProposals, type DeclaredNewEntity } from './memory-entity-resolver';
import { z } from 'zod';
import { projectViewToRows } from '../database/view-mapper';
import { chapterRecordSchema, projectRecordSchema, sceneRecordSchema, storyEntitySchema, volumeRecordSchema } from '../database/schemas';
import { assertCollaboration, candidateCollaborationIntent } from './collaboration';

export interface CreateCandidateInput {
  projectId: string;
  taskType: string;
  targetType: AICandidate['targetType'];
  targetId?: string;
  baseVersionId?: string;
  baseContentHash?: string;
  baseProjectHash?: string;
  payload: unknown;
  modelInfo?: AICandidate['modelInfo'];
  usage?: LLMResult['usage'];
}

export interface ProjectSnapshotPayload {
  kind: 'project_snapshot';
  project: Project;
}
export interface BatchAcceptFailure {
  candidateId: string;
  taskType?: string;
  status: 'stale' | 'failed';
  reason: string;
}
export interface BatchAcceptResult {
  accepted: AICandidate[];
  stale: BatchAcceptFailure[];
  failed: BatchAcceptFailure[];
}
export interface BatchAcceptOptions {
  onProgress?: (progress: { completed: number; total: number; candidateId: string }) => void;
}
type CandidateTelemetry = Pick<CreateCandidateInput, 'modelInfo' | 'usage'>;

interface ExtractedMemoryProposal {
  proposedRecordType: ProposedRecordType;
  proposedPayload: unknown;
  sources: SourceAnchor[];
}

const now = () => Date.now();
const id = () => crypto.randomUUID();
const contentPayloadSchema = z.object({
  content: z.string().min(1),
  generatedText: z.string().optional(),
  sectionSceneId: z.string().min(1).optional(),
}).passthrough();
const projectSnapshotSchema = z.object({ kind: z.literal('project_snapshot'), project: z.unknown() }).strict();
const structuredPayloadSchema = z.record(z.string(), z.unknown());
const scenePlanPayloadSchema = z.object({ goal: z.string().min(1), conflict: z.string().min(1), turn: z.string().min(1), result: z.string().min(1) }).strict();
const finalSourceSchema = z.object({
  documentVersionId: z.string().min(1), chapterId: z.string().min(1), sceneId: z.string().min(1).optional(),
  paragraphIndex: z.number().int().nonnegative(), startOffset: z.number().int().nonnegative(),
  endOffset: z.number().int().positive(), quote: z.string().min(1), quoteHash: z.string().regex(/^[a-f\d]{64}$/i),
}).strict().refine(source => source.endOffset > source.startOffset, '来源结束偏移必须大于开始偏移');
const memoryExtractPayloadSchema = z.object({
  proposals: z.array(z.object({
    proposedRecordType: z.enum(['canon_fact', 'story_event', 'character_state', 'character_knowledge', 'relationship', 'plot_thread']),
    proposedPayload: z.record(z.string(), z.unknown()), sources: z.array(finalSourceSchema).min(1),
  }).strict()),
  newEntities: z.array(z.object({
    name: z.string().trim().min(1),
    type: z.enum(['location', 'organization', 'item', 'concept', 'creature']).default('concept'),
    aliases: z.array(z.string().trim().min(1)).optional(),
  }).strict()).optional(),
}).strict();
const auditPayloadSchema = z.object({ findings: z.array(z.object({ proposalIndex: z.number().int().nonnegative(), risk: z.enum(['low', 'medium', 'high', 'critical']), reason: z.string().min(1) }).strict()) }).strict();
const continuityPayloadSchema = z.object({ issues: z.array(z.object({ severity: z.enum(['low', 'medium', 'high', 'critical']), category: z.string().min(1), description: z.string().min(1), suggestion: z.string().optional() }).strict()) }).strict();

async function validateProjectSnapshot(value: unknown): Promise<Project> {
  if (!value || typeof value !== 'object') throw new Error('作品候选快照格式无效');
  const project = structuredClone(value) as Project;
  const rows = await projectViewToRows(project);
  projectRecordSchema.parse(rows.project);
  rows.volumes.forEach(row => volumeRecordSchema.parse(row));
  rows.chapters.forEach(row => chapterRecordSchema.parse(row));
  rows.scenes.forEach(row => sceneRecordSchema.parse(row));
  rows.entities.forEach(row => storyEntitySchema.parse(row));
  const volumeIds = new Set(rows.volumes.map(row => row.id));
  if (rows.chapters.some(row => !volumeIds.has(row.volumeId))) throw new Error('作品候选包含不属于任何卷的章节');
  const ids = [project.id, ...rows.volumes.map(row => row.id), ...rows.chapters.map(row => row.id),
    ...rows.scenes.map(row => row.id), ...rows.entities.map(row => row.id)];
  if (new Set(ids).size !== ids.length) throw new Error('作品候选包含重复 ID');
  return project;
}

function validateStructuredPayload(taskType: string, payload: unknown): Record<string, unknown> {
  if (taskType === 'memory_extract') return memoryExtractPayloadSchema.parse(payload) as unknown as Record<string, unknown>;
  if (taskType === 'memory_audit') return auditPayloadSchema.parse(payload) as unknown as Record<string, unknown>;
  if (taskType === 'continuity_review') return continuityPayloadSchema.parse(payload) as unknown as Record<string, unknown>;
  if (taskType === 'scene_plan') return scenePlanPayloadSchema.parse(payload);
  if (taskType === 'reader_review') return z.object({ review: z.string().min(1) }).strict().parse(payload);
  return structuredPayloadSchema.parse(payload);
}

function isProjectSnapshot(value: unknown): value is ProjectSnapshotPayload {
  if (!value || typeof value !== 'object') return false;
  const payload = value as Partial<ProjectSnapshotPayload>;
  return payload.kind === 'project_snapshot' && !!payload.project && typeof payload.project === 'object';
}

function candidateContent(candidate: AICandidate): string | undefined {
  if (typeof candidate.payload === 'string') return candidate.payload;
  if (!candidate.payload || typeof candidate.payload !== 'object') return undefined;
  const content = (candidate.payload as { content?: unknown }).content;
  return typeof content === 'string' ? content : undefined;
}

export class CandidateService {
  private async createAppend(input: CreateCandidateInput) {
    const payload = episodeAppendSchema.parse(input.payload);
    return db.transaction('rw', db.tables, async () => {
      const view = await projectService.loadView(input.projectId);
      const project = await db.projects.get(input.projectId);
      if (!view || !project || project.deletedAt !== undefined) throw new Error('作品已删除');
      assertCollaboration(project, candidateCollaborationIntent(input));
      const timestamp = now();
      const row: AICandidate = {...input, payload, id:id(),status:'pending',createdAt:timestamp,updatedAt:timestamp};
      appendToCurrent(view,row,await db.plotThreads.where('projectId').equals(view.id).toArray());
      const existing = await db.aiCandidates.where('projectId').equals(view.id).and(c => c.taskType === row.taskType
        && c.targetId === row.targetId && c.status === 'pending').first();
      if (existing) throw new Error('本篇已有待审话纲，请先审核。');
      await db.aiCandidates.add(row);
      return row;
    });
  }

  async editAppend(row: AICandidate, changes: {title:string; summary:string}[]) {
    return db.transaction('rw', db.tables, async () => {
      const latest = await this.requirePending(row.id,row);
      const view = await projectService.loadView(latest.projectId);
      const data = episodeAppendSchema.parse(latest.payload);
      if (!view || data.count !== changes.length) throw new Error('续排数量已变化');
      appendToCurrent(view,latest,await db.plotThreads.where('projectId').equals(view.id).toArray());
      const payload = episodeAppendSchema.parse({...data, episodes:data.episodes.map((episode,i) => ({ ...episode,
        title:changes[i].title,summary:changes[i].summary }))});
      await db.aiCandidates.update(row.id,{payload,updatedAt:now()});
    });
  }

  async create(input: CreateCandidateInput): Promise<AICandidate> {
    if (isAppend(input.payload)) return this.createAppend(input);
    if (input.targetType === 'edition') throw new Error('日文稿候选须通过双语对照创建');
    const project = await db.projects.get(input.projectId);
    if (!project || project.deletedAt !== undefined) throw new Error('候选所属作品不存在');
    assertCollaboration(project, candidateCollaborationIntent(input));
    let payload: unknown;
    let baseVersionId = input.baseVersionId;
    let baseContentHash = input.baseContentHash;
    let baseProjectHash = input.baseProjectHash;
    if (input.targetType === 'chapter') {
      payload = contentPayloadSchema.parse(input.payload);
      if (!input.targetId) throw new Error('正文候选缺少目标章节');
      const chapter = await db.chapters.get(input.targetId);
      if (!chapter || chapter.projectId !== input.projectId) throw new Error('目标章节不存在或属于其他作品');
      baseVersionId ??= chapter.currentVersionId;
      baseContentHash ??= chapter.contentHash;
      if (baseVersionId !== chapter.currentVersionId) throw new Error('候选基准版本不是章节当前版本');
      if (baseContentHash !== chapter.contentHash) throw new Error('候选基准正文不是章节当前正文');
    } else if (input.targetType === 'outline') {
      const parsed = projectSnapshotSchema.parse(input.payload);
      const snapshot = await validateProjectSnapshot(parsed.project);
      if (snapshot.id !== input.projectId) throw new Error('候选作品快照与目标作品不一致');
      if (input.targetId && input.targetId !== input.projectId) {
        const belongs = snapshot.volumes.some(row => row.id === input.targetId)
          || snapshot.chapters.some(row => row.id === input.targetId)
          || snapshot.characters.some(row => row.id === input.targetId);
        if (!belongs) throw new Error('候选目标不属于作品快照');
      }
      payload = { kind: 'project_snapshot', project: snapshot } satisfies ProjectSnapshotPayload;
      baseProjectHash ??= project.aggregateHash;
      if (baseProjectHash !== project.aggregateHash) throw new Error('候选基准作品已发生变化');
    } else {
      // Registered tasks persist structured, schema-validated JSON only.
      payload = validateStructuredPayload(input.taskType, input.payload);
      if (input.targetType === 'scene' && input.targetId) {
        const scene = await db.scenes.get(input.targetId);
        if (!scene || scene.projectId !== input.projectId) throw new Error('目标场景不存在或属于其他作品');
        baseProjectHash ??= project.aggregateHash;
        if (baseProjectHash !== project.aggregateHash) throw new Error('生成期间场景或作品已变化');
      }
      if (input.targetType === 'memory' && input.targetId) {
        const [chapter, version] = await Promise.all([db.chapters.get(input.targetId), db.documentVersions.get(input.targetId)]);
        if (chapter?.projectId !== input.projectId && version?.projectId !== input.projectId) {
          throw new Error('记忆候选目标不属于当前作品');
        }
      }
    }
    const timestamp = now();
    const candidate: AICandidate = {
      ...input,
      payload,
      baseVersionId,
      baseContentHash,
      baseProjectHash,
      id: id(),
      status: 'pending',
      createdAt: timestamp,
      updatedAt: timestamp,
    };
    await db.transaction('rw', db.projects, db.aiCandidates, async () => {
      const latest = await db.projects.get(input.projectId);
      if (!latest || latest.deletedAt !== undefined) throw new Error('候选所属作品不存在');
      assertCollaboration(latest, candidateCollaborationIntent({ ...input, payload }));
      await db.aiCandidates.add(candidate);
    });
    return candidate;
  }

  async get(candidateId: string): Promise<AICandidate | undefined> {
    return db.aiCandidates.get(candidateId);
  }

  async updateProjectSnapshot(candidateId: string, project: Project, telemetry: CandidateTelemetry = {}, reviewed?: AICandidate): Promise<AICandidate> {
    const candidate = reviewed ?? await this.requirePending(candidateId);
    if (isAppend(candidate.payload) || candidate.targetType !== 'outline' || candidate.projectId !== project.id) throw new Error('只能更新同一作品的规划候选');
    const payload = { kind: 'project_snapshot', project: await validateProjectSnapshot(project) } satisfies ProjectSnapshotPayload;
    const updated = await db.transaction('rw', db.projects, db.aiCandidates, async () => {
      const latest = await this.requirePending(candidateId, candidate);
      const current = await db.projects.get(project.id);
      if (!current || current.aggregateHash !== latest.baseProjectHash) {
        await db.aiCandidates.update(candidateId, { status: 'stale', updatedAt: now() });
        return;
      }
      const next = { ...latest, payload, modelInfo: telemetry.modelInfo ?? latest.modelInfo,
        usage: telemetry.usage || telemetry.modelInfo ? sumUsage([latest.usage, telemetry.usage]) : latest.usage, updatedAt: now() };
      await db.aiCandidates.put(next);
      return next;
    });
    if (!updated) throw new Error('作品已发生变化，规划候选已过期');
    return updated;
  }

  async list(projectId: string, statuses?: CandidateStatus[]): Promise<AICandidate[]> {
    const candidates = await db.aiCandidates.where('projectId').equals(projectId).toArray();
    const allowed = statuses ? new Set(statuses) : undefined;
    return candidates
      .filter(candidate => !allowed || allowed.has(candidate.status))
      .sort((a, b) => b.createdAt - a.createdAt);
  }

  async reject(candidateId: string, reviewed?: AICandidate): Promise<void> {
    await db.transaction('rw', db.aiCandidates, async () => {
      const candidate = await this.requirePending(candidateId, reviewed);
      await db.aiCandidates.update(candidate.id, { status: 'rejected', updatedAt: now() });
    });
  }

  async markInvalid(candidateId: string): Promise<void> {
    await db.aiCandidates.update(candidateId, { status: 'invalid', updatedAt: now() });
  }

  async accept(candidateId: string, reviewed?: AICandidate): Promise<AICandidate> {
    const candidate = await this.requirePending(candidateId, reviewed);
    const project = await db.projects.get(candidate.projectId);
    if (!project || project.deletedAt !== undefined) throw new Error('候选所属作品不存在');
    assertCollaboration(project, candidateCollaborationIntent(candidate));
    if (isAppend(candidate.payload)) {
      const expectedAggregateHash = await projectService.getAggregateHash(candidate.projectId);
      const latest = await projectService.loadView(candidate.projectId);
      if (!latest || !expectedAggregateHash) throw new Error('目标作品不存在');
      const threads = await db.plotThreads.where('projectId').equals(latest.id).toArray();
      const next = appendToCurrent(latest,candidate,threads);
      await projectService.saveAggregate(next,{expectedAggregateHash, acceptCandidateId:candidate.id, reviewedCandidate:candidate});
      return (await this.get(candidate.id))!;
    }
    if (candidate.targetType === 'edition') throw new Error('请在双语对照中逐项审核译稿');
    if (candidate.targetType === 'chapter') {
      if (!candidate.targetId) throw new Error('候选缺少目标章节');
      const content = candidateContent(candidate);
      if (!content?.trim()) throw new Error('候选没有可接受的正文');
      const sectionSceneId = candidate.payload && typeof candidate.payload === 'object'
        && typeof (candidate.payload as { sectionSceneId?: unknown }).sectionSceneId === 'string'
        ? (candidate.payload as { sectionSceneId: string }).sectionSceneId
        : undefined;
      try {
        const committed = await manuscriptService.commitChapter({
          projectId: candidate.projectId,
          chapterId: candidate.targetId,
          content,
          origin: 'ai_accept',
          candidateId: candidate.id,
          expectedBaseVersionId: candidate.baseVersionId,
          expectedBaseContentHash: candidate.baseContentHash,
          markSceneDraftedId: sectionSceneId,
        });
        void committed;
      } catch (error) {
        if (await this.isVersionStale(candidate)) {
          await db.aiCandidates.update(candidate.id, { status: 'stale', updatedAt: now() });
        }
        throw error;
      }
      return (await this.get(candidate.id))!;
    }

    if (candidate.targetType === 'scene') {
      if (!candidate.targetId) throw new Error('候选缺少目标场景');
      const plan = candidate.payload as { goal?: unknown; conflict?: unknown; turn?: unknown; result?: unknown };
      if ([plan.goal, plan.conflict, plan.turn, plan.result].some(value => typeof value !== 'string')) {
        throw new Error('场景候选缺少目标、冲突、转折或结果');
      }
      try {
        const view = await projectService.loadView(candidate.projectId);
        if (!view) throw new Error('目标作品不存在');
        let found = false;
        const next = { ...view, chapters: view.chapters.map(chapter => ({ ...chapter, scenes: chapter.scenes.map(scene => {
          if (scene.id !== candidate.targetId) return scene;
          found = true;
          return { ...scene, objective: plan.goal as string, conflict: plan.conflict as string,
            turn: plan.turn as string, outcome: plan.result as string };
        }) })) };
        if (!found) throw new Error('目标场景不存在');
        await projectService.saveAggregate(next, { expectedAggregateHash: candidate.baseProjectHash, acceptCandidateId: candidate.id });
      } catch (error) {
        if (error instanceof StaleAggregateError) await db.aiCandidates.update(candidate.id, { status: 'stale', updatedAt: now() });
        throw error;
      }
      return (await this.get(candidate.id))!;
    }

    if (candidate.targetType === 'outline' && isProjectSnapshot(candidate.payload)) {
      try {
        await projectService.saveAggregate(candidate.payload.project, {
          expectedAggregateHash: candidate.baseProjectHash,
          acceptCandidateId: candidate.id,
          reviewedCandidate: candidate,
        });
      } catch (error) {
        if (error instanceof StaleAggregateError) {
          await db.aiCandidates.update(candidate.id, { status: 'stale', updatedAt: now() });
        }
        throw error;
      }
      return (await this.get(candidate.id))!;
    }

    // Memory extraction creates reviewable proposals; it never confirms canon.
    if (candidate.targetType === 'memory') {
      const payload = candidate.payload as { proposals?: ExtractedMemoryProposal[]; newEntities?: DeclaredNewEntity[] };
      if (!Array.isArray(payload?.proposals)) {
        // Reviews/audits are persisted AI artifacts but do not mutate canon.
        await db.aiCandidates.update(candidate.id, { status: 'accepted', acceptedAt: now(), updatedAt: now() });
        return (await this.get(candidate.id))!;
      }
      await db.transaction('rw', db.tables, async () => {
        const currentProject = await db.projects.get(candidate.projectId);
        if (!currentProject || currentProject.deletedAt !== undefined) throw new Error('候选所属作品不存在');
        assertCollaboration(currentProject, candidateCollaborationIntent(candidate));
        const { proposals: resolvedProposals } = await resolveMemoryCandidateProposals(
          candidate.projectId,
          payload.proposals!.map(item => ({
            proposedRecordType: item.proposedRecordType,
            proposedPayload: (item.proposedPayload && typeof item.proposedPayload === 'object' ? item.proposedPayload : {}) as Record<string, unknown>,
            sources: item.sources,
          })),
          payload.newEntities,
        );
        const proposals = [];
        for (const proposal of resolvedProposals) {
          proposals.push(await memoryService.createProposal({
            projectId: candidate.projectId,
            candidateId: candidate.id,
            proposedRecordType: proposal.proposedRecordType,
            proposedPayload: proposal.proposedPayload,
            sources: proposal.sources,
          }));
        }
        const status = proposals.length > 0 && proposals.every(proposal => proposal.status === 'invalid')
          ? 'invalid' as const : 'partially_accepted' as const;
        await db.aiCandidates.update(candidate.id, { status, acceptedAt: now(), updatedAt: now() });
      });
      return (await this.get(candidate.id))!;
    }

    throw new Error('当前候选类型不能自动应用');
  }

  /**
   * 串行批量接受指定作品的候选，按 createdAt 升序依次落库，避免并发事务与哈希竞态。
   * 单条过期或失败不会中止其余候选的处理。
   */
  async acceptMany(
    projectId: string,
    candidateIds: string[],
    options?: BatchAcceptOptions,
  ): Promise<BatchAcceptResult> {
    const uniqueIds = [...new Set(candidateIds)];
    if (uniqueIds.length === 0) return { accepted: [], stale: [], failed: [] };

    const project = await db.projects.get(projectId);
    if (!project || project.deletedAt !== undefined) throw new Error('候选所属作品不存在');
    assertCollaboration(project, 'batch');
    const records = await db.aiCandidates.bulkGet(uniqueIds);
    const validRecords: AICandidate[] = [];
    const invalidEntries: Array<{ candidateId: string; taskType?: string; reason: string }> = [];

    uniqueIds.forEach((candidateId, index) => {
      const record = records[index];
      if (!record) {
        invalidEntries.push({ candidateId, reason: '候选不存在' });
      } else if (record.projectId !== projectId) {
        invalidEntries.push({ candidateId, taskType: record.taskType, reason: '候选不属于当前作品' });
      } else if (record.targetType === 'edition' || record.taskType === 'jp_original_review') {
        invalidEntries.push({ candidateId, taskType: record.taskType, reason: '日文审校与译稿必须逐项审核' });
      } else {
        validRecords.push(record);
      }
    });

    validRecords.sort((a, b) => a.createdAt - b.createdAt);

    const accepted: AICandidate[] = [];
    const stale: BatchAcceptFailure[] = [];
    const failed: BatchAcceptFailure[] = [];
    const total = validRecords.length + invalidEntries.length;
    let completed = 0;

    const projectView = await projectService.loadView(projectId);
    for (const record of validRecords) {
      if (record.targetType === 'chapter' && projectView) {
        const payload = record.payload as { content?: unknown } | undefined;
        const candidateText = typeof payload?.content === 'string' ? payload.content : '';
        const chapter = projectView.chapters.find(c => c.id === record.targetId);
        const storyTime = chapter
          ? { order: chapter.scenes[0]?.storyOrder ?? chapter.number, timelineId: chapter.scenes[0]?.timelineId ?? 'main' }
          : undefined;
        const hardConflicts = candidateText
          ? checkTextVoices(projectView, candidateText, { chapterId: record.targetId, storyTime }).filter(item => item.severity === 'hard')
          : [];
        if (hardConflicts.length > 0) {
          const first = hardConflicts[0];
          failed.push({
            candidateId: record.id,
            taskType: record.taskType,
            status: 'failed',
            reason: `存在 ${hardConflicts.length} 处作者锁定的角色冲突（第 ${first.line} 行：${first.tip}），已阻止批量采纳，请逐条复核`,
          });
          completed += 1;
          options?.onProgress?.({ completed, total, candidateId: record.id });
          continue;
        }
      }
      try {
        accepted.push(await this.accept(record.id));
      } catch (error) {
        const latest = await this.get(record.id);
        const reason = error instanceof Error ? error.message : '候选接受失败';
        if (latest?.status === 'stale') {
          stale.push({ candidateId: record.id, taskType: record.taskType, status: 'stale', reason });
        } else {
          failed.push({ candidateId: record.id, taskType: record.taskType, status: 'failed', reason });
        }
      } finally {
        completed += 1;
        options?.onProgress?.({ completed, total, candidateId: record.id });
      }
    }

    for (const entry of invalidEntries) {
      failed.push({
        candidateId: entry.candidateId,
        taskType: entry.taskType,
        status: 'failed',
        reason: entry.reason,
      });
      completed += 1;
      options?.onProgress?.({ completed, total, candidateId: entry.candidateId });
    }

    return { accepted, stale, failed };
  }

  private async requirePending(candidateId: string, reviewed?: AICandidate): Promise<AICandidate> {
    const candidate = await this.get(candidateId);
    if (!candidate) throw new Error('候选不存在');
    if (candidate.status !== 'pending') throw new Error(`候选当前状态为 ${candidate.status}，不能重复处理`);
    if (reviewed && JSON.stringify(candidate) !== JSON.stringify(reviewed)) throw new Error('候选已变化，请重新审核');
    return candidate;
  }

  private async isVersionStale(candidate: AICandidate): Promise<boolean> {
    if (!candidate.targetId) return false;
    const chapter = await db.chapters.get(candidate.targetId);
    return !!chapter && (chapter.currentVersionId !== candidate.baseVersionId || chapter.contentHash !== candidate.baseContentHash);
  }
}

export const candidateService = new CandidateService();
