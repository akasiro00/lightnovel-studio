import React, { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  Check,
  CheckCircle2,
  Copy,
  Eye,
  EyeOff,
  KeyRound,
  Layers,
  Loader2,
  Plus,
  RefreshCw,
  Search,
  Star,
  Trash2,
  X,
} from 'lucide-react';
import {
  deleteLLMProfile,
  LLM_MODULE_META,
  listModels,
  loadLLMRoutingConfig,
  PROVIDER_LABELS,
  resolveLLMProfile,
  saveLLMRoutingConfig,
  setDefaultLLMProfile,
  setModuleLLMRoute,
  testConnection,
  upsertLLMProfile,
} from '../llm';
import type {
  APIFormat,
  LLMConfig,
  LLMModel,
  LLMProfile,
  LLMRoutingConfig,
  Provider,
  ReasoningEffort,
} from '../llm';
import { getReasoningEfforts, isOpenAICompatible, normalizeBaseUrl, supportsTemperature } from '../llm-api';
import { usePresetDisplay } from './PresetDisplay';

function cacheSettings(profile?: LLMConfig | null) {
  return { cacheMode: profile?.cacheMode ?? 'auto', cacheRetention: profile?.cacheRetention, prices: profile?.prices ?? {} };
}

const PROVIDER_INFO: Record<Provider, { url: string; hint: string }> = {
  custom: { url: '', hint: '支持第三方中转、DeepSeek、Qwen 等 OpenAI 兼容接口，可配置多个不同用途实例。' },
  openai: { url: 'https://api.openai.com/v1', hint: '使用 OpenAI 官方接口。' },
  gemini: { url: 'https://generativelanguage.googleapis.com/v1beta', hint: '使用 Google AI Studio 的 API Key。' },
  claude: { url: 'https://api.anthropic.com/v1', hint: '使用 Anthropic 官方接口。' },
};

type Feedback = { type: 'success' | 'error'; text: string } | null;
type TabMode = 'profiles' | 'routes';

export default function ApiKeyModal({ onClose }: { onClose: () => void }) {
  const [routing, setRouting] = useState<LLMRoutingConfig>(loadLLMRoutingConfig);
  const initialSelected = routing.profiles.find(p => p.id === routing.defaultProfileId) ?? routing.profiles[0];
  const { label } = usePresetDisplay();
  const [cache, setCache] = useState(() => cacheSettings(initialSelected));

  const [tab, setTab] = useState<TabMode>('profiles');
  const [editingId, setEditingId] = useState<string | null>(initialSelected?.id ?? null);
  const [profileName, setProfileName] = useState(initialSelected?.name || '');
  const [provider, setProvider] = useState<Provider>(initialSelected?.provider || 'custom');
  const [apiKey, setApiKey] = useState(initialSelected?.apiKey || '');
  const [baseUrl, setBaseUrl] = useState(initialSelected?.baseUrl || '');
  const [model, setModel] = useState(initialSelected?.model || '');
  const [apiFormat, setApiFormat] = useState<APIFormat>(
    initialSelected ? (initialSelected.apiFormat ?? 'chat-completions') : 'responses',
  );
  const [reasoningEffort, setReasoningEffort] = useState<ReasoningEffort | ''>(initialSelected?.reasoningEffort || '');
  const [temperature, setTemperature] = useState(
    initialSelected?.temperature === undefined ? '' : String(initialSelected.temperature),
  );
  const [models, setModels] = useState<LLMModel[]>(
    initialSelected?.model ? [{ id: initialSelected.model, name: initialSelected.model }] : [],
  );
  const [fetched, setFetched] = useState(false);
  const [search, setSearch] = useState('');
  const [showKey, setShowKey] = useState(false);
  const [pending, setPending] = useState<'models' | 'test' | null>(null);
  const [feedback, setFeedback] = useState<Feedback>(null);

  const requestRef = useRef<AbortController | null>(null);
  const dialogRef = useRef<HTMLElement>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  useEffect(() => {
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    dialogRef.current?.querySelector<HTMLElement>('[aria-pressed="true"]')?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') closeRef.current();
      if (event.key !== 'Tab') return;
      const controls = dialogRef.current?.querySelectorAll<HTMLElement>(
        'button:not(:disabled), input:not(:disabled), select:not(:disabled)',
      );
      if (!controls?.length) return;
      const first = controls[0];
      const last = controls[controls.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      }
      if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
      requestRef.current?.abort();
      previousFocus?.focus();
    };
  }, []);

  const cancel = () => {
    requestRef.current?.abort();
    requestRef.current = null;
    setPending(null);
    setFeedback(null);
  };

  const resetConnection = () => {
    cancel();
    setModels([]);
    setModel('');
    setSearch('');
    setFetched(false);
  };

  const loadProfileIntoForm = (profile: LLMProfile | null) => {
    cancel();
    setCache(cacheSettings(profile));
    if (!profile) {
      setEditingId(null);
      setProfileName('');
      setProvider('custom');
      setApiKey('');
      setBaseUrl('');
      setModel('');
      setApiFormat('responses');
      setReasoningEffort('');
      setTemperature('');
      setModels([]);
      setSearch('');
      setFetched(false);
      return;
    }
    setEditingId(profile.id);
    setProfileName(profile.name);
    setProvider(profile.provider);
    setApiKey(profile.apiKey);
    setBaseUrl(profile.baseUrl || '');
    setModel(profile.model);
    setApiFormat(profile.apiFormat ?? 'chat-completions');
    setReasoningEffort(profile.reasoningEffort || '');
    setTemperature(profile.temperature === undefined ? '' : String(profile.temperature));
    setModels(profile.model ? [{ id: profile.model, name: profile.model }] : []);
    setSearch('');
    setFetched(false);
  };

  const changeProvider = (next: Provider) => {
    if (next === provider) return;
    resetConnection();
    setProvider(next);
    setCache(cacheSettings());
    setApiKey('');
    setBaseUrl('');
    setApiFormat('responses');
    setReasoningEffort('');
    setTemperature('');
  };

  const compatible = isOpenAICompatible(provider);
  const temperatureAllowed = supportsTemperature({ provider, model, reasoningEffort: reasoningEffort || undefined });
  const maxTemperature = provider === 'claude' ? 1 : 2;
  const invalidTemperature = temperatureAllowed && temperature !== '' && (
    !Number.isFinite(Number(temperature)) || Number(temperature) < 0 || Number(temperature) > maxTemperature
  );

  const selectModel = (next: string) => {
    const effort = reasoningEffort && getReasoningEfforts(next).includes(reasoningEffort) ? reasoningEffort : '';
    setModel(next);
    setReasoningEffort(effort);
    if (!supportsTemperature({ provider, model: next, reasoningEffort: effort || undefined })) setTemperature('');
  };

  const currentConfig = (): LLMConfig => ({
    cacheMode: cache.cacheMode,
    cacheRetention: compatible && cache.cacheMode === 'advanced' ? cache.cacheRetention : undefined,
    prices: cache.prices,
    provider,
    apiKey: apiKey.trim(),
    model,
    baseUrl: provider === 'custom' ? normalizeBaseUrl(baseUrl) : undefined,
    apiFormat: compatible ? apiFormat : undefined,
    reasoningEffort: compatible ? reasoningEffort || undefined : undefined,
    temperature: temperatureAllowed && temperature !== '' ? Number(temperature) : undefined,
  });

  const canConnect = !!apiKey.trim() && (provider !== 'custom' || !!baseUrl.trim());

  const run = async (action: 'models' | 'test') => {
    cancel();
    const controller = new AbortController();
    requestRef.current = controller;
    setPending(action);
    try {
      const config = currentConfig();
      if (action === 'models') {
        const fetchedModels = await listModels(config, controller.signal);
        if (requestRef.current !== controller || controller.signal.aborted) return;
        setModels(fetchedModels);
        setFetched(true);
        setSearch('');
        selectModel(fetchedModels.some(item => item.id === model) ? model : fetchedModels[0].id);
        setFeedback({ type: 'success', text: `已获取 ${fetchedModels.length} 个模型，请选择后测试连接或保存。` });
      } else {
        const result = await testConnection(config, controller.signal);
        if (requestRef.current !== controller || controller.signal.aborted) return;
        setFeedback({ type: 'success', text: `连接成功 · ${result.latencyMs} ms · 模型已返回有效文本` });
      }
    } catch (error) {
      if (requestRef.current === controller && !controller.signal.aborted) {
        setFeedback({ type: 'error', text: error instanceof Error ? error.message : '请求失败，请重试' });
      }
    } finally {
      if (requestRef.current === controller) {
        requestRef.current = null;
        setPending(null);
      }
    }
  };

  const saveProfile = (setAsDefault = false) => {
    try {
      const cfg = currentConfig();
      const resolvedName = profileName.trim() || `${PROVIDER_LABELS[cfg.provider]} · ${cfg.model}`;
      const saved = upsertLLMProfile(
        { id: editingId ?? undefined, name: resolvedName, ...cfg },
        { setAsDefault },
      );
      const nextRouting = loadLLMRoutingConfig();
      setRouting(nextRouting);
      setEditingId(saved.id);
      setProfileName(saved.name);
      setFeedback({
        type: 'success',
        text: `已保存接口「${saved.name}」${nextRouting.defaultProfileId === saved.id ? '（当前默认）' : ''}，可继续新建其他接口或前往「模块接口分配」。`,
      });
    } catch (error) {
      setFeedback({ type: 'error', text: error instanceof Error ? error.message : '保存失败' });
    }
  };

  const handleDuplicate = (profile: LLMProfile) => {
    cancel();
    setEditingId(null);
    setProfileName(`${profile.name} 副本`);
    setProvider(profile.provider);
    setApiKey(profile.apiKey);
    setBaseUrl(profile.baseUrl || '');
    setModel(profile.model);
    setApiFormat(profile.apiFormat ?? 'chat-completions');
    setReasoningEffort(profile.reasoningEffort || '');
    setTemperature(profile.temperature === undefined ? '' : String(profile.temperature));
    setModels(profile.model ? [{ id: profile.model, name: profile.model }] : []);
    setCache(cacheSettings(profile));
    setFeedback({ type: 'success', text: '已载入配置副本，请修改名称或模型后点击「保存此接口」。' });
  };

  const handleDelete = (profile: LLMProfile) => {
    if (!window.confirm(`确认删除接口配置「${profile.name}」？已绑定该接口的模块将自动改回默认接口。`)) return;
    const next = deleteLLMProfile(profile.id);
    setRouting(next);
    if (editingId === profile.id) {
      const fallback = next.profiles.find(p => p.id === next.defaultProfileId) ?? next.profiles[0] ?? null;
      loadProfileIntoForm(fallback);
    }
    setFeedback({ type: 'success', text: `已删除接口「${profile.name}」` });
  };

  const handleSetDefault = (profileId: string) => {
    const next = setDefaultLLMProfile(profileId);
    setRouting(next);
  };

  const handleRouteChange = (moduleKey: (typeof LLM_MODULE_META)[number]['key'], profileId: string) => {
    const next = setModuleLLMRoute(moduleKey, profileId || null);
    setRouting(next);
  };

  const resetAllRoutes = () => {
    const next = saveLLMRoutingConfig({ ...routing, moduleRoutes: {} });
    setRouting(next);
  };

  const filtered = models.filter(item => `${item.id} ${item.name}`.toLowerCase().includes(search.toLowerCase()));
  const selected = models.find(item => item.id === model);
  const pinned = selected && !filtered.some(item => item.id === model) ? selected : null;
  const editingProfile = editingId ? routing.profiles.find(p => p.id === editingId) : undefined;
  const defaultProfile = routing.profiles.find(p => p.id === routing.defaultProfileId) ?? routing.profiles[0];

  return (
    <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
      <section
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="api-config-title"
        className="bg-white rounded-2xl shadow-2xl w-full max-w-4xl max-h-[92vh] flex flex-col animate-fade-in overflow-hidden"
      >
        <div className="px-6 py-4 border-b border-stone-100 flex items-center justify-between gap-4">
          <div>
            <h2 id="api-config-title" className="font-semibold text-stone-800 flex items-center gap-2 text-base">
              <KeyRound size={17} /> AI 接口配置与模块路由
            </h2>
            <p className="text-xs text-stone-400 mt-1">
              可创建多个同类型/跨类型接口并自定义用处名称，为不同创作模块自由分配模型
            </p>
          </div>
          <div className="flex items-center gap-2">
            <div className="inline-flex rounded-xl border border-stone-200 bg-stone-50 p-0.5 text-xs">
              <button
                type="button"
                onClick={() => setTab('profiles')}
                className={`px-3 py-1.5 rounded-lg font-medium transition-colors ${
                  tab === 'profiles' ? 'bg-white text-stone-800 shadow-sm' : 'text-stone-500 hover:text-stone-700'
                }`}
              >
                接口配置列表（{routing.profiles.length}）
              </button>
              <button
                type="button"
                onClick={() => setTab('routes')}
                className={`px-3 py-1.5 rounded-lg font-medium transition-colors inline-flex items-center gap-1 ${
                  tab === 'routes' ? 'bg-white text-stone-800 shadow-sm' : 'text-stone-500 hover:text-stone-700'
                }`}
              >
                <Layers size={12} /> 模块接口分配
              </button>
            </div>
            <button onClick={onClose} aria-label="关闭接口配置" className="text-stone-400 hover:text-stone-700 p-2 rounded-lg">
              <X size={18} />
            </button>
          </div>
        </div>

        {tab === 'profiles' ? (
          <div className="flex-1 min-h-0 flex flex-col md:flex-row overflow-hidden">
            {/* 左侧已保存接口清单 */}
            <aside className="w-full md:w-64 shrink-0 border-b md:border-b-0 md:border-r border-stone-100 bg-stone-50/70 p-4 flex flex-col gap-3 max-h-52 md:max-h-none overflow-y-auto scrollbar-thin">
              <button
                type="button"
                onClick={() => loadProfileIntoForm(null)}
                className={`w-full flex items-center justify-center gap-1.5 py-2 px-3 rounded-xl text-xs font-medium border transition-colors ${
                  editingId === null
                    ? 'border-rose-300 bg-rose-50 text-rose-700'
                    : 'border-dashed border-stone-300 bg-white text-stone-600 hover:border-rose-300 hover:text-rose-700'
                }`}
              >
                <Plus size={14} /> 新建接口配置
              </button>

              {routing.profiles.length === 0 ? (
                <p className="text-xs text-stone-400 text-center py-6 leading-relaxed">
                  尚未保存接口，请在右侧填写配置并保存。
                </p>
              ) : (
                <div className="space-y-1.5">
                  {routing.profiles.map(item => {
                    const isEditing = editingId === item.id;
                    const isDefault = routing.defaultProfileId === item.id;
                    return (
                      <div
                        key={item.id}
                        className={`rounded-xl border p-2.5 transition-colors ${
                          isEditing
                            ? 'border-rose-300 bg-rose-50/70'
                            : 'border-stone-200 bg-white hover:border-stone-300'
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => loadProfileIntoForm(item)}
                          className="w-full text-left"
                        >
                          <div className="flex items-center justify-between gap-1.5">
                            <span className="text-xs font-semibold text-stone-800 truncate">{item.name}</span>
                            {isDefault && (
                              <span className="shrink-0 text-[10px] px-1.5 py-0.5 rounded bg-rose-100 text-rose-700 font-medium">
                                默认
                              </span>
                            )}
                          </div>
                          <p className="text-[11px] text-stone-500 mt-0.5 truncate">
                            {PROVIDER_LABELS[item.provider]} · {item.model}
                          </p>
                        </button>
                        <div className="flex items-center justify-end gap-1 mt-2 pt-1.5 border-t border-stone-100">
                          {!isDefault && (
                            <button
                              type="button"
                              onClick={() => handleSetDefault(item.id)}
                              title="设为默认接口"
                              className="text-[11px] px-1.5 py-0.5 rounded text-stone-500 hover:text-rose-700 hover:bg-rose-50 inline-flex items-center gap-0.5"
                            >
                              <Star size={11} /> 设为默认
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => handleDuplicate(item)}
                            title="复制为新接口"
                            className="text-[11px] px-1.5 py-0.5 rounded text-stone-500 hover:text-stone-800 hover:bg-stone-100 inline-flex items-center gap-0.5"
                          >
                            <Copy size={11} /> 复制
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDelete(item)}
                            title="删除接口"
                            className="text-[11px] px-1.5 py-0.5 rounded text-stone-400 hover:text-rose-700 hover:bg-rose-50 inline-flex items-center gap-0.5"
                          >
                            <Trash2 size={11} /> 删除
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </aside>

            {/* 右侧编辑表单 */}
            <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
              <div className="px-6 py-5 overflow-y-auto scrollbar-thin space-y-4 flex-1">
                <div>
                  <label htmlFor="api-profile-name" className="block text-xs font-medium text-stone-500 mb-1.5">
                    接口用处名称（自由命名，便于各模块区分选择）
                  </label>
                  <input
                    id="api-profile-name"
                    type="text"
                    value={profileName}
                    onChange={e => setProfileName(e.target.value)}
                    placeholder="例如：写作正文-Claude / 审查校验-GPT / 去AI味-DeepSeek"
                    className="field-input"
                  />
                </div>

                <div>
                  <p className="text-xs font-medium text-stone-500 mb-2">提供商</p>
                  <div className="grid grid-cols-2 gap-2">
                    {(['custom', 'openai', 'gemini', 'claude'] as Provider[]).map(item => (
                      <button
                        key={item}
                        aria-pressed={provider === item}
                        onClick={() => changeProvider(item)}
                        className={`py-2 px-3 rounded-xl text-sm text-left border transition-colors ${
                          provider === item
                            ? 'border-rose-400 bg-rose-50 text-rose-700 font-medium'
                            : 'border-stone-200 text-stone-600 hover:border-stone-300'
                        }`}
                      >
                        {PROVIDER_LABELS[item]}
                      </button>
                    ))}
                  </div>
                  <p className="text-xs text-stone-400 mt-2">{PROVIDER_INFO[provider].hint}</p>
                </div>

                <div>
                  <label htmlFor="api-base-url" className="block text-xs font-medium text-stone-500 mb-1.5">Base URL</label>
                  <input
                    id="api-base-url"
                    type="url"
                    autoComplete="off"
                    value={provider === 'custom' ? baseUrl : PROVIDER_INFO[provider].url}
                    readOnly={provider !== 'custom'}
                    placeholder="https://api.example.com/v1"
                    onChange={event => {
                      resetConnection();
                      setBaseUrl(event.target.value);
                      const address = event.target.value.trim().replace(/\/+$/, '');
                      if (address.endsWith('/responses')) setApiFormat('responses');
                      if (address.endsWith('/chat/completions')) setApiFormat('chat-completions');
                    }}
                    className="field-input read-only:bg-stone-50"
                  />
                  {provider === 'custom' && (
                    <p className="text-xs text-stone-400 mt-1.5">填写域名会自动补全 /v1；粘贴 /responses 或 /chat/completions 地址会识别协议。</p>
                  )}
                </div>

                {compatible && (
                  <div>
                    <label htmlFor="api-format" className="block text-xs font-medium text-stone-500 mb-1.5">API 协议</label>
                    <select
                      id="api-format"
                      value={apiFormat}
                      onChange={event => { cancel(); setApiFormat(event.target.value as APIFormat); }}
                      className="field-input"
                    >
                      <option value="responses">Responses · /v1/responses</option>
                      <option value="chat-completions">Chat Completions · /v1/chat/completions</option>
                    </select>
                    <p className="text-xs text-stone-400 mt-1.5">请选择服务商支持的协议；缓存命中与优惠以服务商返回数据和计费规则为准。</p>
                  </div>
                )}

                <div>
                  <label htmlFor="api-key" className="block text-xs font-medium text-stone-500 mb-1.5">API Key</label>
                  <div className="relative">
                    <input
                      id="api-key"
                      type={showKey ? 'text' : 'password'}
                      autoComplete="off"
                      spellCheck={false}
                      value={apiKey}
                      onChange={event => { resetConnection(); setApiKey(event.target.value); }}
                      placeholder="输入提供商的 API Key"
                      className="field-input"
                      style={{ paddingRight: 42 }}
                    />
                    <button
                      onClick={() => setShowKey(!showKey)}
                      aria-label={showKey ? '隐藏密钥' : '显示密钥'}
                      className="absolute right-2 top-1/2 -translate-y-1/2 p-1 text-stone-400 hover:text-stone-700"
                    >
                      {showKey ? <EyeOff size={16} /> : <Eye size={16} />}
                    </button>
                  </div>
                </div>

                <div>
                  <div className="flex items-center justify-between gap-3 mb-2">
                    <label htmlFor="api-model" className="text-xs font-medium text-stone-500">
                      选择模型 {fetched && <span className="font-normal">· {models.length} 个可用</span>}
                    </label>
                    <button
                      onClick={() => void run('models')}
                      disabled={!canConnect || pending !== null}
                      className="btn-ghost"
                      style={{ padding: '5px 10px', fontSize: 12 }}
                    >
                      {pending === 'models' ? <Loader2 size={13} className="animate-spin" /> : <RefreshCw size={13} />}
                      {pending === 'models' ? '获取中…' : fetched ? '刷新模型' : '获取模型'}
                    </button>
                  </div>
                  {models.length > 0 && (
                    <div className="relative mb-2">
                      <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-stone-400" />
                      <input
                        aria-label="搜索模型"
                        value={search}
                        onChange={event => setSearch(event.target.value)}
                        placeholder="搜索模型名称…"
                        className="field-input"
                        style={{ paddingLeft: 34 }}
                      />
                    </div>
                  )}
                  <select
                    id="api-model"
                    value={model}
                    disabled={models.length === 0 || pending !== null}
                    onChange={event => { cancel(); selectModel(event.target.value); }}
                    className="field-input"
                    style={{ minHeight: 40 }}
                  >
                    {!models.length && <option value="">填写地址和密钥后，点击「获取模型」</option>}
                    {pinned && <option value={pinned.id}>{pinned.id}（当前选择）</option>}
                    {filtered.map(item => (
                      <option key={item.id} value={item.id}>
                        {item.id}{item.name !== item.id ? ` · ${item.name}` : ''}
                      </option>
                    ))}
                  </select>
                  {search && (
                    <p className="text-xs text-stone-400 mt-1.5">
                      {filtered.length ? `匹配到 ${filtered.length} 个模型` : '没有匹配的模型，请换个关键词'}
                    </p>
                  )}
                  {!fetched && editingProfile?.model && models.length > 0 && (
                    <p className="text-xs text-stone-400 mt-1.5">当前显示已保存模型；点击「获取模型」加载接口的最新列表。</p>
                  )}
                </div>

                <div className="border-t border-stone-100 pt-4">
                  <p className="text-xs font-medium text-stone-500 mb-3">生成参数</p>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label htmlFor="api-reasoning" className="block text-xs text-stone-500 mb-1.5">思考强度</label>
                      <select
                        id="api-reasoning"
                        value={reasoningEffort}
                        disabled={!compatible || !model}
                        onChange={event => {
                          cancel();
                          const effort = event.target.value as ReasoningEffort | '';
                          setReasoningEffort(effort);
                          if (!supportsTemperature({ provider, model, reasoningEffort: effort || undefined })) setTemperature('');
                        }}
                        className="field-input disabled:bg-stone-50"
                      >
                        <option value="">模型默认（不传）</option>
                        {getReasoningEfforts(model).map(effort => (
                          <option key={effort} value={effort}>{effort === 'none' ? 'none · 不思考' : effort}</option>
                        ))}
                      </select>
                      <p className="text-xs text-stone-400 mt-1.5">
                        {compatible ? '支持的档位由模型决定；测试连接会使用当前选择。' : '此提供商使用模型默认的思考设置。'}
                      </p>
                    </div>
                    <div>
                      <label htmlFor="api-temperature" className="block text-xs text-stone-500 mb-1.5">温度 temperature</label>
                      <input
                        id="api-temperature"
                        type="number"
                        min={0}
                        max={maxTemperature}
                        step="0.1"
                        value={temperatureAllowed ? temperature : ''}
                        disabled={!temperatureAllowed || !model}
                        aria-invalid={invalidTemperature}
                        onChange={event => { cancel(); setTemperature(event.target.value); }}
                        placeholder="模型默认（不传）"
                        className="field-input disabled:bg-stone-50"
                      />
                      <p className={`text-xs mt-1.5 ${invalidTemperature ? 'text-rose-600' : 'text-stone-400'}`}>
                        {!temperatureAllowed
                          ? '当前模型的推理模式不接受温度，使用模型默认值。'
                          : invalidTemperature
                            ? `请输入 0～${maxTemperature} 之间的数值。`
                            : `留空使用模型默认值；可设 0～${maxTemperature}。`}
                      </p>
                    </div>
                  </div>
                </div>

                <section className="border-t border-stone-200 pt-4 text-xs text-stone-600 space-y-2">
                  <label className="flex items-center flex-wrap gap-3">{label('缓存策略', 'キャッシュ設定')}
                    <select className="border rounded-md bg-white p-2" value={cache.cacheMode}
                      onChange={e => setCache({ ...cache, cacheMode: e.target.value as typeof cache.cacheMode, cacheRetention: undefined })}>
                      <option value="auto">{label('自动（推荐）', '自動（推奨）')}</option>
                      <option value="standard">{label('标准兼容', '標準互換')}</option>
                      {provider !== 'gemini' && <option value="advanced">{label('高级自定义', '詳細設定')}</option>}
                      <option value="off">{label('关闭客户端缓存', 'クライアント側を無効化')}</option>
                    </select>
                  </label>
                  <p className="leading-relaxed">{cache.cacheMode === 'off' ? '不使用扩展、分析复用或请求诊断。上游仍可能自动缓存。'
                    : cache.cacheMode === 'advanced' ? provider === 'claude' ? '启用 cache_control 自动写入，可能产生额外费用。' : '发送匿名 prompt_cache_key。请先确认所选接口支持。'
                    : cache.cacheMode === 'auto' && provider === 'openai' ? '按作品和任务发送匿名缓存键，保留期限由接口决定。' : '稳定提示词前缀，不向接口发送缓存扩展。'}</p>
                  {compatible && cache.cacheMode === 'advanced' && <label className="flex items-center gap-2">
                    <input type="checkbox" checked={cache.cacheRetention === '24h'} onChange={e => setCache({ ...cache, cacheRetention: e.target.checked ? '24h' : undefined })}/>
                    {label('请求保留 24 小时（可能额外计费）', '24 時間の保持をリクエスト（追加料金の可能性あり）')}</label>}
                  <details><summary className="cursor-pointer">费用单价（可选，元 / 百万 tokens）</summary>
                    <div className="grid grid-cols-2 gap-3 mt-3">{([['input', '普通输入'], ['output', '输出'], ['read', '缓存读取'], ['write', '缓存写入']] as const).map(([key, name]) =>
                      <label key={key}>{name}<input className="field-input mt-1" type="number" step="any" min="0" placeholder="未设置" value={cache.prices[key] ?? ''}
                        onChange={e => setCache({ ...cache, prices: { ...cache.prices, [key]: e.target.value === '' ? undefined : Math.max(0, Number(e.target.value)) } })}/></label>)}</div>
                  </details>
                </section>
                {feedback && (
                  <div
                    role={feedback.type === 'error' ? 'alert' : 'status'}
                    aria-live="polite"
                    className={`flex gap-2 rounded-xl p-3 text-xs leading-relaxed break-words ${
                      feedback.type === 'error'
                        ? 'bg-rose-50 text-rose-700 border border-rose-100'
                        : 'bg-green-50 text-green-700 border border-green-100'
                    }`}
                  >
                    {feedback.type === 'error'
                      ? <AlertCircle size={16} className="shrink-0 mt-0.5" />
                      : <CheckCircle2 size={16} className="shrink-0 mt-0.5" />}
                    <span>{feedback.text}</span>
                  </div>
                )}

                <p className="text-xs text-stone-400 leading-relaxed">
                  配置仅保存在此浏览器。保存多条接口后，可在「模块接口分配」或各功能页面直接选择使用哪一条。
                </p>
              </div>

              <div className="px-6 py-4 border-t border-stone-100 flex flex-wrap items-center justify-between gap-3 bg-stone-50">
                <button
                  onClick={() => void run('test')}
                  disabled={!canConnect || !model || invalidTemperature || pending !== null}
                  className="btn-ghost"
                >
                  {pending === 'test' && <Loader2 size={14} className="animate-spin" />}
                  {pending === 'test' ? '测试中…' : '测试连接'}
                </button>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => saveProfile(false)}
                    disabled={!canConnect || !model || invalidTemperature || pending !== null}
                    className="btn-primary"
                  >
                    <Check size={14} /> {editingId ? '保存修改' : '保存此接口'}
                  </button>
                  <button type="button" onClick={onClose} className="btn-ghost">
                    完成关闭
                  </button>
                </div>
              </div>
            </div>
          </div>
        ) : (
          /* Tab 2: 模块接口分配 */
          <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
            <div className="px-6 py-5 overflow-y-auto scrollbar-thin space-y-4 flex-1">
              <div className="flex flex-wrap items-center justify-between gap-3 bg-stone-50 border border-stone-200 rounded-xl p-4">
                <div className="text-xs text-stone-600 leading-relaxed">
                  <p className="font-medium text-stone-800">按功能模块自由选择 AI 接口（切换即时生效）</p>
                  <p className="text-stone-400 mt-0.5">
                    当前默认接口：{defaultProfile ? `${defaultProfile.name}（${PROVIDER_LABELS[defaultProfile.provider]} · ${defaultProfile.model}）` : '尚未配置'}
                  </p>
                </div>
                {Object.keys(routing.moduleRoutes).length > 0 && (
                  <button type="button" onClick={resetAllRoutes} className="btn-ghost text-xs">
                    全部恢复跟随默认
                  </button>
                )}
              </div>

              {routing.profiles.length === 0 ? (
                <div className="text-center py-14 text-stone-400 text-sm">
                  <p>请先在「接口配置列表」中至少创建并保存 1 个接口配置。</p>
                  <button type="button" onClick={() => setTab('profiles')} className="btn-primary text-xs mt-4">
                    去创建接口
                  </button>
                </div>
              ) : (
                <div className="space-y-2.5">
                  {LLM_MODULE_META.map(meta => {
                    const chosenId = routing.moduleRoutes[meta.key] ?? '';
                    const active = resolveLLMProfile(meta.key);
                    return (
                      <div
                        key={meta.key}
                        className="rounded-xl border border-stone-200 bg-white p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <span className="text-sm font-medium text-stone-800">{meta.label}</span>
                            {active && (
                              <span className="text-[11px] px-2 py-0.5 rounded-full bg-stone-100 text-stone-600">
                                生效中：{active.name} · {active.model}
                              </span>
                            )}
                          </div>
                          <p className="text-xs text-stone-400 mt-1">{meta.description}</p>
                        </div>
                        <select
                          aria-label={`${meta.label}分配接口`}
                          value={chosenId}
                          onChange={e => handleRouteChange(meta.key, e.target.value)}
                          className="field-input sm:w-72 shrink-0 text-xs"
                        >
                          <option value="">
                            {defaultProfile
                              ? `跟随默认（${defaultProfile.name} · ${defaultProfile.model}）`
                              : '跟随默认接口'}
                          </option>
                          {routing.profiles.map(profile => (
                            <option key={profile.id} value={profile.id}>
                              {profile.name} · {PROVIDER_LABELS[profile.provider]} · {profile.model}
                            </option>
                          ))}
                        </select>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
            <div className="px-6 py-4 border-t border-stone-100 flex items-center justify-end bg-stone-50">
              <button type="button" onClick={onClose} className="btn-primary">
                完成关闭
              </button>
            </div>
          </div>
        )}
      </section>
    </div>
  );
}
