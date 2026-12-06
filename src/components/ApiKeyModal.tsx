import React, { useEffect, useRef, useState } from 'react';
import { AlertCircle, CheckCircle2, Eye, EyeOff, KeyRound, Loader2, RefreshCw, Search, X } from 'lucide-react';
import { initLLM, listModels, loadLLMConfig, PROVIDER_LABELS, testConnection } from '../llm';
import type { APIFormat, LLMConfig, LLMModel, Provider, ReasoningEffort } from '../llm';
import { getReasoningEfforts, isOpenAICompatible, normalizeBaseUrl, supportsTemperature } from '../llm-api';

const PROVIDER_INFO: Record<Provider, { url: string; hint: string }> = {
  custom: { url: '', hint: '支持第三方中转、DeepSeek、Qwen 等 OpenAI 兼容接口。' },
  openai: { url: 'https://api.openai.com/v1', hint: '使用 OpenAI 官方接口。' },
  gemini: { url: 'https://generativelanguage.googleapis.com/v1beta', hint: '使用 Google AI Studio 的 API Key。' },
  claude: { url: 'https://api.anthropic.com/v1', hint: '使用 Anthropic 官方接口。' },
};

type Feedback = { type: 'success' | 'error'; text: string } | null;

export default function ApiKeyModal({ onClose }: { onClose: () => void }) {
  const [saved] = useState(loadLLMConfig);
  const [provider, setProvider] = useState<Provider>(saved?.provider || 'custom');
  const [apiKey, setApiKey] = useState(saved?.apiKey || '');
  const [baseUrl, setBaseUrl] = useState(saved?.baseUrl || '');
  const [model, setModel] = useState(saved?.model || '');
  const [apiFormat, setApiFormat] = useState<APIFormat>(saved ? saved.apiFormat ?? 'chat-completions' : 'responses');
  const [reasoningEffort, setReasoningEffort] = useState<ReasoningEffort | ''>(saved?.reasoningEffort || '');
  const [temperature, setTemperature] = useState(saved?.temperature === undefined ? '' : String(saved.temperature));
  const [models, setModels] = useState<LLMModel[]>(saved?.model ? [{ id: saved.model, name: saved.model }] : []);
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
      const controls = dialogRef.current?.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), select:not(:disabled)');
      if (!controls?.length) return;
      const first = controls[0], last = controls[controls.length - 1];
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
      if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
    };
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('keydown', onKey); requestRef.current?.abort(); previousFocus?.focus(); };
  }, []);

  const cancel = () => {
    requestRef.current?.abort();
    requestRef.current = null;
    setPending(null);
    setFeedback(null);
  };

  const resetConnection = () => {
    cancel();
    setModels([]); setModel(''); setSearch(''); setFetched(false);
  };

  const changeProvider = (next: Provider) => {
    if (next === provider) return;
    resetConnection(); setProvider(next); setApiKey(''); setBaseUrl('');
    setApiFormat('responses'); setReasoningEffort(''); setTemperature('');
  };

  const compatible = isOpenAICompatible(provider);
  const temperatureAllowed = supportsTemperature({ provider, model, reasoningEffort: reasoningEffort || undefined });
  const maxTemperature = provider === 'claude' ? 1 : 2;
  const invalidTemperature = temperatureAllowed && temperature !== '' && (!Number.isFinite(Number(temperature))
    || Number(temperature) < 0 || Number(temperature) > maxTemperature);

  const selectModel = (next: string) => {
    const effort = reasoningEffort && getReasoningEfforts(next).includes(reasoningEffort) ? reasoningEffort : '';
    setModel(next); setReasoningEffort(effort);
    if (!supportsTemperature({ provider, model: next, reasoningEffort: effort || undefined })) setTemperature('');
  };

  const currentConfig = (): LLMConfig => ({
    provider, apiKey: apiKey.trim(), model,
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
        setModels(fetchedModels); setFetched(true); setSearch('');
        selectModel(fetchedModels.some(item => item.id === model) ? model : fetchedModels[0].id);
        setFeedback({ type: 'success', text: `已获取 ${fetchedModels.length} 个模型，请选择后测试连接。` });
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
      if (requestRef.current === controller) { requestRef.current = null; setPending(null); }
    }
  };

  const save = () => {
    try { initLLM(currentConfig()); onClose(); }
    catch (error) { setFeedback({ type: 'error', text: error instanceof Error ? error.message : '保存失败' }); }
  };

  const filtered = models.filter(item => `${item.id} ${item.name}`.toLowerCase().includes(search.toLowerCase()));
  const selected = models.find(item => item.id === model);
  const pinned = selected && !filtered.some(item => item.id === model) ? selected : null;

  return (
    <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
      <section ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby="api-config-title"
        className="bg-white rounded-2xl shadow-2xl w-full max-w-xl max-h-[92vh] flex flex-col animate-fade-in overflow-hidden">
        <div className="px-6 py-4 border-b border-stone-100 flex items-center justify-between">
          <div>
            <h2 id="api-config-title" className="font-semibold text-stone-800 flex items-center gap-2 text-base"><KeyRound size={17} />AI 接口配置</h2>
            <p className="text-xs text-stone-400 mt-1">填写接口 → 获取模型 → 测试连接</p>
          </div>
          <button onClick={onClose} aria-label="关闭接口配置" className="text-stone-400 hover:text-stone-700 p-2 rounded-lg"><X size={18} /></button>
        </div>

        <div className="px-6 py-5 overflow-y-auto scrollbar-thin space-y-5">
          <div>
            <p className="text-xs font-medium text-stone-500 mb-2">提供商</p>
            <div className="grid grid-cols-2 gap-2">
              {(['custom', 'openai', 'gemini', 'claude'] as Provider[]).map(item => (
                <button key={item} aria-pressed={provider === item} onClick={() => changeProvider(item)}
                  className={`py-2 px-3 rounded-xl text-sm text-left border transition-colors ${provider === item
                    ? 'border-rose-400 bg-rose-50 text-rose-700 font-medium' : 'border-stone-200 text-stone-600 hover:border-stone-300'}`}>
                  {PROVIDER_LABELS[item]}
                </button>
              ))}
            </div>
            <p className="text-xs text-stone-400 mt-2">{PROVIDER_INFO[provider].hint}</p>
          </div>

          <div>
            <label htmlFor="api-base-url" className="block text-xs font-medium text-stone-500 mb-1.5">Base URL</label>
            <input id="api-base-url" type="url" autoComplete="off" value={provider === 'custom' ? baseUrl : PROVIDER_INFO[provider].url}
              readOnly={provider !== 'custom'} placeholder="https://api.example.com/v1"
              onChange={event => {
                resetConnection(); setBaseUrl(event.target.value);
                const address = event.target.value.trim().replace(/\/+$/, '');
                if (address.endsWith('/responses')) setApiFormat('responses');
                if (address.endsWith('/chat/completions')) setApiFormat('chat-completions');
              }} className="field-input read-only:bg-stone-50" />
            {provider === 'custom' && <p className="text-xs text-stone-400 mt-1.5">填写域名会自动补全 /v1；粘贴 /responses 或 /chat/completions 地址会识别协议。</p>}
          </div>

          {compatible && <div>
            <label htmlFor="api-format" className="block text-xs font-medium text-stone-500 mb-1.5">API 协议</label>
            <select id="api-format" value={apiFormat} onChange={event => { cancel(); setApiFormat(event.target.value as APIFormat); }} className="field-input">
              <option value="responses">Responses · /v1/responses</option>
              <option value="chat-completions">Chat Completions · /v1/chat/completions</option>
            </select>
            <p className="text-xs text-stone-400 mt-1.5">请选择服务商支持的协议；缓存命中与优惠以服务商返回数据和计费规则为准。</p>
          </div>}

          <div>
            <label htmlFor="api-key" className="block text-xs font-medium text-stone-500 mb-1.5">API Key</label>
            <div className="relative">
              <input id="api-key" type={showKey ? 'text' : 'password'} autoComplete="off" spellCheck={false} value={apiKey}
                onChange={event => { resetConnection(); setApiKey(event.target.value); }} placeholder="输入提供商的 API Key"
                className="field-input" style={{ paddingRight: 42 }} />
              <button onClick={() => setShowKey(!showKey)} aria-label={showKey ? '隐藏密钥' : '显示密钥'}
                className="absolute right-2 top-1/2 -translate-y-1/2 p-1 text-stone-400 hover:text-stone-700">
                {showKey ? <EyeOff size={16} /> : <Eye size={16} />}
              </button>
            </div>
          </div>

          <div>
            <div className="flex items-center justify-between gap-3 mb-2">
              <label htmlFor="api-model" className="text-xs font-medium text-stone-500">选择模型 {fetched && <span className="font-normal">· {models.length} 个可用</span>}</label>
              <button onClick={() => run('models')} disabled={!canConnect || pending !== null} className="btn-ghost" style={{ padding: '5px 10px', fontSize: 12 }}>
                {pending === 'models' ? <Loader2 size={13} className="animate-spin" /> : <RefreshCw size={13} />}
                {pending === 'models' ? '获取中…' : fetched ? '刷新模型' : '获取模型'}
              </button>
            </div>
            {models.length > 0 && <div className="relative mb-2">
              <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-stone-400" />
              <input aria-label="搜索模型" value={search} onChange={event => setSearch(event.target.value)} placeholder="搜索模型名称…"
                className="field-input" style={{ paddingLeft: 34 }} />
            </div>}
            <select id="api-model" value={model} disabled={models.length === 0 || pending !== null}
              onChange={event => { cancel(); selectModel(event.target.value); }} className="field-input" style={{ minHeight: 40 }}>
              {!models.length && <option value="">填写地址和密钥后，点击「获取模型」</option>}
              {pinned && <option value={pinned.id}>{pinned.id}（当前选择）</option>}
              {filtered.map(item => <option key={item.id} value={item.id}>{item.id}{item.name !== item.id ? ` · ${item.name}` : ''}</option>)}
            </select>
            {search && <p className="text-xs text-stone-400 mt-1.5">{filtered.length ? `匹配到 ${filtered.length} 个模型` : '没有匹配的模型，请换个关键词'}</p>}
            {!fetched && saved?.model && models.length > 0 && <p className="text-xs text-stone-400 mt-1.5">当前显示已保存模型；点击「获取模型」加载接口的最新列表。</p>}
          </div>

          <div className="border-t border-stone-100 pt-4">
            <p className="text-xs font-medium text-stone-500 mb-3">生成参数</p>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label htmlFor="api-reasoning" className="block text-xs text-stone-500 mb-1.5">思考强度</label>
                <select id="api-reasoning" value={reasoningEffort} disabled={!compatible || !model}
                  onChange={event => {
                    cancel(); const effort = event.target.value as ReasoningEffort | ''; setReasoningEffort(effort);
                    if (!supportsTemperature({ provider, model, reasoningEffort: effort || undefined })) setTemperature('');
                  }} className="field-input disabled:bg-stone-50">
                  <option value="">模型默认（不传）</option>
                  {getReasoningEfforts(model).map(effort => <option key={effort} value={effort}>{effort === 'none' ? 'none · 不思考' : effort}</option>)}
                </select>
                <p className="text-xs text-stone-400 mt-1.5">{compatible ? '支持的档位由模型决定；测试连接会使用当前选择。' : '此提供商使用模型默认的思考设置。'}</p>
              </div>
              <div>
                <label htmlFor="api-temperature" className="block text-xs text-stone-500 mb-1.5">温度 temperature</label>
                <input id="api-temperature" type="number" min={0} max={maxTemperature} step="0.1" value={temperatureAllowed ? temperature : ''}
                  disabled={!temperatureAllowed || !model} aria-invalid={invalidTemperature}
                  onChange={event => { cancel(); setTemperature(event.target.value); }} placeholder="模型默认（不传）" className="field-input disabled:bg-stone-50" />
                <p className={`text-xs mt-1.5 ${invalidTemperature ? 'text-rose-600' : 'text-stone-400'}`}>
                  {!temperatureAllowed ? '当前模型的推理模式不接受温度，使用模型默认值。'
                    : invalidTemperature ? `请输入 0～${maxTemperature} 之间的数值。` : `留空使用模型默认值；可设 0～${maxTemperature}。`}
                </p>
              </div>
            </div>
          </div>

          {feedback && <div role={feedback.type === 'error' ? 'alert' : 'status'} aria-live="polite"
            className={`flex gap-2 rounded-xl p-3 text-xs leading-relaxed break-words ${feedback.type === 'error'
              ? 'bg-rose-50 text-rose-700 border border-rose-100' : 'bg-green-50 text-green-700 border border-green-100'}`}>
            {feedback.type === 'error' ? <AlertCircle size={16} className="shrink-0 mt-0.5" /> : <CheckCircle2 size={16} className="shrink-0 mt-0.5" />}
            <span>{feedback.text}</span>
          </div>}

          <p className="text-xs text-stone-400 leading-relaxed">配置仅保存在此浏览器。测试连接会向当前模型发送一条简短请求。</p>
        </div>

        <div className="px-6 py-4 border-t border-stone-100 flex items-center justify-between gap-3 bg-stone-50">
          <button onClick={() => run('test')} disabled={!canConnect || !model || invalidTemperature || pending !== null} className="btn-ghost">
            {pending === 'test' && <Loader2 size={14} className="animate-spin" />}{pending === 'test' ? '测试中…' : '测试连接'}
          </button>
          <button onClick={save} disabled={!canConnect || !model || invalidTemperature || pending !== null} className="btn-primary">保存并应用</button>
        </div>
      </section>
    </div>
  );
}
