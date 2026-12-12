import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ContextDebugHistory } from '../../src/services/context-builder';
import { recordUsage, usageReport } from '../../src/services/usage-ledger';
import { makeProject } from '../database/fixtures';
import type { ContextPack } from '../../src/v2-types';

const data = new Map<string, string>();
beforeEach(() => {
  data.clear();
  vi.stubGlobal('localStorage', { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => data.set(k, v), removeItem: (k: string) => data.delete(k) });
});
afterEach(() => { vi.unstubAllGlobals(); });

it('purges old debug text, retains metadata by default and scrubs again at opt-out', () => {
  const pack = { request: { projectId: 'p', userInstruction: '秘密', taskType: 'dialogue' }, promptPreview: '秘密', budget: { used: 56 }, currentText: ['秘密'] } as ContextPack;
  const history = new ContextDebugHistory();
  data.set('lns_context_debug_history_v2', JSON.stringify([pack]));
  history.record(pack);
  expect([...data.values()].join()).not.toContain('秘密');
  expect(history.list('p')[0].budget.used).toBe(56);
  expect(history.list('other')).toEqual([]);
  history.setSettings({ fullText: true });
  history.record(pack);
  expect(history.list('p')[0]).toEqual(pack);
  history.setSettings({ fullText: false });
  expect([...data.values()].join()).not.toContain('秘密');
});

it('groups anonymous request counts and known costs without guessing missing prices', () => {
  const p = makeProject();
  const scope = { projectId: p.id, chapterId: p.chapters[0].id, volumeId: p.volumes[0].id };
  recordUsage(scope, { inputTokens: 100, outputTokens: 20, cachedInputTokens: 70 }, { input: 10, output: 30, read: 1 });
  recordUsage(scope, { inputTokens: 10 });
  recordUsage({ projectId: 'other' });
  const report = usageReport(p);
  expect(report.total.calls).toBe(2);
  expect(report.total.unknown).toBe(1);
  expect(report.total.cost).toBeCloseTo(0.00097, 7);
  expect(report.volumes[0].calls).toBe(2);
  expect(report.chapters[0].cached).toBe(70);
  expect([...data.entries()].join()).not.toContain(p.id);
});
