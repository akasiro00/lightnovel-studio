import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../src/llm', () => ({
  gen: vi.fn(),
  genWithMeta: vi.fn(),
  clearGenerationResults: vi.fn(),
  consumeGenerationResults: vi.fn(() => ({})),
}));

import { genWithMeta } from '../../src/llm';
import { db } from '../../src/database/db';
import { sha256Sync } from '../../src/database/hash';
import {
  plotThreadSchema,
  relationshipEventSchema,
  relationshipSchema,
} from '../../src/database/schemas';
import { memoryService } from '../../src/services/memory-service';
import { BackupService } from '../../src/services/backup-service';
import { contextBuilder } from '../../src/services/context-builder';
import { analyzePlotThreadsReconciliation } from '../../src/services/thread-reconcile-service';
import { anchorFor, candidate, entity, project, resetDatabase, version } from './fixtures';

describe('plot thread reconciliation and relationship consolidation', () => {
  beforeEach(async () => {
    await resetDatabase();
    vi.mocked(genWithMeta).mockReset();
  });

  it('updates plot thread resolution time and merges duplicate threads while matching strict schemas', async () => {
    const emptyHash = sha256Sync('');
    await db.projects.put({ ...project(), schemaVersion: 4, aggregateHash: emptyHash });
    await db.volumes.put({
      id: 'volume-1', projectId: 'project-a', order: 0, viewNumber: 1, title: '第1卷', outline: '', outlineStale: false, targetChapterCount: 2, createdAt: 1, updatedAt: 1,
    });
    await db.chapters.bulkPut([
      { id: 'c1', projectId: 'project-a', volumeId: 'volume-1', order: 0, viewNumber: 1, title: '第1章', summary: '', outlineStale: false, content: '', contentHash: emptyHash, wordCount: 0, status: 'draft', createdAt: 1, updatedAt: 1 },
      { id: 'c2', projectId: 'project-a', volumeId: 'volume-1', order: 1, viewNumber: 2, title: '第2章', summary: '', outlineStale: false, content: '', contentHash: emptyHash, wordCount: 0, status: 'draft', createdAt: 1, updatedAt: 1 },
    ]);
    const doc1 = await version('悠真在咖啡店拾到了那把铜钥匙。', 'project-a', 'c1', 'v1');
    const doc2 = await version('悠真确认钥匙能打开旧仓库的锁。', 'project-a', 'c2', 'v2');
    await db.documentVersions.bulkPut([doc1, doc2]);
    await db.aiCandidates.bulkPut([candidate('project-a', 'cand-1'), candidate('project-a', 'cand-2')]);

    const p1 = await memoryService.createProposal({
      projectId: 'project-a',
      candidateId: 'cand-1',
      proposedRecordType: 'plot_thread',
      proposedPayload: {
        type: 'foreshadowing',
        title: '旧仓库钥匙',
        description: '第1章拾到的神秘铜钥匙',
        introducedAt: { timelineId: 'main', order: 1, label: '第1章' },
        status: 'open',
      },
      sources: [await anchorFor(doc1, '悠真在咖啡店拾到了那把铜钥匙。')],
    });
    const p2 = await memoryService.createProposal({
      projectId: 'project-a',
      candidateId: 'cand-2',
      proposedRecordType: 'plot_thread',
      proposedPayload: {
        type: 'foreshadowing',
        title: '铜钥匙的用途',
        description: '第2章再度提及钥匙用途',
        introducedAt: { timelineId: 'main', order: 2, label: '第2章' },
        status: 'open',
      },
      sources: [await anchorFor(doc2, '悠真确认钥匙能打开旧仓库的锁。')],
    });

    const acc1 = await memoryService.reviewProposal(p1.id, { action: 'accept' });
    const acc2 = await memoryService.reviewProposal(p2.id, { action: 'accept' });
    const keepId = acc1.acceptedRecordId!;
    const dupId = acc2.acceptedRecordId!;

    const merged = await memoryService.mergePlotThreads('project-a', keepId, [dupId], {
      descriptionAppend: '【合并】同一把钥匙线',
    });
    expect(plotThreadSchema.parse(merged).sourceIds).toHaveLength(2);
    expect(await db.plotThreads.count()).toBe(1);
    const mergedProposal = await db.memoryProposals.get(p2.id);
    expect(mergedProposal?.acceptedRecordId).toBe(keepId);
    const backupAfterMerge = await new BackupService(db).exportProject('project-a');
    expect(backupAfterMerge.project.plotThreads).toHaveLength(1);
    const sources = await db.memorySources.where('recordId').equals(keepId).toArray();
    expect(sources).toHaveLength(2);

    const resolved = await memoryService.updatePlotThreadStatus('project-a', keepId, {
      status: 'resolved',
      payoffAt: { timelineId: 'main', order: 10, label: '第10章·开启密室' },
      descriptionAppend: '【回收】第10章终于打开',
    });
    expect(plotThreadSchema.parse(resolved)).toMatchObject({
      status: 'resolved',
      payoffAt: { timelineId: 'main', order: 10, label: '第10章·开启密室' },
    });

    const reopened = await memoryService.updatePlotThreadStatus('project-a', keepId, { status: 'open' });
    expect(plotThreadSchema.parse(reopened).payoffAt).toBeUndefined();
  });

  it('auto-resolves existing plot thread and evolves relationship without duplicates when accepting new proposals', async () => {
    await db.projects.put(project());
    await db.entities.bulkPut([entity('a', '悠真'), entity('b', '真帆')]);
    await db.chapters.bulkPut([
      {
        id: 'c1', projectId: 'project-a', volumeId: 'v1', order: 0, viewNumber: 1, title: '第1章',
        summary: '', outlineStale: false, content: '', contentHash: 'h1', wordCount: 0, status: 'complete', createdAt: 1, updatedAt: 1,
      },
      {
        id: 'c5', projectId: 'project-a', volumeId: 'v1', order: 4, viewNumber: 5, title: '第5章',
        summary: '', outlineStale: false, content: '', contentHash: 'h5', wordCount: 0, status: 'complete', createdAt: 1, updatedAt: 1,
      },
    ]);
    const doc1 = await version('悠真在车站约真帆周末见。', 'project-a', 'c1', 'v1');
    const doc5 = await version('周末两人准时在咖啡店碰面，成为了好友。', 'project-a', 'c5', 'v5');
    await db.documentVersions.bulkPut([doc1, doc5]);
    await db.aiCandidates.bulkPut([candidate('project-a', 'cand-1'), candidate('project-a', 'cand-5')]);

    // 伏笔：第1章埋下，第5章通过 resolvesThreadId 回收
    const thOpen = await memoryService.createProposal({
      projectId: 'project-a',
      candidateId: 'cand-1',
      proposedRecordType: 'plot_thread',
      proposedPayload: {
        type: 'promise',
        title: '周末咖啡店之约',
        description: '约定周末见面',
        introducedAt: { timelineId: 'main', order: 1, label: '第1章' },
        status: 'open',
      },
      sources: [await anchorFor(doc1, '悠真在车站约真帆周末见。')],
    });
    const thAccepted = await memoryService.reviewProposal(thOpen.id, { action: 'accept' });

    const thResolve = await memoryService.createProposal({
      projectId: 'project-a',
      candidateId: 'cand-5',
      proposedRecordType: 'plot_thread',
      proposedPayload: {
        type: 'promise',
        title: '周末咖啡店之约',
        description: '第五章如约碰面',
        introducedAt: { timelineId: 'main', order: 5, label: '第5章' },
        payoffAt: { timelineId: 'main', order: 5, label: '第5章·如约碰面' },
        status: 'resolved',
        resolvesThreadId: thAccepted.acceptedRecordId,
      },
      sources: [await anchorFor(doc5, '周末两人准时在咖啡店碰面，成为了好友。')],
    });
    const thResolved = await memoryService.reviewProposal(thResolve.id, { action: 'accept' });
    expect(thResolved.acceptedRecordId).toBe(thAccepted.acceptedRecordId);
    const savedThread = await db.plotThreads.get(thAccepted.acceptedRecordId!);
    expect(plotThreadSchema.parse(savedThread)).toMatchObject({
      status: 'resolved',
      payoffAt: { timelineId: 'main', order: 5, label: '第5章·如约碰面' },
    });
    expect(savedThread?.payoffSourceIds).toHaveLength(1);

    // 关系：第1章建立同学关系，第5章推进为好友 → 仅保留1条主关系并新增演进事件
    const rel1 = await memoryService.createProposal({
      projectId: 'project-a',
      candidateId: 'cand-1',
      proposedRecordType: 'relationship',
      proposedPayload: { fromEntityId: 'a', toEntityId: 'b', relationType: '同学', currentStage: '刚相识', strength: 40, currentStatus: 'active' },
      sources: [await anchorFor(doc1, '悠真在车站约真帆周末见。')],
    });
    const rel5 = await memoryService.createProposal({
      projectId: 'project-a',
      candidateId: 'cand-5',
      proposedRecordType: 'relationship',
      proposedPayload: { fromEntityId: 'a', toEntityId: 'b', relationType: '挚友', currentStage: '彼此信任', strength: 80, currentStatus: 'active' },
      sources: [await anchorFor(doc5, '周末两人准时在咖啡店碰面，成为了好友。')],
    });
    const rAcc1 = await memoryService.reviewProposal(rel1.id, { action: 'accept' });
    const rAcc5 = await memoryService.reviewProposal(rel5.id, { action: 'accept' });

    expect(rAcc5.acceptedRecordId).toBe(rAcc1.acceptedRecordId);
    const allRels = await db.relationships.where('projectId').equals('project-a').toArray();
    expect(allRels).toHaveLength(1);
    expect(relationshipSchema.parse(allRels[0])).toMatchObject({ relationType: '挚友', currentStage: '彼此信任', strength: 80 });
    const relEvents = await db.relationshipEvents.where('projectId').equals('project-a').toArray();
    expect(relEvents).toHaveLength(1);
    expect(relationshipEventSchema.parse(relEvents[0])).toMatchObject({
      relationshipId: rAcc1.acceptedRecordId,
      storyOrder: 5,
    });
  });

  it('consolidates legacy duplicate relationships and builds clean context with only latest stage', async () => {
    await db.projects.put(project());
    await db.entities.bulkPut([entity('a', '悠真'), entity('b', '真帆')]);
    await db.chapters.bulkPut([
      {
        id: 'c1', projectId: 'project-a', volumeId: 'v1', order: 0, viewNumber: 1, title: '第1章',
        summary: '', outlineStale: false, content: '', contentHash: 'h1', wordCount: 0, status: 'complete', createdAt: 1, updatedAt: 1,
      },
      {
        id: 'c8', projectId: 'project-a', volumeId: 'v1', order: 7, viewNumber: 8, title: '第8章',
        summary: '', outlineStale: false, content: '', contentHash: 'h8', wordCount: 0, status: 'complete', createdAt: 1, updatedAt: 1,
      },
    ]);
    await db.relationships.bulkPut([
      { id: 'rel-old', projectId: 'project-a', fromEntityId: 'a', toEntityId: 'b', relationType: '同学', currentStage: '疏远', strength: 30, currentStatus: 'active', createdAt: 100, updatedAt: 100 },
      { id: 'rel-new', projectId: 'project-a', fromEntityId: 'a', toEntityId: 'b', relationType: '恋人', currentStage: '交往中', strength: 90, currentStatus: 'active', createdAt: 200, updatedAt: 200 },
    ]);

    const packBefore = await contextBuilder.buildContext({
      projectId: 'project-a',
      taskType: 'draft_scene',
      participantEntityIds: ['a', 'b'],
      userInstruction: '描写两人的对话',
      tokenBudget: 8000,
      reserveForOutput: 1000,
      disclosure: 'omniscient',
    });
    expect(packBefore.relationships).toHaveLength(1);
    expect(packBefore.relationships[0].text).toContain('交往中');
    expect(packBefore.dropped.some(d => d.reason.includes('取代'))).toBe(true);

    const summary = await memoryService.consolidateAllDuplicateRelationships('project-a');
    expect(summary).toEqual({ consolidatedPairs: 1, removedRelationships: 1, createdEvents: 2 });
    const remaining = await db.relationships.where('projectId').equals('project-a').toArray();
    expect(remaining).toHaveLength(1);
    expect(remaining[0].id).toBe('rel-new');
    const events = await db.relationshipEvents.where('projectId').equals('project-a').toArray();
    expect(events).toHaveLength(2);
    events.forEach(ev => expect(() => relationshipEventSchema.parse(ev)).not.toThrow());
  });

  it('analyzes plot thread reconciliation via AI and filters hallucinated thread IDs', async () => {
    await db.projects.put(project());
    await db.plotThreads.bulkPut([
      {
        id: 'th-1', projectId: 'project-a', type: 'foreshadowing', title: '神秘钥匙', description: '第1章捡到的钥匙',
        introducedAt: { timelineId: 'main', order: 1, label: '第1章' }, status: 'open',
        payoffSourceIds: [], sourceIds: [], createdAt: 1, updatedAt: 1,
      },
      {
        id: 'th-2', projectId: 'project-a', type: 'foreshadowing', title: '旧钥匙伏笔', description: '第2章再提钥匙',
        introducedAt: { timelineId: 'main', order: 2, label: '第2章' }, status: 'developing',
        payoffSourceIds: [], sourceIds: [], createdAt: 2, updatedAt: 2,
      },
    ]);

    vi.mocked(genWithMeta).mockResolvedValueOnce({
      text: JSON.stringify({
        resolutions: [
          { threadId: 'th-1', suggestedStatus: 'resolved', payoffChapterNumber: 12, payoffLabel: '第12章', reason: '打开仓库门', confidence: 'high' },
          { threadId: 'hallucinated-id', suggestedStatus: 'resolved', reason: '不存在', confidence: 'high' },
        ],
        duplicates: [
          { keepThreadId: 'th-1', duplicateThreadIds: ['th-2', 'ghost-id'], reason: '同一把钥匙' },
        ],
      }),
      model: 'fake',
      provider: 'custom',
      durationMs: 1,
    });

    const report = await analyzePlotThreadsReconciliation('project-a');
    expect(report.scannedCount).toBe(2);
    expect(report.resolutions).toHaveLength(1);
    expect(report.resolutions[0].threadId).toBe('th-1');
    expect(report.duplicates).toEqual([
      { keepThreadId: 'th-1', duplicateThreadIds: ['th-2'], reason: '同一把钥匙' },
    ]);
  });

  it('rebinds or cleans dangling proposal acceptedRecordId from legacy merges so backup/sync succeeds', async () => {
    const emptyHash = sha256Sync('');
    await db.projects.put({ ...project(), schemaVersion: 4, aggregateHash: emptyHash });
    await db.volumes.put({
      id: 'volume-1', projectId: 'project-a', order: 0, viewNumber: 1, title: '第1卷', outline: '', outlineStale: false, targetChapterCount: 2, createdAt: 1, updatedAt: 1,
    });
    await db.chapters.bulkPut([
      { id: 'c1', projectId: 'project-a', volumeId: 'volume-1', order: 0, viewNumber: 1, title: '第1章', summary: '', outlineStale: false, content: '', contentHash: emptyHash, wordCount: 0, status: 'draft', createdAt: 1, updatedAt: 1 },
      { id: 'c2', projectId: 'project-a', volumeId: 'volume-1', order: 1, viewNumber: 2, title: '第2章', summary: '', outlineStale: false, content: '', contentHash: emptyHash, wordCount: 0, status: 'draft', createdAt: 1, updatedAt: 1 },
    ]);
    const doc1 = await version('悠真在咖啡店拾到了那把铜钥匙。', 'project-a', 'c1', 'v1');
    const doc2 = await version('悠真确认钥匙能打开旧仓库的锁。', 'project-a', 'c2', 'v2');
    await db.documentVersions.bulkPut([doc1, doc2]);
    await db.aiCandidates.bulkPut([candidate('project-a', 'cand-1'), candidate('project-a', 'cand-2')]);

    const p1 = await memoryService.createProposal({
      projectId: 'project-a',
      candidateId: 'cand-1',
      proposedRecordType: 'plot_thread',
      proposedPayload: {
        type: 'foreshadowing',
        title: '旧仓库钥匙',
        description: '第1章拾到的神秘铜钥匙',
        introducedAt: { timelineId: 'main', order: 1, label: '第1章' },
        status: 'open',
      },
      sources: [await anchorFor(doc1, '悠真在咖啡店拾到了那把铜钥匙。')],
    });
    const p2 = await memoryService.createProposal({
      projectId: 'project-a',
      candidateId: 'cand-2',
      proposedRecordType: 'plot_thread',
      proposedPayload: {
        type: 'foreshadowing',
        title: '铜钥匙的用途',
        description: '第2章再度提及钥匙用途',
        introducedAt: { timelineId: 'main', order: 2, label: '第2章' },
        status: 'open',
      },
      sources: [await anchorFor(doc2, '悠真确认钥匙能打开旧仓库的锁。')],
    });
    const acc1 = await memoryService.reviewProposal(p1.id, { action: 'accept' });
    const acc2 = await memoryService.reviewProposal(p2.id, { action: 'accept' });
    const keepId = acc1.acceptedRecordId!;
    const dupId = acc2.acceptedRecordId!;

    // 模拟历史上未重绑 acceptedRecordId 的遗留损坏状态：source 已改挂 keepId，但 dupId 已删除且 proposal.acceptedRecordId 仍指向 dupId
    await db.memorySources.update(acc2.sourceIds[0], { recordId: keepId });
    await db.plotThreads.delete(dupId);
    // 另加一条无法通过 source 反查的孤儿悬空提案
    await db.memoryProposals.put({
      id: 'proposal-orphan',
      projectId: 'project-a',
      candidateId: 'cand-2',
      proposedRecordType: 'plot_thread',
      proposedPayload: { type: 'mystery', title: 't', description: 'd', introducedAt: { timelineId: 'main', order: 1 }, status: 'open', sourceIds: [] },
      sourceIds: [],
      status: 'accepted',
      acceptedRecordId: 'deleted-thread-999',
      risk: 'low',
      conflictIds: [],
      createdAt: 1,
      updatedAt: 1,
    });

    const backups = new BackupService(db);
    await expect(backups.exportProject('project-a')).rejects.toThrow('接受记录不存在');

    const repaired = await memoryService.repairMergedProposalReferences('project-a');
    expect(repaired.repairedProposals).toBe(2);

    expect((await db.memoryProposals.get(p2.id))?.acceptedRecordId).toBe(keepId);
    expect((await db.memoryProposals.get('proposal-orphan'))?.acceptedRecordId).toBeUndefined();

    // 修复后重新导出校验完整通过
    const exported = await backups.exportProject('project-a');
    expect(exported.project.memoryProposals.some(p => p.id === p2.id && p.acceptedRecordId === keepId)).toBe(true);
  });
});
