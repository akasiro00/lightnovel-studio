import React, { useEffect, useState } from 'react';
import RollingControls, { usePendingCandidates } from './RollingControls';
import type { Project, View } from '../types';
import { newCharacter, newVolume } from '../storage';
import { generateWorld, generateCharacterCast, generateVolumeOutline,
  generateVolumeChapterOutlines, generateEpisodeOutlineBatches } from '../generation';
import { openThreadsForPlanning } from '../services/rolling-planner';
import { workshopAction } from '../utils/workshop-guide';
import { setBillingTarget } from '../llm';
import { History, Play, Sparkles, ArrowRight, X } from 'lucide-react';
import { recentTasks, logTask, dismissTask, clearSettledTasks, resumePlan, resumeChapter, failureReason, type Progress } from '../services/workshop-progress';
import {
  appendSectionContent,
  draftSection,
  draftWebEpisode,
  generateChapterSections,
  mergeChapterSections,
} from '../services/section-writer';
import {
  BOOK_LENGTHS, bookScale,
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
  onNavigate: (view: string, candidateId?: string) => void;
  onOpenMidwayImport?: (tab?: 'import' | 'analyze_existing') => void;
  onOpenOutlineImport?: () => void;
  onOpenWritingChapter?: (chapterId?: string) => void;
}
type WorkshopTab = 'concept' | 'writing';
type PlanningStage = 'story' | 'world' | 'characters' | 'volumes' | 'plot';

export default function CreativeWorkshop({ project, onChange, onNavigate, onOpenMidwayImport, onOpenOutlineImport, onOpenWritingChapter }: Props) {
  const activity = useAIActivity();
  const session = useProjectSession();
  const mode = getWritingMode(project);
  const labels = unitLabels(mode);
  const effectiveTargetLength = getEffectiveChapterTargetLength(project);
  const rollingCount = Math.min(20, getWebRollingCount(project));
  const finaleUnlocked = isWebFinaleUnlocked(project);
  const stageLabels: Record<PlanningStage, string> = {
    story: labels.storyTitle,
    world: '世界观',
    characters: '角色',
    volumes: labels.volumeTitle,
    plot: labels.chapterTitle,
  };
  const [tab, setTab] = useState<WorkshopTab>(project.chapters.length ? 'writing' : 'concept');
  const [failedStage, setFailedStage] = useState<PlanningStage | undefined>(undefined);
  const scale = bookScale(project);
  const [lengthInput, setLengthInput] = useState<string>();
  const [unitInput, setUnitInput] = useState<string>();
  const [manualVolumes, setVolumeCount] = useState<number>();
  const [manualChapters, setChapterCount] = useState<number>();
  const volumeCount = manualVolumes ?? (mode === 'web' ? 1 : Math.min(50, Math.ceil(Math.min(500, manualChapters ?? scale.units) / 10)));
  const chapterCount = manualChapters ?? (mode === 'web' ? rollingCount * volumeCount : Math.min(500, scale.units));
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
  const pending = usePendingCandidates(project.id);
  const action = workshopAction(project, pending);
  const words = project.chapters.reduce((sum, c) => sum + c.wordCount, 0);
  const pendingDrafts = new Set(pending?.filter(c => c.taskType === 'chapter_draft').map(c => c.targetId));
  const pendingPlan = pending?.some(c => c.taskType === 'one_click_planning' || c.taskType === 'outline_import' || c.taskType.startsWith('idea_')
    || (c.taskType === 'web_episode_outlines' && action.kind === 'review' && c.id === action.candidateId));
  const reviewFirst = pendingPlan || action.kind === 'review' || (mode !== 'web' && project.chapters.some(c => !c.content.trim() && pendingDrafts.has(c.id)));
  const staleSummary = getStaleOutlineSummary(project);
  void promptTick;
  const promptWorkspace = promptConfigStore.getEffective(project.id, project.lang);
  const { label, voiceLabel } = usePresetDisplay();

  const handleModeChange = (nextMode: WritingMode) => {
    if (nextMode === mode) return;
    if (!project.volumes.length) {
      setVolumeCount(undefined);
      setChapterCount(undefined);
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
    setFailedStage(undefined);
    setNotice('');
    setPendingCandidateId(undefined);
    if (!project.summary.trim()) { setError('请先填写作品概念'); return; }
    if (!project.volumes.length && (!Number.isInteger(volumeCount) || volumeCount < 1 || volumeCount > 50
      || !Number.isInteger(chapterCount) || chapterCount < volumeCount || chapterCount > 500)) {
      setError('请设置 1～50 卷、1～500 章，总章节数不能少于卷数。'); return;
    }
    if (!resume && !project.volumes.length && chapterCount > 60 && !window.confirm(`即将分批规划 ${volumeCount} ${labels.volume}、${chapterCount} ${labels.chapter}，会产生多次模型调用。继续吗？`)) return;
    const release = activity.begin('AI 一键规划全书', undefined, 'background', 'batch');
    if (!release) return;
    let task: Progress = { kind: 'plan', time: resume?.time ?? Date.now(), status: 'running', stage: '准备规划', candidate: resume?.candidate };
    const setStageStatus = (text: string) => { setMessage(text); activity.setStatus(text); log(task = { ...task, stage: text }); };
    let working = project;
    let stage: PlanningStage = 'story';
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
        setStreamingPreview('');
        save(await planStory(working, 'fill', plannerPrompt, (_delta, accumulated) => setStreamingPreview(accumulated), async snapshot => {
          save(snapshot); generated = true; await checkpoint();
        }));
        generated = true;
        setBookNotice(titleNotice(project, working));
      }
      stage = 'world';
      if (!working.world.overview.trim()) {
        setStageStatus('构建世界观…');
        const worldGuidance = buildGenreWorldGuidance(working.genre, working.lang);
        setStreamingPreview('');
        save({ ...working, world: await generateWorld(working.summary + '\n故事总纲：' + working.storyOutline, working.genre, working.lang, worldGuidance, (_delta, accumulated) => setStreamingPreview(accumulated)) });
        generated = true; await checkpoint();
      }
      stage = 'characters';
      if (!working.characters.length) {
        setStageStatus('设计角色群…');
        setStreamingPreview('');
        const cast = await generateCharacterCast(working.summary + '\n故事总纲：' + working.storyOutline, working.world, scale.preset.name === '短篇' ? 2 : 4, working.lang, (_delta, accumulated) => setStreamingPreview(accumulated));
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
        setStreamingPreview('');
        const result = await generateVolumeOutline(working, volume, plannerPrompt, (_delta, accumulated) => setStreamingPreview(accumulated));
        save(updateVolumePlan(working, volume.id, {
          ...result,
          title: volume.title && volume.title !== `第${volume.number}卷` && volume.title !== `第${volume.number}篇` ? volume.title : result.title,
        }));
        generated = true; await checkpoint();
      }
      stage = 'plot';
      if (getWritingMode(working) === 'web') {
        const openThreads = await openThreadsForPlanning(working.id, working);
        for (const volume of working.volumes) {
          const targetCount = Math.max(1, Math.min(20, volume.targetChapterCount || rollingCount));
          setStageStatus(`规划第${volume.number}篇话纲…`);
          setBillingTarget({ volumeId: volume.id });
          setStreamingPreview('');
          await generateEpisodeOutlineBatches(working, volume, targetCount, openThreads, async nextProject => {
            save(nextProject);
            generated = true;
            await checkpoint();
            const completed = nextProject.chapters.filter(chapter => chapter.volumeId === volume.id)
              .slice(0, targetCount).filter(chapter => chapter.title.trim() && chapter.summary.trim()).length;
            setStageStatus(`第${volume.number}篇话纲候选 ${completed}/${targetCount}`);
          }, (_delta, accumulated) => setStreamingPreview(accumulated), 5);
        }
      } else {
        for (const volume of working.volumes) {
          if (working.chapters.some(c => c.volumeId === volume.id && c.outlineStale)) throw new Error(`第${volume.number}卷已有章纲需要复核，请在章纲模块确认或重写`);
          setStageStatus(`展开第${volume.number}卷章纲…`);
          setBillingTarget({ volumeId: volume.id });
          setStreamingPreview('');
          await generateVolumeChapterOutlines(working, volume, async outlines => {
            save(mergeVolumeOutlines(working, volume.id, outlines));
            generated = true;
            await checkpoint();
            setStageStatus(`第${volume.number}卷章纲候选 ${outlines.length}/${volume.targetChapterCount}`);
          }, volumeOutlineSlots(working, volume.id), {
            batchSize: volume.targetChapterCount >= 100 ? 10 : 5,
            onDelta: (_delta, accumulated) => setStreamingPreview(accumulated),
          });
        }
      }
      if (generated && !draftCandidateId) await checkpoint();
      setTab('writing');
      log({ ...task, status: 'done', stage: '全书规划完成' });
      setPendingCandidateId(draftCandidateId);
      setNotice(generated ? '全书规划候选已保存，你可以立即接受并生效，或去候选审核逐项查看。' : '当前规划没有缺失内容，无需生成候选。');
    } catch (e) {
      log({ ...task, status: 'paused', reason: failureReason(e) });
      setFailedStage(stage);
      setPendingCandidateId(draftCandidateId);
      setError(`${stageLabels[stage]}生成失败：${e instanceof Error ? e.message : '请重试'}。${draftCandidateId ? '已保留待审候选，可从最近任务继续。' : '尚未产生可审核结果。'}`);
    } finally { setMessage(''); setStreamingPreview(''); release(); }
  };

  const write = async (chapterId?: string, resume?: Progress) => {
    const chapters = chapterId ? project.chapters.filter(c => c.id === chapterId) : project.chapters.filter(c => !c.content.trim() && (!resume || resume.chapters?.includes(c.id)));
    if (!chapterId && chapters.length > 3) {
      const ok = window.confirm(`即将依次生成 ${chapters.length} 章正文，耗时可能较长（可随时点击右下角停止，已完成章节会自动保留）。是否继续？`);
      if (!ok) return;
    }
    if (chapters.some(c => pendingDrafts.has(c.id) && !resume?.completed?.[c.id])) {
      setError('已有待审正文，请先到候选审核确认或拒绝。'); return;
    }
    const release = activity.begin(chapterId ? '生成单章正文' : '批量生成正文', undefined, 'background', chapterId ? 'draft' : 'batch');
    if (!release) return;
    setBookNotice('');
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

  const continueWorkshop = async () => {
    if (action.kind === 'review') return onNavigate('candidates', action.candidateId);
    if (reviewFirst) return onNavigate('candidates');
    if (action.kind === 'repair') return action.step === 'concept' ? setTab('concept') : onNavigate(action.step);
    if (action.kind === 'draft') {
      if ('manualOnly' in action && action.manualOnly) {
        if (onOpenWritingChapter) return onOpenWritingChapter(action.chapter.id);
        return onNavigate('write');
      }
      return write(action.chapter.id);
    }
    if (action.kind === 'done') return onNavigate('revise');
  };

  const switchTab = (next: WorkshopTab) => {
    setTab(next);
    setError('');
    setFailedStage(undefined);
  };

  const panel = (view: View, label: string) => <button className="btn-ghost text-sm" onClick={() => onNavigate(view)}>前往{label}模块</button>;
  const progressPct = Math.min(100, Math.round((words / Math.max(1, scale.words)) * 100));
  return <div className="flex flex-col h-full bg-paper-100">
    {!!tasks.length && <div className="flex max-h-44 shrink-0 items-start gap-2 border-b border-paper-300 bg-paper-50/90">
      <details className="max-h-44 min-w-0 flex-1 overflow-auto px-6 py-2 text-xs text-stone-600">
        <summary className="cursor-pointer select-none"><History className="mr-2 inline text-stone-500" size={14}/>最近任务 · {tasks.length} 条</summary>
        <div className="mt-1.5 space-y-1">
          {tasks.map(t => {
            const dotClass = t.status === 'done'
              ? 'bg-celadon-500'
              : t.status === 'running'
                ? 'bg-rose-500 animate-pulse'
                : 'bg-ochre-500';
            return (
              <div key={t.time} className="flex flex-wrap items-center gap-3 py-1">
                <span aria-hidden="true" className={`h-1.5 w-1.5 shrink-0 rounded-full ${dotClass}`} />
                <time className="text-stone-400 tabular-nums">{new Date(t.time).toLocaleString()}</time>
                <span className="tabular-nums">{t.stage} {t.reason}</span>
                {t.status !== 'done' && <button disabled={activity.busy} className="btn-ghost text-xs py-1 px-2.5" onClick={() => t.kind === 'plan' ? planAll(t) : write(undefined, t)}><Play size={12}/>从断点继续</button>}
                <button className="text-rose-700 hover:underline" onClick={() => onNavigate('candidates')}>查看候选</button>
                {t.status !== 'running' && <button type="button" title="移除此任务记录" aria-label={`移除任务记录：${t.stage}`} className="inline-flex items-center text-stone-400 hover:text-rose-700" onClick={() => setTasks(dismissTask(project.id, t.time))}><X size={14} /></button>}
              </div>
            );
          })}
        </div>
      </details>
      {tasks.some(t => t.status !== 'running') && <button type="button" title="仅清除历史记录，不会删除已保存的 AI 候选" className="mt-1 mr-6 inline-flex shrink-0 items-center gap-1 rounded-md px-2 py-1 text-xs text-stone-500 hover:bg-paper-200 hover:text-rose-700" onClick={() => setTasks(clearSettledTasks(project.id))}>清除旧记录 <X size={12}/></button>}
    </div>}
    {message && <p role="status" className="text-sm text-aiiro-700 bg-aiiro-50 border-b border-aiiro-200 px-6 py-2.5">{message}</p>}
    {error && (
      <div role="alert" className="text-sm text-rose-800 bg-rose-50 border-b border-rose-200 px-6 py-2.5 flex flex-wrap items-center justify-between gap-2">
        <span>{error}</span>
        {failedStage && (
          <button type="button" className="btn-ghost text-xs py-1 px-2.5 shrink-0" onClick={() => onNavigate(failedStage)}>
            前往{stageLabels[failedStage]} <ArrowRight size={12} />
          </button>
        )}
      </div>
    )}
    {error && staleSummary.hasStale && tab !== 'writing' && (
      <div role="status" className="px-6 py-2.5 bg-ochre-50 border-b border-ochre-200 flex flex-wrap items-center justify-between gap-2 text-xs text-ochre-700">
        <span>当前有 {staleSummary.staleVolumeIds.length} 个卷纲、{staleSummary.staleChapterIds.length} 个章纲待复核，确认无误后可解除阻塞继续生成。</span>
        <button className="btn-primary text-xs" onClick={() => { onChange(confirmAllOutlinesReviewed(project)); setError(''); setNotice('已解除全部待复核标记，现在可以继续生成。'); }}>
          已确认规划无误，全部解除待复核
        </button>
      </div>
    )}
    {(notice || pendingCandidateId) && (
      <div className="px-6 py-2.5 bg-paper-50 border-b border-paper-300">
        <CandidateBanner
          key={pendingCandidateId ?? notice}
          candidateId={pendingCandidateId}
          tone={error && pendingCandidateId ? 'warning' : 'success'}
          message={(pendingCandidateId ? bookNotice : '') + (error && pendingCandidateId ? '已完成部分规划，可审核后应用。' : notice)}
          onAccepted={() => { setError(''); setFailedStage(undefined); setNotice('已接受候选并写入当前作品。'); setPendingCandidateId(undefined); }}
          onNavigateCandidates={() => onNavigate('candidates')}
          onDismiss={() => { setNotice(''); setPendingCandidateId(undefined); }}
        />
      </div>
    )}
    <fieldset disabled={activity.busy} className="flex-1 min-h-0 border-0 p-0 m-0 overflow-hidden">
      <div className="h-full overflow-auto bg-paper-100 p-6 sm:p-7">
        <div className="max-w-3xl mx-auto space-y-5">
        {streamingPreview && (
          <div role="status" className="paper-sheet border-rose-200 p-5">
            <div className="flex items-center justify-between text-xs text-rose-700 font-medium mb-2 tabular-nums">
              <span>{message || 'AI 正在生成…'}</span>
              <span>已接收 {streamingPreview.replace(/\s/g, '').length} 字</span>
            </div>
            <p className="font-serif text-sm text-stone-800 whitespace-pre-wrap leading-relaxed max-h-56 overflow-auto">{streamingPreview.slice(-600)}</p>
          </div>
        )}
          {/* 顶部：总控台定位 + 局部二选一和纸分段切换 */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0">
              <h2 className="font-serif text-xl font-semibold text-stone-900">
                {tab === 'concept' ? '从一句话开始构思' : '创作进度与下一步'}
              </h2>
              <p className="text-xs text-stone-500 mt-1">
                {tab === 'concept'
                  ? (mode === 'web' ? '作品概念 → 连载主线 → 篇纲 → 首批话纲 → 正文与续排' : '作品概念 → 故事总纲 → 卷纲 → 章纲 → 正文')
                  : '按当前稿件进度推荐下一步，规划与正文均经作者确认后写入正典'}
              </p>
            </div>
            <div role="tablist" aria-label="创作引导视图" className="inline-flex items-center rounded-xl border border-paper-300 bg-paper-200/80 p-1 shrink-0">
              <button
                type="button"
                role="tab"
                aria-selected={tab === 'concept'}
                onClick={() => switchTab('concept')}
                className={`rounded-lg px-3 py-1.5 text-xs transition-all ${
                  tab === 'concept'
                    ? 'bg-paper-50 font-medium text-stone-900 shadow-sm'
                    : 'text-stone-500 hover:text-stone-900'
                }`}
              >
                构思与规划
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={tab === 'writing'}
                onClick={() => switchTab('writing')}
                className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs transition-all ${
                  tab === 'writing'
                    ? 'bg-paper-50 font-medium text-stone-900 shadow-sm'
                    : 'text-stone-500 hover:text-stone-900'
                }`}
              >
                <span>进度与续写</span>
                {project.chapters.length > 0 && (
                  <span className={`rounded-full px-1.5 py-0.5 text-[10px] leading-none tabular-nums ${
                    tab === 'writing' ? 'bg-rose-50 text-rose-700 font-medium' : 'bg-paper-300/70 text-stone-600'
                  }`}>
                    {filled}/{project.chapters.length}
                  </span>
                )}
              </button>
            </div>
          </div>

      {tab === 'concept' && <>

        {(onOpenMidwayImport || onOpenOutlineImport) && (
          <div className="paper-sheet p-4 flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0">
              <p className="text-sm font-medium text-stone-800">
                {filled > 0 ? `已写 ${filled}/${project.chapters.length} 章正文（可中途反推、导入大纲或直接续写）` : '已有成熟大纲或写了一半的正文？一键导入拆解'}
              </p>
              <p className="text-xs text-stone-500 mt-0.5">
                {filled > 0
                  ? '支持导入外部完整大纲做拆解与编辑部诊断，或对已写正文反推补全设定、跳至末章续写。'
                  : '大纲支持任意格式/表格自动拆出分卷、角色与逐话细纲并诊断优化；正文支持拆章与设定反推。'}
              </p>
            </div>
            <div className="flex flex-wrap gap-2 shrink-0">
              {onOpenOutlineImport && (
                <button type="button" className="btn-ghost text-xs border-rose-200 text-rose-700 hover:bg-rose-50" onClick={onOpenOutlineImport}>
                  导入已有大纲（拆解与诊断）
                </button>
              )}
              {onOpenMidwayImport && (filled > 0 ? (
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
              ))}
            </div>
          </div>
        )}

        {/* 卡片 1：作品构想与篇幅 */}
        <section className="paper-sheet p-5 space-y-4">
          <div>
            <label className="field-label" htmlFor="work-title">{label('作品名（可选）', '作品名（任意）')}</label>
            <input id="work-title" className="field-input" value={!editingTitle && needsTitle(project.title) ? '' : project.title}
              placeholder={label('留空由 AI 规划时拟名', '空欄なら構成時に AI が提案')}
              onBlur={() => setEditingTitle(false)} onChange={e => { setEditingTitle(true); onChange({ ...project, title: e.target.value }); }}/>
          </div>
          <div>
            <label className="field-label" htmlFor="concept">作品概念</label>
            <textarea id="concept" rows={5} className="field-input font-serif leading-7" value={project.summary} onChange={e => onChange({ ...project, summary: e.target.value })} placeholder="用一句话描述你想写的轻小说……" />
          </div>
          <div>
            <label className="field-label" htmlFor="book-length">全书目标字数</label>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 mb-3">
              {BOOK_LENGTHS.map(item => {
                const selected = scale.preset === item;
                return (
                  <button type="button" key={item.name} aria-pressed={selected}
                    className={`border rounded-xl px-3 py-2.5 text-left text-sm transition-all ${
                      selected
                        ? 'border-rose-500 bg-rose-50/70 text-rose-900 ring-1 ring-rose-500/20'
                        : 'border-paper-300 bg-paper-50 text-stone-700 hover:border-paper-400 hover:bg-paper-100'
                    }`}
                    onClick={() => { setLengthInput(undefined); onChange({ ...project, targetLength: String(item.words) }); }}>
                    <strong className="font-semibold">{item.name}</strong>
                    <span className="block text-xs mt-1 text-stone-500 tabular-nums">{item.range}</span>
                  </button>
                );
              })}
            </div>
            <div className="flex items-center gap-3 flex-wrap text-sm text-stone-700">
              <div className="w-36"><input id="book-length" className="field-input tabular-nums" type="number" min={300} step={1}
                aria-invalid={lengthInput !== undefined && !(/^\d+$/.test(lengthInput.trim()) && Number.isSafeInteger(Number(lengthInput)) && Number(lengthInput) >= 300)}
                value={lengthInput ?? scale.words} onBlur={() => {
                  if (lengthInput !== undefined && /^\d+$/.test(lengthInput.trim()) && Number.isSafeInteger(Number(lengthInput)) && Number(lengthInput) >= 300) {
                    setLengthInput(undefined);
                  }
                }} onChange={e => {
                  setLengthInput(e.currentTarget.value);
                  const raw = e.currentTarget.value.trim();
                  const value = Number(raw);
                  if (/^\d+$/.test(raw) && Number.isSafeInteger(value) && value >= 300) onChange({ ...project, targetLength: String(value) });
                }} /></div>
              <span className="tabular-nums">
                字，约 {scale.units} {labels.chapter}
                {scale.fallback && '（默认回退，可调整）'}
                {mode === 'web' && ' · 仅作节奏参考，不自动完结'}
              </span>
            </div>
            {lengthInput !== undefined && !(/^\d+$/.test(lengthInput.trim()) && Number.isSafeInteger(Number(lengthInput)) && Number(lengthInput) >= 300) && (
              <p role="alert" className="mt-1.5 text-xs text-rose-700">全书目标字数须为不小于 300 的整数，修正前无法发散或启动规划。</p>
            )}
            <p className="mt-2.5 border-l-2 border-paper-400 pl-3 text-xs text-stone-600">{scale.preset.pace}</p>
          </div>
        </section>

        {/* 卡片 2：题材与写作规格 */}
        <section className="paper-sheet p-5 space-y-5">
          <GenrePresetPicker
            project={project}
            onChange={onChange}
            disabled={activity.busy}
            onNavigate={onNavigate}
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
          <div>
            <span className="block text-sm font-medium text-stone-700 mb-2">写作模式</span>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {([
                { id: 'bunko' as WritingMode, title: '文库版模式（卷 → 章 → 拆节）', desc: '整卷按起承转合构思，单章自动拆为多节逐节写出，适合长章细节精雕。' },
                { id: 'web' as WritingMode, title: 'Web 连载模式（篇 → 话 → 滚动规划）', desc: '按篇幅把握节奏，写完一批再规划下一批，由你决定何时收尾。' },
              ]).map(item => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => handleModeChange(item.id)}
                  className={`text-left rounded-xl border p-3.5 transition-all ${
                    mode === item.id
                      ? 'border-rose-500 bg-rose-50/70 text-rose-900 ring-1 ring-rose-500/20'
                      : 'border-paper-300 bg-paper-50 text-stone-600 hover:border-paper-400 hover:bg-paper-100'
                  }`}
                >
                  <p className="text-sm font-semibold">{item.title}</p>
                  <p className="text-xs text-stone-500 mt-1 leading-relaxed">{item.desc}</p>
                </button>
              ))}
            </div>
            {project.volumes.length > 0 && <p className="text-[11px] text-stone-400 mt-1.5">已有作品也可随时切换模式，仅改变界面标签与后续规划/生成策略，不改已有数据。</p>}
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <label className="text-sm font-medium text-stone-700">写作语言<select className="field-input mt-2 font-normal" value={project.lang} onChange={e => handleLangChange(e.target.value as Project['lang'])}><option value="zh">中文</option><option value="ja">日本語</option></select></label>
            <label className="text-sm font-medium text-stone-700">
              {mode === 'web' ? '单话目标字数' : '单章目标字数'}
              <input
                aria-label={mode === 'web' ? '单话目标字数' : '单章目标字数'}
                type="number"
                min={300}
                max={50000}
                step={1}
                className="field-input mt-2 font-normal tabular-nums"
                value={unitInput ?? effectiveTargetLength}
                onBlur={() => setUnitInput(undefined)}
                onChange={e => {
                  setUnitInput(e.currentTarget.value);
                  if (e.currentTarget.validity.valid && e.currentTarget.value) handleTargetLengthChange(e.currentTarget.valueAsNumber);
                }}
              />
              <span className="block text-[11px] font-normal text-stone-400 mt-1 tabular-nums">
                {mode === 'web'
                  ? `Web 默认：日文 3000 / 中文 2500 字（${effectiveTargetLength > 4500 ? '当前字数较长，将自动拆节撰写' : '单话一次成文'}）`
                  : `文库默认：日文 10000 / 中文 6000 字（建议约 ${getRecommendedSectionCount(effectiveTargetLength, project.lang)} 节）`}
              </span>
            </label>
          </div>
          {mode === 'web' && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 p-3.5 rounded-xl bg-paper-100/70 border border-paper-300">
              <label className="text-sm text-stone-700">每次滚动规划话数
                <input
                  aria-label="每次滚动规划话数"
                  type="number"
                  min={1}
                  max={20}
                  className="field-input mt-1.5 tabular-nums"
                  value={rollingCount}
                  onChange={e => onChange({
                    ...project,
                    webSerial: { ...project.webSerial, rollingCount: Math.max(1, Math.min(20, Math.round(Number(e.target.value) || 5))) },
                  })}
                />
              </label>
              <label className="text-sm flex items-center gap-2 sm:pt-6 cursor-pointer text-stone-700">
                <input
                  type="checkbox"
                  checked={finaleUnlocked}
                  onChange={e => onChange({ ...project, webSerial: { ...project.webSerial, finaleUnlocked: e.target.checked } })}
                />
                <span>开启完结篇（允许 AI 收尾全书）</span>
              </label>
            </div>
          )}
          {!project.volumes.length ? <details className="rounded-xl border border-paper-300 bg-paper-50 px-3.5 py-2.5 text-sm text-stone-700">
            <summary className="cursor-pointer select-none font-medium tabular-nums">{mode === 'web' ? `首批 ${volumeCount} 篇，每篇 ${rollingCount} 话` : `全书 ${volumeCount} 卷，共 ${chapterCount} 章`} · 调整规划</summary>
            <div className="flex flex-wrap items-end gap-4 mt-3 pt-2 border-t border-paper-200">
              <label className="text-xs text-stone-600">{mode === 'web' ? '初始篇数' : '计划卷数'}<input className="field-input mt-1.5 tabular-nums" type="number" min={1} max={50} value={volumeCount} onChange={e => setVolumeCount(Number(e.target.value))} /></label>
              {mode !== 'web' && <label className="text-xs text-stone-600">全书目标章节数<input className="field-input mt-1.5 tabular-nums" type="number" min={volumeCount} max={500} value={chapterCount} onChange={e => setChapterCount(Number(e.target.value))} /></label>}
              <button className="btn-ghost text-xs" onClick={() => { setVolumeCount(undefined); setChapterCount(undefined); }}>恢复推荐</button>
            </div>
          </details> : <p className="text-sm text-stone-500 tabular-nums">已规划 {project.volumes.length} {labels.volume}，共 {totalTargets} {labels.chapter}。可在「{labels.volumeTitle}」模块添加{labels.volume}并调整{labels.chapter}数。</p>}
          {mode === 'bunko' && scale.units > 500 && !project.volumes.length && <p className="rounded-lg border border-ochre-200 bg-ochre-50 px-3 py-2 text-xs text-ochre-700">估算超过 500 章，一键规划最多 500 章，可提高单章字数。</p>}
        </section>

        {/* 卡片 3：创意发散与启动规划 */}
        <section className="paper-sheet p-5">
          {reviewFirst ? <button className="btn-primary" onClick={continueWorkshop}>先审核已有候选 <ArrowRight size={14}/></button>
            : (lengthInput !== undefined && !(/^\d+$/.test(lengthInput.trim()) && Number.isSafeInteger(Number(lengthInput)) && Number(lengthInput) >= 300))
              ? <p role="alert" className="text-xs text-rose-700">请先将上方的全书目标字数修正为不小于 300 的整数，再进行创意发散或一键规划。</p>
              : <>
          <IdeaPicker key={JSON.stringify([project.summary, project.title, project.genre, project.lang, mode, scale.words, effectiveTargetLength, finaleUnlocked])} project={project} onStage={id => { setBookNotice(''); setError(''); setNotice('已保存创意候选。'); setPendingCandidateId(id); }}/>
          <div className="flex flex-wrap gap-3 mb-3">
            <button className="btn-primary" disabled={!pending || !project.summary.trim()} onClick={() => planAll()}>{mode === 'web' ? 'AI 一键补全主线、篇纲与首批话纲' : 'AI 一键补全总纲、卷纲与章纲'}</button>
            <button className="btn-ghost" onClick={() => onNavigate('story')}>手动规划{labels.storyTitle}</button>
          </div>
          <p className="text-xs text-stone-500">保留已手填的规划。生成结果先存为候选，中途暂停可从最近任务继续。</p>
          </>}
        </section>
      </>}
      {tab === 'writing' && <>
        {/* 下一步建议主卡 */}
        <section className="paper-sheet p-5">
          <div className="flex flex-wrap items-center justify-between gap-3 mb-3">
            <div className="flex flex-wrap items-center gap-2">
              <span className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${
                reviewFirst
                  ? 'border border-ochre-200 bg-ochre-50 text-ochre-700'
                  : action.kind === 'done'
                    ? 'border border-celadon-200 bg-celadon-50 text-celadon-700'
                    : 'border border-rose-200 bg-rose-50 text-rose-700'
              }`}>
                {reviewFirst ? '待确认' : action.kind === 'roll' ? '连载续排' : action.kind === 'done' ? '已成篇' : '创作建议'}
              </span>
              <h2 className="font-serif text-lg font-semibold text-stone-900">
                {reviewFirst ? '有待确认的候选' : action.kind === 'roll' ? (filled ? '本批已写完，继续连载' : '开始规划话纲') : '下一步'}
              </h2>
            </div>
            <div className="flex flex-wrap gap-2">
              {!reviewFirst && action.kind === 'roll' ? <RollingControls project={project} volume={action.volume} onChange={onChange}
                disabled={!pending} onSettings={() => onNavigate('settings')} /> : <button className="btn-primary" disabled={!pending} onClick={continueWorkshop}>
                {reviewFirst || action.kind === 'repair' || action.kind === 'done' ? <ArrowRight size={15}/> : <Sparkles size={15}/>}
                {reviewFirst && action.kind !== 'review' ? '先审核候选' : action.text}
              </button>}
              {!reviewFirst && action.kind === 'draft' && !('manualOnly' in action && action.manualOnly) && <button className="btn-ghost text-xs" onClick={() => onOpenWritingChapter?.(action.chapter.id)}>自己写</button>}
              {!reviewFirst && action.kind === 'draft' && !('manualOnly' in action && action.manualOnly) && missingCount > 1 && (
                <button className="btn-ghost text-xs" onClick={() => write()}>
                  批量生成缺失正文（剩余 {missingCount} {labels.chapter}）
                </button>
              )}
            </div>
          </div>

          <div className="space-y-2">
            <p className="text-xs text-stone-600 tabular-nums">
              已写 {filled} / {project.chapters.length} {labels.chapter} · {words.toLocaleString()} / {scale.words.toLocaleString()} 字 · {scale.preset.name} · 每{labels.chapter}约 {effectiveTargetLength} 字
            </p>
            <div className="h-1.5 w-full overflow-hidden rounded-full bg-paper-200">
              <div className="h-full rounded-full bg-rose-600 transition-all duration-300" style={{ width: `${progressPct}%` }} />
            </div>
          </div>

          {action.kind === 'roll' && !reviewFirst && <div className="mt-4 rounded-xl border border-paper-300 bg-paper-100/70 p-3.5 text-sm text-stone-700">
            <p>第 {action.volume.number} 篇《{action.volume.title}》 · {finaleUnlocked ? '已允许 AI 收尾，可继续规划或直接推敲定稿。' : words >= scale.words ? '已达到目标字数。可以继续连载，或开启完结篇。' : `确认话纲后从第 ${action.start} 话接着写。`}</p>
            <div className="flex flex-wrap gap-2 mt-2.5">
              <button className="rounded-full border border-paper-300 bg-paper-50 px-2.5 py-1 text-xs text-stone-700 hover:border-rose-300 hover:text-rose-700 transition-colors" onClick={() => switchTab('concept')}>调整批量与完结设置</button>
              <button className="rounded-full border border-paper-300 bg-paper-50 px-2.5 py-1 text-xs text-stone-700 hover:border-rose-300 hover:text-rose-700 transition-colors" onClick={() => onNavigate('volumes')}>开启下一篇</button>
              <button className="rounded-full border border-paper-300 bg-paper-50 px-2.5 py-1 text-xs text-stone-700 hover:border-rose-300 hover:text-rose-700 transition-colors" onClick={() => onNavigate('revise')}>推敲正文</button>
              <button className="rounded-full border border-paper-300 bg-paper-50 px-2.5 py-1 text-xs text-stone-700 hover:border-rose-300 hover:text-rose-700 transition-colors" onClick={() => onNavigate('publish')}>导出作品</button>
            </div>
          </div>}
        </section>

        {/* 写作风格与技巧卡 */}
        <section className="paper-sheet p-4 space-y-2.5">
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
                    active ? 'border-rose-300 bg-rose-50 text-rose-700' : 'border-paper-300 bg-paper-50 text-stone-600 hover:bg-paper-200'
                  }`}
                >
                  {active ? '✓ ' : ''}{label(skill.name, skill.nameJa)}
                </button>
              );
            })}
          </div>
        </section>
        {staleSummary.hasStale && (
          <div role="status" className="bg-ochre-50 border border-ochre-200 rounded-xl p-4">
            <p className="text-sm text-ochre-700 mb-3">
              当前有 {staleSummary.staleVolumeIds.length} 个卷纲、{staleSummary.staleChapterIds.length} 个章纲因上层规划修改而被标记为「待复核」，确认前会暂停 AI 生成。
            </p>
            <div className="flex flex-wrap gap-2">
              <button className="btn-primary text-xs" onClick={() => { onChange(confirmAllOutlinesReviewed(project)); setError(''); setNotice('已解除全部待复核标记，现在可以继续生成正文。'); }}>
                已确认规划无误，全部解除待复核
              </button>
              <button className="btn-ghost text-xs" onClick={() => onNavigate('volumes')}>
                核对{labels.volumeTitle}
              </button>
              <button className="btn-ghost text-xs" onClick={() => onNavigate('plot')}>
                核对{labels.chapterTitle}
              </button>
            </div>
          </div>
        )}
        {project.volumes.map(v => <section key={v.id} className="space-y-2.5">
          <h3 className="font-serif text-base font-semibold text-stone-900 flex items-center gap-2">
            <span>第{v.number}{labels.volume} · {v.title}</span>
            {v.outlineStale && <span className="text-xs px-2 py-0.5 rounded-full bg-ochre-100 text-ochre-700 font-sans font-medium">待复核</span>}
          </h3>
          {project.chapters.filter(c => c.volumeId === v.id).map(c => {
            const written = !!c.content.trim();
            const hasPending = pendingDrafts.has(c.id);
            const dotClass = written
              ? 'bg-celadon-500'
              : hasPending
                ? 'bg-ochre-500'
                : 'bg-paper-400';
            return (
              <div key={c.id} className="border border-paper-300 rounded-xl bg-paper-50 px-4 py-3.5 shadow-sm hover:border-paper-400 transition-colors flex gap-4 items-center">
                <div className="flex-1 min-w-0">
                  <p className="text-sm font-medium text-stone-900 flex items-center gap-2">
                    <span aria-hidden="true" className={`h-2 w-2 shrink-0 rounded-full ${dotClass}`} />
                    <span className="truncate">第{c.number}{labels.chapter} · {c.title}</span>
                    {c.outlineStale && <span className="text-xs px-1.5 py-0.5 rounded-full bg-ochre-100 text-ochre-700 shrink-0">待复核</span>}
                  </p>
                  <p className="text-xs text-stone-500 mt-1 pl-4 tabular-nums">{written ? `${c.wordCount.toLocaleString()} 字` : c.summary || `尚无${labels.chapterOutline}`}</p>
                </div>
                {!written && <button className="btn-ghost text-xs shrink-0" disabled={!pending || !!pendingPlan || staleSummary.hasStale} onClick={() => hasPending ? onNavigate('candidates') : write(c.id)}>{hasPending ? '审核正文' : 'AI 生成正文'}</button>}
              </div>
            );
          })}
        </section>)}
        <div className="flex gap-3 pt-1">{panel('write', '写作台')}{panel('plot', labels.chapterOutline)}</div>
      </>}
        </div>
      </div>
    </fieldset>
  </div>;
}
