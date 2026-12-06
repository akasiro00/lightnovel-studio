import React, { useState } from 'react';
import type { Project, View } from '../types';
import { newCharacter, newVolume } from '../storage';
import { generateWorld, generateCharacterCast, generateStoryOutline, generateVolumeOutline,
  generateVolumeChapterOutlines, generateChapterContent } from '../generation';
import { mergeVolumeOutlines, volumeOutlineSlots, updateStoryOutline, updateVolumePlan } from '../planning';
import { StoryOutlinePanel, VolumeOutlinePanel } from './OutlinePanels';
import WorldPanel from './WorldPanel';
import CharacterPanel from './CharacterPanel';
import PlotPanel from './PlotPanel';
import { useAIActivity } from './AIActivity';
import { useProjectSession } from '../store/ProjectStoreContext';
import { createChapterContentCandidate, createProjectSnapshotCandidate } from '../services/ai-candidate-helpers';

interface Props { project: Project; onChange: (p: Project) => void; onNavigate: (view: string) => void; }
type Step = 'concept' | 'story' | 'world' | 'characters' | 'volumes' | 'plot' | 'writing';
const STEPS: { key: Step; label: string }[] = [
  { key: 'concept', label: '创意概念' }, { key: 'story', label: '故事总纲' },
  { key: 'world', label: '世界观' }, { key: 'characters', label: '角色' },
  { key: 'volumes', label: '分卷卷纲' }, { key: 'plot', label: '章节章纲' }, { key: 'writing', label: '正文' },
];
const GENRES = ['轻小说', '玄幻', '言情', '都市', '悬疑', '科幻', '历史', '武侠', '奇幻',
  '異世界転生', '魔法学園', '剣と魔法', 'ラブコメ', 'ハーレム', '能力バトル', 'ダンジョン攻略', 'VRゲーム', '悪役令嬢', 'チート無双', '日常系', '転生悪魔', 'ざまぁ系'];

export default function CreativeWorkshop({ project, onChange, onNavigate }: Props) {
  const activity = useAIActivity();
  const session = useProjectSession();
  const [step, setStep] = useState<Step>('concept');
  const [volumeCount, setVolumeCount] = useState(project.volumes.length || 3);
  const [chapterCount, setChapterCount] = useState(project.volumes.reduce((s, v) => s + v.targetChapterCount, 0) || project.targetChapterCount || 30);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const totalTargets = project.volumes.reduce((s, v) => s + v.targetChapterCount, 0);
  const filled = project.chapters.filter(c => c.content.trim()).length;

  const planAll = async () => {
    setError('');
    if (!project.summary.trim()) { setError('请先填写作品概念'); return; }
    if (!project.volumes.length && (!Number.isInteger(volumeCount) || volumeCount < 1 || volumeCount > 50
      || !Number.isInteger(chapterCount) || chapterCount < volumeCount || chapterCount > 500)) {
      setError('请设置 1～50 卷、1～500 章，总章节数不能少于卷数。'); return;
    }
    const release = activity.begin();
    if (!release) return;
    let working = project;
    let stage: Step = 'story';
    let draftCandidateId: string | undefined;
    let checkpointQueue = Promise.resolve();
    let generated = false;
    const save = (p: Project) => { working = p; };
    const checkpoint = () => {
      const snapshot = working;
      checkpointQueue = checkpointQueue.then(async () => {
        draftCandidateId = await createProjectSnapshotCandidate(session, snapshot, 'one_click_planning', snapshot.id, draftCandidateId);
      });
      return checkpointQueue;
    };
    try {
      if (!working.volumes.length) {
        const volumes = Array.from({ length: volumeCount }, (_, i) =>
          newVolume(i + 1, Math.floor(chapterCount / volumeCount) + (i < chapterCount % volumeCount ? 1 : 0)));
        save({ ...working, volumes });
      }
      if (!working.storyOutline.trim()) {
        setMessage('规划故事总纲…');
        save(updateStoryOutline(working, await generateStoryOutline(working)));
        generated = true; await checkpoint();
      }
      stage = 'world';
      if (!working.world.overview.trim()) {
        setMessage('构建世界观…');
        save({ ...working, world: await generateWorld(working.summary + '\n故事总纲：' + working.storyOutline, working.genre, working.lang) });
        generated = true; await checkpoint();
      }
      stage = 'characters';
      if (!working.characters.length) {
        setMessage('设计角色群…');
        const cast = await generateCharacterCast(working.summary + '\n故事总纲：' + working.storyOutline, working.world, 4, working.lang);
        if (!Array.isArray(cast) || !cast.length) throw new Error('角色数据为空或格式不正确');
        save({ ...working, characters: cast.map(c => ({ ...newCharacter(), ...c })) });
        generated = true; await checkpoint();
      }
      // 先完成所有卷纲，再展开章节，避免各卷独立成篇而丢失全书脉络。
      stage = 'volumes';
      for (const volume of working.volumes) {
        if (volume.outlineStale) throw new Error(`第${volume.number}卷需要复核总纲，请在卷纲模块确认或重写`);
        if (volume.outline.trim()) continue;
        setMessage(`规划第${volume.number}卷卷纲…`);
        const result = await generateVolumeOutline(working, volume);
        save(updateVolumePlan(working, volume.id, { ...result, title: volume.title && volume.title !== `第${volume.number}卷` ? volume.title : result.title }));
        generated = true; await checkpoint();
      }
      stage = 'plot';
      for (const volume of working.volumes) {
        if (working.chapters.some(c => c.volumeId === volume.id && c.outlineStale)) throw new Error(`第${volume.number}卷已有章纲需要复核，请在章纲模块确认或重写`);
        setMessage(`展开第${volume.number}卷章纲…`);
        await generateVolumeChapterOutlines(working, volume, outlines => {
          save(mergeVolumeOutlines(working, volume.id, outlines));
          generated = true;
          void checkpoint();
          setMessage(`第${volume.number}卷章纲候选 ${outlines.length}/${volume.targetChapterCount}`);
        }, volumeOutlineSlots(working, volume.id));
        await checkpointQueue;
      }
      if (generated && !draftCandidateId) await checkpoint();
      await checkpointQueue;
      setStep('writing');
      setError(generated ? '规划候选已保存，请到候选审核中确认后再写入正典。' : '当前规划没有缺失内容，无需生成候选。');
    } catch (e) {
      await checkpointQueue.catch(() => {});
      setStep(stage);
      setError(`${STEPS.find(s => s.key === stage)?.label}生成失败：${e instanceof Error ? e.message : '请重试'}。${draftCandidateId ? '已完成部分保存在规划候选中，接受后可继续补全。' : '尚未产生可审核结果。'}`);
    } finally { setMessage(''); release(); }
  };

  const write = async (chapterId?: string) => {
    const release = activity.begin();
    if (!release) return;
    setError('');
    let working = project;
    try {
      await session.saveNow();
      const chapters = chapterId ? project.chapters.filter(c => c.id === chapterId) : project.chapters.filter(c => !c.content.trim());
      for (const chapter of chapters) {
        const volume = working.volumes.find(v => v.id === chapter.volumeId);
        if (!working.storyOutline.trim() || !volume?.outline.trim() || !chapter.summary.trim()) throw new Error('请先完成故事总纲、本卷卷纲和本章章纲');
        if (volume.outlineStale || chapter.outlineStale) throw new Error('上层规划已修改，请先在卷纲或章纲模块复核当前规划');
        setMessage(`生成第${chapter.number}章正文…`);
        const prev = working.chapters.find(c => c.number === chapter.number - 1);
        const content = await generateChapterContent(working, chapter, prev?.content);
        working = { ...working, chapters: working.chapters.map(c => c.id === chapter.id
          ? { ...c, content, wordCount: content.replace(/\s/g, '').length } : c) };
        await createChapterContentCandidate(session, working.id, chapter.id, 'chapter_draft', content, content);
      }
      setError('正文候选已保存，请到候选审核中逐章确认。');
    } catch (e) { setError(`正文生成已暂停：${e instanceof Error ? e.message : '请重试'}。此前完成的候选已保留。`); }
    finally { setMessage(''); release(); }
  };

  const panel = (view: View, label: string) => <button className="btn-ghost text-sm" onClick={() => onNavigate(view)}>前往{label}模块</button>;
  return <div className="flex flex-col h-full">
    <nav className="flex gap-1 px-5 py-3 bg-white border-b border-stone-200 overflow-x-auto shrink-0" aria-label="创作步骤">
      {STEPS.map((s, i) => <button key={s.key} disabled={activity.busy} className={`whitespace-nowrap text-sm px-3 py-2 rounded-lg ${step === s.key ? 'text-rose-700 bg-rose-50' : 'text-stone-500 hover:bg-stone-100'}`}
        onClick={() => { setStep(s.key); setError(''); }}>{i + 1} {s.label}</button>)}
    </nav>
    {message && <p role="status" className="text-sm text-rose-700 bg-rose-50 px-6 py-3">{message}</p>}
    {error && <p role="alert" className="text-sm text-rose-700 bg-rose-50 px-6 py-3">{error}</p>}
    <fieldset disabled={activity.busy} className="flex-1 min-h-0 border-0 p-0 m-0 overflow-hidden">
      {step === 'concept' && <div className="h-full overflow-auto p-7"><div className="max-w-3xl mx-auto">
        <h2 className="text-xl font-semibold mb-2">先定全书脉络，再展开每一卷</h2>
        <p className="text-sm text-stone-500 mb-6">故事总纲 → 分卷卷纲 → 章节章纲 → 正文。每层都有独立模块，既可手填，也可 AI 包办或混合创作。</p>
        <label className="field-label" htmlFor="concept">作品概念</label>
        <textarea id="concept" rows={5} className="field-input mb-5" value={project.summary} onChange={e => onChange({ ...project, summary: e.target.value })} placeholder="用一句话描述你想写的轻小说……" />
        <div className="grid grid-cols-2 gap-4 mb-5">
          <label className="text-sm">类型<select className="field-input mt-2" value={project.genre} onChange={e => onChange({ ...project, genre: e.target.value })}>{GENRES.map(g => <option key={g}>{g}</option>)}</select></label>
          <label className="text-sm">写作语言<select className="field-input mt-2" value={project.lang} onChange={e => onChange({ ...project, lang: e.target.value as Project['lang'] })}><option value="zh">中文</option><option value="ja">日本語</option></select></label>
        </div>
        {!project.volumes.length ? <div className="grid grid-cols-2 gap-4 mb-5">
          <label className="text-sm">计划卷数<input className="field-input mt-2" type="number" min={1} max={50} value={volumeCount} onChange={e => setVolumeCount(Number(e.target.value))} /></label>
          <label className="text-sm">全书目标章节数<input className="field-input mt-2" type="number" min={volumeCount} max={500} value={chapterCount} onChange={e => setChapterCount(Number(e.target.value))} /></label>
        </div> : <p className="text-sm text-stone-500 mb-5">已规划 {project.volumes.length} 卷，共 {totalTargets} 章。可在「分卷与卷纲」模块添加卷并调整各卷章节数。</p>}
        <div className="flex flex-wrap gap-3 mb-4">
          <button className="btn-primary" onClick={planAll}>AI 一键补全总纲、卷纲与章纲</button>
          <button className="btn-ghost" onClick={() => setStep('story')}>手动规划故事总纲</button>
        </div>
        <p className="text-xs text-stone-400">保留已手填的总纲、卷纲和章纲。逐层生成并保存，失败后再次点击继续；每批最多生成 10 章章纲。</p>
      </div></div>}
      {step === 'story' && <StoryOutlinePanel project={project} onChange={onChange} />}
      {step === 'world' && <WorldPanel project={project} onChange={onChange} />}
      {step === 'characters' && <CharacterPanel project={project} onChange={onChange} />}
      {step === 'volumes' && <VolumeOutlinePanel project={project} onChange={onChange} />}
      {step === 'plot' && <PlotPanel project={project} onChange={onChange} />}
      {step === 'writing' && <div className="h-full overflow-auto p-7"><div className="max-w-3xl mx-auto">
        <div className="flex items-center justify-between mb-4"><h2 className="text-lg font-semibold">按规划生成正文</h2>
          <button className="btn-primary" disabled={!project.chapters.length} onClick={() => write()}>AI 生成缺失正文</button></div>
        <p className="text-sm text-stone-500 mb-5">已完成 {filled}/{project.chapters.length} 章正文。每章参考故事总纲、本卷卷纲、本章章纲及场景。</p>
        {project.volumes.map(v => <section key={v.id} className="mb-6">
          <h3 className="text-base font-medium mb-3">第{v.number}卷 · {v.title}</h3>
          {project.chapters.filter(c => c.volumeId === v.id).map(c => <div key={c.id} className="border border-stone-200 rounded-xl bg-white p-4 mb-2 flex gap-4 items-center">
            <div className="flex-1 min-w-0"><p className="text-sm font-medium">第{c.number}章 · {c.title}</p><p className="text-xs text-stone-400 mt-1">{c.content.trim() ? `${c.wordCount} 字` : c.summary || '尚无章纲'}</p></div>
            {!c.content.trim() && <button className="btn-ghost text-xs" onClick={() => write(c.id)}>AI 生成正文</button>}
          </div>)}
        </section>)}
        <div className="flex gap-3">{panel('write', '写作台')}{panel('plot', '章纲')}</div>
      </div></div>}
    </fieldset>
    {step !== 'concept' && step !== 'writing' && <div className="bg-white border-t border-stone-200 px-6 py-3 flex justify-between shrink-0">
      <button className="btn-ghost text-sm" disabled={activity.busy} onClick={() => setStep(STEPS[STEPS.findIndex(s => s.key === step) - 1].key)}>上一步</button>
      <button className="btn-primary text-sm" disabled={activity.busy} onClick={() => setStep(STEPS[STEPS.findIndex(s => s.key === step) + 1].key)}>下一步</button>
    </div>}
  </div>;
}
