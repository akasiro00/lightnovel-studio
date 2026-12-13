import { beforeEach, expect, it } from 'vitest';
import { db } from '../../src/database/db';
import { candidateService } from '../../src/services/candidate-service';
import { memoryService } from '../../src/services/memory-service';
import { memorySummary } from '../../src/services/memory-summary';
import { anchorFor, entity, project, resetDatabase, version } from './fixtures';

beforeEach(resetDatabase);
async function setup() {
  const quotes = ['她拿到了钥匙。', '他以为魔剑毁了。', '窓が開いた。', '風が吹いた。', '鍵が落ちた。', '彼は雨だと思い込んだ。'];
  const v = await version(quotes.join(''));
  await db.projects.put(project());
  await db.documentVersions.put(v);
  await db.entities.put(entity('pov', '洛晴'));
  const proposals = await Promise.all(quotes.map(async (quote, i) => ({ proposedRecordType: 'canon_fact',
    proposedPayload: { subjectEntityId: 'pov', predicate: `事件${i}`, objectValue: `内容${i}`, importance: 'normal' },
    sources: [await anchorFor(v, quote)] })));
  const c = await candidateService.create({ projectId: v.projectId, taskType: 'memory_extract', targetType: 'memory',
    baseVersionId: v.id, targetId: v.id, payload: { proposals } });
  const input = { projectId: v.projectId, chapters: [{ id: v.chapterId, currentVersionId: v.id, content: v.content }], versions: [v], candidates: [c] };
  return { v, c, input };
}

it('B05 单个候选的六项建议转提案只计一次，复核误解、未知、冲突和审计风险，只有有效低风险可批量确认', async () => {
  const { v, c, input } = await setup();
  const before = await memoryService.getSnapshot(v.projectId);
  expect(memorySummary(input, before).versions.get(v.id)).toMatchObject({ discovered: 6, accepted: 0, low: 0, pending: 0 });
  const converted = await candidateService.accept(c.id);
  input.candidates = [converted];
  const rows = await db.memoryProposals.toArray();
  expect(rows).toHaveLength(6);
  const ids = rows.sort((a,b) => JSON.stringify(a.proposedPayload).localeCompare(JSON.stringify(b.proposedPayload))).map(p => p.id);
  await memoryService.applyAuditFindings(v.projectId, ids, [{ proposalIndex: 2, risk: 'high', reason: '需核实' }]);
  const next = await memoryService.getSnapshot(v.projectId);
  next.proposals.find(row => row.id === ids[3])!.conflictIds = ['conflict'];
  Reflect.deleteProperty(next.proposals.find(row => row.id === ids[4])!, 'risk');
  next.proposals.push(...next.proposals, { ...rows[0], id: 'fork', projectId: 'fork' }, { ...rows[0], id: 'other', candidateId: 'other' });
  const summary = memorySummary(input, next);
  expect(summary.versions.get(v.id)).toMatchObject({ discovered: 0, pending: 6, low: 1, review: 3, conflict: 1, unknown: 1, accepted: 0 });
  expect([...summary.lowRiskIds]).toEqual([ids[0]]);
  expect(await db.canonFacts.count()).toBe(0);
  await memoryService.bulkAcceptLowRisk(v.projectId, [...summary.lowRiskIds]);
  await memoryService.reviewProposal(ids[1], { action: 'reject' });
  const after = await memoryService.getSnapshot(v.projectId);
  expect(memorySummary(input, after).versions.get(v.id)).toMatchObject({ accepted: 1, rejected: 1, pending: 4 });
  expect(memorySummary({ ...input, chapters: [{ ...input.chapters[0], content: '新正文' }] }, after).versions.get(v.id))
    .toMatchObject({ accepted: 1, rejected: 1, invalid: 4, pending: 0, low: 0 });
  expect(await db.canonFacts.count()).toBe(1);
});

it('B05 作品、章节、版本和候选隔离，拒绝和失效按建议数量计，空提取不虚增', async () => {
  const { v, c, input } = await setup();
  const snapshot = await memoryService.getSnapshot(v.projectId);
  const summary = memorySummary({ ...input, candidates: [c, c, { ...c, id: 'x', projectId: 'x' }, { ...c, id: 'y', baseVersionId: 'y' },
    { ...c, id: 'z', targetId: 'other' }, { ...c, id: 'empty', payload: { proposals: [] } }, { ...c, id: 'reject', status: 'rejected' },
    { ...c, id: 'stale', status: 'stale' }] }, snapshot);
  expect(summary.versions.get(v.id)).toMatchObject({ discovered: 6, rejected: 6, invalid: 6, pending: 0 });
  const reviewed = await candidateService.accept(c.id);
  const next = await memoryService.getSnapshot(v.projectId);
  next.sources[0].anchor.quoteHash = 'broken';
  next.sources[1].chapterId = 'other';
  next.sources[2].documentVersionId = 'other';
  next.sources[3].projectId = 'other';
  next.proposals[0].status = 'invalid';
  const checked = memorySummary({ ...input, candidates: [reviewed] }, next);
  expect(checked.versions.get(v.id)!.invalid).toBeGreaterThanOrEqual(4);
  for (const source of next.sources.slice(0, 4)) expect(checked.lowRiskIds.has(source.recordId)).toBe(false);
});
