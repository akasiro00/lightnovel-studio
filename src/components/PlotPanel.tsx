import React, { useState, useId } from 'react';
import { Chapter, Scene, Project } from '../types';
import { newChapter, newScene } from '../storage';
import { Plus, Trash2, BookOpen, Map, ChevronDown, ChevronRight } from 'lucide-react';
import { generateVolumeChapterOutlines, generateSingleChapterOutline } from '../generation';
import { mergeVolumeOutlines, orderChapters, volumeOutlineSlots, confirmVolumeOutlinesReviewed } from '../planning';
import { useAIActivity } from './AIActivity';
import { useProjectSession } from '../store/ProjectStoreContext';
import { createProjectSnapshotCandidate } from '../services/ai-candidate-helpers';
import CandidateBanner from './CandidateBanner';
import { contextBuilder } from '../services/context-builder';
import { taskRunner } from '../services/task-runner';

interface Props { project: Project; onChange: (p: Project) => void; onNavigateCandidates?: () => void; }

function Field({ label, value, onChange, placeholder, rows = 2 }: {
  label: string; value: string; onChange: (v: string) => void; placeholder?: string; rows?: number;
}) {
  const id = useId();
  return (
    <div className="mb-3">
      <label htmlFor={id} className="block text-xs font-medium text-stone-500 mb-1">{label}</label>
      {rows === 1 ? (
        <input id={id} value={value} onChange={e => onChange(e.target.value)} placeholder={placeholder}
          className="w-full px-3 py-1.5 rounded-lg border border-stone-200 text-sm text-stone-800 bg-white focus:outline-none focus:ring-1 focus:ring-rose-300 placeholder-stone-300" />
      ) : (
        <textarea id={id} rows={rows} value={value} onChange={e => onChange(e.target.value)} placeholder={placeholder}
          className="w-full px-3 py-1.5 rounded-lg border border-stone-200 text-sm text-stone-800 bg-white resize-none focus:outline-none focus:ring-1 focus:ring-rose-300 placeholder-stone-300" />
      )}
    </div>
  );
}

export default function PlotPanel({ project, onChange, onNavigateCandidates }: Props) {
  const activity = useAIActivity();
  const session = useProjectSession();
  const [selectedChapterId, setSelectedChapterId] = useState<string | null>(project.chapters[0]?.id ?? null);
  const [selectedSceneId, setSelectedSceneId] = useState<string | null>(null);
  const [expandedChapters, setExpandedChapters] = useState<Set<string>>(new Set());
  const [volumeId, setVolumeId] = useState(project.volumes[0]?.id || '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [candidateId, setCandidateId] = useState<string | undefined>(undefined);
  const [sceneDisclosure, setSceneDisclosure] = useState<'pov_only' | 'pov_plus_tagged' | 'omniscient'>('pov_plus_tagged');
  const volume = project.volumes.find(v => v.id === volumeId) || project.volumes[0];
  const volumeChapters = project.chapters.filter(c => c.volumeId === volume?.id);
  const staleVolumeChapterCount = volumeChapters.filter(c => c.outlineStale).length;

  const selectedChapter = project.chapters.find(c => c.id === selectedChapterId);
  const selectedScene = selectedChapter?.scenes.find(s => s.id === selectedSceneId);

  const addChapter = () => {
    if (!volume) return;
    const ch = newChapter(project.chapters.length + 1, volume.id);
    const updated = { ...project, chapters: [...project.chapters, ch] };
    onChange({ ...updated, chapters: orderChapters(updated) });
    setSelectedChapterId(ch.id);
    setSelectedSceneId(null);
  };

  const deleteChapter = (id: string) => {
    if (!window.confirm('删除这一章及其章纲、正文和场景？')) return;
    const chapters = project.chapters.filter(c => c.id !== id).map((c, i) => ({ ...c, number: i + 1 }));
    onChange({ ...project, chapters });
    setSelectedChapterId(chapters.find(c => c.volumeId === volume?.id)?.id ?? null);
    setSelectedSceneId(null);
  };

  const updateChapter = (patch: Partial<Chapter>) => {
    if (!selectedChapter) return;
    if (patch.volumeId && patch.volumeId !== selectedChapter.volumeId) patch.outlineStale = true;
    else if (patch.summary !== undefined) patch.outlineStale = false;
    const chapters = project.chapters.map(c => c.id === selectedChapter.id ? { ...c, ...patch } : c);
    onChange({ ...project, chapters: orderChapters({ ...project, chapters }) });
  };

  const generate = async (rewriteChapterId?: string) => {
    if (!volume) return;
    const release = activity.begin();
    if (!release) return;
    setBusy(true); setError(''); setNotice(''); setCandidateId(undefined);
    let working = project;
    try {
      const save = (outlines: { number: number; title: string; summary: string }[]) => {
        working = mergeVolumeOutlines(working, volume.id, outlines);
      };
      if (rewriteChapterId === 'all') {
        const reviewed = { ...project, chapters: project.chapters.map(c => c.volumeId === volume.id ? { ...c, outlineStale: false } : c) };
        working = reviewed;
        await generateVolumeChapterOutlines(reviewed, volume, save, []);
      } else if (rewriteChapterId) {
        const localNumber = volumeChapters.findIndex(c => c.id === rewriteChapterId) + 1;
        const target = { ...volume, targetChapterCount: Math.max(volume.targetChapterCount, volumeChapters.length) };
        save([await generateSingleChapterOutline(project, target, localNumber)]);
      } else {
        await generateVolumeChapterOutlines(project, volume, save, volumeOutlineSlots(project, volume.id));
      }
      const id = await createProjectSnapshotCandidate(session, working, rewriteChapterId ? 'chapter_outline_rewrite' : 'chapter_outlines', rewriteChapterId && rewriteChapterId !== 'all' ? rewriteChapterId : volume.id);
      setCandidateId(id);
      setNotice('章纲候选已保存：');
      if (!selectedChapterId) setSelectedChapterId(working.chapters.find(c => c.volumeId === volume.id)?.id || null);
    } catch (e) { setError(e instanceof Error ? e.message : '章纲生成失败，已保留完成的批次'); }
    finally { setBusy(false); release(); }
  };

  const addScene = () => {
    if (!selectedChapter) return;
    const s = newScene();
    updateChapter({ scenes: [...selectedChapter.scenes, s] });
    setSelectedSceneId(s.id);
  };

  const deleteScene = (id: string) => {
    if (!selectedChapter) return;
    updateChapter({ scenes: selectedChapter.scenes.filter(s => s.id !== id) });
    setSelectedSceneId(null);
  };

  const updateScene = (patch: Partial<Scene>) => {
    if (!selectedChapter || !selectedScene) return;
    const scenes = selectedChapter.scenes.map(s => s.id === selectedScene.id ? { ...s, ...patch } : s);
    updateChapter({ scenes });
  };

  const toggleChapter = (id: string) => {
    const next = new Set(expandedChapters);
    if (next.has(id)) next.delete(id); else next.add(id);
    setExpandedChapters(next);
  };

  const planSelectedScene = async () => {
    if (!selectedScene || !selectedChapter) return;
    const release = activity.begin();
    if (!release) return;
    setBusy(true); setError(''); setNotice(''); setCandidateId(undefined);
    try {
      await session.saveNow();
      const context = await contextBuilder.buildContext({
        projectId: project.id,
        taskType: 'scene_plan',
        chapterId: selectedChapter.id,
        sceneId: selectedScene.id,
        povEntityId: selectedScene.povEntityId,
        participantEntityIds: selectedScene.participantEntityIds ?? [],
        locationEntityId: selectedScene.locationEntityId,
        storyTime: selectedScene.timelineId !== undefined && selectedScene.storyOrder !== undefined
          ? { timelineId: selectedScene.timelineId, order: selectedScene.storyOrder, label: selectedScene.time || undefined }
          : undefined,
        userInstruction: [selectedScene.objective, selectedScene.events].filter(Boolean).join('；') || '规划当前场景',
        tokenBudget: 6000,
        reserveForOutput: 2048,
        disclosure: sceneDisclosure,
      });
      if (context.budgetExceeded) throw new Error('硬约束已超过上下文预算，请缩小场景范围');
      const run = await taskRunner.run('scene_plan', { context }, { projectId: project.id, signal: release.signal }, { targetType: 'scene', targetId: selectedScene.id });
      setCandidateId(run.candidateId);
      setNotice('场景规划候选已保存：');
    } catch (cause) {
      if (!release.signal.aborted) setError(cause instanceof Error ? cause.message : '场景规划失败');
    } finally { setBusy(false); release(); }
  };

  return (
    <div className="flex h-full" style={{ position: 'relative' }}>
      <fieldset disabled={busy} className="flex w-full min-w-0 h-full border-0 p-0 m-0">
      {/* 章节/场景树 */}
      <div className="w-52 flex-shrstone-0 border-r border-stone-200 bg-stone-50 flex flex-col">
        <div className="p-3 border-b border-stone-200 flex items-center justify-between">
          <span className="text-xs text-stone-500 font-medium flex items-center gap-1"><BookOpen size={12}/>章节与章纲</span>
          <button aria-label="添加章节" disabled={!volume} onClick={addChapter} className="p-1 rounded-lg text-rose-600"><Plus size={14} /></button>
        </div>
        <div className="p-3 border-b border-stone-200">
          <label className="text-xs text-stone-500" htmlFor="chapter-volume">当前卷</label>
          <select id="chapter-volume" className="field-input mt-1" value={volume?.id || ''} onChange={e => {
            setVolumeId(e.target.value); setSelectedSceneId(null); setError('');
            setSelectedChapterId(project.chapters.find(c => c.volumeId === e.target.value)?.id || null);
          }}>
            {!project.volumes.length && <option value="">请先创建分卷</option>}
            {project.volumes.map(v => <option key={v.id} value={v.id}>第{v.number}卷 · {v.title}{v.outlineStale ? '（待复核）' : ''}</option>)}
          </select>
          <button className="btn-primary text-xs mt-3 w-full" disabled={!volume} onClick={() => generate()}>AI 补全本卷章纲</button>
          {!!volumeChapters.length && <button className="btn-ghost text-xs mt-2 w-full" onClick={() => generate('all')}>AI 重写本卷全部章纲</button>}
          <p className="text-xs text-stone-400 mt-2">保留已有章纲，每批最多 10 章。</p>
        </div>
        <div className="flex-1 overflow-y-auto scrollbar-thin p-2">
          {volumeChapters.length === 0 && <p className="text-xs text-stone-400 text-center mt-6">本卷暂无章节，可手动添加或 AI 生成</p>}
          {volumeChapters.map(ch => (
            <div key={ch.id}>
              <div
                className={`flex items-center gap-1 px-2 py-1.5 rounded-lg cursor-pointer mb-0.5 group ${
                  selectedChapterId === ch.id && !selectedSceneId ? 'bg-rose-100 text-rose-700' : 'hover:bg-stone-100 text-stone-700'
                }`}
                onClick={() => { setSelectedChapterId(ch.id); setSelectedSceneId(null); toggleChapter(ch.id); }}
              >
                <span className="text-stone-400" onClick={e => { e.stopPropagation(); toggleChapter(ch.id); }}>
                  {expandedChapters.has(ch.id) ? <ChevronDown size={12}/> : <ChevronRight size={12}/>}
                </span>
                <BookOpen size={12} className="flex-shrstone-0" />
                <span className="text-xs flex-1 truncate">第{ch.number}章 {ch.title}</span>
                {ch.outlineStale && <span className="text-[10px] px-1 py-0.5 rounded bg-amber-100 text-amber-800 shrink-0">待复核</span>}
              </div>
              {expandedChapters.has(ch.id) && ch.scenes.map(s => (
                <div
                  key={s.id}
                  onClick={() => { setSelectedChapterId(ch.id); setSelectedSceneId(s.id); }}
                  className={`ml-5 flex items-center gap-1 px-2 py-1 rounded-lg cursor-pointer mb-0.5 text-xs ${
                    selectedSceneId === s.id ? 'bg-slate-100 text-slate-700' : 'hover:bg-stone-100 text-stone-500'
                  }`}
                >
                  <Map size={11} />
                  <span className="truncate">{s.title}</span>
                </div>
              ))}
            </div>
          ))}
        </div>

        {/* 伏线总表 */}
        <div className="p-3 border-t border-stone-200">
          <p className="text-xs font-medium text-stone-400 mb-1">伏线总表</p>
          <textarea
            value={project.foreshadowing}
            onChange={e => onChange({ ...project, foreshadowing: e.target.value })}
            rows={4}
            placeholder={"伏线1：第1章埋→第3章回收\n伏线2："}
            className="w-full px-2 py-1.5 rounded-lg border border-stone-200 text-xs text-stone-700 bg-white resize-none focus:outline-none focus:ring-1 focus:ring-rose-300 placeholder-stone-300"
          />
        </div>
      </div>

      {/* 右侧详情 */}
      <div className="flex-1 flex flex-col overflow-hidden">
        {error && <p role="alert" className="p-4 text-sm text-rose-700 bg-rose-50">{error}</p>}
        {(notice || candidateId) && <div className="p-3 bg-white border-b border-stone-100"><CandidateBanner key={candidateId ?? notice} candidateId={candidateId} message={notice} onAccepted={() => { setCandidateId(undefined); setNotice(''); }} onNavigateCandidates={onNavigateCandidates} onDismiss={() => { setCandidateId(undefined); setNotice(''); }} /></div>}
        {volume && (volume.outlineStale || staleVolumeChapterCount > 0) && (
          <div role="status" className="px-4 py-2.5 bg-amber-50 border-b border-amber-200 flex flex-wrap items-center justify-between gap-2 text-xs text-amber-900">
            <span>本卷{volume.outlineStale ? '卷纲及 ' : ''}{staleVolumeChapterCount} 个章纲处于待复核状态（上层规划曾有修改）。</span>
            <button className="btn-primary text-xs" onClick={() => { onChange(confirmVolumeOutlinesReviewed(project, volume.id, true)); setError(''); }}>一键确认本卷规划已复核</button>
          </div>
        )}
        {selectedScene && selectedChapter ? (
          /* 场景编辑 */
          <div className="flex-1 overflow-y-auto scrollbar-thin p-6">
            <div className="flex items-center justify-between mb-4">
              <h2 className="text-base font-medium text-stone-800 flex items-center gap-2">
                <Map size={16} className="text-slate-500" />
                场景详情
              </h2>
              <div className="flex items-center gap-2"><button className="btn-primary text-xs" disabled={busy} onClick={() => void planSelectedScene()}>AI 规划场景</button><button onClick={() => deleteScene(selectedScene.id)} className="text-stone-300 hover:text-red-400 transition-colors"><Trash2 size={14} /></button></div>
            </div>
            <Field label="场景标题" value={selectedScene.title} onChange={v => updateScene({ title: v })} rows={1} placeholder="场景名称" />
            <div className="grid grid-cols-2 gap-x-4">
              <Field label="地点" value={selectedScene.location} onChange={v => updateScene({ location: v })} rows={1} placeholder="图书馆二楼密室" />
              <Field label="时间" value={selectedScene.time} onChange={v => updateScene({ time: v })} rows={1} placeholder="深夜/初秋/月圆之夜" />
              <label className="block text-xs font-medium text-stone-500 mb-3">视角角色
                <select className="field-input mt-1" value={selectedScene.povEntityId || ''} onChange={event => {
                  const character = project.characters.find(item => item.id === event.target.value);
                  updateScene({ povEntityId: character?.id, pov: character?.name || '全知视角' });
                }}><option value="">全知/未指定</option>{project.characters.map(character => <option key={character.id} value={character.id}>{character.name}</option>)}</select>
              </label>
              <label className="block text-xs font-medium text-stone-500 mb-3">知识披露
                <select className="field-input mt-1" value={sceneDisclosure} onChange={event => setSceneDisclosure(event.target.value as typeof sceneDisclosure)}><option value="pov_only">严格限知</option><option value="pov_plus_tagged">限知 + 伏笔边界</option><option value="omniscient">全知</option></select>
              </label>
              <div className="mb-3"><span className="block text-xs font-medium text-stone-500 mb-1">参与角色</span>
                <div className="flex flex-wrap gap-2">{project.characters.map(character => {
                  const selectedIds = selectedScene.participantEntityIds ?? [];
                  return <label key={character.id} className="text-xs flex items-center gap-1 bg-white border border-stone-200 rounded px-2 py-1"><input type="checkbox" checked={selectedIds.includes(character.id)} onChange={event => {
                    const participantEntityIds = event.target.checked ? [...selectedIds, character.id] : selectedIds.filter(id => id !== character.id);
                    const characters = project.characters.filter(item => participantEntityIds.includes(item.id)).map(item => item.name).join('、');
                    updateScene({ participantEntityIds, characters });
                  }} />{character.name}</label>;
                })}</div>
              </div>
            </div>
            <div className="grid grid-cols-2 gap-x-4">
              <Field label="场景目标" value={selectedScene.objective || ''} onChange={v => updateScene({ objective: v })} rows={2} placeholder="角色进入场景时想达成什么" />
              <Field label="核心冲突" value={selectedScene.conflict || ''} onChange={v => updateScene({ conflict: v })} rows={2} placeholder="谁或什么阻止目标" />
              <Field label="转折" value={selectedScene.turn || ''} onChange={v => updateScene({ turn: v })} rows={2} placeholder="信息、行动或情绪的转折" />
              <Field label="结果" value={selectedScene.outcome || ''} onChange={v => updateScene({ outcome: v })} rows={2} placeholder="离开场景时发生了什么变化" />
            </div>
            <Field label="发生事件" value={selectedScene.events} onChange={v => updateScene({ events: v })} rows={4} placeholder="具体发生了什么？3-5行描述……" />
            <Field label="情感高潮" value={selectedScene.emotion} onChange={v => updateScene({ emotion: v })} rows={2} placeholder="这个场景的情感顶点在哪里？读者应感到……" />
            <Field label="关键台词" value={selectedScene.keyDialogue} onChange={v => updateScene({ keyDialogue: v })} rows={2} placeholder="「你早就知道了，是吗。」" />
            <Field label="伏线（埋/回收）" value={selectedScene.foreshadowing} onChange={v => updateScene({ foreshadowing: v })} rows={2} placeholder="埋：窗边的旧照片→第5章回收\n回收：第2章的预言" />
          </div>
        ) : selectedChapter ? (
          /* 章节编辑 */
          <div className="flex-1 overflow-y-auto scrollbar-thin p-6">
            <div className="flex items-center justify-between mb-4">
              <h2 className="text-base font-medium text-stone-800 flex items-center gap-2">
                <BookOpen size={16} className="text-rose-500" />
                第{selectedChapter.number}章
              </h2>
              <div className="flex gap-2">
                <button
                  onClick={addScene}
                  className="flex items-center gap-1 text-xs text-slate-600 hover:text-slate-700 border border-slate-200 rounded-lg px-2 py-1"
                ><Plus size={12}/>新建场景</button>
                <button onClick={() => deleteChapter(selectedChapter.id)} className="text-stone-300 hover:text-red-400 transition-colors"><Trash2 size={14} /></button>
              </div>
            </div>
            <Field label="章节标题" value={selectedChapter.title} onChange={v => updateChapter({ title: v })} rows={1} placeholder="第一章的标题" />
            <label className="block text-xs text-stone-500 mb-3">所属卷
              <select aria-label="章节所属卷" className="field-input mt-1" value={selectedChapter.volumeId} onChange={e => {
                updateChapter({ volumeId: e.target.value }); setVolumeId(e.target.value);
              }}>{project.volumes.map(v => <option key={v.id} value={v.id}>第{v.number}卷 · {v.title}</option>)}</select>
            </label>
            <div className="flex justify-between items-center mb-2"><span className="text-xs text-stone-400">章纲可手填，编辑后自动保存。</span>
              <button className="btn-ghost text-xs" onClick={() => generate(selectedChapter.id)}>AI 重写本章章纲</button></div>
            {selectedChapter.outlineStale && <div role="status" className="p-3 mb-3 text-sm text-amber-800 bg-amber-50 rounded-lg">上层规划已修改，请核对本章章纲，或用 AI 重写。已有正文不会自动改写。
              <button className="btn-ghost text-xs ml-2" onClick={() => {
                if (volume?.outlineStale) { setError('请先在卷纲模块复核本卷卷纲。'); return; }
                updateChapter({ outlineStale: false });
              }}>已核对，章纲符合当前规划</button></div>}
            <Field label="本章章纲" value={selectedChapter.summary} onChange={v => updateChapter({ summary: v })} rows={8} placeholder="本章事件、起承转合、角色变化、情感高潮、伏笔与章末钩子……" />
            <details className="text-sm text-stone-500 mt-3"><summary className="cursor-pointer">参考本卷卷纲与故事总纲</summary>
              <p className="whitespace-pre-wrap mt-2">{volume?.outline || '尚无卷纲'}</p><hr className="my-3" /><p className="whitespace-pre-wrap">{project.storyOutline || '尚无总纲'}</p>
            </details>
            <div className="mt-4">
              <div className="flex items-center justify-between mb-2">
                <p className="text-sm font-medium text-stone-600">场景列表 ({selectedChapter.scenes.length})</p>
                <button onClick={addScene} className="flex items-center gap-1 text-xs text-rose-500 hover:text-rose-600">
                  <Plus size={12}/>添加场景
                </button>
              </div>
              {selectedChapter.scenes.length === 0 ? (
                <p className="text-sm text-stone-300 text-center py-8 border border-dashed border-stone-200 rounded-xl">点击「添加场景」规划本章场景</p>
              ) : (
                <div className="space-y-2">
                  {selectedChapter.scenes.map(s => (
                    <div
                      key={s.id}
                      onClick={() => setSelectedSceneId(s.id)}
                      className="p-3 rounded-xl border border-stone-200 hover:border-slate-300 cursor-pointer bg-white transition-all hover:shadow-sm"
                    >
                      <div className="flex items-center justify-between">
                        <span className="text-sm font-medium text-stone-700">{s.title}</span>
                        <ChevronRight size={14} className="text-stone-300" />
                      </div>
                      {s.location && <p className="text-xs text-stone-400 mt-0.5">{s.location} · {s.time}</p>}
                      {s.events && <p className="text-xs text-stone-500 mt-1 line-clamp-1">{s.events}</p>}
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        ) : (
          <div className="flex-1 flex items-center justify-center text-stone-300">
            <div className="text-center">
              <BookOpen size={40} className="mx-auto mb-3 opacity-30" />
              <p className="text-sm">从左侧选择章节，或点击 + 新建</p>
            </div>
          </div>
        )}
      </div>
      </fieldset>
      {busy && <div role="status" className="absolute bottom-4 right-4 bg-white border border-rose-200 rounded-xl p-4 shadow-panel text-sm text-rose-700">正在按卷纲生成章纲，完成的批次会自动保存…</div>}
    </div>
  );
}
