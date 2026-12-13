import React, { Suspense, lazy, useState, useRef, useEffect, useLayoutEffect, useMemo } from 'react';
import { liveQuery } from 'dexie';
import { Project, Chapter } from '../types';
import type { SaveStatus, SpeechOccasion, Volume } from '../types';
import SerialNextStep from './SerialNextStep';
import BookProgress from './BookProgress';
import { pendingEpisodePlan } from '../services/rolling-planner';
import { hasSerialOrder } from '../utils/workshop-guide';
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
import { getChapterMemoryDiff, type ChapterMemoryDiffInfo } from '../services/memory-extract-workflow';
import { memorySummary } from '../services/memory-summary';
import { createMemoryWorker } from '../services/memory-job';
import { allowsCollaboration } from '../services/collaboration';
import { canPerform } from '../services/creation-jobs';
import { sha256Sync } from '../database/hash';
import { applySelectionReplacement, computeCompactDiff, computeParagraphDiff } from '../utils/text-diff';
import { buildSceneRewriteInstruction, deaiPolish, detectAddedFactRisks, type SceneRewriteFocus } from '../services/deai-service';
import { deaiConfigStore } from '../services/deai-config-store';
import type { DeaiAnalysis } from '../utils/deai-rules';
import { promptConfigStore } from '../services/prompt-config-store';
import { NARRATIVE_VOICE_OPTIONS, type NarrativeVoice } from '../utils/prompt-presets';
import ModuleModelPicker from './ModuleModelPicker';
import VersionHistory from './VersionHistory';
import IllustrationPromptPanel from './IllustrationPromptPanel';

interface Props {
  project: Project;
  saveStatus: SaveStatus;
  writeLocked: boolean;
  onChange: (p: Project) => void;
  onNavigate?: (view: string, candidateId?: string) => void;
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
    const saved = globalThis.localStorage?.getItem(AUTO_EXTRACT_ON_COMPLETE_KEY);
    return saved === 'true';
  } catch (error) {
    void error;
    return false;
  }
}

export default function WritingPanel({ project, saveStatus, writeLocked, onChange, onNavigate, onOpenChatForChapter, initialChapterId, onConsumeInitialChapter }: Props) {
  const activity = useAIActivity();
  const session = useProjectSession();
  const initialSelection = resolveInitialWritingSelection(project, initialChapterId, readLastWritingLocation(project.id));
  const [selectedId, setSelectedId] = useState<string | null>(initialSelection.chapterId);
  const [expandedVolumeIds, setExpandedVolumeIds] = useState<Set<string>>(() => new Set(initialSelection.expandedVolumeIds));
  const lastProjectIdRef = useRef(project.id);
  const initialChapter = project.chapters.find(c => c.id === initialSelection.chapterId) ?? null;
  const [aiMode, setAiMode] = useState<AIMode>(() => resolveDefaultAiMode(initialChapter, getWritingMode(project)));
  const [aiInput, setAiInput] = useState('');
  const [sceneRewriteFocus, setSceneRewriteFocus] = useState<SceneRewriteFocus | ''>('');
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
  const [aiOpen, setAiOpen] = useState(() => (typeof window !== 'undefined' ? window.innerWidth >= 1200 : false));
  const [immersive, setImmersive] = useState(false);
  const [mobileTree, setMobileTree] = useState(false);
  useEffect(() => {
    const compact = window.matchMedia('(max-width: 1199px)');
    const closeDrawer = () => { if (compact.matches) setAiOpen(false); };
    compact.addEventListener('change', closeDrawer);
    return () => compact.removeEventListener('change', closeDrawer);
  }, []);
  const [candidateId, setCandidateId] = useState<string>();
  const [historyOpen, setHistoryOpen] = useState(false);
  const [selection, setSelection] = useState<TextSelection | null>(null);
  const [rewriteOriginal, setRewriteOriginal] = useState('');
  const [memoryNotice, setMemoryNotice] = useState('');
  const [autoExtractOnComplete, setAutoExtractOnComplete] = useState(readAutoExtractPreference);
  const addingChapter = useRef(false);
  const [chapterDiffInfo, setChapterDiffInfo] = useState<ChapterMemoryDiffInfo | null>(null);
  const [diffModalOpen, setDiffModalOpen] = useState(false);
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
  const focusChapter = useRef<string | null>(null);
  const activeChapter = useRef<string | null>(null);
  useLayoutEffect(() => {
    activeChapter.current = selectedId;
    if (selectedId && focusChapter.current === selectedId) {
      focusChapter.current = null;
      textareaRef.current?.focus();
    }
    return () => { activeChapter.current = null; };
  }, [project.id, selectedId]);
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
  const { jobState } = activity;
  const extractingMemory = !!selected && canPerform('memory', jobState, selected.id) === 'block';
  const writingBlocked = writeLocked || canPerform('write', jobState) === 'block';
  const blockedRef = useRef(writingBlocked);
  useLayoutEffect(() => { blockedRef.current = writingBlocked; }, [writingBlocked]);
  const restricted = writeLocked || canPerform('destructive', jobState) === 'block';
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
  const [openThreads, setOpenThreads] = useState<Array<{ title: string }>>([]);
  const [chapterMemoryState, setChapterMemoryState] = useState<{
    discovered: number;
    pending: number;
    low: number;
    review: number;
    conflict: number;
    unknown: number;
    accepted: number;
    rejected: number;
    invalid: number;
  } | null>(null);

  useEffect(() => {
    const sub = liveQuery(() => db.plotThreads.where('projectId').equals(project.id).toArray()).subscribe({
      next: rows => {
        setOpenThreads(
          rows
            .filter(t => t.status === 'open' || t.status === 'developing')
            .sort((a, b) => (b.lastProgressChapter ?? 0) - (a.lastProgressChapter ?? 0) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
            .map(t => ({ title: t.title })),
        );
      },
      error: session.onError,
    });
    return () => sub.unsubscribe();
  }, [project.id, session.onError]);

  useEffect(() => {
    if (!selected?.id) {
      setChapterMemoryState(null);
      return;
    }
    const chapterId = selected.id;
    const currentVersionId = selected.currentVersionId;
    const chapterSnapshot = { id: selected.id, currentVersionId: selected.currentVersionId, content: selected.content };
    const sub = liveQuery(async () => {
      const [versions, candidates, proposals, sources, conflicts] = await Promise.all([
        db.documentVersions.where('projectId').equals(project.id).filter(v => v.chapterId === chapterId).toArray(),
        db.aiCandidates.where('projectId').equals(project.id).filter(c => c.targetType === 'memory').toArray(),
        db.memoryProposals.where('projectId').equals(project.id).toArray(),
        db.memorySources.where('projectId').equals(project.id).filter(s => s.chapterId === chapterId).toArray(),
        db.memoryConflicts.where('projectId').equals(project.id).toArray(),
      ]);
      const result = memorySummary(
        { projectId: project.id, versions, chapters: [chapterSnapshot], candidates },
        { proposals, sources, conflicts },
      );
      const targetVersionId = currentVersionId ?? versions.sort((a, b) => b.revision - a.revision)[0]?.id;
      const counts = targetVersionId ? result.versions.get(targetVersionId) : undefined;
      if (!counts) return null;
      const { discovered, pending, low, review, conflict, unknown, accepted, rejected, invalid } = counts;
      if (discovered + pending + accepted + rejected + invalid === 0) return null;
      return { discovered, pending, low, review, conflict, unknown, accepted, rejected, invalid };
    }).subscribe({
      next: value => setChapterMemoryState(value),
      error: session.onError,
    });
    return () => sub.unsubscribe();
  }, [project.id, selected?.id, selected?.currentVersionId, selected?.content, session.onError]);

  const totalWords = useMemo(() => project.chapters.reduce((s, c) => s + c.wordCount, 0), [project.chapters]);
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
  }, [project.id, selected?.id, selected?.content, jobState.notice?.id]);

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

  const selectChapter = (ch: Chapter, focusEditor = false) => {
    if (aiLoading || deaiLoading || accepting) return;
    focusChapter.current = focusEditor ? ch.id : null;
    setMobileTree(false);
    setSelectedId(ch.id);
    setExpandedVolumeIds(prev => new Set(prev).add(ch.volumeId));
    if (focusEditor) setAiMode(resolveDefaultAiMode(ch, writingMode));
    setAiResult(''); setResultChapterId(null); setCandidateId(undefined); setAcceptError(''); setSelection(null); setRewriteOriginal(''); setMemoryNotice(''); setActiveSectionSceneId(undefined); setSectionSplitCandidateId(undefined); resetDeaiState();
  };

  const addChapter = async (target?: Volume) => {
    if (addingChapter.current || writingBlocked) return;
    const volume = target || project.volumes.find(v => v.id === selected?.volumeId) || project.volumes[0] || { ...newVolume(1), title: `第1${labels.volume}` };
    let source = project;
    if (writingMode === 'web') {
      if (saveStatus === 'error') return;
      addingChapter.current = true;
      try {
        const pending = await pendingEpisodePlan(project.id, volume.id);
        const current = session.getCurrent();
        if (!current || current.id !== project.id || activeChapter.current !== selectedId) return;
        if (blockedRef.current) {
          setMemoryNotice(project.lang === 'ja' ? '処理中です。少し待ってから追加してください。' : '正在处理作品，请稍后再添加。');
          return;
        }
        if (pending) {
          setMemoryNotice(project.lang === 'ja' ? 'この編には確認待ちの構成案があります。' : '本篇已有待审话纲，请先接受或拒绝后再添加。');
          return;
        }
        if (current.chapters.length !== project.chapters.length || current.volumes.length !== project.volumes.length
          || (current.volumes.length && !current.volumes.some(v => v.id === volume.id))) return;
        source = current;
      } catch (error) {
        session.onError(error);
        return;
      } finally { addingChapter.current = false; }
    }
    const number = source.chapters.length + 1;
    const unit = writingMode === 'web' && project.lang === 'ja' ? '話' : labels.chapter;
    const ch = { ...newChapter(number, volume.id), title: `第${number}${unit}` };
    const volumes = source.volumes.length ? source.volumes : [volume];
    const updated = { ...source, volumes, chapters: [...source.chapters, ch] };
    if (writingMode === 'web') {
      if (!hasSerialOrder(updated)) {
        session.onError(new Error(project.lang === 'ja' ? '編と話数を確認し、末尾に追加してください。' : '请核对篇序和话号，在全书末尾追加。'));
        return;
      }
      const count = updated.chapters.filter(c => c.volumeId === volume.id).length;
      if (count > 500) { session.onError(new Error(project.lang === 'ja' ? '500話に達しました。次の編を作成してください。' : '本篇已满 500 话，请开启下一篇。')); return; }
      updated.volumes = volumes.map(v => v.id === volume.id ? { ...v, targetChapterCount: Math.max(v.targetChapterCount, count) } : v);
    }
    onChange({ ...updated, chapters: orderChapters(updated) });
    selectChapter(ch, true);
  };

  const deleteChapter = (id: string) => {
    if (restricted) return;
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
    const revised = writingMode === 'web' && selected.status === 'complete' && selected.content !== content;
    if (revised) setMemoryNotice('');
    onChange({ ...project, chapters: project.chapters.map(c => c.id === selected.id
      ? { ...c, content, wordCount, status: revised ? 'draft' : c.status } : c) });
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
    const release = activity.begin('写作台智能拆节', { chapterId: selected.id, volumeId: selected.volumeId }, undefined, 'plan');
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
    const release = activity.begin(undefined, { chapterId: targetChapter.id, volumeId: targetChapter.volumeId }, undefined, 'draft');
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
        const rewriteInstruction = sceneRewriteFocus
          ? buildSceneRewriteInstruction(sceneRewriteFocus, currentProject.lang, aiInput)
          : aiInput;
        result = await rewriteSelection(currentProject, latestChapter, selection.text, rewriteInstruction, disclosure, aiSceneId || undefined, povEntityId || undefined, onDelta, directives, timeOverride);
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
    const release = activity.begin(undefined, { chapterId: selected?.id, volumeId: selected?.volumeId }, undefined, 'draft');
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
    const next = !autoExtractOnComplete;
    if (next && !window.confirm(project.lang === 'ja'
      ? '完成時に本文・関連設定と確定済みの記憶をモデルに送信します。料金が発生する場合があります。いつでもオフにできます。自動抽出を有効にしますか？'
      : '开启后，每次完稿保存成功时会将本章正文、相关设定和已确认记忆发送给模型，可能产生费用。结果需你审核，可随时关闭。开启自动提取？')) return;
    try {
      globalThis.localStorage.setItem(AUTO_EXTRACT_ON_COMPLETE_KEY, String(next));
    } catch {
      session.onError(new Error('无法保存自动提取偏好，本次选择仅在当前写作页有效。'));
    }
    setAutoExtractOnComplete(next);
  };

  const extractChapterMemory = (mode: 'auto' | 'full' | 'incremental', saved?: Chapter) => {
    const chapter = saved ?? selected;
    if (!chapter?.content.trim()) return;
    if (!hasConfiguredLLM()) {
      session.onError(new Error('请先配置 AI 接口，再提取记忆。'));
      return;
    }
    try {
      activity.jobs.enqueue({
        projectId: project.id, chapterId: chapter.id, volumeId: chapter.volumeId,
        number: chapter.number, unit: project.lang === 'ja' && writingMode === 'web' ? '話' : labels.chapter,
        contentHash: sha256Sync(chapter.content), baseVersionId: chapter.currentVersionId,
        status: chapter.status, automatic: !!saved, mode,
      }, createMemoryWorker(session));
      setMemoryNotice('');
      setDiffModalOpen(false);
    } catch (error) { session.onError(error); }
  };

  const toggleChapterComplete = async () => {
    if (!selected) return;
    const willComplete = selected.status !== 'complete';
    if (willComplete && !selected.content.trim()) return;
    setMemoryNotice('');
    onChange({
      ...project,
      chapters: project.chapters.map(chapter =>
        chapter.id === selected.id
          ? { ...chapter, status: willComplete ? 'complete' : 'draft' }
          : chapter,
      ),
    });
    try {
      await session.saveNow();
    } catch {
      // ProjectStore already exposes the failed save and retry action in the editor.
      return;
    }
    const current = session.getCurrent();
    const saved = current?.chapters.find(c => c.id === selected.id);
    if (current?.id !== project.id || activeChapter.current !== selected.id || saved?.content !== selected.content || saved.status !== 'complete') return;
    if (willComplete && autoExtractOnComplete && hasConfiguredLLM() && !aiLoading && !deaiLoading) {
      extractChapterMemory('auto', saved);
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

  const currentSceneTitle = activeTargetScene?.title?.trim() || (selectedScenes.length ? `第 ${selectedScenes.findIndex(s => s.id === activeTargetScene?.id) + 1} 节` : '');
  const contextModeText = contextMode === 'auto' ? '自动' : contextMode === 'assisted' ? '辅助' : '专业';

  return (
    <div className="relative flex h-full w-full min-h-0 min-w-0 overflow-hidden bg-paper-100">

      {pending && <WritingReviewDialog {...pending} professional={contextMode === 'professional'} />}

      {/* 左侧分卷章节树（沉浸模式隐藏） */}
      {(!immersive || !selected) && (
        <aside className={`${mobileTree || !selected ? 'flex' : 'hidden'} w-full md:flex md:w-56 shrink-0 min-h-0 flex-col overflow-hidden border-r border-paper-300 bg-paper-200`}>
          <div className="flex shrink-0 items-center justify-between border-b border-paper-300 px-3.5 py-3">
            {selected && <button type="button" className="p-1 md:hidden" title="关闭目录" aria-label="关闭目录" onClick={() => setMobileTree(false)}><X size={16} /></button>}
            <div>
              <p className="text-xs font-semibold text-stone-800">目录 · {labels.chapter}</p>
              <p className="mt-0.5 text-[11px] text-stone-400 tabular-nums">{totalWords.toLocaleString()} 字</p>
            </div>
            <button
              type="button"
              aria-label="添加正文章节"
              disabled={aiLoading || deaiLoading || accepting || writingBlocked || (writingMode === 'web' && saveStatus === 'error')}
              onClick={() => addChapter()}
              className="flex h-7 w-7 items-center justify-center rounded-lg text-rose-600 transition-colors hover:bg-paper-50 disabled:cursor-not-allowed disabled:opacity-40"
            >
              <Plus size={15} />
            </button>
          </div>

          <div className="scrollbar-thin flex-1 min-h-0 overflow-auto p-2">
            {project.chapters.length === 0 && (
              <p className="mt-6 text-center text-xs text-stone-400">点击 + 新建{labels.chapter}</p>
            )}
            {volumeGroups.map(group => {
              const isExpanded = expandedVolumeIds.has(group.volumeId);
              const volHeading = group.volumeNumber !== undefined
                ? `第${group.volumeNumber}${labels.volume}${group.volumeTitle ? ` · ${group.volumeTitle}` : ''}`
                : group.volumeTitle;
              return (
                <div key={group.volumeId} className="mb-1">
                  <button
                    type="button"
                    aria-expanded={isExpanded}
                    title={volHeading}
                    onClick={() => toggleVolumeExpanded(group.volumeId)}
                    className="flex w-full items-center gap-1.5 rounded-md px-2 py-1.5 text-left text-xs font-semibold text-stone-700 transition-colors hover:bg-paper-100/70"
                  >
                    {isExpanded ? <ChevronDown size={13} className="shrink-0 text-stone-400" /> : <ChevronRight size={13} className="shrink-0 text-stone-400" />}
                    <span className="flex-1 truncate">{volHeading}</span>
                    <span className="shrink-0 text-[10px] font-medium text-stone-400 tabular-nums">{group.chapters.length}</span>
                  </button>
                  {isExpanded && (
                    <div className="mt-1 space-y-1 pl-2">
                      {group.chapters.length === 0 && (
                        <p className="px-2 py-1 text-[11px] text-stone-400">暂无{labels.chapter}</p>
                      )}
                      {group.chapters.map(ch => {
                        const isSelected = selectedId === ch.id;
                        const isDone = ch.status === 'complete';
                        return (
                          <div
                            key={ch.id}
                            onClick={() => selectChapter(ch)}
                            className={`chapter-card group relative border ${
                              isSelected
                                ? 'selected border-paper-300'
                                : 'border-transparent'
                            } ${aiLoading || deaiLoading || accepting ? 'cursor-not-allowed opacity-65' : 'cursor-pointer'}`}
                          >
                            <div className="flex items-center justify-between gap-1.5">
                              <span
                                className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                                  isSelected ? 'bg-rose-600' : isDone ? 'bg-celadon-600' : 'bg-paper-400'
                                }`}
                              />
                              <p
                                title={`第${ch.number}${labels.chapter} ${ch.title}`}
                                className={`flex-1 truncate text-xs ${
                                  isSelected ? 'font-semibold text-stone-900' : 'font-medium text-stone-700'
                                }`}
                              >
                                第{ch.number}{labels.chapter} {ch.title}
                              </p>
                              <button
                                type="button"
                                disabled={restricted || aiLoading || deaiLoading || accepting}
                                onClick={e => { e.stopPropagation(); deleteChapter(ch.id); }}
                                className="delete-btn shrink-0 rounded p-0.5 text-stone-300 opacity-0 transition-opacity hover:text-rose-600"
                              >
                                <Trash2 size={11} />
                              </button>
                            </div>
                            <p className="mt-1 pl-3 text-[11px] text-stone-400 tabular-nums">{ch.wordCount.toLocaleString()} 字</p>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </aside>
      )}

      {/* 中央写作与右侧 AI 助手区 */}
      {selected ? (
        <div className={`${mobileTree && !immersive ? 'hidden md:flex' : 'flex'} min-h-0 min-w-0 flex-1 overflow-hidden`}>
          {/* 悬浮象牙纸白稿纸区 */}
          <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-paper-100 p-2 sm:p-4">
            <div className="paper-sheet flex min-h-0 flex-1 flex-col overflow-hidden">

              {/* 克制稿纸顶栏 */}
              <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-paper-200 px-5 py-3">
                <div className="flex min-w-0 items-baseline gap-2.5">
                  {!immersive && <button type="button" className="shrink-0 self-center p-1 md:hidden" title="打开目录" aria-label="打开目录" onClick={() => setMobileTree(true)}><BookOpen size={16} /></button>}
                  <h2 className="truncate font-serif text-[15px] font-semibold text-stone-900">
                    {writingMode === 'web' && selectedVolume
                      ? `第${selectedVolume.number}篇 · 第${selected.number}话　${selected.title}`
                      : `第${selected.number}章　${selected.title}`}
                  </h2>
                  {writingMode === 'web' && (
                    <span className="shrink-0 text-[11px] text-stone-400 tabular-nums">已写 {writtenChapterCount} 话</span>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  {onOpenChatForChapter && (
                    <button
                      type="button"
                      onClick={() => onOpenChatForChapter(selected.id)}
                      disabled={restricted}
                      title="带着本章上下文进入多轮 AI 创作讨论室"
                      className="inline-flex items-center gap-1 rounded-lg border border-paper-300 bg-paper-50 px-2.5 py-1 text-xs text-stone-600 transition-colors hover:bg-paper-100 hover:text-stone-900"
                    >
                      <MessageSquare size={12} /> 讨论
                    </button>
                  )}

                  <div className="inline-flex items-center overflow-hidden rounded-lg border border-paper-300 bg-paper-50">
                    <button
                      type="button"
                      onClick={toggleChapterComplete}
                      disabled={writingBlocked || accepting || (selected.status !== 'complete' && !selected.content.trim())}
                      title={selected.status === 'complete' ? '继续编辑本章' : autoExtractOnComplete ? '将本章标记为完稿并自动提取记忆候选' : '将本章标记为完稿'}
                      className={`inline-flex items-center gap-1 px-2.5 py-1 text-xs transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
                        selected.status === 'complete'
                          ? 'bg-celadon-50 font-medium text-celadon-700'
                          : 'text-stone-600 hover:bg-paper-100'
                      }`}
                    >
                      <Check size={12} /> {selected.status !== 'complete' ? '完稿' : saveStatus === 'error' ? '完稿未保存'
                        : saveStatus === 'dirty' || saveStatus === 'saving' ? '保存中…' : '已完稿'}
                    </button>
                    <button
                      type="button"
                      onClick={toggleAutoExtractOnComplete}
                      disabled={!allowsCollaboration(project, 'autoMemory')}
                      role="switch" aria-checked={autoExtractOnComplete && allowsCollaboration(project, 'autoMemory')} aria-label="完稿时自动提取记忆"
                      title={allowsCollaboration(project, 'autoMemory')
                        ? '切换：标记完稿时是否自动触发记忆提取（结果先进入候选审核区）'
                        : '编辑陪写模式下不允许自动提取记忆，请手动整理或切换协作模式'}
                      className={`border-l border-paper-300 px-2 py-1 text-[11px] transition-colors ${
                        autoExtractOnComplete ? 'bg-celadon-50/70 text-celadon-700' : 'text-stone-400 hover:text-stone-600'
                      }`}
                    >
                      {autoExtractOnComplete ? '自动提:开' : '自动提:关'}
                    </button>
                  </div>

                  {chapterDiffInfo?.syncStatus === 'modified' && (
                    <button
                      type="button"
                      onClick={() => setDiffModalOpen(true)}
                      title={`正文相对上次记忆提取已变更（+${chapterDiffInfo.addedParagraphs}/-${chapterDiffInfo.removedParagraphs} 段），点击查看 Diff 对比并增量提取`}
                      className="inline-flex items-center gap-1 rounded-lg border border-ochre-200 bg-ochre-50 px-2.5 py-1 text-xs font-medium text-ochre-700 transition-colors hover:bg-ochre-100"
                    >
                      <GitCompare size={12} />
                      +{chapterDiffInfo.addedParagraphs}/-{chapterDiffInfo.removedParagraphs}
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={() => void extractChapterMemory('auto')}
                    disabled={writingBlocked || aiLoading || extractingMemory || !selected.content.trim()}
                    title={chapterDiffInfo?.syncStatus === 'modified' ? '正文已修改，点击按 Diff 增量提取变更部分记忆' : '从当前章节提取记忆候选'}
                    className="inline-flex items-center gap-1 rounded-lg border border-paper-300 bg-paper-50 px-2.5 py-1 text-xs text-stone-600 transition-colors hover:bg-paper-100 hover:text-stone-900 disabled:opacity-45"
                  >
                    {extractingMemory ? <Loader2 size={12} className="animate-spin" /> : <Database size={12} />}
                    {chapterDiffInfo?.syncStatus === 'modified' ? '增量提取' : '提取记忆'}
                  </button>

                  <button
                    type="button"
                    onClick={() => setHistoryOpen(true)}
                    disabled={restricted}
                    title="查看版本历史"
                    aria-label="查看版本历史"
                    className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-paper-300 bg-paper-50 text-stone-600 transition-colors hover:bg-paper-100 hover:text-stone-900"
                  >
                    <History size={13} />
                  </button>

                  <button
                    type="button"
                    onClick={exportTxt}
                    title="导出全文 TXT"
                    aria-label="导出全文 TXT"
                    className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-paper-300 bg-paper-50 text-stone-600 transition-colors hover:bg-paper-100 hover:text-stone-900"
                  >
                    <Download size={13} />
                  </button>

                  <button
                    type="button"
                    onClick={() => setImmersive(!immersive)}
                    title={immersive ? '退出沉浸模式' : '沉浸模式'}
                    aria-label={immersive ? '退出沉浸模式' : '沉浸模式'}
                    className={`inline-flex h-7 w-7 items-center justify-center rounded-lg border transition-colors ${
                      immersive
                        ? 'border-ink-900 bg-ink-900 text-paper-50'
                        : 'border-paper-300 bg-paper-50 text-stone-600 hover:bg-paper-100 hover:text-stone-900'
                    }`}
                  >
                    {immersive ? <Minimize2 size={13} /> : <Maximize2 size={13} />}
                  </button>

                  <button
                    type="button"
                    onClick={() => setAiOpen(!aiOpen)}
                    className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-xs font-medium transition-colors ${
                      aiOpen
                        ? 'border-rose-200 bg-rose-50 text-rose-700'
                        : 'border-paper-300 bg-paper-50 text-stone-700 hover:bg-paper-100'
                    }`}
                  >
                    <Wand2 size={12} /> AI 助手
                  </button>
                </div>
              </div>

              {writingMode === 'web' && onNavigate && selected.content.trim() && (
                <SerialNextStep key={`${project.id}:${selected.id}`} project={project} chapter={selected} saveStatus={saveStatus} onChange={onChange}
                  disabled={accepting || aiLoading || deaiLoading || writingBlocked || splittingSections}
                  onOpen={chapter => selectChapter(chapter, true)} onAdd={addChapter} onNavigate={onNavigate} />
              )}
              {extractingMemory && <p role="status" className="shrink-0 border-b border-ochre-200 bg-ochre-50 px-5 py-1.5 text-xs text-ochre-700">
                {project.lang === 'ja' ? '記憶を抽出中です。本文や完成状態を変更すると、古い結果は反映されません。' : `本${labels.chapter}正在提取记忆。修改正文或完稿状态会使旧结果失效。`}
              </p>}
              {memoryNotice && (
                <div role="status" className="flex shrink-0 items-center justify-between gap-3 border-b border-celadon-200 bg-celadon-50 px-5 py-2 text-xs text-celadon-700">
                  <span>{memoryNotice}</span>
                  <div className="flex items-center gap-2 shrink-0">
                    {onNavigate && !restricted && (
                      <button
                        type="button"
                        onClick={() => onNavigate('candidates')}
                        className="inline-flex items-center gap-1 rounded-md border border-celadon-200 bg-paper-50 px-2.5 py-0.5 text-xs font-medium text-celadon-700 hover:bg-celadon-100"
                      >
                        前往候选审核 <ArrowRight size={11} />
                      </button>
                    )}
                    <button type="button" onClick={() => setMemoryNotice('')} title="关闭提示" className="text-celadon-700 hover:opacity-75">
                      <X size={13} />
                    </button>
                  </div>
                </div>
              )}

              {chapterMemoryState && !extractingMemory && (
                <div role="status" className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-paper-300 bg-paper-50 px-5 py-1.5 text-xs text-stone-700">
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                    <span className="font-medium text-ink-800">{project.lang === 'ja' ? '本話の記憶変化' : `本${labels.chapter}记忆变化`}：</span>
                    {chapterMemoryState.discovered > 0 && (
                      <span className="text-aiiro-700">
                        {project.lang === 'ja'
                          ? `${chapterMemoryState.discovered} 件の変化候補（設定未反映）`
                          : `发现 ${chapterMemoryState.discovered} 项变化，尚未写入设定`}
                      </span>
                    )}
                    {chapterMemoryState.pending > 0 && (
                      <span>
                        {project.lang === 'ja' ? '確認待ち ' : '待审 '}
                        {chapterMemoryState.pending}
                        （{project.lang === 'ja' ? '低リスク' : '低风险'} {chapterMemoryState.low} / {project.lang === 'ja' ? '要確認' : '需复核'} {chapterMemoryState.review} / {project.lang === 'ja' ? '競合' : '冲突'} {chapterMemoryState.conflict}
                        {chapterMemoryState.unknown > 0 ? ` / ${project.lang === 'ja' ? '未分類' : '未分类'} ${chapterMemoryState.unknown}` : ''}）
                      </span>
                    )}
                    {(chapterMemoryState.accepted > 0 || chapterMemoryState.rejected > 0 || chapterMemoryState.invalid > 0) && (
                      <span className="text-stone-500">
                        {project.lang === 'ja'
                          ? `確定 ${chapterMemoryState.accepted} · 却下 ${chapterMemoryState.rejected} · 失効 ${chapterMemoryState.invalid}`
                          : `已确认 ${chapterMemoryState.accepted} · 拒绝 ${chapterMemoryState.rejected} · 失效 ${chapterMemoryState.invalid}`}
                      </span>
                    )}
                  </div>
                  {onNavigate && !restricted && (chapterMemoryState.discovered > 0 || chapterMemoryState.pending > 0) && (
                    <button
                      type="button"
                      onClick={() => onNavigate(chapterMemoryState.discovered > 0 ? 'candidates' : 'memory')}
                      className="inline-flex items-center gap-1 rounded-md border border-paper-300 bg-white px-2 py-0.5 text-xs font-medium text-ink-800 hover:bg-paper-100"
                    >
                      {chapterMemoryState.discovered > 0
                        ? (project.lang === 'ja' ? '候補を確認' : '查看提取候选')
                        : (project.lang === 'ja' ? '記憶を審査' : '前往审核记忆')}
                      <ArrowRight size={11} />
                    </button>
                  )}
                </div>
              )}

              {/* 稿纸内部滚动区 */}
              <div className="scrollbar-thin flex-1 min-h-0 overflow-y-auto px-6 py-5 sm:px-10">
                <div className="mx-auto flex min-h-full w-full max-w-[740px] flex-col gap-3">
                  <BookProgress project={project} openThreads={openThreads}
                    onChooseBatch={count => onChange({ ...project, webSerial: { ...project.webSerial, rollingCount: count } })}
                    onContinue={() => {
                      const currentIndex = project.chapters.findIndex(chapter => chapter.id === selected?.id);
                      const next = currentIndex >= 0 ? project.chapters[currentIndex + 1] : undefined;
                      if (next) selectChapter(next, true); else addChapter();
                    }}
                    onAdjustTarget={targetWords => onChange({ ...project, targetLength: String(targetWords) })}
                    onPlanEnding={() => onNavigate?.('plot')} />

                  {/* 常驻 POV 与场景上下文胶囊条 */}
                  <div className="mb-5 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-paper-300 bg-paper-100/80 px-3.5 py-2 text-xs">
                    <div className="flex min-w-0 items-center gap-2">
                      <span className={`h-2 w-2 shrink-0 rounded-full ${focus?.issue ? 'bg-ochre-600' : 'bg-aiiro-600'}`} />
                      <span className={`truncate ${focus?.issue ? 'font-medium text-ochre-700' : 'text-stone-700'}`}>
                        {focus
                          ? focus.issue || [
                              focus.narrator ? `${focus.narrator.name}视角` : '全知视角',
                              disclosure === 'pov_only' ? label('严格限知', '一元視点') : disclosure === 'pov_plus_tagged' ? label('限知＋伏笔', '伏線付き') : label('全知', '全知視点'),
                              currentSceneTitle,
                              aiMode === 'dialogue' && speaker ? `${speaker.name}发言` : '',
                              flashbackEnabled && flashbackOrder ? `回忆时刻 ${flashbackOrder}` : '',
                            ].filter(Boolean).join(' · ')
                          : `${selected.wordCount.toLocaleString()} 字 · ${currentSceneTitle || '自由写作'}`}
                      </span>
                    </div>
                    <div className="flex shrink-0 items-center gap-2">
                      <span className="rounded bg-paper-50 px-2 py-0.5 text-[11px] text-stone-500 border border-paper-300">
                        {contextModeText}模式
                      </span>
                      <button
                        type="button"
                        onClick={() => setAiOpen(true)}
                        className="text-[11px] font-medium text-aiiro-600 hover:underline"
                      >
                        调整
                      </button>
                    </div>
                  </div>

                  {hasSelectedStale && selected && (
                    <div role="status" className="mb-4 flex flex-wrap items-center justify-between gap-2.5 rounded-xl border border-ochre-200 bg-ochre-50 px-4 py-2.5 text-xs text-ochre-700">
                      <span>上层规划曾有修改，当前{selectedVolume?.outlineStale ? labels.volumeOutline : ''}{selectedVolume?.outlineStale && selected?.outlineStale ? '与' : ''}{selected?.outlineStale ? labels.chapterOutline : ''}处于「待复核」状态，确认前会暂停 AI 生成。</span>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          disabled={restricted}
                          onClick={() => {
                            let next = selectedVolume?.outlineStale ? confirmVolumeOutlinesReviewed(project, selectedVolume.id, false) : project;
                            if (selected.outlineStale) {
                              next = { ...next, chapters: next.chapters.map(c => c.id === selected.id ? { ...c, outlineStale: false } : c) };
                            }
                            onChange(next);
                            if (aiResult.startsWith('错误：')) setAiResult('');
                          }}
                          className="rounded-md bg-ochre-600 px-2.5 py-1 text-xs font-medium text-paper-50 hover:bg-ochre-700"
                        >
                          确认规划无误，解除待复核
                        </button>
                        {onNavigate && !restricted && (
                          <>
                            <button type="button" onClick={() => onNavigate('volumes')} className="rounded-md border border-ochre-200 bg-paper-50 px-2.5 py-1 text-xs text-ochre-700">查看{labels.volumeOutline}</button>
                            <button type="button" onClick={() => onNavigate('plot')} className="rounded-md border border-ochre-200 bg-paper-50 px-2.5 py-1 text-xs text-ochre-700">查看{labels.chapterOutline}</button>
                          </>
                        )}
                      </div>
                    </div>
                  )}

                  {(acceptError || barState.deaiError || barState.aiError) && (
                    <div role="alert" className="mb-4 flex items-center justify-between gap-2.5 rounded-xl border border-rose-200 bg-rose-50 px-4 py-2.5 text-xs text-rose-800">
                      <span>{acceptError || barState.deaiError || barState.aiError}</span>
                      <div className="flex shrink-0 items-center gap-2">
                        {!acceptError && barState.deaiError && deaiBaseText && (
                          <button type="button" disabled={restricted} onClick={() => void runDeaiPolish(deaiBaseText, deaiSourceKind, deaiSelectionSnapshot)} className="rounded-md border border-rose-200 bg-paper-50 px-2.5 py-1 text-xs text-rose-700">
                            重试去味
                          </button>
                        )}
                        {!acceptError && barState.aiError && (
                          <button type="button" disabled={restricted} onClick={() => void runAI(selected, activeSectionSceneId)} className="rounded-md border border-rose-200 bg-paper-50 px-2.5 py-1 text-xs text-rose-700">
                            重试
                          </button>
                        )}
                        <button type="button" onClick={() => { if (acceptError) setAcceptError(''); else if (barState.deaiError) resetDeaiState(); else setAiResult(''); }} title="关闭错误提示" className="text-rose-700">
                          <X size={13} />
                        </button>
                      </div>
                    </div>
                  )}

                  {barState.mode === 'deai' ? (
                    <div ref={aiPreviewRef} className="animate-fade-in flex flex-col gap-3">
                      <div className="flex flex-wrap items-center justify-between gap-2.5 rounded-xl border border-ochre-200 bg-ochre-50 px-4 py-3">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-xs font-semibold text-ochre-700">
                            {deaiLoading ? '正在去 AI 味精修…' : '去 AI 味前后对比（未写入正典，确认后生效）'}
                          </span>
                          {deaiBeforeAnalysis && deaiAfterAnalysis && (
                            <span className="rounded-full border border-celadon-200 bg-celadon-50 px-2 py-0.5 text-[11px] text-celadon-700">
                              AI 味命中 {deaiBeforeAnalysis.totalHits} → {deaiAfterAnalysis.totalHits}
                            </span>
                          )}
                        </div>
                        <div className="flex items-center gap-2">
                          <ModuleModelPicker moduleKey="deai" compact />
                          <div className="flex gap-1">
                            {(['diff', 'split', 'after'] as DeaiViewMode[]).map(mode => (
                              <button
                                key={mode}
                                type="button"
                                onClick={() => setDeaiViewMode(mode)}
                                className={`rounded-md border px-2.5 py-1 text-[11px] transition-colors ${
                                  deaiViewMode === mode
                                    ? 'border-ochre-200 bg-ochre-100 font-semibold text-ochre-700'
                                    : 'border-paper-300 bg-paper-50 text-stone-600'
                                }`}
                              >
                                {mode === 'diff' ? '红删绿增' : mode === 'split' ? '原稿对照' : '仅看去味稿'}
                              </button>
                            ))}
                          </div>
                        </div>
                      </div>

                      {deaiBeforeAnalysis && deaiBeforeAnalysis.findings.length > 0 && (
                        <div className="flex flex-wrap gap-1.5">
                          {deaiBeforeAnalysis.findings.slice(0, 8).map((item, idx) => (
                            <span key={idx} className="rounded-full border border-ochre-200 bg-ochre-50 px-2 py-0.5 text-[11px] text-ochre-700">
                              {item.label} ×{item.count}
                            </span>
                          ))}
                        </div>
                      )}

                      {deaiLoading || deaiViewMode === 'after' ? (
                        <div className="writing-area max-w-none whitespace-pre-wrap rounded-xl border border-paper-300 bg-paper-100/60 px-5 py-4 text-base leading-[2.2] text-stone-900">
                          {deaiResult || '正在分析句式与禁用词…'}
                        </div>
                      ) : deaiViewMode === 'split' ? (
                        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                          <div className="rounded-xl border border-rose-200 bg-rose-50/70 p-4 text-sm leading-loose text-rose-900 whitespace-pre-wrap">
                            <div className="mb-2 text-xs font-semibold">去味前原稿</div>
                            {deaiBaseText}
                          </div>
                          <div className="rounded-xl border border-celadon-200 bg-celadon-50/70 p-4 text-sm leading-loose text-celadon-700 whitespace-pre-wrap">
                            <div className="mb-2 text-xs font-semibold">去 AI 味后</div>
                            {deaiResult}
                          </div>
                        </div>
                      ) : (
                        <div className="writing-area max-w-none whitespace-pre-wrap rounded-xl border border-paper-300 bg-paper-100/60 px-5 py-4 text-base leading-[2.2] text-stone-900">
                          {deaiParagraphDiff.map((row, idx) => (
                            <div
                              key={idx}
                              className={`mb-1.5 rounded-md ${row.kind === 'equal' ? '' : 'px-2 py-0.5'} ${
                                row.kind === 'removed'
                                  ? 'bg-rose-100 text-rose-900 line-through'
                                  : row.kind === 'added'
                                    ? 'bg-celadon-100 text-celadon-700'
                                    : ''
                              }`}
                            >
                              {row.text || '\u00A0'}
                            </div>
                          ))}
                        </div>
                      )}

                      {!deaiLoading && deaiBaseText && (
                        <div className="flex items-center gap-2 border-t border-dashed border-paper-300 pt-2.5">
                          <input
                            value={quickBannedInput}
                            onChange={e => setQuickBannedInput(e.target.value)}
                            placeholder="发现残留禁用词？输入后追加并重跑（逗号分隔）"
                            className="field-input flex-1 py-1.5 px-2.5 text-xs"
                          />
                          <select
                            value={quickBanScope}
                            onChange={e => setQuickBanScope(e.target.value as 'project' | 'global')}
                            className="field-input w-20 py-1.5 px-2 text-xs"
                          >
                            <option value="project">{label('本作', 'この作品')}</option>
                            <option value="global">{label('全局', '全作品')}</option>
                          </select>
                          <button
                            type="button"
                            onClick={() => void addQuickBannedWordsAndRerun()}
                            disabled={restricted || !quickBannedInput.trim() || deaiLoading}
                            className="shrink-0 rounded-lg border border-ochre-200 bg-ochre-50 px-3 py-1.5 text-xs text-ochre-700 hover:bg-ochre-100 disabled:opacity-45"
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
                          readOnly={writeLocked || aiLoading || deaiLoading || accepting}
                          onChange={e => updateContent(e.target.value)}
                          onSelect={captureSelection}
                          onMouseUp={captureSelection}
                          onKeyUp={captureSelection}
                          placeholder={'　　开始写作……\n\n　　每段首行缩进，保持细腻的动作与感官描写。'}
                          className="writing-area w-full resize-none border-none bg-transparent text-stone-900 outline-none"
                          style={{
                            minHeight: barState.mode === 'ai' ? 140 : 460,
                            overflow: barState.mode === 'ai' ? 'auto' : 'hidden',
                          }}
                        />
                      )}

                      {barState.mode === 'ai' && (
                        <div
                          ref={aiPreviewRef}
                          className={`animate-fade-in flex flex-col gap-2.5 ${
                            barState.hasProse ? 'mt-5 border-t border-dashed border-rose-300 pt-4' : ''
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-xs font-semibold text-rose-700">
                              {aiLoading
                                ? 'AI 正在生成内容…'
                                : rewriteDiff
                                  ? '选区改写对比（待接受）'
                                  : 'AI 生成内容（待接受，尚未写入正文）'}
                            </span>
                            <span className="text-xs text-stone-400 tabular-nums">
                              {aiResult.replace(/\s/g, '').length.toLocaleString()} 字
                            </span>
                          </div>
                          {rewriteDiff ? (
                            <div className="writing-area max-w-none whitespace-pre-wrap rounded-xl border border-rose-200 bg-rose-50/50 px-5 py-4 text-base leading-[2.2] text-stone-900">
                              <span>{rewriteDiff.prefix}</span>
                              {rewriteDiff.removed && <del className="bg-rose-100 text-rose-900">{rewriteDiff.removed}</del>}
                              {rewriteDiff.added && <ins className="bg-celadon-100 text-celadon-700 no-underline">{rewriteDiff.added}</ins>}
                              <span>{rewriteDiff.suffix}</span>
                            </div>
                          ) : (
                            <div
                              className={`writing-area max-w-none whitespace-pre-wrap text-base leading-[2.3] text-stone-900 ${
                                barState.hasProse ? 'rounded-xl border border-rose-200 bg-rose-50/40 px-5 py-4' : 'py-1'
                              }`}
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

              {/* 底部精简悬浮状态条 */}
              {barState.showBar && (
                <footer className="flex shrink-0 flex-wrap items-center justify-between gap-2.5 border-t border-paper-200 bg-paper-50 px-5 py-2.5">
                  <div className="flex flex-wrap items-center gap-2 text-xs text-stone-500 tabular-nums">
                    <span className={`h-2 w-2 rounded-full ${aiLoading || deaiLoading ? 'bg-ochre-500 animate-pulse' : 'bg-celadon-600'}`} />
                    {barState.mode === 'ai' && (
                      <span>{pending ? '尚未发送' : aiLoading ? '流式生成中…' : `AI 候选预览 · ${aiResult.replace(/\s/g, '').length.toLocaleString()} 字`}</span>
                    )}
                    {barState.mode === 'ai' && candidateId && !aiLoading && selected.id === resultChapterId && (
                      <span className="text-stone-400">
                        输入 {draftUsage?.inputTokens ?? '—'} / 输出 {draftUsage?.outputTokens ?? '—'} · {cacheLabel(draftUsage)}
                      </span>
                    )}
                    {barState.mode === 'deai' && (
                      <span>
                        {deaiLoading ? '去 AI 味精修中…' : '去 AI 味预览'}
                        {deaiBeforeAnalysis && deaiAfterAnalysis ? ` · AI 味 ${deaiBeforeAnalysis.totalHits} → ${deaiAfterAnalysis.totalHits}` : ''}
                      </span>
                    )}
                    {barState.mode === 'prose' && (
                      <span>
                        {selected.wordCount.toLocaleString()} 字
                        {selection ? ` · 已选中 ${selection.text.replace(/\s/g, '').length} 字` : ''}
                      </span>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    {barState.mode === 'prose' && selection && (
                      <button
                        type="button"
                        onClick={() => { setAiOpen(true); setAiMode('rewrite'); }}
                        title="对当前选中的正文片段进行局部改写"
                        className="inline-flex items-center gap-1 rounded-full border border-rose-200 bg-rose-50 px-3 py-1 text-xs font-medium text-rose-700 hover:bg-rose-100"
                      >
                        <Sparkles size={12} /> 改写选区（{selection.text.replace(/\s/g, '').length} 字）
                      </button>
                    )}

                    {barState.showDeaiButton && (
                      <button
                        type="button"
                        onClick={() => {
                          if (barState.mode === 'ai') {
                            void runDeaiPolish(aiResult, aiMode === 'rewrite' ? 'selection' : 'ai_result', aiMode === 'rewrite' ? selection : null);
                          } else {
                            void runDeaiPolish(selection ? selection.text : selected.content, selection ? 'selection' : 'chapter', selection);
                          }
                        }}
                        disabled={restricted || aiLoading || deaiLoading || accepting}
                        className="btn-ghost rounded-full px-3 py-1 text-xs"
                      >
                        {deaiLoading ? <Loader2 size={12} className="animate-spin" /> : <Sparkles size={12} />}
                        {barState.mode === 'prose' && selection ? '去选区 AI 味' : '去 AI 味'}
                      </button>
                    )}

                    {barState.showRewriteButton && (
                      <button
                        type="button"
                        onClick={() => {
                          if (barState.mode === 'deai') {
                            void runDeaiPolish(deaiBaseText, deaiSourceKind, deaiSelectionSnapshot);
                          } else {
                            void runAI(selected, activeSectionSceneId);
                          }
                        }}
                        disabled={restricted || aiLoading || deaiLoading || accepting || splittingSections}
                        className="btn-ghost rounded-full px-3 py-1 text-xs"
                      >
                        <RotateCcw size={12} /> 重写
                      </button>
                    )}

                    {barState.showAcceptOriginalButton && (
                      <button
                        type="button"
                        onClick={() => void insertResult()}
                        disabled={restricted || aiLoading || deaiLoading || accepting}
                        className="btn-ghost rounded-full px-3 py-1 text-xs"
                      >
                        改用原稿
                      </button>
                    )}

                    {barState.showCopyButton && (
                      <button
                        type="button"
                        onClick={() => void copyText(barState.mode === 'deai' ? deaiResult : aiResult)}
                        className="btn-ghost rounded-full px-3 py-1 text-xs"
                      >
                        {copied ? <Check size={12} className="text-celadon-600" /> : <Copy size={12} />}
                        {copied ? '已复制' : '复制'}
                      </button>
                    )}

                    {barState.showDiscardButton && (
                      <button
                        type="button"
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
                        className="btn-ghost rounded-full px-3 py-1 text-xs"
                      >
                        放弃
                      </button>
                    )}

                    {barState.showAcceptButton && (
                      <button
                        type="button"
                        onClick={() => void (barState.mode === 'deai' ? acceptDeaiResult() : insertResult())}
                        disabled={restricted || aiLoading || deaiLoading || accepting}
                        className="btn-primary rounded-full px-4 py-1 text-xs"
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
                </footer>
              )}
            </div>
          </div>

          {/* 右侧 AI 写作助手抽屉 */}
          {aiOpen && (
            <aside className="animate-fade-in flex h-full w-80 max-w-full shrink-0 min-h-0 flex-col overflow-hidden border-l border-paper-300 bg-stone-50 max-[1199px]:absolute max-[1199px]:inset-y-0 max-[1199px]:right-0 max-[1199px]:z-20">
              <div className="shrink-0 border-b border-paper-300 px-4 py-3">
                <div className="mb-2.5 flex items-center justify-between gap-2">
                  <p className="text-xs font-semibold text-stone-900">AI 写作助手</p>
                  <button
                    type="button"
                    aria-label="收起 AI 写作助手"
                    onClick={() => setAiOpen(false)}
                    className="rounded p-1 text-stone-400 hover:bg-paper-200 hover:text-stone-700"
                  >
                    <X size={13} />
                  </button>
                </div>
                <div className="mb-2.5">
                  <ModuleModelPicker moduleKey="writing" compact />
                </div>
                <div className="flex gap-1 rounded-xl border border-paper-300 bg-paper-100 p-1">
                  {aiModes.map(m => {
                    const MIcon = m.icon;
                    const active = aiMode === m.key;
                    return (
                      <button
                        key={m.key}
                        type="button"
                        disabled={aiLoading || deaiLoading || accepting}
                        onClick={() => { setAiMode(m.key); setAiInput(''); }}
                        className={`flex flex-1 items-center justify-center gap-1 rounded-lg py-1.5 text-[11px] font-medium transition-colors ${
                          active
                            ? 'bg-rose-600 text-paper-50 shadow-sm'
                            : 'text-stone-600 hover:bg-paper-50 hover:text-stone-900'
                        }`}
                      >
                        <MIcon size={11} />{m.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="scrollbar-thin flex-1 min-h-0 overflow-y-auto px-4 py-3">
                <fieldset disabled={restricted || aiLoading || deaiLoading || accepting} className="m-0 min-w-0 border-none p-0 space-y-3">
                  {/* 文风与写作 Skill 卡 */}
                  <div className="rounded-xl border border-paper-300 bg-paper-50 p-3">
                    <div className="mb-2 flex items-center justify-between">
                      <span className="text-[11px] font-semibold text-stone-700">文风与写作 Skill</span>
                      {onNavigate && (
                        <button
                          type="button"
                          onClick={() => onNavigate('prompts')}
                          className="text-[11px] text-rose-600 hover:underline"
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
                      className="field-input mb-1.5 py-1.5 px-2.5 text-[11px]"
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
                      className="field-input mb-2 py-1.5 px-2.5 text-[11px]"
                    >
                      {NARRATIVE_VOICE_OPTIONS.map(opt => (
                        <option key={opt.value || 'default'} value={opt.value}>{voiceLabel(opt.value)}</option>
                      ))}
                    </select>
                    <div className="flex flex-wrap gap-1">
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
                            className={`rounded-full border px-2 py-0.5 text-[10px] transition-colors ${
                              active
                                ? 'border-rose-200 bg-rose-50 font-medium text-rose-700'
                                : 'border-paper-300 bg-paper-100 text-stone-600 hover:bg-paper-200'
                            }`}
                          >
                            {active ? '✓ ' : ''}{label(skill.name, skill.nameJa)}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {/* 分节进度可视化时间轴 */}
                  {aiMode === 'section' && (
                    <div className="rounded-xl border border-paper-300 bg-paper-50 p-3 space-y-2.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[11px] font-semibold text-stone-700">
                          {writingMode === 'web' ? '单话目标字数' : '本章目标字数'}
                        </span>
                        <div className="flex items-center gap-1">
                          <input
                            aria-label={writingMode === 'web' ? '写作台单话目标字数' : '写作台单章目标字数'}
                            type="number"
                            min={300}
                            max={50000}
                            step={500}
                            value={effectiveTargetLength}
                            onChange={e => handleQuickTargetLengthChange(Number(e.target.value))}
                            className="field-input w-20 py-1 px-2 text-right text-[11px] tabular-nums"
                          />
                          <span className="text-[11px] text-stone-400">字</span>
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
                          <div className="flex items-center justify-between text-[11px] text-stone-500">
                            <span className="tabular-nums">分节进度 · {draftedSectionCount}/{selectedScenes.length} 节</span>
                            <button
                              type="button"
                              disabled={splittingSections || aiLoading}
                              onClick={() => void triggerQuickSplitSections()}
                              className="text-[11px] font-medium text-rose-600 hover:underline disabled:opacity-45"
                            >
                              {splittingSections ? '拆节中…' : '重拆未写节'}
                            </button>
                          </div>

                          {/* 竖向时间轴 */}
                          <div className="scrollbar-thin max-h-40 space-y-1 overflow-y-auto pr-1">
                            {selectedScenes.map((s, idx) => {
                              const isTarget = activeTargetScene?.id === s.id;
                              const isLast = idx === selectedScenes.length - 1;
                              return (
                                <button
                                  key={s.id}
                                  type="button"
                                  onClick={() => {
                                    setAiSceneId(s.id);
                                    setPovEntityId('');
                                    setDisclosure('pov_only');
                                  }}
                                  className={`relative flex w-full items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left text-[11px] transition-colors ${
                                    isTarget
                                      ? 'bg-rose-50/80 font-medium text-rose-700'
                                      : s.drafted
                                        ? 'text-celadon-700 hover:bg-paper-100'
                                        : 'text-stone-600 hover:bg-paper-100'
                                  }`}
                                >
                                  {!isLast && (
                                    <span
                                      aria-hidden="true"
                                      className="absolute left-[14px] top-5 bottom-[-6px] w-px bg-paper-300"
                                    />
                                  )}
                                  <span className="relative z-10 flex min-w-0 flex-1 items-center gap-2">
                                    <span
                                      className={`flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-full border ${
                                        s.drafted
                                          ? 'border-celadon-600 bg-celadon-600 text-paper-50'
                                          : isTarget
                                            ? 'border-rose-600 bg-paper-50 ring-2 ring-rose-100'
                                            : 'border-paper-400 bg-paper-50'
                                      }`}
                                    >
                                      {s.drafted ? <Check size={9} strokeWidth={3} /> : isTarget ? <span className="h-1.5 w-1.5 rounded-full bg-rose-600" /> : null}
                                    </span>
                                    <span className="truncate">第{idx + 1}节 · {s.title || '未命名节'}</span>
                                  </span>
                                  {s.targetLength && <span className="shrink-0 text-[10px] text-stone-400 tabular-nums">{s.targetLength}字</span>}
                                </button>
                              );
                            })}
                          </div>

                          <label className="flex cursor-pointer items-center gap-1.5 pt-1 text-[11px] text-stone-600">
                            <input
                              type="checkbox"
                              checked={autoChainNextSection}
                              onChange={e => setAutoChainNextSection(e.target.checked)}
                            />
                            <span>接受后自动写下一节（每节仍需确认接受）</span>
                          </label>
                        </>
                      ) : (
                        <div className="text-[11px] leading-relaxed text-stone-500">
                          {writingMode === 'web' && effectiveTargetLength <= 4500 ? (
                            <div className="flex items-center justify-between gap-2">
                              <span>Web 短篇单话可直接一次写入，也可拆节：</span>
                              <button
                                type="button"
                                disabled={splittingSections || aiLoading}
                                onClick={() => void triggerQuickSplitSections()}
                                className="shrink-0 rounded-md border border-paper-300 bg-paper-100 px-2 py-1 text-[11px] text-stone-700 hover:bg-paper-200"
                              >
                                {splittingSections ? '拆节中…' : '拆成多节'}
                              </button>
                            </div>
                          ) : (
                            <div className="flex items-center justify-between gap-2">
                              <span>尚未拆节（建议 {getRecommendedSectionCount(effectiveTargetLength, project.lang)} 节）：</span>
                              <button
                                type="button"
                                disabled={splittingSections || aiLoading}
                                onClick={() => void triggerQuickSplitSections()}
                                className="shrink-0 rounded-md border border-rose-200 bg-rose-50 px-2.5 py-1 text-[11px] font-medium text-rose-700 hover:bg-rose-100"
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
                    <div className={`rounded-xl border p-2.5 text-[11px] leading-relaxed ${
                      aiSceneId && activeTargetScene?.targetLength
                        ? 'border-rose-200 bg-rose-50 text-rose-800'
                        : 'border-ochre-200 bg-ochre-50 text-ochre-700'
                    }`}>
                      {aiSceneId && activeTargetScene?.targetLength ? (
                        <span>已选定场景目标字数：约 {activeTargetScene.targetLength} 字。</span>
                      ) : (
                        <div className="flex items-center justify-between gap-2">
                          <span>短幅模式（约 400～800 字）；本章已规划 {selectedScenes.length} 节（每节约 {activeTargetSectionLength ?? effectiveTargetLength} 字）。</span>
                          <button
                            type="button"
                            onClick={() => setAiMode('section')}
                            className="shrink-0 rounded border border-ochre-200 bg-paper-50 px-2 py-0.5 text-[11px] font-medium text-ochre-700"
                          >
                            切到按节
                          </button>
                        </div>
                      )}
                    </div>
                  )}

                  {/* 上下文模式与视角设置卡 */}
                  <div className="rounded-xl border border-paper-300 bg-paper-50 p-3 space-y-2.5">
                    <div role="group" aria-label="上下文模式" className="flex rounded-lg bg-paper-200 p-1">
                      {([['auto', '自动', '自動'], ['assisted', '辅助', '補助'], ['professional', '专业', '詳細']] as const).map(([key, zh, ja]) =>
                        <button
                          key={key}
                          type="button"
                          aria-pressed={contextMode === key}
                          onClick={() => setContextMode(key)}
                          className={`min-w-0 flex-1 rounded-md py-1 text-[11px] transition-colors ${
                            contextMode === key ? 'bg-paper-50 font-medium text-stone-900 shadow-sm' : 'text-stone-500 hover:text-stone-800'
                          }`}
                        >
                          {label(zh, ja)}
                        </button>)}
                    </div>

                    {contextMode === 'professional' && (
                      <label className="block text-[11px] text-stone-600">
                        输入预算（tokens）
                        <input
                          type="number"
                          min={1000}
                          max={28000}
                          step={1}
                          className="field-input mt-1 py-1.5 px-2.5 text-xs"
                          value={inputBudget}
                          placeholder={`默认 ${aiMode === 'section' || aiMode === 'scene' ? 28000 : 18000}`}
                          onChange={e => setInputBudget(e.target.value)}
                        />
                      </label>
                    )}

                    {focus && (
                      <p role="status" className="text-[11px] leading-relaxed text-stone-600">
                        {focus.issue || [focus.reason, focus.narrator && `${focus.narrator.name}视角`, aiMode === 'dialogue' && speaker && `${speaker.name}发言`].filter(Boolean).join(' · ')}
                      </p>
                    )}

                    {!!selected.scenes?.length && (
                      <label className="block text-[11px] text-stone-500">
                        目标场景
                        <select
                          value={aiSceneId}
                          onChange={event => {
                            const sceneId = event.target.value;
                            setAiSceneId(sceneId);
                            setPovEntityId('');
                            setDisclosure('pov_only');
                          }}
                          className="field-input mt-1 py-1.5 px-2.5 text-xs"
                        >
                          <option value="">{selected.scenes.length > 1 && aiMode !== 'section' ? '请选择场景' : '自动选择'}</option>
                          {selected.scenes.map((scene, index) => <option key={scene.id} value={scene.id}>{index + 1}. {scene.title || '未命名场景'}</option>)}
                        </select>
                      </label>
                    )}

                    <label className="block text-[11px] text-stone-500">
                      视角角色
                      <select
                        value={povEntityId}
                        onChange={event => {
                          const value = event.target.value; setPovEntityId(value);
                          if (disclosure === 'omniscient') setDisclosure('pov_only');
                        }}
                        className="field-input mt-1 py-1.5 px-2.5 text-xs"
                      >
                        <option value="">沿用场景视角</option>
                        {project.characters.map((character, index) => <option key={character.id} value={character.id}>{index + 1}. {character.name}（{character.role}）</option>)}
                      </select>
                    </label>

                    <label className="block text-[11px] text-stone-500">
                      知识披露
                      <select
                        value={disclosure}
                        onChange={event => {
                          setDisclosure(event.target.value as typeof disclosure);
                          if (event.target.value === 'omniscient') setPovEntityId('');
                        }}
                        className="field-input mt-1 py-1.5 px-2.5 text-xs"
                      >
                        <option value="pov_only">{label('严格限知', '一元視点')}</option>
                        <option value="pov_plus_tagged">{label('限知＋伏笔标记', '伏線付き')}</option>
                        <option value="omniscient">{label('全知', '全知視点')}</option>
                      </select>
                    </label>

                    <div className="border-t border-paper-200 pt-2">
                      <label className="flex cursor-pointer items-center gap-1.5 text-[11px] font-medium text-stone-700">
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
                        <div className="mt-2 space-y-1.5">
                          <select
                            aria-label="回忆锚定章节"
                            value={flashbackChapterId}
                            onChange={e => {
                              const cid = e.target.value;
                              setFlashbackChapterId(cid);
                              const ch = project.chapters.find(item => item.id === cid);
                              if (ch) setFlashbackOrder(String(ch.number));
                            }}
                            className="field-input py-1 px-2 text-[11px]"
                          >
                            <option value="">自定义时刻（或选回忆目标章）</option>
                            {project.chapters.map(c => (
                              <option key={c.id} value={c.id}>截至第{c.number}章 · {c.title}</option>
                            ))}
                          </select>
                          <div className="flex gap-1.5">
                            <input
                              aria-label="回忆故事时刻序号"
                              type="number"
                              value={flashbackOrder}
                              onChange={e => setFlashbackOrder(e.target.value)}
                              placeholder="时刻序号"
                              className="field-input flex-1 py-1 px-2 text-[11px]"
                            />
                            <input
                              aria-label="回忆时间线"
                              value={flashbackTimelineId}
                              onChange={e => setFlashbackTimelineId(e.target.value)}
                              placeholder="main"
                              className="field-input w-20 py-1 px-2 text-[11px]"
                            />
                          </div>
                          <p className="text-[10px] leading-snug text-stone-400">
                            自动屏蔽该时刻之后的事实、事件、关系变化、新伏笔及后续章原文。
                          </p>
                        </div>
                      )}
                    </div>

                    {project.characters.some(c => c.addressRules?.some(r => r.occasion && r.occasion !== 'general')) && (
                      <label className="block text-[11px] text-stone-600">
                        {label('称呼场合', '呼び方の場面')}
                        <select
                          value={occasion}
                          className="field-input mt-1 py-1.5 px-2.5 text-xs"
                          onChange={e => setOccasion(e.target.value as SpeechOccasion)}
                        >
                          {Object.entries(occasions).map(([key, pair]) => <option key={key} value={key}>{label(pair[0], pair[1])}</option>)}
                        </select>
                      </label>
                    )}
                  </div>

                  {aiMode === 'rewrite' && (
                    <div className="rounded-xl border border-paper-300 bg-paper-50 p-3">
                      <div className="mb-1 flex items-center justify-between">
                        <span className="text-[11px] font-medium text-stone-600">
                          {selection ? `已锁定选区（${selection.text.replace(/\s/g, '').length} 字）` : '未选中正文片段'}
                        </span>
                        {selection && (
                          <button type="button" onClick={() => setSelection(null)} className="text-[11px] text-stone-400 hover:text-stone-700">
                            清除
                          </button>
                        )}
                      </div>
                      <p className="max-h-14 overflow-hidden text-ellipsis text-[11px] leading-relaxed text-stone-500">
                        {selection ? selection.text : '请在左侧正文编辑框中选中要局部改写的段落。'}
                      </p>
                      <div className="mt-2 border-t border-paper-200 pt-2">
                        <span className="block text-[11px] font-medium text-stone-600 mb-1.5">
                          {project.lang === 'ja' ? 'シーン化リライト（任意）' : '场景化重写侧重（可选）'}
                        </span>
                        <div className="flex flex-wrap gap-1.5">
                          {([
                            ['', project.lang === 'ja' ? '自由改稿' : '自由改写'],
                            ['action', project.lang === 'ja' ? '動作・間' : '侧重动作'],
                            ['dialogue', project.lang === 'ja' ? '会話・含意' : '侧重对话'],
                            ['sensory', project.lang === 'ja' ? '五感描写' : '侧重感官'],
                          ] as const).map(([key, textLabel]) => (
                            <button
                              key={key || 'free'}
                              type="button"
                              aria-pressed={sceneRewriteFocus === key}
                              onClick={() => setSceneRewriteFocus(key)}
                              className={`rounded-md border px-2 py-0.5 text-[11px] transition-colors ${
                                sceneRewriteFocus === key
                                  ? 'border-rose-300 bg-rose-50 text-rose-700 font-medium'
                                  : 'border-paper-300 bg-white text-stone-600 hover:bg-paper-100'
                              }`}
                            >
                              {textLabel}
                            </button>
                          ))}
                        </div>
                      </div>
                      {rewriteOriginal && aiResult && !aiResult.startsWith('错误：') && (() => {
                        const factRisks = detectAddedFactRisks(
                          rewriteOriginal,
                          aiResult,
                          project.characters.map(c => c.name),
                          project.lang,
                        );
                        if (!factRisks.length) return null;
                        return (
                          <div role="status" className="mt-2 rounded-lg border border-ochre-200 bg-ochre-50 p-2 text-[11px] text-ochre-800 space-y-0.5">
                            <strong className="font-medium block">
                              {project.lang === 'ja' ? '新規事実リスク（記憶へ自動登録されません）' : '新增事实风险提示（不会自动写入记忆）'}
                            </strong>
                            {factRisks.map((risk, idx) => <p key={idx}>• {risk}</p>)}
                          </div>
                        );
                      })()}
                    </div>
                  )}

                  {aiMode === 'dialogue' && (
                    <label className="block text-[11px] text-stone-500">
                      说话角色
                      <select
                        aria-label="说话角色"
                        value={speaker?.id ?? ''}
                        onChange={e => setSpeakerId(e.target.value)}
                        className="field-input mt-1 py-1.5 px-2.5 text-xs"
                      >
                        <option value="" disabled>{project.characters.length ? '请选择发言人 / 話者' : '请先添加角色'}</option>
                        {project.characters.map((c, index) => <option key={c.id} value={c.id}>{index + 1}. {c.name}（{c.role}）</option>)}
                      </select>
                    </label>
                  )}

                  <textarea
                    value={aiInput}
                    onChange={e => setAiInput(e.target.value)}
                    rows={3}
                    placeholder={aiModes.find(m => m.key === aiMode)?.placeholder}
                    className="field-input scrollbar-thin resize-none text-xs leading-relaxed"
                  />
                  <IllustrationPromptPanel project={project} chapter={selected} scene={activeTargetScene} />
                </fieldset>
              </div>

              <div className="shrink-0 border-t border-paper-300 bg-paper-50 px-4 py-3">
                <button
                  type="button"
                  onClick={() => void runAI()}
                  disabled={restricted || aiLoading || deaiLoading || accepting || splittingSections}
                  className="btn-primary w-full justify-center text-xs py-2.5"
                >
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
            </aside>
          )}
        </div>
      ) : (
        <div className="flex flex-1 flex-col items-center justify-center gap-3 bg-paper-100 text-stone-400">
          <PenLine size={40} className="opacity-30" />
          <p className="text-sm">从左侧选择{labels.chapter}，或点击 + 新建</p>
          <button onClick={exportTxt} className="btn-ghost mt-2 text-xs">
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
