import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '../../src/database/db';
import { sha256Sync } from '../../src/database/hash';
import { candidateService } from '../../src/services/candidate-service';
import { memoryService } from '../../src/services/memory-service';
import { anchorFor, entity, project, resetDatabase, version } from './fixtures';

describe('memory candidate entity resolution and auto-creation', () => {
  beforeEach(resetDatabase);

  it('auto-creates missing location and item entities on candidate acceptance and deduplicates repeated names', async () => {
    const content = '林夜带着银钥匙走进旧钟楼，随后又在旧钟楼二层点亮了提灯。';
    const doc = await version(content);
    await db.projects.put(project());
    await db.entities.put({
      ...entity('char-linye', '林夜', 'project-a', 'character'),
      aliases: ['小夜'],
      profile: { role: '主角', relations: [] },
    });
    await db.documentVersions.put(doc);

    const anchor1 = await anchorFor(doc, '林夜带着银钥匙走进旧钟楼');
    const anchor2 = await anchorFor(doc, '在旧钟楼二层点亮了提灯');

    const createdCandidate = await candidateService.create({
      projectId: 'project-a',
      taskType: 'memory_extract',
      targetType: 'memory',
      targetId: doc.id,
      baseVersionId: doc.id,
      payload: {
        newEntities: [
          { name: '旧钟楼', type: 'location', aliases: ['钟楼废墟'] },
          { name: '提灯', type: 'item' },
        ],
        proposals: [
          {
            proposedRecordType: 'story_event',
            proposedPayload: {
              title: '潜入钟楼',
              summary: '林夜携带银钥匙进入旧钟楼',
              storyTime: { timelineId: 'main', order: 1 },
              participantEntityIds: ['小夜'],
              locationEntityId: '旧钟楼',
            },
            sources: [anchor1],
          },
          {
            proposedRecordType: 'character_state',
            proposedPayload: {
              characterEntityId: '林夜',
              storyTime: { timelineId: 'main', order: 1 },
              locationEntityId: '钟楼废墟',
              inventoryEntityIds: ['银钥匙', '提灯', '无'],
              currentGoals: ['调查二层'],
            },
            sources: [anchor2],
          },
        ],
      },
    });

    const accepted = await candidateService.accept(createdCandidate.id);
    expect(accepted.status).toBe('partially_accepted');

    const proposals = await db.memoryProposals.where('projectId').equals('project-a').toArray();
    expect(proposals).toHaveLength(2);
    expect(proposals.every(p => p.status === 'pending')).toBe(true);

    const allEntities = await db.entities.where('projectId').equals('project-a').toArray();
    const characters = allEntities.filter(e => e.type === 'character');
    const locations = allEntities.filter(e => e.type === 'location');
    const items = allEntities.filter(e => e.type === 'item');
    expect(characters).toHaveLength(1);
    expect(locations).toHaveLength(1);
    expect(locations[0].canonicalName).toBe('旧钟楼');
    expect(items.map(i => i.canonicalName).sort()).toEqual(['提灯', '银钥匙']);

    const eventPayload = proposals.find(p => p.proposedRecordType === 'story_event')!.proposedPayload as {
      participantEntityIds: string[];
      locationEntityId: string;
    };
    expect(eventPayload.participantEntityIds).toEqual(['char-linye']);
    expect(eventPayload.locationEntityId).toBe(locations[0].id);

    const statePayload = proposals.find(p => p.proposedRecordType === 'character_state')!.proposedPayload as {
      characterEntityId: string;
      locationEntityId: string;
      inventoryEntityIds: string[];
    };
    expect(statePayload.characterEntityId).toBe('char-linye');
    expect(statePayload.locationEntityId).toBe(locations[0].id);
    expect(statePayload.inventoryEntityIds).toHaveLength(2);
    expect(new Set(statePayload.inventoryEntityIds)).toEqual(new Set(items.map(i => i.id)));
  });

  it('auto-creates declared organization/concept/creature entities, cleans placeholder optional refs, and maps canon facts', async () => {
    const content = '圣堂骑士团守卫着禁忌魔石，林夜凝视着那块石碑。';
    const doc = await version(content);
    await db.projects.put(project());
    await db.entities.put(entity('char-linye', '林夜', 'project-a', 'character'));
    await db.documentVersions.put(doc);

    const anchor = await anchorFor(doc, '圣堂骑士团守卫着禁忌魔石');
    const cand = await candidateService.create({
      projectId: 'project-a',
      taskType: 'memory_extract',
      targetType: 'memory',
      targetId: doc.id,
      baseVersionId: doc.id,
      payload: {
        newEntities: [
          { name: '圣堂骑士团', type: 'organization', aliases: ['骑士团'] },
          { name: '禁忌魔石', type: 'item' },
        ],
        proposals: [
          {
            proposedRecordType: 'canon_fact',
            proposedPayload: {
              subjectEntityId: '骑士团',
              predicate: '职责',
              objectValue: '守卫禁忌魔石',
              objectEntityId: '无',
              supersedesFactId: '',
              importance: 'high',
            },
            sources: [anchor],
          },
          {
            proposedRecordType: 'canon_fact',
            proposedPayload: {
              subjectEntityId: '古旧石碑',
              predicate: '材质',
              objectValue: '黑曜石',
              importance: 'normal',
            },
            sources: [anchor],
          },
        ],
      },
    });

    await candidateService.accept(cand.id);
    const proposals = await db.memoryProposals.where('projectId').equals('project-a').toArray();
    expect(proposals).toHaveLength(2);
    expect(proposals.every(p => p.status === 'pending')).toBe(true);

    const entities = await db.entities.where('projectId').equals('project-a').toArray();
    const org = entities.find(e => e.canonicalName === '圣堂骑士团');
    const stone = entities.find(e => e.canonicalName === '古旧石碑');
    expect(org?.type).toBe('organization');
    expect(stone?.type).toBe('concept');
    const firstPayload = proposals[0].proposedPayload as Record<string, unknown>;
    expect(firstPayload.objectEntityId).toBeUndefined();
    expect(firstPayload.supersedesFactId).toBeUndefined();
  });

  it('keeps rejecting foreign-project entity IDs as invalid and rolls back auto-created entities on error', async () => {
    const content = '林夜前往迷雾港口，却遇到了他作角色。';
    const doc = await version(content);
    await db.projects.bulkPut([project('project-a'), project('project-b')]);
    await db.entities.put(entity('foreign-char', '他作角色', 'project-b', 'character'));
    await db.documentVersions.put(doc);

    const anchor = await anchorFor(doc, '遇到了他作角色');
    const badCandidate = await candidateService.create({
      projectId: 'project-a',
      taskType: 'memory_extract',
      targetType: 'memory',
      targetId: doc.id,
      baseVersionId: doc.id,
      payload: {
        proposals: [{
          proposedRecordType: 'canon_fact',
          proposedPayload: {
            subjectEntityId: 'foreign-char',
            predicate: '出现',
            objectValue: '迷雾港口',
          },
          sources: [anchor],
        }],
      },
    });

    const acceptedBad = await candidateService.accept(badCandidate.id);
    expect(acceptedBad.status).toBe('invalid');
    const invalidProps = await db.memoryProposals.where('candidateId').equals(badCandidate.id).toArray();
    expect(invalidProps[0].status).toBe('invalid');
    expect(invalidProps[0].validationErrors?.join('')).toContain('其他作品');

    // Rollback test: if createProposal throws mid-transaction, newly created location entity is also rolled back
    const txContent = '第一段。第二段。';
    const txDoc = {
      ...doc,
      id: 'version-tx',
      revision: 2,
      content: txContent,
      contentHash: sha256Sync(txContent),
      wordCount: txContent.length,
    };
    await db.documentVersions.put(txDoc);
    const txAnchor = await anchorFor(txDoc, '第一段。');
    const rollbackCand = await candidateService.create({
      projectId: 'project-a',
      taskType: 'memory_extract',
      targetType: 'memory',
      targetId: txDoc.id,
      baseVersionId: txDoc.id,
      payload: {
        proposals: [{
          proposedRecordType: 'story_event',
          proposedPayload: {
            title: '事件',
            summary: '描述',
            storyTime: { timelineId: 'main', order: 1 },
            participantEntityIds: [],
            locationEntityId: '临时港口',
          },
          sources: [txAnchor],
        }],
      },
    });

    const spy = vi.spyOn(memoryService, 'createProposal').mockRejectedValueOnce(new Error('db write abort'));
    await expect(candidateService.accept(rollbackCand.id)).rejects.toThrow('db write abort');
    spy.mockRestore();

    const entitiesInA = await db.entities.where('projectId').equals('project-a').toArray();
    expect(entitiesInA.some(e => e.canonicalName === '临时港口')).toBe(false);
    expect((await db.aiCandidates.get(rollbackCand.id))?.status).toBe('pending');
  });
});
