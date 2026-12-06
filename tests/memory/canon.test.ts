import { beforeEach, describe, expect, it } from 'vitest';
import { db } from '../../src/database/db';
import { memoryService } from '../../src/services/memory-service';
import { anchorFor, candidate, entity, project, resetDatabase, version } from './fixtures';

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
    await db.projects.put(project());
    await db.entities.bulkPut([
      { ...entity('from', '洛晴'), profile: { relations: [{ name: '明夏', type: '盟友', feeling: '信任' }] } },
      entity('to', '明夏'),
    ]);
    const result = await memoryService.importRelationshipsFromAuthorNotes('project-a', 'from');
    expect(result.created).toHaveLength(1);
    expect(result.created[0]).toMatchObject({ fromEntityId: 'from', toEntityId: 'to', relationType: '盟友' });
    expect(result.created[0]).toHaveProperty('provenance', { kind: 'author_note', entityId: 'from' });
    expect(await db.entities.count()).toBe(2);
  });
});

