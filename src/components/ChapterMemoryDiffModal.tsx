import React, { useMemo, useState } from 'react';
import { AlertTriangle, ExternalLink, GitCompare, Loader2, Sparkles, X } from 'lucide-react';
import type { ChapterMemoryDiffInfo } from '../services/memory-extract-workflow';

export interface ChapterMemoryDiffModalProps {
  diffInfo: ChapterMemoryDiffInfo;
  extracting: boolean;
  onClose: () => void;
  onExtractIncremental: () => void;
  onExtractFull: () => void;
  onNavigateMemory?: () => void;
}

const RECORD_TYPE_LABEL: Record<string, string> = {
  canon_fact: '正典事实',
  story_event: '剧情事件',
  character_state: '人物状态',
  character_knowledge: '人物认知',
  relationship: '人物关系',
  plot_thread: '伏笔线索',
};

export default function ChapterMemoryDiffModal({
  diffInfo,
  extracting,
  onClose,
  onExtractIncremental,
  onExtractFull,
  onNavigateMemory,
}: ChapterMemoryDiffModalProps) {
  const [changesOnly, setChangesOnly] = useState(true);

  const visibleEntries = useMemo(() => {
    if (!changesOnly) return diffInfo.diffEntries;
    return diffInfo.diffEntries.filter(entry => entry.kind !== 'equal');
  }, [changesOnly, diffInfo.diffEntries]);

  return (
    <div
      className="fixed inset-0 z-50 bg-black/35 flex items-center justify-center p-4 sm:p-6"
      role="dialog"
      aria-modal="true"
      aria-label="记忆正文变更对比"
    >
      <div className="bg-white border border-stone-200 rounded-xl shadow-2xl w-full max-w-3xl max-h-[88vh] flex flex-col overflow-hidden">
        <header className="px-5 py-4 border-b border-stone-200 flex items-center justify-between gap-4">
          <div>
            <div className="flex items-center gap-2">
              <GitCompare size={17} className="text-amber-700" />
              <h3 className="font-semibold text-stone-900 text-base">
                第{diffInfo.chapterNumber}章 · 正文变更与记忆 Diff 对比
              </h3>
            </div>
            <p className="text-xs text-stone-500 mt-0.5">
              对比上次提取基准
              {diffInfo.lastExtractedAt ? `（${new Date(diffInfo.lastExtractedAt).toLocaleString()}）` : ''}
              ：新增/修改 {diffInfo.addedParagraphs} 段 · 删除 {diffInfo.removedParagraphs} 段
              {diffInfo.affectedMemories.length > 0 ? ` · ${diffInfo.affectedMemories.length} 条已确认记忆引用受影响` : ''}
            </p>
          </div>
          <button
            type="button"
            disabled={extracting}
            onClick={onClose}
            title="关闭"
            className="p-1.5 text-stone-400 hover:text-stone-700 disabled:opacity-40"
          >
            <X size={18} />
          </button>
        </header>

        <div className="flex-1 overflow-auto p-5 space-y-4 scrollbar-thin">
          {diffInfo.affectedMemories.length > 0 && (
            <div className="p-3.5 rounded-lg border border-amber-200 bg-amber-50/80 space-y-2">
              <div className="flex items-center justify-between gap-3">
                <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-amber-900">
                  <AlertTriangle size={14} />
                  以下已确认正典记忆的原文摘录在本次改稿后已变更或删除（{diffInfo.affectedMemories.length} 条）
                </span>
                {onNavigateMemory && (
                  <button
                    type="button"
                    onClick={() => {
                      onClose();
                      onNavigateMemory();
                    }}
                    className="inline-flex items-center gap-1 text-xs text-amber-900 underline hover:text-amber-700"
                  >
                    前往记忆中心核查 <ExternalLink size={11} />
                  </button>
                )}
              </div>
              <div className="space-y-1.5 max-h-36 overflow-auto pr-1">
                {diffInfo.affectedMemories.map(item => (
                  <div key={`${item.recordType}:${item.recordId}`} className="bg-white/90 border border-amber-200/80 rounded px-2.5 py-1.5 text-xs">
                    <div className="font-medium text-stone-800">
                      [{RECORD_TYPE_LABEL[item.recordType] ?? item.recordType}] {item.summary}
                    </div>
                    <div className="text-[11px] text-stone-500 mt-0.5 truncate">
                      原第 {item.paragraphIndex + 1} 段引用：“{item.quotedText}”
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          <div className="flex items-center justify-between gap-3">
            <span className="text-xs font-medium text-stone-600">段落变更预览（红删绿增）</span>
            <div className="inline-flex rounded-lg border border-stone-200 bg-stone-50 p-0.5 text-xs">
              <button
                type="button"
                onClick={() => setChangesOnly(true)}
                className={`px-2.5 py-1 rounded-md ${changesOnly ? 'bg-white text-stone-900 shadow-sm font-medium' : 'text-stone-500'}`}
              >
                仅看变更段落
              </button>
              <button
                type="button"
                onClick={() => setChangesOnly(false)}
                className={`px-2.5 py-1 rounded-md ${!changesOnly ? 'bg-white text-stone-900 shadow-sm font-medium' : 'text-stone-500'}`}
              >
                全文对照
              </button>
            </div>
          </div>

          <div className="border border-stone-200 rounded-lg bg-stone-50/40 p-4 space-y-1.5 text-xs leading-6">
            {visibleEntries.length === 0 ? (
              <p className="text-stone-400 text-center py-6">当前过滤条件下无非空差异段落。</p>
            ) : (
              visibleEntries.map((entry, idx) => (
                <p
                  key={idx}
                  className={
                    entry.kind === 'removed'
                      ? 'bg-rose-50 text-rose-900 border border-rose-200/60 px-2.5 py-1 rounded line-through whitespace-pre-wrap'
                      : entry.kind === 'added'
                        ? 'bg-emerald-50 text-emerald-900 border border-emerald-200/60 px-2.5 py-1 rounded whitespace-pre-wrap'
                        : 'text-stone-600 px-2.5 whitespace-pre-wrap'
                  }
                >
                  {entry.kind === 'removed' ? `- ${entry.text}` : entry.kind === 'added' ? `+ ${entry.text}` : entry.text || ' '}
                </p>
              ))
            )}
          </div>
        </div>

        <footer className="px-5 py-3.5 border-t border-stone-200 bg-stone-50 flex flex-wrap items-center justify-between gap-3">
          <p className="text-[11px] text-stone-500">
            增量提取会保留新版本原文精确锚点，并将旧版本变更为背景提示。
          </p>
          <div className="flex items-center gap-2">
            <button type="button" disabled={extracting} onClick={onClose} className="btn-ghost text-xs">
              关闭
            </button>
            <button type="button" disabled={extracting} onClick={onExtractFull} className="btn-ghost text-xs">
              整章重新全量提取
            </button>
            <button type="button" disabled={extracting} onClick={onExtractIncremental} className="btn-primary text-xs">
              {extracting ? <Loader2 size={13} className="animate-spin" /> : <Sparkles size={13} />}
              仅增量提取变更部分（推荐）
            </button>
          </div>
        </footer>
      </div>
    </div>
  );
}
