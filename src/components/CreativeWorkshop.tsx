import React, { useState } from 'react';
import type { Project, View } from '../types';
import { newCharacter, newVolume } from '../storage';
import { generateWorld, generateCharacterCast, generateStoryOutline, generateVolumeOutline,
  generateVolumeChapterOutlines, generateChapterContent } from '../generation';
import { mergeVolumeOutlines, volumeOutlineSlots, updateStoryOutline, updateVolumePlan, confirmAllOutlinesReviewed, getStaleOutlineSummary } from '../planning';
import { StoryOutlinePanel, VolumeOutlinePanel } from './OutlinePanels';
import WorldPanel from './WorldPanel';
import CharacterPanel from './CharacterPanel';
import PlotPanel from './PlotPanel';
import { useAIActivity } from './AIActivity';
import { useProjectSession } from '../store/ProjectStoreContext';
import { createChapterContentCandidate, createProjectSnapshotCandidate } from '../services/ai-candidate-helpers';
import CandidateBanner from './CandidateBanner';
import { promptConfigStore } from '../services/prompt-config-store';
import { NARRATIVE_VOICE_OPTIONS, type NarrativeVoice } from '../utils/prompt-presets';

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
  const [streamingPreview, setStreamingPreview] = useState('');
  const [promptTick, setPromptTick] = useState(0);
  const [notice, setNotice] = useState('');
  const [pendingCandidateId, setPendingCandidateId] = useState<string | undefined>(undefined);
  const [error, setError] = useState('');
  const totalTargets = project.volumes.reduce((s, v) => s + v.targetChapterCount, 0);
  const filled = project.chapters.filter(c => c.content.trim()).length;
  const missingCount = project.chapters.length - filled;
  const nextUnwritten = project.chapters.find(c => !c.content.trim());
  const staleSummary = getStaleOutlineSummary(project);
  void promptTick;
  const promptWorkspace = promptConfigStore.getEffective(project.id, project.lang);

  const planAll = async () => {
    setError('');
    setNotice('');
    setPendingCandidateId(undefined);
    if (!project.summary.trim()) { setError('请先填写作品概念'); return; }
    if (!project.volumes.length && (!Number.isInteger(volumeCount) || volumeCount < 1 || volumeCount > 50
      || !Number.isInteger(chapterCount) || chapterCount < volumeCount || chapterCount > 500)) {
      setError('请设置 1～50 卷、1～500 章，总章节数不能少于卷数。'); return;
    }
    const release = activity.begin('AI 一键规划全书');
    if (!release) return;
    const setStageStatus = (text: string) => { setMessage(text); activity.setStatus(text); };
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
      await session.saveNow();
      if (!working.volumes.length) {
        const volumes = Array.from({ length: volumeCount }, (_, i) =>
          newVolume(i + 1, Math.floor(chapterCount / volumeCount) + (i < chapterCount % volumeCount ? 1 : 0)));
        save({ ...working, volumes });
      }
      if (!working.storyOutline.trim()) {
        setStageStatus('规划故事总纲…');
        const plannerPrompt = promptConfigStore.getRolePrompt(working.id, working.lang, 'planner');
        save(updateStoryOutline(working, await generateStoryOutline(working, plannerPrompt)));
        generated = true; await checkpoint();
      }
      stage = 'world';
      if (!working.world.overview.trim()) {
        setStageStatus('构建世界观…');
        save({ ...working, world: await generateWorld(working.summary + '\n故事总纲：' + working.storyOutline, working.genre, working.lang) });
        generated = true; await checkpoint();
      }
      stage = 'characters';
      if (!working.characters.length) {
        setStageStatus('设计角色群…');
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
        setStageStatus(`规划第${volume.number}卷卷纲…`);
        const plannerPrompt = promptConfigStore.getRolePrompt(working.id, working.lang, 'planner');
        const result = await generateVolumeOutline(working, volume, plannerPrompt);
        save(updateVolumePlan(working, volume.id, { ...result, title: volume.title && volume.title !== `第${volume.number}卷` ? volume.title : result.title }));
        generated = true; await checkpoint();
      }
      stage = 'plot';
      for (const volume of working.volumes) {
        if (working.chapters.some(c => c.volumeId === volume.id && c.outlineStale)) throw new Error(`第${volume.number}卷已有章纲需要复核，请在章纲模块确认或重写`);
        setStageStatus(`展开第${volume.number}卷章纲…`);
        await generateVolumeChapterOutlines(working, volume, outlines => {
          save(mergeVolumeOutlines(working, volume.id, outlines));
          generated = true;
          void checkpoint();
          setStageStatus(`第${volume.number}卷章纲候选 ${outlines.length}/${volume.targetChapterCount}`);
        }, volumeOutlineSlots(working, volume.id));
        await checkpointQueue;
      }
      if (generated && !draftCandidateId) await checkpoint();
      await checkpointQueue;
      setStep('writing');
      setPendingCandidateId(draftCandidateId);
      setNotice(generated ? '全书规划候选已保存，你可以立即接受并生效，或去候选审核逐项查看。' : '当前规划没有缺失内容，无需生成候选。');
    } catch (e) {
      await checkpointQueue.catch(() => {});
      setStep(stage);
      setPendingCandidateId(draftCandidateId);
      setError(`${STEPS.find(s => s.key === stage)?.label}生成失败：${e instanceof Error ? e.message : '请重试'}。${draftCandidateId ? '已完成部分已保存为待审核候选，点击下方「立即接受并生效」后即可再次点击继续补全。' : '尚未产生可审核结果。'}`);
    } finally { setMessage(''); release(); }
  };

  const write = async (chapterId?: string) => {
    const chapters = chapterId ? project.chapters.filter(c => c.id === chapterId) : project.chapters.filter(c => !c.content.trim());
    if (!chapterId && chapters.length > 3) {
      const ok = window.confirm(`即将依次生成 ${chapters.length} 章正文，耗时可能较长（可随时点击右下角停止，已完成章节会自动保留）。是否继续？`);
      if (!ok) return;
    }
    const release = activity.begin(chapterId ? '生成单章正文' : '批量生成正文');
    if (!release) return;
    setError('');
    setNotice('');
    setStreamingPreview('');
    setPendingCandidateId(undefined);
    let working = project;
    const createdIds: string[] = [];
    try {
      await session.saveNow();
      for (const chapter of chapters) {
        const volume = working.volumes.find(v => v.id === chapter.volumeId);
        if (!working.storyOutline.trim() || !volume?.outline.trim() || !chapter.summary.trim()) throw new Error('请先完成故事总纲、本卷卷纲和本章章纲');
        if (volume.outlineStale || chapter.outlineStale) throw new Error('上层规划已修改，请先在卷纲或章纲模块复核当前规划');
        const label = `生成第${chapter.number}章正文…`;
        setMessage(label);
        activity.setStatus(label);
        setStreamingPreview('');
        const prev = working.chapters.find(c => c.number === chapter.number - 1);
        const directives = promptConfigStore.buildWritingDirectives(working.id, working.lang);
        const content = await generateChapterContent(working, chapter, prev?.content, (_delta, accumulated) => setStreamingPreview(accumulated), directives);
        working = { ...working, chapters: working.chapters.map(c => c.id === chapter.id
          ? { ...c, content, wordCount: content.replace(/\s/g, '').length } : c) };
        const id = await createChapterContentCandidate(session, working.id, chapter.id, 'chapter_draft', content, content);
        createdIds.push(id);
      }
      if (createdIds.length === 1) {
        setPendingCandidateId(createdIds[0]);
        setNotice('正文候选已保存，你可以立即接受并生效，或去候选审核查看对比。');
      } else if (createdIds.length > 1) {
        setNotice(`已生成 ${createdIds.length} 章正文候选，请到「候选审核」中逐章查看对比并确认。`);
      } else {
        setNotice('当前没有需要生成的缺失正文。');
      }
    } catch (e) { setError(`正文生成已暂停：${e instanceof Error ? e.message : '请重试'}。此前完成的候选已保留。`); }
    finally { setMessage(''); setStreamingPreview(''); release(); }
  };

  const panel = (view: View, label: string) => <button className="btn-ghost text-sm" onClick={() => onNavigate(view)}>前往{label}模块</button>;
  return <div className="flex flex-col h-full">
    <nav className="flex gap-1 px-5 py-3 bg-white border-b border-stone-200 overflow-x-auto shrink-0" aria-label="创作步骤">
      {STEPS.map((s, i) => <button key={s.key} disabled={activity.busy} className={`whitespace-nowrap text-sm px-3 py-2 rounded-lg ${step === s.key ? 'text-rose-700 bg-rose-50' : 'text-stone-500 hover:bg-stone-100'}`}
        onClick={() => { setStep(s.key); setError(''); }}>{i + 1} {s.label}</button>)}
    </nav>
    {message && <p role="status" className="text-sm text-rose-700 bg-rose-50 px-6 py-3">{message}</p>}
    {error && <p role="alert" className="text-sm text-rose-700 bg-rose-50 px-6 py-3">{error}</p>}
    {error && staleSummary.hasStale && step !== 'writing' && (
      <div role="status" className="px-6 py-2.5 bg-amber-50 border-b border-amber-200 flex flex-wrap items-center justify-between gap-2 text-xs text-amber-900">
        <span>当前有 {staleSummary.staleVolumeIds.length} 个卷纲、{staleSummary.staleChapterIds.length} 个章纲待复核，确认无误后可解除阻塞继续生成。</span>
        <button className="btn-primary text-xs" onClick={() => { onChange(confirmAllOutlinesReviewed(project)); setError(''); setNotice('已解除全部待复核标记，现在可以继续生成。'); }}>
          已确认规划无误，全部解除待复核
        </button>
      </div>
    )}
    {(notice || pendingCandidateId) && (
      <div className="px-6 py-2 bg-white border-b border-stone-100">
        <CandidateBanner
          key={pendingCandidateId ?? notice}
          candidateId={pendingCandidateId}
          tone={error && pendingCandidateId ? 'warning' : 'success'}
          message={error && pendingCandidateId ? '已完成前面阶段的规划，点击右侧按钮立即应用已生成部分：' : notice}
          onAccepted={() => { setError(''); setNotice('已接受规划并写入当前作品，可继续补全或微调。'); setPendingCandidateId(undefined); }}
          onNavigateCandidates={() => onNavigate('candidates')}
          onDismiss={() => { setNotice(''); setPendingCandidateId(undefined); }}
        />
      </div>
    )}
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
      {step === 'story' && <StoryOutlinePanel project={project} onChange={onChange} onNavigateCandidates={() => onNavigate('candidates')} />}
      {step === 'world' && <WorldPanel project={project} onChange={onChange} onNavigateCandidates={() => onNavigate('candidates')} />}
      {step === 'characters' && <CharacterPanel project={project} onChange={onChange} onNavigateCandidates={() => onNavigate('candidates')} />}
      {step === 'volumes' && <VolumeOutlinePanel project={project} onChange={onChange} onNavigateCandidates={() => onNavigate('candidates')} />}
      {step === 'plot' && <PlotPanel project={project} onChange={onChange} onNavigateCandidates={() => onNavigate('candidates')} />}
      {step === 'writing' && <div className="h-full overflow-auto p-7"><div className="max-w-3xl mx-auto">
        <div className="flex flex-wrap items-center justify-between gap-2 mb-4"><h2 className="text-lg font-semibold">按规划生成正文</h2>
          <div className="flex flex-wrap gap-2">
            <button className="btn-primary" disabled={!nextUnwritten} onClick={() => nextUnwritten && write(nextUnwritten.id)}>
              {nextUnwritten ? `AI 生成下一章（第${nextUnwritten.number}章）` : '全部正文已完成'}
            </button>
            {missingCount > 1 && (
              <button className="btn-ghost text-xs" onClick={() => write()}>
                批量生成缺失正文（剩余 {missingCount} 章）
              </button>
            )}
          </div>
        </div>
        <p className="text-sm text-stone-500 mb-4">已完成 {filled}/{project.chapters.length} 章正文。每章参考故事总纲、本卷卷纲、本章章纲及场景。</p>
        <div className="bg-white border border-stone-200 rounded-xl p-3.5 mb-5 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-semibold text-stone-700">写作风格与 Skill 配置（写入正文时自动生效）</span>
            <button type="button" className="text-xs text-rose-600 hover:underline" onClick={() => onNavigate('prompts')}>
              前往提示词与文风管理 →
            </button>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <select
              aria-label="选择写作文风"
              className="field-input text-xs py-1.5"
              value={promptWorkspace.activeStyleId || ''}
              onChange={e => {
                promptConfigStore.setActiveStyle({ projectId: project.id }, e.target.value);
                setPromptTick(v => v + 1);
              }}
            >
              <option value="">默认文风（不额外限定）</option>
              {promptWorkspace.styles.map(style => (
                <option key={style.id} value={style.id}>
                  {project.lang === 'ja' && style.nameJa ? style.nameJa : style.name}
                </option>
              ))}
            </select>
            <select
              aria-label="选择写作人称视角"
              className="field-input text-xs py-1.5"
              value={promptWorkspace.narrativeVoice}
              onChange={e => {
                promptConfigStore.setNarrativeVoice({ projectId: project.id }, e.target.value as NarrativeVoice);
                setPromptTick(v => v + 1);
              }}
            >
              {NARRATIVE_VOICE_OPTIONS.map(opt => (
                <option key={opt.value || 'default'} value={opt.value}>{opt.label}</option>
              ))}
            </select>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {promptWorkspace.skills.map(skill => {
              const active = promptWorkspace.activeSkillIds.includes(skill.id);
              return (
                <button
                  key={skill.id}
                  type="button"
                  title={skill.description}
                  onClick={() => {
                    promptConfigStore.toggleSkill({ projectId: project.id }, skill.id);
                    setPromptTick(v => v + 1);
                  }}
                  className={`text-[11px] px-2.5 py-0.5 rounded-full border transition-colors ${
                    active ? 'border-rose-300 bg-rose-50 text-rose-700' : 'border-stone-200 bg-stone-50 text-stone-600 hover:bg-stone-100'
                  }`}
                >
                  {active ? '✓ ' : ''}{project.lang === 'ja' && skill.nameJa ? skill.nameJa : skill.name}
                </button>
              );
            })}
          </div>
        </div>
        {streamingPreview && (
          <div role="status" className="bg-white border border-rose-200 rounded-xl p-4 mb-5 shadow-sm">
            <div className="flex items-center justify-between text-xs text-rose-700 font-medium mb-2">
              <span>{message || '正在实时生成正文…'}</span>
              <span>已接收 {streamingPreview.replace(/\s/g, '').length} 字</span>
            </div>
            <p className="text-sm text-stone-700 whitespace-pre-wrap leading-relaxed max-h-56 overflow-auto">{streamingPreview.slice(-600)}</p>
          </div>
        )}
        {staleSummary.hasStale && (
          <div role="status" className="bg-amber-50 border border-amber-200 rounded-xl p-4 mb-5">
            <p className="text-sm text-amber-900 mb-3">
              当前有 {staleSummary.staleVolumeIds.length} 个卷纲、{staleSummary.staleChapterIds.length} 个章纲因上层规划修改而被标记为「待复核」，确认前会暂停 AI 生成。
            </p>
            <div className="flex flex-wrap gap-2">
              <button className="btn-primary text-xs" onClick={() => { onChange(confirmAllOutlinesReviewed(project)); setError(''); setNotice('已解除全部待复核标记，现在可以继续生成正文。'); }}>
                已确认规划无误，全部解除待复核
              </button>
              <button className="btn-ghost text-xs" onClick={() => { setStep('volumes'); setError(''); }}>
                核对分卷卷纲
              </button>
              <button className="btn-ghost text-xs" onClick={() => { setStep('plot'); setError(''); }}>
                核对章节章纲
              </button>
            </div>
          </div>
        )}
        {project.volumes.map(v => <section key={v.id} className="mb-6">
          <h3 className="text-base font-medium mb-3 flex items-center gap-2">
            <span>第{v.number}卷 · {v.title}</span>
            {v.outlineStale && <span className="text-xs px-1.5 py-0.5 rounded bg-amber-100 text-amber-800">待复核</span>}
          </h3>
          {project.chapters.filter(c => c.volumeId === v.id).map(c => <div key={c.id} className="border border-stone-200 rounded-xl bg-white p-4 mb-2 flex gap-4 items-center">
            <div className="flex-1 min-w-0">
              <p className="text-sm font-medium flex items-center gap-2">
                <span>第{c.number}章 · {c.title}</span>
                {c.outlineStale && <span className="text-xs px-1.5 py-0.5 rounded bg-amber-100 text-amber-800">待复核</span>}
              </p>
              <p className="text-xs text-stone-400 mt-1">{c.content.trim() ? `${c.wordCount} 字` : c.summary || '尚无章纲'}</p>
            </div>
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
