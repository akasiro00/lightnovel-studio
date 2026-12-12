import Dexie, { type Table } from 'dexie';
import type {
  AICandidate,
  CanonFact,
  ChapterRecord,
  CharacterKnowledge,
  CharacterState,
  DocumentVersion,
  EditionRevision,
  MemoryConflict,
  MemoryProposal,
  MemorySource,
  PlotThread,
  ProjectRecord,
  Relationship,
  RelationshipEvent,
  SceneRecord,
  SchemaMigrationRun,
  StoryEntity,
  StoryEvent,
  VolumeRecord,
} from '../v2-types';

export const DB_NAME = 'lightnovel-studio-v2';
export const CURRENT_SCHEMA_VERSION = 4;

export const PROJECT_DATA_TABLES = [
  'projects', 'volumes', 'chapters', 'scenes', 'entities', 'documentVersions',
  'canonFacts', 'storyEvents', 'characterStates', 'characterKnowledge',
  'relationships', 'relationshipEvents', 'plotThreads', 'memorySources',
  'aiCandidates', 'memoryProposals', 'memoryConflicts', 'editionRevisions',
] as const;

export const ALL_DATA_TABLES = [...PROJECT_DATA_TABLES, 'schemaMigrations', 'syncBases'] as const;
export type ProjectDataTableName = typeof PROJECT_DATA_TABLES[number];

export class LightNovelStudioDatabase extends Dexie {
  editionRevisions!: Table<EditionRevision, string>;
  syncBases!: Table<{ projectId: string; checksum: string; localChecksum: string }, string>;
  documentVersions!: Table<DocumentVersion, string>;
  schemaMigrations!: Table<SchemaMigrationRun, string>;
  projects!: Table<ProjectRecord, string>;
  volumes!: Table<VolumeRecord, string>;
  chapters!: Table<ChapterRecord, string>;
  scenes!: Table<SceneRecord, string>;
  entities!: Table<StoryEntity, string>;
  canonFacts!: Table<CanonFact, string>;
  storyEvents!: Table<StoryEvent, string>;
  characterStates!: Table<CharacterState, string>;
  characterKnowledge!: Table<CharacterKnowledge, string>;
  relationships!: Table<Relationship, string>;
  relationshipEvents!: Table<RelationshipEvent, string>;
  plotThreads!: Table<PlotThread, string>;
  memorySources!: Table<MemorySource, string>;
  aiCandidates!: Table<AICandidate, string>;
  memoryProposals!: Table<MemoryProposal, string>;
  memoryConflicts!: Table<MemoryConflict, string>;

  constructor(name = DB_NAME) {
    super(name);

    this.version(1).stores({
      documentVersions:
        'id, projectId, chapterId, revision, createdAt, &[chapterId+revision], [projectId+createdAt]',
      schemaMigrations: 'id, status, startedAt',
    });

    this.version(2).stores({
      projects: 'id, updatedAt, deletedAt',
      volumes: 'id, projectId, [projectId+order]',
      chapters: 'id, projectId, volumeId, status, [volumeId+order], [projectId+updatedAt]',
      scenes: 'id, projectId, chapterId, [chapterId+order]',
      entities: 'id, projectId, type, canonicalName, *aliases',
    });

    this.version(3).stores({
      canonFacts:
        'id, projectId, subjectEntityId, predicate, status, importance, [subjectEntityId+predicate]',
      storyEvents: 'id, projectId, status, [projectId+timelineId+storyOrder]',
      characterStates:
        'id, projectId, characterEntityId, eventId, [characterEntityId+timelineId+storyOrder]',
      characterKnowledge:
        'id, projectId, characterEntityId, targetFactId, targetEventId, knowledgeStatus, status',
      relationships: 'id, projectId, fromEntityId, toEntityId, relationType, currentStatus',
      relationshipEvents:
        'id, projectId, relationshipId, eventId, [relationshipId+timelineId+storyOrder]',
      plotThreads: 'id, projectId, type, status, introducedInChapterId',
      memorySources:
        'id, projectId, documentVersionId, chapterId, sceneId, paragraphIndex, recordId',
      aiCandidates: 'id, projectId, status, taskType, targetId, createdAt',
      memoryProposals: 'id, projectId, status, candidateId, createdAt',
      memoryConflicts: 'id, projectId, proposalId, type, severity',
      scenes: 'id, projectId, chapterId, [chapterId+order], *participantEntityIds',
    });
    this.version(4).stores({
      editionRevisions: 'id, projectId, chapterId, &[chapterId+revision], [projectId+chapterId]',
      syncBases: 'projectId',
    });
  }
}

export const db = new LightNovelStudioDatabase();
