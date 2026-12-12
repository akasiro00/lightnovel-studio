import React, { useState } from 'react';
import type { Project, View } from '../types';
import { newCharacter, newVolume } from '../storage';
import { generateWorld, generateCharacterCast, generateVolumeOutline,
  generateVolumeChapterOutlines, generateNextEpisodeOutlines } from '../generation';
import { db } from '../database/db';
import { setBillingTarget } from '../llm';
import { History, Play } from 'lucide-react';
import { recentTasks, logTask, resumePlan, resumeChapter, failureReason, type Progress } from '../services/workshop-progress';
import {
  appendSectionContent,
  draftSection,
  draftWebEpisode,
  generateChapterSections,
  mergeChapterSections,
} from '../services/section-writer';
import {
  getDefaultChapterTargetLength,
  getEffectiveChapterTargetLength,
  getRecommendedSectionCount,
  getWebRollingCount,
  getWritingMode,
  isWebFinaleUnlocked,
  unitLabels,
  type WritingMode,
} from '../utils/writing-mode';
import { mergeVolumeOutlines, volumeOutlineSlots, updateVolumePlan, confirmAllOutlinesReviewed, getStaleOutlineSummary } from '../planning';
import { StoryOutlinePanel, VolumeOutlinePanel } from './OutlinePanels';
import WorldPanel from './WorldPanel';
import CharacterPanel from './CharacterPanel';
import PlotPanel from './PlotPanel';
import { useAIActivity } from './AIActivity';
import { useProjectSession } from '../store/ProjectStoreContext';
import { capturePlanningBase, captureWritingBase, saveDraftCandidate, savePlanningCandidate } from '../services/ai-candidate-helpers';
import { planStory, titleNotice } from '../services/story-plan';
import { needsTitle } from '../utils/project-title';
import CandidateBanner from './CandidateBanner';
import IdeaPicker from './IdeaPicker';
import GenrePresetPicker from './GenrePresetPicker';
import { promptConfigStore } from '../services/prompt-config-store';
import { NARRATIVE_VOICE_OPTIONS, type NarrativeVoice } from '../utils/prompt-presets';
import { DisplayOrder, usePresetDisplay } from './PresetDisplay';
import { buildGenreWorldGuidance, composeGenrePlannerDirective, type GenrePreset } from '../utils/genre-presets';

interface Props {
  project: Project;
  onChange: (p: Project) => void;
  onNavigate: (view: string) => void;
  onOpenMidwayImport?: (tab?: 'import' | 'analyze_existing') => void;
  onOpenWritingChapter?: (chapterId?: string) => void;
}
type Step = 'concept' | 'story' | 'world' | 'characters' | 'volumes' | 'plot' | 'writing';
const STEPS: { key: Step; label: string }[] = [
  { key: 'concept', label: '创意概念' }, { key: 'story', label: '故事总纲' },
  { key: 'world', label: '世界观' }, { key: 'characters', label: '角色' },
  { key: 'volumes', label: '分卷卷纲' }, { key: 'plot', label: '章节章纲' }, { key: 'writing', label: '正文' },
];

export default function CreativeWorkshop({ project, onChange, onNavigate, onOpenMidwayImport, onOpenWritingChapter }: Props) {
  const activity = useAIActivity();
  const session = useProjectSession();
  const mode = getWritingMode(project);
  const labels = unitLabels(mode);
  const effectiveTargetLength = getEffectiveChapterTargetLength(project);
  const rollingCount = getWebRollingCount(project);
  const finaleUnlocked = isWebFinaleUnlocked(project);
  const steps: { key: Step; label: string }[] = STEPS.map(item => {
    if (item.key === 'story') return { ...item, label: labels.storyTitle };
    if (item.key === 'volumes') return { ...item, label: labels.volumeTitle };
    if (item.key === 'plot') return { ...item, label: labels.chapterTitle };
    return item;
  });
  const [step, setStep] = useState<Step>('concept');
  const [volumeCount, setVolumeCount] = useState(project.volumes.length || (mode === 'web' ? 1 : 3));
  const [chapterCount, setChapterCount] = useState(project.volumes.reduce((s, v) => s + v.targetChapterCount, 0) || project.targetChapterCount || (mode === 'web' ? rollingCount : 30));
  const [message, setMessage] = useState('');
  const [streamingPreview, setStreamingPreview] = useState('');
  const [promptTick, setPromptTick] = useState(0);
  const [notice, setNotice] = useState('');
  const [pendingCandidateId, setPendingCandidateId] = useState<string | undefined>(undefined);
  const [bookNotice, setBookNotice] = useState('');
  const [editingTitle, setEditingTitle] = useState(false);
  const [error, setError] = useState('');
  const totalTargets = project.volumes.reduce((s, v) => s + v.targetChapterCount, 0);
  const filled = project.chapters.filter(c => c.content.trim()).length;
  const missingCount = project.chapters.length - filled;
  const nextUnwritten = project.chapters.find(c => !c.content.trim());
  const staleSummary = getStaleOutlineSummary(project);
  void promptTick;
  const promptWorkspace = promptConfigStore.getEffective(project.id, project.lang);
  const { label, voiceLabel } = usePresetDisplay();

  const handleModeChange = (nextMode: WritingMode) => {
    if (nextMode === mode) return;
    if (!project.volumes.length) {
      setVolumeCount(nextMode === 'web' ? 1 : 3);
      setChapterCount(nextMode === 'web' ? rollingCount : 30);
    }
    onChange({
      ...project,
      writingMode: nextMode,
    });
  };

  const handleLangChange = (nextLang: Project['lang']) => {
    const oldDefault = getDefaultChapterTargetLength(mode, project.lang);
    const nextDefault = getDefaultChapterTargetLength(mode, nextLang);
    if (mode === 'web') {
      const currentVal = project.webSerial?.episodeTargetLength;
      const shouldUpdateDefault = currentVal === undefined || currentVal === oldDefault;
      onChange({
        ...project,
        lang: nextLang,
        ...(shouldUpdateDefault ? { webSerial: { ...project.webSerial, episodeTargetLength: nextDefault } } : {}),
      });
    } else {
      const currentVal = project.chapterTargetLength;
      const shouldUpdateDefault = currentVal === undefined || currentVal === oldDefault;
      onChange({
        ...project,
        lang: nextLang,
        ...(shouldUpdateDefault ? { chapterTargetLength: nextDefault } : {}),
      });
    }
  };

  const handleTargetLengthChange = (rawValue: number) => {
    const clamped = Math.max(300, Math.min(50000, Math.round(rawValue || effectiveTargetLength)));
    if (mode === 'web') {
      onChange({ ...project, webSerial: { ...project.webSerial, episodeTargetLength: clamped } });
    } else {
      onChange({ ...project, chapterTargetLength: clamped });
    }
  };

  const [tasks, setTasks] = useState(() => recentTasks(project.id));
  const log = (task: Progress) => setTasks(logTask(project.id, task));
  const planAll = async (resume?: Progress) => {
    setBookNotice('');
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
    let task: Progress = { kind: 'plan', time: resume?.time ?? Date.now(), status: 'running', stage: '准备规划', candidate: resume?.candidate };
    const setStageStatus = (text: string) => { setMessage(text); activity.setStatus(text); log(task = { ...task, stage: text }); };
    let working = project;
    let stage: Step = 'story';
    let draftCandidateId: string | undefined;
    let baseHash: string;
    let generated = false;
    const save = (p: Project) => { working = p; };
    const checkpoint = async () => {
      draftCandidateId = await savePlanningCandidate(session, working, 'one_click_planning', baseHash, draftCandidateId);
      log(task = { ...task, candidate: draftCandidateId });
    };
    try {
      baseHash = await capturePlanningBase(session, project);
      if (resume?.candidate) {
        working = await resumePlan(project.id, resume.candidate, baseHash);
        draftCandidateId = resume.candidate;
        generated = true;
      }
      if (!working.volumes.length) {
        const volumes = Array.from({ length: volumeCount }, (_, i) => ({
          ...newVolume(i + 1, Math.floor(chapterCount / volumeCount) + (i < chapterCount % volumeCount ? 1 : 0)),
          title: `第${i + 1}${labels.volume}`,
        }));
        save({ ...working, volumes });
      }
      if (!working.storyOutline.trim() || needsTitle(working.title)) {
        setStageStatus(working.storyOutline.trim() ? '为作品拟定书名…' : `规划${labels.storyTitle}…`);
        const plannerPrompt = composeGenrePlannerDirective(
          promptConfigStore.getRolePrompt(working.id, working.lang, 'planner'),
          working.genre,
          working.lang,
        );
        save(await planStory(working, 'fill', plannerPrompt));
        generated = true; await checkpoint();
        setBookNotice(titleNotice(project, working));
      }
      stage = 'world';
      if (!working.world.overview.trim()) {
        setStageStatus('构建世界观…');
        const worldGuidance = buildGenreWorldGuidance(working.genre, working.lang);
        save({ ...working, world: await generateWorld(working.summary + '\n故事总纲：' + working.storyOutline, working.genre, working.lang, worldGuidance) });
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
      // 先完成所有卷纲/篇纲，再展开章节/话纲，避免各段独立成篇而丢失全书脉络。
      stage = 'volumes';
      for (const volume of working.volumes) {
        if (volume.outlineStale) throw new Error(`第${volume.number}${labels.volume}需要复核${labels.storyTitle}，请在${labels.volumeTitle}模块确认或重写`);
        if (volume.outline.trim()) continue;
        setStageStatus(`规划第${volume.number}${labels.volume}${labels.volumeOutline}…`);
        const plannerPrompt = composeGenrePlannerDirective(
          promptConfigStore.getRolePrompt(working.id, working.lang, 'planner'),
          working.genre,
          working.lang,
        );
        setBillingTarget({ volumeId: volume.id });
        const result = await generateVolumeOutline(working, volume, plannerPrompt);
        save(updateVolumePlan(working, volume.id, {
          ...result,
          title: volume.title && volume.title !== `第${volume.number}卷` && volume.title !== `第${volume.number}篇` ? volume.title : result.title,
        }));
        generated = true; await checkpoint();
      }
      stage = 'plot';
      if (getWritingMode(working) === 'web') {
        const threads = await db.plotThreads.where('projectId').equals(working.id).toArray();
        const openThreads = threads
          .filter(t => t.status === 'open' || t.status === 'developing')
          .map(t => ({ title: t.title, description: t.description }));
        for (const volume of working.volumes) {
          const existingCount = working.chapters.filter(c => c.volumeId === volume.id && c.summary.trim()).length;
          if (existingCount > 0) continue;
          const batchSize = Math.max(1, Math.min(20, volume.targetChapterCount || rollingCount));
          setStageStatus(`规划第${volume.number}篇首批 ${batchSize} 话大纲…`);
          setBillingTarget({ volumeId: volume.id });
          const outlines = await generateNextEpisodeOutlines(working, volume, batchSize, openThreads);
          save(mergeVolumeOutlines(working, volume.id, outlines));
          generated = true;
          await checkpoint();
        }
      } else {
        for (const volume of working.volumes) {
          if (working.chapters.some(c => c.volumeId === volume.id && c.outlineStale)) throw new Error(`第${volume.number}卷已有章纲需要复核，请在章纲模块确认或重写`);
          setStageStatus(`展开第${volume.number}卷章纲…`);
          setBillingTarget({ volumeId: volume.id });
          await generateVolumeChapterOutlines(working, volume, async outlines => {
            save(mergeVolumeOutlines(working, volume.id, outlines));
            generated = true;
            await checkpoint();
            setStageStatus(`第${volume.number}卷章纲候选 ${outlines.length}/${volume.targetChapterCount}`);
          }, volumeOutlineSlots(working, volume.id));
        }
      }
      if (generated && !draftCandidateId) await checkpoint();
      setStep('writing');
      log({ ...task, status: 'done', stage: '全书规划完成' });
      setPendingCandidateId(draftCandidateId);
      setNotice(generated ? '全书规划候选已保存，你可以立即接受并生效，或去候选审核逐项查看。' : '当前规划没有缺失内容，无需生成候选。');
    } catch (e) {
      log({ ...task, status: 'paused', reason: failureReason(e) });
      setStep(stage);
      setPendingCandidateId(draftCandidateId);
      setError(`${steps.find(s => s.key === stage)?.label}生成失败：${e instanceof Error ? e.message : '请重试'}。${draftCandidateId ? '已保留待审候选，可从最近任务继续。' : '尚未产生可审核结果。'}`);
    } finally { setMessage(''); release(); }
  };

  const write = async (chapterId?: string, resume?: Progress) => {
    const chapters = chapterId ? project.chapters.filter(c => c.id === chapterId) : project.chapters.filter(c => !c.content.trim() && (!resume || resume.chapters?.includes(c.id)));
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
    let task: Progress = { kind: 'write', time: resume?.time ?? Date.now(), stage: '准备正文', status: 'running', chapters: chapters.map(c => c.id), completed: resume?.completed };
    try {
      await session.saveNow();
      for (const chapter of chapters) {
        log(task = { ...task, stage: `第 ${chapter.number} 章 · ${createdIds.length}/${chapters.length} 已完成` });
        const previous = task.completed?.[chapter.id];
        if (previous) {
          const content = await resumeChapter(project.id, chapter.id, previous);
          working = { ...working, chapters: working.chapters.map(c => c.id === chapter.id ? { ...c, content } : c) };
          createdIds.push(previous);
          continue;
        }
        setBillingTarget({ volumeId: chapter.volumeId, chapterId: chapter.id });
        const base = await captureWritingBase(project.id, chapter);
        const volume = working.volumes.find(v => v.id === chapter.volumeId);
        if (!working.storyOutline.trim() || !volume?.outline.trim() || !chapter.summary.trim()) {
          throw new Error(`请先完成${labels.storyTitle}、本${labels.volume}${labels.volumeOutline}和本${labels.chapter}${labels.chapterOutline}`);
        }
        if (volume.outlineStale || chapter.outlineStale) throw new Error('上层规划已修改，请先在规划模块复核');
        const prev = working.chapters.find(c => c.number === chapter.number - 1);
        const recentChapterSummaries = working.chapters
          .filter(c => c.number < chapter.number && c.number >= chapter.number - 3 && c.summary.trim())
          .sort((a, b) => a.number - b.number)
          .map(c => `第${c.number}${labels.chapter}《${c.title}》：${c.summary.trim()}`);
        const directives = promptConfigStore.buildWritingDirectives(working.id, working.lang);
        const currentMode = getWritingMode(working);
        const targetLength = getEffectiveChapterTargetLength(working);
        const useSectioned = chapter.scenes.length > 0 || currentMode === 'bunko' || targetLength > 4500;

        let finalContent = chapter.content;
        if (useSectioned) {
          let workingProject = working;
          let workingChapter = chapter;
          if (!workingChapter.scenes.length) {
            const splitLabel = `正在为第${chapter.number}${labels.chapter}智能拆节…`;
            setMessage(splitLabel);
            activity.setStatus(splitLabel);
            const planned = await generateChapterSections(workingProject, workingChapter, {
              chapterTargetLength: targetLength,
            });
            workingProject = mergeChapterSections(workingProject, workingChapter.id, planned);
            workingChapter = workingProject.chapters.find(c => c.id === chapter.id) ?? workingChapter;
          }
          const pendingScenes = workingChapter.scenes.filter(s => !s.drafted);
          const scenesToWrite = pendingScenes.length ? pendingScenes : workingChapter.scenes;
          for (let idx = 0; idx < scenesToWrite.length; idx++) {
            const scene = scenesToWrite[idx];
            const secLabel = `生成第${chapter.number}${labels.chapter} · 第 ${idx + 1}/${scenesToWrite.length} 节「${scene.title}」…`;
            setMessage(secLabel);
            activity.setStatus(secLabel);
            setStreamingPreview('');
            const sectionText = await draftSection(workingProject, workingChapter, scene.id, {
              prevChapterContent: prev?.content,
              recentChapterSummaries,
              onDelta: (_delta, accumulated) => setStreamingPreview(accumulated),
              promptDirectives: directives,
            });
            finalContent = appendSectionContent(finalContent, sectionText);
            workingChapter = {
              ...workingChapter,
              content: finalContent,
              wordCount: finalContent.replace(/\s/g, '').length,
              scenes: workingChapter.scenes.map(s => s.id === scene.id ? { ...s, drafted: true } : s),
            };
            workingProject = {
              ...workingProject,
              chapters: workingProject.chapters.map(c => c.id === workingChapter.id ? workingChapter : c),
            };
          }
        } else {
          const label = `生成第${chapter.number}${labels.chapter}正文…`;
          setMessage(label);
          activity.setStatus(label);
          setStreamingPreview('');
          finalContent = await draftWebEpisode(working, chapter, {
            prevChapterContent: prev?.content,
            recentChapterSummaries,
            onDelta: (_delta, accumulated) => setStreamingPreview(accumulated),
            promptDirectives: directives,
          });
        }

        working = {
          ...working,
          chapters: working.chapters.map(c => c.id === chapter.id
            ? { ...c, content: finalContent, wordCount: finalContent.replace(/\s/g, '').length } : c),
        };
        const id = await saveDraftCandidate(session, base, 'chapter_draft', finalContent, finalContent);
        createdIds.push(id);
        log(task = { ...task, completed: { ...task.completed, [chapter.id]: id } });
      }
      log({ ...task, status: 'done', stage: `正文完成 ${createdIds.length} 章` });
      if (createdIds.length === 1) {
        setPendingCandidateId(createdIds[0]);
        setNotice('正文候选已保存，你可以立即接受并生效，或去候选审核查看对比。');
      } else if (createdIds.length > 1) {
        setNotice(`已生成 ${createdIds.length} 章正文候选，请到「候选审核」中逐章查看对比并确认。`);
      } else {
        setNotice('当前没有需要生成的缺失正文。');
      }
    } catch (e) { log({ ...task, status: 'paused', reason: failureReason(e) }); setError(`正文生成已暂停：${e instanceof Error ? e.message : '请重试'}。此前完成的候选已保留。`); }
    finally { setMessage(''); setStreamingPreview(''); release(); }
  };

  const panel = (view: View, label: string) => <button className="btn-ghost text-sm" onClick={() => onNavigate(view)}>前往{label}模块</button>;
  return <div className="flex flex-col h-full">
    <nav className="flex gap-1 px-5 py-3 bg-white border-b border-stone-200 overflow-x-auto shrink-0" aria-label="创作步骤">
      {steps.map((s, i) => <button key={s.key} disabled={activity.busy} className={`whitespace-nowrap text-sm px-3 py-2 rounded-lg ${step === s.key ? 'text-rose-700 bg-rose-50' : 'text-stone-500 hover:bg-stone-100'}`}
        onClick={() => { setStep(s.key); setError(''); }}>{i + 1} {s.label}</button>)}
    </nav>
    {!!tasks.length && <details className="max-h-44 shrink-0 overflow-auto border-b bg-white px-6 py-2 text-xs text-stone-600">
      <summary className="cursor-pointer"><History className="mr-2 inline" size={14}/>最近任务 · {tasks[0].stage} {tasks[0].reason}</summary>
      {tasks.map(t => <div key={t.time} className="flex flex-wrap items-center gap-3 py-1"><time>{new Date(t.time).toLocaleString()}</time>{t.stage} {t.reason}
        {t.status !== 'done' && <button disabled={activity.busy} className="btn-ghost" onClick={() => t.kind === 'plan' ? planAll(t) : write(undefined, t)}><Play size={13}/>从断点继续</button>}
        <button className="text-rose-700" onClick={() => onNavigate('candidates')}>查看候选</button></div>)}
    </details>}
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
          message={(pendingCandidateId ? bookNotice : '') + (error && pendingCandidateId ? '已完成部分规划，可审核后应用。' : notice)}
          onAccepted={() => { setError(''); setNotice('已接受规划并写入当前作品，可继续补全或微调。'); setPendingCandidateId(undefined); }}
          onNavigateCandidates={() => onNavigate('candidates')}
          onDismiss={() => { setNotice(''); setPendingCandidateId(undefined); }}
        />
      </div>
    )}
    <fieldset disabled={activity.busy} className="flex-1 min-h-0 border-0 p-0 m-0 overflow-hidden">
      {step === 'concept' && <div className="h-full overflow-auto p-7"><div className="max-w-3xl mx-auto">
        <h2 className="text-xl font-semibold mb-2">先定全书脉络，再展开每一卷</h2>
        <p className="text-sm text-stone-500 mb-5">故事总纲 → 分卷卷纲 → 章节章纲 → 正文。每层都有独立模块，既可手填，也可 AI 包办或混合创作。</p>
        {onOpenMidwayImport && (
          <div className="mb-6 rounded-2xl border border-stone-200 bg-white p-4 flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0">
              <p className="text-sm font-medium text-stone-800">
                {filled > 0 ? `已写 ${filled}/${project.chapters.length} 章正文（可中途反推或直接续写）` : '已有写了一半的小说？从中间直接开始'}
              </p>
              <p className="text-xs text-stone-500 mt-0.5">
                {filled > 0
                  ? '可自动分析已写正文并补全总纲/世界观/角色/卷纲/章纲，或直接跳到末章继续续写。'
                  : '支持粘贴正文或导入 .txt / .md 文件，自动拆章并反推总纲、世界观、角色与伏笔。'}
              </p>
            </div>
            <div className="flex flex-wrap gap-2 shrink-0">
              {filled > 0 ? (
                <>
                  <button
                    type="button"
                    className="btn-primary text-xs"
                    onClick={() => {
                      const lastWritten = [...project.chapters].filter(c => c.content.trim()).sort((a, b) => a.number - b.number).pop();
                      onOpenWritingChapter?.(lastWritten?.id);
                    }}
                  >
                    去末章续写
                  </button>
                  <button type="button" className="btn-ghost text-xs" onClick={() => onOpenMidwayImport('analyze_existing')}>
                    AI 反推补全设定
                  </button>
                  <button type="button" className="btn-ghost text-xs" onClick={() => onOpenMidwayImport('import')}>
                    追加导入稿件
                  </button>
                </>
              ) : (
                <button type="button" className="btn-ghost text-xs" onClick={() => onOpenMidwayImport('import')}>
                  导入已有稿件并分析
                </button>
              )}
            </div>
          </div>
        )}
        <label className="field-label" htmlFor="work-title">{label('作品名（可选）', '作品名（任意）')}</label>
        <input id="work-title" className="field-input mb-4" value={!editingTitle && needsTitle(project.title) ? '' : project.title}
          placeholder={label('留空由 AI 规划时拟名', '空欄なら構成時に AI が提案')}
          onBlur={() => setEditingTitle(false)} onChange={e => { setEditingTitle(true); onChange({ ...project, title: e.target.value }); }}/>
        <label className="field-label" htmlFor="concept">作品概念</label>
        <textarea id="concept" rows={5} className="field-input mb-5" value={project.summary} onChange={e => onChange({ ...project, summary: e.target.value })} placeholder="用一句话描述你想写的轻小说……" />
        <IdeaPicker project={project} onStage={id => { setBookNotice(''); setError(''); setNotice('已保存创意候选。'); setPendingCandidateId(id); }}/>
        <GenrePresetPicker
          project={project}
          onChange={onChange}
          disabled={activity.busy}
          onSyncPromptPreset={(preset: GenrePreset) => {
            if (preset.recommendedStyleId) {
              promptConfigStore.setActiveStyle({ projectId: project.id }, preset.recommendedStyleId);
            }
            if (preset.recommendedSkillIds.length) {
              promptConfigStore.setActiveSkills({ projectId: project.id }, preset.recommendedSkillIds);
            }
            if (preset.recommendedVoice !== undefined) {
              promptConfigStore.setNarrativeVoice({ projectId: project.id }, preset.recommendedVoice);
            }
            setPromptTick(v => v + 1);
          }}
        />
        <div className="mb-5">
          <span className="block text-sm text-stone-700 mb-2">写作模式</span>
          <div className="grid grid-cols-2 gap-3">
            {([
              { id: 'bunko' as WritingMode, title: '文库版模式（卷 → 章 → 拆节）', desc: '整卷按起承转合构思，单章自动拆为多节逐节写出，适合长章细节精雕。' },
              { id: 'web' as WritingMode, title: 'Web 连载模式（篇 → 话 → 滚动规划）', desc: '不预设全书终点与总话数，按篇每次规划接下来数话，每话高推进、留悬念。' },
            ]).map(item => (
              <button
                key={item.id}
                type="button"
                onClick={() => handleModeChange(item.id)}
                className={`text-left rounded-xl border p-3 transition-colors ${mode === item.id ? 'border-rose-300 bg-rose-50/70 text-rose-900' : 'border-stone-200 bg-white text-stone-600 hover:bg-stone-50'}`}
              >
                <p className="text-sm font-semibold">{item.title}</p>
                <p className="text-xs text-stone-500 mt-1 leading-relaxed">{item.desc}</p>
              </button>
            ))}
          </div>
          {project.volumes.length > 0 && <p className="text-[11px] text-stone-400 mt-1.5">已有作品也可随时切换模式，仅改变界面标签与后续规划/生成策略，不改已有数据。</p>}
        </div>
        <div className="grid grid-cols-2 gap-4 mb-5">
          <label className="text-sm">写作语言<select className="field-input mt-2" value={project.lang} onChange={e => handleLangChange(e.target.value as Project['lang'])}><option value="zh">中文</option><option value="ja">日本語</option></select></label>
          <label className="text-sm">
            {mode === 'web' ? '单话目标字数' : '单章目标字数'}
            <input
              aria-label={mode === 'web' ? '单话目标字数' : '单章目标字数'}
              type="number"
              min={300}
              max={50000}
              step={500}
              className="field-input mt-2"
              value={effectiveTargetLength}
              onChange={e => handleTargetLengthChange(Number(e.target.value))}
            />
            <span className="block text-[11px] text-stone-400 mt-1">
              {mode === 'web'
                ? `Web 默认：日文 3000 / 中文 2500 字（${effectiveTargetLength > 4500 ? '当前字数较长，将自动拆节撰写' : '单话一次成文'}）`
                : `文库默认：日文 10000 / 中文 6000 字（建议约 ${getRecommendedSectionCount(effectiveTargetLength, project.lang)} 节）`}
            </span>
          </label>
        </div>
        {mode === 'web' && (
          <div className="grid grid-cols-2 gap-4 mb-5 p-3.5 rounded-xl bg-white border border-stone-200">
            <label className="text-sm">每次滚动规划话数
              <input
                aria-label="每次滚动规划话数"
                type="number"
                min={1}
                max={20}
                className="field-input mt-1.5"
                value={rollingCount}
                onChange={e => onChange({
                  ...project,
                  webSerial: { ...project.webSerial, rollingCount: Math.max(1, Math.min(20, Math.round(Number(e.target.value) || 5))) },
                })}
              />
            </label>
            <label className="text-sm flex items-center gap-2 pt-6 cursor-pointer text-stone-700">
              <input
                type="checkbox"
                checked={finaleUnlocked}
                onChange={e => onChange({ ...project, webSerial: { ...project.webSerial, finaleUnlocked: e.target.checked } })}
              />
              <span>开启完结篇（允许 AI 收尾全书）</span>
            </label>
          </div>
        )}
        {!project.volumes.length ? <div className="grid grid-cols-2 gap-4 mb-5">
          <label className="text-sm">{mode === 'web' ? '初始篇数' : '计划卷数'}<input className="field-input mt-2" type="number" min={1} max={50} value={volumeCount} onChange={e => setVolumeCount(Number(e.target.value))} /></label>
          <label className="text-sm">{mode === 'web' ? '首批规划话数' : '全书目标章节数'}<input className="field-input mt-2" type="number" min={volumeCount} max={500} value={chapterCount} onChange={e => setChapterCount(Number(e.target.value))} /></label>
        </div> : <p className="text-sm text-stone-500 mb-5">已规划 {project.volumes.length} {labels.volume}，共 {totalTargets} {labels.chapter}。可在「{labels.volumeTitle}」模块添加{labels.volume}并调整{labels.chapter}数。</p>}
        <div className="flex flex-wrap gap-3 mb-4">
          <button className="btn-primary" onClick={() => planAll()}>{mode === 'web' ? 'AI 一键补全主线、篇纲与首批话纲' : 'AI 一键补全总纲、卷纲与章纲'}</button>
          <button className="btn-ghost" onClick={() => setStep('story')}>手动规划{labels.storyTitle}</button>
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
              {nextUnwritten ? `AI 生成下一${labels.chapter}（第${nextUnwritten.number}${labels.chapter}）` : '全部正文已完成'}
            </button>
            {missingCount > 1 && (
              <button className="btn-ghost text-xs" onClick={() => write()}>
                批量生成缺失正文（剩余 {missingCount} {labels.chapter}）
              </button>
            )}
          </div>
        </div>
        <p className="text-sm text-stone-500 mb-4">已完成 {filled}/{project.chapters.length} {labels.chapter}正文（单{labels.chapter}目标约 {effectiveTargetLength} 字{mode === 'bunko' ? '，未拆节将自动拆节后逐节写' : ''}）。</p>
        <div className="bg-white border border-stone-200 rounded-xl p-3.5 mb-5 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-semibold text-stone-700">写作风格与技巧</span>
            <DisplayOrder />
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
                  {label(style.name, style.nameJa)}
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
                <option key={opt.value || 'default'} value={opt.value}>{voiceLabel(opt.value)}</option>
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
                  {active ? '✓ ' : ''}{label(skill.name, skill.nameJa)}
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
            <span>第{v.number}{labels.volume} · {v.title}</span>
            {v.outlineStale && <span className="text-xs px-1.5 py-0.5 rounded bg-amber-100 text-amber-800">待复核</span>}
          </h3>
          {project.chapters.filter(c => c.volumeId === v.id).map(c => <div key={c.id} className="border border-stone-200 rounded-xl bg-white p-4 mb-2 flex gap-4 items-center">
            <div className="flex-1 min-w-0">
              <p className="text-sm font-medium flex items-center gap-2">
                <span>第{c.number}{labels.chapter} · {c.title}</span>
                {c.outlineStale && <span className="text-xs px-1.5 py-0.5 rounded bg-amber-100 text-amber-800">待复核</span>}
              </p>
              <p className="text-xs text-stone-400 mt-1">{c.content.trim() ? `${c.wordCount} 字` : c.summary || `尚无${labels.chapterOutline}`}</p>
            </div>
            {!c.content.trim() && <button className="btn-ghost text-xs" onClick={() => write(c.id)}>AI 生成正文</button>}
          </div>)}
        </section>)}
        <div className="flex gap-3">{panel('write', '写作台')}{panel('plot', labels.chapterOutline)}</div>
      </div></div>}
    </fieldset>
    {step !== 'concept' && step !== 'writing' && <div className="bg-white border-t border-stone-200 px-6 py-3 flex justify-between shrink-0">
      <button className="btn-ghost text-sm" disabled={activity.busy} onClick={() => setStep(steps[steps.findIndex(s => s.key === step) - 1].key)}>上一步</button>
      <button className="btn-primary text-sm" disabled={activity.busy} onClick={() => setStep(steps[steps.findIndex(s => s.key === step) + 1].key)}>下一步</button>
    </div>}
  </div>;
}
