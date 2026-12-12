import React, { Suspense, lazy, useState, useRef, useEffect, useLayoutEffect } from 'react';
import { Project, Chapter } from '../types';
import type { SpeechOccasion } from '../types';
import { occasions } from '../utils/character-voice';
import { newChapter, newVolume } from '../storage';
import { orderChapters, confirmVolumeOutlinesReviewed } from '../planning';
import { useAIActivity } from './AIActivity';
import { continueWriting, generateDialogue, generateScene, resolveWritingFocus, rewriteSelection, type WritingRequestOptions } from '../generation';
import WritingReviewDialog, { useWritingReview } from './WritingReviewDialog';
import CandidateExplanation from './CandidateExplanation';
import { currentGenerationUsage } from '../llm';
import { cacheLabel, type LLMUsage } from '../services/llm-usage';
import { usePresetDisplay } from './PresetDisplay';
import { hasConfiguredLLM } from '../llm';
import { Plus, Wand2, MessageSquare, Loader2, BookOpen, PenLine, ChevronDown, ChevronRight, Copy, Check, Trash2, Download, Maximize2, Minimize2, History, Sparkles, Database, ArrowRight, X, GitCompare, Layers, RotateCcw } from 'lucide-react';
import { useProjectSession } from '../store/ProjectStoreContext';
import { captureWritingBase, checkWritingBase, createChapterContentCandidate, capturePlanningBase, savePlanningCandidate, saveDraftCandidate } from '../services/ai-candidate-helpers';
import { candidateService } from '../services/candidate-service';
import CandidateBanner from './CandidateBanner';
import {
  appendSectionContent,
  draftSection,
  draftWebEpisode,
  generateChapterSections,
  mergeChapterSections,
} from '../services/section-writer';
import { db } from '../database/db';
import {
  getEffectiveChapterTargetLength,
  getRecommendedSectionCount,
  getWritingMode,
  unitLabels,
} from '../utils/writing-mode';
import {
  groupChaptersByVolume,
  readLastWritingLocation,
  resolveInitialWritingSelection,
  saveLastWritingLocation,
} from '../utils/writing-tree';
import { resolveCenterEditorBarState, resolveDefaultAiMode } from '../utils/writing-editor-actions';
import { extractSingleChapterMemory, getChapterMemoryDiff, type ChapterMemoryDiffInfo } from '../services/memory-extract-workflow';
import { versionService } from '../services/version-service';
import { applySelectionReplacement, computeCompactDiff, computeParagraphDiff } from '../utils/text-diff';
import { deaiPolish } from '../services/deai-service';
import { deaiConfigStore } from '../services/deai-config-store';
import type { DeaiAnalysis } from '../utils/deai-rules';
import { promptConfigStore } from '../services/prompt-config-store';
import { NARRATIVE_VOICE_OPTIONS, type NarrativeVoice } from '../utils/prompt-presets';
import ModuleModelPicker from './ModuleModelPicker';
import VersionHistory from './VersionHistory';

interface Props {
  project: Project;
  onChange: (p: Project) => void;
  onNavigate?: (view: string) => void;
  onOpenChatForChapter?: (chapterId: string) => void;
  initialChapterId?: string;
  onConsumeInitialChapter?: () => void;
}

type AIMode = 'section' | 'continue' | 'dialogue' | 'scene' | 'rewrite';
type DeaiViewMode = 'diff' | 'split' | 'after';
type DeaiSourceKind = 'ai_result' | 'selection' | 'chapter';
interface TextSelection { start: number; end: number; text: string; }

const ChapterMemoryDiffModal = lazy(() => import('./ChapterMemoryDiffModal'));
const AUTO_EXTRACT_ON_COMPLETE_KEY = 'ln_auto_extract_memory_on_complete';

function readAutoExtractPreference(): boolean {
  try {
    if (typeof globalThis.localStorage === 'undefined') return true;
    const raw = globalThis.localStorage.getItem(AUTO_EXTRACT_ON_COMPLETE_KEY);
    return raw === null ? true : raw === 'true';
  } catch (error) {
    void error;
    return true;
  }
}

export default function WritingPanel({ project, onChange, onNavigate, onOpenChatForChapter, initialChapterId, onConsumeInitialChapter }: Props) {
  const activity = useAIActivity();
  const session = useProjectSession();
  const initialSelection = resolveInitialWritingSelection(project, initialChapterId, readLastWritingLocation(project.id));
  const [selectedId, setSelectedId] = useState<string | null>(initialSelection.chapterId);
  const [expandedVolumeIds, setExpandedVolumeIds] = useState<Set<string>>(() => new Set(initialSelection.expandedVolumeIds));
  const lastProjectIdRef = useRef(project.id);
  const initialChapter = project.chapters.find(c => c.id === initialSelection.chapterId) ?? null;
  const [aiMode, setAiMode] = useState<AIMode>(() => resolveDefaultAiMode(initialChapter, getWritingMode(project)));
  const [aiInput, setAiInput] = useState('');
  const [contextMode, setContextMode] = useState<'auto' | 'assisted' | 'professional'>('auto');
  const [inputBudget, setInputBudget] = useState('');
  const { pending, requestReview } = useWritingReview();
  const [speakerId, setSpeakerId] = useState('');
  const [aiSceneId, setAiSceneId] = useState('');
  const [occasion, setOccasion] = useState<SpeechOccasion>('general');
  const [povEntityId, setPovEntityId] = useState('');
  const [disclosure, setDisclosure] = useState<'pov_only' | 'pov_plus_tagged' | 'omniscient'>('pov_only');
  const [flashbackEnabled, setFlashbackEnabled] = useState(false);
  const [flashbackChapterId, setFlashbackChapterId] = useState('');
  const [flashbackTimelineId, setFlashbackTimelineId] = useState('main');
  const [flashbackOrder, setFlashbackOrder] = useState('');
  const [aiResult, setAiResult] = useState('');
  const [draftUsage, setDraftUsage] = useState<LLMUsage>();
  const [resultChapterId, setResultChapterId] = useState<string | null>(null);
  const [aiLoading, setAiLoading] = useState(false);
  const [accepting, setAccepting] = useState(false);
  const [acceptError, setAcceptError] = useState('');
  const [copied, setCopied] = useState(false);
  const [aiOpen, setAiOpen] = useState(false);
  const [immersive, setImmersive] = useState(false);
  const [candidateId, setCandidateId] = useState<string>();
  const [historyOpen, setHistoryOpen] = useState(false);
  const [selection, setSelection] = useState<TextSelection | null>(null);
  const [rewriteOriginal, setRewriteOriginal] = useState('');
  const [extractingMemory, setExtractingMemory] = useState(false);
  const [memoryNotice, setMemoryNotice] = useState('');
  const [autoExtractOnComplete, setAutoExtractOnComplete] = useState<boolean>(readAutoExtractPreference);
  const [chapterDiffInfo, setChapterDiffInfo] = useState<ChapterMemoryDiffInfo | null>(null);
  const [diffModalOpen, setDiffModalOpen] = useState(false);
  const [diffRefreshTick, setDiffRefreshTick] = useState(0);
  const [deaiBaseText, setDeaiBaseText] = useState('');
  const [deaiResult, setDeaiResult] = useState('');
  const [deaiLoading, setDeaiLoading] = useState(false);
  const [deaiBeforeAnalysis, setDeaiBeforeAnalysis] = useState<DeaiAnalysis | null>(null);
  const [deaiAfterAnalysis, setDeaiAfterAnalysis] = useState<DeaiAnalysis | null>(null);
  const [deaiCandidateId, setDeaiCandidateId] = useState<string>();
  const [deaiViewMode, setDeaiViewMode] = useState<DeaiViewMode>('diff');
  const [deaiSourceKind, setDeaiSourceKind] = useState<DeaiSourceKind>('ai_result');
  const [deaiSelectionSnapshot, setDeaiSelectionSnapshot] = useState<TextSelection | null>(null);
  const [quickBannedInput, setQuickBannedInput] = useState('');
  const [quickBanScope, setQuickBanScope] = useState<'project' | 'global'>('project');
  const [promptTick, setPromptTick] = useState(0);
  const [activeSectionSceneId, setActiveSectionSceneId] = useState<string | undefined>(undefined);
  const [autoChainNextSection, setAutoChainNextSection] = useState(false);
  const [sectionSplitCandidateId, setSectionSplitCandidateId] = useState<string | undefined>(undefined);
  const [splittingSections, setSplittingSections] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const aiPreviewRef = useRef<HTMLDivElement>(null);

  void promptTick;
  const promptWorkspace = promptConfigStore.getEffective(project.id, project.lang);
  const { label, voiceLabel } = usePresetDisplay();
  const writingMode = getWritingMode(project);
  const labels = unitLabels(writingMode);
  const effectiveTargetLength = getEffectiveChapterTargetLength(project);

  useEffect(() => {
    if (lastProjectIdRef.current !== project.id) {
      lastProjectIdRef.current = project.id;
      const next = resolveInitialWritingSelection(project, initialChapterId, readLastWritingLocation(project.id));
      setSelectedId(next.chapterId);
      setExpandedVolumeIds(new Set(next.expandedVolumeIds));
      const nextChapter = project.chapters.find(c => c.id === next.chapterId) ?? null;
      setAiMode(resolveDefaultAiMode(nextChapter, getWritingMode(project)));
      if (initialChapterId && next.chapterId === initialChapterId) onConsumeInitialChapter?.();
      return;
    }
    if (initialChapterId && project.chapters.some(c => c.id === initialChapterId)) {
      const target = project.chapters.find(c => c.id === initialChapterId)!;
      const groupKey = project.volumes.some(v => v.id === target.volumeId) ? target.volumeId : '__unassigned__';
      setSelectedId(initialChapterId);
      setExpandedVolumeIds(prev => {
        if (prev.has(groupKey)) return prev;
        const next = new Set(prev);
        next.add(groupKey);
        return next;
      });
      onConsumeInitialChapter?.();
    }
  }, [initialChapterId, onConsumeInitialChapter, project]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
        event.preventDefault();
        void session.saveNow().catch(session.onError);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [session]);

  const selected = project.chapters.find(c => c.id === selectedId);
  useEffect(() => {
    setSpeakerId(''); setAiSceneId(''); setPovEntityId(''); setDisclosure('pov_only');
    setFlashbackEnabled(false); setFlashbackOrder(''); setFlashbackTimelineId('main'); setFlashbackChapterId('');
  }, [project.id, selectedId]);
  const speaker = speakerId ? project.characters.find(c => c.id === speakerId)
    : project.characters.length === 1 ? project.characters[0] : undefined;
  const selectedVolume = selected ? project.volumes.find(v => v.id === selected.volumeId) : undefined;
  const selectedScenes = selected?.scenes ?? [];
  const nextUndraftedScene = selectedScenes.find(s => !s.drafted);
  const activeTargetScene = (aiSceneId ? selectedScenes.find(s => s.id === aiSceneId) : undefined)
    ?? nextUndraftedScene
    ?? selectedScenes[0];
  const focus = selected && (aiMode !== 'section' || activeTargetScene || writingMode === 'web') ? resolveWritingFocus(project, selected, {
    disclosure, sceneId: aiMode === 'section' ? activeTargetScene?.id : aiSceneId, povEntityId,
  }) : undefined;
  useEffect(() => {
    setOccasion('general');
  }, [project.id, selectedId, focus?.scene?.id, flashbackEnabled, flashbackTimelineId, flashbackOrder]);
  const activeTargetSectionLength = activeTargetScene
    ? Math.max(300, Math.round(
        activeTargetScene.targetLength
          ?? Math.max(500, Math.round(effectiveTargetLength / Math.max(1, selectedScenes.length))),
      ))
    : undefined;
  const draftedSectionCount = selectedScenes.filter(s => Boolean(s.drafted)).length;
  const hasSelectedStale = Boolean(selected?.outlineStale || selectedVolume?.outlineStale);
  const totalWords = project.chapters.reduce((s, c) => s + c.wordCount, 0);
  const writtenChapterCount = project.chapters.filter(c => c.content.trim().length > 0).length;
  const volumeGroups = groupChaptersByVolume(project.volumes, project.chapters);

  useEffect(() => {
    if (!selected) return;
    saveLastWritingLocation(project.id, { chapterId: selected.id, volumeId: selected.volumeId });
    const groupKey = project.volumes.some(v => v.id === selected.volumeId) ? selected.volumeId : '__unassigned__';
    setExpandedVolumeIds(prev => {
      if (prev.has(groupKey)) return prev;
      const next = new Set(prev);
      next.add(groupKey);
      return next;
    });
  }, [project.id, project.volumes, selected?.id, selected?.volumeId]);

  const toggleVolumeExpanded = (volumeId: string) => {
    setExpandedVolumeIds(prev => {
      const next = new Set(prev);
      if (next.has(volumeId)) next.delete(volumeId);
      else next.add(volumeId);
      return next;
    });
  };

  useEffect(() => {
    let cancelled = false;
    if (!selected?.id) {
      setChapterDiffInfo(null);
      return;
    }
    const timer = window.setTimeout(() => {
      void getChapterMemoryDiff(project.id, selected.id, selected.content)
        .then(info => {
          if (!cancelled) setChapterDiffInfo(info);
        })
        .catch(err => {
          void err;
          if (!cancelled) setChapterDiffInfo(null);
        });
    }, 400);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [project.id, selected?.id, selected?.content, diffRefreshTick]);

  const captureSelection = () => {
    const el = textareaRef.current;
    if (!el) return;
    const { selectionStart, selectionEnd, value } = el;
    if (selectionEnd > selectionStart) {
      const text = value.slice(selectionStart, selectionEnd);
      if (text.trim()) {
        setSelection({ start: selectionStart, end: selectionEnd, text });
        return;
      }
    }
    if (aiMode !== 'rewrite') setSelection(null);
  };

  const addChapter = () => {
    const volume = project.volumes.find(v => v.id === selected?.volumeId) || project.volumes[0] || { ...newVolume(1), title: `第1${labels.volume}` };
    const ch = { ...newChapter(project.chapters.length + 1, volume.id), title: `第${project.chapters.length + 1}${labels.chapter}` };
    const updated = { ...project, volumes: project.volumes.length ? project.volumes : [volume], chapters: [...project.chapters, ch] };
    onChange({ ...updated, chapters: orderChapters(updated) });
    setSelectedId(ch.id);
    setExpandedVolumeIds(prev => {
      const next = new Set(prev);
      next.add(volume.id);
      return next;
    });
  };

  const deleteChapter = (id: string) => {
    if (!window.confirm(`确定删除这一${labels.chapter}？已有正文版本仍可从备份与版本记录中恢复。`)) return;
    const removed = project.chapters.find(c => c.id === id);
    const chapters = project.chapters
      .filter(c => c.id !== id)
      .map((c, i) => ({ ...c, number: i + 1 }));
    onChange({ ...project, chapters });
    if (selectedId === id) {
      const sameVolFallback = removed ? chapters.find(c => c.volumeId === removed.volumeId) : undefined;
      setSelectedId(sameVolFallback?.id ?? chapters[0]?.id ?? null);
    }
  };

  const updateContent = (content: string) => {
    if (!selected) return;
    const wordCount = content.replace(/\s/g, '').length;
    if (selection && content.slice(selection.start, selection.end) !== selection.text) {
      setSelection(null);
    }
    onChange({ ...project, chapters: project.chapters.map(c => c.id === selected.id ? { ...c, content, wordCount } : c) });
  };

  const exportTxt = () => {
    const content = project.chapters
      .filter(c => c.content)
      .map(c => {
        const volume = project.volumes.find(v => v.id === c.volumeId);
        const firstInVolume = project.chapters.find(ch => ch.volumeId === c.volumeId && ch.content)?.id === c.id;
        return `${firstInVolume && volume ? `第${volume.number}${labels.volume}　${volume.title}\n\n` : ''}第${c.number}${labels.chapter}　${c.title}\n\n${c.content}`;
      })
      .join('\n\n\n');
    if (!content) { alert('暂无正文内容可导出'); return; }
    const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `${project.title}.txt`;
    a.click();
    URL.revokeObjectURL(a.href);
  };

  const resetDeaiState = () => {
    setDeaiBaseText('');
    setDeaiResult('');
    setDeaiBeforeAnalysis(null);
    setDeaiAfterAnalysis(null);
    setDeaiCandidateId(undefined);
    setDeaiSelectionSnapshot(null);
  };

  const handleQuickTargetLengthChange = (rawVal: number) => {
    const clamped = Math.max(300, Math.min(50000, Math.round(rawVal || effectiveTargetLength)));
    if (writingMode === 'web') {
      onChange({ ...project, webSerial: { ...project.webSerial, episodeTargetLength: clamped } });
    } else {
      onChange({ ...project, chapterTargetLength: clamped });
    }
  };

  const triggerQuickSplitSections = async () => {
    if (!selected) return;
    const release = activity.begin('写作台智能拆节', { chapterId: selected.id, volumeId: selected.volumeId });
    if (!release) return;
    setResultChapterId(selected.id);
    setSplittingSections(true);
    setSectionSplitCandidateId(undefined);
    setAiResult('');
    try {
      const base = await capturePlanningBase(session, project);
      const planned = await generateChapterSections(project, selected, {
        chapterTargetLength: effectiveTargetLength,
      });
      const nextProject = mergeChapterSections(project, selected.id, planned);
      const cid = await savePlanningCandidate(session, nextProject, 'chapter_sections', base, undefined, selected.id);
      setSectionSplitCandidateId(cid);
    } catch (e) {
      setAiResult(`错误：${e instanceof Error ? e.message : 'AI 拆节失败'}`);
    } finally {
      setSplittingSections(false);
      release();
    }
  };

  const runAI = async (overrideChapter?: Chapter, overrideSectionSceneId?: string, overrideProject?: Project) => {
    const activeProject = overrideProject ?? project;
    const targetChapter = overrideChapter ?? selected;
    if (!targetChapter) return;
    const release = activity.begin(undefined, { chapterId: targetChapter.id, volumeId: targetChapter.volumeId });
    if (!release) return;
    setResultChapterId(targetChapter.id);
    setAcceptError('');
    setAiLoading(true); setAiResult(''); setCandidateId(undefined); setRewriteOriginal(''); setActiveSectionSceneId(undefined); resetDeaiState();
    try {
      await session.saveNow();
      const currentProject = overrideProject ?? session.getCurrent() ?? activeProject;
      const latestChapter = currentProject.chapters.find(c => c.id === targetChapter.id) ?? targetChapter;
      const volume = currentProject.volumes.find(v => v.id === latestChapter.volumeId);
      if (latestChapter.outlineStale || volume?.outlineStale) throw new Error(`上层规划已修改，请先在${labels.volumeOutline}和${labels.chapterOutline}模块复核后再生成`);
      const onDelta = (_delta: string, accumulated: string) => setAiResult(accumulated);
      const directives = promptConfigStore.buildWritingDirectives(currentProject.id, currentProject.lang);
      const chained = Boolean(overrideProject && overrideSectionSceneId);
      const checked = resolveWritingFocus(currentProject, latestChapter, {
        disclosure: chained ? 'pov_only' : disclosure,
        sceneId: overrideSectionSceneId || aiSceneId || (aiMode === 'section' ? activeTargetScene?.id : undefined),
        povEntityId: chained ? undefined : povEntityId,
      });
      if (checked.issue && (aiMode !== 'section' || latestChapter.scenes.length || writingMode === 'web')) throw new Error(checked.issue);
      const base = await captureWritingBase(currentProject.id, latestChapter);
      const saveDraft = (task: string, content: string, generated: string, sectionId?: string) => session.runExclusive(async () => {
        const usage = currentGenerationUsage();
        const range = task === 'rewrite_selection' && selection ? { start: selection.start, end: selection.end } : undefined;
        const id = await createChapterContentCandidate(session, base.projectId, base.id, task, content, generated, sectionId, base, range);
        await session.reload();
        setCandidateId(id);
        setDraftUsage(usage);
      });
      const parsedFlashbackOrder = flashbackOrder.trim() !== '' ? Number(flashbackOrder) : NaN;
      if (!chained && flashbackEnabled && !Number.isSafeInteger(parsedFlashbackOrder)) throw new Error('请指定回忆发生的时间');
      const anchoredFlashbackChapter = flashbackChapterId
        ? currentProject.chapters.find(c => c.id === flashbackChapterId)
        : undefined;
      const timeOverride: WritingRequestOptions = {
        occasion: chained ? 'general' : occasion,
        review: contextMode === 'auto' ? undefined : async review => {
          const selection = await requestReview(release.signal, activity.setStatus)(review);
          if (selection !== null) await checkWritingBase(base);
          return release.signal.aborted ? null : selection;
        },
        inputBudget: contextMode === 'professional' && inputBudget ? Number(inputBudget) : undefined,
        ...(!chained && flashbackEnabled ? {
            storyTime: {
              timelineId: flashbackTimelineId.trim() || 'main',
              order: Math.trunc(parsedFlashbackOrder),
              label: anchoredFlashbackChapter
                ? `第${anchoredFlashbackChapter.number}${labels.chapter}·${anchoredFlashbackChapter.title}（回忆）`
                : '回忆时刻',
            },
            isFlashback: true,
            cutoffChapterNumber: anchoredFlashbackChapter?.number,
          } : {}),
      };

      const currentMode = getWritingMode(currentProject);

      let result = '';
      if (aiMode === 'section') {
        const sectionScene = checked.scene;
        if (sectionScene) {
          result = await draftSection(currentProject, latestChapter, sectionScene.id, {
            instruction: aiInput,
            disclosure: chained ? 'pov_only' : disclosure,
            povEntityId: checked.narrator?.id,
            onDelta,
            promptDirectives: directives,
            timeOverride,
          });
          setAiResult(result);
          const fullContent = appendSectionContent(latestChapter.content, result);
          setActiveSectionSceneId(sectionScene.id);
          await saveDraft('section_draft', fullContent, result, sectionScene.id);
        } else if (currentMode === 'web') {
          result = await draftWebEpisode(currentProject, latestChapter, {
            instruction: aiInput,
            disclosure,
            povEntityId: povEntityId || undefined,
            onDelta,
            promptDirectives: directives,
            timeOverride,
          });
          setAiResult(result);
          const fullContent = appendSectionContent(latestChapter.content, result);
          await saveDraft('chapter_draft', fullContent, result);
        } else {
          throw new Error('本章还没有拆节，请先点击「AI 自动拆节」，或切换到续写/场景模式。');
        }
      } else if (aiMode === 'continue') {
        const explicitScene = aiSceneId ? latestChapter.scenes?.find(s => s.id === aiSceneId) : undefined;
        result = await continueWriting(currentProject, latestChapter, aiInput, disclosure, aiSceneId || undefined, povEntityId || undefined, onDelta, directives, timeOverride, explicitScene?.targetLength);
        setAiResult(result);
        const fullContent = latestChapter.content ? `${latestChapter.content}\n\n${result}` : result;
        await saveDraft(aiMode, fullContent, result);
      } else if (aiMode === 'dialogue') {
        if (!speaker) throw new Error('请选择发言角色');
        result = await generateDialogue(currentProject, speaker.name, aiInput, latestChapter, disclosure, aiSceneId || undefined, onDelta, directives, timeOverride, { speakerId: speaker.id, povEntityId });
        setAiResult(result);
        const fullContent = latestChapter.content ? `${latestChapter.content}\n\n${result}` : result;
        await saveDraft(aiMode, fullContent, result);
      } else if (aiMode === 'rewrite') {
        if (!selection || !selection.text.trim()) throw new Error('请先在左侧正文框中选中需要改写的片段');
        result = await rewriteSelection(currentProject, latestChapter, selection.text, aiInput, disclosure, aiSceneId || undefined, povEntityId || undefined, onDelta, directives, timeOverride);
        setAiResult(result);
        const fullContent = applySelectionReplacement(latestChapter.content, selection.start, selection.end, selection.text, result);
        setRewriteOriginal(selection.text);
        await saveDraft('rewrite_selection', fullContent, result);
      } else {
        const explicitScene = aiSceneId ? latestChapter.scenes?.find(s => s.id === aiSceneId) : undefined;
        result = await generateScene(currentProject, aiInput, latestChapter, disclosure, aiSceneId || undefined, povEntityId || undefined, onDelta, directives, timeOverride, explicitScene?.targetLength);
        setAiResult(result);
        const fullContent = latestChapter.content ? `${latestChapter.content}\n\n${result}` : result;
        await saveDraft(aiMode, fullContent, result);
      }
    } catch (e: any) {
      setAiResult(e.name === 'AbortError' || release.signal.aborted ? '' : '错误：' + e.message);
    } finally { setAiLoading(false); release(); }
  };

  const maybeChainNextSection = async (acceptedChapterId: string, acceptedSceneId?: string) => {
    if (aiMode !== 'section' || !autoChainNextSection || !acceptedSceneId) return;
    const latestScenes = await db.scenes.where('chapterId').equals(acceptedChapterId).and(scene => scene.projectId === project.id).sortBy('order');
    const nextScene = latestScenes.find(s => !s.drafted);
    const latestProject = session.getCurrent();
    const latestChapter = latestProject?.chapters.find(c => c.id === acceptedChapterId);
    if (nextScene && latestProject && latestChapter) {
      setAiSceneId(nextScene.id);
      setOccasion('general');
      setPovEntityId('');
      setDisclosure('pov_only');
      setFlashbackEnabled(false);
      void runAI(latestChapter, nextScene.id, latestProject);
    }
  };

  const insertResult = async () => {
    if (accepting || !selected || !candidateId || selected.id !== resultChapterId || aiResult.startsWith('错误：')) return;
    const acceptedChapterId = selected.id;
    const acceptedSceneId = activeSectionSceneId;
    setAccepting(true);
    setAcceptError('');
    try {
      await session.runExclusive(async () => {
        await session.saveNow();
        const acceptedCandidate = await candidateService.accept(candidateId);
        await session.reload();
        const reloadedChapter = session.getCurrent()?.chapters.find(c => c.id === acceptedChapterId);
        if (!reloadedChapter || !reloadedChapter.content.trim()) {
          throw new Error('候选已提交，但重新读取章节正文为空，已保留生成预览供复制或重试。');
        }
        void acceptedCandidate;
      });
      setSelectedId(acceptedChapterId);
      setAiResult(''); setCandidateId(undefined); setResultChapterId(null); setSelection(null); setRewriteOriginal(''); setActiveSectionSceneId(undefined); resetDeaiState();
      await maybeChainNextSection(acceptedChapterId, acceptedSceneId);
    } catch (error) {
      setAcceptError(error instanceof Error ? error.message : '接受候选失败，请重试。');
      session.onError(error);
    } finally {
      setAccepting(false);
    }
  };

  const buildDeaiFullContent = (
    chapter: Chapter,
    polished: string,
    sourceKind: DeaiSourceKind,
    selectionSnap: TextSelection | null,
    sectionSceneId?: string,
  ): string => {
    if (sourceKind === 'chapter') return polished;
    if ((sourceKind === 'selection' || aiMode === 'rewrite') && selectionSnap) {
      return applySelectionReplacement(chapter.content, selectionSnap.start, selectionSnap.end, selectionSnap.text, polished);
    }
    if (sectionSceneId) return appendSectionContent(chapter.content, polished);
    return chapter.content ? `${chapter.content}\n\n${polished}` : polished;
  };

  const runDeaiPolish = async (
    targetText: string,
    sourceKind: DeaiSourceKind,
    selectionSnap: TextSelection | null = selection,
  ) => {
    if (!selected || !targetText.trim()) return;
    const targetChapterId = selected.id;
    const release = activity.begin(undefined, { chapterId: selected?.id, volumeId: selected?.volumeId });
    if (!release) return;
    setResultChapterId(targetChapterId);
    setAcceptError('');
    setDeaiLoading(true);
    setDeaiSourceKind(sourceKind);
    setDeaiSelectionSnapshot(selectionSnap);
    setDeaiBaseText(targetText);
    setDeaiResult('');
    setDeaiBeforeAnalysis(null);
    setDeaiAfterAnalysis(null);
    setDeaiCandidateId(undefined);
    try {
      await session.saveNow();
      const currentProject = session.getCurrent() ?? project;
      const latestChapter = currentProject.chapters.find(c => c.id === targetChapterId) ?? selected;
      const base = await captureWritingBase(currentProject.id, latestChapter);
      const outcome = await deaiPolish({
        project: currentProject,
        text: targetText,
        chapter: latestChapter,
        signal: release.signal,
        onDelta: (_delta, accumulated) => setDeaiResult(accumulated),
      });
      setDeaiResult(outcome.polished);
      setDeaiBeforeAnalysis(outcome.before);
      setDeaiAfterAnalysis(outcome.after);
      const sectionIdForDeai = sourceKind === 'ai_result' ? activeSectionSceneId : undefined;
      const fullContent = buildDeaiFullContent(latestChapter, outcome.polished, sourceKind, selectionSnap, sectionIdForDeai);
      setDeaiCandidateId(
        await saveDraftCandidate(session, base, 'deai_polish', fullContent, outcome.polished, sectionIdForDeai),
      );
    } catch (error: any) {
      if (!release.signal.aborted) {
        setDeaiResult(`错误：${error instanceof Error ? error.message : String(error)}`);
      }
    } finally {
      setDeaiLoading(false);
      release();
    }
  };

  const acceptDeaiResult = async () => {
    if (accepting || !selected || !deaiCandidateId || selected.id !== resultChapterId || deaiResult.startsWith('错误：')) return;
    const acceptedChapterId = selected.id;
    const acceptedSceneId = deaiSourceKind === 'ai_result' ? activeSectionSceneId : undefined;
    setAccepting(true);
    setAcceptError('');
    try {
      await session.runExclusive(async () => {
        await session.saveNow();
        const acceptedCandidate = await candidateService.accept(deaiCandidateId);
        await session.reload();
        const reloadedChapter = session.getCurrent()?.chapters.find(c => c.id === acceptedChapterId);
        if (!reloadedChapter || !reloadedChapter.content.trim()) {
          throw new Error('去 AI 味候选已提交，但重新读取章节正文为空，已保留去味预览供复制或重试。');
        }
        void acceptedCandidate;
      });
      setSelectedId(acceptedChapterId);
      setAiResult(''); setCandidateId(undefined); setResultChapterId(null); setSelection(null); setRewriteOriginal(''); setActiveSectionSceneId(undefined); resetDeaiState();
      await maybeChainNextSection(acceptedChapterId, acceptedSceneId);
    } catch (error) {
      setAcceptError(error instanceof Error ? error.message : '接受去味稿失败，请重试。');
      session.onError(error);
    } finally {
      setAccepting(false);
    }
  };

  const addQuickBannedWordsAndRerun = async () => {
    if (!quickBannedInput.trim() || !deaiBaseText.trim()) return;
    deaiConfigStore.addBannedWords(
      quickBanScope === 'global' ? 'global' : { projectId: project.id },
      quickBannedInput,
    );
    setQuickBannedInput('');
    await runDeaiPolish(deaiBaseText, deaiSourceKind, deaiSelectionSnapshot);
  };

  const toggleAutoExtractOnComplete = () => {
    setAutoExtractOnComplete(prev => {
      const next = !prev;
      try {
        globalThis.localStorage?.setItem(AUTO_EXTRACT_ON_COMPLETE_KEY, String(next));
      } catch (error) {
        void error;
      }
      return next;
    });
  };

  const extractChapterMemory = async (
    mode: 'auto' | 'full' | 'incremental' = 'auto',
    override?: { chapterId: string; chapterNumber: number; content: string; trigger?: 'manual' | 'complete' },
  ) => {
    const targetChapterId = override?.chapterId ?? selected?.id;
    const targetChapterNumber = override?.chapterNumber ?? selected?.number;
    const targetContent = override?.content ?? selected?.content ?? '';
    if (!targetChapterId || !targetChapterNumber || !targetContent.trim()) return;
    const release = activity.begin(undefined, { chapterId: targetChapterId, volumeId: project.chapters.find(c => c.id === targetChapterId)?.volumeId });
    if (!release) return;
    setExtractingMemory(true);
    setMemoryNotice('');
    try {
      const ensureSnapshot = () => session.runExclusive(async () => {
        await session.saveNow();
        const latestProject = session.getCurrent();
        const latestChapter = latestProject?.chapters.find(c => c.id === targetChapterId) ?? selected;
        const current = latestChapter?.currentVersionId
          ? await versionService.getById(latestChapter.currentVersionId)
          : undefined;
        if (current && latestChapter && current.content === latestChapter.content) return current;
        const versionId = await versionService.createSnapshot(project.id, targetChapterId, 'manual_snapshot', '记忆提取前快照');
        await session.reload();
        const created = await versionService.getById(versionId);
        if (!created) throw new Error('无法读取已创建的章节版本快照');
        return created;
      });

      const snapshot = await ensureSnapshot();
      const result = await session.runExclusive(async () => {
        await session.saveNow();
        const extracted = await extractSingleChapterMemory(project.id, targetChapterId, {
          mode, signal: release.signal, ensureSnapshot: async () => snapshot,
        });
        await session.reload();
        return extracted;
      });

      if (result.skipReason === 'empty') {
        setMemoryNotice('本章没有正文，已跳过记忆提取。');
      } else if (result.skipped && result.skipReason === 'synced') {
        setMemoryNotice(`第${targetChapterNumber}章正文与上次记忆提取完全一致，无需重复提取。`);
      } else {
        const prefix = override?.trigger === 'complete' ? '已完稿并自动提取：' : '';
        const modeText = result.modeUsed === 'incremental' && result.diffSummary
          ? `增量 Diff（+${result.diffSummary.addedParagraphs}/-${result.diffSummary.removedParagraphs} 段）`
          : '全量';
        const warningText = result.warnings.length ? `（${result.warnings.join('；')}）` : '';
        setMemoryNotice(`${prefix}已从第${targetChapterNumber}章通过${modeText}提取 ${result.proposalCount} 条记忆候选${warningText}，请到候选审核中确认后入库。`);
      }
      setDiffModalOpen(false);
      setDiffRefreshTick(t => t + 1);
    } catch (error) {
      setMemoryNotice(release.signal.aborted ? '记忆提取已取消。' : '提取失败，正文已保留，可重新提取。');
      if (!release.signal.aborted) session.onError(error);
    } finally {
      setExtractingMemory(false);
      release();
    }
  };

  const toggleChapterComplete = () => {
    if (!selected) return;
    const willComplete = selected.status !== 'complete';
    onChange({
      ...project,
      chapters: project.chapters.map(chapter =>
        chapter.id === selected.id
          ? { ...chapter, status: willComplete ? 'complete' : 'draft' }
          : chapter,
      ),
    });
    if (willComplete && autoExtractOnComplete && selected.content.trim() && hasConfiguredLLM() && !aiLoading && !deaiLoading && !extractingMemory) {
      void extractChapterMemory('auto', {
        chapterId: selected.id,
        chapterNumber: selected.number,
        content: selected.content,
        trigger: 'complete',
      });
    }
  };

  const copyText = async (text: string) => {
    if (!text) return;
    await navigator.clipboard.writeText(text);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const aiModes = [
    { key: 'section' as AIMode, label: writingMode === 'web' ? '按话/节' : '按节', icon: Layers, placeholder: '输入本节附加要求（可留空直接按节纲写）……' },
    { key: 'continue' as AIMode, label: '续写', icon: PenLine, placeholder: '输入续写方向（可留空自动续写）……' },
    { key: 'rewrite' as AIMode, label: '改写', icon: Sparkles, placeholder: '输入改写要求（如：强化感官描写、节奏更紧凑、语气更克制）……' },
    { key: 'dialogue' as AIMode, label: '对话', icon: MessageSquare, placeholder: '描述情境：角色正在经历什么，情绪状态……' },
    { key: 'scene' as AIMode, label: '场景', icon: Wand2, placeholder: '描述场景：地点、时间、发生了什么、氛围……' },
  ];
  const rewriteDiff = !aiLoading && aiMode === 'rewrite' && rewriteOriginal && aiResult && !aiResult.startsWith('错误：')
    ? computeCompactDiff(rewriteOriginal, aiResult, 60)
    : undefined;
  const deaiParagraphDiff = !deaiLoading && deaiBaseText && deaiResult && !deaiResult.startsWith('错误：')
    ? computeParagraphDiff(deaiBaseText, deaiResult)
    : [];

  const isCurrentChapterResult = Boolean(selected && selected.id === resultChapterId);
  const barState = resolveCenterEditorBarState({
    chapterContent: selected?.content ?? '',
    aiResult,
    aiLoading,
    hasAiCandidate: Boolean(candidateId),
    deaiBaseText,
    deaiResult,
    deaiLoading,
    hasDeaiCandidate: Boolean(deaiCandidateId),
    isCurrentChapterResult,
    hasSelection: Boolean(selection?.text.trim()),
  });

  useEffect(() => {
    if ((aiLoading || deaiLoading) && aiPreviewRef.current) {
      aiPreviewRef.current.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
  }, [aiLoading, deaiLoading]);

  useLayoutEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    if (barState.mode === 'ai') {
      el.style.height = `${Math.min(420, Math.max(140, el.scrollHeight))}px`;
    } else {
      el.style.height = `${Math.max(460, el.scrollHeight + 24)}px`;
    }
  }, [selected?.id, selected?.content, barState.mode]);

  return (
    <div style={{ display: 'flex', height: '100%', width: '100%', minHeight: 0, minWidth: 0, overflow: 'hidden', position: 'relative' }}>

      {pending && <WritingReviewDialog {...pending} professional={contextMode === 'professional'} />}
      {/* 章节列表（沉浸模式隐藏） */}
      {!immersive && (
        <div style={{ width: 196, flexShrink: 0, minHeight: 0, borderRight: '1px solid #ede9e3', background: '#fafaf9', display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
          <div style={{ padding: '12px', borderBottom: '1px solid #ede9e3', display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexShrink: 0 }}>
            <div>
              <p style={{ fontSize: 12, fontWeight: 500, color: '#78716c' }}>{labels.chapter}</p>
              <p style={{ fontSize: 11, color: '#c4bfbb', marginTop: 2 }}>{totalWords.toLocaleString()} 字</p>
            </div>
            <button aria-label="添加正文章节" disabled={aiLoading || deaiLoading || accepting} onClick={addChapter} style={{ padding: 4, border: 'none', background: 'transparent', cursor: aiLoading || deaiLoading || accepting ? 'not-allowed' : 'pointer', color: '#e11d5a', opacity: aiLoading || deaiLoading || accepting ? 0.4 : 1 }}>
              <Plus size={14} />
            </button>
          </div>
          <div style={{ flex: 1, minHeight: 0, overflow: 'auto', padding: '6px' }} className="scrollbar-thin">
            {project.chapters.length === 0 && <p style={{ fontSize: 12, color: '#d6d3d1', textAlign: 'center', marginTop: 24 }}>点击 + 新建{labels.chapter}</p>}
            {volumeGroups.map(group => {
              const isExpanded = expandedVolumeIds.has(group.volumeId);
              const volHeading = group.volumeNumber !== undefined
                ? `第${group.volumeNumber}${labels.volume}${group.volumeTitle ? ` · ${group.volumeTitle}` : ''}`
                : group.volumeTitle;
              return (
                <div key={group.volumeId} style={{ marginBottom: 4 }}>
                  <button
                    type="button"
                    aria-expanded={isExpanded}
                    title={volHeading}
                    onClick={() => toggleVolumeExpanded(group.volumeId)}
                    style={{
                      width: '100%', display: 'flex', alignItems: 'center', gap: 4,
                      padding: '6px 6px', border: 'none', borderRadius: 6,
                      background: 'transparent', cursor: 'pointer', textAlign: 'left',
                      color: '#57534e', fontSize: 12, fontWeight: 600,
                    }}
                  >
                    {isExpanded ? <ChevronDown size={13} className="text-stone-400 shrink-0" /> : <ChevronRight size={13} className="text-stone-400 shrink-0" />}
                    <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{volHeading}</span>
                    <span style={{ fontSize: 10, color: '#a8a29e', fontWeight: 500, flexShrink: 0 }}>{group.chapters.length}</span>
                  </button>
                  {isExpanded && (
                    <div style={{ paddingLeft: 6, marginTop: 2 }}>
                      {group.chapters.length === 0 && (
                        <p style={{ fontSize: 11, color: '#d6d3d1', padding: '4px 8px' }}>暂无{labels.chapter}</p>
                      )}
                      {group.chapters.map(ch => (
                        <div
                          key={ch.id}
                          onClick={() => {
                            if (aiLoading || deaiLoading || accepting) return;
                            setSelectedId(ch.id); setAiResult(''); setResultChapterId(null); setCandidateId(undefined); setAcceptError(''); setSelection(null); setRewriteOriginal(''); setMemoryNotice(''); setActiveSectionSceneId(undefined); setSectionSplitCandidateId(undefined); resetDeaiState();
                          }}
                          className="chapter-card"
                          style={{
                            background: selectedId === ch.id ? 'rgba(225,29,90,0.08)' : undefined,
                            boxShadow: selectedId === ch.id ? 'inset 3px 0 0 #e11d5a' : undefined,
                            position: 'relative',
                            opacity: aiLoading || deaiLoading || accepting ? 0.65 : 1,
                            cursor: aiLoading || deaiLoading || accepting ? 'not-allowed' : 'pointer',
                          }}>
                          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 4 }}>
                            <p title={`第${ch.number}${labels.chapter} ${ch.title}`} style={{ fontSize: 12, fontWeight: 500, color: selectedId === ch.id ? '#e11d5a' : '#44403c', flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                              第{ch.number}{labels.chapter} {ch.title}
                            </p>
                            <button disabled={aiLoading || deaiLoading || accepting} onClick={e => { e.stopPropagation(); deleteChapter(ch.id); }}
                              style={{ padding: 2, border: 'none', background: 'transparent', cursor: 'pointer', color: '#d6d3d1', flexShrink: 0, opacity: 0 }}
                              className="delete-btn">
                              <Trash2 size={11} />
                            </button>
                          </div>
                          <p style={{ fontSize: 11, color: '#a8a29e', marginTop: 2 }}>{ch.wordCount.toLocaleString()} 字</p>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* 写作区 */}
      {selected ? (
        <div style={{ flex: 1, minHeight: 0, minWidth: 0, display: 'flex', overflow: 'hidden' }}>
          {/* 正文编辑器 */}
          <div style={{ flex: 1, minHeight: 0, minWidth: 0, display: 'flex', flexDirection: 'column', background: '#fff', overflow: 'hidden' }}>
            <div style={{ padding: '10px 24px', borderBottom: '1px solid #f5f5f4', display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexShrink: 0 }}>
              <h2 style={{ fontSize: 14, fontWeight: 600, color: '#1c1917' }}>
                {writingMode === 'web' && selectedVolume
                  ? `第${selectedVolume.number}篇 · 第${selected.number}话　${selected.title}`
                  : `第${selected.number}章　${selected.title}`}
                {writingMode === 'web' && (
                  <span style={{ marginLeft: 8, fontSize: 11, fontWeight: 400, color: '#a8a29e' }}>已写 {writtenChapterCount} 话</span>
                )}
              </h2>
              <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
                <span style={{ fontSize: 12, color: '#a8a29e' }}>{selected.wordCount.toLocaleString()} 字</span>
                {onOpenChatForChapter && (
                  <button onClick={() => onOpenChatForChapter(selected.id)}
                    title="带着本章上下文进入多轮 AI 创作讨论室"
                    style={{ display: 'flex', alignItems: 'center', gap: 4, padding: '5px 10px', border: '1px solid #ede9e3', borderRadius: 8, background: '#fff', color: '#78716c', fontSize: 12, cursor: 'pointer' }}>
                    <MessageSquare size={12} /> 讨论本章
                  </button>
                )}
                <button onClick={toggleChapterComplete}
                  title={selected.status === 'complete' ? '继续编辑本章' : autoExtractOnComplete ? '将本章标记为完稿并自动提取记忆候选' : '将本章标记为完稿'}
                  style={{ display: 'flex', alignItems: 'center', gap: 4, padding: '5px 10px', border: '1px solid #ede9e3', borderRadius: 8, background: selected.status === 'complete' ? '#ecfdf5' : '#fff', color: selected.status === 'complete' ? '#047857' : '#78716c', fontSize: 12, cursor: 'pointer' }}>
                  <Check size={12} /> {selected.status === 'complete' ? '已完稿' : '标记完稿'}
                </button>
                <button
                  onClick={toggleAutoExtractOnComplete}
                  title="切换：标记完稿时是否自动触发记忆提取（结果先进入候选审核区）"
                  style={{
                    display: 'flex', alignItems: 'center', gap: 4, padding: '5px 8px',
                    border: `1px solid ${autoExtractOnComplete ? '#a7f3d0' : '#ede9e3'}`, borderRadius: 8,
                    background: autoExtractOnComplete ? '#ecfdf5' : '#fff',
                    color: autoExtractOnComplete ? '#047857' : '#a8a29e',
                    fontSize: 11, cursor: 'pointer',
                  }}
                >
                  {autoExtractOnComplete ? '完稿自动提:开' : '完稿自动提:关'}
                </button>
                <button onClick={exportTxt} title="导出全文 TXT"
                  style={{ display: 'flex', alignItems: 'center', gap: 4, padding: '5px 10px', border: '1px solid #ede9e3', borderRadius: 8, background: '#fff', color: '#78716c', fontSize: 12, cursor: 'pointer' }}>
                  <Download size={12} /> 导出
                </button>
                {chapterDiffInfo?.syncStatus === 'modified' && (
                  <button
                    onClick={() => setDiffModalOpen(true)}
                    title={`正文相对上次记忆提取已变更（+${chapterDiffInfo.addedParagraphs}/-${chapterDiffInfo.removedParagraphs} 段），点击查看 Diff 对比并增量提取`}
                    style={{
                      display: 'flex', alignItems: 'center', gap: 4, padding: '5px 10px',
                      border: '1px solid #fcd34d', borderRadius: 8, background: '#fffbeb',
                      color: '#b45309', fontSize: 12, cursor: 'pointer', fontWeight: 500,
                    }}
                  >
                    <GitCompare size={12} />
                    变更对比 (+{chapterDiffInfo.addedParagraphs}/-{chapterDiffInfo.removedParagraphs})
                  </button>
                )}
                <button onClick={() => void extractChapterMemory('auto')} disabled={aiLoading || extractingMemory || !selected.content.trim()}
                  title={chapterDiffInfo?.syncStatus === 'modified' ? '正文已修改，点击按 Diff 增量提取变更部分记忆' : '从当前章节提取记忆候选'}
                  style={{ display: 'flex', alignItems: 'center', gap: 4, padding: '5px 10px', border: '1px solid #ede9e3', borderRadius: 8, background: '#fff', color: '#78716c', fontSize: 12, cursor: 'pointer', opacity: !selected.content.trim() ? 0.5 : 1 }}>
                  {extractingMemory ? <Loader2 size={12} className="animate-spin" /> : <Database size={12} />}
                  {chapterDiffInfo?.syncStatus === 'modified' ? '增量提取' : '提取记忆'}
                </button>
                <button onClick={() => setHistoryOpen(true)} title="查看版本历史"
                  style={{ display: 'flex', alignItems: 'center', gap: 4, padding: '5px 10px', border: '1px solid #ede9e3', borderRadius: 8, background: '#fff', color: '#78716c', fontSize: 12, cursor: 'pointer' }}>
                  <History size={12} /> 版本
                </button>
                <button onClick={() => setImmersive(!immersive)} title="沉浸模式"
                  style={{ padding: '5px 8px', border: '1px solid #ede9e3', borderRadius: 8, background: '#fff', color: '#78716c', cursor: 'pointer', display: 'flex', alignItems: 'center' }}>
                  {immersive ? <Minimize2 size={12} /> : <Maximize2 size={12} />}
                </button>
                <button onClick={() => setAiOpen(!aiOpen)}
                  style={{
                    display: 'flex', alignItems: 'center', gap: 4, padding: '5px 10px',
                    border: `1px solid ${aiOpen ? '#ffc7d8' : '#ede9e3'}`, borderRadius: 8,
                    background: aiOpen ? '#fff1f5' : '#fff', color: aiOpen ? '#e11d5a' : '#78716c',
                    fontSize: 12, cursor: 'pointer',
                  }}>
                  <Wand2 size={12} /> AI 助手
                </button>
              </div>
            </div>
            {memoryNotice && (
              <div role="status" style={{ padding: '8px 32px', background: '#ecfdf5', borderBottom: '1px solid #a7f3d0', color: '#065f46', fontSize: 12, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
                <span>{memoryNotice}</span>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  {onNavigate && (
                    <button onClick={() => onNavigate('candidates')} style={{ display: 'inline-flex', alignItems: 'center', gap: 4, padding: '3px 10px', borderRadius: 6, border: '1px solid #6ee7b7', background: '#fff', color: '#047857', fontSize: 12, cursor: 'pointer' }}>
                      前往候选审核 <ArrowRight size={11} />
                    </button>
                  )}
                  <button onClick={() => setMemoryNotice('')} title="关闭提示" style={{ border: 'none', background: 'transparent', color: '#047857', cursor: 'pointer', display: 'flex' }}><X size={13} /></button>
                </div>
              </div>
            )}
            <div style={{ flex: 1, minHeight: 0, overflowY: 'auto', padding: '24px 48px' }} className="scrollbar-thin">
              <div style={{ maxWidth: 820, margin: '0 auto', width: '100%', minHeight: '100%', display: 'flex', flexDirection: 'column' }}>
                {hasSelectedStale && selected && (
                  <div role="status" style={{ marginBottom: 16, padding: '10px 14px', borderRadius: 10, background: '#fffbeb', border: '1px solid #fde68a', color: '#92400e', fontSize: 12, display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
                    <span>上层规划曾有修改，当前{selectedVolume?.outlineStale ? labels.volumeOutline : ''}{selectedVolume?.outlineStale && selected?.outlineStale ? '与' : ''}{selected?.outlineStale ? labels.chapterOutline : ''}处于「待复核」状态，确认前会暂停 AI 生成。</span>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <button onClick={() => {
                        let next = selectedVolume?.outlineStale ? confirmVolumeOutlinesReviewed(project, selectedVolume.id, false) : project;
                        if (selected.outlineStale) {
                          next = { ...next, chapters: next.chapters.map(c => c.id === selected.id ? { ...c, outlineStale: false } : c) };
                        }
                        onChange(next);
                        if (aiResult.startsWith('错误：')) setAiResult('');
                      }} style={{ padding: '4px 10px', borderRadius: 6, border: 'none', background: '#d97706', color: '#fff', fontSize: 12, cursor: 'pointer', fontWeight: 500 }}>
                        确认规划无误，解除当前待复核
                      </button>
                      {onNavigate && (
                        <>
                          <button onClick={() => onNavigate('volumes')} style={{ padding: '4px 10px', borderRadius: 6, border: '1px solid #fcd34d', background: '#fff', color: '#92400e', fontSize: 12, cursor: 'pointer' }}>查看{labels.volumeOutline}</button>
                          <button onClick={() => onNavigate('plot')} style={{ padding: '4px 10px', borderRadius: 6, border: '1px solid #fcd34d', background: '#fff', color: '#92400e', fontSize: 12, cursor: 'pointer' }}>查看{labels.chapterOutline}</button>
                        </>
                      )}
                    </div>
                  </div>
                )}

                {(acceptError || barState.deaiError || barState.aiError) && (
                  <div role="alert" style={{ marginBottom: 16, padding: '10px 14px', borderRadius: 10, background: '#fff1f2', border: '1px solid #fecdd3', color: '#9f1239', fontSize: 12, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
                    <span>{acceptError || barState.deaiError || barState.aiError}</span>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0 }}>
                      {!acceptError && barState.deaiError && deaiBaseText && (
                        <button onClick={() => void runDeaiPolish(deaiBaseText, deaiSourceKind, deaiSelectionSnapshot)} style={{ padding: '4px 10px', borderRadius: 6, border: '1px solid #fda4af', background: '#fff', color: '#be123c', fontSize: 12, cursor: 'pointer' }}>
                          重试去味
                        </button>
                      )}
                      {!acceptError && barState.aiError && (
                        <button onClick={() => void runAI(selected, activeSectionSceneId)} style={{ padding: '4px 10px', borderRadius: 6, border: '1px solid #fda4af', background: '#fff', color: '#be123c', fontSize: 12, cursor: 'pointer' }}>
                          重试
                        </button>
                      )}
                      <button onClick={() => { if (acceptError) setAcceptError(''); else if (barState.deaiError) resetDeaiState(); else setAiResult(''); }} title="关闭错误提示" style={{ border: 'none', background: 'transparent', color: '#be123c', cursor: 'pointer', display: 'flex' }}>
                        <X size={13} />
                      </button>
                    </div>
                  </div>
                )}

                {barState.mode === 'deai' ? (
                  <div ref={aiPreviewRef} className="animate-fade-in" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                    <div style={{ padding: '12px 16px', borderRadius: 12, background: '#fffbeb', border: '1px solid #fde68a', display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                        <span style={{ fontSize: 13, fontWeight: 600, color: '#92400e' }}>
                          {deaiLoading ? '正在去 AI 味精修…' : '去 AI 味前后对比（未写入正典，确认后生效）'}
                        </span>
                        {deaiBeforeAnalysis && deaiAfterAnalysis && (
                          <span style={{ fontSize: 11, color: '#047857', background: '#ecfdf5', padding: '2px 8px', borderRadius: 999, border: '1px solid #a7f3d0' }}>
                            AI 味命中 {deaiBeforeAnalysis.totalHits} → {deaiAfterAnalysis.totalHits}
                          </span>
                        )}
                      </div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                        <ModuleModelPicker moduleKey="deai" compact />
                        <div style={{ display: 'flex', gap: 4 }}>
                          {(['diff', 'split', 'after'] as DeaiViewMode[]).map(mode => (
                            <button key={mode} onClick={() => setDeaiViewMode(mode)}
                              style={{
                                padding: '3px 9px', fontSize: 11, borderRadius: 6, border: '1px solid #fde68a', cursor: 'pointer',
                                background: deaiViewMode === mode ? '#fef3c7' : '#fff',
                                color: deaiViewMode === mode ? '#92400e' : '#78716c',
                                fontWeight: deaiViewMode === mode ? 600 : 400,
                              }}>
                              {mode === 'diff' ? '红删绿增' : mode === 'split' ? '原稿对照' : '仅看去味稿'}
                            </button>
                          ))}
                        </div>
                      </div>
                    </div>

                    {deaiBeforeAnalysis && deaiBeforeAnalysis.findings.length > 0 && (
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                        {deaiBeforeAnalysis.findings.slice(0, 8).map((item, idx) => (
                          <span key={idx} style={{ fontSize: 11, padding: '2px 8px', borderRadius: 999, background: '#fff7ed', color: '#9a3412', border: '1px solid #fed7aa' }}>
                            {item.label} ×{item.count}
                          </span>
                        ))}
                      </div>
                    )}

                    {deaiLoading || deaiViewMode === 'after' ? (
                      <div className="writing-area" style={{ fontSize: 16, color: '#1c1917', background: '#fafaf9', borderRadius: 12, padding: '18px 22px', border: '1px solid #ede9e3', whiteSpace: 'pre-wrap', lineHeight: 2.2, maxWidth: 'none' }}>
                        {deaiResult || '正在分析句式与禁用词…'}
                      </div>
                    ) : deaiViewMode === 'split' ? (
                      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: 12 }}>
                        <div style={{ padding: '14px 16px', borderRadius: 12, background: '#fef2f2', border: '1px solid #fecaca', fontSize: 14, color: '#7f1d1d', whiteSpace: 'pre-wrap', lineHeight: 2 }}>
                          <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 8 }}>去味前原稿</div>
                          {deaiBaseText}
                        </div>
                        <div style={{ padding: '14px 16px', borderRadius: 12, background: '#f0fdf4', border: '1px solid #bbf7d0', fontSize: 14, color: '#14532d', whiteSpace: 'pre-wrap', lineHeight: 2 }}>
                          <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 8 }}>去 AI 味后</div>
                          {deaiResult}
                        </div>
                      </div>
                    ) : (
                      <div className="writing-area" style={{ fontSize: 16, color: '#1c1917', background: '#fafaf9', borderRadius: 12, padding: '18px 22px', border: '1px solid #ede9e3', whiteSpace: 'pre-wrap', lineHeight: 2.2, maxWidth: 'none' }}>
                        {deaiParagraphDiff.map((row, idx) => (
                          <div key={idx} style={{
                            marginBottom: 6,
                            padding: row.kind === 'equal' ? 0 : '2px 8px',
                            borderRadius: 6,
                            background: row.kind === 'removed' ? '#fee2e2' : row.kind === 'added' ? '#dcfce7' : 'transparent',
                            color: row.kind === 'removed' ? '#991b1b' : row.kind === 'added' ? '#166534' : '#1c1917',
                            textDecoration: row.kind === 'removed' ? 'line-through' : 'none',
                          }}>
                            {row.text || '\u00A0'}
                          </div>
                        ))}
                      </div>
                    )}

                    {!deaiLoading && deaiBaseText && (
                      <div style={{ paddingTop: 10, borderTop: '1px dashed #ede9e3', display: 'flex', gap: 6, alignItems: 'center' }}>
                        <input
                          value={quickBannedInput}
                          onChange={e => setQuickBannedInput(e.target.value)}
                          placeholder="发现残留禁用词？输入后追加并重跑（逗号分隔）"
                          className="field-input"
                          style={{ flex: 1, fontSize: 12, padding: '6px 10px' }}
                        />
                        <select
                          value={quickBanScope}
                          onChange={e => setQuickBanScope(e.target.value as 'project' | 'global')}
                          className="field-input"
                          style={{ width: 76, fontSize: 12, padding: '6px 8px' }}
                        >
                          <option value="project">{label('本作', 'この作品')}</option>
                          <option value="global">{label('全局', '全作品')}</option>
                        </select>
                        <button
                          onClick={() => void addQuickBannedWordsAndRerun()}
                          disabled={!quickBannedInput.trim() || deaiLoading}
                          style={{ padding: '6px 12px', fontSize: 12, borderRadius: 8, border: '1px solid #fde68a', background: '#fffbeb', color: '#b45309', cursor: 'pointer', whiteSpace: 'nowrap' }}
                        >
                          追加并重跑
                        </button>
                      </div>
                    )}
                  </div>
                ) : (
                  <>
                    {(barState.hasProse || barState.mode !== 'ai') && (
                      <textarea
                        ref={textareaRef}
                        value={selected.content}
                        readOnly={aiLoading || deaiLoading || accepting}
                        onChange={e => updateContent(e.target.value)}
                        onSelect={captureSelection}
                        onMouseUp={captureSelection}
                        onKeyUp={captureSelection}
                        placeholder={'　　开始写作……\n\n　　每段首行缩进，保持第三人称过去时，善用五感描写。'}
                        className="writing-area"
                        style={{
                          width: '100%',
                          minHeight: barState.mode === 'ai' ? 140 : 460,
                          overflow: barState.mode === 'ai' ? 'auto' : 'hidden',
                          resize: 'none',
                          background: 'transparent',
                          border: 'none',
                          outline: 'none',
                          color: '#1c1917',
                        }}
                      />
                    )}

                    {barState.mode === 'ai' && (
                      <div
                        ref={aiPreviewRef}
                        className="animate-fade-in"
                        style={{
                          marginTop: barState.hasProse ? 20 : 0,
                          paddingTop: barState.hasProse ? 18 : 0,
                          borderTop: barState.hasProse ? '1px dashed #fda4af' : 'none',
                          display: 'flex',
                          flexDirection: 'column',
                          gap: 10,
                        }}
                      >
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                          <span style={{ fontSize: 12, fontWeight: 600, color: '#be123c' }}>
                            {aiLoading
                              ? 'AI 正在生成内容…'
                              : rewriteDiff
                                ? '选区改写对比（待接受）'
                                : 'AI 生成内容（待接受，尚未写入正文）'}
                          </span>
                          <span style={{ fontSize: 12, color: '#a8a29e' }}>
                            {aiResult.replace(/\s/g, '').length.toLocaleString()} 字
                          </span>
                        </div>
                        {rewriteDiff ? (
                          <div className="writing-area" style={{ fontSize: 16, color: '#1c1917', background: '#fff9fa', borderRadius: 12, padding: '16px 20px', border: '1px solid #fecdd3', whiteSpace: 'pre-wrap', lineHeight: 2.2, maxWidth: 'none' }}>
                            <span>{rewriteDiff.prefix}</span>
                            {rewriteDiff.removed && <del style={{ background: '#fee2e2', color: '#991b1b' }}>{rewriteDiff.removed}</del>}
                            {rewriteDiff.added && <ins style={{ background: '#dcfce7', color: '#166534', textDecoration: 'none' }}>{rewriteDiff.added}</ins>}
                            <span>{rewriteDiff.suffix}</span>
                          </div>
                        ) : (
                          <div
                            className="writing-area"
                            style={{
                              fontSize: 16,
                              color: '#1c1917',
                              background: barState.hasProse ? '#fff9fa' : 'transparent',
                              borderRadius: barState.hasProse ? 12 : 0,
                              padding: barState.hasProse ? '16px 20px' : '4px 0',
                              border: barState.hasProse ? '1px solid #fecdd3' : 'none',
                              whiteSpace: 'pre-wrap',
                              lineHeight: 2.3,
                              maxWidth: 'none',
                            }}
                          >
                            {aiResult || '正在等待 AI 返回正文…'}
                          </div>
                        )}
                      </div>
                    )}
                  </>
                )}
              </div>
            </div>

            {barState.showBar && barState.mode === 'ai' && project.lang === 'ja' && candidateId && !aiLoading && selected.id === resultChapterId && (
              <CandidateExplanation key={candidateId} projectId={project.id} text={aiResult} />
            )}
            {barState.showBar && (
              <div style={{ flexShrink: 0, padding: '10px 24px', borderTop: '1px solid #ede9e3', background: '#fafaf9', display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
                <div style={{ fontSize: 12, color: '#78716c', display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  {barState.mode === 'ai' && (
                    <span>{pending ? '尚未发送' : aiLoading ? '流式生成中…' : `AI 候选预览 · ${aiResult.replace(/\s/g, '').length.toLocaleString()} 字`}</span>
                  )}
                  {barState.mode === 'ai' && candidateId && !aiLoading && selected.id === resultChapterId && <span>
                    输入 {draftUsage?.inputTokens ?? '—'} / 输出 {draftUsage?.outputTokens ?? '—'} · {cacheLabel(draftUsage)}
                  </span>}
                  {barState.mode === 'deai' && (
                    <span>
                      {deaiLoading ? '去 AI 味精修中…' : '去 AI 味预览'}
                      {deaiBeforeAnalysis && deaiAfterAnalysis ? ` · AI 味 ${deaiBeforeAnalysis.totalHits} → ${deaiAfterAnalysis.totalHits}` : ''}
                    </span>
                  )}
                  {barState.mode === 'prose' && (
                    <span>
                      当前正文 {selected.wordCount.toLocaleString()} 字
                      {selection ? ` · 已选中 ${selection.text.replace(/\s/g, '').length} 字` : ''}
                    </span>
                  )}
                </div>

                <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
                  {barState.mode === 'prose' && selection && (
                    <button
                      onClick={() => { setAiOpen(true); setAiMode('rewrite'); }}
                      title="对当前选中的正文片段进行局部改写"
                      style={{ display: 'inline-flex', alignItems: 'center', gap: 4, padding: '6px 12px', border: '1px solid #ffc7d8', borderRadius: 8, background: '#fff1f5', color: '#e11d5a', fontSize: 12, cursor: 'pointer', fontWeight: 500 }}
                    >
                      <Sparkles size={12} /> 改写选区（{selection.text.replace(/\s/g, '').length} 字）
                    </button>
                  )}

                  {barState.showDeaiButton && (
                    <button
                      onClick={() => {
                        if (barState.mode === 'ai') {
                          void runDeaiPolish(aiResult, aiMode === 'rewrite' ? 'selection' : 'ai_result', aiMode === 'rewrite' ? selection : null);
                        } else {
                          void runDeaiPolish(selection ? selection.text : selected.content, selection ? 'selection' : 'chapter', selection);
                        }
                      }}
                      disabled={aiLoading || deaiLoading || accepting}
                      style={{ display: 'inline-flex', alignItems: 'center', gap: 4, padding: '6px 12px', border: '1px solid #fde68a', borderRadius: 8, background: '#fffbeb', color: '#b45309', fontSize: 12, cursor: 'pointer', fontWeight: 500 }}
                    >
                      {deaiLoading ? <Loader2 size={12} className="animate-spin" /> : <Sparkles size={12} />}
                      {barState.mode === 'prose' && selection ? '去选区 AI 味' : '去 AI 味'}
                    </button>
                  )}

                  {barState.showRewriteButton && (
                    <button
                      onClick={() => {
                        if (barState.mode === 'deai') {
                          void runDeaiPolish(deaiBaseText, deaiSourceKind, deaiSelectionSnapshot);
                        } else {
                          void runAI(selected, activeSectionSceneId);
                        }
                      }}
                      disabled={aiLoading || deaiLoading || accepting || splittingSections}
                      className="btn-ghost"
                      style={{ padding: '6px 12px', fontSize: 12 }}
                    >
                      <RotateCcw size={12} /> 重写
                    </button>
                  )}

                  {barState.showAcceptOriginalButton && (
                    <button
                      onClick={() => void insertResult()}
                      disabled={aiLoading || deaiLoading || accepting}
                      className="btn-ghost"
                      style={{ padding: '6px 12px', fontSize: 12 }}
                    >
                      改用原稿
                    </button>
                  )}

                  {barState.showCopyButton && (
                    <button
                      onClick={() => void copyText(barState.mode === 'deai' ? deaiResult : aiResult)}
                      className="btn-ghost"
                      style={{ padding: '6px 12px', fontSize: 12 }}
                    >
                      {copied ? <Check size={12} style={{ color: '#22c55e' }} /> : <Copy size={12} />}
                      {copied ? '已复制' : '复制'}
                    </button>
                  )}

                  {barState.showDiscardButton && (
                    <button
                      disabled={accepting}
                      onClick={() => {
                        setAcceptError('');
                        if (barState.mode === 'deai') {
                          resetDeaiState();
                        } else {
                          setAiResult('');
                          setCandidateId(undefined);
                          setRewriteOriginal('');
                          setActiveSectionSceneId(undefined);
                          setResultChapterId(null);
                        }
                      }}
                      className="btn-ghost"
                      style={{ padding: '6px 12px', fontSize: 12 }}
                    >
                      放弃
                    </button>
                  )}

                  {barState.showAcceptButton && (
                    <button
                      onClick={() => void (barState.mode === 'deai' ? acceptDeaiResult() : insertResult())}
                      disabled={aiLoading || deaiLoading || accepting}
                      className="btn-primary"
                      style={{ padding: '6px 14px', fontSize: 12 }}
                    >
                      {accepting ? <Loader2 size={12} className="animate-spin" /> : <Check size={12} />}
                      {accepting
                        ? '写入中…'
                        : barState.mode === 'deai'
                          ? '接受去味稿'
                          : aiMode === 'rewrite'
                            ? '接受替换'
                            : '接受'}
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>

          {/* AI 助手面板 */}
          {aiOpen && (
            <div style={{ width: 300, height: '100%', minHeight: 0, flexShrink: 0, borderLeft: '1px solid #ede9e3', background: '#fafaf9', display: 'flex', flexDirection: 'column', overflow: 'hidden' }} className="animate-fade-in">
              <div style={{ padding: '12px 16px', borderBottom: '1px solid #ede9e3', flexShrink: 0 }}>
                <p style={{ fontSize: 13, fontWeight: 600, color: '#1c1917', marginBottom: 8 }}>AI 写作助手</p>
                <div style={{ marginBottom: 8 }}>
                  <ModuleModelPicker moduleKey="writing" compact />
                </div>
                <div style={{ display: 'flex', gap: 4 }}>
                  {aiModes.map(m => {
                    const MIcon = m.icon;
                    return (
                      <button key={m.key} disabled={aiLoading || deaiLoading || accepting} onClick={() => { setAiMode(m.key); setAiInput(''); }}
                        style={{
                          flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 4,
                          padding: '6px 4px', borderRadius: 8, fontSize: 12, border: 'none', cursor: 'pointer',
                          background: aiMode === m.key ? '#e11d5a' : '#fff',
                          color: aiMode === m.key ? '#fff' : '#78716c',
                          boxShadow: aiMode === m.key ? 'none' : 'inset 0 0 0 1px #ede9e3',
                        }}>
                        <MIcon size={11} />{m.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div style={{ flex: 1, minHeight: 0, overflowY: 'auto', padding: '12px 16px' }} className="scrollbar-thin">
                <fieldset disabled={aiLoading || deaiLoading || accepting} style={{ border: 'none', padding: 0, margin: 0, minWidth: 0 }}>
                <div style={{ marginBottom: 10, padding: '8px 10px', borderRadius: 8, background: '#fff', border: '1px solid #ede9e3' }}>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 6 }}>
                    <span style={{ fontSize: 11, fontWeight: 600, color: '#57534e' }}>文风与写作 Skill</span>
                    {onNavigate && (
                      <button
                        type="button"
                        onClick={() => onNavigate('prompts')}
                        style={{ border: 'none', background: 'transparent', fontSize: 11, color: '#e11d5a', cursor: 'pointer', padding: 0 }}
                      >
                        提示词管理 →
                      </button>
                    )}
                  </div>
                  <select
                    aria-label="写作文风预设"
                    value={promptWorkspace.activeStyleId || ''}
                    onChange={e => {
                      promptConfigStore.setActiveStyle({ projectId: project.id }, e.target.value);
                      setPromptTick(v => v + 1);
                    }}
                    className="field-input"
                    style={{ fontSize: 11, padding: '5px 8px', marginBottom: 6 }}
                  >
                    <option value="">{label('默认文风（不额外限定）', '既定の文体')}</option>
                    {promptWorkspace.styles.map(style => (
                      <option key={style.id} value={style.id}>
                        {label(style.name, style.nameJa)}
                      </option>
                    ))}
                  </select>
                  <select
                    aria-label="叙事人称视角"
                    value={promptWorkspace.narrativeVoice}
                    onChange={e => {
                      promptConfigStore.setNarrativeVoice({ projectId: project.id }, e.target.value as NarrativeVoice);
                      setPromptTick(v => v + 1);
                    }}
                    className="field-input"
                    style={{ fontSize: 11, padding: '5px 8px', marginBottom: 6 }}
                  >
                    {NARRATIVE_VOICE_OPTIONS.map(opt => (
                      <option key={opt.value || 'default'} value={opt.value}>{voiceLabel(opt.value)}</option>
                    ))}
                  </select>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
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
                          style={{
                            fontSize: 10, padding: '2px 6px', borderRadius: 999, cursor: 'pointer',
                            border: `1px solid ${active ? '#fda4af' : '#e7e5e4'}`,
                            background: active ? '#fff1f2' : '#fafaf9',
                            color: active ? '#be123c' : '#78716c',
                          }}
                        >
                          {active ? '✓ ' : ''}{label(skill.name, skill.nameJa)}
                        </button>
                      );
                    })}
                  </div>
                </div>
                {aiMode === 'section' && (
                  <div style={{ marginBottom: 8, padding: '8px 10px', borderRadius: 8, background: '#fff', border: '1px solid #ede9e3', display: 'flex', flexDirection: 'column', gap: 7 }}>
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                      <span style={{ fontSize: 11, fontWeight: 600, color: '#57534e' }}>
                        {writingMode === 'web' ? '单话目标字数' : '本章目标字数'}
                      </span>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                        <input
                          aria-label={writingMode === 'web' ? '写作台单话目标字数' : '写作台单章目标字数'}
                          type="number"
                          min={300}
                          max={50000}
                          step={500}
                          value={effectiveTargetLength}
                          onChange={e => handleQuickTargetLengthChange(Number(e.target.value))}
                          className="field-input"
                          style={{ width: 76, fontSize: 11, padding: '3px 6px', textAlign: 'right' }}
                        />
                        <span style={{ fontSize: 11, color: '#a8a29e' }}>字</span>
                      </div>
                    </div>
                    {sectionSplitCandidateId && (
                      <CandidateBanner
                        key={sectionSplitCandidateId}
                        candidateId={sectionSplitCandidateId}
                        message="拆节方案候选已生成："
                        onAccepted={() => setSectionSplitCandidateId(undefined)}
                        onNavigateCandidates={onNavigate ? () => onNavigate('candidates') : undefined}
                        onDismiss={() => setSectionSplitCandidateId(undefined)}
                      />
                    )}
                    {selectedScenes.length > 0 ? (
                      <>
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: 11, color: '#78716c' }}>
                          <span>分节进度：{draftedSectionCount}/{selectedScenes.length} 节已写</span>
                          <button
                            type="button"
                            disabled={splittingSections || aiLoading}
                            onClick={() => void triggerQuickSplitSections()}
                            style={{ border: 'none', background: 'transparent', fontSize: 11, color: '#e11d5a', cursor: 'pointer', padding: 0 }}
                          >
                            {splittingSections ? '拆节中…' : '重拆未写节'}
                          </button>
                        </div>
                        <div style={{ maxHeight: 132, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 4 }} className="scrollbar-thin">
                          {selectedScenes.map((s, idx) => {
                            const isTarget = activeTargetScene?.id === s.id;
                            return (
                              <button
                                key={s.id}
                                type="button"
                                onClick={() => {
                                  setAiSceneId(s.id);
                                  setPovEntityId('');
                                  setDisclosure('pov_only');
                                }}
                                style={{
                                  display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6,
                                  padding: '4px 7px', borderRadius: 6, textAlign: 'left', cursor: 'pointer',
                                  border: `1px solid ${isTarget ? '#fda4af' : '#f0ece6'}`,
                                  background: isTarget ? '#fff1f2' : s.drafted ? '#f0fdf4' : '#fafaf9',
                                  fontSize: 11,
                                  color: s.drafted ? '#166534' : isTarget ? '#be123c' : '#57534e',
                                }}
                              >
                                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', flex: 1 }}>
                                  {s.drafted ? '✓' : isTarget ? '▶' : '○'} {idx + 1}. {s.title || '未命名节'}
                                </span>
                                {s.targetLength && <span style={{ fontSize: 10, color: '#a8a29e', flexShrink: 0 }}>{s.targetLength}字</span>}
                              </button>
                            );
                          })}
                        </div>
                        <label style={{ display: 'flex', alignItems: 'center', gap: 5, fontSize: 11, color: '#57534e', cursor: 'pointer' }}>
                          <input
                            type="checkbox"
                            checked={autoChainNextSection}
                            onChange={e => setAutoChainNextSection(e.target.checked)}
                          />
                          <span>接受后自动写下一节（每节仍需确认接受）</span>
                        </label>
                      </>
                    ) : (
                      <div style={{ fontSize: 11, color: '#78716c', lineHeight: 1.5 }}>
                        {writingMode === 'web' && effectiveTargetLength <= 4500 ? (
                          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                            <span>Web 短篇单话可直接一次写入，也可拆节：</span>
                            <button
                              type="button"
                              disabled={splittingSections || aiLoading}
                              onClick={() => void triggerQuickSplitSections()}
                              style={{ border: '1px solid #ede9e3', borderRadius: 6, background: '#fafaf9', color: '#57534e', padding: '2px 7px', fontSize: 11, cursor: 'pointer', flexShrink: 0 }}
                            >
                              {splittingSections ? '拆节中…' : '拆成多节'}
                            </button>
                          </div>
                        ) : (
                          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                            <span>当前尚未拆节（建议 {getRecommendedSectionCount(effectiveTargetLength, project.lang)} 节）：</span>
                            <button
                              type="button"
                              disabled={splittingSections || aiLoading}
                              onClick={() => void triggerQuickSplitSections()}
                              style={{ border: '1px solid #ffc7d8', borderRadius: 6, background: '#fff1f5', color: '#e11d5a', padding: '3px 8px', fontSize: 11, cursor: 'pointer', fontWeight: 500, flexShrink: 0 }}
                            >
                              {splittingSections ? '拆节中…' : 'AI 自动拆节'}
                            </button>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                )}
                {(aiMode === 'continue' || aiMode === 'scene') && selectedScenes.length > 0 && (
                  <div style={{ marginBottom: 8, padding: '7px 9px', borderRadius: 8, background: aiSceneId && activeTargetScene?.targetLength ? '#fff1f2' : '#fffbeb', border: `1px solid ${aiSceneId && activeTargetScene?.targetLength ? '#fecdd3' : '#fde68a'}`, fontSize: 11, color: aiSceneId && activeTargetScene?.targetLength ? '#9f1239' : '#92400e', lineHeight: 1.5 }}>
                    {aiSceneId && activeTargetScene?.targetLength ? (
                      <span>已选定场景目标字数：约 {activeTargetScene.targetLength} 字。</span>
                    ) : (
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                        <span>当前为短幅模式（约 400～800 字）；本章已规划 {selectedScenes.length} 节（每节约 {activeTargetSectionLength ?? effectiveTargetLength} 字）。</span>
                        <button
                          type="button"
                          onClick={() => setAiMode('section')}
                          style={{ border: '1px solid #f59e0b', borderRadius: 6, background: '#fff', color: '#b45309', padding: '2px 7px', fontSize: 11, cursor: 'pointer', whiteSpace: 'nowrap', fontWeight: 500 }}
                        >
                          切到按节
                        </button>
                      </div>
                    )}
                  </div>
                )}
                <div role="group" aria-label="上下文模式" className="mb-2 flex rounded-lg bg-stone-100 p-1">
                  {([['auto', '自动', '自動'], ['assisted', '辅助', '補助'], ['professional', '专业', '詳細']] as const).map(([key, zh, ja]) =>
                    <button key={key} type="button" aria-pressed={contextMode === key} onClick={() => setContextMode(key)}
                      className={`min-w-0 flex-1 rounded-md py-1 text-xs ${contextMode === key ? 'bg-white text-stone-900 shadow-sm' : 'text-stone-500'}`}>
                      {label(zh, ja)}
                    </button>)}
                </div>
                {contextMode === 'professional' && <label className="mb-2 block text-xs text-stone-600">输入预算（tokens）
                  <input type="number" min={1000} max={28000} step={1} className="field-input mt-1" value={inputBudget}
                    placeholder={`默认 ${aiMode === 'section' || aiMode === 'scene' ? 28000 : 18000}`} onChange={e => setInputBudget(e.target.value)} />
                </label>}
                {focus && <p role="status" className="mb-2 text-xs leading-relaxed text-stone-600">
                  {focus.issue || [focus.reason, focus.narrator && `${focus.narrator.name}视角`, aiMode === 'dialogue' && speaker && `${speaker.name}发言`].filter(Boolean).join(' · ')}
                </p>}
                {!!selected.scenes?.length && <div style={{ marginBottom: 8 }}>
                  <label style={{ display: 'block', fontSize: 11, color: '#a8a29e', marginBottom: 4 }}>目标场景</label>
                  <select value={aiSceneId} onChange={event => {
                    const sceneId = event.target.value;
                    setAiSceneId(sceneId);
                    setPovEntityId('');
                    setDisclosure('pov_only');
                  }} className="field-input" style={{ fontSize: 12, padding: '6px 10px' }}>
                    <option value="">{selected.scenes.length > 1 && aiMode !== 'section' ? '请选择场景' : '自动选择'}</option>{selected.scenes.map((scene, index) => <option key={scene.id} value={scene.id}>{index + 1}. {scene.title || '未命名场景'}</option>)}
                  </select>
                </div>}
                <div style={{ marginBottom: 8 }}>
                  <label style={{ display: 'block', fontSize: 11, color: '#a8a29e', marginBottom: 4 }}>视角角色</label>
                  <select value={povEntityId} onChange={event => {
                    const value = event.target.value; setPovEntityId(value);
                    if (disclosure === 'omniscient') setDisclosure('pov_only');
                  }} className="field-input" style={{ fontSize: 12, padding: '6px 10px' }}>
                    <option value="">沿用场景视角</option>{project.characters.map((character, index) => <option key={character.id} value={character.id}>{index + 1}. {character.name}（{character.role}）</option>)}
                  </select>
                </div>
                <div style={{ marginBottom: 8 }}>
                  <label style={{ display: 'block', fontSize: 11, color: '#a8a29e', marginBottom: 4 }}>知识披露</label>
                  <select value={disclosure} onChange={event => {
                    setDisclosure(event.target.value as typeof disclosure);
                    if (event.target.value === 'omniscient') setPovEntityId('');
                  }} className="field-input" style={{ fontSize: 12, padding: '6px 10px' }}>
                    <option value="pov_only">{label('严格限知', '一元視点')}</option><option value="pov_plus_tagged">{label('限知＋伏笔标记', '伏線付き')}</option><option value="omniscient">{label('全知', '全知視点')}</option>
                  </select>
                </div>
                <div style={{ marginBottom: 8, padding: '7px 9px', borderRadius: 8, background: '#fff', border: '1px solid #ede9e3' }}>
                  <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11, fontWeight: 500, color: '#57534e', cursor: 'pointer' }}>
                    <input
                      type="checkbox"
                      checked={flashbackEnabled}
                      onChange={e => {
                        const checked = e.target.checked;
                        setFlashbackEnabled(checked);
                        if (checked && !flashbackOrder && selected) {
                          const fallbackOrder = Math.max(1, selected.number - 1);
                          setFlashbackOrder(String(fallbackOrder));
                        }
                      }}
                    />
                    <span>回忆 / 倒叙时间截断</span>
                  </label>
                  {flashbackEnabled && (
                    <div style={{ marginTop: 7, display: 'flex', flexDirection: 'column', gap: 6 }}>
                      <select
                        aria-label="回忆锚定章节"
                        value={flashbackChapterId}
                        onChange={e => {
                          const cid = e.target.value;
                          setFlashbackChapterId(cid);
                          const ch = project.chapters.find(item => item.id === cid);
                          if (ch) setFlashbackOrder(String(ch.number));
                        }}
                        className="field-input"
                        style={{ fontSize: 11, padding: '4px 8px' }}
                      >
                        <option value="">自定义时刻（或选回忆目标章）</option>
                        {project.chapters.map(c => (
                          <option key={c.id} value={c.id}>截至第{c.number}章 · {c.title}</option>
                        ))}
                      </select>
                      <div style={{ display: 'flex', gap: 6 }}>
                        <input
                          aria-label="回忆故事时刻序号"
                          type="number"
                          value={flashbackOrder}
                          onChange={e => setFlashbackOrder(e.target.value)}
                          placeholder="时刻序号"
                          className="field-input"
                          style={{ fontSize: 11, padding: '4px 8px', flex: 1 }}
                        />
                        <input
                          aria-label="回忆时间线"
                          value={flashbackTimelineId}
                          onChange={e => setFlashbackTimelineId(e.target.value)}
                          placeholder="main"
                          className="field-input"
                          style={{ fontSize: 11, padding: '4px 8px', width: 72 }}
                        />
                      </div>
                      <p style={{ fontSize: 10, color: '#a8a29e', lineHeight: 1.4 }}>
                        自动屏蔽该时刻之后的事实、事件、关系变化、新伏笔及后续章原文。
                      </p>
                    </div>
                  )}
                </div>
                {project.characters.some(c => c.addressRules?.some(r => r.occasion && r.occasion !== 'general')) && (
                  <label className="mb-2 block text-xs text-stone-600">{label('称呼场合', '呼び方の場面')}
                    <select value={occasion} className="field-input mt-1" style={{ fontSize: 12, padding: '6px 10px' }}
                      onChange={e => setOccasion(e.target.value as SpeechOccasion)}>
                      {Object.entries(occasions).map(([key, pair]) => <option key={key} value={key}>{label(pair[0], pair[1])}</option>)}
                    </select>
                  </label>
                )}
                {aiMode === 'rewrite' && (
                  <div style={{ marginBottom: 8, padding: '8px 10px', borderRadius: 8, background: '#fff', border: '1px solid #ede9e3' }}>
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 4 }}>
                      <span style={{ fontSize: 11, color: '#78716c', fontWeight: 500 }}>
                        {selection ? `已锁定选区（${selection.text.replace(/\s/g, '').length} 字）` : '未选中正文片段'}
                      </span>
                      {selection && (
                        <button onClick={() => setSelection(null)} style={{ border: 'none', background: 'transparent', fontSize: 11, color: '#a8a29e', cursor: 'pointer' }}>
                          清除
                        </button>
                      )}
                    </div>
                    <p style={{ fontSize: 11, color: selection ? '#57534e' : '#a8a29e', lineHeight: 1.5, maxHeight: 54, overflow: 'hidden', textOverflow: 'ellipsis' }}>
                      {selection ? selection.text : '请在左侧正文编辑框中用鼠标或键盘选中要局部改写的段落。'}
                    </p>
                  </div>
                )}
                {aiMode === 'dialogue' && (
                  <div style={{ marginBottom: 8 }}>
                    <label style={{ display: 'block', fontSize: 11, color: '#a8a29e', marginBottom: 4 }}>说话角色</label>
                    <select aria-label="说话角色" value={speaker?.id ?? ''}
                      onChange={e => setSpeakerId(e.target.value)} className="field-input" style={{ fontSize: 12, padding: '6px 10px' }}>
                      <option value="" disabled>{project.characters.length ? '请选择发言人 / 話者' : '请先添加角色'}</option>
                      {project.characters.map((c, index) => <option key={c.id} value={c.id}>{index + 1}. {c.name}（{c.role}）</option>)}
                    </select>
                  </div>
                )}
                <textarea value={aiInput} onChange={e => setAiInput(e.target.value)} rows={3}
                  placeholder={aiModes.find(m => m.key === aiMode)?.placeholder}
                  className="field-input scrollbar-thin" style={{ resize: 'none', fontSize: 12, lineHeight: 1.7 }} />
                </fieldset>
              </div>

              <div style={{ flexShrink: 0, padding: '10px 16px', borderTop: '1px solid #ede9e3', background: '#fafaf9' }}>
                <button onClick={() => void runAI()} disabled={aiLoading || deaiLoading || accepting || splittingSections} className="btn-primary" style={{ width: '100%', justifyContent: 'center', fontSize: 13 }}>
                  {aiLoading
                    ? <><Loader2 size={13} className="animate-spin" /> {pending ? '等待确认' : '生成中…'}</>
                    : contextMode !== 'auto' ? <><BookOpen size={13} />预览并确认</>
                    : aiMode === 'section'
                      ? (activeTargetScene
                        ? <><Layers size={13} /> {activeTargetScene.drafted ? `重写第 ${selectedScenes.findIndex(s => s.id === activeTargetScene.id) + 1} 节` : `写第 ${selectedScenes.findIndex(s => s.id === activeTargetScene.id) + 1}/${selectedScenes.length} 节`}{activeTargetSectionLength ? `（约 ${activeTargetSectionLength} 字）` : ''}</>
                        : writingMode === 'web'
                          ? <><Wand2 size={13} /> 写本话正文（约 {effectiveTargetLength} 字）</>
                          : <><Layers size={13} /> 请先 AI 自动拆节</>)
                      : (aiMode === 'continue' || aiMode === 'scene') && aiSceneId && activeTargetScene?.targetLength
                        ? <><Wand2 size={13} /> 生成（约 {activeTargetScene.targetLength} 字）</>
                        : <><Wand2 size={13} /> 生成</>}
                </button>
              </div>
            </div>
          )}
        </div>
      ) : (
        <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#d6d3d1', flexDirection: 'column', gap: 12 }}>
          <PenLine size={40} style={{ opacity: 0.3 }} />
          <p style={{ fontSize: 14 }}>从左侧选择{labels.chapter}，或点击 + 新建</p>
          <button onClick={exportTxt} style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '8px 16px', border: '1px solid #ede9e3', borderRadius: 10, background: '#fff', color: '#78716c', fontSize: 13, cursor: 'pointer', marginTop: 8 }}>
            <Download size={13} /> 导出全文 TXT
          </button>
        </div>
      )}

      <style>{`
        .chapter-card:hover .delete-btn { opacity: 1 !important; }
      `}</style>
      {historyOpen && selected && <VersionHistory chapterId={selected.id} onClose={() => setHistoryOpen(false)} />}
      {diffModalOpen && chapterDiffInfo && (
        <Suspense fallback={null}>
          <ChapterMemoryDiffModal
            diffInfo={chapterDiffInfo}
            extracting={extractingMemory}
            onClose={() => setDiffModalOpen(false)}
            onExtractIncremental={() => void extractChapterMemory('incremental')}
            onExtractFull={() => void extractChapterMemory('full')}
            onNavigateMemory={onNavigate ? () => onNavigate('memory') : undefined}
          />
        </Suspense>
      )}
    </div>
  );
}
