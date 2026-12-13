import { buildLLMRequest, getAPIFormat, isOpenAICompatible } from './llm-api.ts';
import { readLLMStream, type StreamDeltaCallback, type StreamProgressCallback, type StreamProgressEvent } from './llm-stream.ts';
import type { GenerationInput, LLMChatMessage, LLMConfig, LLMRoutingConfig, LLMModuleKey, LLMOperation, LLMProfile, Provider } from './llm-api.ts';
import { LLM_MODULE_META } from './llm-api.ts';
import { tokenUsageCalibration } from './services/token-usage-calibration.ts';
import { recordUsage, type BillingTarget } from './services/usage-ledger.ts';
import { startTrace, type CacheScope } from './services/cache-telemetry.ts';
import { readUsage, sumUsage, type LLMUsage } from './services/llm-usage.ts';
import { assertSignalCollaboration } from './services/collaboration.ts';
export type { APIFormat, LLMChatMessage, LLMConfig, LLMRoutingConfig, LLMModuleKey, LLMModuleMeta, LLMProfile, Provider, ReasoningEffort } from './llm-api.ts';
export { LLM_MODULE_META };
export type { StreamDeltaCallback, StreamProgressCallback, StreamProgressEvent } from './llm-stream.ts';

export interface LLMModel { id: string; name: string; }
export type { LLMUsage } from './services/llm-usage.ts';
export interface LLMResult {
  text: string;
  usage?: LLMUsage;
  model: string;
  provider: Provider;
  finishReason?: 'stop' | 'length' | 'content_filter' | 'other';
  durationMs: number;
}
export interface GenerationBatchMeta {
  usage?: LLMUsage;
  modelInfo?: { provider?: string; model?: string };
}

const DEFAULT_MODELS: Record<Provider, string> = {
  gemini: 'gemini-3.5-flash', claude: 'claude-sonnet-4-6',
  openai: 'gpt-5.5', custom: 'deepseek-v4-flash',
};

export const PROVIDER_LABELS: Record<Provider, string> = {
  gemini: 'Google Gemini', claude: 'Anthropic Claude', openai: 'OpenAI',
  custom: '自定义（OpenAI 兼容）',
};

export const LLM_PROFILES_STORAGE_KEY = 'ln_llm_profiles_v2';
const LEGACY_LLM_STORAGE_KEY = 'ln_llm_config';

let _config: LLMConfig | null = null;
let _defaultSignal: AbortSignal | undefined;
let _generationResults: LLMResult[] = [];
let _progressListener: StreamProgressCallback | undefined;
const _llmListeners = new Set<() => void>();

function notifyLLMListeners() {
  _llmListeners.forEach(listener => listener());
}

export function subscribeLLMConfig(listener: () => void): () => void {
  _llmListeners.add(listener);
  return () => { _llmListeners.delete(listener); };
}

function browserStorage(): Storage | undefined {
  return typeof globalThis.localStorage !== 'undefined' ? globalThis.localStorage : undefined;
}

export function stripProfileMeta(profile: LLMConfig): LLMConfig {
  return {
    provider: profile.provider,
    apiKey: profile.apiKey,
    model: profile.model,
    ...(profile.baseUrl !== undefined ? { baseUrl: profile.baseUrl } : {}),
    ...(profile.apiFormat !== undefined ? { apiFormat: profile.apiFormat } : {}),
    ...(profile.reasoningEffort !== undefined ? { reasoningEffort: profile.reasoningEffort } : {}),
    ...(profile.temperature !== undefined ? { temperature: profile.temperature } : {}),
    ...(profile.cacheMode !== undefined ? { cacheMode: profile.cacheMode } : {}),
    ...(profile.cacheRetention !== undefined ? { cacheRetention: profile.cacheRetention } : {}),
    ...(profile.prices !== undefined ? { prices: profile.prices } : {}),
  };
}

function makeProfileId(): string {
  return typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? `llm_${crypto.randomUUID()}`
    : `llm_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

function normalizeRoutingConfig(raw: LLMRoutingConfig): LLMRoutingConfig {
  const seen = new Set<string>();
  const profiles: LLMProfile[] = [];
  for (const item of raw.profiles ?? []) {
    if (!item || typeof item.id !== 'string' || !item.id.trim() || seen.has(item.id)) continue;
    seen.add(item.id);
    profiles.push({
      ...stripProfileMeta(item),
      id: item.id.trim(),
      name: (item.name || '').trim() || `${PROVIDER_LABELS[item.provider] ?? item.provider} (${item.model || '未选模型'})`,
      model: item.model || DEFAULT_MODELS[item.provider],
      ...(item.createdAt !== undefined ? { createdAt: item.createdAt } : {}),
      ...(item.updatedAt !== undefined ? { updatedAt: item.updatedAt } : {}),
    });
  }
  const defaultProfileId = raw.defaultProfileId && profiles.some(p => p.id === raw.defaultProfileId)
    ? raw.defaultProfileId
    : profiles[0]?.id ?? null;
  const moduleRoutes: Partial<Record<LLMModuleKey, string>> = {};
  for (const meta of LLM_MODULE_META) {
    const targetId = raw.moduleRoutes?.[meta.key];
    if (typeof targetId === 'string' && profiles.some(p => p.id === targetId)) {
      moduleRoutes[meta.key] = targetId;
    }
  }
  return { version: 2, defaultProfileId, profiles, moduleRoutes };
}

function parseLegacyLLMConfig(): LLMConfig | null {
  try {
    const raw = browserStorage()?.getItem(LEGACY_LLM_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<LLMConfig>;
    if (!parsed || typeof parsed !== 'object' || !parsed.provider || !parsed.apiKey) return null;
    return stripProfileMeta({
      provider: parsed.provider,
      apiKey: parsed.apiKey,
      model: parsed.model || DEFAULT_MODELS[parsed.provider],
      baseUrl: parsed.baseUrl,
      apiFormat: parsed.apiFormat,
      reasoningEffort: parsed.reasoningEffort,
      temperature: parsed.temperature,
      cacheMode: parsed.cacheMode, cacheRetention: parsed.cacheRetention, prices: parsed.prices,
    });
  } catch { return null; }
}

export function loadLLMRoutingConfig(): LLMRoutingConfig {
  try {
    const store = browserStorage();
    const rawV2 = store?.getItem(LLM_PROFILES_STORAGE_KEY);
    if (rawV2) {
      const parsed = JSON.parse(rawV2) as Partial<LLMRoutingConfig>;
      if (parsed && parsed.version === 2 && Array.isArray(parsed.profiles)) {
        return normalizeRoutingConfig({
          version: 2,
          defaultProfileId: parsed.defaultProfileId ?? null,
          profiles: parsed.profiles,
          moduleRoutes: parsed.moduleRoutes ?? {},
        });
      }
    }
  } catch { /* 损坏的 v2 配置继续尝试兼容读取旧键 */ }

  const legacy = parseLegacyLLMConfig();
  if (legacy) {
    const now = Date.now();
    return {
      version: 2,
      defaultProfileId: 'default',
      profiles: [{ id: 'default', name: '默认接口', ...legacy, createdAt: now, updatedAt: now }],
      moduleRoutes: {},
    };
  }
  return { version: 2, defaultProfileId: null, profiles: [], moduleRoutes: {} };
}

export function saveLLMRoutingConfig(next: LLMRoutingConfig): LLMRoutingConfig {
  const normalized = normalizeRoutingConfig(next);
  const store = browserStorage();
  store?.setItem(LLM_PROFILES_STORAGE_KEY, JSON.stringify(normalized));
  const defaultProfile = normalized.profiles.find(p => p.id === normalized.defaultProfileId) ?? normalized.profiles[0] ?? null;
  if (defaultProfile) {
    const plain = stripProfileMeta(defaultProfile);
    _config = plain;
    saveLLMConfig(plain);
  } else {
    _config = null;
    if (store) {
      if (typeof store.removeItem === 'function') store.removeItem(LEGACY_LLM_STORAGE_KEY);
      else store.setItem(LEGACY_LLM_STORAGE_KEY, '');
    }
  }
  notifyLLMListeners();
  return normalized;
}

export function upsertLLMProfile(
  profile: Omit<LLMProfile, 'id'> & { id?: string },
  options?: { setAsDefault?: boolean },
): LLMProfile {
  const routing = loadLLMRoutingConfig();
  const now = Date.now();
  const existingIdx = profile.id ? routing.profiles.findIndex(p => p.id === profile.id) : -1;
  const nextId = existingIdx >= 0 ? routing.profiles[existingIdx].id : (profile.id?.trim() || makeProfileId());
  const nextProfile: LLMProfile = {
    ...stripProfileMeta({ ...profile, model: profile.model || DEFAULT_MODELS[profile.provider] }),
    id: nextId,
    name: profile.name.trim() || `${PROVIDER_LABELS[profile.provider] ?? profile.provider} · ${profile.model || DEFAULT_MODELS[profile.provider]}`,
    createdAt: existingIdx >= 0 ? (routing.profiles[existingIdx].createdAt ?? now) : now,
    updatedAt: now,
  };
  const profiles = [...routing.profiles];
  if (existingIdx >= 0) profiles[existingIdx] = nextProfile;
  else profiles.push(nextProfile);

  const defaultProfileId = options?.setAsDefault || !routing.defaultProfileId
    ? nextProfile.id
    : routing.defaultProfileId;
  const saved = saveLLMRoutingConfig({ ...routing, profiles, defaultProfileId });
  return saved.profiles.find(p => p.id === nextProfile.id) ?? nextProfile;
}

export function deleteLLMProfile(profileId: string): LLMRoutingConfig {
  const routing = loadLLMRoutingConfig();
  const profiles = routing.profiles.filter(p => p.id !== profileId);
  return saveLLMRoutingConfig({ ...routing, profiles });
}

export function setDefaultLLMProfile(profileId: string): LLMRoutingConfig {
  const routing = loadLLMRoutingConfig();
  if (!routing.profiles.some(p => p.id === profileId)) return routing;
  return saveLLMRoutingConfig({ ...routing, defaultProfileId: profileId });
}

export function setModuleLLMRoute(moduleKey: LLMModuleKey, profileId: string | null): LLMRoutingConfig {
  const routing = loadLLMRoutingConfig();
  const moduleRoutes = { ...routing.moduleRoutes };
  if (profileId && routing.profiles.some(p => p.id === profileId)) {
    moduleRoutes[moduleKey] = profileId;
  } else {
    delete moduleRoutes[moduleKey];
  }
  return saveLLMRoutingConfig({ ...routing, moduleRoutes });
}

export function resolveLLMProfile(moduleKey?: LLMModuleKey): LLMProfile | null {
  const routing = loadLLMRoutingConfig();
  if (routing.profiles.length > 0) {
    const routedId = moduleKey ? routing.moduleRoutes[moduleKey] : undefined;
    if (routedId) {
      const routed = routing.profiles.find(p => p.id === routedId);
      if (routed) return routed;
    }
    const def = routing.profiles.find(p => p.id === routing.defaultProfileId) ?? routing.profiles[0];
    if (def) return def;
  }
  return null;
}

export function resolveLLMConfig(moduleKey?: LLMModuleKey): LLMConfig | null {
  const profile = resolveLLMProfile(moduleKey);
  if (profile) return stripProfileMeta(profile);
  return _config ? stripProfileMeta(_config) : null;
}

export function hasConfiguredLLM(): boolean {
  return resolveLLMConfig() !== null;
}

// The UI allows only one generation at a time. Legacy helpers inherit its signal
// so existing function signatures remain compatible while Stop cancels all fetches.
let currentScope: CacheScope | undefined;
let runningScope: (CacheScope & BillingTarget) | undefined;
export function setBillingTarget(target?: BillingTarget) {
  if (runningScope) runningScope = { projectId: runningScope.projectId, lang: runningScope.lang, ...target };
}
export function setGenerationScope(scope?: CacheScope) { currentScope = scope; }
export function setDefaultGenerationSignal(signal?: AbortSignal) {
  _defaultSignal = signal;
  runningScope = signal ? currentScope : undefined;
}
export function setGenerationProgressListener(listener?: StreamProgressCallback) { _progressListener = listener; }
export function clearGenerationResults() { _generationResults = []; }
export function currentGenerationUsage() { return sumUsage(_generationResults.map(result => result.usage)); }
export function consumeGenerationResults(): GenerationBatchMeta {
  const usage = currentGenerationUsage();
  const last = _generationResults.at(-1);
  _generationResults = [];
  return {
    usage,
    modelInfo: last ? { provider: last.provider, model: last.model } : undefined,
  };
}

export function initLLM(config: LLMConfig) {
  const clean = stripProfileMeta({ ...config, model: config.model || DEFAULT_MODELS[config.provider] });
  _config = clean;
  saveLLMConfig(clean);
  const store = browserStorage();
  if (store) {
    let routing: LLMRoutingConfig | null = null;
    try {
      const rawV2 = store.getItem(LLM_PROFILES_STORAGE_KEY);
      if (rawV2) {
        const parsed = JSON.parse(rawV2) as Partial<LLMRoutingConfig>;
        if (parsed && parsed.version === 2 && Array.isArray(parsed.profiles)) {
          routing = normalizeRoutingConfig({
            version: 2,
            defaultProfileId: parsed.defaultProfileId ?? null,
            profiles: parsed.profiles,
            moduleRoutes: parsed.moduleRoutes ?? {},
          });
        }
      }
    } catch { routing = null; }
    const now = Date.now();
    if (!routing || routing.profiles.length === 0) {
      store.setItem(LLM_PROFILES_STORAGE_KEY, JSON.stringify({
        version: 2,
        defaultProfileId: 'default',
        profiles: [{ id: 'default', name: '默认接口', ...clean, createdAt: now, updatedAt: now }],
        moduleRoutes: {},
      } satisfies LLMRoutingConfig));
    } else {
      const targetId = routing.defaultProfileId ?? routing.profiles[0].id;
      const updatedProfiles = routing.profiles.map(item => (
        item.id === targetId ? { ...item, ...clean, updatedAt: now } : item
      ));
      store.setItem(LLM_PROFILES_STORAGE_KEY, JSON.stringify({
        ...routing,
        defaultProfileId: targetId,
        profiles: updatedProfiles,
      } satisfies LLMRoutingConfig));
    }
  }
  notifyLLMListeners();
}

export function getConfig(): LLMConfig | null { return _config; }

export function saveLLMConfig(config: LLMConfig) {
  browserStorage()?.setItem(LEGACY_LLM_STORAGE_KEY, JSON.stringify(stripProfileMeta(config)));
}

export function loadLLMConfig(): LLMConfig | null {
  const routing = loadLLMRoutingConfig();
  const def = routing.profiles.find(p => p.id === routing.defaultProfileId) ?? routing.profiles[0];
  if (def) return stripProfileMeta(def);
  return parseLegacyLLMConfig();
}

const object = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' ? value as Record<string, unknown> : {};

const GENERATE_TIMEOUT_MS = 600_000;
const MODELS_TIMEOUT_MS = 30_000;
const GENERATE_TIMEOUT_MESSAGE = '等待模型响应超时（已超过 10 分钟）。如果使用了推理模型或高思考强度，建议在「AI 接口」中调低思考强度、换用更快模型或稍后重试。';

export function isTimeoutError(error: unknown, timeout?: AbortSignal): boolean {
  if (timeout?.aborted) return true;
  if (error instanceof Error) {
    return error.name === 'TimeoutError' || /signal timed out/i.test(error.message);
  }
  return false;
}

export function formatStreamOrBodyError(
  error: unknown,
  options: { signal?: AbortSignal; timeout?: AbortSignal; apiKey: string },
): Error {
  if (options.signal?.aborted) {
    const reason = options.signal.reason;
    return reason instanceof Error ? reason : new DOMException('生成已停止', 'AbortError');
  }
  if (isTimeoutError(error, options.timeout)) {
    return new Error(GENERATE_TIMEOUT_MESSAGE);
  }
  const detail = error instanceof Error ? error.message : '流式请求失败';
  return new Error(detail.split(options.apiKey.trim()).join('[密钥已隐藏]').slice(0, 400));
}

export class LLMConnectionError extends Error {
  readonly useProxy: boolean;

  constructor(useProxy: boolean) {
    super(useProxy
      ? '无法连接本地代理，请确认开发服务器仍在运行，并重启 npm run dev 后再试'
      : '无法连接 AI 接口，请检查网络、HTTPS 地址及服务端跨域（CORS）配置；本机运行请使用 npm run dev');
    this.useProxy = useProxy;
  }
}

async function request(
  config: LLMConfig,
  operation: LLMOperation,
  input?: GenerationInput,
  signal?: AbortSignal,
  onDelta?: StreamDeltaCallback,
  rejectExtension?: (status: number, detail: string) => boolean,
) {
  const upstream = buildLLMRequest(config, operation, input);
  const useProxy = import.meta.env?.DEV === true;
  const timeout = AbortSignal.timeout(operation === 'models' ? MODELS_TIMEOUT_MS : GENERATE_TIMEOUT_MS);
  if (operation === 'generate') {
    _progressListener?.({ phase: 'waiting', chars: 0, reasoningChars: 0 });
  }
  let response: Response;
  try {
    response = await fetch(useProxy ? '/api/llm' : upstream.url, {
      method: useProxy ? 'POST' : upstream.method,
      headers: useProxy ? { 'Content-Type': 'application/json', 'X-LN-Studio': '1' } : upstream.headers,
      body: useProxy ? JSON.stringify({ config: { ...stripProfileMeta(config), prices: undefined }, operation, input }) : upstream.body,
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
  } catch (error) {
    if (signal?.aborted) throw error;
    if (isTimeoutError(error, timeout)) throw new Error(GENERATE_TIMEOUT_MESSAGE);
    throw new LLMConnectionError(useProxy);
  }
  if (response.ok && response.headers.get('content-type')?.includes('text/event-stream')) {
    try { return await readLLMStream(response, onDelta, _progressListener); }
    catch (error) {
      throw formatStreamOrBodyError(error, { signal, timeout, apiKey: config.apiKey });
    }
  }
  let text: string;
  try {
    text = await response.text();
  } catch (error) {
    throw formatStreamOrBodyError(error, { signal, timeout, apiKey: config.apiKey });
  }
  let data: Record<string, unknown> = {};
  try { data = object(JSON.parse(text)); }
  catch {
    if (response.ok) throw new Error(`接口返回了非 JSON 内容（HTTP ${response.status}），请检查 Base URL 是否为 API 地址${useProxy ? '，并确认开发服务器已重启' : ''}`);
  }
  if (!response.ok) {
    if ([408, 504, 524].includes(response.status)) throw new Error(`上游网关等待模型响应超时（HTTP ${response.status}）。请降低思考强度、减少单次生成内容或稍后重试；增加本地超时无法延长服务商的网关时限。`);
    const detail = object(data.error).message || data.message || (typeof data.error === 'string' ? data.error : '') || response.statusText;
    const safeDetail = String(detail).split(config.apiKey.trim()).join('[密钥已隐藏]').slice(0, 300);
    if (rejectExtension?.(response.status, `${safeDetail} ${String(object(data.error).param ?? '')}`)) {
      throw new Error('接口不支持缓存扩展，本次未自动重发。此页面后续请求将使用标准兼容模式。');
    }
    throw new Error(`接口错误（HTTP ${response.status}）：${safeDetail}`);
  }
  return data;
}

export async function listModels(config: LLMConfig, signal?: AbortSignal): Promise<LLMModel[]> {
  const data = await request(config, 'models', undefined, signal);
  const entries = config.provider === 'gemini' ? data.models : data.data;
  if (!Array.isArray(entries)) throw new Error('接口未返回有效的模型列表，请确认服务支持 /models 接口');
  const models = new Map<string, LLMModel>();
  for (const entry of entries) {
    const item = object(entry);
    if (config.provider === 'gemini' && Array.isArray(item.supportedGenerationMethods)
      && !item.supportedGenerationMethods.includes('generateContent')) continue;
    const id = config.provider === 'gemini' ? String(item.name || '').replace(/^models\//, '') : item.id;
    if (typeof id !== 'string' || !id.trim()) continue;
    models.set(id, { id, name: String(item.displayName || item.display_name || id) });
  }
  if (!models.size) throw new Error('接口返回的模型列表为空，请检查密钥权限或联系提供商');
  return [...models.values()].sort((a, b) => a.id.localeCompare(b.id));
}

function normalizeFinishReason(value: unknown): LLMResult['finishReason'] {
  if (typeof value !== 'string' || !value) return undefined;
  const reason = value.toLowerCase();
  if (['stop', 'end_turn', 'completed'].includes(reason)) return 'stop';
  if (['length', 'max_tokens', 'max_output_tokens'].includes(reason)) return 'length';
  if (['content_filter', 'safety', 'blocked'].includes(reason)) return 'content_filter';
  return 'other';
}

async function generateWithInput(
  config: LLMConfig,
  input: GenerationInput,
  signal?: AbortSignal,
  onDelta?: StreamDeltaCallback,
  moduleKey?: LLMModuleKey,
  scope = _defaultSignal ? runningScope : currentScope,
): Promise<LLMResult> {
  const trace = startTrace(config, input, scope, moduleKey);
  const started = performance.now();
  let first: number | undefined;
  const data = await request(config, 'generate', trace.input, signal, (delta, accumulated) => {
    first ??= Math.round(performance.now() - started);
    onDelta?.(delta, accumulated);
  }, trace.reject);
  let content: unknown;
  let finishReason: LLMResult['finishReason'];
  if (config.provider === 'gemini') {
    const candidate = object(Array.isArray(data.candidates) ? data.candidates[0] : undefined);
    const parts = object(candidate.content).parts;
    content = Array.isArray(parts) ? parts.map(part => object(part).text || '').join('') : '';
    finishReason = normalizeFinishReason(candidate.finishReason);
  } else if (config.provider === 'claude') {
    content = Array.isArray(data.content) ? data.content.map(part => object(part).text || '').join('') : '';
    finishReason = normalizeFinishReason(data.stop_reason);
  } else if (isOpenAICompatible(config.provider) && getAPIFormat(config) === 'responses') {
    if (data.error || data.status === 'failed') {
      const detail = String(object(data.error).message || '模型生成失败').split(config.apiKey.trim()).join('[密钥已隐藏]');
      throw new Error(detail.slice(0, 300));
    }
    if (data.status === 'incomplete') throw new Error('模型输出不完整或被截断，请降低思考强度或增加输出额度后重试');
    content = Array.isArray(data.output) ? data.output.filter(item => object(item).type === 'message').map(item => {
      const parts = object(item).content;
      return Array.isArray(parts) ? parts.filter(part => object(part).type === 'output_text')
        .map(part => typeof object(part).text === 'string' ? object(part).text : '').join('') : '';
    }).filter(Boolean).join('\n\n') : '';
    if (!content && typeof data.output_text === 'string') content = data.output_text;
    finishReason = normalizeFinishReason(data.status);
  } else {
    const choice = object(Array.isArray(data.choices) ? data.choices[0] : undefined);
    content = object(choice.message).content;
    finishReason = normalizeFinishReason(choice.finish_reason);
  }
  if (typeof content !== 'string' || !content.trim()) throw new Error('接口没有返回文本，请确认所选模型支持对话生成并检查输出额度');
  const durationMs = Math.round(performance.now() - started);
  const usage = readUsage(data, config.provider);
  trace.finish(durationMs, first, usage);
  if (scope && moduleKey) recordUsage(scope, usage, config.prices);
  return {
    text: content,
    usage,
    model: config.model,
    provider: config.provider,
    finishReason,
    durationMs,
  };
}

async function generate(
  config: LLMConfig,
  prompt: string,
  maxTokens: number,
  signal?: AbortSignal,
  onDelta?: StreamDeltaCallback,
): Promise<LLMResult> {
  return generateWithInput(config, { prompt, maxTokens }, signal, onDelta);
}

export async function testConnection(config: LLMConfig, signal?: AbortSignal): Promise<{ latencyMs: number; preview: string }> {
  const started = performance.now();
  const timeout = AbortSignal.timeout(30000);
  // 推理模型需要给内部推理留出额度，避免连通正常却没有正文。
  const usesReasoning = config.reasoningEffort ? config.reasoningEffort !== 'none' : /^(gpt-[56]|o\d)/.test(config.model);
  const maxTokens = usesReasoning ? 4096 : 128;
  try {
    const result = await generate(config, 'Reply with OK.', maxTokens, signal ? AbortSignal.any([signal, timeout]) : timeout);
    return { latencyMs: Math.round(performance.now() - started), preview: result.text.trim().slice(0, 100) };
  } catch (error) {
    if (timeout.aborted && !signal?.aborted) throw new Error('连接测试超时（30秒），请稍后重试或检查模型服务状态');
    throw error;
  }
}

export interface RequestSelectionItem {
  title: string;
  reason: string;
  source: string;
}
export interface RequestSelectionSummary {
  included: RequestSelectionItem[];
  excludedCount: number;
  excludedNote?: string;
  budgetBySection?: Record<string, number>;
}
export const PREVIEW_OTHER_TASKS = 'ln:preview-other-tasks';
export type RequestPreview = {
  prompt: string;
  maxTokens: number;
  model?: string;
  signal?: AbortSignal;
  prices?: LLMConfig['prices'];
  selectionSummary?: RequestSelectionSummary;
};
let requestPreview: ((input: RequestPreview) => Promise<boolean>) | undefined;
let nextSelectionSummary: RequestSelectionSummary | undefined;
export function setRequestPreview(handler?: typeof requestPreview) { requestPreview = handler; }
export function setNextRequestSelectionSummary(summary?: RequestSelectionSummary) { nextSelectionSummary = summary; }

export async function genWithMeta(
  prompt: string,
  maxTokens = 4096,
  signal?: AbortSignal,
  onDelta?: StreamDeltaCallback,
  moduleKey?: LLMModuleKey,
  alreadyReviewed = false,
): Promise<LLMResult> {
  const activeConfig = resolveLLMProfile(moduleKey) ?? _config;
  const scope = _defaultSignal ? runningScope : currentScope;
  const inherited = signal ?? _defaultSignal;
  assertSignalCollaboration(inherited);
  const selectionSummary = nextSelectionSummary;
  nextSelectionSummary = undefined;
  if (requestPreview && !alreadyReviewed && moduleKey && ['planning', 'review', 'memory', 'analysis', 'deai'].includes(moduleKey)
    && globalThis.localStorage?.getItem(PREVIEW_OTHER_TASKS) === '1') {
    const approved = await requestPreview({ prompt, maxTokens, model: activeConfig?.model, signal: inherited, prices: activeConfig?.prices, selectionSummary });
    if (!approved) throw new DOMException('已取消发送', 'AbortError');
  }
  inherited?.throwIfAborted();
  if (!activeConfig) throw new Error('请先配置 AI API');
  const result = await generateWithInput(activeConfig, { prompt, maxTokens }, inherited, onDelta, moduleKey, scope);
  _generationResults.push(result);
  tokenUsageCalibration.record(prompt, result.usage?.inputTokens);
  return result;
}

export async function gen(
  prompt: string,
  maxTokens = 4096,
  signal?: AbortSignal,
  onDelta?: StreamDeltaCallback,
  moduleKey?: LLMModuleKey,
): Promise<string> {
  return (await genWithMeta(prompt, maxTokens, signal, onDelta, moduleKey)).text;
}

export async function genChatWithMeta(
  messages: LLMChatMessage[],
  options?: {
    systemPrompt?: string;
    maxTokens?: number;
    signal?: AbortSignal;
    onDelta?: StreamDeltaCallback;
    moduleKey?: LLMModuleKey;
  },
): Promise<LLMResult> {
  const activeConfig = resolveLLMProfile(options?.moduleKey) ?? _config;
  if (!activeConfig) throw new Error('请先配置 AI API');
  const maxTokens = options?.maxTokens ?? 4096;
  const inherited = options?.signal ?? _defaultSignal;
  assertSignalCollaboration(inherited);
  const result = await generateWithInput(
    activeConfig,
    { messages, systemPrompt: options?.systemPrompt, maxTokens },
    inherited,
    options?.onDelta,
    options?.moduleKey ?? 'chat',
  );
  _generationResults.push(result);
  const promptText = [
    options?.systemPrompt ?? '',
    ...messages.map(message => `${message.role}:${message.content}`),
  ].join('\n');
  tokenUsageCalibration.record(promptText, result.usage?.inputTokens);
  return result;
}

export async function genChat(
  messages: LLMChatMessage[],
  options?: {
    systemPrompt?: string;
    maxTokens?: number;
    signal?: AbortSignal;
    onDelta?: StreamDeltaCallback;
    moduleKey?: LLMModuleKey;
  },
): Promise<string> {
  return (await genChatWithMeta(messages, options)).text;
}
