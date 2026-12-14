import type { Character, CollaborationMode, Project as ProjectView, WebSerialConfig, WritingMode } from './types';

export type ID = string;
export type Project = ProjectView;
export type CharacterSheet = Omit<Character, 'id' | 'createdAt'>;

export interface Timestamps {
  createdAt: number;
  updatedAt: number;
}

export interface WorldSettings {
  overview: string;
  geography: string;
  organizations: string;
  magicSystem: string;
  constraints: string;
  era: string;
  notes: string;
}

export interface PlanningData {
  glossary?: ProjectView['glossary'];
  writingSamples?: ProjectView['writingSamples'];
  subversionOps?: string[];
  customSubversionOps?: string[];
  storyOutline: string;
  theme: string;
  emotionCurve: string;
  foreshadowing: string;
  targetLength: string;
  targetChapterCount?: number;
  writingMode?: WritingMode;
  collaborationMode?: CollaborationMode;
  chapterTargetLength?: number;
  webSerial?: WebSerialConfig;
}

export interface ProjectStatistics {
  volumeCount: number;
  chapterCount: number;
  sceneCount: number;
  characterCount: number;
  wordCount: number;
  completedChapterCount: number;
}

export interface ProjectMetadata {
  appVersion?: string;
  lastOpenedAt?: number;
  lastExportedAt?: number;
}

export interface ProjectRecord extends Timestamps {
  id: ID;
  schemaVersion: number;
  title: string;
  genre: string;
  lang: 'zh' | 'ja';
  summary: string;
  planning: PlanningData;
  world: WorldSettings;
  metadata: ProjectMetadata;
  statistics: ProjectStatistics;
  aggregateHash: string;
  deletedAt?: number;
}

export interface ProjectSummary {
  id: ID;
  title: string;
  genre: string;
  lang: 'zh' | 'ja';
  summary: string;
  updatedAt: number;
  createdAt: number;
  chapterCount: number;
  volumeCount: number;
  characterCount: number;
  wordCount: number;
  completedChapterCount: number;
  deletedAt?: number;
}

export interface VolumeRecord extends Timestamps {
  id: ID;
  projectId: ID;
  order: number;
  viewNumber?: number;
  title: string;
  outline: string;
  outlineStale: boolean;
  targetChapterCount: number;
}

export interface ChapterRecord extends Timestamps {
  id: ID;
  projectId: ID;
  volumeId: ID;
  order: number;
  viewNumber?: number;
  title: string;
  summary: string;
  outlineStale: boolean;
  content: string;
  contentHash: string;
  wordCount: number;
  status: 'planned' | 'draft' | 'complete';
  currentVersionId?: ID;
}

export interface SceneRecord extends Timestamps {
  id: ID;
  projectId: ID;
  chapterId: ID;
  order: number;
  title: string;
  location: string;
  time: string;
  pov: string;
  characters: string;
  events: string;
  emotion: string;
  keyDialogue: string;
  foreshadowing: string;
  objective?: string;
  conflict?: string;
  turn?: string;
  outcome?: string;
  povEntityId?: ID;
  participantEntityIds?: ID[];
  locationEntityId?: ID;
  timelineId?: string;
  storyOrder?: number;
  targetLength?: number;
  drafted?: boolean;
}

export type EntityType =
  | 'character' | 'location' | 'organization' | 'item' | 'concept' | 'creature';

export interface StoryEntity extends Timestamps {
  id: ID;
  projectId: ID;
  type: EntityType;
  canonicalName: string;
  aliases: string[];
  profile?: Record<string, unknown> | CharacterSheet;
}

export interface CharacterEntityRecord extends StoryEntity {
  type: 'character';
  profile: CharacterSheet;
}

export type VersionReason =
  | 'manual_snapshot' | 'auto_checkpoint' | 'before_ai_rewrite'
  | 'accepted_ai_draft' | 'restore' | 'import';

export interface DocumentVersion {
  id: ID;
  projectId: ID;
  chapterId: ID;
  sceneId?: ID;
  revision: number;
  content: string;
  contentHash: string;
  wordCount: number;
  reason: VersionReason;
  note?: string;
  parentVersionId?: ID;
  createdAt: number;
  createdBy: 'user' | 'system' | 'ai';
  sourceCandidateId?: ID;
  chapterTitle?: string;
  volumeId?: ID;
  chapterOrder?: number;
  volumeTitle?: string;
  volumeOrder?: number;
  volumeTargetChapterCount?: number;
}

export interface SchemaMigrationRun {
  id: ID;
  fromSchemaVersion: number;
  toSchemaVersion: number;
  status: 'running' | 'succeeded' | 'failed' | 'blocked';
  startedAt: number;
  completedAt?: number;
  error?: string;
  counts?: Record<string, number>;
}

export interface StoryTime {
  timelineId: string;
  order: number;
  label?: string;
  absolute?: string;
}

export interface FlatStoryTime {
  timelineId: string;
  storyOrder: number;
  storyLabel?: string;
  storyAbsolute?: string;
}

export type CanonStatus = 'proposed' | 'confirmed' | 'rejected' | 'superseded';

export interface CanonFact extends Timestamps {
  id: ID;
  projectId: ID;
  subjectEntityId: ID;
  predicate: string;
  objectValue: string;
  objectEntityId?: ID;
  status: CanonStatus;
  importance: 'low' | 'normal' | 'high' | 'critical';
  validFrom?: StoryTime;
  validUntil?: StoryTime;
  sourceIds: ID[];
  supersedesFactId?: ID;
  notes?: string;
}

export interface StoryEvent extends Timestamps, FlatStoryTime {
  id: ID;
  projectId: ID;
  title: string;
  summary: string;
  storyTime: StoryTime;
  participantEntityIds: ID[];
  locationEntityId?: ID;
  eventType?: string;
  status: 'proposed' | 'confirmed' | 'superseded';
  sourceIds: ID[];
}

export interface CharacterState extends Timestamps, FlatStoryTime {
  id: ID;
  projectId: ID;
  characterEntityId: ID;
  eventId?: ID;
  storyTime: StoryTime;
  locationEntityId?: ID;
  physicalCondition?: string;
  emotionalCondition?: string;
  currentGoals: string[];
  inventoryEntityIds: ID[];
  status: 'proposed' | 'confirmed' | 'superseded';
  sourceIds: ID[];
}

export type KnowledgeStatus = 'unknown' | 'suspected' | 'believed' | 'confirmed' | 'disproved';

export interface CharacterKnowledge extends Timestamps, Partial<FlatStoryTime> {
  id: ID;
  projectId: ID;
  characterEntityId: ID;
  targetFactId?: ID;
  targetEventId?: ID;
  knowledgeStatus: KnowledgeStatus;
  acquiredAtEventId?: ID;
  acquiredAtStoryTime?: StoryTime;
  learnedFromEntityIds: ID[];
  sourceIds: ID[];
  confidence: number;
  status: 'proposed' | 'confirmed' | 'superseded';
}

export interface Relationship extends Timestamps {
  id: ID;
  projectId: ID;
  fromEntityId: ID;
  toEntityId: ID;
  relationType: string;
  currentStage?: string;
  strength?: number;
  currentStatus: 'active' | 'ended' | 'unknown';
  provenance?: { kind: 'author_note'; entityId: ID };
}

export interface RelationshipEvent extends Timestamps, FlatStoryTime {
  id: ID;
  projectId: ID;
  relationshipId: ID;
  eventId?: ID;
  storyTime: StoryTime;
  beforeState?: Record<string, unknown>;
  afterState: Record<string, unknown>;
  perspectiveEntityId?: ID;
  sourceIds: ID[];
}

export type PlotThreadType = 'foreshadowing' | 'promise' | 'mystery';

export interface PlotThread extends Timestamps {
  milestone?: 'planned' | 'planted' | 'hinted' | 'partial';
  lastProgressChapter?: number;
  id: ID;
  projectId: ID;
  type: PlotThreadType;
  title: string;
  description: string;
  introducedAt: StoryTime;
  introducedInChapterId?: ID;
  introducedInSceneId?: ID;
  status: 'open' | 'developing' | 'resolved' | 'abandoned';
  expectedPayoff?: string;
  payoffAt?: StoryTime;
  payoffSourceIds: ID[];
  sourceIds: ID[];
}

export interface DerivedParagraph {
  index: number;
  start: number;
  end: number;
  text: string;
}

export interface SourceAnchor {
  documentVersionId: ID;
  chapterId: ID;
  sceneId?: ID;
  paragraphIndex: number;
  startOffset: number;
  endOffset: number;
  quote: string;
  quoteHash: string;
}

export interface MemorySource extends Timestamps {
  id: ID;
  projectId: ID;
  anchor: SourceAnchor;
  documentVersionId: ID;
  chapterId: ID;
  sceneId?: ID;
  paragraphIndex: number;
  recordType: string;
  recordId: ID;
  note?: string;
}

export type ConflictType =
  | 'temporal' | 'knowledge' | 'location' | 'relationship' | 'plot' | 'duplicate';

export interface MemoryConflict {
  id: ID;
  projectId: ID;
  type: ConflictType;
  proposalId: ID;
  conflictingRecordIds: ID[];
  explanation: string;
  severity: 'low' | 'medium' | 'high' | 'critical';
}

export type CandidateStatus =
  | 'pending' | 'accepted' | 'partially_accepted' | 'rejected' | 'stale' | 'invalid';

export interface AICandidate extends Timestamps {
  id: ID;
  projectId: ID;
  taskType: string;
  targetType: 'chapter' | 'scene' | 'memory' | 'outline' | 'edition';
  targetId?: ID;
  baseVersionId?: ID;
  baseContentHash?: string;
  baseProjectHash?: string;
  payload: unknown;
  status: CandidateStatus;
  modelInfo?: { provider?: string; model?: string; temperature?: number };
  usage?: import('./services/llm-usage').LLMUsage;
  acceptedAt?: number;
  acceptedVersionId?: ID;
}

export type ProposedRecordType =
  | 'canon_fact' | 'story_event' | 'character_state'
  | 'character_knowledge' | 'relationship' | 'plot_thread';

export interface MemoryProposal extends Timestamps {
  id: ID;
  projectId: ID;
  candidateId: ID;
  proposedRecordType: ProposedRecordType;
  proposedPayload: unknown;
  sourceIds: ID[];
  conflictIds: ID[];
  risk: 'low' | 'medium' | 'high' | 'critical';
  status: 'pending' | 'accepted' | 'edited' | 'rejected' | 'invalid';
  note?: string;
  reviewNote?: string;
  reviewedAt?: number;
  acceptedRecordId?: ID;
  validationErrors?: string[];
}

export interface CreateMemoryProposalInput {
  projectId: ID;
  candidateId: ID;
  proposedRecordType: ProposedRecordType;
  proposedPayload: unknown;
  sources: SourceAnchor[];
}

export type WritingTaskType =
  | 'chapter_plan' | 'scene_plan' | 'draft_scene' | 'continue_scene'
  | 'rewrite_selection' | 'dialogue' | 'continuity_review';
export type KnowledgeDisclosure = 'pov_only' | 'pov_plus_tagged' | 'omniscient';

export interface ContextRequest {
  projectId: ID;
  taskType: WritingTaskType;
  chapterId?: ID;
  sceneId?: ID;
  povEntityId?: ID;
  participantEntityIds: ID[];
  locationEntityId?: ID;
  storyTime?: StoryTime;
  userInstruction: string;
  tokenBudget: number;
  reserveForOutput: number;
  disclosure: KnowledgeDisclosure;
  isFlashback?: boolean;
  cutoffChapterNumber?: number;
}

export interface ContextItem {
  id: string;
  kind: 'hard_constraint' | 'canon_fact' | 'character_state' | 'knowledge'
    | 'event' | 'relationship' | 'plot_thread' | 'excerpt' | 'technique';
  title: string;
  text: string;
  tokens: number;
  priority: number;
  knownToPov?: boolean;
  sourceIds: string[];
  recordIds: string[];
}

export interface SourceExcerpt {
  text: string;
  chapterId: ID;
  chapterTitle: string;
  sceneId?: ID;
  documentVersionId: ID;
  paragraphIndex: number;
  startOffset: number;
  endOffset: number;
}

export interface RetrievalTrace {
  steps: { stage: string; query: string; hits: number; kept: number; ms: number }[];
}

export interface ContextPack {
  request: ContextRequest;
  hardConstraints: ContextItem[];
  pov: { entityId?: ID; name: string; knowledge: ContextItem[] };
  characters: ContextItem[];
  events: ContextItem[];
  relationships: ContextItem[];
  threads: ContextItem[];
  excerpts: SourceExcerpt[];
  techniques: ContextItem[];
  currentText: string[];
  budget: { total: number; used: number; reserveForOutput: number; bySection: Record<string, number> };
  budgetExceeded: boolean;
  dropped: { itemId: string; title: string; tokens: number; reason: string }[];
  trace: RetrievalTrace;
  promptPreview: string;
}

export type BackupTableName =
  | 'projects' | 'volumes' | 'chapters' | 'scenes' | 'entities'
  | 'documentVersions' | 'canonFacts' | 'storyEvents' | 'characterStates'
  | 'characterKnowledge' | 'relationships' | 'relationshipEvents' | 'plotThreads'
  | 'memorySources' | 'aiCandidates' | 'memoryProposals' | 'memoryConflicts';

export interface EditionRevision {
  id: ID;
  projectId: ID;
  chapterId: ID;
  revision: number;
  parentId?: ID;
  source: SourceAnchor;
  targetStart: number;
  targetEnd: number;
  content: string;
  contentHash: string;
  createdAt: number;
  reason: 'translation' | 'manual' | 'restore' | 'proofread';
  candidateId?: ID;
  partial: boolean;
}

export interface ProjectData {
  editionRevisions: EditionRevision[];
  project: ProjectRecord;
  volumes: VolumeRecord[];
  chapters: ChapterRecord[];
  scenes: SceneRecord[];
  entities: StoryEntity[];
  documentVersions: DocumentVersion[];
  canonFacts: CanonFact[];
  storyEvents: StoryEvent[];
  characterStates: CharacterState[];
  characterKnowledge: CharacterKnowledge[];
  relationships: Relationship[];
  relationshipEvents: RelationshipEvent[];
  plotThreads: PlotThread[];
  memorySources: MemorySource[];
  aiCandidates: AICandidate[];
  memoryProposals: MemoryProposal[];
  memoryConflicts: MemoryConflict[];
}

export interface ProjectBackupV1 {
  format: 'lightnovel-studio-project';
  formatVersion: 1;
  schemaVersion: number;
  exportedAt: string;
  appVersion?: string;
  counts: Record<string, number>;
  project: ProjectData;
  checksum?: { algorithm: 'SHA-256'; value: string };
  warnings?: string[];
}

export interface BackupPreview {
  projectId: ID;
  title: string;
  volumeCount: number;
  chapterCount: number;
  sceneCount: number;
  characterCount: number;
  wordCount: number;
  versionCount: number;
  createdAt: number;
  updatedAt: number;
}

export interface ParsedBackup {
  backup: ProjectBackupV1;
  warnings: string[];
  preview: BackupPreview;
}

export interface LegacyProjectEntry {
  id: ID;
  title: string;
  project: Project;
  convertedProjectId?: ID;
  hidden: boolean;
}
