import { beforeEach, describe, expect, it } from 'vitest';
import { db } from '../../src/database/db';
import { memoryService } from '../../src/services/memory-service';
import { anchorFor, candidate, entity, project, resetDatabase, version } from './fixtures';

describe('proposal review transactions', () => {
  beforeEach(resetDatabase);

  async function pendingFact() {
    const document = await version('洛晴拿到了钥匙。');
    await db.projects.put(project());
    await db.entities.put(entity('pov', '洛晴'));
    await db.documentVersions.put(document);
    await db.aiCandidates.put(candidate());
    return memoryService.createProposal({
      projectId: 'project-a', candidateId: 'candidate-a', proposedRecordType: 'canon_fact',
      proposedPayload: { subjectEntityId: 'pov', predicate: 'owns', objectValue: '钥匙', importance: 'normal' },
      sources: [await anchorFor(document, '洛晴拿到了钥匙。')],
    });
  }

  it('rolls memory, source reassignment, and proposal status back together', async () => {
    const proposal = await pendingFact();
    const fail = () => { throw new Error('simulated write failure'); };
    db.canonFacts.hook('creating').subscribe(fail);
    await expect(memoryService.reviewProposal(proposal.id, { action: 'accept' })).rejects.toThrow('simulated');
    db.canonFacts.hook('creating').unsubscribe(fail);
    expect((await db.memoryProposals.get(proposal.id))?.status).toBe('pending');
    expect((await db.memorySources.get(proposal.sourceIds[0]))?.recordId).toBe(proposal.id);
    expect(await db.canonFacts.count()).toBe(0);
  });

  it('allows bulk acceptance only for low-risk pending proposals', async () => {
    const proposal = await pendingFact();
    await db.memoryProposals.update(proposal.id, { risk: 'high' });
    await expect(memoryService.bulkAcceptLowRisk('project-a', [proposal.id])).rejects.toThrow('低风险');
    expect((await db.memoryProposals.get(proposal.id))?.status).toBe('pending');
  });

  it('records edited acceptance and rejection without deleting the audit proposal or source', async () => {
    const editedProposal = await pendingFact();
    const edited = await memoryService.reviewProposal(editedProposal.id, {
      action: 'edit',
      editedPayload: { subjectEntityId: 'pov', predicate: 'owns', objectValue: '银钥匙', importance: 'high' },
      note: '作者纠正材质',
    });
    expect(edited).toMatchObject({ status: 'edited', reviewNote: '作者纠正材质' });
    expect((await db.canonFacts.get(edited.acceptedRecordId!))?.objectValue).toBe('银钥匙');
    expect((await db.memorySources.get(edited.sourceIds[0]))?.recordId).toBe(edited.acceptedRecordId);

    await db.aiCandidates.put(candidate('project-a', 'candidate-b'));
    const document = await db.documentVersions.get('version-a');
    const rejectedProposal = await memoryService.createProposal({
      projectId: 'project-a', candidateId: 'candidate-b', proposedRecordType: 'canon_fact',
      proposedPayload: { subjectEntityId: 'pov', predicate: 'likes', objectValue: '雨', importance: 'low' },
      sources: [await anchorFor(document!, '洛晴拿到了钥匙。')],
    });
    const rejected = await memoryService.reviewProposal(rejectedProposal.id, { action: 'reject', note: '正文并未支持喜好' });
    expect(rejected).toMatchObject({ status: 'rejected', reviewNote: '正文并未支持喜好' });
    expect((await db.memorySources.get(rejected.sourceIds[0]))?.recordId).toBe(rejected.id);
  });

  it('applies AI audit findings with monotonic risk escalation and project isolation', async () => {
    const lowProposal = await pendingFact();
    await db.aiCandidates.put(candidate('project-a', 'candidate-b'));
    const document = await db.documentVersions.get('version-a');
    const highProposal = await memoryService.createProposal({
      projectId: 'project-a',
      candidateId: 'candidate-b',
      proposedRecordType: 'canon_fact',
      proposedPayload: { subjectEntityId: 'pov', predicate: 'owns', objectValue: '旧钥匙', importance: 'high' },
      sources: [await anchorFor(document!, '洛晴拿到了钥匙。')],
    });
    await db.memoryProposals.update(highProposal.id, { risk: 'high' });

    const updated = await memoryService.applyAuditFindings(
      'project-a',
      [lowProposal.id, highProposal.id],
      [
        { proposalIndex: 0, risk: 'high', reason: '缺少时间限制' },
        { proposalIndex: 1, risk: 'low', reason: 'AI 认为风险较低' },
      ],
    );
    expect(updated).toHaveLength(2);
    const reloadedLow = await db.memoryProposals.get(lowProposal.id);
    const reloadedHigh = await db.memoryProposals.get(highProposal.id);
    expect(reloadedLow?.risk).toBe('high');
    expect(reloadedLow?.status).toBe('pending');
    expect(reloadedLow?.note).toContain('AI 审计 [high]：缺少时间限制');
    expect(reloadedHigh?.risk).toBe('high');
    expect(reloadedHigh?.status).toBe('pending');
    expect(await db.canonFacts.count()).toBe(0);

    await expect(
      memoryService.applyAuditFindings('other-project', [lowProposal.id], [{ proposalIndex: 0, risk: 'critical', reason: 'x' }]),
    ).rejects.toThrow('其他作品');
  });

  it('supports chunked bulkAcceptLowRisk with progress reporting and deduplicated candidate status refresh', async () => {
    const sentences = ['钥匙在桌上。', '门锁是铜制的。', '窗外下着细雨。', '怀表停在三点。', '壁炉还有余温。'];
    const document = await version(sentences.join(''));
    await db.projects.put(project());
    await db.entities.put(entity('pov', '洛晴'));
    await db.documentVersions.put(document);
    await db.aiCandidates.put(candidate());

    const proposalIds: string[] = [];
    for (let i = 0; i < sentences.length; i++) {
      const created = await memoryService.createProposal({
        projectId: 'project-a',
        candidateId: 'candidate-a',
        proposedRecordType: 'canon_fact',
        proposedPayload: { subjectEntityId: 'pov', predicate: `clue_${i}`, objectValue: sentences[i], importance: 'normal' },
        sources: [await anchorFor(document, sentences[i])],
      });
      proposalIds.push(created.id);
    }

    const progressEvents: Array<{ completed: number; total: number }> = [];
    const reviewed = await memoryService.bulkAcceptLowRisk('project-a', proposalIds, {
      chunkSize: 2,
      onProgress: progress => progressEvents.push(progress),
    });

    expect(reviewed).toHaveLength(5);
    expect(reviewed.every(item => item.status === 'accepted')).toBe(true);
    expect(progressEvents).toEqual([
      { completed: 2, total: 5 },
      { completed: 4, total: 5 },
      { completed: 5, total: 5 },
    ]);
    expect(await db.canonFacts.count()).toBe(5);
    for (const item of reviewed) {
      expect(item.acceptedRecordId).toBeTruthy();
      expect((await db.memorySources.get(item.sourceIds[0]))?.recordId).toBe(item.acceptedRecordId);
    }
    expect((await db.aiCandidates.get('candidate-a'))?.status).toBe('accepted');
  });

  it('supports bulkReject with project isolation and rejects non-pending proposals', async () => {
    const first = await pendingFact();
    await db.aiCandidates.put(candidate('project-a', 'candidate-b'));
    const document = await db.documentVersions.get('version-a');
    const second = await memoryService.createProposal({
      projectId: 'project-a',
      candidateId: 'candidate-b',
      proposedRecordType: 'canon_fact',
      proposedPayload: { subjectEntityId: 'pov', predicate: 'owns', objectValue: '日记本', importance: 'normal' },
      sources: [await anchorFor(document!, '洛晴拿到了钥匙。')],
    });

    const rejected = await memoryService.bulkReject('project-a', [first.id, second.id], '不需要');
    expect(rejected).toHaveLength(2);
    expect(rejected.every(item => item.status === 'rejected' && item.reviewNote === '不需要')).toBe(true);
    expect((await db.memorySources.get(first.sourceIds[0]))?.recordId).toBe(first.id);
    expect((await db.memorySources.get(second.sourceIds[0]))?.recordId).toBe(second.id);
    expect((await db.aiCandidates.get('candidate-a'))?.status).toBe('rejected');
    expect((await db.aiCandidates.get('candidate-b'))?.status).toBe('rejected');

    await expect(memoryService.bulkReject('project-a', [first.id])).rejects.toThrow('待审核');
    await expect(memoryService.bulkReject('other-project', [first.id])).rejects.toThrow('其他作品');
  });
});

