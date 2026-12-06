import React, { useEffect, useState } from 'react';
import { versionService } from '../services/version-service';
import type { DocumentVersion, SourceExcerpt } from '../v2-types';

export default function SourceViewer({ source, onClose }: { source: SourceExcerpt; onClose(): void }) {
  const [version, setVersion] = useState<DocumentVersion>();
  const [error, setError] = useState('');
  useEffect(() => {
    let cancelled = false;
    void versionService.getById(source.documentVersionId).then(value => {
      if (cancelled) return;
      if (!value || value.chapterId !== source.chapterId) throw new Error('原文版本不存在或章节不匹配。');
      if (value.content.slice(source.startOffset, source.endOffset) !== source.text) throw new Error('原文位置校验失败，无法跳转。');
      setVersion(value);
    }).catch(e => { if (!cancelled) setError(e instanceof Error ? e.message : '无法读取原文。'); });
    return () => { cancelled = true; };
  }, [source]);
  return <div role="dialog" aria-modal="true" aria-label="原文版本定位" className="fixed inset-0 z-[90] bg-black/40 p-6 flex items-center justify-center">
    <div className="bg-white rounded-xl shadow-xl max-w-4xl w-full max-h-[85vh] flex flex-col">
      <header className="flex justify-between items-center gap-4 p-5 border-b border-stone-200">
        <div><h3 className="font-medium">{source.chapterTitle} · 原文版本</h3><p className="text-xs text-stone-500 mt-1">{version ? `r${version.revision} · ` : ''}段落 {source.paragraphIndex + 1} · 字符 {source.startOffset}–{source.endOffset}</p><p className="text-[10px] text-stone-400 mt-1">{source.documentVersionId}</p></div>
        <button className="btn-ghost" onClick={onClose}>关闭原文</button>
      </header>
      {error && <p role="alert" className="p-5 text-rose-700">{error}</p>}
      {!version && !error && <p className="p-5 text-stone-500">正在读取不可变正文版本…</p>}
      {version && <article className="overflow-auto p-6 whitespace-pre-wrap text-sm leading-loose">
        <details className="mb-3 text-stone-500" open={source.startOffset < 500}><summary className="cursor-pointer text-xs mb-3">定位前文（{source.startOffset} 字符）</summary>{version.content.slice(0, source.startOffset)}</details>
        <mark className="bg-amber-100 text-stone-900 rounded px-1" data-testid="source-highlight">{version.content.slice(source.startOffset, source.endOffset)}</mark>
        <div className="text-stone-600 mt-3">{version.content.slice(source.endOffset)}</div>
      </article>}
    </div>
  </div>;
}
