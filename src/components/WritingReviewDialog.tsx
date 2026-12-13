import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { RotateCcw, Send } from 'lucide-react';
import { resolveLLMConfig } from '../llm';
import type { ReviewWriting, WritingReview } from '../services/writing-review';
import { usePresetDisplay } from './PresetDisplay';
import { WRITING_REVIEW_STATUS } from './AIActivity';
import CostEstimate from './CostEstimate';
import { loadRules, saveRules, type ReferenceRules } from '../services/reference-preferences';

interface PendingReview {
  review: WritingReview;
  finish: (selection: string[] | null) => void;
}

export function useWritingReview() {
  const [pending, setPending] = useState<PendingReview | null>(null);
  const cancel = useRef<() => void>(undefined);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; cancel.current?.(); };
  }, []);

  const requestReview = (signal: AbortSignal, setStatus: (message: string) => void): ReviewWriting => review =>
    new Promise(resolve => {
      if (!mounted.current || signal.aborted) return resolve(null);
      setStatus(WRITING_REVIEW_STATUS);
      const abort = () => finish(null);
      const finish: PendingReview['finish'] = selection => {
        signal.removeEventListener('abort', abort);
        cancel.current = undefined;
        if (mounted.current) setPending(null);
        if (selection) setStatus('AI 正在生成');
        resolve(selection);
      };
      cancel.current = abort;
      signal.addEventListener('abort', abort, { once: true });
      setPending({ review, finish });
    });
  return { pending, requestReview };
}

export default function WritingReviewDialog({ review, finish, professional }: PendingReview & { professional: boolean }) {
  const { label } = usePresetDisplay();
  const [excluded, setExcluded] = useState<string[]>([]);
  const [rules, setRules] = useState(() => loadRules(review.projectId));
  const [changed, setChanged] = useState(false);
  const [error, setError] = useState('');
  function updateRules(next: ReferenceRules) {
    setRules(next); setChanged(true); setError('');
  }
  function confirm() {
    try { if (changed) saveRules(review.projectId, rules); }
    catch { setError('无法保存本机引用偏好，请检查浏览器存储权限。'); return; }
    finish(excluded);
  }
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const node = dialog.current!;
    node.showModal();
    return () => node.close();
  }, []);
  const { used, prompt, bySection } = review.preview(excluded);
  const sectionLabels: Record<string, string> = {
    hardConstraints: '硬约束', knowledge: 'POV认知', characters: '人物', events: '事件',
    relationships: '关系', threads: '伏笔', excerpts: '原文', currentText: '正文', techniques: '技法',
  };
  const budgetSummary = Object.entries(bySection)
    .filter(([key, val]) => val > 0 && key in sectionLabels)
    .map(([key, val]) => `${sectionLabels[key]} ${val}`)
    .join(' · ');
  const model = resolveLLMConfig('writing')?.model;
  const disclosure = {
    pov_only: label('严格限知', '一元視点'), pov_plus_tagged: label('限知＋伏笔标记', '伏線付き'),
    omniscient: label('全知', '全知視点'),
  }[review.disclosure];

  // The editor is inert while the shared AI activity lock is held.
  return createPortal(<dialog ref={dialog} aria-labelledby="writing-review-title" onCancel={e => { e.preventDefault(); finish(null); }}
    className="m-auto rounded-lg border border-stone-200 bg-white p-0 text-stone-800 shadow-xl backdrop:bg-black/30"
    style={{ width: 'min(660px, 94vw)' }}>
    <div className="flex flex-col text-sm" style={{ maxHeight: '88dvh' }}>
      <header className="border-b border-stone-200 px-5 py-4">
        <h2 id="writing-review-title" className="font-semibold">{label('发送前确认', '送信前の確認')}</h2>
        <p className="mt-2 break-words">{review.disclosure !== 'omniscient' && `${review.narrator} · `}{disclosure}</p>
        <p className="mt-1 break-words text-xs text-stone-600">{model ? `${model} · 1 次请求` : '未配置写作模型，仅可预览'}</p>
        <p aria-live="polite" className="mt-1 text-xs text-stone-600">预计输入 {used} / {review.limit} tokens · 输出上限 {review.output} tokens</p>
        {budgetSummary && <p className="mt-0.5 text-[11px] text-stone-500 tabular-nums">分类估算：{budgetSummary}</p>}
        {review.droppedSummary.length > 0 && (
          <p className="mt-0.5 text-[11px] text-stone-500">
            自动排除：{review.droppedSummary.map(d => `${d.category} ${d.count} 项`).join(' · ')}
          </p>
        )}
        {used > review.limit && <p role="alert" className="mt-1 text-xs text-red-700">输入超出预算，请减少材料或返回调整预算。</p>}
        {professional && <CostEstimate input={used} output={review.output} prices={resolveLLMConfig('writing')?.prices}/>}
        {error && <p role="alert" className="text-red-700">{error}</p>}
      </header>
      <div className="min-h-0 overflow-y-auto px-5 py-3 scrollbar-thin">
        {review.voiceNotes && <details className="mb-3 border-b border-stone-200 pb-3" open>
          <summary className="cursor-pointer font-medium">{label('本场口吻与称呼', '話し方と呼び方')}</summary>
          <p className="mt-2 whitespace-pre-wrap break-words text-xs leading-relaxed text-stone-600">{review.voiceNotes}</p>
        </details>}
        <div className="flex items-center justify-between gap-2">
          <strong className="font-medium">本次引用 {review.items.length - excluded.length} / {review.items.length}</strong>
          <button type="button" disabled={!excluded.length} onClick={() => setExcluded([])} className="inline-flex items-center gap-1 text-xs disabled:opacity-40"><RotateCcw size={13} />恢复自动选择</button>
        </div>
        <p className="my-2 text-xs leading-relaxed text-stone-500">勾选仅限本次。长期规则仅在本机生效，仍受视角、时间和预算限制。</p>
        {Object.keys(rules).length > 0 && <button className="mb-2 text-xs text-teal-700" onClick={() => updateRules({})}>下次恢复全部自动引用（清除 {Object.keys(rules).length} 条规则）</button>}
        {review.items.map(({ id, title, text, ruleId, reason }) => <div key={id} className="border-t border-stone-100 py-2"><label className="flex cursor-pointer items-start gap-2">
          <input type="checkbox" checked={!excluded.includes(id)} className="mt-1" onChange={e => setExcluded(e.target.checked ? excluded.filter(item => item !== id) : [...excluded, id])} />
          <span className="min-w-0 break-words text-xs leading-relaxed"><strong className="font-medium">{title}</strong><span className="block text-stone-500">{reason}</span><span className="block whitespace-pre-wrap text-stone-600">{text}</span></span>
        </label>
          {ruleId && <select className="ml-5 mt-1 text-xs text-teal-800" aria-label={`${title} 引用规则`} value={rules[ruleId] ?? ''} onChange={e => {
            const next = { ...rules };
            const value = e.target.value;
            if (value === 'pin' || value === 'omit') next[ruleId] = value;
            else delete next[ruleId];
            updateRules(next);
            setExcluded(old => value === 'omit' ? [...new Set([...old, id])] : old.filter(key => key !== id));
          }}><option value="">{label('自动', '自動')}</option><option value="pin">{label('长期优先', '優先する')}</option><option value="omit">{label('长期排除', '除外する')}</option></select>}
        </div>)}
        {professional && <details className="mt-2 border-t border-stone-200 pt-3">
          <summary className="cursor-pointer font-medium">{label('完整提示词', 'プロンプト全文')}</summary>
          <pre className="mt-2 whitespace-pre-wrap break-words bg-stone-50 p-3 text-xs leading-relaxed">{prompt}</pre>
        </details>}
      </div>
      <footer className="flex justify-end gap-4 border-t border-stone-200 px-5 py-3">
        <button type="button" onClick={() => finish(null)}>取消</button>
        <button type="button" className="btn-primary" disabled={!model || used > review.limit} onClick={confirm}><Send size={14} />确认发送</button>
      </footer>
    </div>
  </dialog>, document.body);
}
