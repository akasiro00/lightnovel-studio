import { beforeEach, describe, expect, it } from 'vitest';
import { db } from '../../src/database/db';
import { ProjectRepository } from '../../src/database/project-repository';
import { BackupService } from '../../src/services/backup-service';
import { memoryService } from '../../src/services/memory-service';
import { makeCharacter, makeProject } from '../database/fixtures';
import { anchorFor, candidate, chapter, entity, project, resetDatabase, version } from './fixtures';

describe('canonical memory acceptance', () => {
  beforeEach(resetDatabase);

  it('uses the unified entity row and confirms a validated fact atomically', async () => {
    const document = await version('洛晴持有银钥匙。');
    await db.projects.put(project());
    await db.entities.put(entity('char-luo', '洛晴'));
    await db.documentVersions.put(document);
    await db.aiCandidates.put(candidate());
    const proposal = await memoryService.createProposal({
      projectId: 'project-a', candidateId: 'candidate-a', proposedRecordType: 'canon_fact',
      proposedPayload: { subjectEntityId: 'char-luo', predicate: 'owns', objectValue: '银钥匙', importance: 'high' },
      sources: [await anchorFor(document, '洛晴持有银钥匙。')],
    });
    const accepted = await memoryService.reviewProposal(proposal.id, { action: 'accept' });
    const fact = await db.canonFacts.get(accepted.acceptedRecordId!);
    expect(fact).toMatchObject({ subjectEntityId: 'char-luo', status: 'confirmed', objectValue: '银钥匙' });
    expect((await db.entities.get('char-luo'))?.canonicalName).toBe('洛晴');
    expect((await db.memorySources.get(proposal.sourceIds[0]))?.recordId).toBe(fact?.id);
  });

  it('preserves the domain status of an accepted plot thread', async () => {
    const document = await version('钟楼的裂纹仍未解释。');
    await db.projects.put(project());
    await db.documentVersions.put(document);
    await db.aiCandidates.put(candidate());
    const proposal = await memoryService.createProposal({
      projectId: 'project-a', candidateId: 'candidate-a', proposedRecordType: 'plot_thread',
      proposedPayload: { type: 'mystery', title: '钟楼裂纹', description: '来源不明', introducedAt: { timelineId: 'main', order: 2 }, status: 'open', payoffSourceIds: [] },
      sources: [await anchorFor(document, '钟楼的裂纹仍未解释。')],
    });
    const accepted = await memoryService.reviewProposal(proposal.id, { action: 'accept' });
    expect((await db.plotThreads.get(accepted.acceptedRecordId!))?.status).toBe('open');
  });

  it('creates non-character entities while preserving an existing character profile on edit', async () => {
    await db.projects.put(project());
    const character = { ...entity('char-luo', '洛晴'), profile: { role: '主角', relations: [] } };
    await db.entities.put(character);
    await memoryService.upsertEntity('project-a', { id: 'char-luo', type: 'character', canonicalName: '洛晴', aliases: ['小晴'] });
    const location = await memoryService.upsertEntity('project-a', { type: 'location', canonicalName: '雾港', aliases: ['北港'] });
    expect((await db.entities.get('char-luo'))?.profile).toEqual(character.profile);
    expect(location).toMatchObject({ type: 'location', canonicalName: '雾港', aliases: ['北港'] });
    await expect(memoryService.upsertEntity('project-a', { type: 'item', canonicalName: '北港', aliases: [] })).rejects.toThrow('已属于实体');
  });

  it('rejects a proposal that references an entity in another project', async () => {
    const document = await version('洛晴拿着钥匙。');
    await db.projects.bulkPut([project(), project('project-b')]);
    await db.entities.put(entity('foreign', '他作角色', 'project-b'));
    await db.documentVersions.put(document);
    await db.aiCandidates.put(candidate());
    const proposal = await memoryService.createProposal({
      projectId: 'project-a', candidateId: 'candidate-a', proposedRecordType: 'canon_fact',
      proposedPayload: { subjectEntityId: 'foreign', predicate: 'owns', objectValue: '钥匙', importance: 'normal' },
      sources: [await anchorFor(document, '洛晴拿着钥匙。')],
    });
    expect(proposal.status).toBe('invalid');
    expect(proposal.validationErrors?.join('')).toContain('其他作品');
  });

  it('creates a reviewable manual proposal from an exact immutable-version quote', async () => {
    const document = await version('远处的钟楼在午夜敲响。');
    await db.projects.put(project());
    await db.entities.put(entity('tower', '钟楼', 'project-a', 'location'));
    await db.documentVersions.put(document);
    const proposal = await memoryService.createManualProposal({
      projectId: 'project-a', proposedRecordType: 'canon_fact',
      proposedPayload: { subjectEntityId: 'tower', predicate: 'rings_at', objectValue: '午夜', importance: 'normal' },
      documentVersionId: document.id, quote: '钟楼在午夜敲响', startOffset: 3,
    });
    expect(proposal.status).toBe('pending');
    expect(proposal.sourceIds).toHaveLength(1);
    expect((await db.memorySources.get(proposal.sourceIds[0]))?.anchor.quote).toBe('钟楼在午夜敲响');
  });

  it('imports author relationship notes without creating a second character identity', async () => {
    const book = makeProject(1);
    book.id = 'project-a';
    book.characters = [
      { ...makeCharacter('from'), relations: [{ name: '明夏', type: '盟友', feeling: '信任' }] },
      { ...makeCharacter('to'), name: '明夏' },
    ];
    await new ProjectRepository(db).saveAggregate(book);
    const result = await memoryService.importRelationshipsFromAuthorNotes('project-a', 'from');
    expect(result.created).toHaveLength(1);
    expect(result.created[0]).toMatchObject({ fromEntityId: 'from', toEntityId: 'to', relationType: '盟友' });
    expect(result.created[0]).toHaveProperty('provenance', { kind: 'author_note', entityId: 'from' });
    expect(await db.entities.count()).toBe(2);

    const backups = new BackupService(db);
    const backup = await backups.exportProject('project-a');
    const parsed = await backups.parseBackup(JSON.stringify(backup));
    expect(parsed.warnings).toEqual([]);
    const copy = await backups.importBackup(parsed.backup, { mode: 'copy' });
    const copied = (await backups.exportProject(copy.projectId)).project;
    const author = copied.entities.find(row => row.canonicalName === '洛晴')!;
    expect(author.id).not.toBe('from');
    expect(copied.relationships).toMatchObject([{
      fromEntityId: author.id, provenance: { kind: 'author_note', entityId: author.id },
    }]);
  });

  it('repairs anomalous date-encoded storyOrders across memory tables idempotently while keeping valid flashbacks', async () => {
    const v15 = await version('第十五章莉子对话。', 'project-a', 'c15', 'v15');
    const v30 = await version('第三十章初诣。', 'project-a', 'c30', 'v30');
    const v58 = await version('第五十八章回忆第25章。', 'project-a', 'c58', 'v58');
    await db.projects.put(project());
    await db.chapters.bulkPut([
      { ...chapter('project-a', 'c15', v15.content), order: 14, viewNumber: 15, currentVersionId: v15.id },
      { ...chapter('project-a', 'c30', v30.content), order: 29, viewNumber: 30, currentVersionId: v30.id },
      { ...chapter('project-a', 'c58', v58.content), order: 57, viewNumber: 58, currentVersionId: v58.id },
    ]);
    await db.documentVersions.bulkPut([v15, v30, v58]);
    await db.entities.put(entity('char-luo', '洛晴'));

    const now = Date.now();
    await db.memorySources.bulkPut([
      { id: 'ms-st-15', projectId: 'project-a', anchor: await anchorFor(v15, '第十五章莉子对话。'), documentVersionId: v15.id, chapterId: 'c15', paragraphIndex: 0, recordType: 'character_state', recordId: 'st-15', createdAt: now, updatedAt: now },
      { id: 'ms-st-30', projectId: 'project-a', anchor: await anchorFor(v30, '第三十章初诣。'), documentVersionId: v30.id, chapterId: 'c30', paragraphIndex: 0, recordType: 'character_state', recordId: 'st-30', createdAt: now, updatedAt: now },
      { id: 'ms-st-58', projectId: 'project-a', anchor: await anchorFor(v58, '第五十八章回忆第25章。'), documentVersionId: v58.id, chapterId: 'c58', paragraphIndex: 0, recordType: 'character_state', recordId: 'st-58', createdAt: now, updatedAt: now },
      { id: 'ms-ev-30', projectId: 'project-a', anchor: await anchorFor(v30, '第三十章初诣。'), documentVersionId: v30.id, chapterId: 'c30', paragraphIndex: 0, recordType: 'story_event', recordId: 'ev-30', createdAt: now, updatedAt: now },
    ]);

    await db.characterStates.bulkPut([
      {
        id: 'st-15', projectId: 'project-a', characterEntityId: 'char-luo',
        storyTime: { timelineId: 'main', order: 201607, label: '2016年7月' }, timelineId: 'main', storyOrder: 201607,
        currentGoals: [], inventoryEntityIds: [], status: 'confirmed', sourceIds: ['ms-st-15'], createdAt: now, updatedAt: now,
      },
      {
        id: 'st-30', projectId: 'project-a', characterEntityId: 'char-luo',
        storyTime: { timelineId: 'main', order: 20170101, label: '2017年1月1日' }, timelineId: 'main', storyOrder: 20170101,
        currentGoals: [], inventoryEntityIds: [], status: 'confirmed', sourceIds: ['ms-st-30'], createdAt: now, updatedAt: now,
      },
      {
        id: 'st-58', projectId: 'project-a', characterEntityId: 'char-luo',
        storyTime: { timelineId: 'main', order: 25, label: '第25章回忆' }, timelineId: 'main', storyOrder: 25,
        currentGoals: [], inventoryEntityIds: [], status: 'confirmed', sourceIds: ['ms-st-58'], createdAt: now, updatedAt: now,
      },
    ]);
    await db.storyEvents.put({
      id: 'ev-30', projectId: 'project-a', title: '神社初诣', summary: '一起参拜',
      storyTime: { timelineId: 'main', order: 20170101, label: '2017年1月1日' }, timelineId: 'main', storyOrder: 20170101,
      participantEntityIds: ['char-luo'], status: 'confirmed', sourceIds: ['ms-ev-30'], createdAt: now, updatedAt: now,
    });

    const firstRun = await memoryService.repairAnomalousStoryOrders('project-a');
    expect(firstRun).toEqual({
      updatedStates: 2,
      updatedEvents: 1,
      updatedFacts: 0,
      updatedKnowledge: 0,
      updatedThreads: 0,
      totalUpdated: 3,
    });

    expect((await db.characterStates.get('st-15'))?.storyOrder).toBe(15);
    expect((await db.characterStates.get('st-15'))?.storyTime.order).toBe(15);
    expect((await db.characterStates.get('st-15'))?.storyTime.label).toBe('2016年7月');
    expect((await db.characterStates.get('st-30'))?.storyOrder).toBe(30);
    expect((await db.characterStates.get('st-58'))?.storyOrder).toBe(25);
    expect((await db.storyEvents.get('ev-30'))?.storyOrder).toBe(30);

    const secondRun = await memoryService.repairAnomalousStoryOrders('project-a');
    expect(secondRun.totalUpdated).toBe(0);
  });
});

