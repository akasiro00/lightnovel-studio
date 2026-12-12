export type Provider = 'gemini' | 'claude' | 'openai' | 'custom';
export type APIFormat = 'chat-completions' | 'responses';
export type CacheMode = 'auto' | 'standard' | 'advanced' | 'off';
export type ReasoningEffort = 'none' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max' | 'ultra';

export interface LLMConfig {
  provider: Provider;
  apiKey: string;
  model: string;
  baseUrl?: string;
  apiFormat?: APIFormat;
  reasoningEffort?: ReasoningEffort;
  temperature?: number;
  cacheMode?: CacheMode;
  cacheRetention?: '24h';
  prices?: import('./services/llm-usage.ts').TokenPrices;
}

export type LLMModuleKey = 'writing' | 'review' | 'deai' | 'planning' | 'memory' | 'chat' | 'analysis';

export interface LLMProfile extends LLMConfig {
  id: string;
  name: string;
  createdAt?: number;
  updatedAt?: number;
}

export interface LLMRoutingConfig {
  version: 2;
  defaultProfileId: string | null;
  profiles: LLMProfile[];
  moduleRoutes: Partial<Record<LLMModuleKey, string>>;
}

export interface LLMModuleMeta {
  key: LLMModuleKey;
  label: string;
  description: string;
}

export const LLM_MODULE_META: LLMModuleMeta[] = [
  { key: 'writing', label: '写作正文', description: '章节正文生成、续写、场景展开、对话生成与选区改写' },
  { key: 'review', label: '推敲与审查', description: '整合性校验、连续性审查、读者视角体验评估' },
  { key: 'deai', label: '去 AI 味精修', description: '写作台与推敲页局部/整章去 AI 味润色' },
  { key: 'planning', label: '构思与大纲规划', description: '世界观设定、角色群、总纲、分卷卷纲、章纲与场景规划' },
  { key: 'memory', label: '记忆提取与审计', description: '章节记忆提案提取与记忆冲突 AI 审计' },
  { key: 'chat', label: 'AI 创作顾问对话', description: '顾问对话交流与对话沉淀设定' },
  { key: 'analysis', label: '已有稿件反向分析', description: '中途导入小说自动拆解并反推总纲、世界观与角色' },
];

export type LLMOperation = 'models' | 'generate';
export interface LLMChatMessage {
  role: 'user' | 'assistant';
  content: string;
}
export interface GenerationInput {
  cacheKey?: string;
  cacheControl?: boolean;
  prompt?: string;
  systemPrompt?: string;
  messages?: LLMChatMessage[];
  maxTokens: number;
}

export const isOpenAICompatible = (provider: Provider) => provider === 'openai' || provider === 'custom';

// 缺少协议的已保存配置继续使用旧版 Chat Completions。
export function getAPIFormat(config: LLMConfig): APIFormat {
  return config.apiFormat ?? 'chat-completions';
}

export function getReasoningEfforts(model: string): ReasoningEffort[] {
  let efforts: ReasoningEffort[] = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'];
  if (/^gpt-6/.test(model)) efforts = efforts.filter(value => value !== 'minimal');
  if (/^(gpt-6\.1-sol|gpt-6-astra|o\d)(?:-|$)/.test(model)) efforts = efforts.filter(value => value !== 'none');
  if (/^gpt-6-luna(?:-|$)/.test(model)) efforts = efforts.filter(value => value !== 'ultra');
  return efforts;
}

export function supportsTemperature(config: Pick<LLMConfig, 'provider' | 'model' | 'reasoningEffort'>): boolean {
  if (!isOpenAICompatible(config.provider)) return true;
  if (/^(gpt-6\.1-sol|gpt-6-astra|o\d)(?:-|$)/.test(config.model)) return false;
  // 默认推理不等于关闭推理；已知推理模型只有显式 none 才允许温度。
  if (/^gpt-[56]/.test(config.model)) return config.reasoningEffort === 'none';
  return true;
}

export function normalizeBaseUrl(baseUrl: string): string {
  let url: URL;
  try { url = new URL(baseUrl.trim()); }
  catch { throw new Error('请填写有效的 Base URL，例如 https://api.example.com/v1'); }
  if (!['http:', 'https:'].includes(url.protocol)) throw new Error('Base URL 只支持 HTTP 或 HTTPS');
  if (url.username || url.password || url.search || url.hash) throw new Error('Base URL 请只填写接口地址，不要包含账号、查询参数或锚点');
  let path = url.pathname.replace(/\/+$/, '').replace(/\/(chat\/completions|responses|models)$/, '');
  if (!path) path = '/v1';
  return url.origin + path;
}

// 浏览器与本地代理使用同一套地址、认证和请求体规则。
export function buildLLMRequest(config: LLMConfig, operation: LLMOperation, input?: GenerationInput) {
  if (!config || !['gemini', 'claude', 'openai', 'custom'].includes(config.provider)) throw new Error('不支持的 AI 提供商');
  if (!['models', 'generate'].includes(operation)) throw new Error('不支持的 AI 操作');
  const apiKey = typeof config.apiKey === 'string' ? config.apiKey.trim() : '';
  if (!apiKey || apiKey.length > 8192 || /[^\x21-\x7e]/.test(apiKey)) throw new Error('请填写有效的 API Key，不要包含空格或中文字符');
  if (operation === 'generate' && (typeof config.model !== 'string' || !config.model.trim() || config.model.length > 256)) throw new Error('请先获取并选择模型');
  if (operation === 'generate') {
    if (!input || !Number.isInteger(input.maxTokens) || input.maxTokens < 1 || input.maxTokens > 65536) {
      throw new Error('无效的生成参数');
    }
    const hasPrompt = input.prompt !== undefined;
    const hasMessages = input.messages !== undefined;
    if (!hasPrompt && !hasMessages) throw new Error('无效的生成参数');
    if (hasPrompt && typeof input.prompt !== 'string') throw new Error('无效的生成参数');
    if (input.systemPrompt !== undefined && typeof input.systemPrompt !== 'string') throw new Error('无效的生成参数');
    if (hasMessages) {
      if (!Array.isArray(input.messages) || input.messages.length === 0 || input.messages.length > 200) {
        throw new Error('无效的对话消息列表');
      }
      for (const message of input.messages) {
        if (!message || (message.role !== 'user' && message.role !== 'assistant')
          || typeof message.content !== 'string' || !message.content.trim()) {
          throw new Error('对话消息格式无效');
        }
      }
    }
  }
  const apiFormat = getAPIFormat(config);
  if (config.cacheMode !== undefined && !['auto', 'standard', 'advanced', 'off'].includes(config.cacheMode)) throw new Error('无效的缓存模式');
  if (config.cacheRetention !== undefined && config.cacheRetention !== '24h') throw new Error('无效的缓存期限');
  if (input?.cacheKey !== undefined && (typeof input.cacheKey !== 'string' || !/^[0-9a-f]{64}$/.test(input.cacheKey))) throw new Error('无效的缓存标识');
  if (input?.cacheControl !== undefined && typeof input.cacheControl !== 'boolean') throw new Error('无效的缓存参数');
  if (!['chat-completions', 'responses'].includes(apiFormat)) throw new Error('不支持的 API 协议');
  if (operation === 'generate') {
    if (config.reasoningEffort !== undefined && (!isOpenAICompatible(config.provider)
      || !getReasoningEfforts(config.model).includes(config.reasoningEffort))) throw new Error('当前模型不支持所选思考强度');
    if (config.temperature !== undefined) {
      const max = config.provider === 'claude' ? 1 : 2;
      if (!Number.isFinite(config.temperature) || config.temperature < 0 || config.temperature > max) throw new Error(`温度必须介于 0 与 ${max} 之间`);
      if (!supportsTemperature(config)) throw new Error('当前模型的推理模式不支持温度，请使用模型默认值');
    }
  }

  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  let url: string;
  if (config.provider === 'gemini') {
    headers['x-goog-api-key'] = apiKey;
    url = 'https://generativelanguage.googleapis.com/v1beta/models';
    url += operation === 'models' ? '?pageSize=1000' : `/${encodeURIComponent(config.model.trim())}:generateContent`;
  } else if (config.provider === 'claude') {
    headers['x-api-key'] = apiKey;
    headers['anthropic-version'] = '2023-06-01';
    headers['anthropic-dangerous-direct-browser-access'] = 'true';
    url = 'https://api.anthropic.com/v1/' + (operation === 'models' ? 'models?limit=1000' : 'messages');
  } else {
    headers.Authorization = `Bearer ${apiKey}`;
    const base = config.provider === 'custom'
      ? normalizeBaseUrl(typeof config.baseUrl === 'string' ? config.baseUrl : '')
      : 'https://api.openai.com/v1';
    url = base + (operation === 'models' ? '/models' : apiFormat === 'responses' ? '/responses' : '/chat/completions');
  }

  let payload: Record<string, unknown> | undefined;
  if (operation === 'generate' && input) {
    const { prompt, systemPrompt, messages, maxTokens } = input;
    const useChatMessages = Array.isArray(messages) && messages.length > 0;
    const cleanSystem = typeof systemPrompt === 'string' && systemPrompt.trim() ? systemPrompt : undefined;
    if (config.provider === 'gemini') {
      payload = {
        ...(cleanSystem ? { systemInstruction: { parts: [{ text: cleanSystem }] } } : {}),
        contents: useChatMessages
          ? messages.map(message => ({
            role: message.role === 'assistant' ? 'model' : 'user',
            parts: [{ text: message.content }],
          }))
          : [{ parts: [{ text: prompt ?? '' }] }],
        generationConfig: {
          maxOutputTokens: maxTokens, ...(config.temperature !== undefined ? { temperature: config.temperature } : {}),
        },
      };
    } else if (isOpenAICompatible(config.provider) && apiFormat === 'responses') {
      payload = {
        model: config.model.trim(),
        input: useChatMessages
          ? messages.map(message => ({ role: message.role, content: message.content }))
          : (prompt ?? ''),
        max_output_tokens: maxTokens,
        store: false,
      };
      if (cleanSystem) payload.instructions = cleanSystem;
      if (config.reasoningEffort !== undefined) payload.reasoning = { effort: config.reasoningEffort };
    } else {
      const chatMessages = useChatMessages
        ? messages.map(message => ({ role: message.role, content: message.content }))
        : [{ role: 'user', content: prompt ?? '' }];
      payload = {
        model: config.model.trim(),
        messages: config.provider === 'claude'
          ? chatMessages
          : [...(cleanSystem ? [{ role: 'system', content: cleanSystem }] : []), ...chatMessages],
      };
      if (config.provider === 'claude') {
        payload.max_tokens = maxTokens;
        if (config.cacheMode === 'advanced' && input.cacheControl) payload.cache_control = { type: 'ephemeral' };
        if (cleanSystem) payload.system = cleanSystem;
      } else {
        if (config.provider === 'openai' || /^(gpt-[56]|o\d)/.test(config.model)) payload.max_completion_tokens = maxTokens;
        else payload.max_tokens = maxTokens;
        if (config.reasoningEffort !== undefined) payload.reasoning_effort = config.reasoningEffort;
      }
    }
    if (config.provider !== 'gemini' && config.temperature !== undefined) payload.temperature = config.temperature;
    if (isOpenAICompatible(config.provider)) {
      if (input.cacheKey && (config.cacheMode === 'advanced' || (config.provider === 'openai' && (config.cacheMode ?? 'auto') === 'auto'))) {
        payload.prompt_cache_key = input.cacheKey;
        if (config.cacheMode === 'advanced' && config.cacheRetention === '24h') payload.prompt_cache_retention = '24h';
      }
      payload.stream = true;
      if (apiFormat === 'chat-completions') payload.stream_options = { include_usage: true };
    }
  }
  return { url, method: operation === 'models' ? 'GET' : 'POST', headers,
    body: payload ? JSON.stringify(payload) : undefined };
}
