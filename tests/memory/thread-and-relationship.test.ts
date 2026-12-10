import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../src/llm', () => ({
  gen: vi.fn(),
  genWithMeta: vi.fn(),
  clearGenerationResults: vi.fn(),
  consumeGenerationResults: vi.fn(() => ({})),
}));

import { genWithMeta } from '../../src/llm';
import { db } from '../../src/database/db';
import {
  plotThreadSchema,
  relationshipEventSchema,
  relationshipSchema,
} from '../../src/database/schemas';
import { memoryService } from '../../src/services/memory-service';
import { contextBuilder } from '../../src/services/context-builder';
import { analyzePlotThreadsReconciliation } from '../../src/services/thread-reconcile-service';
import { anchorFor, candidate, entity, project, resetDatabase, version } from './fixtures';

describe('plot thread reconciliation and relationship consolidation', () => {
  beforeEach(async () => {
    await resetDatabase();
    vi.mocked(genWithMeta).mockReset();
  });

  it('updates plot thread resolution time and merges duplicate threads while matching strict schemas', async () => {
    await db.projects.put(project());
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
});
