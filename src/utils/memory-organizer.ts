import type {
  CanonFact,
  CharacterKnowledge,
  CharacterState,
  EntityType,
  ID,
  MemoryConflict,
  MemoryProposal,
  MemorySource,
  PlotThread,
  Relationship,
  RelationshipEvent,
  StoryEntity,
  StoryEvent,
  StoryTime,
} from '../v2-types';

export interface ChapterMeta {
  id: ID;
  number: number;
  title: string;
  volumeId?: string;
  volumeNumber?: number;
  volumeTitle?: string;
}

export interface MemoryChronologyContext {
  chapterMetaById: Map<ID, ChapterMeta>;
  sourcesByRecordId: Map<ID, MemorySource[]>;
  sourcesById: Map<ID, MemorySource>;
  chapterUnit: string;
}

export interface DerivedChronology {
  timelineId: string;
  order: number;
  rawOrder?: number;
  orderNormalized?: boolean;
  sourceChapterNumber?: number;
  sourceParagraphIndex?: number;
  chapterBadge?: string;
  timeLabel: string;
  createdAt: number;
}

export interface MemoryOrganizeSnapshot {
  entities: StoryEntity[];
  facts: CanonFact[];
  events: StoryEvent[];
  states: CharacterState[];
  knowledge: CharacterKnowledge[];
  relationships: Relationship[];
  relationshipEvents: RelationshipEvent[];
  threads: PlotThread[];
  proposals?: MemoryProposal[];
  conflicts?: MemoryConflict[];
  sources: MemorySource[];
}

export const ENTITY_TYPE_ORDER: EntityType[] = [
  'character',
  'location',
  'organization',
  'item',
  'concept',
  'creature',
];

export const ENTITY_TYPE_LABELS: Record<EntityType, string> = {
  character: '角色',
  location: '地点',
  organization: '组织 / 势力',
  item: '物品 / 道具',
  concept: '概念 / 规则',
  creature: '生物',
};

export function buildChronologyContext(
  chapters: Array<{ id: string; number: number; title: string; volumeId?: string }>,
  volumes: Array<{ id: string; number: number; title: string }>,
  sources: MemorySource[],
  chapterUnit = '章',
): MemoryChronologyContext {
  const volumesById = new Map(volumes.map(vol => [vol.id, vol]));
  const chapterMetaById = new Map<ID, ChapterMeta>();
  for (const chapter of chapters) {
    const volume = chapter.volumeId ? volumesById.get(chapter.volumeId) : undefined;
    chapterMetaById.set(chapter.id, {
      id: chapter.id,
      number: chapter.number,
      title: chapter.title,
      volumeId: chapter.volumeId,
      volumeNumber: volume?.number,
      volumeTitle: volume?.title,
    });
  }
  const sourcesByRecordId = new Map<ID, MemorySource[]>();
  const sourcesById = new Map<ID, MemorySource>();
  for (const source of sources) {
    sourcesById.set(source.id, source);
    const list = sourcesByRecordId.get(source.recordId) ?? [];
    list.push(source);
    sourcesByRecordId.set(source.recordId, list);
  }
  return { chapterMetaById, sourcesByRecordId, sourcesById, chapterUnit };
}

function isValidDateParts(year: number, month: number, day: number): boolean {
  return year >= 1000 && year <= 2999 && month >= 1 && month <= 12 && day >= 1 && day <= 31;
}

export function isLikelyDateEncodedOrder(order: number, maxChapterNumber?: number): boolean {
  if (!Number.isFinite(order) || order <= 0) return false;
  const intVal = Math.trunc(order);

  // YYYYMMDD（如 20170101）
  if (intVal >= 10000101 && intVal <= 29991231) {
    const year = Math.floor(intVal / 10000);
    const month = Math.floor((intVal % 10000) / 100);
    const day = intVal % 100;
    if (isValidDateParts(year, month, day)) return true;
  }

  // YYYYMMDDHH（如 2017010112）
  if (intVal >= 1000010100 && intVal <= 2999123123) {
    const datePart = Math.floor(intVal / 100);
    const hour = intVal % 100;
    const year = Math.floor(datePart / 10000);
    const month = Math.floor((datePart % 10000) / 100);
    const day = datePart % 100;
    if (hour <= 23 && isValidDateParts(year, month, day)) return true;
  }

  // YYYYMMDDHHmm（如 201701011230）
  if (intVal >= 100001010000 && intVal <= 299912312359) {
    const datePart = Math.floor(intVal / 10000);
    const hour = Math.floor((intVal % 10000) / 100);
    const minute = intVal % 100;
    const year = Math.floor(datePart / 10000);
    const month = Math.floor((datePart % 10000) / 100);
    const day = datePart % 100;
    if (hour <= 23 && minute <= 59 && isValidDateParts(year, month, day)) return true;
  }

  // YYYYMM（如 201708、201607）
  if (intVal >= 100001 && intVal <= 299912) {
    const year = Math.floor(intVal / 100);
    const month = intVal % 100;
    if (year >= 1000 && year <= 2999 && month >= 1 && month <= 12) return true;
  }

  // 4 位年份（仅当当前章节尺度远小于年份时才视为年份编码，避免误伤超长篇连载章节号）
  if (intVal >= 1800 && intVal <= 2199 && maxChapterNumber !== undefined && maxChapterNumber < 1800) {
    return true;
  }

  return false;
}

export function normalizeStoryOrder(
  explicitOrder: number | undefined,
  options: {
    timelineId?: string;
    sourceChapterNumber?: number;
    maxSourceChapterNumber?: number;
    allowFutureOrder?: boolean;
  } = {},
): { order: number; normalized: boolean } {
  if (explicitOrder === undefined || !Number.isFinite(explicitOrder)) {
    return {
      order: options.sourceChapterNumber ?? Number.MAX_SAFE_INTEGER,
      normalized: false,
    };
  }

  const truncated = Math.trunc(explicitOrder);
  const timelineId = options.timelineId?.trim() || 'main';
  if (options.sourceChapterNumber !== undefined) {
    const upperBound = options.maxSourceChapterNumber ?? options.sourceChapterNumber;
    if (isLikelyDateEncodedOrder(truncated, upperBound)) {
      return { order: options.sourceChapterNumber, normalized: true };
    }
    if (timelineId === 'main' && !options.allowFutureOrder && truncated > upperBound) {
      return { order: options.sourceChapterNumber, normalized: true };
    }
  }

  return { order: truncated, normalized: false };
}

function resolveEarliestSourceLocation(
  sourceList: MemorySource[],
  chapterMetaById: Map<ID, ChapterMeta>,
): { chapterNumber?: number; maxChapterNumber?: number; paragraphIndex?: number; volumeId?: string } {
  let minChapterNumber: number | undefined;
  let maxChapterNumber: number | undefined;
  let minParagraphIndex: number | undefined;
  let resolvedVolumeId: string | undefined;

  for (const source of sourceList) {
    const meta = chapterMetaById.get(source.chapterId);
    if (!meta) continue;
    if (maxChapterNumber === undefined || meta.number > maxChapterNumber) {
      maxChapterNumber = meta.number;
    }
    const paragraphIdx = source.paragraphIndex ?? source.anchor.paragraphIndex;
    if (
      minChapterNumber === undefined
      || meta.number < minChapterNumber
      || (meta.number === minChapterNumber && paragraphIdx < (minParagraphIndex ?? Number.MAX_SAFE_INTEGER))
    ) {
      minChapterNumber = meta.number;
      minParagraphIndex = paragraphIdx;
      resolvedVolumeId = meta.volumeId;
    }
  }
  return {
    chapterNumber: minChapterNumber,
    maxChapterNumber,
    paragraphIndex: minParagraphIndex,
    volumeId: resolvedVolumeId,
  };
}

function collectSourcesForRecord(
  recordId: ID,
  ctx: MemoryChronologyContext,
  explicitSourceIds?: ID[],
): MemorySource[] {
  const result = new Map<ID, MemorySource>();
  for (const source of ctx.sourcesByRecordId.get(recordId) ?? []) {
    result.set(source.id, source);
  }
  for (const sourceId of explicitSourceIds ?? []) {
    const found = ctx.sourcesById.get(sourceId);
    if (found) result.set(found.id, found);
  }
  return [...result.values()];
}

export function deriveChronology(
  recordId: ID,
  explicitTime: StoryTime | undefined,
  createdAt: number,
  ctx: MemoryChronologyContext,
  explicitSourceIds?: ID[],
): DerivedChronology {
  const sourceList = collectSourcesForRecord(recordId, ctx, explicitSourceIds);
  const { chapterNumber, maxChapterNumber, paragraphIndex } = resolveEarliestSourceLocation(sourceList, ctx.chapterMetaById);
  const timelineId = explicitTime?.timelineId?.trim() || 'main';
  const { order, normalized } = normalizeStoryOrder(explicitTime?.order, {
    timelineId,
    sourceChapterNumber: chapterNumber,
    maxSourceChapterNumber: maxChapterNumber,
  });
  const chapterBadge = chapterNumber !== undefined ? `第${chapterNumber}${ctx.chapterUnit}` : undefined;
  const timeLabel = explicitTime?.label
    ?? (explicitTime ? `${timelineId}:${order}` : chapterBadge ?? '未标注时刻');
  return {
    timelineId,
    order,
    ...(normalized ? { rawOrder: explicitTime?.order, orderNormalized: true } : {}),
    sourceChapterNumber: chapterNumber,
    sourceParagraphIndex: paragraphIndex,
    chapterBadge,
    timeLabel,
    createdAt,
  };
}

export function compareChronology(a: DerivedChronology, b: DerivedChronology): number {
  if (a.timelineId !== b.timelineId) {
    if (a.timelineId === 'main') return 1;
    if (b.timelineId === 'main') return -1;
    return a.timelineId.localeCompare(b.timelineId);
  }
  if (a.order !== b.order) return a.order - b.order;
  const aCh = a.sourceChapterNumber ?? Number.MAX_SAFE_INTEGER;
  const bCh = b.sourceChapterNumber ?? Number.MAX_SAFE_INTEGER;
  if (aCh !== bCh) return aCh - bCh;
  const aPara = a.sourceParagraphIndex ?? Number.MAX_SAFE_INTEGER;
  const bPara = b.sourceParagraphIndex ?? Number.MAX_SAFE_INTEGER;
  if (aPara !== bPara) return aPara - bPara;
  return a.createdAt - b.createdAt;
}

export interface EntityRelationCounts {
  facts: number;
  events: number;
  states: number;
  knowledge: number;
  relationships: number;
  total: number;
}

export interface OrganizedEntityItem {
  entity: StoryEntity;
  counts: EntityRelationCounts;
  firstChapterNumber?: number;
}

export interface EntityCategoryGroup {
  type: EntityType;
  label: string;
  items: OrganizedEntityItem[];
}

export function groupEntitiesByCategory(
  snapshot: MemoryOrganizeSnapshot,
  ctx: MemoryChronologyContext,
): EntityCategoryGroup[] {
  const countsMap = new Map<ID, EntityRelationCounts>();
  const firstChapterMap = new Map<ID, number>();

  const ensureCounts = (entityId: ID): EntityRelationCounts => {
    let counts = countsMap.get(entityId);
    if (!counts) {
      counts = { facts: 0, events: 0, states: 0, knowledge: 0, relationships: 0, total: 0 };
      countsMap.set(entityId, counts);
    }
    return counts;
  };

  const trackFirstChapter = (entityId: ID, recordId: ID, explicitSourceIds?: ID[]) => {
    const sourceList = collectSourcesForRecord(recordId, ctx, explicitSourceIds);
    const { chapterNumber } = resolveEarliestSourceLocation(sourceList, ctx.chapterMetaById);
    if (chapterNumber === undefined) return;
    const prev = firstChapterMap.get(entityId);
    if (prev === undefined || chapterNumber < prev) firstChapterMap.set(entityId, chapterNumber);
  };

  for (const fact of snapshot.facts) {
    ensureCounts(fact.subjectEntityId).facts += 1;
    trackFirstChapter(fact.subjectEntityId, fact.id, fact.sourceIds);
    if (fact.objectEntityId && fact.objectEntityId !== fact.subjectEntityId) {
      ensureCounts(fact.objectEntityId).facts += 1;
      trackFirstChapter(fact.objectEntityId, fact.id, fact.sourceIds);
    }
  }
  for (const event of snapshot.events) {
    const ids = new Set(event.participantEntityIds);
    if (event.locationEntityId) ids.add(event.locationEntityId);
    for (const entityId of ids) {
      ensureCounts(entityId).events += 1;
      trackFirstChapter(entityId, event.id, event.sourceIds);
    }
  }
  for (const state of snapshot.states) {
    ensureCounts(state.characterEntityId).states += 1;
    trackFirstChapter(state.characterEntityId, state.id, state.sourceIds);
    if (state.locationEntityId) trackFirstChapter(state.locationEntityId, state.id, state.sourceIds);
    for (const invId of state.inventoryEntityIds) {
      ensureCounts(invId).states += 1;
      trackFirstChapter(invId, state.id, state.sourceIds);
    }
  }
  for (const kn of snapshot.knowledge) {
    ensureCounts(kn.characterEntityId).knowledge += 1;
    trackFirstChapter(kn.characterEntityId, kn.id, kn.sourceIds);
  }
  for (const rel of snapshot.relationships) {
    ensureCounts(rel.fromEntityId).relationships += 1;
    trackFirstChapter(rel.fromEntityId, rel.id);
    if (rel.toEntityId !== rel.fromEntityId) {
      ensureCounts(rel.toEntityId).relationships += 1;
      trackFirstChapter(rel.toEntityId, rel.id);
    }
  }

  for (const counts of countsMap.values()) {
    counts.total = counts.facts + counts.events + counts.states + counts.knowledge + counts.relationships;
  }

  const byType = new Map<EntityType, OrganizedEntityItem[]>();
  for (const type of ENTITY_TYPE_ORDER) byType.set(type, []);

  for (const entity of snapshot.entities) {
    const counts = countsMap.get(entity.id) ?? { facts: 0, events: 0, states: 0, knowledge: 0, relationships: 0, total: 0 };
    const item: OrganizedEntityItem = {
      entity,
      counts,
      firstChapterNumber: firstChapterMap.get(entity.id),
    };
    const bucket = byType.get(entity.type);
    if (bucket) bucket.push(item);
    else byType.set(entity.type, [item]);
  }

  return ENTITY_TYPE_ORDER.map(type => {
    const items = (byType.get(type) ?? []).sort((a, b) => {
      const aCh = a.firstChapterNumber ?? Number.MAX_SAFE_INTEGER;
      const bCh = b.firstChapterNumber ?? Number.MAX_SAFE_INTEGER;
      if (aCh !== bCh) return aCh - bCh;
      return a.entity.canonicalName.localeCompare(b.entity.canonicalName, 'zh');
    });
    return { type, label: ENTITY_TYPE_LABELS[type], items };
  }).filter(group => group.items.length > 0);
}

export interface FactGroup {
  entityId: ID;
  entityName: string;
  entityType?: EntityType;
  items: Array<{ fact: CanonFact; chronology: DerivedChronology }>;
}

export function groupFactsByEntity(
  facts: CanonFact[],
  entitiesById: Map<ID, StoryEntity>,
  ctx: MemoryChronologyContext,
): FactGroup[] {
  const groups = new Map<ID, FactGroup>();
  for (const fact of facts) {
    const entity = entitiesById.get(fact.subjectEntityId);
    const chronology = deriveChronology(fact.id, fact.validFrom, fact.createdAt, ctx, fact.sourceIds);
    let group = groups.get(fact.subjectEntityId);
    if (!group) {
      group = {
        entityId: fact.subjectEntityId,
        entityName: entity?.canonicalName ?? fact.subjectEntityId,
        entityType: entity?.type,
        items: [],
      };
      groups.set(fact.subjectEntityId, group);
    }
    group.items.push({ fact, chronology });
  }
  const result = [...groups.values()];
  for (const group of result) {
    group.items.sort((a, b) => compareChronology(a.chronology, b.chronology));
  }
  return result.sort((a, b) => {
    const aChar = a.entityType === 'character' ? 0 : 1;
    const bChar = b.entityType === 'character' ? 0 : 1;
    if (aChar !== bChar) return aChar - bChar;
    if (b.items.length !== a.items.length) return b.items.length - a.items.length;
    return a.entityName.localeCompare(b.entityName, 'zh');
  });
}

export interface EventVolumeGroup {
  volumeId: string;
  volumeNumber: number;
  volumeLabel: string;
  items: Array<{ event: StoryEvent; chronology: DerivedChronology }>;
}

export function groupEventsByVolume(
  events: StoryEvent[],
  ctx: MemoryChronologyContext,
  volumeUnit = '卷',
): EventVolumeGroup[] {
  const groups = new Map<string, EventVolumeGroup>();
  for (const event of events) {
    const sourceList = collectSourcesForRecord(event.id, ctx, event.sourceIds);
    const { volumeId } = resolveEarliestSourceLocation(sourceList, ctx.chapterMetaById);
    const chronology = deriveChronology(event.id, event.storyTime, event.createdAt, ctx, event.sourceIds);
    const firstMeta = sourceList.map(s => ctx.chapterMetaById.get(s.chapterId)).find(Boolean);
    const key = volumeId ?? '__unassigned__';
    let group = groups.get(key);
    if (!group) {
      const volumeNumber = firstMeta?.volumeNumber ?? Number.MAX_SAFE_INTEGER;
      const volumeLabel = volumeId && firstMeta?.volumeTitle !== undefined
        ? `第${firstMeta.volumeNumber ?? '?'}${volumeUnit} · ${firstMeta.volumeTitle}`
        : volumeId
          ? `分卷 ${volumeId}`
          : '未分卷 / 其他时间线';
      group = { volumeId: key, volumeNumber, volumeLabel, items: [] };
      groups.set(key, group);
    }
    group.items.push({ event, chronology });
  }
  const result = [...groups.values()];
  for (const group of result) {
    group.items.sort((a, b) => compareChronology(a.chronology, b.chronology));
  }
  return result.sort((a, b) => a.volumeNumber - b.volumeNumber);
}

export interface CharacterStateGroup {
  characterEntityId: ID;
  characterName: string;
  items: Array<{ state: CharacterState; chronology: DerivedChronology }>;
  latest?: { state: CharacterState; chronology: DerivedChronology };
}

export function groupStatesByCharacter(
  states: CharacterState[],
  entitiesById: Map<ID, StoryEntity>,
  ctx: MemoryChronologyContext,
): CharacterStateGroup[] {
  const groups = new Map<ID, CharacterStateGroup>();
  for (const state of states) {
    const entity = entitiesById.get(state.characterEntityId);
    const chronology = deriveChronology(state.id, state.storyTime, state.createdAt, ctx, state.sourceIds);
    let group = groups.get(state.characterEntityId);
    if (!group) {
      group = {
        characterEntityId: state.characterEntityId,
        characterName: entity?.canonicalName ?? state.characterEntityId,
        items: [],
      };
      groups.set(state.characterEntityId, group);
    }
    group.items.push({ state, chronology });
  }
  const result = [...groups.values()];
  for (const group of result) {
    group.items.sort((a, b) => compareChronology(a.chronology, b.chronology));
    group.latest = [...group.items].reverse().find(item => item.chronology.timelineId === 'main')
      ?? group.items[group.items.length - 1];
  }
  return result.sort((a, b) => {
    if (b.items.length !== a.items.length) return b.items.length - a.items.length;
    return a.characterName.localeCompare(b.characterName, 'zh');
  });
}

export interface KnowledgeTimelineItem {
  record: CharacterKnowledge;
  chronology: DerivedChronology;
  targetSummary: string;
}

export interface CharacterKnowledgeGroup {
  characterEntityId: ID;
  characterName: string;
  items: KnowledgeTimelineItem[];
}

export function groupKnowledgeByCharacter(
  knowledge: CharacterKnowledge[],
  entitiesById: Map<ID, StoryEntity>,
  factsById: Map<ID, CanonFact>,
  eventsById: Map<ID, StoryEvent>,
  ctx: MemoryChronologyContext,
): CharacterKnowledgeGroup[] {
  const groups = new Map<ID, CharacterKnowledgeGroup>();
  for (const record of knowledge) {
    const entity = entitiesById.get(record.characterEntityId);
    const chronology = deriveChronology(record.id, record.acquiredAtStoryTime, record.createdAt, ctx, record.sourceIds);
    let targetSummary = '';
    if (record.targetFactId) {
      const fact = factsById.get(record.targetFactId);
      if (fact) {
        const subjectName = entitiesById.get(fact.subjectEntityId)?.canonicalName ?? fact.subjectEntityId;
        const objectText = fact.objectEntityId ? (entitiesById.get(fact.objectEntityId)?.canonicalName ?? fact.objectEntityId) : fact.objectValue;
        targetSummary = `正典：${subjectName} · ${fact.predicate} = ${objectText}`;
      } else {
        targetSummary = `事实 ${record.targetFactId}`;
      }
    } else if (record.targetEventId) {
      const event = eventsById.get(record.targetEventId);
      targetSummary = event ? `事件：${event.title}` : `事件 ${record.targetEventId}`;
    }

    let group = groups.get(record.characterEntityId);
    if (!group) {
      group = {
        characterEntityId: record.characterEntityId,
        characterName: entity?.canonicalName ?? record.characterEntityId,
        items: [],
      };
      groups.set(record.characterEntityId, group);
    }
    group.items.push({ record, chronology, targetSummary });
  }
  const result = [...groups.values()];
  for (const group of result) {
    group.items.sort((a, b) => compareChronology(a.chronology, b.chronology));
  }
  return result.sort((a, b) => b.items.length - a.items.length || a.characterName.localeCompare(b.characterName, 'zh'));
}

export interface RelationshipTimelineNode {
  key: string;
  relationshipId: ID;
  eventId?: ID;
  fromEntityId: ID;
  toEntityId: ID;
  fromName: string;
  toName: string;
  relationType: string;
  stage?: string;
  strength?: number;
  status: Relationship['currentStatus'];
  sourceIds: ID[];
  chronology: DerivedChronology;
}

export interface RelationshipDirectionLatest {
  fromEntityId: ID;
  toEntityId: ID;
  fromName: string;
  toName: string;
  relationType: string;
  stage?: string;
  strength?: number;
  status: Relationship['currentStatus'];
}

export interface RelationshipPairGroup {
  pairKey: string;
  entityAId: ID;
  entityBId: ID;
  entityAName: string;
  entityBName: string;
  relationships: Relationship[];
  timeline: RelationshipTimelineNode[];
  latestByDirection: RelationshipDirectionLatest[];
  duplicateDirectionCount: number;
}

export function groupRelationshipsByPair(
  relationships: Relationship[],
  relationshipEvents: RelationshipEvent[],
  entitiesById: Map<ID, StoryEntity>,
  ctx: MemoryChronologyContext,
): RelationshipPairGroup[] {
  const eventsByRelId = new Map<ID, RelationshipEvent[]>();
  for (const relEvent of relationshipEvents) {
    const list = eventsByRelId.get(relEvent.relationshipId) ?? [];
    list.push(relEvent);
    eventsByRelId.set(relEvent.relationshipId, list);
  }

  const pairMap = new Map<string, RelationshipPairGroup>();
  for (const rel of relationships) {
    const [entityAId, entityBId] = rel.fromEntityId <= rel.toEntityId
      ? [rel.fromEntityId, rel.toEntityId]
      : [rel.toEntityId, rel.fromEntityId];
    const pairKey = `${entityAId}::${entityBId}`;
    let group = pairMap.get(pairKey);
    if (!group) {
      group = {
        pairKey,
        entityAId,
        entityBId,
        entityAName: entitiesById.get(entityAId)?.canonicalName ?? entityAId,
        entityBName: entitiesById.get(entityBId)?.canonicalName ?? entityBId,
        relationships: [],
        timeline: [],
        latestByDirection: [],
        duplicateDirectionCount: 0,
      };
      pairMap.set(pairKey, group);
    }
    group.relationships.push(rel);

    const relEvents = eventsByRelId.get(rel.id) ?? [];
    const fromName = entitiesById.get(rel.fromEntityId)?.canonicalName ?? rel.fromEntityId;
    const toName = entitiesById.get(rel.toEntityId)?.canonicalName ?? rel.toEntityId;

    if (relEvents.length > 0) {
      for (const ev of relEvents) {
        const after = ev.afterState ?? {};
        const relationType = typeof after.relationType === 'string' && after.relationType ? after.relationType : rel.relationType;
        const stage = typeof after.currentStage === 'string'
          ? after.currentStage
          : typeof after.stage === 'string' ? after.stage : rel.currentStage;
        const strength = typeof after.strength === 'number' ? after.strength : rel.strength;
        const rawStatus = typeof after.currentStatus === 'string'
          ? after.currentStatus
          : typeof after.status === 'string' ? after.status : rel.currentStatus;
        const status = (rawStatus === 'ended' || rawStatus === 'unknown' ? rawStatus : 'active') as Relationship['currentStatus'];
        const chronology = deriveChronology(ev.id, ev.storyTime, ev.createdAt, ctx, ev.sourceIds);
        group.timeline.push({
          key: `ev:${ev.id}`,
          relationshipId: rel.id,
          eventId: ev.id,
          fromEntityId: rel.fromEntityId,
          toEntityId: rel.toEntityId,
          fromName,
          toName,
          relationType,
          stage,
          strength,
          status,
          sourceIds: ev.sourceIds,
          chronology,
        });
      }
    } else {
      const boundSources = (ctx.sourcesByRecordId.get(rel.id) ?? []).map(s => s.id);
      const chronology = deriveChronology(rel.id, undefined, rel.createdAt, ctx);
      group.timeline.push({
        key: `rel:${rel.id}`,
        relationshipId: rel.id,
        fromEntityId: rel.fromEntityId,
        toEntityId: rel.toEntityId,
        fromName,
        toName,
        relationType: rel.relationType,
        stage: rel.currentStage,
        strength: rel.strength,
        status: rel.currentStatus,
        sourceIds: boundSources,
        chronology,
      });
    }
  }

  const result = [...pairMap.values()];
  for (const group of result) {
    group.timeline.sort((a, b) => compareChronology(a.chronology, b.chronology));

    const directionCounts = new Map<string, number>();
    for (const rel of group.relationships) {
      const dirKey = `${rel.fromEntityId}->${rel.toEntityId}`;
      directionCounts.set(dirKey, (directionCounts.get(dirKey) ?? 0) + 1);
    }
    let dupCount = 0;
    for (const count of directionCounts.values()) {
      if (count > 1) dupCount += count - 1;
    }
    group.duplicateDirectionCount = dupCount;

    const latestMap = new Map<string, RelationshipDirectionLatest>();
    for (const node of group.timeline) {
      const dirKey = `${node.fromEntityId}->${node.toEntityId}`;
      latestMap.set(dirKey, {
        fromEntityId: node.fromEntityId,
        toEntityId: node.toEntityId,
        fromName: node.fromName,
        toName: node.toName,
        relationType: node.relationType,
        stage: node.stage,
        strength: node.strength,
        status: node.status,
      });
    }
    group.latestByDirection = [...latestMap.values()];
  }

  return result.sort((a, b) => {
    if (b.timeline.length !== a.timeline.length) return b.timeline.length - a.timeline.length;
    return `${a.entityAName}${a.entityBName}`.localeCompare(`${b.entityAName}${b.entityBName}`, 'zh');
  });
}

export interface OrganizedPlotThread {
  thread: PlotThread;
  introducedChronology: DerivedChronology;
  payoffChronology?: DerivedChronology;
}

export interface PlotThreadGrouped {
  stats: {
    total: number;
    active: number;
    open: number;
    developing: number;
    resolved: number;
    abandoned: number;
  };
  active: OrganizedPlotThread[];
  resolved: OrganizedPlotThread[];
  abandoned: OrganizedPlotThread[];
}

export function groupPlotThreadsByStatus(
  threads: PlotThread[],
  ctx: MemoryChronologyContext,
): PlotThreadGrouped {
  const stats = { total: threads.length, active: 0, open: 0, developing: 0, resolved: 0, abandoned: 0 };
  const active: OrganizedPlotThread[] = [];
  const resolved: OrganizedPlotThread[] = [];
  const abandoned: OrganizedPlotThread[] = [];

  for (const thread of threads) {
    const introducedChronology = deriveChronology(thread.id, thread.introducedAt, thread.createdAt, ctx, thread.sourceIds);
    const hasPayoff = thread.status === 'resolved' || Boolean(thread.payoffAt) || thread.payoffSourceIds.length > 0;
    const payoffChronology = hasPayoff
      ? deriveChronology(
        `${thread.id}:payoff`,
        thread.payoffAt,
        thread.updatedAt,
        ctx,
        thread.payoffSourceIds,
      )
      : undefined;
    const entry: OrganizedPlotThread = { thread, introducedChronology, payoffChronology };

    if (thread.status === 'open') {
      stats.open += 1;
      stats.active += 1;
      active.push(entry);
    } else if (thread.status === 'developing') {
      stats.developing += 1;
      stats.active += 1;
      active.push(entry);
    } else if (thread.status === 'resolved') {
      stats.resolved += 1;
      resolved.push(entry);
    } else {
      stats.abandoned += 1;
      abandoned.push(entry);
    }
  }

  active.sort((a, b) => compareChronology(a.introducedChronology, b.introducedChronology));
  resolved.sort((a, b) =>
    compareChronology(a.payoffChronology ?? a.introducedChronology, b.payoffChronology ?? b.introducedChronology));
  abandoned.sort((a, b) => compareChronology(a.introducedChronology, b.introducedChronology));

  return { stats, active, resolved, abandoned };
}

export interface EffectiveRelationshipDecision {
  relationship: Relationship;
  dropped?: boolean;
  reason?: string;
}

export function selectEffectiveRelationships(
  relationships: Relationship[],
  relEvents: RelationshipEvent[],
  sources: MemorySource[],
  chapterOrderById: Map<ID, number>,
  time?: StoryTime,
  cutoffChapterNumber?: number,
): EffectiveRelationshipDecision[] {
  const relEventsByRelId = new Map<ID, RelationshipEvent[]>();
  for (const relEvent of relEvents) {
    const list = relEventsByRelId.get(relEvent.relationshipId) ?? [];
    list.push(relEvent);
    relEventsByRelId.set(relEvent.relationshipId, list);
  }

  const sourceMinChapterByRecordId = new Map<ID, number>();
  for (const source of sources) {
    const chapterNum = chapterOrderById.get(source.chapterId);
    if (chapterNum === undefined) continue;
    const prev = sourceMinChapterByRecordId.get(source.recordId);
    if (prev === undefined || chapterNum < prev) {
      sourceMinChapterByRecordId.set(source.recordId, chapterNum);
    }
  }

  const candidates: Array<{ snapshot: Relationship; effectiveOrder: number }> = [];
  const results: EffectiveRelationshipDecision[] = [];

  for (const relationship of relationships) {
    const events = relEventsByRelId.get(relationship.id) ?? [];
    if (!time || events.length === 0) {
      const sourceChapter = sourceMinChapterByRecordId.get(relationship.id);
      if (relationship.currentStatus === 'ended') {
        results.push({ relationship, dropped: true, reason: '关系已结束' });
        continue;
      }
      if (cutoffChapterNumber !== undefined && sourceChapter !== undefined && sourceChapter > cutoffChapterNumber) {
        results.push({ relationship, dropped: true, reason: 'storyTime：关系在此刻之后才出现' });
        continue;
      }
      candidates.push({
        snapshot: relationship,
        effectiveOrder: sourceChapter ?? 0,
      });
      continue;
    }

    const sameTimeline = events
      .filter(ev => ev.storyTime.timelineId === time.timelineId)
      .sort((a, b) => a.storyOrder - b.storyOrder);
    if (!sameTimeline.length) {
      if (relationship.currentStatus === 'ended') {
        results.push({ relationship, dropped: true, reason: '关系已结束' });
      } else {
        candidates.push({
          snapshot: relationship,
          effectiveOrder: sourceMinChapterByRecordId.get(relationship.id) ?? 0,
        });
      }
      continue;
    }

    const pastEvents = sameTimeline.filter(ev => ev.storyOrder <= time.order);
    if (pastEvents.length > 0) {
      const latest = pastEvents[pastEvents.length - 1];
      const state = latest.afterState ?? {};
      const statusRaw = typeof state.currentStatus === 'string'
        ? state.currentStatus
        : typeof state.status === 'string' ? state.status : 'active';
      const currentStatus = (statusRaw === 'ended' || statusRaw === 'unknown' ? statusRaw : 'active') as Relationship['currentStatus'];
      if (currentStatus === 'ended') {
        results.push({ relationship, dropped: true, reason: 'storyTime：关系在此刻已结束' });
        continue;
      }
      const stageRaw = typeof state.currentStage === 'string'
        ? state.currentStage
        : typeof state.stage === 'string' ? state.stage : relationship.currentStage;
      const strengthRaw = typeof state.strength === 'number' ? state.strength : relationship.strength;
      candidates.push({
        snapshot: { ...relationship, currentStage: stageRaw, currentStatus, strength: strengthRaw },
        effectiveOrder: latest.storyOrder,
      });
      continue;
    }

    const firstFuture = sameTimeline[0];
    if (firstFuture.beforeState) {
      const state = firstFuture.beforeState;
      const statusRaw = typeof state.currentStatus === 'string'
        ? state.currentStatus
        : typeof state.status === 'string' ? state.status : 'active';
      if (statusRaw === 'ended' || statusRaw === 'none') {
        results.push({ relationship, dropped: true, reason: 'storyTime：关系在此时刻尚未建立' });
        continue;
      }
      const currentStatus = (statusRaw === 'unknown' ? 'unknown' : 'active') as Relationship['currentStatus'];
      const stageRaw = typeof state.currentStage === 'string'
        ? state.currentStage
        : typeof state.stage === 'string' ? state.stage : undefined;
      const strengthRaw = typeof state.strength === 'number' ? state.strength : undefined;
      candidates.push({
        snapshot: { ...relationship, currentStage: stageRaw, currentStatus, strength: strengthRaw },
        effectiveOrder: firstFuture.storyOrder - 1,
      });
      continue;
    }

    results.push({ relationship, dropped: true, reason: 'storyTime：关系在此刻之后才建立' });
  }

  // 同方向 (from -> to) 多条活跃关系只保留最新一条，避免给写作提示注入过时矛盾阶段
  const winnerByDirection = new Map<string, { snapshot: Relationship; effectiveOrder: number }>();
  for (const cand of candidates) {
    const dirKey = `${cand.snapshot.fromEntityId}::${cand.snapshot.toEntityId}`;
    const prev = winnerByDirection.get(dirKey);
    if (!prev) {
      winnerByDirection.set(dirKey, cand);
      continue;
    }
    const replace = cand.effectiveOrder > prev.effectiveOrder
      || (cand.effectiveOrder === prev.effectiveOrder && cand.snapshot.createdAt >= prev.snapshot.createdAt);
    if (replace) {
      results.push({ relationship: prev.snapshot, dropped: true, reason: '已被该人物对更新的关系阶段取代' });
      winnerByDirection.set(dirKey, cand);
    } else {
      results.push({ relationship: cand.snapshot, dropped: true, reason: '已被该人物对更新的关系阶段取代' });
    }
  }

  for (const winner of winnerByDirection.values()) {
    results.push({ relationship: winner.snapshot });
  }

  return results;
}

export interface MemorySearchResult {
  total: number;
  entities: StoryEntity[];
  facts: Array<{ fact: CanonFact; chronology: DerivedChronology }>;
  events: Array<{ event: StoryEvent; chronology: DerivedChronology }>;
  states: Array<{ state: CharacterState; chronology: DerivedChronology }>;
  knowledge: Array<{ record: CharacterKnowledge; chronology: DerivedChronology; targetSummary: string }>;
  relationships: Relationship[];
  threads: OrganizedPlotThread[];
}

export function searchMemorySnapshot(
  snapshot: MemoryOrganizeSnapshot,
  query: string,
  options?: { entityId?: ID; ctx?: MemoryChronologyContext },
): MemorySearchResult {
  const ctx = options?.ctx ?? buildChronologyContext([], [], snapshot.sources);
  const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const targetEntityId = options?.entityId || undefined;

  const entitiesById = new Map(snapshot.entities.map(entity => [entity.id, entity]));
  const factsById = new Map(snapshot.facts.map(fact => [fact.id, fact]));
  const eventsById = new Map(snapshot.events.map(ev => [ev.id, ev]));

  const entityHitByTerm = terms.map(term => {
    const matched = new Set<ID>();
    for (const ent of snapshot.entities) {
      const hay = [ent.canonicalName, ...ent.aliases].join(' ').toLowerCase();
      if (hay.includes(term)) matched.add(ent.id);
    }
    return matched;
  });

  const matchesRecord = (textParts: Array<string | undefined>, relatedEntityIds: ID[]): boolean => {
    if (targetEntityId && !relatedEntityIds.includes(targetEntityId)) {
      return false;
    }
    if (terms.length === 0) return true;
    const text = textParts.filter(Boolean).join(' ').toLowerCase();
    return terms.every((term, idx) => {
      if (text.includes(term)) return true;
      return relatedEntityIds.some(id => entityHitByTerm[idx].has(id));
    });
  };

  const targetEntity = targetEntityId ? entitiesById.get(targetEntityId) : undefined;
  const targetNames = targetEntity ? [targetEntity.canonicalName, ...targetEntity.aliases].map(n => n.toLowerCase()) : [];

  const entities = snapshot.entities.filter(ent => {
    if (targetEntityId && ent.id !== targetEntityId) return false;
    if (terms.length === 0) return true;
    const hay = [ent.canonicalName, ...ent.aliases, ent.type].join(' ').toLowerCase();
    return terms.every(term => hay.includes(term));
  });

  const facts = snapshot.facts
    .filter(fact => {
      const ids = [fact.subjectEntityId, ...(fact.objectEntityId ? [fact.objectEntityId] : [])];
      const names = ids.map(id => entitiesById.get(id)?.canonicalName);
      return matchesRecord([fact.predicate, fact.objectValue, fact.notes, ...names], ids);
    })
    .map(fact => ({
      fact,
      chronology: deriveChronology(fact.id, fact.validFrom, fact.createdAt, ctx, fact.sourceIds),
    }))
    .sort((a, b) => compareChronology(a.chronology, b.chronology));

  const events = snapshot.events
    .filter(ev => {
      const ids = [...ev.participantEntityIds, ...(ev.locationEntityId ? [ev.locationEntityId] : [])];
      const names = ids.map(id => entitiesById.get(id)?.canonicalName);
      return matchesRecord([ev.title, ev.summary, ev.storyTime.label, ...names], ids);
    })
    .map(event => ({
      event,
      chronology: deriveChronology(event.id, event.storyTime, event.createdAt, ctx, event.sourceIds),
    }))
    .sort((a, b) => compareChronology(a.chronology, b.chronology));

  const states = snapshot.states
    .filter(state => {
      const ids = [state.characterEntityId, ...(state.locationEntityId ? [state.locationEntityId] : []), ...state.inventoryEntityIds];
      const names = ids.map(id => entitiesById.get(id)?.canonicalName);
      return matchesRecord(
        [state.physicalCondition, state.emotionalCondition, ...state.currentGoals, state.storyTime.label, ...names],
        ids,
      );
    })
    .map(state => ({
      state,
      chronology: deriveChronology(state.id, state.storyTime, state.createdAt, ctx, state.sourceIds),
    }))
    .sort((a, b) => compareChronology(a.chronology, b.chronology));

  const knowledge = snapshot.knowledge
    .map(record => {
      const fact = record.targetFactId ? factsById.get(record.targetFactId) : undefined;
      const ev = record.targetEventId ? eventsById.get(record.targetEventId) : undefined;
      const targetSummary = fact
        ? `正典：${entitiesById.get(fact.subjectEntityId)?.canonicalName ?? fact.subjectEntityId} · ${fact.predicate} = ${fact.objectValue}`
        : ev
          ? `事件：${ev.title}`
          : (record.targetFactId ? `事实 ${record.targetFactId}` : `事件 ${record.targetEventId}`);
      return {
        record,
        targetSummary,
        chronology: deriveChronology(record.id, record.acquiredAtStoryTime, record.createdAt, ctx, record.sourceIds),
      };
    })
    .filter(item => {
      const ids = [item.record.characterEntityId, ...item.record.learnedFromEntityIds];
      const names = ids.map(id => entitiesById.get(id)?.canonicalName);
      return matchesRecord([item.targetSummary, item.record.knowledgeStatus, ...names], ids);
    })
    .sort((a, b) => compareChronology(a.chronology, b.chronology));

  const relationships = snapshot.relationships
    .filter(rel => {
      const ids = [rel.fromEntityId, rel.toEntityId];
      const names = ids.map(id => entitiesById.get(id)?.canonicalName);
      return matchesRecord([rel.relationType, rel.currentStage, rel.currentStatus, ...names], ids);
    });

  const threadsGrouped = groupPlotThreadsByStatus(snapshot.threads, ctx);
  const allOrganizedThreads = [...threadsGrouped.active, ...threadsGrouped.resolved, ...threadsGrouped.abandoned];
  const threads = allOrganizedThreads.filter(({ thread }) => {
    const threadText = `${thread.title} ${thread.description} ${thread.expectedPayoff ?? ''} ${thread.introducedAt.label ?? ''} ${thread.payoffAt?.label ?? ''}`.toLowerCase();
    if (targetEntityId && !targetNames.some(name => name && threadText.includes(name))) {
      return false;
    }
    if (terms.length === 0) return true;
    return terms.every(term => threadText.includes(term));
  });

  const total = entities.length
    + facts.length
    + events.length
    + states.length
    + knowledge.length
    + relationships.length
    + threads.length;

  return {
    total,
    entities,
    facts,
    events,
    states,
    knowledge,
    relationships,
    threads,
  };
}
