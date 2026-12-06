import { z } from 'zod';
import { db } from '../database/db';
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

export interface MemoryCenterSnapshot {
  entities: StoryEntity[];
  facts: CanonFact[];
  events: StoryEvent[];
  states: CharacterState[];
  knowledge: CharacterKnowledge[];
  relationships: Relationship[];
  threads: PlotThread[];
  proposals: MemoryProposal[];
  conflicts: MemoryConflict[];
  sources: MemorySource[];
}

export function splitParagraphs(content: string): DerivedParagraph[] {
  const paragraphs: DerivedParagraph[] = [];
  const linePattern = /[^\r\n]+/g;
  for (const match of content.matchAll(linePattern)) {
    const start = match.index ?? 0;
    const text = match[0];
    paragraphs.push({ index: paragraphs.length, start, end: start + text.length, text });
  }
  return paragraphs;
}

export async function sha256(value: string): Promise<string> {
  const bytes = new TextEncoder().encode(value);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('');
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

  private async validateProposalSources(proposal: MemoryProposal): Promise<void> {
    if (!proposal.sourceIds.length) throw new Error('提案没有有效来源');
    const sources = await db.memorySources.bulkGet(proposal.sourceIds);
    if (sources.some(source => !source || source.projectId !== proposal.projectId || source.recordId !== proposal.id)) {
      throw new Error('提案来源不存在、跨作品或已被其他记录占用');
    }
    const validations = await Promise.all(sources.map(source => this.validateEvidence(proposal.projectId, source!.anchor)));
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

  async validateEvidence(projectId: ID, anchorInput: SourceAnchor): Promise<EvidenceValidation> {
    const parsed = sourceAnchorSchema.safeParse(anchorInput);
    if (!parsed.success) {
      return { valid: false, reason: parsed.error.issues.map(issue => issue.message).join('；'), anchor: anchorInput };
    }
    const anchor = parsed.data;
    const version = await db.documentVersions.get(anchor.documentVersionId);
    if (!version || version.projectId !== projectId) {
      return { valid: false, reason: '来源版本不存在或属于其他作品', anchor };
    }
    if (version.chapterId !== anchor.chapterId || version.sceneId !== anchor.sceneId) {
      return { valid: false, reason: '来源的章节或场景与版本不匹配', anchor };
    }
    if (await sha256(version.content) !== version.contentHash.toLowerCase()) {
      return { valid: false, reason: '来源版本正文哈希不匹配，版本可能已被修改', anchor };
    }
    const actual = version.content.slice(anchor.startOffset, anchor.endOffset);
    if (actual !== anchor.quote) {
      return { valid: false, reason: 'quote 与版本正文指定偏移不匹配', anchor };
    }
    if (await sha256(anchor.quote) !== anchor.quoteHash.toLowerCase()) {
      return { valid: false, reason: 'quoteHash 与 quote 不匹配', anchor };
    }
    const paragraph = splitParagraphs(version.content)[anchor.paragraphIndex];
    if (!paragraph || anchor.startOffset < paragraph.start || anchor.endOffset > paragraph.end) {
      return { valid: false, reason: 'paragraphIndex 与正文偏移不匹配', anchor };
    }
    return { valid: true, anchor };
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
    await db.transaction('rw', db.memorySources, db.memoryConflicts, db.memoryProposals, async () => {
      await db.memorySources.bulkPut(sourceRows);
      if (conflicts.length) await db.memoryConflicts.bulkPut(conflicts);
      await db.memoryProposals.put(proposal);
    });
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

  async reviewProposal(proposalId: ID, input: ProposalReviewInput): Promise<MemoryProposal> {
    const before = await db.memoryProposals.get(proposalId);
    if (!before) throw new Error('记忆提案不存在');
    if (input.action !== 'reject') await this.validateProposalSources(before);
    return db.transaction(
      'rw',
      [db.memoryProposals, db.memorySources, db.memoryConflicts, db.aiCandidates,
        db.canonFacts, db.storyEvents, db.characterStates, db.characterKnowledge,
        db.relationships, db.relationshipEvents, db.plotThreads, db.entities,
        db.documentVersions, db.chapters, db.scenes],
      async () => {
        const proposal = await db.memoryProposals.get(proposalId);
        if (!proposal) throw new Error('记忆提案不存在');
        return this.reviewInTransaction(proposal, input);
      },
    );
  }

  async bulkAcceptLowRisk(projectId: ID, proposalIds: ID[]): Promise<MemoryProposal[]> {
    const uniqueIds = [...new Set(proposalIds)];
    const before = await db.memoryProposals.bulkGet(uniqueIds);
    if (before.some(proposal => !proposal || proposal.projectId !== projectId)) {
      throw new Error('批量审核包含不存在或属于其他作品的提案');
    }
    await Promise.all((before as MemoryProposal[]).map(proposal => this.validateProposalSources(proposal)));
    return db.transaction(
      'rw',
      [db.memoryProposals, db.memorySources, db.memoryConflicts, db.aiCandidates,
        db.canonFacts, db.storyEvents, db.characterStates, db.characterKnowledge,
        db.relationships, db.relationshipEvents, db.plotThreads, db.entities,
        db.documentVersions, db.chapters, db.scenes],
      async () => {
        const proposals = await db.memoryProposals.bulkGet(uniqueIds);
        if (proposals.some(proposal => !proposal || proposal.projectId !== projectId)) {
          throw new Error('批量审核包含不存在或属于其他作品的提案');
        }
        const rows = proposals as MemoryProposal[];
        if (rows.some(proposal => proposal.status !== 'pending' || proposal.risk !== 'low')) {
          throw new Error('批量接受仅限待审核的低风险提案');
        }
        const reviewed: MemoryProposal[] = [];
        for (const proposal of rows) reviewed.push(await this.reviewInTransaction(proposal, { action: 'accept' }));
        return reviewed;
      },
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

  private async reviewInTransaction(proposal: MemoryProposal, input: ProposalReviewInput): Promise<MemoryProposal> {
    if (proposal.status !== 'pending') throw new Error('只有待审核提案可以处理');
    const now = Date.now();
    if (input.action === 'reject') {
      const rejected = { ...proposal, status: 'rejected' as const, reviewNote: input.note, reviewedAt: now, updatedAt: now };
      await db.memoryProposals.put(rejected);
      await this.refreshCandidateStatus(proposal.candidateId);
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
    const recordId = id(proposal.proposedRecordType);
    const record = this.buildConfirmedRecord(reviewedProposal, recordId, parsed, now);
    await this.putConfirmedRecord(proposal.proposedRecordType, record);
    await db.memorySources.where('id').anyOf(proposal.sourceIds).modify({
      recordId,
      recordType: proposal.proposedRecordType,
      updatedAt: now,
    });
    const reviewed = {
      ...reviewedProposal,
      proposedPayload: parsed,
      status: input.action === 'edit' ? 'edited' as const : 'accepted' as const,
      acceptedRecordId: recordId,
      reviewNote: input.note,
      reviewedAt: now,
      updatedAt: now,
    };
    await db.memoryProposals.put(reviewed);
    await this.refreshCandidateStatus(proposal.candidateId);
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
      const relationship: Relationship & { provenance: { kind: 'author_note'; entityId: ID } } = {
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
    const [entities, facts, events, states, knowledge, relationships, threads, proposals, conflicts, sources] = await Promise.all([
      db.entities.where('projectId').equals(projectId).toArray(),
      db.canonFacts.where('projectId').equals(projectId).toArray(),
      db.storyEvents.where('projectId').equals(projectId).toArray(),
      db.characterStates.where('projectId').equals(projectId).toArray(),
      db.characterKnowledge.where('projectId').equals(projectId).toArray(),
      db.relationships.where('projectId').equals(projectId).toArray(),
      db.plotThreads.where('projectId').equals(projectId).toArray(),
      db.memoryProposals.where('projectId').equals(projectId).reverse().sortBy('createdAt'),
      db.memoryConflicts.where('projectId').equals(projectId).toArray(),
      db.memorySources.where('projectId').equals(projectId).toArray(),
    ]);
    return { entities, facts, events, states, knowledge, relationships, threads, proposals, conflicts, sources };
  }
}

export const memoryService = new MemoryService();
