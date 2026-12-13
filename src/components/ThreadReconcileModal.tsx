import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { AlertTriangle, Check, CheckCircle2, Loader2, Sparkles, X } from 'lucide-react';
import type { PlotThread } from '../v2-types';
import {
  analyzePlotThreadsReconciliation,
  type ThreadReconcileReport,
} from '../services/thread-reconcile-service';
import { useAIActivity } from './AIActivity';

export interface ThreadReconcileApplyPayload {
  resolutions: Array<{
    threadId: string;
    status: 'resolved' | 'developing' | 'abandoned';
    payoffChapter?: number;
    payoffLabel?: string;
    reason: string;
  }>;
  merges: Array<{
    keepThreadId: string;
    duplicateThreadIds: string[];
    reason: string;
  }>;
}

export interface ThreadReconcileModalProps {
  projectId: string;
  threads: PlotThread[];
  busy: boolean;
  onClose: () => void;
  onApply: (payload: ThreadReconcileApplyPayload) => Promise<void>;
}

const STATUS_BADGE: Record<'resolved' | 'developing' | 'abandoned', { label: string; className: string }> = {
  resolved: { label: '已回收', className: 'bg-emerald-50 text-emerald-700 border-emerald-200' },
  developing: { label: '推进中', className: 'bg-sky-50 text-sky-700 border-sky-200' },
  abandoned: { label: '已废弃', className: 'bg-stone-100 text-stone-600 border-stone-200' },
};

export default function ThreadReconcileModal({
  projectId,
  threads,
  busy,
  onClose,
  onApply,
}: ThreadReconcileModalProps) {
  const activity = useAIActivity();
  const [scanning, setScanning] = useState(false);
  const [applying, setApplying] = useState(false);
  const [progress, setProgress] = useState<{ completed: number; total: number } | null>(null);
  const [report, setReport] = useState<ThreadReconcileReport | null>(null);
  const [error, setError] = useState('');
  const [selectedResolutionIds, setSelectedResolutionIds] = useState<Set<string>>(new Set());
  const [resolutionEdits, setResolutionEdits] = useState<Record<string, { payoffChapter?: number; payoffLabel?: string }>>({});
  const [selectedMergeKeys, setSelectedMergeKeys] = useState<Set<string>>(new Set());

  const threadsById = useMemo(() => new Map(threads.map(t => [t.id, t])), [threads]);

  const runScan = useCallback(async () => {
    const release = activity.begin(undefined, undefined, undefined, 'review');
    if (!release) return;
    setScanning(true);
    setError('');
    setReport(null);
    setProgress(null);
    try {
      const nextReport = await analyzePlotThreadsReconciliation(projectId, {
        signal: release.signal,
        onProgress: next => setProgress(next),
      });
      setReport(nextReport);
      setSelectedResolutionIds(new Set(
        nextReport.resolutions.filter(r => r.confidence === 'high').map(r => r.threadId),
      ));
      const edits: Record<string, { payoffChapter?: number; payoffLabel?: string }> = {};
      for (const r of nextReport.resolutions) {
        edits[r.threadId] = { payoffChapter: r.payoffChapterNumber, payoffLabel: r.payoffLabel };
      }
      setResolutionEdits(edits);
      setSelectedMergeKeys(new Set(nextReport.duplicates.map(d => d.keepThreadId)));
    } catch (scanError) {
      if (!release.signal.aborted) {
        setError(scanError instanceof Error ? scanError.message : 'AI 伏笔梳理失败');
      }
    } finally {
      setScanning(false);
      release();
    }
  }, [activity, projectId]);

  useEffect(() => {
    void runScan();
  }, [runScan]);

  const handleApply = async () => {
    if (!report) return;
    setApplying(true);
    setError('');
    try {
      const resolutions = report.resolutions
        .filter(r => selectedResolutionIds.has(r.threadId))
        .map(r => ({
          threadId: r.threadId,
          status: r.suggestedStatus,
          payoffChapter: resolutionEdits[r.threadId]?.payoffChapter ?? r.payoffChapterNumber,
          payoffLabel: resolutionEdits[r.threadId]?.payoffLabel ?? r.payoffLabel,
          reason: r.reason,
        }));
      const merges = report.duplicates
        .filter(d => selectedMergeKeys.has(d.keepThreadId))
        .map(d => ({
          keepThreadId: d.keepThreadId,
          duplicateThreadIds: d.duplicateThreadIds,
          reason: d.reason,
        }));
      await onApply({ resolutions, merges });
      onClose();
    } catch (applyError) {
      setError(applyError instanceof Error ? applyError.message : '应用梳理结果失败');
    } finally {
      setApplying(false);
    }
  };

  const selectedCount = selectedResolutionIds.size + selectedMergeKeys.size;
  const working = scanning || applying || busy;

  return (
    <div
      className="fixed inset-0 z-50 bg-black/35 flex items-center justify-center p-4 sm:p-6"
      role="dialog"
      aria-modal="true"
      aria-label="AI 梳理伏笔回收与重复"
    >
      <div className="bg-white border border-stone-200 rounded-xl shadow-2xl w-full max-w-3xl max-h-[88vh] flex flex-col overflow-hidden">
        <header className="px-5 py-4 border-b border-stone-200 flex items-center justify-between gap-4">
          <div>
            <div className="flex items-center gap-2">
              <Sparkles size={17} className="text-rose-700" />
              <h3 className="font-semibold text-stone-900 text-base">AI 梳理伏笔回收与重复</h3>
            </div>
            <p className="text-xs text-stone-500 mt-0.5">
              对照全书已确认事件与章节概要，检查未回收伏笔是否已兑现或被重复提取；所有变更需由你勾选确认。
            </p>
          </div>
          <button
            type="button"
            disabled={applying}
            onClick={onClose}
            title="关闭"
            className="p-1.5 text-stone-400 hover:text-stone-700 disabled:opacity-40"
          >
            <X size={18} />
          </button>
        </header>

        <div className="flex-1 overflow-auto p-5 space-y-5 scrollbar-thin">
          {error && (
            <div role="alert" className="p-3 rounded-lg border border-rose-200 bg-rose-50 text-xs text-rose-800">
              {error}
            </div>
          )}

          {scanning && (
            <div className="py-10 flex flex-col items-center justify-center text-stone-500 gap-2.5">
              <Loader2 size={24} className="animate-spin text-rose-600" />
              <p className="text-sm font-medium text-stone-700">正在对照全书时间线核查伏笔状态…</p>
              {progress && (
                <p className="text-xs text-stone-400">已核查 {progress.completed} / {progress.total} 条未回收伏笔</p>
              )}
            </div>
          )}

          {report && !scanning && (
            <>
              <div className="p-3 rounded-lg bg-stone-50 border border-stone-200 text-xs text-stone-600 flex flex-wrap items-center justify-between gap-2">
                <span>
                  共扫描 <strong className="text-stone-900">{report.scannedCount}</strong> 条未回收/推进中伏笔：
                  发现 <strong className="text-emerald-700">{report.resolutions.length}</strong> 条疑似状态更新、
                  <strong className="text-amber-700">{report.duplicates.length}</strong> 组疑似重复伏笔。
                </span>
                <button type="button" disabled={working} onClick={() => void runScan()} className="btn-ghost text-xs px-2.5 py-1 bg-white">
                  重新核查
                </button>
              </div>

              {report.resolutions.length === 0 && report.duplicates.length === 0 && (
                <div className="py-8 text-center text-stone-500 text-sm flex flex-col items-center gap-2">
                  <CheckCircle2 size={24} className="text-emerald-600" />
                  <p>未发现遗漏回收或明显重复的伏笔。</p>
                </div>
              )}

              {report.resolutions.length > 0 && (
                <section className="space-y-2.5">
                  <div className="flex items-center justify-between">
                    <h4 className="text-xs font-semibold text-stone-700">疑似已回收 / 状态变更（默认勾选高置信度）</h4>
                    <button
                      type="button"
                      onClick={() => {
                        if (selectedResolutionIds.size === report.resolutions.length) setSelectedResolutionIds(new Set());
                        else setSelectedResolutionIds(new Set(report.resolutions.map(r => r.threadId)));
                      }}
                      className="text-xs text-rose-700 hover:text-rose-900"
                    >
                      {selectedResolutionIds.size === report.resolutions.length ? '取消全选' : '全选此组'}
                    </button>
                  </div>
                  <div className="space-y-2">
                    {report.resolutions.map(item => {
                      const thread = threadsById.get(item.threadId);
                      if (!thread) return null;
                      const badge = STATUS_BADGE[item.suggestedStatus];
                      const edit = resolutionEdits[item.threadId] ?? {};
                      const checked = selectedResolutionIds.has(item.threadId);
                      return (
                        <div key={item.threadId} className={`p-3 rounded-lg border text-xs space-y-2 ${checked ? 'border-rose-200 bg-rose-50/30' : 'border-stone-200 bg-white'}`}>
                          <div className="flex items-start gap-2.5">
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={e => setSelectedResolutionIds(prev => {
                                const next = new Set(prev);
                                if (e.target.checked) next.add(item.threadId);
                                else next.delete(item.threadId);
                                return next;
                              })}
                              className="mt-0.5"
                            />
                            <div className="flex-1 min-w-0 space-y-1">
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <span className="font-semibold text-stone-800">{thread.title}</span>
                                <div className="flex items-center gap-1.5">
                                  <span className="px-1.5 py-0.5 rounded bg-stone-100 text-stone-500">原：{thread.status}</span>
                                  <span>→</span>
                                  <span className={`px-1.5 py-0.5 rounded border ${badge.className}`}>{badge.label}</span>
                                  <span className={`px-1.5 py-0.5 rounded ${item.confidence === 'high' ? 'bg-emerald-100 text-emerald-800' : 'bg-amber-100 text-amber-800'}`}>
                                    {item.confidence === 'high' ? '高置信' : '需复核'}
                                  </span>
                                </div>
                              </div>
                              <p className="text-stone-600">{item.reason}</p>
                              {item.suggestedStatus === 'resolved' && (
                                <div className="flex flex-wrap items-center gap-2 pt-1">
                                  <label className="inline-flex items-center gap-1 text-stone-600">
                                    <span>回收章号：</span>
                                    <input
                                      type="number"
                                      min={1}
                                      value={edit.payoffChapter ?? ''}
                                      onChange={e => {
                                        const val = e.target.value ? Number(e.target.value) : undefined;
                                        setResolutionEdits(prev => ({
                                          ...prev,
                                          [item.threadId]: { ...prev[item.threadId], payoffChapter: val },
                                        }));
                                      }}
                                      placeholder="如 12"
                                      className="w-20 border border-stone-300 rounded px-2 py-0.5 bg-white"
                                    />
                                  </label>
                                  <label className="inline-flex items-center gap-1 text-stone-600 flex-1 min-w-44">
                                    <span>回收备注：</span>
                                    <input
                                      value={edit.payoffLabel ?? ''}
                                      onChange={e => setResolutionEdits(prev => ({
                                        ...prev,
                                        [item.threadId]: { ...prev[item.threadId], payoffLabel: e.target.value },
                                      }))}
                                      placeholder="如：第12章 · 约定兑现"
                                      className="flex-1 border border-stone-300 rounded px-2 py-0.5 bg-white"
                                    />
                                  </label>
                                </div>
                              )}
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </section>
              )}

              {report.duplicates.length > 0 && (
                <section className="space-y-2.5">
                  <div className="flex items-center justify-between">
                    <h4 className="text-xs font-semibold text-stone-700 flex items-center gap-1.5">
                      <AlertTriangle size={13} className="text-amber-600" />
                      疑似重复提取伏笔（合并后保留全部原文出处）
                    </h4>
                  </div>
                  <div className="space-y-2">
                    {report.duplicates.map(dup => {
                      const keep = threadsById.get(dup.keepThreadId);
                      const dupList = dup.duplicateThreadIds
                        .map(id => threadsById.get(id))
                        .filter((row): row is PlotThread => Boolean(row));
                      if (!keep || dupList.length === 0) return null;
                      const checked = selectedMergeKeys.has(dup.keepThreadId);
                      return (
                        <label
                          key={dup.keepThreadId}
                          className={`block p-3 rounded-lg border text-xs space-y-1.5 cursor-pointer ${checked ? 'border-amber-200 bg-amber-50/40' : 'border-stone-200 bg-white'}`}
                        >
                          <div className="flex items-start gap-2.5">
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={e => setSelectedMergeKeys(prev => {
                                const next = new Set(prev);
                                if (e.target.checked) next.add(dup.keepThreadId);
                                else next.delete(dup.keepThreadId);
                                return next;
                              })}
                              className="mt-0.5"
                            />
                            <div className="flex-1 space-y-1">
                              <p className="font-semibold text-stone-800">保留：{keep.title}</p>
                              <p className="text-stone-600">合并移除：{dupList.map(d => d.title).join(' ｜ ')}</p>
                              <p className="text-stone-500">理由：{dup.reason}</p>
                            </div>
                          </div>
                        </label>
                      );
                    })}
                  </div>
                </section>
              )}
            </>
          )}
        </div>

        <footer className="px-5 py-3.5 border-t border-stone-200 bg-stone-50 flex items-center justify-between gap-3">
          <span className="text-xs text-stone-500">已勾选 {selectedCount} 项待应用更新</span>
          <div className="flex items-center gap-2">
            <button type="button" disabled={applying} onClick={onClose} className="btn-ghost text-xs">关闭</button>
            <button
              type="button"
              disabled={working || !report || selectedCount === 0}
              onClick={() => void handleApply()}
              className="btn-primary text-xs"
            >
              {applying ? <Loader2 size={13} className="animate-spin" /> : <Check size={13} />} 应用所选更新
            </button>
          </div>
        </footer>
      </div>
    </div>
  );
}
