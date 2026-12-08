import React, { useState } from 'react';
import type { Project, Volume } from '../types';
import { newVolume } from '../storage';
import { generateStoryOutline, generateVolumeOutline } from '../generation';
import { useAIActivity } from './AIActivity';
import { updateStoryOutline, updateVolumePlan, confirmAllOutlinesReviewed, confirmVolumeOutlinesReviewed, getStaleOutlineSummary } from '../planning';
import { useProjectSession } from '../store/ProjectStoreContext';
import { createProjectSnapshotCandidate } from '../services/ai-candidate-helpers';
import CandidateBanner from './CandidateBanner';

interface Props { project: Project; onChange: (project: Project) => void; onNavigateCandidates?: () => void; }

export function StoryOutlinePanel({ project, onChange, onNavigateCandidates }: Props) {
  const activity = useAIActivity();
  const session = useProjectSession();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [candidateId, setCandidateId] = useState<string | undefined>(undefined);
  const generate = async () => {
    const release = activity.begin();
    if (!release) return;
    setBusy(true); setError(''); setCandidateId(undefined);
    try {
      const next = updateStoryOutline(project, await generateStoryOutline(project));
      setCandidateId(await createProjectSnapshotCandidate(session, next, 'story_outline', project.id));
    }
    catch (e) { setError(e instanceof Error ? e.message : '总纲生成失败'); }
    finally { setBusy(false); release(); }
  };
  return <div className="h-full overflow-auto p-7 scrollbar-thin">
    <div className="max-w-3xl mx-auto">
      <div className="flex items-center justify-between gap-4 mb-3">
        <h2 className="text-lg font-semibold">故事总纲</h2>
        <button className="btn-primary" disabled={busy} onClick={generate}>{busy ? '生成中…' : project.storyOutline ? 'AI 重写总纲' : 'AI 生成总纲'}</button>
      </div>
      <p className="text-sm text-stone-500 mb-5">统领全书的主线、核心冲突、人物成长、关键转折与结局。可直接手填，也可交给 AI；编辑后自动保存。</p>
      {error && <p role="alert" className="text-sm text-rose-700 mb-4">{error}</p>}
      {candidateId && (
        <CandidateBanner
          key={candidateId}
          candidateId={candidateId}
          message="故事总纲候选已生成，确认后将覆盖总纲并标记旧卷纲/章纲待复核："
          onAccepted={() => setCandidateId(undefined)}
          onNavigateCandidates={onNavigateCandidates}
          onDismiss={() => setCandidateId(undefined)}
          className="mb-4"
        />
      )}
      <label className="field-label" htmlFor="story-outline">全书故事总纲</label>
      <textarea id="story-outline" className="field-input" rows={20} disabled={busy} value={project.storyOutline}
        onChange={e => onChange(updateStoryOutline(project, e.target.value))}
        placeholder="故事从哪里开始？主角追求什么？全书经历哪些阶段？核心矛盾如何升级与解决，最终走向什么结局？" />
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
    const volume = newVolume(project.volumes.length + 1);
    onChange({ ...project, volumes: [...project.volumes, volume] });
    setSelectedId(volume.id); setError('');
  };
  const remove = () => {
    if (!selected) return;
    if (project.chapters.some(c => c.volumeId === selected.id)) { setError('这一卷已有章节，请先在章纲模块将章节移到其他卷，再移除空卷。'); return; }
    if (selected.outline.trim() && !window.confirm('移除这一卷及其卷纲？')) return;
    onChange({ ...project, volumes: project.volumes.filter(v => v.id !== selected.id).map((v, i) => ({ ...v, number: i + 1 })) });
    setSelectedId(''); setError('');
  };
  const generate = async () => {
    if (!selected) return;
    const release = activity.begin();
    if (!release) return;
    setBusy(true); setError(''); setCandidateId(undefined);
    try {
      const result = await generateVolumeOutline(project, selected);
      setCandidateId(await createProjectSnapshotCandidate(session, updateVolumePlan(project, selected.id, result), 'volume_outline', selected.id));
    }
    catch (e) { setError(e instanceof Error ? e.message : '卷纲生成失败'); }
    finally { setBusy(false); release(); }
  };
  return <div className="flex h-full">
    <aside className="w-52 flex-shrink-0 border-r border-stone-200 p-3 overflow-auto bg-white">
      <div className="flex items-center justify-between mb-3"><h2 className="font-medium text-sm">分卷与卷纲</h2><button className="btn-ghost text-xs" disabled={busy} onClick={add}>添加卷</button></div>
      {staleSummary.hasStale && (
        <button className="w-full mb-3 text-xs px-2.5 py-1.5 rounded-lg bg-amber-50 border border-amber-200 text-amber-800 hover:bg-amber-100" disabled={busy} onClick={() => onChange(confirmAllOutlinesReviewed(project))}>
          全部标记已复核
        </button>
      )}
      {project.volumes.map(v => <button key={v.id} disabled={busy} onClick={() => { setSelectedId(v.id); setError(''); }}
        className={`w-full text-left rounded-lg p-3 mb-2 text-sm ${selected?.id === v.id ? 'bg-rose-50 text-rose-700' : 'hover:bg-stone-100'}`}>
        <span className="block font-medium">第{v.number}卷 · {v.title}</span>
        <span className="text-xs text-stone-400">{v.outlineStale ? '需复核总纲' : v.outline.trim() ? '已有卷纲' : '待规划'} · {v.targetChapterCount} 章</span>
      </button>)}
    </aside>
    <div className="flex-1 overflow-auto p-7">
      {selected ? <div className="max-w-3xl mx-auto">
        <div className="flex items-center justify-between gap-3 mb-3"><h2 className="text-lg font-semibold">第{selected.number}卷卷纲</h2>
          <button className="btn-primary" disabled={busy} onClick={generate}>{busy ? '生成中…' : selected.outline ? 'AI 重写本卷卷纲' : 'AI 生成本卷卷纲'}</button></div>
        <p className="text-sm text-stone-500 mb-5">每卷有独立的冲突、起承转合与卷末收束，同时推进故事总纲。手填和 AI 可以混合使用，编辑后自动保存。</p>
        {error && <p role="alert" className="text-sm text-rose-700 mb-3">{error}</p>}
        {candidateId && (
          <CandidateBanner
            key={candidateId}
            candidateId={candidateId}
            message={`第${selected.number}卷卷纲候选已生成：`}
            onAccepted={() => setCandidateId(undefined)}
            onNavigateCandidates={onNavigateCandidates}
            onDismiss={() => setCandidateId(undefined)}
            className="mb-4"
          />
        )}
        {selected.outlineStale && <div role="status" className="text-sm text-amber-800 bg-amber-50 p-3 mb-4 rounded-lg flex flex-wrap items-center gap-2">
          <span>故事总纲已修改，请核对本卷卷纲，或用 AI 重写。已有章纲与正文会保留。</span>
          <button className="btn-ghost text-xs" disabled={busy} onClick={() => update({ outlineStale: false })}>已核对，卷纲符合当前总纲</button>
          <button className="btn-primary text-xs" disabled={busy} onClick={() => onChange(confirmVolumeOutlinesReviewed(project, selected.id, true))}>已核对，同时解除本卷章纲待复核</button>
        </div>}
        <div className="grid grid-cols-2 gap-4 mb-4">
          <label className="text-sm">卷名<input aria-label="卷名" className="field-input mt-2" disabled={busy} value={selected.title} onChange={e => update({ title: e.target.value })} /></label>
          <label className="text-sm">本卷目标章节数<input aria-label="本卷目标章节数" className="field-input mt-2" type="number" min={Math.max(1, project.chapters.filter(c => c.volumeId === selected.id).length)} max={500} disabled={busy} value={selected.targetChapterCount} onChange={e => {
            const count = Number(e.target.value), actual = project.chapters.filter(c => c.volumeId === selected.id).length;
            if (!Number.isInteger(count) || count < Math.max(1, actual) || count > 500) { setError(`章节数应为 ${Math.max(1, actual)}～500 的整数，不能少于本卷已有章节；可先移动或整理章节。`); return; }
            setError(''); update({ targetChapterCount: count });
          }} /></label>
        </div>
        <label htmlFor="volume-outline" className="field-label">本卷卷纲</label>
        <textarea id="volume-outline" rows={16} className="field-input" disabled={busy} value={selected.outline} onChange={e => update({ outline: e.target.value })}
          placeholder="本卷在全书中的任务、开局、核心矛盾、关键转折、人物关系变化、高潮、结局和下一卷的钩子……" />
        <details className="mt-4 text-sm text-stone-500"><summary className="cursor-pointer">参考故事总纲</summary><p className="whitespace-pre-wrap mt-2">{project.storyOutline || '尚未填写，可先去故事总纲模块规划。'}</p></details>
        <button className="btn-ghost text-xs mt-5" disabled={busy} onClick={remove}>移除这一卷</button>
      </div> : <div className="text-center mt-20 text-stone-500"><p className="mb-4">先添加一卷，再手填或 AI 生成卷纲。</p><button className="btn-primary" onClick={add}>添加第一卷</button></div>}
    </div>
  </div>;
}
