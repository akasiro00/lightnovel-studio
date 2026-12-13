import React, { useMemo, useState } from 'react';
import { ArrowRight, Check, ChevronDown, ChevronUp, PenLine, Save, X } from 'lucide-react';
import RollingControls, { usePendingCandidates } from './RollingControls';
import { hasConfiguredLLM } from '../llm';
import { allowsCollaboration } from '../services/collaboration';
import { editEpisodePlan, episodePreview, reviewEpisodePlan } from '../services/rolling-planner';
import { useProjectSession } from '../store/ProjectStoreContext';
import type { Chapter, Project, SaveStatus, Volume } from '../types';
import type { AICandidate } from '../v2-types';
import { deriveNextStep } from '../utils/workshop-guide';
import { useAIActivity } from './AIActivity';

interface PlanEdit {
  shown: AICandidate;
  chapters: Chapter[];
}

function EpisodePlanEditor({ edit, text, onClose }: {
  edit: PlanEdit; text: (zh: string, jp: string) => string; onClose: () => void;
}) {
  const session = useProjectSession();
  const [draft, setDraft] = useState(edit.chapters);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const change = (id: string, field: 'title' | 'summary', value: string) => {
    setDraft(rows => rows.map(row => row.id === id ? { ...row, [field]: value } : row));
  };
  const save = async () => {
    const { shown } = edit;
    if (saving || !shown.targetId) return;
    setSaving(true);
    setError('');
    try {
      await editEpisodePlan(session, shown.projectId, shown.targetId, shown, draft);
      onClose();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : text('保存失败，请重新核对', '保存できませんでした。もう一度確認してください'));
    } finally { setSaving(false); }
  };
  const field = 'w-full rounded border border-paper-300 bg-white px-2 py-1.5 text-sm text-stone-800';
  return <dialog ref={node => { if (node && !node.open) node.showModal(); }} aria-labelledby="episode-edit-heading"
    onCancel={e => { e.preventDefault(); if (!saving) onClose(); }}
    className="m-auto w-full max-w-xl rounded-lg bg-paper-50 text-stone-700 shadow-lg backdrop:bg-black/30">
    <div className="flex max-h-[85dvh] flex-col">
      <h3 id="episode-edit-heading" className="border-b border-paper-300 px-4 py-3 text-sm font-semibold">{text('调整话纲', '構成案を編集')}</h3>
      <div className="min-h-0 space-y-4 overflow-y-auto p-4">
        {draft.map(c => <fieldset key={c.id} disabled={saving} className="min-w-0 space-y-2">
          <legend className="font-semibold text-rose-700">{text(`第 ${c.number} 话`, `第${c.number}話`)}</legend>
          <label className="block space-y-1">{text('标题', 'タイトル')}
            <input className={field} value={c.title} onChange={e => change(c.id, 'title', e.target.value)} required />
          </label>
          <label className="block space-y-1">{text('梗概', 'あらすじ')}
            <textarea rows={3} className={field} value={c.summary} onChange={e => change(c.id, 'summary', e.target.value)} required />
          </label>
        </fieldset>)}
      </div>
      <div className="flex flex-wrap items-center justify-end gap-2 border-t border-paper-300 px-4 py-3">
        {error && <p role="alert" className="w-full break-words text-rose-700">{error}</p>}
        <button type="button" className="btn-ghost text-xs" disabled={saving} onClick={onClose}>{text('取消', 'キャンセル')}</button>
        <button type="button" className="btn-primary text-xs disabled:opacity-50" disabled={saving || draft.some(c => !c.title.trim() || !c.summary.trim())} onClick={save}>
          <Save size={14}/>{text('保存候选', '候補を保存')}</button>
      </div>
    </div>
  </dialog>;
}

interface Props {
  project: Project;
  chapter: Chapter;
  saveStatus: SaveStatus;
  disabled: boolean;
  onOpen: (chapter: Chapter) => void;
  onAdd: (volume: Volume) => void;
  onChange: (project: Project) => void;
  onNavigate: (view: string, candidateId?: string) => void;
}

export default function SerialNextStep({ project, chapter, saveStatus, disabled, onOpen, onAdd, onNavigate, onChange }: Props) {
  const session = useProjectSession();
  const activity = useAIActivity();
  const pending = usePendingCandidates(project.id);
  const [reviewing, setReviewing] = useState(false);
  const [edit, setEdit] = useState<PlanEdit>();
  const [retry, setRetry] = useState<{ chapterId?: string }>();
  const [collapsed, setCollapsed] = useState(false);
  const [notice, setNotice] = useState('');
  const ja = project.lang === 'ja';
  const text = (zh: string, jp: string) => ja ? jp : zh;
  const step = deriveNextStep({ project, chapterId: chapter.id, saveStatus, pending });
  const plan = step.kind === 'review' && step.task === 'outlines' ? pending?.find(c => c.id === step.candidateId) : undefined;
  const added = useMemo(() => plan?.targetId ? episodePreview(project, plan.targetId, plan) : undefined, [project, plan]);
  if (step.kind === 'none') return null;
  const blocked = disabled || activity.busy || reviewing;
  const manualBlocked = disabled || reviewing || (activity.busy && !activity.jobState.active);
  const finish = (chapterId?: string) => {
    const current = session.getCurrent();
    if (current?.id !== project.id) return;
    if (chapterId) {
      const target = current.chapters.find(c => c.id === chapterId);
      if (!target) throw new Error(text('未找到新增话，请重新读取', '新しい話を再読み込みしてください'));
      onOpen(target);
    }
    setRetry(undefined);
    setNotice('');
  };
  const review = async (decision: 'accept' | 'reject') => {
    if (blocked || !plan?.targetId) return;
    if (decision === 'reject' && !window.confirm(text('放弃本批待审话纲？已写正文不变。', '今回の構成案を破棄しますか？本文は変わりません。'))) return;
    setReviewing(true);
    setNotice('');
    try {
      const result = await reviewEpisodePlan(session, project.id, plan.targetId, plan, decision);
      setRetry(result);
      if (!result.reloadFailed) finish(result.chapterId);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : text('审核失败', '確認できませんでした'));
    } finally { setReviewing(false); }
  };
  const reopen = async () => {
    if (blocked || !retry) return;
    setReviewing(true);
    try {
      await session.runExclusive(async () => {
        if (session.getCurrent()?.id !== project.id) throw new Error(text('作品已切换', '作品が変わりました'));
        await session.saveNow();
        await session.reload();
      });
      finish(retry.chapterId);
    } catch { setNotice(text('读取失败，请重试', '再読み込みしてください')); }
    finally { setReviewing(false); }
  };
  const action = (label: string, run: () => void, icon = <ArrowRight size={13} />, primary = true, locked = blocked) => (
    <button type="button" disabled={locked} onClick={run}
      className={`${primary ? 'btn-primary' : 'btn-ghost'} inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs disabled:opacity-50`}>
      {icon}{label}
    </button>
  );
  const manual = (volume: Volume, primary: boolean) => action(
    text(`自行写第 ${project.chapters.length + 1} 话`, `第${project.chapters.length + 1}話を自分で書く`),
    () => onAdd(volume), <PenLine size={13} />, primary, manualBlocked);

  const controls = () => {
    if (step.kind === 'retry') return action(text('重试保存', '保存を再試行'), () => void session.saveNow().catch(session.onError));
    if (step.kind === 'wait' || !pending) return <span className="text-stone-500">{step.kind === 'wait' ? text('保存中…', '保存中…') : text('检查待审…', '確認中…')}</span>;
    if (step.kind === 'invalid') return action(text('核对篇序和话号', '編と話数を確認'), () => onNavigate('plot'));
    if (step.kind === 'review') {
      const full = () => onNavigate('candidates', step.candidateId);
      if (step.task === 'draft') return action(text('查看待审正文', '本文候補を確認'), full);
      const first = added?.[0];
      const range = first && added.length > 1 ? `${first.number}～${added.at(-1)?.number}` : first?.number;
      const line = (c: Chapter) => <p key={c.id} className="break-all leading-5"><strong>{c.number} · {c.title}</strong>　{c.summary}</p>;
      return <>
        {first && added ? <>
          <div className="w-full min-w-0">
            <strong className="text-stone-800">{text(`第 ${range} 话话纲待确认 · 新增 ${added.length} 话`, `第${range}話の構成案 · ${added.length}話追加`)}</strong>
            <div className="max-h-24 overflow-auto">{line(first)}
              {added.length > 1 && <details><summary className="cursor-pointer text-rose-700">{text(`其余 ${added.length - 1} 话`, `残り${added.length - 1}話`)}</summary>{added.slice(1).map(line)}</details>}
            </div>
          </div>
          {allowsCollaboration(project, 'plan') && action(text(`确认话纲并打开第 ${first.number} 话`, `構成を確定して第${first.number}話を開く`), () => void review('accept'), <Check size={14}/>)}
          {allowsCollaboration(project, 'plan') && plan && action(text('调整话纲', '構成案を編集'), () => { setNotice(''); setEdit({ shown: plan, chapters: added }); }, <PenLine size={13}/>, false)}
        </> : <span>{text('请核对整份候选的变动', '候補全体の変更を確認してください')}</span>}
        {action(text('完整审核', '詳細を確認'), full, <ArrowRight size={13}/>, !first)}
        {action(text('放弃本批', '今回の案を破棄'), () => void review('reject'), <X size={13}/>, false)}
      </>;
    }
    if (step.kind === 'open') {
      const { number, content } = step.chapter;
      const verb = content.trim() ? '继续编辑' : number < chapter.number ? '补写' : '打开';
      return action(text(`${verb}第 ${number} 话`, `第${number}話を${content.trim() ? '編集' : '開く'}`), () => onOpen(step.chapter), undefined, true, manualBlocked);
    }
    if (step.kind === 'repair') {
      const labels = { story: text('补全连载主线', 'メインプロットを作成'), volumes: text('复核篇纲', '編の構成を確認'), plot: text('补全或复核话纲', '話の構成を確認') };
      const fallback = step.manual;
      return <>
        {action(step.full ? text('本篇已满，开启下一篇', '次の編を作成') : labels[step.step], () => onNavigate(step.step))}
        {fallback?.chapter && action(text(`自行写第 ${fallback.chapter.number} 话`, `第${fallback.chapter.number}話を自分で書く`), () => onOpen(fallback.chapter), <PenLine size={13} />, false, manualBlocked)}
        {fallback?.volume && manual(fallback.volume, false)}
      </>;
    }
    if (step.kind === 'manual') {
      return manual(step.volume, true);
    }
    return <>
      <RollingControls project={project} volume={step.volume} onChange={onChange} early={step.early} disabled={manualBlocked} onSettings={() => onNavigate('settings')} />
      {manual(step.volume, !hasConfiguredLLM())}
    </>;
  };
  const complete = chapter.status === 'complete';
  return <section aria-label={text('下一步', '次のステップ')} className="flex min-h-11 shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-b border-paper-300 bg-paper-50 px-4 py-1.5 text-xs text-stone-600">
    <button type="button" onClick={() => setCollapsed(!collapsed)} aria-expanded={!collapsed} className="inline-flex items-center gap-1 py-1 font-medium text-stone-800">
      {collapsed ? <ChevronDown size={14} /> : <ChevronUp size={14} />}{text('下一步', '次のステップ')}
    </button>
    {!collapsed && <>
      <span>{text(`第 ${chapter.number} 话`, `第${chapter.number}話`)}{step.kind === 'retry' ? text('未保存', '・未保存')
        : step.kind === 'wait' ? '' : complete ? text('已完稿', '・完成') : text('草稿', '・下書き')}</span>
      <div className="flex min-h-8 min-w-0 flex-wrap items-center gap-2">{!retry && controls()}</div>
      {!retry && notice && <span role="status" className="break-words text-rose-700">{notice}</span>}
    </>}
    {edit && <EpisodePlanEditor edit={edit} text={text} onClose={() => setEdit(undefined)} />}
    {retry && <dialog ref={node => { if (node && !node.open) node.showModal(); }} onCancel={e => e.preventDefault()} className="m-auto space-y-3 rounded-lg bg-paper-50 p-5 text-sm backdrop:bg-black/30">
      <p>{text('审核已保存，请重新读取作品。', '確認を保存しました。作品を再読み込みしてください。')}</p>
      {notice && <p role="alert">{notice}</p>}
      {action(text('重新打开', '再読み込み'), () => void reopen())}
    </dialog>}
  </section>;
}
