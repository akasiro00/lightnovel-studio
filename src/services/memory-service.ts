import Dexie from 'dexie';
import { z } from 'zod';
import { splitParagraphs } from '../database/paragraphs';
import { db } from '../database/db';
import { sha256Sync } from '../database/hash';
import { normalizeStoryOrder } from '../utils/memory-organizer';
import type {
  CanonFact,
  AICandidate,
  DocumentVersion,
  CharacterKnowledge,
  CharacterState,
  CreateMemoryProposalInput,
  ID,
  MemoryConflict,
  MemoryProposal,
  MemorySource,
  Relationship,
  SourceAnchor,
  StoryEntity,
  EntityType,
  StoryEvent,
  StoryTime,
  PlotThread,
  RelationshipEvent,
} from '../v2-types';

const id = (prefix: string): string => `${prefix}_${crypto.randomUUID()}`;

const storyTimeSchema = z.object({
  timelineId: z.string().min(1),
  order: z.number().int(),
  label: z.string().optional(),
  absolute: z.string().optional(),
});

const sourceAnchorSchema = z.object({
  documentVersionId: z.string().min(1),
  chapterId: z.string().min(1),
  sceneId: z.string().min(1).optional(),
  paragraphIndex: z.number().int().min(0),
  startOffset: z.number().int().min(0),
  endOffset: z.number().int().min(0),
  quote: z.string().min(1),
  quoteHash: z.string().regex(/^[a-f\d]{64}$/i),
}).refine(value => value.endOffset > value.startOffset, {
  message: 'endOffset 必须大于 startOffset',
});

const canonFactSchema = z.object({
  subjectEntityId: z.string().min(1),
  predicate: z.string().min(1),
  objectValue: z.string(),
  objectEntityId: z.string().min(1).optional(),
  importance: z.enum(['low', 'normal', 'high', 'critical']).default('normal'),
  validFrom: storyTimeSchema.optional(),
  validUntil: storyTimeSchema.optional(),
  supersedesFactId: z.string().min(1).optional(),
  notes: z.string().optional(),
});

const storyEventSchema = z.object({
  title: z.string().min(1),
  summary: z.string(),
  storyTime: storyTimeSchema,
  participantEntityIds: z.array(z.string().min(1)),
  locationEntityId: z.string().min(1).optional(),
  eventType: z.string().optional(),
});

const characterStateSchema = z.object({
  characterEntityId: z.string().min(1),
  eventId: z.string().min(1).optional(),
  storyTime: storyTimeSchema,
  locationEntityId: z.string().min(1).optional(),
  physicalCondition: z.string().optional(),
  emotionalCondition: z.string().optional(),
  currentGoals: z.array(z.string()).default([]),
  inventoryEntityIds: z.array(z.string().min(1)).default([]),
});

const characterKnowledgeSchema = z.object({
  characterEntityId: z.string().min(1),
  targetFactId: z.string().min(1).optional(),
  targetEventId: z.string().min(1).optional(),
  knowledgeStatus: z.enum(['unknown', 'suspected', 'believed', 'confirmed', 'disproved']),
  acquiredAtEventId: z.string().min(1).optional(),
  acquiredAtStoryTime: storyTimeSchema.optional(),
  learnedFromEntityIds: z.array(z.string().min(1)).default([]),
  confidence: z.number().min(0).max(1),
}).refine(value => Boolean(value.targetFactId || value.targetEventId), {
  message: 'targetFactId 与 targetEventId 至少需要一个',
});

const relationshipSchema = z.object({
  fromEntityId: z.string().min(1),
  toEntityId: z.string().min(1),
  relationType: z.string().min(1),
  currentStage: z.string().optional(),
  strength: z.number().min(0).max(100).optional(),
  currentStatus: z.enum(['active', 'ended', 'unknown']).default('active'),
});

const plotThreadSchema = z.object({
  type: z.enum(['foreshadowing', 'promise', 'mystery']),
  title: z.string().min(1),
  description: z.string(),
  introducedAt: storyTimeSchema,
  introducedInChapterId: z.string().min(1).optional(),
  introducedInSceneId: z.string().min(1).optional(),
  status: z.enum(['open', 'developing', 'resolved', 'abandoned']),
  expectedPayoff: z.string().optional(),
  payoffAt: storyTimeSchema.optional(),
  payoffSourceIds: z.array(z.string().min(1)).default([]),
  resolvesThreadId: z.string().min(1).optional(),
});

const payloadSchemas = {
  canon_fact: canonFactSchema,
  story_event: storyEventSchema,
  character_state: characterStateSchema,
  character_knowledge: characterKnowledgeSchema,
  relationship: relationshipSchema,
  plot_thread: plotThreadSchema,
} as const;

const proposalInputSchema = z.object({
  projectId: z.string().min(1),
  candidateId: z.string().min(1),
  proposedRecordType: z.enum([
    'canon_fact', 'story_event', 'character_state',
    'character_knowledge', 'relationship', 'plot_thread',
  ]),
  proposedPayload: z.unknown(),
  sources: z.array(sourceAnchorSchema).min(1),
});

export interface DerivedParagraph {
  index: number;
  start: number;
  end: number;
  text: string;
}

export interface EvidenceValidation {
  valid: boolean;
  reason?: string;
  anchor: SourceAnchor;
}

export interface ProposalReviewInput {
  action: 'accept' | 'edit' | 'reject';
  editedPayload?: unknown;
  note?: string;
}

export interface AuditFindingInput {
  proposalIndex: number;
  risk: 'low' | 'medium' | 'high' | 'critical';
  reason: string;
}

export interface RelationshipImportResult {
  created: Relationship[];
  skipped: number;
  unresolvedNames: string[];
}

export interface KnowledgeAtTimeResult {
  records: CharacterKnowledge[];
  boundaryEstablished: boolean;
  warning?: string;
}

export interface EntityInput {
  id?: ID;
  type: EntityType;
  canonicalName: string;
  aliases: string[];
}

export interface ManualProposalInput {
  projectId: ID;
  proposedRecordType: MemoryProposal['proposedRecordType'];
  proposedPayload: unknown;
  documentVersionId: ID;
  quote: string;
  startOffset: number;
}

export interface BulkReviewOptions {
  chunkSize?: number;
  onProgress?: (progress: { completed: number; total: number }) => void;
}

interface VersionEvidenceCacheEntry {
  version?: DocumentVersion;
  contentHashValid: boolean;
  paragraphs: DerivedParagraph[];
}

export interface MemoryCenterSnapshot {
  entities: StoryEntity[];
  facts: CanonFact[];
  events: StoryEvent[];
  states: CharacterState[];
  knowledge: CharacterKnowledge[];
  relationships: Relationship[];
  relationshipEvents: RelationshipEvent[];
  threads: PlotThread[];
  proposals: MemoryProposal[];
  conflicts: MemoryConflict[];
  sources: MemorySource[];
}

export { splitParagraphs };

export async function sha256(value: string): Promise<string> {
  return sha256Sync(value);
}

function compareStoryTime(left: StoryTime, right: StoryTime): number | undefined {
  if (left.timelineId !== right.timelineId) return undefined;
  return left.order - right.order;
}

function intervalsOverlap(
  aStart?: StoryTime,
  aEnd?: StoryTime,
  bStart?: StoryTime,
  bEnd?: StoryTime,
): boolean {
  const timeline = aStart?.timelineId ?? aEnd?.timelineId ?? bStart?.timelineId ?? bEnd?.timelineId ?? 'main';
  if ([aStart, aEnd, bStart, bEnd].some(time => time && time.timelineId !== timeline)) return false;
  const startA = aStart?.order ?? Number.NEGATIVE_INFINITY;
  const endA = aEnd?.order ?? Number.POSITIVE_INFINITY;
  const startB = bStart?.order ?? Number.NEGATIVE_INFINITY;
  const endB = bEnd?.order ?? Number.POSITIVE_INFINITY;
  return startA <= endB && startB <= endA;
}

function flattenStoryTime<T extends Record<string, unknown>>(payload: T, time?: StoryTime): T {
  if (!time) return payload;
  return {
    ...payload,
    timelineId: time.timelineId,
    storyOrder: time.order,
    storyLabel: time.label,
    storyAbsolute: time.absolute,
  };
}

function severityRank(value: MemoryConflict['severity']): number {
  return { low: 0, medium: 1, high: 2, critical: 3 }[value];
}

function maxRisk(conflicts: MemoryConflict[]): MemoryProposal['risk'] {
  return conflicts.reduce<MemoryProposal['risk']>(
    (risk, conflict) => severityRank(conflict.severity) > severityRank(risk) ? conflict.severity : risk,
    'low',
  );
}

function parseStoryOrder(value: string): number | undefined {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function relationshipStageRank(stage?: string): number | undefined {
  if (!stage) return undefined;
  const numeric = Number(stage);
  if (Number.isFinite(numeric)) return numeric;
  const ranks: Record<string, number> = {
    陌生: 0, 相识: 1, 熟悉: 2, 信任: 3, 亲密: 4,
    stranger: 0, acquaintance: 1, familiar: 2, trust: 3, intimate: 4,
  };
  return ranks[stage.toLowerCase()];
}

export class MemoryService {
  private async validatePayloadReferences(
    projectId: ID,
    recordType: MemoryProposal['proposedRecordType'],
    payload: Record<string, unknown>,
  ): Promise<string[]> {
    const entityIds: ID[] = [];
    const add = (value: unknown) => { if (typeof value === 'string' && value) entityIds.push(value); };
    const addMany = (value: unknown) => { if (Array.isArray(value)) value.forEach(add); };
    if (recordType === 'canon_fact') { add(payload.subjectEntityId); add(payload.objectEntityId); }
    if (recordType === 'story_event') { addMany(payload.participantEntityIds); add(payload.locationEntityId); }
    if (recordType === 'character_state') { add(payload.characterEntityId); add(payload.locationEntityId); addMany(payload.inventoryEntityIds); }
    if (recordType === 'character_knowledge') { add(payload.characterEntityId); addMany(payload.learnedFromEntityIds); }
    if (recordType === 'relationship') { add(payload.fromEntityId); add(payload.toEntityId); }
    const uniqueEntityIds = [...new Set(entityIds)];
    const entities = await db.entities.bulkGet(uniqueEntityIds);
    const errors = uniqueEntityIds.filter((_, index) => !entities[index] || entities[index]?.projectId !== projectId)
      .map(entityId => `引用实体不存在或属于其他作品：${entityId}`);
    const requireProjectRecord = async (table: 'canonFacts' | 'storyEvents' | 'chapters' | 'scenes', value: unknown, label: string) => {
      if (typeof value !== 'string' || !value) return;
      const record = await db[table].get(value);
      if (!record || record.projectId !== projectId) errors.push(`${label}不存在或属于其他作品：${value}`);
    };
    if (recordType === 'canon_fact') await requireProjectRecord('canonFacts', payload.supersedesFactId, '被取代事实');
    if (recordType === 'character_state') await requireProjectRecord('storyEvents', payload.eventId, '状态事件');
    if (recordType === 'character_knowledge') {
      await requireProjectRecord('canonFacts', payload.targetFactId, '目标事实');
      await requireProjectRecord('storyEvents', payload.targetEventId, '目标事件');
      await requireProjectRecord('storyEvents', payload.acquiredAtEventId, '知识获得事件');
    }
    if (recordType === 'plot_thread') {
      await requireProjectRecord('chapters', payload.introducedInChapterId, '引入章节');
      await requireProjectRecord('scenes', payload.introducedInSceneId, '引入场景');
    }
    return errors;
  }

  private async validateProposalSources(
    proposal: MemoryProposal,
    cache?: Map<ID, VersionEvidenceCacheEntry>,
  ): Promise<void> {
    if (!proposal.sourceIds.length) throw new Error('提案没有有效来源');
    const sources = await db.memorySources.bulkGet(proposal.sourceIds);
    if (sources.some(source => !source || source.projectId !== proposal.projectId || source.recordId !== proposal.id)) {
      throw new Error('提案来源不存在、跨作品或已被其他记录占用');
    }
    const validations: EvidenceValidation[] = [];
    for (const source of sources) {
      validations.push(await this.validateEvidenceWithCache(proposal.projectId, source!.anchor, cache));
    }
    const invalid = validations.find(result => !result.valid);
    if (invalid) throw new Error(`提案来源已失效：${invalid.reason}`);
  }

  async upsertEntity(projectId: ID, input: EntityInput): Promise<StoryEntity> {
    const parsed = z.object({
      id: z.string().min(1).optional(),
      type: z.enum(['character', 'location', 'organization', 'item', 'concept', 'creature']),
      canonicalName: z.string().trim().min(1),
      aliases: z.array(z.string().trim().min(1)).default([]),
    }).parse(input);
    const aliases = [...new Set(parsed.aliases)].filter(alias => alias !== parsed.canonicalName);
    const existing = parsed.id ? await db.entities.get(parsed.id) : undefined;
    if (parsed.id && (!existing || existing.projectId !== projectId)) throw new Error('实体不存在或属于其他作品');
    if (existing?.type === 'character' && parsed.type !== 'character') throw new Error('角色实体不能改为其他类型');
    const names = new Set([parsed.canonicalName, ...aliases]);
    const collision = (await db.entities.where('projectId').equals(projectId).toArray()).find(entity =>
      entity.id !== parsed.id && [entity.canonicalName, ...entity.aliases].some(name => names.has(name)),
    );
    if (collision) throw new Error(`名称或别名已属于实体“${collision.canonicalName}”`);
    const now = Date.now();
    const record: StoryEntity = {
      id: parsed.id ?? id('entity'),
      projectId,
      type: existing?.type === 'character' ? 'character' : parsed.type,
      canonicalName: parsed.canonicalName,
      aliases,
      profile: existing?.profile ?? {},
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };
    await db.entities.put(record);
    return record;
  }

  async createManualProposal(input: ManualProposalInput): Promise<MemoryProposal> {
    const version = await db.documentVersions.get(input.documentVersionId);
    if (!version || version.projectId !== input.projectId) throw new Error('所选版本不存在或属于其他作品');
    if (input.startOffset < 0 || version.content.slice(input.startOffset, input.startOffset + input.quote.length) !== input.quote) {
      throw new Error('原文摘录与所选版本偏移不匹配');
    }
    const paragraph = splitParagraphs(version.content).find(row => input.startOffset >= row.start
      && input.startOffset + input.quote.length <= row.end);
    if (!paragraph) throw new Error('原文摘录必须位于同一派生段落内');
    const now = Date.now();
    const candidateId = id('candidate');
    const candidate: AICandidate = {
      id: candidateId,
      projectId: input.projectId,
      taskType: 'manual_memory_entry',
      targetType: 'memory',
      targetId: version.chapterId,
      baseVersionId: version.id,
      payload: input.proposedPayload,
      status: 'pending',
      modelInfo: { provider: 'user', model: 'manual' },
      createdAt: now,
      updatedAt: now,
    };
    await db.aiCandidates.put(candidate);
    return this.createProposal({
      projectId: input.projectId,
      candidateId,
      proposedRecordType: input.proposedRecordType,
      proposedPayload: input.proposedPayload,
      sources: [{
        documentVersionId: version.id,
        chapterId: version.chapterId,
        sceneId: version.sceneId,
        paragraphIndex: paragraph.index,
        startOffset: input.startOffset,
        endOffset: input.startOffset + input.quote.length,
        quote: input.quote,
        quoteHash: await sha256(input.quote),
      }],
    });
  }

  private async validateEvidenceWithCache(
    projectId: ID,
    anchorInput: SourceAnchor,
    cache?: Map<ID, VersionEvidenceCacheEntry>,
  ): Promise<EvidenceValidation> {
    const parsed = sourceAnchorSchema.safeParse(anchorInput);
    if (!parsed.success) {
      return { valid: false, reason: parsed.error.issues.map(issue => issue.message).join('；'), anchor: anchorInput };
    }
    const anchor = parsed.data;
    let entry = cache?.get(anchor.documentVersionId);
    if (!entry) {
      const version = await db.documentVersions.get(anchor.documentVersionId);
      entry = version
        ? {
          version,
          contentHashValid: sha256Sync(version.content) === version.contentHash.toLowerCase(),
          paragraphs: splitParagraphs(version.content),
        }
        : { version: undefined, contentHashValid: false, paragraphs: [] };
      cache?.set(anchor.documentVersionId, entry);
    }
    const version = entry.version;
    if (!version || version.projectId !== projectId) {
      return { valid: false, reason: '来源版本不存在或属于其他作品', anchor };
    }
    if (version.chapterId !== anchor.chapterId || version.sceneId !== anchor.sceneId) {
      return { valid: false, reason: '来源的章节或场景与版本不匹配', anchor };
    }
    if (!entry.contentHashValid) {
      return { valid: false, reason: '来源版本正文哈希不匹配，版本可能已被修改', anchor };
    }
    const actual = version.content.slice(anchor.startOffset, anchor.endOffset);
    if (actual !== anchor.quote) {
      return { valid: false, reason: 'quote 与版本正文指定偏移不匹配', anchor };
    }
    if (sha256Sync(anchor.quote) !== anchor.quoteHash.toLowerCase()) {
      return { valid: false, reason: 'quoteHash 与 quote 不匹配', anchor };
    }
    const paragraph = entry.paragraphs[anchor.paragraphIndex];
    if (!paragraph || anchor.startOffset < paragraph.start || anchor.endOffset > paragraph.end) {
      return { valid: false, reason: 'paragraphIndex 与正文偏移不匹配', anchor };
    }
    return { valid: true, anchor };
  }

  async validateEvidence(projectId: ID, anchorInput: SourceAnchor): Promise<EvidenceValidation> {
    return this.validateEvidenceWithCache(projectId, anchorInput);
  }

  async createProposal(input: CreateMemoryProposalInput): Promise<MemoryProposal> {
    const now = Date.now();
    const proposalId = id('proposal');
    const base = {
      id: proposalId,
      projectId: input.projectId,
      candidateId: input.candidateId,
      proposedRecordType: input.proposedRecordType,
      proposedPayload: input.proposedPayload,
      sourceIds: [] as string[],
      conflictIds: [] as string[],
      risk: 'low' as const,
      status: 'invalid' as const,
      createdAt: now,
      updatedAt: now,
    };
    const inputResult = proposalInputSchema.safeParse(input);
    const candidate = inputResult.success ? await db.aiCandidates.get(input.candidateId) : undefined;
    const payloadResult = inputResult.success
      ? payloadSchemas[input.proposedRecordType].safeParse(input.proposedPayload)
      : undefined;
    const validationErrors: string[] = [];
    if (!inputResult.success) validationErrors.push(...inputResult.error.issues.map(issue => issue.message));
    if (inputResult.success && (!candidate || candidate.projectId !== input.projectId)) {
      validationErrors.push('候选不存在或属于其他作品');
    }
    if (payloadResult && !payloadResult.success) {
      validationErrors.push(...payloadResult.error.issues.map(issue => issue.message));
    }
    if (payloadResult?.success) {
      validationErrors.push(...await this.validatePayloadReferences(
        input.projectId,
        input.proposedRecordType,
        payloadResult.data as Record<string, unknown>,
      ));
    }
    const evidence = inputResult.success
      ? await Promise.all(input.sources.map(anchor => this.validateEvidence(input.projectId, anchor)))
      : [];
    validationErrors.push(...evidence.filter(result => !result.valid).map(result => result.reason ?? '来源无效'));

    if (validationErrors.length || !inputResult.success || !payloadResult?.success) {
      const invalid = {
        ...base,
        reviewNote: validationErrors.join('；'),
        validationErrors,
      } as MemoryProposal;
      await db.memoryProposals.put(invalid);
      return invalid;
    }

    const sourceRows: MemorySource[] = input.sources.map(anchor => ({
      id: id('source'),
      projectId: input.projectId,
      anchor,
      documentVersionId: anchor.documentVersionId,
      chapterId: anchor.chapterId,
      sceneId: anchor.sceneId,
      paragraphIndex: anchor.paragraphIndex,
      recordType: input.proposedRecordType,
      recordId: proposalId,
      createdAt: now,
      updatedAt: now,
    }));
    const conflicts = await this.detectConflicts(
      input.projectId,
      proposalId,
      input.proposedRecordType,
      payloadResult.data,
    );
    const proposal = {
      ...base,
      proposedPayload: payloadResult.data,
      sourceIds: sourceRows.map(source => source.id),
      conflictIds: conflicts.map(conflict => conflict.id),
      risk: maxRisk(conflicts),
      status: 'pending',
    } as MemoryProposal;
    const persist = async () => {
      await db.memorySources.bulkPut(sourceRows);
      if (conflicts.length) await db.memoryConflicts.bulkPut(conflicts);
      await db.memoryProposals.put(proposal);
    };
    if (Dexie.currentTransaction) {
      await persist();
    } else {
      await db.transaction('rw', db.memorySources, db.memoryConflicts, db.memoryProposals, persist);
    }
    return proposal;
  }

  async detectConflicts(
    projectId: ID,
    proposalId: ID,
    recordType: MemoryProposal['proposedRecordType'],
    payload: unknown,
  ): Promise<MemoryConflict[]> {
    const conflicts: MemoryConflict[] = [];
    const add = (
      type: MemoryConflict['type'],
      recordIds: string[],
      explanation: string,
      severity: MemoryConflict['severity'],
    ) => conflicts.push({ id: id('conflict'), projectId, type, proposalId, conflictingRecordIds: recordIds, explanation, severity });

    if (recordType === 'canon_fact') {
      const fact = canonFactSchema.parse(payload);
      const existing = (await db.canonFacts.where('projectId').equals(projectId).toArray())
        .filter(row => row.status === 'confirmed' && row.subjectEntityId === fact.subjectEntityId && row.predicate === fact.predicate);
      for (const row of existing) {
        if (row.objectValue === fact.objectValue) {
          add('duplicate', [row.id], '同一主语、谓词和值已有已确认事实', 'low');
        } else if (intervalsOverlap(row.validFrom, row.validUntil, fact.validFrom, fact.validUntil)) {
          add('temporal', [row.id], '同一主语和谓词的已确认事实在有效期内取值不同', 'high');
        }
      }
    }

    if (recordType === 'story_event') {
      const event = storyEventSchema.parse(payload);
      const states = (await db.characterStates.where('projectId').equals(projectId).toArray())
        .filter(row => row.status === 'confirmed'
          && event.participantEntityIds.includes(row.characterEntityId)
          && row.timelineId === event.storyTime.timelineId
          && row.storyOrder === event.storyTime.order
          && row.locationEntityId && event.locationEntityId && row.locationEntityId !== event.locationEntityId);
      for (const state of states) add('location', [state.id], '同一角色在同一故事时刻出现在两个地点', 'high');

      const lifeFacts = (await db.canonFacts.where('projectId').equals(projectId).toArray())
        .filter(row => row.status === 'confirmed' && event.participantEntityIds.includes(row.subjectEntityId));
      for (const fact of lifeFacts) {
        const boundary = fact.validFrom?.order ?? parseStoryOrder(fact.objectValue);
        if (boundary === undefined || (fact.validFrom && fact.validFrom.timelineId !== event.storyTime.timelineId)) continue;
        if (['birth', 'born_at', 'birth_time'].includes(fact.predicate) && event.storyTime.order < boundary) {
          add('temporal', [fact.id], '事件发生在角色出生之前', 'critical');
        }
        if (['death', 'died_at', 'death_time'].includes(fact.predicate) && event.storyTime.order > boundary) {
          add('temporal', [fact.id], '事件发生在角色死亡之后', 'critical');
        }
      }
    }

    if (recordType === 'character_state') {
      const state = characterStateSchema.parse(payload);
      const sameTime = (await db.characterStates.where('projectId').equals(projectId).toArray())
        .filter(row => row.status === 'confirmed'
          && row.characterEntityId === state.characterEntityId
          && row.timelineId === state.storyTime.timelineId
          && row.storyOrder === state.storyTime.order
          && row.locationEntityId && state.locationEntityId && row.locationEntityId !== state.locationEntityId);
      for (const row of sameTime) add('location', [row.id], '同一角色在同一故事时刻存在两个地点状态', 'high');
    }

    if (recordType === 'character_knowledge') {
      const knowledge = characterKnowledgeSchema.parse(payload);
      if (knowledge.knowledgeStatus === 'confirmed' && !knowledge.acquiredAtStoryTime) {
        add('knowledge', [], '已确认知识缺少获得时刻，无法建立 POV 知识边界', 'high');
      }
      if (knowledge.targetEventId && knowledge.acquiredAtStoryTime) {
        const target = await db.storyEvents.get(knowledge.targetEventId);
        if (target?.projectId === projectId) {
          const order = compareStoryTime(knowledge.acquiredAtStoryTime, target.storyTime);
          if (order !== undefined && order > 0) {
            add('knowledge', [target.id], '知识获得时刻晚于其目标事件时刻', 'high');
          }
        }
      }
    }

    if (recordType === 'relationship') {
      const relationship = relationshipSchema.parse(payload);
      const current = (await db.relationships.where('projectId').equals(projectId).toArray())
        .filter(row => row.fromEntityId === relationship.fromEntityId
          && row.toEntityId === relationship.toEntityId
          && row.relationType === relationship.relationType
          && row.currentStatus === 'active');
      const nextRank = relationshipStageRank(relationship.currentStage);
      for (const row of current) {
        const previousRank = relationshipStageRank(row.currentStage);
        if (previousRank !== undefined && nextRank !== undefined && nextRank < previousRank) {
          const events = await db.relationshipEvents.where('relationshipId').equals(row.id).toArray();
          const hasMatchingTransition = events.some(event => {
            const afterStage = event.afterState.currentStage ?? event.afterState.stage;
            return afterStage === relationship.currentStage;
          });
          if (!hasMatchingTransition) add('relationship', [row.id], '关系阶段倒退，但没有对应的关系事件', 'medium');
        }
      }
    }

    if (recordType === 'plot_thread') {
      const thread = plotThreadSchema.parse(payload);
      if (thread.payoffAt) {
        const order = compareStoryTime(thread.payoffAt, thread.introducedAt);
        if (order !== undefined && order < 0) add('plot', [], '伏笔回收时刻早于引入时刻', 'high');
      }
      const reopened = (await db.plotThreads.where('projectId').equals(projectId).toArray())
        .filter(row => row.status === 'resolved' && row.title === thread.title && ['open', 'developing'].includes(thread.status));
      for (const row of reopened) add('plot', [row.id], '已解决的剧情线被重新当作未解决剧情线', 'medium');
    }
    return conflicts;
  }

  private reviewTransactionTables() {
    return [
      db.memoryProposals, db.memorySources, db.memoryConflicts, db.aiCandidates,
      db.canonFacts, db.storyEvents, db.characterStates, db.characterKnowledge,
      db.relationships, db.relationshipEvents, db.plotThreads, db.entities,
      db.documentVersions, db.chapters, db.scenes,
    ];
  }

  async reviewProposal(proposalId: ID, input: ProposalReviewInput): Promise<MemoryProposal> {
    const before = await db.memoryProposals.get(proposalId);
    if (!before) throw new Error('记忆提案不存在');
    if (input.action !== 'reject') await this.validateProposalSources(before);
    return db.transaction('rw', this.reviewTransactionTables(), async () => {
      const proposal = await db.memoryProposals.get(proposalId);
      if (!proposal) throw new Error('记忆提案不存在');
      return this.reviewInTransaction(proposal, input);
    });
  }

  private async runBulkProposalReview(
    projectId: ID,
    proposalIds: ID[],
    input: ProposalReviewInput,
    options: BulkReviewOptions | undefined,
    assertEligibility: (rows: MemoryProposal[]) => void,
    precheckSources: boolean,
  ): Promise<MemoryProposal[]> {
    const uniqueIds = [...new Set(proposalIds)];
    if (uniqueIds.length === 0) return [];
    const before = await db.memoryProposals.bulkGet(uniqueIds);
    if (before.some(proposal => !proposal || proposal.projectId !== projectId)) {
      throw new Error('批量审核包含不存在或属于其他作品的提案');
    }
    const beforeRows = before as MemoryProposal[];
    assertEligibility(beforeRows);
    if (precheckSources) {
      const versionCache = new Map<ID, VersionEvidenceCacheEntry>();
      for (const proposal of beforeRows) {
        await this.validateProposalSources(proposal, versionCache);
      }
    }

    const chunkSize = options?.chunkSize && Number.isInteger(options.chunkSize) && options.chunkSize > 0
      ? options.chunkSize
      : uniqueIds.length;
    const chunks: ID[][] = [];
    for (let index = 0; index < uniqueIds.length; index += chunkSize) {
      chunks.push(uniqueIds.slice(index, index + chunkSize));
    }

    const reviewed: MemoryProposal[] = [];
    for (let chunkIndex = 0; chunkIndex < chunks.length; chunkIndex++) {
      const chunkIds = chunks[chunkIndex];
      const chunkReviewed = await db.transaction('rw', this.reviewTransactionTables(), async () => {
        const proposals = await db.memoryProposals.bulkGet(chunkIds);
        if (proposals.some(proposal => !proposal || proposal.projectId !== projectId)) {
          throw new Error('批量审核包含不存在或属于其他作品的提案');
        }
        const rows = proposals as MemoryProposal[];
        assertEligibility(rows);
        const batchResult: MemoryProposal[] = [];
        const touchedCandidateIds = new Set<ID>();
        for (const proposal of rows) {
          batchResult.push(await this.reviewInTransaction(proposal, input, true));
          touchedCandidateIds.add(proposal.candidateId);
        }
        for (const candidateId of touchedCandidateIds) {
          await this.refreshCandidateStatus(candidateId);
        }
        return batchResult;
      });
      reviewed.push(...chunkReviewed);
      options?.onProgress?.({ completed: reviewed.length, total: uniqueIds.length });
      if (chunkIndex + 1 < chunks.length) {
        await new Promise<void>(resolve => setTimeout(resolve, 0));
      }
    }
    return reviewed;
  }

  async bulkAcceptLowRisk(projectId: ID, proposalIds: ID[], options?: BulkReviewOptions): Promise<MemoryProposal[]> {
    return this.runBulkProposalReview(
      projectId,
      proposalIds,
      { action: 'accept' },
      options,
      rows => {
        if (rows.some(proposal => proposal.status !== 'pending' || proposal.risk !== 'low')) {
          throw new Error('批量接受仅限待审核的低风险提案');
        }
      },
      true,
    );
  }

  async bulkReject(
    projectId: ID,
    proposalIds: ID[],
    note = '作者批量拒绝',
    options?: BulkReviewOptions,
  ): Promise<MemoryProposal[]> {
    return this.runBulkProposalReview(
      projectId,
      proposalIds,
      { action: 'reject', note },
      options,
      rows => {
        if (rows.some(proposal => proposal.status !== 'pending')) {
          throw new Error('批量拒绝仅限待审核提案');
        }
      },
      false,
    );
  }

  async applyAuditFindings(
    projectId: ID,
    proposalIds: ID[],
    findings: AuditFindingInput[],
  ): Promise<MemoryProposal[]> {
    return db.transaction('rw', [db.memoryProposals], async () => {
      const rows = await db.memoryProposals.bulkGet(proposalIds);
      if (rows.some(proposal => !proposal || proposal.projectId !== projectId)) {
        throw new Error('审计包含不存在或属于其他作品的提案');
      }
      const proposals = rows as MemoryProposal[];
      const grouped = new Map<number, AuditFindingInput[]>();
      for (const finding of findings) {
        if (!Number.isInteger(finding.proposalIndex) || finding.proposalIndex < 0 || finding.proposalIndex >= proposals.length) {
          continue;
        }
        const list = grouped.get(finding.proposalIndex) ?? [];
        list.push(finding);
        grouped.set(finding.proposalIndex, list);
      }

      const now = Date.now();
      const updated: MemoryProposal[] = [];
      for (const [index, list] of grouped) {
        const proposal = proposals[index];
        if (!proposal || proposal.status !== 'pending') continue;
        let nextRisk = proposal.risk;
        const lines = proposal.note ? proposal.note.split('\n').filter(Boolean) : [];
        for (const finding of list) {
          if (severityRank(finding.risk) > severityRank(nextRisk)) {
            nextRisk = finding.risk;
          }
          const line = `AI 审计 [${finding.risk}]：${finding.reason.trim()}`;
          if (finding.reason.trim() && !lines.includes(line)) lines.push(line);
        }
        const nextProposal: MemoryProposal = {
          ...proposal,
          risk: nextRisk,
          note: lines.join('\n') || proposal.note,
          updatedAt: now,
        };
        await db.memoryProposals.put(nextProposal);
        updated.push(nextProposal);
      }
      return updated;
    });
  }

  private async reviewInTransaction(
    proposal: MemoryProposal,
    input: ProposalReviewInput,
    skipRefreshCandidate = false,
  ): Promise<MemoryProposal> {
    if (proposal.status !== 'pending') throw new Error('只有待审核提案可以处理');
    const now = Date.now();
    if (input.action === 'reject') {
      const rejected = { ...proposal, status: 'rejected' as const, reviewNote: input.note, reviewedAt: now, updatedAt: now };
      await db.memoryProposals.put(rejected);
      if (!skipRefreshCandidate) await this.refreshCandidateStatus(proposal.candidateId);
      return rejected;
    }
    if ((proposal.risk === 'high' || proposal.risk === 'critical') && proposal.sourceIds.length === 0) {
      throw new Error('高风险提案没有有效来源，不能确认');
    }
    const rawPayload = input.action === 'edit' ? input.editedPayload : proposal.proposedPayload;
    if (input.action === 'edit' && rawPayload === undefined) throw new Error('编辑接受必须提供 editedPayload');
    const parsed = payloadSchemas[proposal.proposedRecordType].parse(rawPayload);
    const referenceErrors = await this.validatePayloadReferences(
      proposal.projectId,
      proposal.proposedRecordType,
      parsed as Record<string, unknown>,
    );
    if (referenceErrors.length) throw new Error(referenceErrors.join('；'));
    let reviewedProposal = proposal;
    if (input.action === 'edit') {
      const conflicts = await this.detectConflicts(proposal.projectId, proposal.id, proposal.proposedRecordType, parsed);
      if (conflicts.length) await db.memoryConflicts.bulkPut(conflicts);
      reviewedProposal = {
        ...proposal,
        conflictIds: conflicts.map(conflict => conflict.id),
        risk: maxRisk(conflicts),
      };
    }
    let recordId = id(proposal.proposedRecordType);
    let sanitizedParsed: Record<string, unknown> = parsed as Record<string, unknown>;

    if (proposal.proposedRecordType === 'plot_thread') {
      const { resolvesThreadId, ...restPayload } = parsed as z.infer<typeof plotThreadSchema>;
      sanitizedParsed = restPayload as Record<string, unknown>;
      const projectThreads = await db.plotThreads.where('projectId').equals(proposal.projectId).toArray();
      const targetById = resolvesThreadId
        ? projectThreads.find(row => row.id === resolvesThreadId)
        : undefined;
      const targetByTitle = !targetById && (restPayload.status === 'resolved' || restPayload.status === 'developing')
        ? projectThreads
          .filter(row => row.title === restPayload.title && row.status !== 'resolved' && row.status !== 'abandoned')
          .sort((a, b) => a.createdAt - b.createdAt)[0]
        : undefined;
      const existingThread = targetById ?? targetByTitle;

      if (existingThread) {
        recordId = existingThread.id;
        const nextDescription = restPayload.description && !existingThread.description.includes(restPayload.description)
          ? (existingThread.description ? `${existingThread.description}\n${restPayload.description}` : restPayload.description)
          : existingThread.description;
        const nextPayoffAt = restPayload.status === 'resolved'
          ? (restPayload.payoffAt ?? restPayload.introducedAt)
          : existingThread.payoffAt;
        const nextPayoffSources = restPayload.status === 'resolved'
          ? [...new Set([...existingThread.payoffSourceIds, ...proposal.sourceIds])]
          : existingThread.payoffSourceIds;
        const updatedThread: PlotThread = {
          ...existingThread,
          status: restPayload.status,
          description: nextDescription,
          sourceIds: [...new Set([...existingThread.sourceIds, ...proposal.sourceIds])],
          payoffSourceIds: nextPayoffSources,
          ...(restPayload.expectedPayoff ? { expectedPayoff: restPayload.expectedPayoff } : {}),
          ...(nextPayoffAt ? { payoffAt: nextPayoffAt } : {}),
          updatedAt: now,
        };
        if (restPayload.status !== 'resolved') delete updatedThread.payoffAt;
        delete updatedThread.milestone;
        delete updatedThread.lastProgressChapter;
        await db.plotThreads.put(updatedThread);
      } else {
        const record = this.buildConfirmedRecord(reviewedProposal, recordId, sanitizedParsed, now);
        await this.putConfirmedRecord('plot_thread', record);
      }
    } else if (proposal.proposedRecordType === 'relationship') {
      const relPayload = parsed as z.infer<typeof relationshipSchema>;
      const existingRels = (await db.relationships.where('projectId').equals(proposal.projectId).toArray())
        .filter(row => row.fromEntityId === relPayload.fromEntityId
          && row.toEntityId === relPayload.toEntityId
          && row.currentStatus !== 'ended')
        .sort((a, b) => b.updatedAt - a.updatedAt);
      const existingRel = existingRels[0];
      if (existingRel) {
        recordId = existingRel.id;
        const boundSources = await db.memorySources.bulkGet(proposal.sourceIds);
        const firstSource = boundSources.find((src): src is MemorySource => Boolean(src));
        const chapter = firstSource ? await db.chapters.get(firstSource.chapterId) : undefined;
        const chapterNumber = chapter ? (chapter.viewNumber ?? chapter.order + 1) : 1;
        const label = chapter ? `第${chapterNumber}章` : '关系演进';
        const storyTime: StoryTime = { timelineId: 'main', order: chapterNumber, label };
        const eventRow: RelationshipEvent = {
          id: id('relationship_event'),
          projectId: proposal.projectId,
          relationshipId: existingRel.id,
          storyTime,
          beforeState: {
            relationType: existingRel.relationType,
            ...(existingRel.currentStage !== undefined ? { currentStage: existingRel.currentStage } : {}),
            ...(existingRel.strength !== undefined ? { strength: existingRel.strength } : {}),
            currentStatus: existingRel.currentStatus,
          },
          afterState: {
            relationType: relPayload.relationType,
            ...(relPayload.currentStage !== undefined ? { currentStage: relPayload.currentStage } : {}),
            ...(relPayload.strength !== undefined ? { strength: relPayload.strength } : {}),
            currentStatus: relPayload.currentStatus,
          },
          sourceIds: proposal.sourceIds,
          timelineId: storyTime.timelineId,
          storyOrder: storyTime.order,
          storyLabel: label,
          createdAt: now,
          updatedAt: now,
        };
        await db.relationshipEvents.put(eventRow);
        const updatedRel: Relationship = {
          ...existingRel,
          relationType: relPayload.relationType,
          currentStage: relPayload.currentStage ?? existingRel.currentStage,
          strength: relPayload.strength ?? existingRel.strength,
          currentStatus: relPayload.currentStatus,
          updatedAt: now,
        };
        await db.relationships.put(updatedRel);
      } else {
        const record = this.buildConfirmedRecord(reviewedProposal, recordId, sanitizedParsed, now);
        await this.putConfirmedRecord('relationship', record);
      }
    } else {
      const record = this.buildConfirmedRecord(reviewedProposal, recordId, sanitizedParsed, now);
      await this.putConfirmedRecord(proposal.proposedRecordType, record);
    }

    await db.memorySources.where('id').anyOf(proposal.sourceIds).modify({
      recordId,
      recordType: proposal.proposedRecordType,
      updatedAt: now,
    });
    const reviewed = {
      ...reviewedProposal,
      proposedPayload: sanitizedParsed,
      status: input.action === 'edit' ? 'edited' as const : 'accepted' as const,
      acceptedRecordId: recordId,
      reviewNote: input.note,
      reviewedAt: now,
      updatedAt: now,
    };
    await db.memoryProposals.put(reviewed);
    if (!skipRefreshCandidate) await this.refreshCandidateStatus(proposal.candidateId);
    return reviewed;
  }

  private buildConfirmedRecord(
    proposal: MemoryProposal,
    recordId: ID,
    payload: Record<string, unknown>,
    now: number,
  ): Record<string, unknown> {
    const base = { ...payload, id: recordId, projectId: proposal.projectId, createdAt: now, updatedAt: now };
    if (proposal.proposedRecordType === 'relationship') return base;
    const withStatus = { ...base, status: 'confirmed', sourceIds: proposal.sourceIds };
    if (proposal.proposedRecordType === 'canon_fact') return withStatus;
    if (proposal.proposedRecordType === 'plot_thread') {
      return { ...base, sourceIds: proposal.sourceIds };
    }
    const time = proposal.proposedRecordType === 'character_knowledge'
      ? payload.acquiredAtStoryTime as StoryTime | undefined
      : payload.storyTime as StoryTime;
    return flattenStoryTime(withStatus, time);
  }

  private async putConfirmedRecord(type: MemoryProposal['proposedRecordType'], record: Record<string, unknown>): Promise<void> {
    if (type === 'canon_fact') await db.canonFacts.put(record as unknown as CanonFact);
    else if (type === 'story_event') await db.storyEvents.put(record as unknown as StoryEvent);
    else if (type === 'character_state') await db.characterStates.put(record as unknown as CharacterState);
    else if (type === 'character_knowledge') await db.characterKnowledge.put(record as unknown as CharacterKnowledge);
    else if (type === 'relationship') await db.relationships.put(record as unknown as Relationship);
    else await db.plotThreads.put(record as unknown as PlotThread);
  }

  private async refreshCandidateStatus(candidateId: ID): Promise<void> {
    const candidate = await db.aiCandidates.get(candidateId);
    if (!candidate) return;
    const proposals = await db.memoryProposals.where('candidateId').equals(candidateId).toArray();
    const pending = proposals.some(proposal => proposal.status === 'pending');
    if (pending) return;
    const accepted = proposals.filter(proposal => proposal.status === 'accepted' || proposal.status === 'edited').length;
    const status = accepted === proposals.length ? 'accepted' : accepted > 0 ? 'partially_accepted' : 'rejected';
    await db.aiCandidates.update(candidateId, { status, acceptedAt: accepted ? Date.now() : undefined, updatedAt: Date.now() });
  }

  async getCharacterKnowledgeAt(projectId: ID, characterEntityId: ID, time: StoryTime): Promise<KnowledgeAtTimeResult> {
    const records = (await db.characterKnowledge.where('projectId').equals(projectId).toArray())
      .filter(record => record.characterEntityId === characterEntityId
        && record.status === 'confirmed'
        && record.acquiredAtStoryTime?.timelineId === time.timelineId
        && record.acquiredAtStoryTime.order <= time.order);
    const anyBoundary = (await db.characterKnowledge.where('projectId').equals(projectId).toArray())
      .some(record => record.characterEntityId === characterEntityId && record.status === 'confirmed');
    return {
      records,
      boundaryEstablished: anyBoundary,
      warning: anyBoundary ? undefined : '该角色的知识边界尚未建立；未记录的知识按 unknown 处理。',
    };
  }

  async importRelationshipsFromAuthorNotes(projectId: ID, characterEntityId: ID): Promise<RelationshipImportResult> {
    const character = await db.entities.get(characterEntityId);
    if (!character || character.projectId !== projectId || character.type !== 'character') {
      throw new Error('角色实体不存在或属于其他作品');
    }
    const relations = Array.isArray(character.profile?.relations)
      ? character.profile.relations as Array<Record<string, unknown>>
      : [];
    const entities = await db.entities.where('projectId').equals(projectId).toArray();
    const existing = await db.relationships.where('projectId').equals(projectId).toArray();
    const created: Relationship[] = [];
    const unresolvedNames: string[] = [];
    let skipped = 0;
    for (const note of relations) {
      const name = typeof note.name === 'string' ? note.name.trim() : '';
      const relationType = typeof note.type === 'string' && note.type.trim() ? note.type.trim() : 'unspecified';
      const target = entities.find(entity => entity.canonicalName === name || entity.aliases.includes(name));
      if (!target) { if (name) unresolvedNames.push(name); continue; }
      if (existing.some(row => row.fromEntityId === characterEntityId && row.toEntityId === target.id && row.relationType === relationType)) {
        skipped += 1;
        continue;
      }
      const now = Date.now();
      const relationship: Relationship = {
        id: id('relationship'),
        projectId,
        fromEntityId: characterEntityId,
        toEntityId: target.id,
        relationType,
        currentStage: typeof note.feeling === 'string' ? note.feeling : undefined,
        currentStatus: 'active',
        provenance: { kind: 'author_note', entityId: characterEntityId },
        createdAt: now,
        updatedAt: now,
      };
      created.push(relationship);
      existing.push(relationship);
    }
    if (created.length) await db.relationships.bulkPut(created);
    return { created, skipped, unresolvedNames };
  }

  async updatePlotThreadStatus(
    projectId: ID,
    threadId: ID,
    input: {
      milestone?: PlotThread['milestone'];
      lastProgressChapter?: number;
      status: PlotThread['status'];
      payoffAt?: StoryTime;
      expectedPayoff?: string;
      descriptionAppend?: string;
      payoffSourceIds?: ID[];
    },
  ): Promise<PlotThread> {
    return db.transaction('rw', [db.plotThreads], async () => {
      const existing = await db.plotThreads.get(threadId);
      if (!existing || existing.projectId !== projectId) {
        throw new Error('伏笔不存在或属于其他作品');
      }
      const now = Date.now();
      const appendText = input.descriptionAppend?.trim();
      const nextDescription = appendText && !existing.description.includes(appendText)
        ? (existing.description ? `${existing.description}\n${appendText}` : appendText)
        : existing.description;
      const nextPayoffSources = input.payoffSourceIds?.length
        ? [...new Set([...existing.payoffSourceIds, ...input.payoffSourceIds])]
        : existing.payoffSourceIds;
      const updated: PlotThread = {
        ...existing,
        status: input.status,
        description: nextDescription,
        payoffSourceIds: nextPayoffSources,
        ...(input.expectedPayoff !== undefined ? { expectedPayoff: input.expectedPayoff } : {}),
        updatedAt: now,
      };
      if (input.milestone) updated.milestone = input.milestone;
      else if (input.status !== existing.status) delete updated.milestone;
      if (input.lastProgressChapter !== undefined) updated.lastProgressChapter = input.lastProgressChapter;
      if (input.status === 'resolved') {
        if (input.payoffAt) updated.payoffAt = input.payoffAt;
      } else if (input.status === 'open' || input.status === 'developing') {
        delete updated.payoffAt;
      }
      await db.plotThreads.put(updated);
      return updated;
    });
  }

  private async rebindMergedRecordReferencesInTx(
    projectId: ID,
    removedIds: Set<ID>,
    targetRecordId: ID,
    now: number,
  ): Promise<void> {
    if (!removedIds.size) return;
    const [proposals, conflicts] = await Promise.all([
      db.memoryProposals.where('projectId').equals(projectId).toArray(),
      db.memoryConflicts.where('projectId').equals(projectId).toArray(),
    ]);
    for (const proposal of proposals) {
      if (proposal.acceptedRecordId && removedIds.has(proposal.acceptedRecordId)) {
        await db.memoryProposals.update(proposal.id, {
          acceptedRecordId: targetRecordId,
          updatedAt: now,
        });
      }
    }
    for (const conflict of conflicts) {
      if (conflict.conflictingRecordIds.some(rid => removedIds.has(rid))) {
        const nextIds = [...new Set(
          conflict.conflictingRecordIds.map(rid => (removedIds.has(rid) ? targetRecordId : rid)),
        )];
        await db.memoryConflicts.update(conflict.id, {
          conflictingRecordIds: nextIds,
        });
      }
    }
  }

  async mergePlotThreads(
    projectId: ID,
    keepThreadId: ID,
    duplicateThreadIds: ID[],
    options?: {
      status?: PlotThread['status'];
      payoffAt?: StoryTime;
      descriptionAppend?: string;
    },
  ): Promise<PlotThread> {
    const dupIds = [...new Set(duplicateThreadIds)].filter(dupId => dupId !== keepThreadId);
    return db.transaction(
      'rw',
      [db.plotThreads, db.memorySources, db.memoryProposals, db.memoryConflicts],
      async () => {
        const keep = await db.plotThreads.get(keepThreadId);
        if (!keep || keep.projectId !== projectId) {
          throw new Error('保留的目标伏笔不存在或属于其他作品');
        }
        const duplicates = dupIds.length ? await db.plotThreads.bulkGet(dupIds) : [];
        if (duplicates.some(row => !row || row.projectId !== projectId)) {
          throw new Error('待合并的重复伏笔不存在或属于其他作品');
        }
        const validDups = duplicates as PlotThread[];
        const mergedSourceIds = new Set(keep.sourceIds);
        const mergedPayoffSourceIds = new Set(keep.payoffSourceIds);
        let nextStatus = options?.status ?? keep.status;
        let nextPayoffAt = options?.payoffAt ?? keep.payoffAt;

        for (const dup of validDups) {
          dup.sourceIds.forEach(sid => mergedSourceIds.add(sid));
          dup.payoffSourceIds.forEach(sid => mergedPayoffSourceIds.add(sid));
          if (!options?.status && dup.status === 'resolved') nextStatus = 'resolved';
          if (!nextPayoffAt && dup.payoffAt) nextPayoffAt = dup.payoffAt;
        }

        if (validDups.length) {
          const allSources = await db.memorySources.where('projectId').equals(projectId).toArray();
          const dupIdSet = new Set(validDups.map(d => d.id));
          const now = Date.now();
          for (const source of allSources) {
            if (source.recordType === 'plot_thread' && dupIdSet.has(source.recordId)) {
              await db.memorySources.update(source.id, { recordId: keep.id, updatedAt: now });
            }
          }
          await this.rebindMergedRecordReferencesInTx(projectId, dupIdSet, keep.id, now);
          await db.plotThreads.bulkDelete(validDups.map(d => d.id));
        }

      const appendText = options?.descriptionAppend?.trim();
      const nextDescription = appendText && !keep.description.includes(appendText)
        ? (keep.description ? `${keep.description}\n${appendText}` : appendText)
        : keep.description;
      const updated: PlotThread = {
        ...keep,
        status: nextStatus,
        description: nextDescription,
        sourceIds: [...mergedSourceIds],
        payoffSourceIds: [...mergedPayoffSourceIds],
        updatedAt: Date.now(),
      };
      if (nextStatus !== keep.status) delete updated.milestone;
      if (nextStatus === 'resolved' && nextPayoffAt) {
        updated.payoffAt = nextPayoffAt;
      } else if (nextStatus === 'open' || nextStatus === 'developing') {
        delete updated.payoffAt;
      }
      await db.plotThreads.put(updated);
      return updated;
    });
  }

  private async consolidateDirectionRelationshipsInTx(
    projectId: ID,
    rels: Relationship[],
    chapterOrderById: Map<ID, number>,
    sourcesByRelId: Map<ID, MemorySource[]>,
    eventsByRelId: Map<ID, RelationshipEvent[]>,
    now: number,
  ): Promise<{ removedRelationships: number; createdEvents: number; primaryId: ID }> {
    const minChapterForRel = (relId: ID): number | undefined => {
      let minCh: number | undefined;
      for (const source of sourcesByRelId.get(relId) ?? []) {
        const num = chapterOrderById.get(source.chapterId);
        if (num !== undefined && (minCh === undefined || num < minCh)) minCh = num;
      }
      return minCh;
    };

    const sorted = [...rels].sort((a, b) => {
      const aCh = minChapterForRel(a.id) ?? Number.MAX_SAFE_INTEGER;
      const bCh = minChapterForRel(b.id) ?? Number.MAX_SAFE_INTEGER;
      if (aCh !== bCh) return aCh - bCh;
      return a.createdAt - b.createdAt;
    });

    const primary = sorted[sorted.length - 1];
    const duplicates = sorted.slice(0, -1);
    let createdEvents = 0;

    // 把旧重复关系已有的 RelationshipEvent 改挂到主关系
    for (const dup of duplicates) {
      for (const ev of eventsByRelId.get(dup.id) ?? []) {
        await db.relationshipEvents.update(ev.id, { relationshipId: primary.id, updatedAt: now });
      }
    }

    // 为缺少事件节点的历史阶段关系补齐 RelationshipEvent 时间线节点
    let previousState: Record<string, unknown> | undefined;
    for (const rel of sorted) {
      const existingEvents = eventsByRelId.get(rel.id) ?? [];
      if (existingEvents.length > 0) {
        const lastEv = existingEvents[existingEvents.length - 1];
        previousState = lastEv.afterState;
        continue;
      }
      const sources = sourcesByRelId.get(rel.id) ?? [];
      const chapterNum = minChapterForRel(rel.id) ?? 1;
      const label = minChapterForRel(rel.id) !== undefined ? `第${chapterNum}章` : '归并阶段';
      const storyTime: StoryTime = { timelineId: 'main', order: chapterNum, label };
      const afterState: Record<string, unknown> = {
        relationType: rel.relationType,
        ...(rel.currentStage !== undefined ? { currentStage: rel.currentStage } : {}),
        ...(rel.strength !== undefined ? { strength: rel.strength } : {}),
        currentStatus: rel.currentStatus,
      };
      const eventRow: RelationshipEvent = {
        id: id('relationship_event'),
        projectId,
        relationshipId: primary.id,
        storyTime,
        ...(previousState ? { beforeState: previousState } : {}),
        afterState,
        sourceIds: sources.map(s => s.id),
        timelineId: storyTime.timelineId,
        storyOrder: storyTime.order,
        storyLabel: label,
        createdAt: now,
        updatedAt: now,
      };
      await db.relationshipEvents.put(eventRow);
      createdEvents += 1;
      previousState = afterState;
    }

    for (const dup of duplicates) {
      for (const source of sourcesByRelId.get(dup.id) ?? []) {
        await db.memorySources.update(source.id, { recordId: primary.id, updatedAt: now });
      }
    }
    if (duplicates.length) {
      await this.rebindMergedRecordReferencesInTx(
        projectId,
        new Set(duplicates.map(d => d.id)),
        primary.id,
        now,
      );
    }
    await db.relationships.bulkDelete(duplicates.map(d => d.id));
    await db.relationships.update(primary.id, { updatedAt: now });

    return { removedRelationships: duplicates.length, createdEvents, primaryId: primary.id };
  }

  async consolidatePairRelationships(
    projectId: ID,
    fromEntityId: ID,
    toEntityId: ID,
  ): Promise<{ removedRelationships: number; createdEvents: number; primaryId?: ID }> {
    return db.transaction(
      'rw',
      [db.relationships, db.relationshipEvents, db.memorySources, db.chapters, db.memoryProposals, db.memoryConflicts],
      async () => {
        const [allRels, allEvents, allSources, chapters] = await Promise.all([
          db.relationships.where('projectId').equals(projectId).toArray(),
          db.relationshipEvents.where('projectId').equals(projectId).toArray(),
          db.memorySources.where('projectId').equals(projectId).toArray(),
          db.chapters.where('projectId').equals(projectId).toArray(),
        ]);
        const target = allRels.filter(r => r.fromEntityId === fromEntityId && r.toEntityId === toEntityId);
        if (target.length < 2) return { removedRelationships: 0, createdEvents: 0, primaryId: target[0]?.id };
        const chapterOrderById = new Map(chapters.map(c => [c.id, c.viewNumber ?? (c.order + 1)]));
        const sourcesByRelId = new Map<ID, MemorySource[]>();
        for (const s of allSources) {
          if (s.recordType === 'relationship') {
            sourcesByRelId.set(s.recordId, [...(sourcesByRelId.get(s.recordId) ?? []), s]);
          }
        }
        const eventsByRelId = new Map<ID, RelationshipEvent[]>();
        for (const ev of allEvents) {
          eventsByRelId.set(ev.relationshipId, [...(eventsByRelId.get(ev.relationshipId) ?? []), ev]);
        }
        return this.consolidateDirectionRelationshipsInTx(
          projectId,
          target,
          chapterOrderById,
          sourcesByRelId,
          eventsByRelId,
          Date.now(),
        );
      },
    );
  }

  async consolidateAllDuplicateRelationships(
    projectId: ID,
  ): Promise<{ consolidatedPairs: number; removedRelationships: number; createdEvents: number }> {
    return db.transaction(
      'rw',
      [db.relationships, db.relationshipEvents, db.memorySources, db.chapters, db.memoryProposals, db.memoryConflicts],
      async () => {
        const [allRels, allEvents, allSources, chapters] = await Promise.all([
          db.relationships.where('projectId').equals(projectId).toArray(),
          db.relationshipEvents.where('projectId').equals(projectId).toArray(),
          db.memorySources.where('projectId').equals(projectId).toArray(),
          db.chapters.where('projectId').equals(projectId).toArray(),
        ]);
        const byDirection = new Map<string, Relationship[]>();
        for (const rel of allRels) {
          const key = `${rel.fromEntityId}::${rel.toEntityId}`;
          byDirection.set(key, [...(byDirection.get(key) ?? []), rel]);
        }
        const chapterOrderById = new Map(chapters.map(c => [c.id, c.viewNumber ?? (c.order + 1)]));
        const sourcesByRelId = new Map<ID, MemorySource[]>();
        for (const s of allSources) {
          if (s.recordType === 'relationship') {
            sourcesByRelId.set(s.recordId, [...(sourcesByRelId.get(s.recordId) ?? []), s]);
          }
        }
        const eventsByRelId = new Map<ID, RelationshipEvent[]>();
        for (const ev of allEvents) {
          eventsByRelId.set(ev.relationshipId, [...(eventsByRelId.get(ev.relationshipId) ?? []), ev]);
        }
        const now = Date.now();
        let consolidatedPairs = 0;
        let removedRelationships = 0;
        let createdEvents = 0;
        for (const group of byDirection.values()) {
          if (group.length < 2) continue;
          const res = await this.consolidateDirectionRelationshipsInTx(
            projectId,
            group,
            chapterOrderById,
            sourcesByRelId,
            eventsByRelId,
            now,
          );
          consolidatedPairs += 1;
          removedRelationships += res.removedRelationships;
          createdEvents += res.createdEvents;
        }
        return { consolidatedPairs, removedRelationships, createdEvents };
      },
    );
  }

  async repairMergedProposalReferences(projectId?: ID): Promise<{
    repairedProposals: number;
    repairedConflicts: number;
  }> {
    return db.transaction(
      'rw',
      [
        db.canonFacts,
        db.storyEvents,
        db.characterStates,
        db.characterKnowledge,
        db.relationships,
        db.relationshipEvents,
        db.plotThreads,
        db.memorySources,
        db.memoryProposals,
        db.memoryConflicts,
      ],
      async () => {
        const targetProjectIds = projectId
          ? [projectId]
          : [...new Set([
              ...(await db.memoryProposals.toArray()).map(row => row.projectId),
              ...(await db.memoryConflicts.toArray()).map(row => row.projectId),
            ])];

        let repairedProposals = 0;
        let repairedConflicts = 0;
        const now = Date.now();

        for (const pid of targetProjectIds) {
          const [facts, events, states, knowledge, rels, relEvents, threads, sources, proposals, conflicts] = await Promise.all([
            db.canonFacts.where('projectId').equals(pid).toArray(),
            db.storyEvents.where('projectId').equals(pid).toArray(),
            db.characterStates.where('projectId').equals(pid).toArray(),
            db.characterKnowledge.where('projectId').equals(pid).toArray(),
            db.relationships.where('projectId').equals(pid).toArray(),
            db.relationshipEvents.where('projectId').equals(pid).toArray(),
            db.plotThreads.where('projectId').equals(pid).toArray(),
            db.memorySources.where('projectId').equals(pid).toArray(),
            db.memoryProposals.where('projectId').equals(pid).toArray(),
            db.memoryConflicts.where('projectId').equals(pid).toArray(),
          ]);

          const knownRecordIds = new Set<ID>([
            ...facts.map(r => r.id),
            ...events.map(r => r.id),
            ...states.map(r => r.id),
            ...knowledge.map(r => r.id),
            ...rels.map(r => r.id),
            ...relEvents.map(r => r.id),
            ...threads.map(r => r.id),
            ...proposals.map(r => r.id),
          ]);
          const sourceById = new Map(sources.map(s => [s.id, s]));

          for (const proposal of proposals) {
            if (!proposal.acceptedRecordId || knownRecordIds.has(proposal.acceptedRecordId)) continue;
            const reboundTarget = proposal.sourceIds
              .map(sid => sourceById.get(sid))
              .find(src => src && src.recordType === proposal.proposedRecordType && knownRecordIds.has(src.recordId))
              ?.recordId;

            if (reboundTarget) {
              await db.memoryProposals.update(proposal.id, {
                acceptedRecordId: reboundTarget,
                updatedAt: now,
              });
            } else {
              const cleanedProposal = { ...proposal, updatedAt: now };
              delete cleanedProposal.acceptedRecordId;
              await db.memoryProposals.put(cleanedProposal);
            }
            repairedProposals += 1;
          }

          for (const conflict of conflicts) {
            const validIds = conflict.conflictingRecordIds.filter(rid => knownRecordIds.has(rid));
            if (validIds.length === conflict.conflictingRecordIds.length) continue;
            await db.memoryConflicts.update(conflict.id, {
              conflictingRecordIds: validIds,
            });
            repairedConflicts += 1;
          }
        }

        return { repairedProposals, repairedConflicts };
      },
    );
  }

  async repairAnomalousStoryOrders(projectId: ID): Promise<{
    updatedStates: number;
    updatedEvents: number;
    updatedFacts: number;
    updatedKnowledge: number;
    updatedThreads: number;
    totalUpdated: number;
  }> {
    return db.transaction(
      'rw',
      [
        db.chapters,
        db.memorySources,
        db.characterStates,
        db.storyEvents,
        db.canonFacts,
        db.characterKnowledge,
        db.plotThreads,
      ],
      async () => {
        const [chapters, sources, states, events, facts, knowledge, threads] = await Promise.all([
          db.chapters.where('projectId').equals(projectId).toArray(),
          db.memorySources.where('projectId').equals(projectId).toArray(),
          db.characterStates.where('projectId').equals(projectId).toArray(),
          db.storyEvents.where('projectId').equals(projectId).toArray(),
          db.canonFacts.where('projectId').equals(projectId).toArray(),
          db.characterKnowledge.where('projectId').equals(projectId).toArray(),
          db.plotThreads.where('projectId').equals(projectId).toArray(),
        ]);

        const chapterOrderById = new Map(chapters.map(c => [c.id, c.viewNumber ?? (c.order + 1)]));
        const sourcesById = new Map(sources.map(s => [s.id, s]));
        const sourcesByRecordId = new Map<ID, MemorySource[]>();
        for (const src of sources) {
          const list = sourcesByRecordId.get(src.recordId);
          if (list) list.push(src);
          else sourcesByRecordId.set(src.recordId, [src]);
        }

        const resolveChapterRange = (recordId: ID, explicitIds?: ID[]): { min?: number; max?: number } => {
          const seen = new Set<ID>();
          let min: number | undefined;
          let max: number | undefined;
          const inspect = (src: MemorySource) => {
            if (seen.has(src.id)) return;
            seen.add(src.id);
            const chNum = chapterOrderById.get(src.chapterId);
            if (chNum === undefined) return;
            if (min === undefined || chNum < min) min = chNum;
            if (max === undefined || chNum > max) max = chNum;
          };
          for (const src of sourcesByRecordId.get(recordId) ?? []) inspect(src);
          for (const sid of explicitIds ?? []) {
            const src = sourcesById.get(sid);
            if (src) inspect(src);
          }
          return { min, max };
        };

        const now = Date.now();
        const dirtyStates: CharacterState[] = [];
        for (const row of states) {
          const { min, max } = resolveChapterRange(row.id, row.sourceIds);
          if (min === undefined) continue;
          const timelineId = row.storyTime.timelineId.trim() || 'main';
          const { order, normalized } = normalizeStoryOrder(row.storyTime.order, {
            timelineId,
            sourceChapterNumber: min,
            maxSourceChapterNumber: max,
          });
          if (!normalized) continue;
          dirtyStates.push({
            ...row,
            storyTime: { ...row.storyTime, timelineId, order },
            timelineId,
            storyOrder: order,
            updatedAt: now,
          });
        }

        const dirtyEvents: StoryEvent[] = [];
        for (const row of events) {
          const { min, max } = resolveChapterRange(row.id, row.sourceIds);
          if (min === undefined) continue;
          const timelineId = row.storyTime.timelineId.trim() || 'main';
          const { order, normalized } = normalizeStoryOrder(row.storyTime.order, {
            timelineId,
            sourceChapterNumber: min,
            maxSourceChapterNumber: max,
          });
          if (!normalized) continue;
          dirtyEvents.push({
            ...row,
            storyTime: { ...row.storyTime, timelineId, order },
            timelineId,
            storyOrder: order,
            updatedAt: now,
          });
        }

        const dirtyFacts: CanonFact[] = [];
        for (const row of facts) {
          if (!row.validFrom) continue;
          const { min, max } = resolveChapterRange(row.id, row.sourceIds);
          if (min === undefined) continue;
          const timelineId = row.validFrom.timelineId.trim() || 'main';
          const { order, normalized } = normalizeStoryOrder(row.validFrom.order, {
            timelineId,
            sourceChapterNumber: min,
            maxSourceChapterNumber: max,
          });
          if (!normalized) continue;
          dirtyFacts.push({
            ...row,
            validFrom: { ...row.validFrom, timelineId, order },
            updatedAt: now,
          });
        }

        const dirtyKnowledge: CharacterKnowledge[] = [];
        for (const row of knowledge) {
          if (!row.acquiredAtStoryTime) continue;
          const { min, max } = resolveChapterRange(row.id, row.sourceIds);
          if (min === undefined) continue;
          const timelineId = row.acquiredAtStoryTime.timelineId.trim() || 'main';
          const { order, normalized } = normalizeStoryOrder(row.acquiredAtStoryTime.order, {
            timelineId,
            sourceChapterNumber: min,
            maxSourceChapterNumber: max,
          });
          if (!normalized) continue;
          dirtyKnowledge.push({
            ...row,
            acquiredAtStoryTime: { ...row.acquiredAtStoryTime, timelineId, order },
            timelineId,
            storyOrder: order,
            updatedAt: now,
          });
        }

        const dirtyThreads: PlotThread[] = [];
        for (const row of threads) {
          let changed = false;
          let nextIntroduced = row.introducedAt;
          let nextPayoff = row.payoffAt;
          const introRange = resolveChapterRange(row.id, row.sourceIds);
          if (introRange.min !== undefined) {
            const timelineId = row.introducedAt.timelineId.trim() || 'main';
            const res = normalizeStoryOrder(row.introducedAt.order, {
              timelineId,
              sourceChapterNumber: introRange.min,
              maxSourceChapterNumber: introRange.max,
            });
            if (res.normalized) {
              nextIntroduced = { ...row.introducedAt, timelineId, order: res.order };
              changed = true;
            }
          }
          if (row.payoffAt) {
            const payRange = resolveChapterRange(`${row.id}:payoff`, row.payoffSourceIds);
            if (payRange.min !== undefined) {
              const timelineId = row.payoffAt.timelineId.trim() || 'main';
              const res = normalizeStoryOrder(row.payoffAt.order, {
                timelineId,
                sourceChapterNumber: payRange.min,
                maxSourceChapterNumber: payRange.max,
              });
              if (res.normalized) {
                nextPayoff = { ...row.payoffAt, timelineId, order: res.order };
                changed = true;
              }
            }
          }
          if (changed) {
            dirtyThreads.push({
              ...row,
              introducedAt: nextIntroduced,
              ...(nextPayoff ? { payoffAt: nextPayoff } : {}),
              updatedAt: now,
            });
          }
        }

        if (dirtyStates.length) await db.characterStates.bulkPut(dirtyStates);
        if (dirtyEvents.length) await db.storyEvents.bulkPut(dirtyEvents);
        if (dirtyFacts.length) await db.canonFacts.bulkPut(dirtyFacts);
        if (dirtyKnowledge.length) await db.characterKnowledge.bulkPut(dirtyKnowledge);
        if (dirtyThreads.length) await db.plotThreads.bulkPut(dirtyThreads);

        const totalUpdated = dirtyStates.length
          + dirtyEvents.length
          + dirtyFacts.length
          + dirtyKnowledge.length
          + dirtyThreads.length;
        return {
          updatedStates: dirtyStates.length,
          updatedEvents: dirtyEvents.length,
          updatedFacts: dirtyFacts.length,
          updatedKnowledge: dirtyKnowledge.length,
          updatedThreads: dirtyThreads.length,
          totalUpdated,
        };
      },
    );
  }

  async listEntities(projectId: ID): Promise<StoryEntity[]> {
    return db.entities.where('projectId').equals(projectId).toArray();
  }

  async listDocumentVersions(projectId: ID): Promise<DocumentVersion[]> {
    return db.documentVersions.where('projectId').equals(projectId).reverse().sortBy('createdAt');
  }

  async listProposals(projectId: ID): Promise<MemoryProposal[]> {
    return db.memoryProposals.where('projectId').equals(projectId).reverse().sortBy('createdAt');
  }

  async getSnapshot(projectId: ID): Promise<MemoryCenterSnapshot> {
    const [entities, facts, events, states, knowledge, relationships, relationshipEvents, threads, proposals, conflicts, sources] = await Promise.all([
      db.entities.where('projectId').equals(projectId).toArray(),
      db.canonFacts.where('projectId').equals(projectId).toArray(),
      db.storyEvents.where('projectId').equals(projectId).toArray(),
      db.characterStates.where('projectId').equals(projectId).toArray(),
      db.characterKnowledge.where('projectId').equals(projectId).toArray(),
      db.relationships.where('projectId').equals(projectId).toArray(),
      db.relationshipEvents.where('projectId').equals(projectId).toArray(),
      db.plotThreads.where('projectId').equals(projectId).toArray(),
      db.memoryProposals.where('projectId').equals(projectId).reverse().sortBy('createdAt'),
      db.memoryConflicts.where('projectId').equals(projectId).toArray(),
      db.memorySources.where('projectId').equals(projectId).toArray(),
    ]);
    return { entities, facts, events, states, knowledge, relationships, relationshipEvents, threads, proposals, conflicts, sources };
  }
}

export const memoryService = new MemoryService();
