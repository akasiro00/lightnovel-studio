import type { Provider } from '../llm-api.ts';

const fields = ['inputTokens', 'outputTokens', 'cachedInputTokens', 'cacheWriteTokens', 'uncachedInputTokens', 'reasoningTokens', 'totalTokens'] as const;
export type LLMUsage = Partial<Record<typeof fields[number], number>> & { partial?: boolean };
export interface TokenPrices { input?: number; output?: number; read?: number; write?: number }
const object = (v: unknown): Record<string, unknown> => v && typeof v === 'object' ? v as Record<string, unknown> : {};
const count = (v: unknown) => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? v : undefined;

export function readUsage(data: Record<string, unknown>, provider: Provider): LLMUsage | undefined {
  const raw = object(provider === 'gemini' ? data.usageMetadata : data.usage);
  const input = object(raw.input_tokens_details ?? raw.prompt_tokens_details);
  const output = object(raw.output_tokens_details ?? raw.completion_tokens_details);
  const base = count(raw.input_tokens ?? raw.prompt_tokens ?? raw.promptTokenCount ?? raw.inputTokenCount);
  const read = count(input.cached_tokens ?? raw.cache_read_input_tokens ?? raw.cachedContentTokenCount ?? raw.prompt_cache_hit_tokens ?? raw.cached_tokens);
  const write = count(input.cache_write_tokens ?? raw.cache_creation_input_tokens ?? raw.cache_write_tokens);
  // Only native Messages reports ordinary input separately. Compatible gateways may expose both shapes.
  const separate = provider === 'claude';
  const extra = (read ?? 0) + (write ?? 0);
  const usage: LLMUsage = {};
  if (base !== undefined) usage.inputTokens = separate ? base + extra : base;
  if (separate || base === undefined || extra <= base) {
    if (read !== undefined) usage.cachedInputTokens = read;
    if (write !== undefined) usage.cacheWriteTokens = write;
    if (base !== undefined && (separate || read !== undefined)) usage.uncachedInputTokens = separate ? base : base - extra;
  }
  const out = count(raw.output_tokens ?? raw.completion_tokens ?? raw.candidatesTokenCount ?? raw.outputTokenCount);
  const reasoning = count(output.reasoning_tokens ?? raw.thoughtsTokenCount);
  const total = count(raw.total_tokens ?? raw.totalTokenCount);
  if (out !== undefined) usage.outputTokens = out;
  if (reasoning !== undefined) usage.reasoningTokens = reasoning;
  if (total !== undefined) usage.totalTokens = total;
  return Object.keys(usage).length ? usage : undefined;
}

export function sumUsage(rows: (LLMUsage | undefined)[]): LLMUsage | undefined {
  const result: LLMUsage = {};
  for (const key of fields) {
    const values = rows.map(row => row?.[key]).filter((n): n is number => n !== undefined);
    if (!values.length) continue;
    result[key] = values.reduce((sum, n) => sum + n, 0);
    if (values.length !== rows.length) result.partial = true;
  }
  if (rows.some(row => row?.partial)) result.partial = true;
  return Object.keys(result).length ? result : undefined;
}

export function cacheLabel(u?: LLMUsage) {
  const read = u?.cachedInputTokens;
  const label = read === undefined ? '读取未返回' : read === 0 && !u?.partial ? '未命中（0）' : `读取 ${read}`;
  const rate = read && u?.inputTokens && !u.partial ? `（${(100 * read / u.inputTokens).toFixed(1)}%）` : '';
  return `缓存${u?.partial ? '（部分统计）' : ''} ${label}${rate}${u?.cacheWriteTokens !== undefined ? ` · 写入 ${u.cacheWriteTokens}` : ''}`;
}

export function inputSavings(u?: LLMUsage, rates?: TokenPrices) {
  if (!u || u.partial || !rates || u.cachedInputTokens === undefined || u.inputTokens === undefined) return;
  const { input, read, write } = rates;
  if (input === undefined || read === undefined || (u.cacheWriteTokens && write === undefined)) return;
  if (![input, read, write ?? 0].every(n => Number.isFinite(n) && n >= 0)) return;
  return (u.cachedInputTokens * (input - read) + (u.cacheWriteTokens ?? 0) * (input - (write ?? input))) / 1e6;
}
