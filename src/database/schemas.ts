import { z } from 'zod';

const id = z.string().min(1);
const timestamp = z.number().int().nonnegative();
const timestamps = { createdAt: timestamp, updatedAt: timestamp };
const storyTimeSchema = z.object({
  timelineId: z.string().min(1),
  order: z.number().int(),
  label: z.string().optional(),
  absolute: z.string().optional(),
}).strict();
const flatStoryTime = {
  timelineId: z.string().min(1),
  storyOrder: z.number().int(),
  storyLabel: z.string().optional(),
  storyAbsolute: z.string().optional(),
};

const worldSchema = z.object({
  overview: z.string(), geography: z.string(), organizations: z.string(),
  magicSystem: z.string(), constraints: z.string(), era: z.string(), notes: z.string(),
}).strict();

const webSerialSchema = z.object({
  episodeTargetLength: z.number().int().min(300).max(50000).optional(),
  rollingCount: z.number().int().min(1).max(30).optional(),
  finaleUnlocked: z.boolean().optional(),
}).strict();

const planningSchema = z.object({
  glossary: z.array(z.object({
    source: z.string().trim().min(1), japanese: z.string().trim().min(1), reading: z.string(), aliases: z.array(z.string()),
    category: z.enum(['person', 'place', 'other']), locked: z.boolean(), fromChapter: z.number().int().positive(),
  }).strict()).optional(),
  writingSamples: z.object({ zh: z.string().max(2000).optional(), ja: z.string().max(2000).optional() }).strict().optional(),
  subversionOps: z.array(z.string().trim().min(1).max(300)).max(50).optional(),
  customSubversionOps: z.array(z.string().trim().min(1).max(300)).max(50).optional(),
  storyOutline: z.string(), theme: z.string(), emotionCurve: z.string(),
  foreshadowing: z.string(), targetLength: z.string(),
  targetChapterCount: z.number().int().nonnegative().optional(),
  writingMode: z.enum(['bunko', 'web']).optional(),
  collaborationMode: z.enum(['editor', 'coauthor', 'smart']).optional(),
  chapterTargetLength: z.number().int().min(300).max(100000).optional(),
  webSerial: webSerialSchema.optional(),
}).strict();

const statisticsSchema = z.object({
  volumeCount: z.number().int().nonnegative(),
  chapterCount: z.number().int().nonnegative(),
  sceneCount: z.number().int().nonnegative(),
  characterCount: z.number().int().nonnegative(),
  wordCount: z.number().int().nonnegative(),
  completedChapterCount: z.number().int().nonnegative(),
}).strict();

export const projectRecordSchema = z.object({
  id, schemaVersion: z.number().int().positive(), title: z.string(), genre: z.string(),
  lang: z.enum(['zh', 'ja']), summary: z.string(), planning: planningSchema, world: worldSchema,
  metadata: z.object({
    appVersion: z.string().optional(), lastOpenedAt: timestamp.optional(), lastExportedAt: timestamp.optional(),
  }).strict(),
  statistics: statisticsSchema,
  aggregateHash: z.string().regex(/^[a-f0-9]{64}$/),
  deletedAt: timestamp.optional(),
  ...timestamps,
}).strict();

export const volumeRecordSchema = z.object({
  id, projectId: id, order: z.number().int().nonnegative(), viewNumber: z.number().int().positive().optional(),
  title: z.string(), outline: z.string(), outlineStale: z.boolean(),
  targetChapterCount: z.number().int().nonnegative(), ...timestamps,
}).strict();

export const chapterRecordSchema = z.object({
  id, projectId: id, volumeId: id, order: z.number().int().nonnegative(),
  viewNumber: z.number().int().positive().optional(), title: z.string(), summary: z.string(),
  outlineStale: z.boolean(), content: z.string(), contentHash: z.string().regex(/^[a-f0-9]{64}$/),
  wordCount: z.number().int().nonnegative(), status: z.enum(['planned', 'draft', 'complete']),
  currentVersionId: id.optional(), ...timestamps,
}).strict();

export const sceneRecordSchema = z.object({
  id, projectId: id, chapterId: id, order: z.number().int().nonnegative(), title: z.string(),
  location: z.string(), time: z.string(), pov: z.string(), characters: z.string(), events: z.string(),
  emotion: z.string(), keyDialogue: z.string(), foreshadowing: z.string(),
  objective: z.string().optional(), conflict: z.string().optional(), turn: z.string().optional(),
  outcome: z.string().optional(), povEntityId: id.optional(), participantEntityIds: z.array(id).optional(),
  locationEntityId: id.optional(), timelineId: z.string().optional(), storyOrder: z.number().int().optional(),
  targetLength: z.number().int().positive().max(50000).optional(), drafted: z.boolean().optional(),
  ...timestamps,
}).strict();

const relationNoteSchema = z.object({ name: z.string(), type: z.string(), feeling: z.string() }).strict();
const characterVersionSchema = z.object({
  id, label: z.string(), appearance: z.string(), personality: z.string(), speech: z.string(),
}).strict();
const voiceFields = z.object({
  archetype: z.object({ id, voiceId: id, revision: z.number().int().positive() }).optional(),
  lockedTraits: z.array(z.enum(['personalityKeywords', 'publicFace', 'privateFace', 'goal', 'weaknesses', 'arc', 'habits', 'speech'])).optional(),
  voice: z.object({
    enabled: z.boolean(), pronoun: z.string(), register: z.enum(['casual', 'polite', 'adaptive']),
    style: z.string(), phrase: z.string(), trigger: z.string(), frequency: z.enum(['off', 'rare', 'occasional']),
  }).optional(),
  addressRules: z.array(z.object({
    targetId: id, timelineId: id, from: z.number().int(), address: z.string().trim().min(1),
    occasion: z.enum(['general', 'public', 'private']).optional(),
  })).optional(),
});

const characterProfileSchema = z.object({
  name: z.string(), role: z.enum(['主角', '女主', '反派', '配角', '其他']),
  age: z.string(), gender: z.string(), height: z.string(), build: z.string(), affiliation: z.string(),
  hairStyle: z.string(), hairColor: z.string(), eyeColor: z.string(), eyeShape: z.string(),
  skin: z.string(), outfit: z.string(), accessories: z.string(), personalityKeywords: z.string(),
  publicFace: z.string(), privateFace: z.string(), strengths: z.string(), weaknesses: z.string(),
  speech: z.string(), trauma: z.string(), motivation: z.string(), goal: z.string(), arc: z.string(),
  habits: z.string(), likes: z.string(), dislikes: z.string(), relations: z.array(relationNoteSchema),
  versions: z.array(characterVersionSchema), notes: z.string(),
}).passthrough();

export const storyEntitySchema = z.object({
  id, projectId: id,
  type: z.enum(['character', 'location', 'organization', 'item', 'concept', 'creature']),
  canonicalName: z.string(), aliases: z.array(z.string()),
  profile: z.union([characterProfileSchema, z.record(z.string(), z.unknown())]).optional(),
  ...timestamps,
}).strict().refine(row => row.type !== 'character' || !row.profile || voiceFields.safeParse(row.profile).success,
  '角色的原型、锁定字段或称呼配置无效');

export const documentVersionSchema = z.object({
  id, projectId: id, chapterId: id, sceneId: id.optional(), revision: z.number().int().positive(),
  content: z.string(), contentHash: z.string().regex(/^[a-f0-9]{64}$/),
  wordCount: z.number().int().nonnegative(),
  reason: z.enum(['manual_snapshot', 'auto_checkpoint', 'before_ai_rewrite', 'accepted_ai_draft', 'restore', 'import']),
  note: z.string().optional(), parentVersionId: id.optional(), createdAt: timestamp,
  createdBy: z.enum(['user', 'system', 'ai']), sourceCandidateId: id.optional(),
  chapterTitle: z.string().optional(), volumeId: id.optional(), chapterOrder: z.number().int().nonnegative().optional(),
  volumeTitle: z.string().optional(), volumeOrder: z.number().int().nonnegative().optional(),
  volumeTargetChapterCount: z.number().int().nonnegative().optional(),
}).strict();

export const canonFactSchema = z.object({
  id, projectId: id, subjectEntityId: id, predicate: z.string().min(1), objectValue: z.string(),
  objectEntityId: id.optional(), status: z.enum(['proposed', 'confirmed', 'rejected', 'superseded']),
  importance: z.enum(['low', 'normal', 'high', 'critical']), validFrom: storyTimeSchema.optional(),
  validUntil: storyTimeSchema.optional(), sourceIds: z.array(id), supersedesFactId: id.optional(),
  notes: z.string().optional(), ...timestamps,
}).strict();

export const storyEventSchema = z.object({
  id, projectId: id, title: z.string(), summary: z.string(), storyTime: storyTimeSchema,
  participantEntityIds: z.array(id), locationEntityId: id.optional(), eventType: z.string().optional(),
  status: z.enum(['proposed', 'confirmed', 'superseded']), sourceIds: z.array(id),
  ...flatStoryTime, ...timestamps,
}).strict();

export const characterStateSchema = z.object({
  id, projectId: id, characterEntityId: id, eventId: id.optional(), storyTime: storyTimeSchema,
  locationEntityId: id.optional(), physicalCondition: z.string().optional(),
  emotionalCondition: z.string().optional(), currentGoals: z.array(z.string()),
  inventoryEntityIds: z.array(id), status: z.enum(['proposed', 'confirmed', 'superseded']),
  sourceIds: z.array(id), ...flatStoryTime, ...timestamps,
}).strict();

export const characterKnowledgeSchema = z.object({
  id, projectId: id, characterEntityId: id, targetFactId: id.optional(), targetEventId: id.optional(),
  knowledgeStatus: z.enum(['unknown', 'suspected', 'believed', 'confirmed', 'disproved']),
  acquiredAtEventId: id.optional(), acquiredAtStoryTime: storyTimeSchema.optional(),
  ...flatStoryTime, timelineId: flatStoryTime.timelineId.optional(), storyOrder: flatStoryTime.storyOrder.optional(),
  learnedFromEntityIds: z.array(id), sourceIds: z.array(id), confidence: z.number().min(0).max(1),
  status: z.enum(['proposed', 'confirmed', 'superseded']), ...timestamps,
}).strict().refine(value => !!value.targetFactId || !!value.targetEventId, {
  message: 'targetFactId 与 targetEventId 至少需要一个',
});

export const relationshipSchema = z.object({
  id, projectId: id, fromEntityId: id, toEntityId: id, relationType: z.string(),
  currentStage: z.string().optional(), strength: z.number().min(0).max(100).optional(),
  currentStatus: z.enum(['active', 'ended', 'unknown']), ...timestamps,
  provenance: z.object({ kind: z.literal('author_note'), entityId: id }).strict().optional(),
}).strict();

export const relationshipEventSchema = z.object({
  id, projectId: id, relationshipId: id, eventId: id.optional(), storyTime: storyTimeSchema,
  beforeState: z.record(z.string(), z.unknown()).optional(), afterState: z.record(z.string(), z.unknown()),
  perspectiveEntityId: id.optional(), sourceIds: z.array(id), ...flatStoryTime, ...timestamps,
}).strict();

export const plotThreadSchema = z.object({
  milestone: z.enum(['planned', 'planted', 'hinted', 'partial']).optional(),
  lastProgressChapter: z.number().int().positive().optional(),
  id, projectId: id, type: z.enum(['foreshadowing', 'promise', 'mystery']), title: z.string(),
  description: z.string(), introducedAt: storyTimeSchema, introducedInChapterId: id.optional(),
  introducedInSceneId: id.optional(), status: z.enum(['open', 'developing', 'resolved', 'abandoned']),
  expectedPayoff: z.string().optional(), payoffAt: storyTimeSchema.optional(),
  payoffSourceIds: z.array(id), sourceIds: z.array(id), ...timestamps,
}).strict();

const sourceAnchorSchema = z.object({
  documentVersionId: id, chapterId: id, sceneId: id.optional(),
  paragraphIndex: z.number().int().nonnegative(), startOffset: z.number().int().nonnegative(),
  endOffset: z.number().int().nonnegative(), quote: z.string(),
  quoteHash: z.string().regex(/^[a-f0-9]{64}$/),
}).strict().refine(value => value.endOffset >= value.startOffset, { message: '来源结束偏移小于开始偏移' });

export const memorySourceSchema = z.object({
  id, projectId: id, anchor: sourceAnchorSchema, documentVersionId: id, chapterId: id,
  sceneId: id.optional(), paragraphIndex: z.number().int().nonnegative(), recordType: z.string(),
  recordId: id, note: z.string().optional(), ...timestamps,
}).strict();

export const aiCandidateSchema = z.object({
  id, projectId: id, taskType: z.string(), targetType: z.enum(['chapter', 'scene', 'memory', 'outline', 'edition']),
  targetId: id.optional(), baseVersionId: id.optional(),
  baseContentHash: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  baseProjectHash: z.string().regex(/^[a-f0-9]{64}$/).optional(), payload: z.unknown(),
  status: z.enum(['pending', 'accepted', 'partially_accepted', 'rejected', 'stale', 'invalid']),
  modelInfo: z.object({
    provider: z.string().optional(), model: z.string().optional(), temperature: z.number().optional(),
  }).strict().optional(),
  usage: z.object({
    inputTokens: z.number().nonnegative().optional(), outputTokens: z.number().nonnegative().optional(),
    cachedInputTokens: z.int().nonnegative().optional(), cacheWriteTokens: z.int().nonnegative().optional(),
    uncachedInputTokens: z.int().nonnegative().optional(), reasoningTokens: z.int().nonnegative().optional(),
    totalTokens: z.int().nonnegative().optional(), partial: z.boolean().optional(),
  }).strict().optional(),
  acceptedAt: timestamp.optional(), acceptedVersionId: id.optional(), ...timestamps,
}).strict();

export const memoryProposalSchema = z.object({
  id, projectId: id, candidateId: id,
  proposedRecordType: z.enum(['canon_fact', 'story_event', 'character_state', 'character_knowledge', 'relationship', 'plot_thread']),
  proposedPayload: z.unknown(), sourceIds: z.array(id), conflictIds: z.array(id),
  risk: z.enum(['low', 'medium', 'high', 'critical']),
  status: z.enum(['pending', 'accepted', 'edited', 'rejected', 'invalid']),
  note: z.string().optional(), reviewNote: z.string().optional(), reviewedAt: timestamp.optional(),
  acceptedRecordId: id.optional(), validationErrors: z.array(z.string()).optional(), ...timestamps,
}).strict();

export const memoryConflictSchema = z.object({
  id, projectId: id, type: z.enum(['temporal', 'knowledge', 'location', 'relationship', 'plot', 'duplicate']),
  proposalId: id, conflictingRecordIds: z.array(id), explanation: z.string(),
  severity: z.enum(['low', 'medium', 'high', 'critical']),
}).strict();

const hash = z.string().regex(/^[a-f0-9]{64}$/);
export const editionPayloadSchema = z.object({
  base: z.object({
    projectId: id, chapterId: id, projectHash: hash, sourceHash: hash, source: sourceAnchorSchema,
    targetId: id.optional(), targetHash: hash, partial: z.boolean(),
    range: z.object({ start: z.number().int().nonnegative(), end: z.number().int().nonnegative() }).strict(),
  }).strict(), replacement: z.string().min(1), note: z.string(), mode: z.enum(['natural', 'faithful', 'adapt', 'proofread']),
}).strict();

export const editionRevisionSchema = z.object({
  id, projectId: id, chapterId: id, revision: z.number().int().positive(), parentId: id.optional(),
  source: sourceAnchorSchema, targetStart: z.number().int().nonnegative(), targetEnd: z.number().int().positive(),
  content: z.string().min(1), contentHash: z.string().regex(/^[a-f0-9]{64}$/), createdAt: timestamp,
  reason: z.enum(['translation', 'manual', 'restore', 'proofread']), candidateId: id.optional(), partial: z.boolean(),
}).strict();

export const projectDataSchema = z.object({
  editionRevisions: z.array(editionRevisionSchema).optional(),
  project: projectRecordSchema,
  volumes: z.array(volumeRecordSchema), chapters: z.array(chapterRecordSchema),
  scenes: z.array(sceneRecordSchema), entities: z.array(storyEntitySchema),
  documentVersions: z.array(documentVersionSchema), canonFacts: z.array(canonFactSchema),
  storyEvents: z.array(storyEventSchema), characterStates: z.array(characterStateSchema),
  characterKnowledge: z.array(characterKnowledgeSchema), relationships: z.array(relationshipSchema),
  relationshipEvents: z.array(relationshipEventSchema), plotThreads: z.array(plotThreadSchema),
  memorySources: z.array(memorySourceSchema), aiCandidates: z.array(aiCandidateSchema),
  memoryProposals: z.array(memoryProposalSchema), memoryConflicts: z.array(memoryConflictSchema),
}).strict();

export const projectBackupSchema = z.object({
  format: z.literal('lightnovel-studio-project'),
  formatVersion: z.literal(1),
  schemaVersion: z.number().int().positive(),
  exportedAt: z.iso.datetime(),
  appVersion: z.string().optional(),
  counts: z.record(z.string(), z.number().int().nonnegative()),
  project: projectDataSchema,
  checksum: z.object({ algorithm: z.literal('SHA-256'), value: z.string().regex(/^[a-f0-9]{64}$/) }).strict().optional(),
  warnings: z.array(z.string()).optional(),
}).strict();
