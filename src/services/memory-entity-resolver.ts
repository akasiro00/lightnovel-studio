import { db } from '../database/db';
import type { EntityType, ID, ProposedRecordType, SourceAnchor, StoryEntity } from '../v2-types';

export type NonCharacterEntityType = Exclude<EntityType, 'character'>;

export interface DeclaredNewEntity {
  name: string;
  type: NonCharacterEntityType;
  aliases?: string[];
}

export interface ResolvableProposal {
  proposedRecordType: ProposedRecordType;
  proposedPayload: Record<string, unknown>;
  sources: SourceAnchor[];
}

const PLACEHOLDER_VALUES = new Set([
  '',
  'none',
  'null',
  'undefined',
  'n/a',
  'na',
  'unknown',
  'unspecified',
  '无',
  '暂无',
  '未知',
  '未指定',
  'なし',
  '不明',
  '該当なし',
]);

const INTERNAL_ID_PATTERN = /^(?:entity_[0-9a-f-]{8,}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;

function isPlaceholder(value: unknown): boolean {
  if (typeof value !== 'string') return value === undefined || value === null;
  return PLACEHOLDER_VALUES.has(value.trim().toLowerCase());
}

function normalizeKey(value: string): string {
  return value.trim().toLowerCase();
}

function cleanOptionalStringField(payload: Record<string, unknown>, key: string): void {
  const val = payload[key];
  if (val === undefined) return;
  if (typeof val !== 'string' || isPlaceholder(val)) {
    delete payload[key];
  } else {
    payload[key] = val.trim();
  }
}

function cleanStringArrayField(payload: Record<string, unknown>, key: string): void {
  const val = payload[key];
  if (!Array.isArray(val)) return;
  const cleaned: string[] = [];
  const seen = new Set<string>();
  for (const item of val) {
    if (typeof item !== 'string' || isPlaceholder(item)) continue;
    const trimmed = item.trim();
    if (!seen.has(trimmed)) {
      seen.add(trimmed);
      cleaned.push(trimmed);
    }
  }
  payload[key] = cleaned;
}

function collectEntityRefs(proposal: ResolvableProposal): string[] {
  const p = proposal.proposedPayload;
  const refs: string[] = [];
  const pushOne = (value: unknown) => {
    if (typeof value === 'string' && !isPlaceholder(value)) refs.push(value.trim());
  };
  const pushMany = (value: unknown) => {
    if (Array.isArray(value)) value.forEach(pushOne);
  };
  switch (proposal.proposedRecordType) {
    case 'canon_fact':
      pushOne(p.subjectEntityId);
      pushOne(p.objectEntityId);
      break;
    case 'story_event':
      pushMany(p.participantEntityIds);
      pushOne(p.locationEntityId);
      break;
    case 'character_state':
      pushOne(p.characterEntityId);
      pushOne(p.locationEntityId);
      pushMany(p.inventoryEntityIds);
      break;
    case 'character_knowledge':
      pushOne(p.characterEntityId);
      pushMany(p.learnedFromEntityIds);
      break;
    case 'relationship':
      pushOne(p.fromEntityId);
      pushOne(p.toEntityId);
      break;
    default:
      break;
  }
  return refs;
}

function sanitizeOptionalFields(recordType: ProposedRecordType, payload: Record<string, unknown>): void {
  if (recordType === 'canon_fact') {
    cleanOptionalStringField(payload, 'objectEntityId');
    cleanOptionalStringField(payload, 'supersedesFactId');
  } else if (recordType === 'story_event') {
    cleanOptionalStringField(payload, 'locationEntityId');
    cleanStringArrayField(payload, 'participantEntityIds');
  } else if (recordType === 'character_state') {
    cleanOptionalStringField(payload, 'eventId');
    cleanOptionalStringField(payload, 'locationEntityId');
    cleanStringArrayField(payload, 'inventoryEntityIds');
  } else if (recordType === 'character_knowledge') {
    cleanOptionalStringField(payload, 'targetFactId');
    cleanOptionalStringField(payload, 'targetEventId');
    cleanOptionalStringField(payload, 'acquiredAtEventId');
    cleanStringArrayField(payload, 'learnedFromEntityIds');
  } else if (recordType === 'plot_thread') {
    cleanOptionalStringField(payload, 'introducedInChapterId');
    cleanOptionalStringField(payload, 'introducedInSceneId');
    cleanStringArrayField(payload, 'payoffSourceIds');
  }
}

export async function resolveMemoryCandidateProposals(
  projectId: ID,
  rawProposals: ResolvableProposal[],
  declaredNewEntities?: DeclaredNewEntity[],
): Promise<{ proposals: ResolvableProposal[]; createdEntities: StoryEntity[] }> {
  const proposals: ResolvableProposal[] = rawProposals.map(item => ({
    ...item,
    proposedPayload: { ...item.proposedPayload },
  }));

  for (const proposal of proposals) {
    sanitizeOptionalFields(proposal.proposedRecordType, proposal.proposedPayload);
  }

  const allRefCandidates = [...new Set(proposals.flatMap(collectEntityRefs))];
  const existingByBulk = allRefCandidates.length ? await db.entities.bulkGet(allRefCandidates) : [];
  const foreignIds = new Set<string>();
  allRefCandidates.forEach((ref, index) => {
    const row = existingByBulk[index];
    if (row && row.projectId !== projectId) {
      foreignIds.add(ref);
    }
  });

  const projectEntities = await db.entities.where('projectId').equals(projectId).toArray();
  const byId = new Map<string, StoryEntity>();
  const byName = new Map<string, StoryEntity>();
  const registerEntity = (entity: StoryEntity) => {
    byId.set(entity.id, entity);
    byName.set(normalizeKey(entity.canonicalName), entity);
    for (const alias of entity.aliases) {
      const key = normalizeKey(alias);
      if (key && !byName.has(key)) byName.set(key, entity);
    }
  };
  projectEntities.forEach(registerEntity);

  const declaredByName = new Map<string, DeclaredNewEntity>();
  if (Array.isArray(declaredNewEntities)) {
    for (const item of declaredNewEntities) {
      if (!item || typeof item.name !== 'string' || isPlaceholder(item.name)) continue;
      const trimmedName = item.name.trim();
      declaredByName.set(normalizeKey(trimmedName), item);
      if (Array.isArray(item.aliases)) {
        for (const alias of item.aliases) {
          if (typeof alias === 'string' && !isPlaceholder(alias)) {
            const key = normalizeKey(alias);
            if (!declaredByName.has(key)) declaredByName.set(key, item);
          }
        }
      }
    }
  }

  const createdEntities: StoryEntity[] = [];

  const ensureNonCharacterEntity = async (
    rawRef: string,
    fallbackType: NonCharacterEntityType,
  ): Promise<string> => {
    const trimmed = rawRef.trim();
    if (!trimmed) return rawRef;
    const direct = byId.get(trimmed);
    if (direct) return direct.id;
    const key = normalizeKey(trimmed);
    const byExistingName = byName.get(key);
    if (byExistingName) return byExistingName.id;

    const declared = declaredByName.get(key);
    const canonicalName = declared?.name.trim() || trimmed;
    const canonicalKey = normalizeKey(canonicalName);
    const existingCanonical = byName.get(canonicalKey);
    if (existingCanonical) return existingCanonical.id;

    const aliases = [...new Set([
      ...(declared?.aliases ?? []).map(a => a.trim()).filter(Boolean),
      ...(canonicalName !== trimmed ? [trimmed] : []),
    ])].filter(a => a !== canonicalName);

    const timestamp = Date.now();
    const record: StoryEntity = {
      id: `entity_${crypto.randomUUID()}`,
      projectId,
      type: declared?.type ?? fallbackType,
      canonicalName,
      aliases,
      profile: {},
      createdAt: timestamp,
      updatedAt: timestamp,
    };
    await db.entities.put(record);
    registerEntity(record);
    createdEntities.push(record);
    return record.id;
  };

  const resolveRef = async (
    rawValue: unknown,
    policy: {
      allowAutoCreate: boolean;
      fallbackType?: NonCharacterEntityType;
      requireDeclaredOrNonUuid?: boolean;
    },
  ): Promise<unknown> => {
    if (typeof rawValue !== 'string' || isPlaceholder(rawValue)) return rawValue;
    const trimmed = rawValue.trim();
    if (foreignIds.has(trimmed)) return trimmed;

    const existing = byId.get(trimmed) ?? byName.get(normalizeKey(trimmed));
    if (existing) return existing.id;

    if (!policy.allowAutoCreate) return trimmed;

    const declared = declaredByName.get(normalizeKey(trimmed));
    if (policy.requireDeclaredOrNonUuid) {
      if (!declared && INTERNAL_ID_PATTERN.test(trimmed)) return trimmed;
    } else if (!declared && policy.fallbackType === undefined) {
      return trimmed;
    }

    if (policy.fallbackType || declared) {
      return ensureNonCharacterEntity(trimmed, policy.fallbackType ?? declared!.type);
    }
    return trimmed;
  };

  const resolveMany = async (
    rawList: unknown,
    policy: Parameters<typeof resolveRef>[1],
  ): Promise<unknown> => {
    if (!Array.isArray(rawList)) return rawList;
    const out: unknown[] = [];
    const seen = new Set<string>();
    for (const item of rawList) {
      const resolved = await resolveRef(item, policy);
      if (typeof resolved === 'string') {
        if (!seen.has(resolved)) {
          seen.add(resolved);
          out.push(resolved);
        }
      } else {
        out.push(resolved);
      }
    }
    return out;
  };

  for (const proposal of proposals) {
    const p = proposal.proposedPayload;
    switch (proposal.proposedRecordType) {
      case 'canon_fact':
        p.subjectEntityId = await resolveRef(p.subjectEntityId, {
          allowAutoCreate: true,
          fallbackType: 'concept',
          requireDeclaredOrNonUuid: true,
        });
        if (p.objectEntityId !== undefined) {
          p.objectEntityId = await resolveRef(p.objectEntityId, {
            allowAutoCreate: true,
            fallbackType: 'concept',
            requireDeclaredOrNonUuid: true,
          });
        }
        break;
      case 'story_event':
        p.participantEntityIds = await resolveMany(p.participantEntityIds, {
          allowAutoCreate: true,
        });
        if (p.locationEntityId !== undefined) {
          p.locationEntityId = await resolveRef(p.locationEntityId, {
            allowAutoCreate: true,
            fallbackType: 'location',
          });
        }
        break;
      case 'character_state':
        p.characterEntityId = await resolveRef(p.characterEntityId, { allowAutoCreate: false });
        if (p.locationEntityId !== undefined) {
          p.locationEntityId = await resolveRef(p.locationEntityId, {
            allowAutoCreate: true,
            fallbackType: 'location',
          });
        }
        p.inventoryEntityIds = await resolveMany(p.inventoryEntityIds, {
          allowAutoCreate: true,
          fallbackType: 'item',
        });
        break;
      case 'character_knowledge':
        p.characterEntityId = await resolveRef(p.characterEntityId, { allowAutoCreate: false });
        p.learnedFromEntityIds = await resolveMany(p.learnedFromEntityIds, {
          allowAutoCreate: true,
        });
        break;
      case 'relationship':
        p.fromEntityId = await resolveRef(p.fromEntityId, { allowAutoCreate: true });
        p.toEntityId = await resolveRef(p.toEntityId, { allowAutoCreate: true });
        break;
      default:
        break;
    }
  }

  return { proposals, createdEntities };
}
