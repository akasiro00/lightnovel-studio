import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { RotateCcw, Square, X } from 'lucide-react';
import { chapterLabel, CreationJobs, type Snapshot } from '../services/creation-jobs';
import { setRequestPreview, setBillingTarget, type RequestPreview } from '../llm';
import type { BillingTarget } from '../services/usage-ledger';
import { estimateTokens } from '../services/context-builder';
import CostEstimate from './CostEstimate';
import { clearGenerationResults, setDefaultGenerationSignal, setGenerationProgressListener, type StreamProgressEvent } from '../llm';
import type { Project } from '../types';
import { assertCollaboration, markCollaborationIntent, refreshCollaborationAuthorization, type CollaborationIntent } from '../services/collaboration';

export type AIRelease = (() => void) & { signal: AbortSignal; requestStarted: boolean };
export const WRITING_REVIEW_STATUS = '等待确认上下文';
interface AIActivityValue {
  jobs: CreationJobs;
  jobState: Snapshot;
  busy: boolean;
  background: boolean;
  begin: (label: string | undefined, target: BillingTarget | undefined, mode: 'background' | undefined, intent: CollaborationIntent) => AIRelease | null;
  setProject: (project?: Pick<Project, 'id' | 'collaborationMode'>) => void;
  stop: () => void;
  setStatus: (label: string) => void;
  signal?: AbortSignal;
}
const AIActivity = createContext<AIActivityValue | null>(null);

function OtherTaskPreview({ queued }: { queued: boolean }) {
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
    if (pending && !queued) node?.showModal();
    return () => node?.close();
  }, [pending, queued]);
  if (!pending || pending.signal?.aborted) return null;
  const input = estimateTokens(pending.prompt);
  const content = <>
    <strong className="font-serif text-base text-stone-900">发送前确认 · {pending.model || '未配置模型'}</strong>
    <p className="mt-2 text-xs text-stone-600 tabular-nums">1 次请求 · 预计输入 {input} / 输出上限 {pending.maxTokens} tokens</p>
    <CostEstimate input={input} output={pending.maxTokens} prices={pending.prices}/>
    {pending.selectionSummary && (
      <section className="my-2.5 rounded-lg border border-paper-300 bg-white p-3 text-xs text-stone-700 space-y-1.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <strong className="font-medium text-stone-900">本次选材摘要（已入选 {pending.selectionSummary.included.length} 项{pending.selectionSummary.excludedCount > 0 ? ` · 排除 ${pending.selectionSummary.excludedCount} 项` : ''}）</strong>
          {pending.selectionSummary.budgetBySection && (
            <span className="text-stone-500 tabular-nums">
              {Object.entries(pending.selectionSummary.budgetBySection).map(([k, v]) => `${k} ${v}`).join(' · ')} tokens
            </span>
          )}
        </div>
        {pending.selectionSummary.excludedNote && <p className="text-stone-500">{pending.selectionSummary.excludedNote}</p>}
        {pending.selectionSummary.included.length > 0 && (
          <ul className="max-h-32 overflow-auto divide-y divide-stone-100">
            {pending.selectionSummary.included.map((item, idx) => (
              <li key={idx} className="py-1">
                <span className="font-medium text-stone-800">{item.title}</span>
                <span className="ml-2 text-stone-500">{item.reason}</span>
                <span className="block text-[11px] text-stone-400">{item.source}</span>
              </li>
            ))}
          </ul>
        )}
      </section>
    )}
    <pre className="my-3 max-h-[50dvh] overflow-auto whitespace-pre-wrap break-words rounded-lg border border-paper-300 bg-paper-100 p-3 font-mono text-xs leading-relaxed text-stone-700">{pending.prompt}</pre>
    <div className="flex justify-end gap-3"><button className="btn-ghost" onClick={() => pending.finish(false)}>取消</button>
      <button className="btn-primary" disabled={!pending.model} onClick={() => pending.finish(true)}>确认发送</button></div>
  </>;
  if (queued) return <details className="max-h-[40dvh] shrink-0 overflow-auto border-b border-paper-300 bg-paper-50 px-4 py-2 text-sm text-stone-800">
    <summary className="cursor-pointer font-medium text-rose-700">AI 任务等待确认 · 查看发送内容</summary>
    <div className="py-2">{content}</div>
  </details>;
  return <dialog ref={dialog} className="m-auto rounded-xl border border-paper-300 bg-paper-50 p-5 text-sm text-stone-800 shadow-paper-sheet backdrop:bg-ink-950/40" style={{ width: 'min(680px,94vw)' }}
    onCancel={e => { e.preventDefault(); pending.finish(false); }} aria-label="模型请求预览">{content}</dialog>;
}

export function AIActivityProvider({ children }: { children: React.ReactNode }) {
  const [immediate, setImmediate] = useState<{ controller: AbortController; background: boolean; projectId: string; intent: CollaborationIntent }>();
  const projectRef = useRef<Pick<Project, 'id' | 'collaborationMode'> | undefined>(undefined);
  const [permissionMessage, setPermissionMessage] = useState('');
  const [statusLabel, setStatusLabel] = useState('AI 正在生成');
  const [elapsedSec, setElapsedSec] = useState(0);
  const [progress, setProgress] = useState<StreamProgressEvent | null>(null);

  const open = useCallback((current: AbortController, target?: BillingTarget, unlock?: () => void) => {
    let closed = false;
    clearGenerationResults();
    setDefaultGenerationSignal(current.signal);
    setBillingTarget(target);
    setElapsedSec(0);
    setProgress(null);
    const release = (() => {
      if (closed) return;
      closed = true;
      setDefaultGenerationSignal(undefined);
      setGenerationProgressListener(undefined);
      setProgress(null);
      // Unlock last: releasing an immediate task can synchronously open a queued one.
      if (unlock) {
        setImmediate(undefined);
        unlock();
      }
    }) as AIRelease;
    release.signal = current.signal;
    release.requestStarted = false;
    setGenerationProgressListener(event => {
      if (closed) return;
      // The first transport event comes after request approval, unlike the initial UI state.
      release.requestStarted = true;
      setProgress(event);
    });
    return release;
  }, []);
  const [jobs] = useState(() => new CreationJobs((job, controller) =>
    open(controller, { chapterId: job.chapterId, volumeId: job.volumeId })));
  const setProject = useCallback((project?: Pick<Project, 'id' | 'collaborationMode'>) => {
    projectRef.current = project;
    jobs.setProject(project);
    if (immediate) {
      if (!project || immediate.projectId !== project.id) immediate.controller.abort(new DOMException('作品已切换，任务已取消。', 'AbortError'));
      else {
        refreshCollaborationAuthorization(immediate.controller.signal, project);
        try { assertCollaboration(project, immediate.intent); }
        catch { immediate.controller.abort(new DOMException('协作权限已收紧，任务已取消。', 'AbortError')); }
      }
    }
  }, [immediate, jobs]);
  const jobState = useSyncExternalStore(jobs.subscribe, jobs.snapshot, jobs.snapshot);
  const { active, queued } = jobState;
  const signal = active?.signal ?? immediate?.controller.signal;
  const busy = Boolean(signal);
  const unfinished = busy || queued.length > 0;

  useEffect(() => {
    if (!signal) return;
    const timer = window.setInterval(() => setElapsedSec(sec => sec + 1), 1000);
    return () => window.clearInterval(timer);
  }, [signal]);
  useEffect(() => {
    if (!unfinished) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = true;
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [unfinished]);

  const activity = useMemo<AIActivityValue>(() => ({
    jobs, jobState, busy, background: !active && Boolean(immediate?.background), signal, setProject,
    begin(label, target, mode, intent) {
      const project = projectRef.current;
      if (!project) { setPermissionMessage('作品仍在载入，暂不能开始 AI 任务。'); return null; }
      try { assertCollaboration(project, intent); }
      catch (error) { setPermissionMessage(error instanceof Error ? error.message : '当前协作方式不允许此操作。'); return null; }
      const unlock = jobs.holdImmediate();
      if (!unlock) return null;
      const controller = new AbortController();
      markCollaborationIntent(controller.signal, intent, project);
      setPermissionMessage('');
      setImmediate({ controller, background: mode === 'background', projectId: project.id, intent });
      setStatusLabel(label?.trim() || 'AI 正在生成');
      return open(controller, target, unlock);
    },
    stop() {
      if (active) jobs.cancel(active.id);
      else immediate?.controller.abort(new DOMException('生成已停止', 'AbortError'));
    },
    setStatus(label) {
      if (label.trim()) setStatusLabel(label.trim());
    },
  }), [jobs, jobState, busy, active, immediate, signal, open, setProject]);
  const mins = String(Math.floor(elapsedSec / 60)).padStart(2, '0');
  const secs = String(elapsedSec % 60).padStart(2, '0');
  const transport = progress?.phase === 'streaming'
    ? `正在接收内容 · 已生成 ${progress.chars} 字`
    : progress?.phase === 'reasoning'
      ? `模型思考中 · ${progress.reasoningChars} 字符`
      : progress ? '正在等待模型首字响应…' : '正在准备请求…';
  const phaseText = active ? {
    preparing: '正在准备快照', running: transport, waiting: '等待提交',
    retry: '提交暂停，恢复保存后可重试，无需重新生成', committing: '正在提交，暂不可停止',
  }[active.phase] : transport;
  const showProgress = busy && (Boolean(active) || statusLabel !== WRITING_REVIEW_STATUS);

  return <AIActivity.Provider value={activity}>
    <div className="flex h-full min-h-0 flex-col">
      {(showProgress || queued.length > 0 || permissionMessage) && <section aria-label="AI 任务"
        className="max-h-[25dvh] shrink-0 overflow-auto border-b border-paper-300 bg-paper-50 px-4 py-1 text-xs text-stone-700">
        {permissionMessage && <p role="alert" className="py-1 text-ochre-700">{permissionMessage}</p>}
        {showProgress && <div className="flex flex-wrap items-center gap-x-3 gap-y-1 py-1">
          <strong className="break-words text-rose-700">{active ? `${chapterLabel(active)} · ${'kind' in active ? '话纲规划（改动设定或进度可能需要重算）' : '记忆提取'}` : statusLabel}</strong>
          <span className="tabular-nums">{mins}:{secs}</span>
          <span className="flex-1 basis-32">{phaseText}</span>
          {active?.phase === 'retry' && <button type="button" onClick={() => jobs.retry()}
            className="inline-flex items-center gap-1 rounded-md bg-ink-800 px-2.5 py-1.5 text-paper-50 hover:bg-ink-700">
            <RotateCcw size={12}/> 重试提交
          </button>}
          <button type="button" onClick={activity.stop} disabled={active?.phase === 'committing'}
            aria-label={active ? 'kind' in active ? '停止话纲规划' : '停止记忆提取' : '停止当前 AI 生成'}
            className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-1 font-medium text-rose-700 hover:bg-rose-100 disabled:opacity-50">
            <Square size={11} fill="currentColor"/> {active ? '停止' : '停止生成'}
          </button>
          {elapsedSec >= 25 && progress?.phase === 'waiting' && (!active || active.phase === 'running') &&
            <p className="w-full text-ochre-700">若等待偏久，可在「AI 接口」调低思考强度或换用非推理模型。</p>}
        </div>}
        {queued.length > 0 && <ul className="flex flex-wrap items-center gap-x-4 gap-y-1 py-1" aria-label="排队中的任务">
          {queued.map(job => <li key={job.id} className="flex items-center gap-2">
            {chapterLabel(job)} · {'kind' in job ? '话纲已排队，使用已确认设定' : '记忆提取已排队'}
            <button type="button" onClick={() => jobs.cancel(job.id)} aria-label={`取消${chapterLabel(job)}排队`}
              className="inline-flex items-center gap-1 py-1 text-rose-700 hover:underline"><X size={12}/>取消排队</button>
          </li>)}
        </ul>}
      </section>}
      <OtherTaskPreview queued={Boolean(active)}/>
      <div className="min-h-0 flex-1">{children}</div>
    </div>
  </AIActivity.Provider>;
}

export function useAIActivity() {
  const activity = useContext(AIActivity);
  if (!activity) throw new Error('useAIActivity 需要 AIActivityProvider');
  return activity;
}
