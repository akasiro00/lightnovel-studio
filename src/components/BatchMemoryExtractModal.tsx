import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle, ArrowRight, Check, CheckCircle2, Layers, Loader2, Square, X,
} from 'lucide-react';
import { hasConfiguredLLM } from '../llm';
import {
  extractChaptersMemoryBatch,
  getProjectMemorySyncStatuses,
  type BatchExtractProgress,
  type BatchExtractSummary,
  type ChapterMemoryDiffInfo,
} from '../services/memory-extract-workflow';
import { versionService } from '../services/version-service';
import { useProjectSession } from '../store/ProjectStoreContext';
import { useAIActivity } from './AIActivity';
import ModuleModelPicker from './ModuleModelPicker';

export interface BatchMemoryExtractModalProps {
  projectId: string;
  onClose: () => void;
  onCompleted: () => void | Promise<void>;
  onNavigateCandidates?: () => void;
}

const SYNC_BADGE: Record<ChapterMemoryDiffInfo['syncStatus'], { label: string; className: string }> = {
  never: { label: '未提取', className: 'bg-stone-100 text-stone-600 border-stone-200' },
  modified: { label: '正文已改', className: 'bg-amber-50 text-amber-800 border-amber-200' },
  synced: { label: '已是最新', className: 'bg-emerald-50 text-emerald-700 border-emerald-200' },
};

export default function BatchMemoryExtractModal({
  projectId,
  onClose,
  onCompleted,
  onNavigateCandidates,
}: BatchMemoryExtractModalProps) {
  const session = useProjectSession();
  const activity = useAIActivity();
  const [loading, setLoading] = useState(true);
  const [statuses, setStatuses] = useState<ChapterMemoryDiffInfo[]>([]);
  const [volumeTitles, setVolumeTitles] = useState<Map<string, string>>(new Map());
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [incrementalOnModified, setIncrementalOnModified] = useState(true);
  const [skipSynced, setSkipSynced] = useState(true);
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState<BatchExtractProgress | null>(null);
  const [summary, setSummary] = useState<BatchExtractSummary | null>(null);
  const [error, setError] = useState('');
  const [aborted, setAborted] = useState(false);
  const abortControllerRef = useRef<AbortController | null>(null);

  const loadStatuses = useCallback(async (resetSelection: boolean) => {
    setLoading(true);
    setError('');
    try {
      await session.saveNow();
      const current = session.getCurrent();
      const chapters = current?.chapters ?? [];
      const volMap = new Map((current?.volumes ?? []).map(v => [v.id, `第${v.number}卷 · ${v.title}`]));
      setVolumeTitles(volMap);

      const nonEmptyIds = new Set(chapters.filter(c => c.content.trim().length > 0).map(c => c.id));
      const all = await getProjectMemorySyncStatuses(projectId, chapters);
      const written = all.filter(item => nonEmptyIds.has(item.chapterId));
      setStatuses(written);
      if (resetSelection) {
        setSelectedIds(new Set(written.filter(item => item.syncStatus !== 'synced').map(item => item.chapterId)));
      }
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : '无法加载章节同步状态');
    } finally {
      setLoading(false);
    }
  }, [projectId, session]);

  useEffect(() => {
    void loadStatuses(true);
  }, [loadStatuses]);

  const orderedSelectedIds = useMemo(
    () => statuses.filter(item => selectedIds.has(item.chapterId)).map(item => item.chapterId),
    [selectedIds, statuses],
  );

  const groupedByVolume = useMemo(() => {
    const groups: Array<{ volumeId: string; volumeLabel: string; items: ChapterMemoryDiffInfo[] }> = [];
    const byVolume = new Map<string, ChapterMemoryDiffInfo[]>();
    for (const item of statuses) {
      const list = byVolume.get(item.volumeId) ?? [];
      list.push(item);
      byVolume.set(item.volumeId, list);
    }
    for (const [volumeId, items] of byVolume.entries()) {
      groups.push({
        volumeId,
        volumeLabel: volumeTitles.get(volumeId) ?? '未分卷',
        items,
      });
    }
    return groups;
  }, [statuses, volumeTitles]);

  const selectPreset = (preset: 'pending' | 'complete' | 'all' | 'none') => {
    if (preset === 'none') {
      setSelectedIds(new Set());
      return;
    }
    if (preset === 'all') {
      setSelectedIds(new Set(statuses.map(s => s.chapterId)));
      return;
    }
    if (preset === 'complete') {
      setSelectedIds(new Set(statuses.filter(s => s.chapterStatus === 'complete').map(s => s.chapterId)));
      return;
    }
    setSelectedIds(new Set(statuses.filter(s => s.syncStatus !== 'synced').map(s => s.chapterId)));
  };

  const toggleChapter = (chapterId: string) => {
    setSelectedIds(prev => {
      const next = new Set(prev);
      if (next.has(chapterId)) next.delete(chapterId);
      else next.add(chapterId);
      return next;
    });
  };

  const startBatch = async () => {
    if (!orderedSelectedIds.length) return;
    if (!hasConfiguredLLM()) {
      setError('请先配置至少一个可用的 AI 接口，再执行批量记忆提取。');
      return;
    }
    const release = activity.begin(undefined, undefined, undefined, 'memory');
    if (!release) return;

    const controller = new AbortController();
    abortControllerRef.current = controller;
    const onGlobalAbort = () => controller.abort();
    release.signal.addEventListener('abort', onGlobalAbort, { once: true });

    setRunning(true);
    setError('');
    setSummary(null);
    setAborted(false);
    setProgress(null);

    try {
      const ensureSnapshot = async (chapterId: string) => {
        return session.runExclusive(async () => {
          await session.saveNow();
          const current = session.getCurrent();
          const chapter = current?.chapters.find(c => c.id === chapterId);
          const existingVersion = chapter?.currentVersionId
            ? await versionService.getById(chapter.currentVersionId)
            : undefined;
          if (existingVersion && chapter && existingVersion.content === chapter.content) {
            return existingVersion;
          }
          const versionId = await versionService.createSnapshot(projectId, chapterId, 'manual_snapshot', '批量记忆提取前快照');
          await session.reload();
          const created = await versionService.getById(versionId);
          if (!created) throw new Error('无法读取已创建的章节版本快照');
          return created;
        });
      };

      const result = await extractChaptersMemoryBatch(projectId, orderedSelectedIds, {
        mode: incrementalOnModified ? 'auto' : 'full',
        skipSynced,
        signal: controller.signal,
        ensureSnapshot,
        onProgress: next => setProgress(next),
      });

      setSummary(result);
      setAborted(controller.signal.aborted);
      await loadStatuses(false);
      await onCompleted();
    } catch (batchError) {
      setError(batchError instanceof Error ? batchError.message : '批量记忆提取失败');
    } finally {
      release.signal.removeEventListener('abort', onGlobalAbort);
      abortControllerRef.current = null;
      setRunning(false);
      release();
    }
  };

  const stopBatch = () => {
    abortControllerRef.current?.abort();
  };

  const totalPendingCount = statuses.filter(s => s.syncStatus !== 'synced').length;
  const percent = progress && progress.total > 0
    ? Math.min(100, Math.round((progress.current / progress.total) * 100))
    : 0;

  return (
    <div
      className="fixed inset-0 z-50 bg-black/35 flex items-center justify-center p-4 sm:p-6"
      role="dialog"
      aria-modal="true"
      aria-label="逐章批量提取记忆"
    >
      <div className="bg-white border border-stone-200 rounded-xl shadow-2xl w-full max-w-3xl max-h-[88vh] flex flex-col overflow-hidden">
        <header className="px-5 py-4 border-b border-stone-200 flex items-center justify-between gap-4">
          <div>
            <div className="flex items-center gap-2">
              <Layers size={17} className="text-rose-700" />
              <h3 className="font-semibold text-stone-900 text-base">逐章批量提取记忆</h3>
            </div>
            <p className="text-xs text-stone-500 mt-0.5">
              按章建立不可变正文快照并提取可审核记忆候选；所有结果先进入候选审核区，不会直接改动正典。
            </p>
          </div>
          <button
            type="button"
            disabled={running}
            onClick={onClose}
            title="关闭"
            className="p-1.5 text-stone-400 hover:text-stone-700 disabled:opacity-40"
          >
            <X size={18} />
          </button>
        </header>

        <div className="px-5 py-3 border-b border-stone-100 bg-stone-50/70 flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-1.5">
            <button type="button" disabled={running || loading} onClick={() => selectPreset('pending')} className="btn-ghost text-xs px-2.5 py-1 bg-white">
              选未提取/有变更（{totalPendingCount}）
            </button>
            <button type="button" disabled={running || loading} onClick={() => selectPreset('complete')} className="btn-ghost text-xs px-2.5 py-1 bg-white">
              仅已完稿
            </button>
            <button type="button" disabled={running || loading} onClick={() => selectPreset('all')} className="btn-ghost text-xs px-2.5 py-1 bg-white">
              全选（{statuses.length}）
            </button>
            <button type="button" disabled={running || loading} onClick={() => selectPreset('none')} className="btn-ghost text-xs px-2.5 py-1 bg-white">
              清空
            </button>
          </div>
          <ModuleModelPicker moduleKey="memory" compact />
        </div>

        <div className="px-5 py-2.5 border-b border-stone-100 flex flex-wrap items-center gap-5 text-xs text-stone-700">
          <label className="inline-flex items-center gap-2 cursor-pointer">
            <input
              type="checkbox"
              disabled={running}
              checked={incrementalOnModified}
              onChange={e => setIncrementalOnModified(e.target.checked)}
            />
            <span>已修改章节仅增量提取变更段（推荐）</span>
          </label>
          <label className="inline-flex items-center gap-2 cursor-pointer">
            <input
              type="checkbox"
              disabled={running}
              checked={skipSynced}
              onChange={e => setSkipSynced(e.target.checked)}
            />
            <span>跳过正文未变更章节</span>
          </label>
        </div>

        <div className="flex-1 overflow-auto p-5 space-y-4 scrollbar-thin">
          {error && (
            <div role="alert" className="p-3 rounded-lg border border-rose-200 bg-rose-50 text-xs text-rose-800">
              {error}
            </div>
          )}

          {running && progress && (
            <div className="p-3.5 rounded-lg border border-rose-200 bg-rose-50/70 space-y-2">
              <div className="flex items-center justify-between text-xs font-medium text-rose-900">
                <span className="flex items-center gap-1.5">
                  <Loader2 size={13} className="animate-spin" />
                  正在提取 ({progress.current}/{progress.total})：{progress.chapterTitle}
                </span>
                <span>{percent}%</span>
              </div>
              <div className="h-1.5 w-full rounded-full bg-rose-100 overflow-hidden">
                <div className="h-full bg-rose-600 transition-all duration-300" style={{ width: `${percent}%` }} />
              </div>
              <p className="text-[11px] text-rose-700">
                已提取 {progress.processedCount} 章 · 已跳过 {progress.skippedCount} 章 · 累计生成 {progress.totalProposals} 条记忆提案
                {progress.failedCount > 0 ? ` · 失败 ${progress.failedCount} 章` : ''}
              </p>
            </div>
          )}

          {summary && !running && (
            <div role="status" className="p-3.5 rounded-lg border border-emerald-200 bg-emerald-50 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2 text-xs font-medium text-emerald-900">
                  <CheckCircle2 size={15} className="text-emerald-700" />
                  <span>
                    {aborted ? '批量提取已手动停止：' : '批量提取已完成：'}
                    处理 {summary.processedChapters} 章，跳过 {summary.skippedChapters} 章
                    {summary.failedChapters > 0 ? `，失败 ${summary.failedChapters} 章` : ''}
                    ，共生成 {summary.totalProposals} 条待审核记忆提案。
                  </span>
                </div>
                {onNavigateCandidates && summary.createdCandidateIds.length > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      onClose();
                      onNavigateCandidates();
                    }}
                    className="btn-primary text-xs px-3 py-1"
                  >
                    前往候选审核 <ArrowRight size={12} />
                  </button>
                )}
              </div>
              {summary.warnings.length > 0 && (
                <details className="text-xs text-amber-900 bg-amber-50/90 border border-amber-200 rounded p-2">
                  <summary className="cursor-pointer font-medium inline-flex items-center gap-1">
                    <AlertTriangle size={12} /> 查看处理警告与失败详情（{summary.warnings.length} 条）
                  </summary>
                  <ul className="mt-1.5 space-y-1 pl-4 list-disc">
                    {summary.warnings.map((w, idx) => <li key={idx}>{w}</li>)}
                  </ul>
                </details>
              )}
            </div>
          )}

          {loading ? (
            <p className="py-12 text-center text-xs text-stone-400">正在比对各章不可变版本与记忆提取记录…</p>
          ) : statuses.length === 0 ? (
            <p className="py-12 text-center text-sm text-stone-400">当前作品暂无包含正文的章节。</p>
          ) : (
            groupedByVolume.map(group => (
              <div key={group.volumeId} className="space-y-1.5">
                <h4 className="text-xs font-semibold text-stone-600 px-1">{group.volumeLabel}</h4>
                <div className="border border-stone-200 rounded-lg divide-y divide-stone-100 bg-white">
                  {group.items.map(item => {
                    const checked = selectedIds.has(item.chapterId);
                    const badge = SYNC_BADGE[item.syncStatus];
                    return (
                      <label
                        key={item.chapterId}
                        className={`flex items-center justify-between gap-3 px-3.5 py-2.5 text-xs cursor-pointer hover:bg-stone-50/80 ${running ? 'pointer-events-none opacity-80' : ''}`}
                      >
                        <div className="flex items-center gap-3 min-w-0">
                          <input
                            type="checkbox"
                            disabled={running}
                            checked={checked}
                            onChange={() => toggleChapter(item.chapterId)}
                          />
                          <div className="min-w-0">
                            <div className="flex items-center gap-2">
                              <span className="font-medium text-stone-800 truncate">
                                第{item.chapterNumber}章 · {item.chapterTitle}
                              </span>
                              {item.chapterStatus === 'complete' && (
                                <span className="px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-700 border border-emerald-200 text-[10px]">
                                  已完稿
                                </span>
                              )}
                            </div>
                            <p className="text-[11px] text-stone-400 mt-0.5">
                              {item.wordCount.toLocaleString()} 字
                              {item.lastExtractedAt ? ` · 上次提取 ${new Date(item.lastExtractedAt).toLocaleString()}` : ''}
                            </p>
                          </div>
                        </div>
                        <span className={`px-2 py-0.5 rounded-full border text-[11px] whitespace-nowrap ${badge.className}`}>
                          {item.syncStatus === 'modified'
                            ? `已改 +${item.addedParagraphs}/-${item.removedParagraphs} 段`
                            : badge.label}
                        </span>
                      </label>
                    );
                  })}
                </div>
              </div>
            ))
          )}
        </div>

        <footer className="px-5 py-3.5 border-t border-stone-200 bg-stone-50 flex items-center justify-between gap-3">
          <span className="text-xs text-stone-500">
            已选 {orderedSelectedIds.length} 章
          </span>
          <div className="flex items-center gap-2">
            {running ? (
              <button type="button" onClick={stopBatch} className="btn-ghost text-xs text-rose-700 border-rose-200 bg-rose-50">
                <Square size={12} /> 停止批量提取
              </button>
            ) : (
              <>
                <button type="button" onClick={onClose} className="btn-ghost text-xs">
                  关闭
                </button>
                <button
                  type="button"
                  disabled={loading || orderedSelectedIds.length === 0}
                  onClick={() => void startBatch()}
                  className="btn-primary text-xs"
                >
                  <Check size={13} /> 开始批量提取（{orderedSelectedIds.length} 章）
                </button>
              </>
            )}
          </div>
        </footer>
      </div>
    </div>
  );
}
