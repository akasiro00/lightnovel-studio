import React, { useEffect, useMemo, useState } from 'react';
import { countWords } from '../database/hash';
import type { Project } from '../types';
import { bookProgress, bookScale, createManuscriptCounter, getWritingMode, promptUnitLabels } from '../utils/writing-mode';

export interface BookProgressProps {
  project: Project;
  /** 由规划端提供本书已确认、尚未回收的关键线索，按优先级排列。 */
  openThreads?: readonly { title: string }[];
  onChooseBatch?: (count: number) => void;
  onContinue?: () => void;
  onAdjustTarget?: (targetWords: number) => void;
  onPlanEnding?: () => void;
}

export default function BookProgress(props: BookProgressProps) {
  return <ProgressCard key={props.project.id} {...props} />;
}

function ProgressCard({ project, openThreads, onChooseBatch, onContinue, onAdjustTarget, onPlanEnding }: BookProgressProps) {
  const measure = useMemo(() => createManuscriptCounter(countWords), []);
  const [totals, setTotals] = useState(() => measure(project.chapters));
  const [adjusting, setAdjusting] = useState(false);
  const [targetDraft, setTargetDraft] = useState(project.targetLength || '100000');
  // 连续打字时合并章节列表变化，目标或语言变化仍在本次渲染重算。
  useEffect(() => {
    const timer = setTimeout(() => setTotals(measure(project.chapters)), 250);
    return () => clearTimeout(timer);
  }, [measure, project.chapters]);

  useEffect(() => setTargetDraft(project.targetLength || '100000'), [project.id, project.targetLength]);
  const ja = project.lang === 'ja';
  const mode = getWritingMode(project);
  const unit = promptUnitLabels(mode, project.lang).chapter;
  const scale = bookScale(project);
  const p = bookProgress(project, totals);
  const { suggestedBatch } = p;
  const format = (n: number) => n.toLocaleString(ja ? 'ja-JP' : 'zh-CN');
  const percent = Math.floor(p.percent * 10) / 10;
  const targetValue = Number(targetDraft);
  const validTarget = /^\d+$/.test(targetDraft.trim()) && Number.isSafeInteger(targetValue) && targetValue >= 300;
  const adjust = onAdjustTarget && <div className="flex flex-wrap items-center gap-2">
    <button type="button" className="btn-ghost" aria-expanded={adjusting} onClick={() => setAdjusting(value => !value)}>{ja ? '目標を変更' : '调整目标'}</button>
    {adjusting && <form className="flex flex-wrap items-center gap-2" onSubmit={event => { event.preventDefault(); if (validTarget) { onAdjustTarget(targetValue); setAdjusting(false); } }}>
      <label className="flex items-center gap-1">{ja ? '全体字数' : '全书目标'}
        <input type="number" min={300} step={1} value={targetDraft} onChange={event => setTargetDraft(event.target.value)} className="w-28 rounded border border-paper-300 bg-white px-2 py-1" aria-label={ja ? '全体の目標文字数' : '全书目标字数'} />
      </label>
      <button type="submit" className="btn-primary" disabled={!validTarget}>{ja ? '適用' : '应用'}</button>
      <button type="button" className="btn-ghost" onClick={() => setAdjusting(false)}>{ja ? '取消' : '取消'}</button>
    </form>}
  </div>;
  if (scale.invalid) return <p role="alert">{ja ? '目標は300字以上の整数で指定してください。' : '全书目标字数须为不小于 300 的整数。'} {adjust}</p>;
  return <section className="rounded-xl border border-paper-300 bg-paper-50 p-3 text-xs text-stone-700 space-y-2 tabular-nums">
    <div className="flex flex-wrap justify-between gap-1">
      <strong>{ja ? '本文' : '已写'} {format(p.written)} / {format(p.target)} 字 {scale.fallback && (ja ? '（変更可）' : '（可调整）')}</strong>
      <span>{percent}%</span>
    </div>
    <progress className="block w-full h-1.5 accent-rose-600" aria-label={ja ? '本文の進捗' : '正文进度'} value={Math.min(100, p.percent)} max={100} />
    <p>{ja ? '完成稿' : '完稿'} {format(p.completed)} 字 · {ja ? '残り' : '剩余'} {format(p.remaining)} 字 · {ja ? `残り約${p.remainingUnits}${unit}` : `约剩 ${p.remainingUnits} ${unit}`}
      {p.excess > 0 && (ja ? ` · ${format(p.excess)}字超過` : ` · 超出 ${format(p.excess)} 字`)}</p>
    <p className="leading-relaxed">{p.reason}。{p.advice}</p>
    {p.band === 'payoff' && !!openThreads?.length && <p className="break-words">{ja ? '未回収の伏線：' : '待回收线索：'}{openThreads.slice(0, 12).map(t => t.title).join('、')}</p>}
    {suggestedBatch && onChooseBatch && <button type="button" className="btn-ghost" onClick={() => onChooseBatch(suggestedBatch)}>
      {ja ? `次回は${suggestedBatch}話にする` : `下批改为 ${suggestedBatch} 话`}
    </button>}
    {p.band === 'reached' && <div className="flex flex-wrap gap-2">
      {onContinue && <button type="button" className="btn-ghost" onClick={onContinue}>{mode === 'web' ? (ja ? '連載を続ける' : '继续连载') : (ja ? '執筆を続ける' : '继续写作')}</button>}
      {adjust}
      {onPlanEnding && <button type="button" className="btn-ghost" onClick={onPlanEnding}>{ja ? '終盤を構想' : '规划收束'}</button>}
    </div>}
  </section>;
}
