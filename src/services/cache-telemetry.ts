import { sha256Sync } from '../database/hash.ts';
import { getAPIFormat, isOpenAICompatible, type GenerationInput, type LLMConfig, type LLMModuleKey, type LLMProfile } from '../llm-api.ts';
import { inputSavings, type LLMUsage } from './llm-usage.ts';

export type CacheScope = { projectId: string; lang: 'zh' | 'ja' };
type Profile = LLMConfig & Partial<Pick<LLMProfile, 'id' | 'updatedAt'>>;
type Metric = {
  task: LLMModuleKey; model: string; protocol: string; usage?: LLMUsage; elapsed: number; first?: number;
  prefixChars?: number; changed?: string; savings?: number; strategy: string; local?: boolean;
};
const history: { book: string; metric: Metric }[] = [];
const analyses = new Map<string, { book: string; expires: number; value: string }>();
const previous = new Map<string, { book: string; hashes: string[] }>();
const rejected = new Set<string>();
const version = 'ln-prompt-v1';
let salt: string;
function digest(parts: unknown[]) {
  if (!salt) {
    const random = () => Array.from(crypto.getRandomValues(new Uint32Array(4))).join('-');
    try {
      salt = globalThis.localStorage?.getItem('ln:cache-install') || random();
      globalThis.localStorage?.setItem('ln:cache-install', salt);
    } catch { salt ||= random(); }
  }
  return sha256Sync(JSON.stringify([version, salt, ...parts]));
}
const route = (c: Profile) => digest([c.id, c.provider, c.baseUrl, c.model, getAPIFormat(c), c.reasoningEffort, c.temperature]);
const protocol = (c: Profile) => isOpenAICompatible(c.provider) ? getAPIFormat(c) : c.provider;
function record(book: string, metric: Metric) {
  history.unshift({ book, metric });
  if (history.length > 80) history.pop();
}
export function cacheHistory(projectId: string) {
  const book = digest([projectId]);
  return history.filter(row => row.book === book).map(row => row.metric);
}
export function clearCache(projectId: string) {
  const book = digest([projectId]);
  for (const map of [analyses, previous]) for (const [key, item] of map) if (item.book === book) map.delete(key);
  for (let i = history.length - 1; i >= 0; i--) if (history[i].book === book) history.splice(i, 1);
}

// Never retain the manuscript in diagnostics. Compare complete blocks only (a lower bound).
function compare(book: string, key: string, text: string) {
  const old = previous.get(key)?.hashes;
  const hashes: string[] = [];
  let prefixChars = 0, same = !!old;
  const boundaries = /^(?:# |作者指令：|作者指示：|【|user:|assistant:)/gm;
  const ends: number[] = [];
  for (const match of text.matchAll(boundaries)) {
    ends.push(match.index);
    if (ends.length >= 2048) break;
  }
  ends.push(text.length);
  let start = 0;
  for (const end of ends) {
    while (start < end && hashes.length < 2048) {
      const next = Math.min(end, start + 128);
      const hash = digest([book, text.slice(start, next)]).slice(0, 24);
      same = same && hash === old?.[hashes.length];
      if (same) prefixChars = next;
      hashes.push(hash);
      start = next;
    }
  }
  previous.delete(key);
  previous.set(key, { book, hashes });
  if (previous.size > 24) previous.delete(previous.keys().next().value!);
  if (!old) return {};
  const markers = text.slice(0, prefixChars + 40).matchAll(/^(?:# (硬约束与正典|ハード制約と正典|当前文本|現在の本文|原文证据|原文根拠|POV 认知|POVの認識|相关人物状态|関連人物の状態|相关事件|関連イベント|当前任务|現在のタスク|动态技法|動的技法|关系|関係|剧情线|プロットスレッド)|作者(指令|指示)：|【(翻訳対象|用語|作者の希望|待改写选段|選択箇所)|(?:user|assistant):)/gm);
  let changed = '模板或作品资料';
  for (const m of markers) if (m.index <= prefixChars) changed = m[1] || (m[2] ? '作者指令' : m[3]) || '对话';
  return { prefixChars, changed: same && hashes.length === old.length && hashes.length < 2048 && start === text.length ? '全文一致' : changed };
}

export function startTrace(c: Profile, original: GenerationInput, scope?: CacheScope, task?: LLMModuleKey) {
  const input = { ...original };
  const enabled = !!scope && !!task && c.cacheMode !== 'off';
  const book = enabled ? digest([scope.projectId]) : '';
  const endpoint = enabled ? route(c) : '';
  const key = enabled ? digest([book, endpoint, scope.lang, task]) : '';
  const capability = enabled ? digest([endpoint, c.updatedAt, c.cacheMode, c.cacheRetention]) : '';
  const fallback = rejected.has(capability);
  if (enabled && !fallback) {
    if (c.cacheMode === 'advanced' || (c.provider === 'openai' && (c.cacheMode ?? 'auto') === 'auto')) {
      if (isOpenAICompatible(c.provider)) input.cacheKey = key;
      if (c.provider === 'claude') input.cacheControl = true;
    }
  }
  return {
    input,
    reject(status: number, detail: string) {
      if (![400, 422].includes(status) || !(input.cacheKey || input.cacheControl)) return false;
      if (!(input.cacheControl ? /cache_control/i : /prompt_cache_(?:key|retention)/i).test(detail)
        || !/unsupported|unknown|not supported|not allowed|unrecognized|unexpected|extra inputs|不支持|未知参数/i.test(detail)) return false;
      if (rejected.size >= 64) rejected.delete(rejected.values().next().value!);
      rejected.add(capability);
      return true;
    },
    finish(elapsed: number, first?: number, usage?: LLMUsage) {
      if (!enabled) return;
      const text = input.prompt ?? [input.systemPrompt ?? '', ...(input.messages ?? []).map(m => `${m.role}:${m.content}`)].join('\n');
      record(book, { task, model: c.model, protocol: protocol(c), elapsed, first, usage, savings: inputSavings(usage, c.prices),
        strategy: fallback ? '已降级' : input.cacheKey ? '匿名键' : input.cacheControl ? '显式写入' : '标准前缀', ...compare(book, key, text) });
    },
  };
}

export function analysisSlot(projectId: string, kind: 'explain' | 'style' | 'fidelity', prompt: string, c?: Profile | null) {
  const book = digest([projectId]);
  const key = c && c.cacheMode !== 'off' && projectId && prompt ? digest([book, kind, route(c), c.updatedAt, prompt]) : '';
  const lookup = () => {
    const entry = analyses.get(key);
    if (entry && entry.expires <= Date.now()) { analyses.delete(key); return; }
    return entry;
  };
  return {
    available: () => !!lookup(),
    read() {
      const entry = lookup();
      if (!entry || !c) return;
      analyses.delete(key); analyses.set(key, entry);
      record(book, { task: kind === 'explain' ? 'writing' : 'review', model: c.model, protocol: protocol(c), elapsed: 0, strategy: '本地复用', local: true });
      return entry.value;
    },
    save(value: string) {
      if (!key || !value.trim() || value.length > 64000) return;
      analyses.delete(key);
      analyses.set(key, { book, value, expires: Date.now() + 30 * 60 * 1000 });
      if (analyses.size > 32) analyses.delete(analyses.keys().next().value!);
    },
  };
}
