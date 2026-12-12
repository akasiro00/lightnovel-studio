import React, { createContext, useContext, useEffect, useRef, useState } from 'react';
import { Square } from 'lucide-react';
import { setRequestPreview, setBillingTarget, type RequestPreview } from '../llm';
import type { BillingTarget } from '../services/usage-ledger';
import { estimateTokens } from '../services/context-builder';
import CostEstimate from './CostEstimate';
import { clearGenerationResults, setDefaultGenerationSignal, setGenerationProgressListener, type StreamProgressEvent } from '../llm';

export type AIRelease = (() => void) & { signal: AbortSignal };
export const WRITING_REVIEW_STATUS = '等待确认上下文';
interface AIActivityValue {
  busy: boolean;
  begin: (label?: string, target?: BillingTarget) => AIRelease | null;
  stop: () => void;
  setStatus: (label: string) => void;
  signal?: AbortSignal;
}
const AIActivity = createContext<AIActivityValue>({
  busy: false,
  begin: () => null,
  stop: () => {},
  setStatus: () => {},
});

function OtherTaskPreview() {
  const [pending, setPending] = useState<(RequestPreview & { finish: (ok: boolean) => void })>();
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    let cancel: (() => void) | undefined;
    setRequestPreview(input => new Promise(resolve => {
      if (cancel || input.signal?.aborted) return resolve(false);
      const abort = () => finish(false);
      const finish = (ok: boolean) => {
        input.signal?.removeEventListener('abort', abort);
        cancel = undefined; setPending(undefined); resolve(ok);
      };
      cancel = abort;
      input.signal?.addEventListener('abort', abort, { once: true });
      setPending({ ...input, finish });
    }));
    return () => { setRequestPreview(); cancel?.(); };
  }, []);
  useEffect(() => {
    const node = dialog.current;
    if (pending) node?.showModal();
    return () => node?.close();
  }, [pending]);
  if (!pending) return null;
  const input = estimateTokens(pending.prompt);
  return <dialog ref={dialog} className="m-auto rounded-lg border bg-white p-4 text-sm text-stone-800 backdrop:bg-black/30" style={{ width: 'min(680px,94vw)' }}
    onCancel={e => { e.preventDefault(); pending.finish(false); }} aria-label="模型请求预览">
    <strong>发送前确认 · {pending.model || '未配置模型'}</strong>
    <p className="mt-2 text-xs">1 次请求 · 预计输入 {input} / 输出上限 {pending.maxTokens} tokens</p>
    <CostEstimate input={input} output={pending.maxTokens} prices={pending.prices}/>
    <pre className="my-3 max-h-[50dvh] overflow-auto whitespace-pre-wrap break-words border-y py-3 text-xs leading-relaxed">{pending.prompt}</pre>
    <div className="flex justify-end gap-3"><button className="btn-ghost" onClick={() => pending.finish(false)}>取消</button>
      <button className="btn-primary" disabled={!pending.model} onClick={() => pending.finish(true)}>确认发送</button></div>
  </dialog>;
}

export function AIActivityProvider({ children }: { children: React.ReactNode }) {
  const [busy, setBusy] = useState(false);
  const [statusLabel, setStatusLabel] = useState('AI 正在生成');
  const [elapsedSec, setElapsedSec] = useState(0);
  const [progress, setProgress] = useState<StreamProgressEvent | null>(null);
  const running = useRef(false);
  const controller = useRef<AbortController | undefined>(undefined);

  useEffect(() => {
    if (!busy) return;
    const timer = window.setInterval(() => setElapsedSec(sec => sec + 1), 1000);
    return () => window.clearInterval(timer);
  }, [busy]);

  const begin = (label?: string, target?: BillingTarget) => {
    if (running.current) return null;
    const current = new AbortController();
    clearGenerationResults();
    controller.current = current;
    setDefaultGenerationSignal(current.signal);
    setBillingTarget(target);
    setStatusLabel(label?.trim() || 'AI 正在生成');
    setElapsedSec(0);
    setProgress({ phase: 'waiting', chars: 0, reasoningChars: 0 });
    setGenerationProgressListener(event => {
      if (controller.current === current) setProgress(event);
    });
    running.current = true; setBusy(true);
    const release = (() => {
      if (controller.current !== current) return;
      controller.current = undefined;
      setDefaultGenerationSignal(undefined);
      setGenerationProgressListener(undefined);
      running.current = false;
      setBusy(false);
      setElapsedSec(0);
      setProgress(null);
      setStatusLabel('AI 正在生成');
    }) as AIRelease;
    release.signal = current.signal;
    return release;
  };
  const setStatus = (label: string) => {
    if (running.current && label.trim()) setStatusLabel(label.trim());
  };
  const stop = () => controller.current?.abort(new DOMException('生成已停止', 'AbortError'));
  const mins = String(Math.floor(elapsedSec / 60)).padStart(2, '0');
  const secs = String(elapsedSec % 60).padStart(2, '0');
  const phaseText = progress?.phase === 'streaming'
    ? `正在接收内容 · 已生成 ${progress.chars} 字`
    : progress?.phase === 'reasoning'
      ? `模型深度思考中（已思考 ${progress.reasoningChars} 字符，等待正文输出）…`
      : '正在等待模型首字响应…';

  return <AIActivity.Provider value={{ busy, begin, stop, setStatus, signal: controller.current?.signal }}>
    <OtherTaskPreview/>
    {children}
    {busy && statusLabel !== WRITING_REVIEW_STATUS && <div role="status" style={{
      position: 'fixed', right: 20, bottom: 20, zIndex: 1000, maxWidth: 380,
      background: '#fff', border: '1px solid #fecdd3', borderRadius: 12, padding: '12px 14px',
      boxShadow: '0 8px 24px rgba(28,25,23,.14)', color: '#1c1917',
    }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
        <span style={{ fontSize: 13, fontWeight: 600, color: '#be123c' }}>{statusLabel} · {mins}:{secs}</span>
        <button type="button" onClick={stop} title="停止当前 AI 生成" aria-label="停止当前 AI 生成"
          style={{ display: 'inline-flex', alignItems: 'center', gap: 5, border: '1px solid #fecdd3', borderRadius: 7,
            background: '#fff1f2', color: '#be123c', padding: '4px 10px', cursor: 'pointer', fontSize: 12, flexShrink: 0 }}>
          <Square size={11} fill="currentColor" /> 停止生成
        </button>
      </div>
      <p style={{ fontSize: 12, color: '#57534e', marginTop: 6 }}>{phaseText}</p>
      {elapsedSec >= 25 && progress?.phase !== 'streaming' && (
        <p style={{ fontSize: 11, color: '#b45309', marginTop: 5, lineHeight: 1.5 }}>
          若等待偏久，多为推理模型深度思考或中转队列较慢；可在「AI 接口」调低思考强度或换用非推理模型。
        </p>
      )}
    </div>}
  </AIActivity.Provider>;
}

export const useAIActivity = () => useContext(AIActivity);
