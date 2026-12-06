import React, { createContext, useContext, useRef, useState } from 'react';
import { Square } from 'lucide-react';
import { clearGenerationResults, setDefaultGenerationSignal } from '../llm';

export type AIRelease = (() => void) & { signal: AbortSignal };
interface AIActivityValue { busy: boolean; begin: () => AIRelease | null; stop: () => void; signal?: AbortSignal; }
const AIActivity = createContext<AIActivityValue>({ busy: false, begin: () => null, stop: () => {} });

export function AIActivityProvider({ children }: { children: React.ReactNode }) {
  const [busy, setBusy] = useState(false);
  const running = useRef(false);
  const controller = useRef<AbortController | undefined>(undefined);
  const begin = () => {
    if (running.current) return null;
    const current = new AbortController();
    clearGenerationResults();
    controller.current = current;
    setDefaultGenerationSignal(current.signal);
    running.current = true; setBusy(true);
    const release = (() => {
      if (controller.current !== current) return;
      controller.current = undefined;
      setDefaultGenerationSignal(undefined);
      running.current = false;
      setBusy(false);
    }) as AIRelease;
    release.signal = current.signal;
    return release;
  };
  const stop = () => controller.current?.abort(new DOMException('生成已停止', 'AbortError'));
  return <AIActivity.Provider value={{ busy, begin, stop, signal: controller.current?.signal }}>
    {children}
    {busy && <button type="button" onClick={stop} title="停止当前 AI 生成" aria-label="停止当前 AI 生成"
      style={{ position: 'fixed', right: 20, bottom: 76, zIndex: 1000, display: 'flex', alignItems: 'center', gap: 7,
        border: '1px solid #fecdd3', borderRadius: 8, background: '#fff1f2', color: '#be123c', padding: '9px 13px',
        boxShadow: '0 6px 20px rgba(28,25,23,.14)', cursor: 'pointer', fontSize: 13 }}>
      <Square size={13} fill="currentColor" /> 停止生成
    </button>}
  </AIActivity.Provider>;
}

export const useAIActivity = () => useContext(AIActivity);
