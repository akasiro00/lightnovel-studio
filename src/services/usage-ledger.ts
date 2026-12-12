import { sha256Sync } from '../database/hash.ts';
import type { Project } from '../types.ts';
import type { LLMUsage, TokenPrices } from './llm-usage.ts';

export type BillingTarget = { volumeId?: string; chapterId?: string };
const empty = () => ({ calls: 0, input: 0, output: 0, cached: 0, write: 0, noCacheInfo: 0, cost: 0, unknown: 0 });
type Counts = ReturnType<typeof empty>;
const key = (id: string) => `ln:usage:1:${sha256Sync(id)}`;
function read(id: string): Record<string, Counts> {
  try { return JSON.parse(globalThis.localStorage?.getItem(key(id)) ?? '{}') ?? {}; }
  catch { return {}; }
}

function estimate(u?: LLMUsage, p?: TokenPrices) {
  if (!u || u.partial || u.inputTokens === undefined || u.outputTokens === undefined || !p) return;
  const read = u.cachedInputTokens ?? 0, write = u.cacheWriteTokens ?? 0;
  if (u.cachedInputTokens === undefined && p.read !== undefined && p.read !== p.input) return;
  const ordinary = u.inputTokens - read - write;
  const parts = [[ordinary, p.input], [read, p.read], [write, p.write], [u.outputTokens, p.output]] as const;
  if (parts.some(([n, price]) => n < 0 || (n > 0 && (price === undefined || !Number.isFinite(price) || price < 0)))) return;
  return parts.reduce((sum, [n, price]) => sum + (n ? n * price! : 0), 0) / 1e6;
}

export function recordUsage(scope: BillingTarget & { projectId: string }, usage?: LLMUsage, rates?: TokenPrices) {
  try {
    const rows = read(scope.projectId);
    const amount = estimate(usage, rates);
    const groups = ['total'];
    if (scope.volumeId) groups.push('v' + sha256Sync(scope.volumeId));
    if (scope.chapterId) groups.push('c' + sha256Sync(scope.chapterId));
    for (const group of groups) {
      const row = rows[group] ??= empty();
      row.calls++;
      row.input += usage?.inputTokens ?? 0;
      row.output += usage?.outputTokens ?? 0;
      row.cached += usage?.cachedInputTokens ?? 0;
      row.write += usage?.cacheWriteTokens ?? 0;
      if (usage?.cachedInputTokens === undefined) row.noCacheInfo++;
      if (amount === undefined) row.unknown++;
      else row.cost += amount;
    }
    globalThis.localStorage?.setItem(key(scope.projectId), JSON.stringify(rows));
  } catch { /* Optional local metering must not interrupt a successful generation. */ }
}

export function usageReport(project: Project) {
  const rows = read(project.id);
  const group = (prefix: string, items: { id: string; title: string }[]) => items.map(({ id, title }) => ({ id, title, ...(rows[prefix + sha256Sync(id)] ?? empty()) }));
  return { total: rows.total ?? empty(), volumes: group('v', project.volumes), chapters: group('c', project.chapters) };
}
