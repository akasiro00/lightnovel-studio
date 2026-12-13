import React, { useState } from 'react';
import type { Project, Volume } from '../types';
import { newVolume } from '../storage';
import { generateVolumeOutline } from '../generation';
import { planStory, titleNotice } from '../services/story-plan';
import { useAIActivity } from './AIActivity';
import { updateStoryOutline, updateVolumePlan, confirmAllOutlinesReviewed, confirmVolumeOutlinesReviewed, getStaleOutlineSummary } from '../planning';
import { useProjectSession } from '../store/ProjectStoreContext';
import { capturePlanningBase, savePlanningCandidate } from '../services/ai-candidate-helpers';
import CandidateBanner from './CandidateBanner';
import { promptConfigStore } from '../services/prompt-config-store';
import { composeGenrePlannerDirective } from '../utils/genre-presets';
import { getWritingMode, isWebFinaleUnlocked, unitLabels } from '../utils/writing-mode';
import ModuleModelPicker from './ModuleModelPicker';

interface Props { project: Project; onChange: (project: Project) => void; onNavigateCandidates?: () => void; }

export function StoryOutlinePanel({ project, onChange, onNavigateCandidates }: Props) {
  const activity = useAIActivity();
  const session = useProjectSession();
  const mode = getWritingMode(project);
  const labels = unitLabels(mode);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [candidateId, setCandidateId] = useState<string | undefined>(undefined);
  const [bookNotice, setBookNotice] = useState('');
  const generate = async () => {
    const release = activity.begin(undefined, undefined, undefined, 'plan');
    if (!release) return;
    setBusy(true); setError(''); setCandidateId(undefined);
    try {
      const baseHash = await capturePlanningBase(session, project);
      const plannerPrompt = composeGenrePlannerDirective(
        promptConfigStore.getRolePrompt(project.id, project.lang, 'planner'),
        project.genre,
        project.lang,
      );
      const next = await planStory(project, 'rewrite', plannerPrompt);
      setCandidateId(await savePlanningCandidate(session, next, 'story_outline', baseHash));
      setBookNotice(titleNotice(project, next));
    }
    catch (e) { setError(e instanceof Error ? e.message : `${labels.storyTitle}生成失败`); }
    finally { setBusy(false); release(); }
  };
  return <div className="h-full overflow-auto p-7 scrollbar-thin">
    <div className="max-w-3xl mx-auto">
      <div className="flex flex-wrap items-center justify-between gap-4 mb-3">
        <h2 className="text-lg font-semibold">{labels.storyTitle}</h2>
        <div className="flex items-center gap-2">
          <ModuleModelPicker moduleKey="planning" compact />
          <button className="btn-primary" disabled={busy} onClick={generate}>{busy ? '生成中…' : project.storyOutline ? `AI 重写${labels.storyTitle}` : `AI 生成${labels.storyTitle}`}</button>
        </div>
      </div>
      <p className="text-sm text-stone-500 mb-5">
        {mode === 'web'
          ? '指导持续连载的核心设定、开局抓人钩子、主角成长驱动力、阶段大篇构想与长线伏笔（不预设结局，随时可扩写）。'
          : '统领全书的主线、核心冲突、人物成长、关键转折与结局。可直接手填，也可交给 AI；编辑后自动保存。'}
      </p>
      {error && <p role="alert" className="text-sm text-rose-700 mb-4">{error}</p>}
      {candidateId && (
        <CandidateBanner
          key={candidateId}
          candidateId={candidateId}
          message={`${bookNotice}${labels.storyTitle}候选已生成，确认后将覆盖并标记旧${labels.volumeOutline}/${labels.chapterOutline}待复核。`}
          onAccepted={() => setCandidateId(undefined)}
          onNavigateCandidates={onNavigateCandidates}
          onDismiss={() => setCandidateId(undefined)}
          className="mb-4"
        />
      )}
      <label className="field-label" htmlFor="story-outline">{mode === 'web' ? 'Web 连载主线大纲' : '全书故事总纲'}</label>
      <textarea id="story-outline" className="field-input" rows={20} disabled={busy} value={project.storyOutline}
        onChange={e => onChange(updateStoryOutline(project, e.target.value))}
        placeholder={mode === 'web' ? '开局钩子从哪里切入？主角的长期升级目标与核心看点/爽点循环是什么？计划先写哪几个阶段大篇？' : '故事从哪里开始？主角追求什么？全书经历哪些阶段？核心矛盾如何升级与解决，最终走向什么结局？'} />
      <div className="mt-5 grid grid-cols-2 gap-4">
        <label className="text-sm text-stone-600">主题<input className="field-input mt-2" disabled={busy} value={project.theme} onChange={e => onChange({ ...project, theme: e.target.value })} /></label>
        <label className="text-sm text-stone-600">全书情感曲线<input className="field-input mt-2" disabled={busy} value={project.emotionCurve} onChange={e => onChange({ ...project, emotionCurve: e.target.value })} /></label>
      </div>
    </div>
  </div>;
}

export function VolumeOutlinePanel({ project, onChange, onNavigateCandidates }: Props) {
  const activity = useAIActivity();
  const session = useProjectSession();
  const mode = getWritingMode(project);
  const labels = unitLabels(mode);
  const finaleUnlocked = isWebFinaleUnlocked(project);
  const [selectedId, setSelectedId] = useState(project.volumes[0]?.id || '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [candidateId, setCandidateId] = useState<string | undefined>(undefined);
  const selected = project.volumes.find(v => v.id === selectedId) || project.volumes[0];
  const staleSummary = getStaleOutlineSummary(project);
  const update = (patch: Partial<Volume>) => {
    if (selected) onChange(updateVolumePlan(project, selected.id, patch));
  };
  const add = () => {
    const volume = { ...newVolume(project.volumes.length + 1), title: `第${project.volumes.length + 1}${labels.volume}` };
    onChange({ ...project, volumes: [...project.volumes, volume] });
    setSelectedId(volume.id); setError('');
  };
  const remove = () => {
    if (!selected) return;
    if (project.chapters.some(c => c.volumeId === selected.id)) { setError(`这一${labels.volume}已有${labels.chapter}，请先在${labels.chapterOutline}模块将${labels.chapter}移到其他${labels.volume}，再移除空${labels.volume}。`); return; }
    if (selected.outline.trim() && !window.confirm(`移除这一${labels.volume}及其${labels.volumeOutline}？`)) return;
    onChange({ ...project, volumes: project.volumes.filter(v => v.id !== selected.id).map((v, i) => ({ ...v, number: i + 1 })) });
    setSelectedId(''); setError('');
  };
  const generate = async () => {
    if (!selected) return;
    const release = activity.begin(undefined, { volumeId: selected.id }, undefined, 'plan');
    if (!release) return;
    setBusy(true); setError(''); setCandidateId(undefined);
    try {
      const plannerPrompt = composeGenrePlannerDirective(
        promptConfigStore.getRolePrompt(project.id, project.lang, 'planner'),
        project.genre,
        project.lang,
      );
      const base = await capturePlanningBase(session, project);
      const result = await generateVolumeOutline(project, selected, plannerPrompt);
      setCandidateId(await savePlanningCandidate(session, updateVolumePlan(project, selected.id, result), 'volume_outline', base, undefined, selected.id));
    }
    catch (e) { setError(e instanceof Error ? e.message : `${labels.volumeOutline}生成失败`); }
    finally { setBusy(false); release(); }
  };
  return <div className="flex h-full">
    <aside className="w-52 flex-shrink-0 border-r border-stone-200 p-3 overflow-auto bg-white">
      <div className="flex items-center justify-between mb-3"><h2 className="font-medium text-sm">{labels.volumeTitle}</h2><button className="btn-ghost text-xs" disabled={busy} onClick={add}>添加{labels.volume}</button></div>
      {staleSummary.hasStale && (
        <button className="w-full mb-3 text-xs px-2.5 py-1.5 rounded-lg bg-amber-50 border border-amber-200 text-amber-800 hover:bg-amber-100" disabled={busy} onClick={() => onChange(confirmAllOutlinesReviewed(project))}>
          全部标记已复核
        </button>
      )}
      {project.volumes.map(v => <button key={v.id} disabled={busy} onClick={() => { setSelectedId(v.id); setError(''); }}
        className={`w-full text-left rounded-lg p-3 mb-2 text-sm ${selected?.id === v.id ? 'bg-rose-50 text-rose-700' : 'hover:bg-stone-100'}`}>
        <span className="block font-medium">第{v.number}{labels.volume} · {v.title}</span>
        <span className="text-xs text-stone-400">{v.outlineStale ? `需复核${labels.storyTitle}` : v.outline.trim() ? `已有${labels.volumeOutline}` : '待规划'} · {v.targetChapterCount} {labels.chapter}</span>
      </button>)}
    </aside>
    <div className="flex-1 overflow-auto p-7">
      {selected ? <div className="max-w-3xl mx-auto">
        <div className="flex flex-wrap items-center justify-between gap-3 mb-3"><h2 className="text-lg font-semibold">第{selected.number}{labels.volume}{labels.volumeOutline}</h2>
          <div className="flex items-center gap-2">
            <ModuleModelPicker moduleKey="planning" compact />
            <button className="btn-primary" disabled={busy} onClick={generate}>{busy ? '生成中…' : selected.outline ? `AI 重写本${labels.volume}${labels.volumeOutline}` : `AI 生成本${labels.volume}${labels.volumeOutline}`}</button>
          </div>
        </div>
        <p className="text-sm text-stone-500 mb-4">
          {mode === 'web'
            ? '每篇聚焦一个阶段事件与看点循环，推动连载主线；话数可随时加长，未开启“完结篇”前不会收尾全书。'
            : '每卷有独立的冲突、起承转合与卷末收束，同时推进故事总纲。手填和 AI 可以混合使用，编辑后自动保存。'}
        </p>
        {mode === 'web' && (
          <label className="mb-4 inline-flex items-center gap-2 px-3 py-1.5 rounded-lg border border-stone-200 bg-white text-xs text-stone-700 cursor-pointer">
            <input
              type="checkbox"
              disabled={busy}
              checked={finaleUnlocked}
              onChange={e => onChange({ ...project, webSerial: { ...project.webSerial, finaleUnlocked: e.target.checked } })}
            />
            <span>开启完结篇（允许 AI 在最终篇收束全书大结局）</span>
          </label>
        )}
        {error && <p role="alert" className="text-sm text-rose-700 mb-3">{error}</p>}
        {candidateId && (
          <CandidateBanner
            key={candidateId}
            candidateId={candidateId}
            message={`第${selected.number}${labels.volume}${labels.volumeOutline}候选已生成：`}
            onAccepted={() => setCandidateId(undefined)}
            onNavigateCandidates={onNavigateCandidates}
            onDismiss={() => setCandidateId(undefined)}
            className="mb-4"
          />
        )}
        {selected.outlineStale && <div role="status" className="text-sm text-amber-800 bg-amber-50 p-3 mb-4 rounded-lg flex flex-wrap items-center gap-2">
          <span>{labels.storyTitle}已修改，请核对本{labels.volume}{labels.volumeOutline}，或用 AI 重写。已有{labels.chapterOutline}与正文会保留。</span>
          <button className="btn-ghost text-xs" disabled={busy} onClick={() => update({ outlineStale: false })}>已核对，{labels.volumeOutline}符合当前{labels.storyTitle}</button>
          <button className="btn-primary text-xs" disabled={busy} onClick={() => onChange(confirmVolumeOutlinesReviewed(project, selected.id, true))}>已核对，同时解除本{labels.volume}{labels.chapterOutline}待复核</button>
        </div>}
        <div className="grid grid-cols-2 gap-4 mb-4">
          <label className="text-sm">{labels.volume}名<input aria-label={`${labels.volume}名`} className="field-input mt-2" disabled={busy} value={selected.title} onChange={e => update({ title: e.target.value })} /></label>
          <label className="text-sm">{mode === 'web' ? '本篇预计话数（可延长）' : '本卷目标章节数'}<input aria-label={mode === 'web' ? '本篇预计话数' : '本卷目标章节数'} className="field-input mt-2" type="number" min={Math.max(1, project.chapters.filter(c => c.volumeId === selected.id).length)} max={500} disabled={busy} value={selected.targetChapterCount} onChange={e => {
            const count = Number(e.target.value), actual = project.chapters.filter(c => c.volumeId === selected.id).length;
            if (!Number.isInteger(count) || count < Math.max(1, actual) || count > 500) { setError(`${labels.chapter}数应为 ${Math.max(1, actual)}～500 的整数，不能少于本${labels.volume}已有${labels.chapter}；可先移动或整理。`); return; }
            setError(''); update({ targetChapterCount: count });
          }} /></label>
        </div>
        <label htmlFor="volume-outline" className="field-label">本{labels.volume}{labels.volumeOutline}</label>
        <textarea id="volume-outline" rows={16} className="field-input" disabled={busy} value={selected.outline} onChange={e => update({ outline: e.target.value })}
          placeholder={mode === 'web' ? '本篇切入点、阶段矛盾与爽点循环、主要转折、人物推进与引向下一篇的悬念……' : '本卷在全书中的任务、开局、核心矛盾、关键转折、人物关系变化、高潮、结局和下一卷的钩子……'} />
        <details className="mt-4 text-sm text-stone-500"><summary className="cursor-pointer">参考{labels.storyTitle}</summary><p className="whitespace-pre-wrap mt-2">{project.storyOutline || `尚未填写，可先去${labels.storyTitle}模块规划。`}</p></details>
        <button className="btn-ghost text-xs mt-5" disabled={busy} onClick={remove}>移除这一{labels.volume}</button>
      </div> : <div className="text-center mt-20 text-stone-500"><p className="mb-4">先添加一{labels.volume}，再手填或 AI 生成{labels.volumeOutline}。</p><button className="btn-primary" onClick={add}>添加第一{labels.volume}</button></div>}
    </div>
  </div>;
}
