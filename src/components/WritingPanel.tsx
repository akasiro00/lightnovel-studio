import React, { Suspense, lazy, useState, useRef, useEffect } from 'react';
import { Project, Chapter } from '../types';
import { newChapter, newVolume } from '../storage';
import { orderChapters, confirmVolumeOutlinesReviewed } from '../planning';
import { useAIActivity } from './AIActivity';
import { continueWriting, generateDialogue, generateScene, rewriteSelection, type WritingTimeOverride } from '../generation';
import { hasConfiguredLLM } from '../llm';
import { Plus, Wand2, MessageSquare, Loader2, BookOpen, PenLine, ChevronRight, Copy, Check, Trash2, Download, Maximize2, Minimize2, History, Sparkles, Database, ArrowRight, X, GitCompare, Layers } from 'lucide-react';
import { useProjectSession } from '../store/ProjectStoreContext';
import { createChapterContentCandidate, createProjectSnapshotCandidate } from '../services/ai-candidate-helpers';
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
  const [selectedId, setSelectedId] = useState<string | null>(project.chapters[0]?.id ?? null);
  const [aiMode, setAiMode] = useState<AIMode>('continue');
  const [aiInput, setAiInput] = useState('');
  const [aiCharName, setAiCharName] = useState('');
  const [aiSceneId, setAiSceneId] = useState('');
  const [povEntityId, setPovEntityId] = useState('');
  const [disclosure, setDisclosure] = useState<'pov_only' | 'pov_plus_tagged' | 'omniscient'>('omniscient');
  const [flashbackEnabled, setFlashbackEnabled] = useState(false);
  const [flashbackChapterId, setFlashbackChapterId] = useState('');
  const [flashbackTimelineId, setFlashbackTimelineId] = useState('main');
  const [flashbackOrder, setFlashbackOrder] = useState('');
  const [aiResult, setAiResult] = useState('');
  const [resultChapterId, setResultChapterId] = useState<string | null>(null);
  const [aiLoading, setAiLoading] = useState(false);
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

  void promptTick;
  const promptWorkspace = promptConfigStore.getEffective(project.id, project.lang);
  const writingMode = getWritingMode(project);
  const labels = unitLabels(writingMode);
  const effectiveTargetLength = getEffectiveChapterTargetLength(project);

  useEffect(() => {
    if (initialChapterId && project.chapters.some(c => c.id === initialChapterId)) {
      setSelectedId(initialChapterId);
      onConsumeInitialChapter?.();
    }
  }, [initialChapterId, onConsumeInitialChapter, project.chapters]);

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
  const selectedVolume = selected ? project.volumes.find(v => v.id === selected.volumeId) : undefined;
  const selectedScenes = selected?.scenes ?? [];
  const nextUndraftedScene = selectedScenes.find(s => !s.drafted);
  const activeTargetScene = (aiSceneId ? selectedScenes.find(s => s.id === aiSceneId) : undefined)
    ?? nextUndraftedScene
    ?? selectedScenes[0];
  const draftedSectionCount = selectedScenes.filter(s => Boolean(s.drafted)).length;
  const hasSelectedStale = Boolean(selected?.outlineStale || selectedVolume?.outlineStale);
  const totalWords = project.chapters.reduce((s, c) => s + c.wordCount, 0);
  const writtenChapterCount = project.chapters.filter(c => c.content.trim().length > 0).length;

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
  };

  const deleteChapter = (id: string) => {
    if (!window.confirm(`确定删除这一${labels.chapter}？已有正文版本仍可从备份与版本记录中恢复。`)) return;
    const chapters = project.chapters
      .filter(c => c.id !== id)
      .map((c, i) => ({ ...c, number: i + 1 }));
    onChange({ ...project, chapters });
    setSelectedId(chapters[0]?.id ?? null);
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
    const release = activity.begin('写作台智能拆节');
    if (!release) return;
    setSplittingSections(true);
    setSectionSplitCandidateId(undefined);
    setAiResult('');
    try {
      await session.saveNow();
      const planned = await generateChapterSections(project, selected, {
        chapterTargetLength: effectiveTargetLength,
      });
      const nextProject = mergeChapterSections(project, selected.id, planned);
      const cid = await createProjectSnapshotCandidate(session, nextProject, 'chapter_sections', selected.id);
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
    const release = activity.begin();
    if (!release) return;
    setResultChapterId(targetChapter.id);
    setAiLoading(true); setAiResult(''); setCandidateId(undefined); setRewriteOriginal(''); setActiveSectionSceneId(undefined); resetDeaiState();
    try {
      await session.saveNow();
      const volume = activeProject.volumes.find(v => v.id === targetChapter.volumeId);
      if (targetChapter.outlineStale || volume?.outlineStale) throw new Error(`上层规划已修改，请先在${labels.volumeOutline}和${labels.chapterOutline}模块复核后再生成`);
      const onDelta = (_delta: string, accumulated: string) => setAiResult(accumulated);
      const directives = promptConfigStore.buildWritingDirectives(activeProject.id, activeProject.lang);
      const parsedFlashbackOrder = flashbackOrder.trim() !== '' ? Number(flashbackOrder) : NaN;
      const anchoredFlashbackChapter = flashbackChapterId
        ? activeProject.chapters.find(c => c.id === flashbackChapterId)
        : undefined;
      const timeOverride: WritingTimeOverride | undefined = flashbackEnabled && Number.isFinite(parsedFlashbackOrder)
        ? {
            storyTime: {
              timelineId: flashbackTimelineId.trim() || 'main',
              order: Math.trunc(parsedFlashbackOrder),
              label: anchoredFlashbackChapter
                ? `第${anchoredFlashbackChapter.number}${labels.chapter}·${anchoredFlashbackChapter.title}（回忆）`
                : '回忆时刻',
            },
            isFlashback: true,
            cutoffChapterNumber: anchoredFlashbackChapter?.number,
          }
        : undefined;

      const currentMode = getWritingMode(activeProject);
      const prevChapter = activeProject.chapters.find(c => c.number === targetChapter.number - 1);
      const recentChapterSummaries = activeProject.chapters
        .filter(c => c.number < targetChapter.number && c.number >= targetChapter.number - 3 && c.summary.trim())
        .sort((a, b) => a.number - b.number)
        .map(c => `第${c.number}${labels.chapter}《${c.title}》：${c.summary.trim()}`);

      let result = '';
      if (aiMode === 'section') {
        const scenes = targetChapter.scenes || [];
        const sectionScene = overrideSectionSceneId
          ? scenes.find(s => s.id === overrideSectionSceneId)
          : (aiSceneId ? scenes.find(s => s.id === aiSceneId) : undefined) ?? scenes.find(s => !s.drafted) ?? scenes[0];
        if (sectionScene) {
          result = await draftSection(activeProject, targetChapter, sectionScene.id, {
            instruction: aiInput,
            disclosure: sectionScene.povEntityId || povEntityId ? (disclosure === 'omniscient' ? 'pov_plus_tagged' : disclosure) : disclosure,
            povEntityId: povEntityId || sectionScene.povEntityId || undefined,
            prevChapterContent: prevChapter?.content,
            recentChapterSummaries,
            onDelta,
            promptDirectives: directives,
            timeOverride,
          });
          setAiResult(result);
          const fullContent = appendSectionContent(targetChapter.content, result);
          setActiveSectionSceneId(sectionScene.id);
          setCandidateId(await createChapterContentCandidate(session, activeProject.id, targetChapter.id, 'section_draft', fullContent, result, sectionScene.id));
        } else if (currentMode === 'web') {
          result = await draftWebEpisode(activeProject, targetChapter, {
            instruction: aiInput,
            disclosure,
            povEntityId: povEntityId || undefined,
            prevChapterContent: prevChapter?.content,
            recentChapterSummaries,
            onDelta,
            promptDirectives: directives,
            timeOverride,
          });
          setAiResult(result);
          const fullContent = appendSectionContent(targetChapter.content, result);
          setCandidateId(await createChapterContentCandidate(session, activeProject.id, targetChapter.id, 'chapter_draft', fullContent, result));
        } else {
          throw new Error('本章还没有拆节，请先点击「AI 自动拆节」，或切换到续写/场景模式。');
        }
      } else if (aiMode === 'continue') {
        result = await continueWriting(activeProject, targetChapter, aiInput, disclosure, aiSceneId || undefined, povEntityId || undefined, onDelta, directives, timeOverride);
        setAiResult(result);
        const fullContent = targetChapter.content ? `${targetChapter.content}\n\n${result}` : result;
        setCandidateId(await createChapterContentCandidate(session, activeProject.id, targetChapter.id, aiMode, fullContent, result));
      } else if (aiMode === 'dialogue') {
        const charName = aiCharName || activeProject.characters[0]?.name || '';
        if (!charName) throw new Error('请先在角色页添加角色');
        result = await generateDialogue(activeProject, charName, aiInput, targetChapter, disclosure, aiSceneId || undefined, onDelta, directives, timeOverride);
        setAiResult(result);
        const fullContent = targetChapter.content ? `${targetChapter.content}\n\n${result}` : result;
        setCandidateId(await createChapterContentCandidate(session, activeProject.id, targetChapter.id, aiMode, fullContent, result));
      } else if (aiMode === 'rewrite') {
        if (!selection || !selection.text.trim()) throw new Error('请先在左侧正文框中选中需要改写的片段');
        result = await rewriteSelection(activeProject, targetChapter, selection.text, aiInput, disclosure, aiSceneId || undefined, povEntityId || undefined, onDelta, directives, timeOverride);
        setAiResult(result);
        const fullContent = applySelectionReplacement(targetChapter.content, selection.start, selection.end, selection.text, result);
        setRewriteOriginal(selection.text);
        setCandidateId(await createChapterContentCandidate(session, activeProject.id, targetChapter.id, 'rewrite_selection', fullContent, result));
      } else {
        result = await generateScene(activeProject, aiInput, targetChapter, disclosure, aiSceneId || undefined, povEntityId || undefined, onDelta, directives, timeOverride);
        setAiResult(result);
        const fullContent = targetChapter.content ? `${targetChapter.content}\n\n${result}` : result;
        setCandidateId(await createChapterContentCandidate(session, activeProject.id, targetChapter.id, aiMode, fullContent, result));
      }
    } catch (e: any) {
      setAiResult('错误：' + e.message);
    } finally { setAiLoading(false); release(); }
  };

  const maybeChainNextSection = async (acceptedChapterId: string, acceptedSceneId?: string) => {
    if (aiMode !== 'section' || !autoChainNextSection || !acceptedSceneId) return;
    const latestScenes = await db.scenes.where('chapterId').equals(acceptedChapterId).sortBy('order');
    const nextScene = latestScenes.find(s => !s.drafted);
    const latestProject = session.getCurrent();
    const latestChapter = latestProject?.chapters.find(c => c.id === acceptedChapterId);
    if (nextScene && latestProject && latestChapter) {
      setAiSceneId(nextScene.id);
      setPovEntityId(nextScene.povEntityId || '');
      void runAI(latestChapter, nextScene.id, latestProject);
    }
  };

  const insertResult = async () => {
    if (!selected || !candidateId || selected.id !== resultChapterId || aiResult.startsWith('错误：')) return;
    const acceptedChapterId = selected.id;
    const acceptedSceneId = activeSectionSceneId;
    try {
      await session.runExclusive(async () => {
        await session.saveNow();
        await candidateService.accept(candidateId);
        await session.reload();
      });
      setAiResult(''); setCandidateId(undefined); setSelection(null); setRewriteOriginal(''); setActiveSectionSceneId(undefined); resetDeaiState();
      await maybeChainNextSection(acceptedChapterId, acceptedSceneId);
    } catch (error) { session.onError(error); }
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
    const release = activity.begin();
    if (!release) return;
    setAiOpen(true);
    setResultChapterId(selected.id);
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
      const outcome = await deaiPolish({
        project,
        text: targetText,
        chapter: selected,
        signal: release.signal,
        onDelta: (_delta, accumulated) => setDeaiResult(accumulated),
      });
      setDeaiResult(outcome.polished);
      setDeaiBeforeAnalysis(outcome.before);
      setDeaiAfterAnalysis(outcome.after);
      const sectionIdForDeai = sourceKind === 'ai_result' ? activeSectionSceneId : undefined;
      const fullContent = buildDeaiFullContent(selected, outcome.polished, sourceKind, selectionSnap, sectionIdForDeai);
      setDeaiCandidateId(
        await createChapterContentCandidate(session, project.id, selected.id, 'deai_polish', fullContent, outcome.polished, sectionIdForDeai),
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
    if (!selected || !deaiCandidateId || selected.id !== resultChapterId || deaiResult.startsWith('错误：')) return;
    const acceptedChapterId = selected.id;
    const acceptedSceneId = deaiSourceKind === 'ai_result' ? activeSectionSceneId : undefined;
    try {
      await session.runExclusive(async () => {
        await session.saveNow();
        await candidateService.accept(deaiCandidateId);
        await session.reload();
      });
      setAiResult(''); setCandidateId(undefined); setSelection(null); setRewriteOriginal(''); setActiveSectionSceneId(undefined); resetDeaiState();
      await maybeChainNextSection(acceptedChapterId, acceptedSceneId);
    } catch (error) { session.onError(error); }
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
    const release = activity.begin();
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

      const result = await extractSingleChapterMemory(project.id, targetChapterId, {
        mode,
        signal: release.signal,
        ensureSnapshot,
      });

      if (result.skipped && result.skipReason === 'synced') {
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

  const copyResult = async () => {
    await navigator.clipboard.writeText(aiResult);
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

  return (
    <div inert={aiLoading || deaiLoading} style={{ display: 'flex', height: '100%', position: 'relative' }}>

      {/* 章节列表（沉浸模式隐藏） */}
      {!immersive && (
        <div style={{ width: 168, flexShrink: 0, borderRight: '1px solid #ede9e3', background: '#fafaf9', display: 'flex', flexDirection: 'column' }}>
          <div style={{ padding: '12px', borderBottom: '1px solid #ede9e3', display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <div>
              <p style={{ fontSize: 12, fontWeight: 500, color: '#78716c' }}>{labels.chapter}</p>
              <p style={{ fontSize: 11, color: '#c4bfbb', marginTop: 2 }}>{totalWords.toLocaleString()} 字</p>
            </div>
            <button aria-label="添加正文章节" onClick={addChapter} style={{ padding: 4, border: 'none', background: 'transparent', cursor: 'pointer', color: '#e11d5a' }}>
              <Plus size={14} />
            </button>
          </div>
          <div style={{ flex: 1, overflow: 'auto', padding: '6px' }} className="scrollbar-thin">
            {project.chapters.length === 0 && <p style={{ fontSize: 12, color: '#d6d3d1', textAlign: 'center', marginTop: 24 }}>点击 + 新建{labels.chapter}</p>}
            {project.chapters.map((ch, i) => (
              <React.Fragment key={ch.id}>
              {(i === 0 || project.chapters[i - 1].volumeId !== ch.volumeId) && <p className="text-xs text-stone-500 px-2 py-3 font-medium">第{project.volumes.find(v => v.id === ch.volumeId)?.number}{labels.volume} · {project.volumes.find(v => v.id === ch.volumeId)?.title}</p>}
              <div
                onClick={() => { setSelectedId(ch.id); setAiResult(''); setResultChapterId(null); setCandidateId(undefined); setSelection(null); setRewriteOriginal(''); setMemoryNotice(''); setActiveSectionSceneId(undefined); setSectionSplitCandidateId(undefined); resetDeaiState(); }}
                className="chapter-card"
                style={{
                  background: selectedId === ch.id ? 'rgba(225,29,90,0.08)' : undefined,
                  boxShadow: selectedId === ch.id ? 'inset 3px 0 0 #e11d5a' : undefined,
                  position: 'relative',
                }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 4 }}>
                  <p style={{ fontSize: 12, fontWeight: 500, color: selectedId === ch.id ? '#e11d5a' : '#44403c', flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {ch.title}
                  </p>
                  <button onClick={e => { e.stopPropagation(); deleteChapter(ch.id); }}
                    style={{ padding: 2, border: 'none', background: 'transparent', cursor: 'pointer', color: '#d6d3d1', flexShrink: 0, opacity: 0 }}
                    className="delete-btn">
                    <Trash2 size={11} />
                  </button>
                </div>
                <p style={{ fontSize: 11, color: '#a8a29e', marginTop: 2 }}>{ch.wordCount.toLocaleString()} 字</p>
              </div>
              </React.Fragment>
            ))}
          </div>
        </div>
      )}

      {/* 写作区 */}
      {selected ? (
        <div style={{ flex: 1, display: 'flex', overflow: 'hidden' }}>
          {/* 正文编辑器 */}
          <div style={{ flex: 1, display: 'flex', flexDirection: 'column', background: '#fff' }}>
            <div style={{ padding: '12px 32px', borderBottom: '1px solid #f5f5f4', display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexShrink: 0 }}>
              <h2 style={{ fontSize: 14, fontWeight: 600, color: '#1c1917' }}>
                {writingMode === 'web' && selectedVolume
                  ? `第${selectedVolume.number}篇 · 第${selected.number}话　${selected.title}`
                  : `第${selected.number}章　${selected.title}`}
                {writingMode === 'web' && (
                  <span style={{ marginLeft: 8, fontSize: 11, fontWeight: 400, color: '#a8a29e' }}>已写 {writtenChapterCount} 话</span>
                )}
              </h2>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <span style={{ fontSize: 12, color: '#a8a29e' }}>{selected.wordCount.toLocaleString()} 字</span>
                {selection && (
                  <button onClick={() => { setAiOpen(true); setAiMode('rewrite'); }}
                    title="对当前选中的正文片段进行局部改写"
                    style={{ display: 'flex', alignItems: 'center', gap: 4, padding: '5px 10px', border: '1px solid #ffc7d8', borderRadius: 8, background: '#fff1f5', color: '#e11d5a', fontSize: 12, cursor: 'pointer' }}>
                    <Sparkles size={12} /> 改写选区（{selection.text.replace(/\s/g, '').length} 字）
                  </button>
                )}
                {(selection?.text.trim() || selected.content.trim()) && (
                  <button
                    onClick={() => void runDeaiPolish(selection ? selection.text : selected.content, selection ? 'selection' : 'chapter', selection)}
                    disabled={aiLoading || deaiLoading}
                    title={selection ? '对选中正文片段执行去 AI 味精修' : '对当前章节正文执行去 AI 味精修'}
                    style={{ display: 'flex', alignItems: 'center', gap: 4, padding: '5px 10px', border: '1px solid #fde68a', borderRadius: 8, background: '#fffbeb', color: '#b45309', fontSize: 12, cursor: 'pointer' }}>
                    {deaiLoading ? <Loader2 size={12} className="animate-spin" /> : <Sparkles size={12} />} {selection ? '去选区 AI 味' : '去 AI 味'}
                  </button>
                )}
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
            <div style={{ flex: 1, padding: '32px 64px', overflow: 'auto', maxWidth: 900, margin: '0 auto', width: '100%' }} className="scrollbar-thin">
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
              <textarea
                ref={textareaRef}
                value={selected.content}
                onChange={e => updateContent(e.target.value)}
                onSelect={captureSelection}
                onMouseUp={captureSelection}
                onKeyUp={captureSelection}
                placeholder={'　　开始写作……\n\n　　每段首行缩进，保持第三人称过去时，善用五感描写。'}
                className="writing-area"
                style={{ width: '100%', minHeight: 'calc(100vh - 200px)', resize: 'none', background: 'transparent', border: 'none', outline: 'none', color: '#1c1917' }}
              />
            </div>
          </div>

          {/* AI 助手面板 */}
          {aiOpen && (
            <div style={{ width: deaiBaseText ? 380 : 300, flexShrink: 0, borderLeft: '1px solid #ede9e3', background: '#fafaf9', display: 'flex', flexDirection: 'column', transition: 'width 0.15s ease' }} className="animate-fade-in">
              <div style={{ padding: '12px 16px', borderBottom: '1px solid #ede9e3' }}>
                <p style={{ fontSize: 13, fontWeight: 600, color: '#1c1917', marginBottom: 8 }}>AI 写作助手</p>
                <div style={{ marginBottom: 8 }}>
                  <ModuleModelPicker moduleKey="writing" compact />
                </div>
                <div style={{ display: 'flex', gap: 4 }}>
                  {aiModes.map(m => {
                    const MIcon = m.icon;
                    return (
                      <button key={m.key} onClick={() => { setAiMode(m.key); setAiInput(''); }}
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

              <div style={{ padding: '12px 16px', borderBottom: '1px solid #ede9e3' }}>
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
                    <option value="">默认文风（不额外限定）</option>
                    {promptWorkspace.styles.map(style => (
                      <option key={style.id} value={style.id}>
                        {project.lang === 'ja' && style.nameJa ? style.nameJa : style.name}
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
                      <option key={opt.value || 'default'} value={opt.value}>{opt.label}</option>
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
                          {active ? '✓ ' : ''}{project.lang === 'ja' && skill.nameJa ? skill.nameJa : skill.name}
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
                                  setPovEntityId(s.povEntityId || '');
                                  setDisclosure(s.povEntityId ? 'pov_plus_tagged' : 'omniscient');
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
                {!!selected.scenes?.length && <div style={{ marginBottom: 8 }}>
                  <label style={{ display: 'block', fontSize: 11, color: '#a8a29e', marginBottom: 4 }}>目标场景</label>
                  <select value={aiSceneId} onChange={event => {
                    const sceneId = event.target.value;
                    const scene = selected.scenes.find(item => item.id === sceneId);
                    setAiSceneId(sceneId);
                    setPovEntityId(scene?.povEntityId || '');
                    setDisclosure(scene?.povEntityId ? 'pov_plus_tagged' : 'omniscient');
                  }} className="field-input" style={{ fontSize: 12, padding: '6px 10px' }}>
                    <option value="">自动选择</option>{selected.scenes.map(scene => <option key={scene.id} value={scene.id}>{scene.title || '未命名场景'}</option>)}
                  </select>
                </div>}
                <div style={{ marginBottom: 8 }}>
                  <label style={{ display: 'block', fontSize: 11, color: '#a8a29e', marginBottom: 4 }}>视角角色</label>
                  <select value={povEntityId} onChange={event => {
                    const value = event.target.value; setPovEntityId(value);
                    if (!value) setDisclosure('omniscient');
                    else if (disclosure === 'omniscient') setDisclosure('pov_plus_tagged');
                  }} className="field-input" style={{ fontSize: 12, padding: '6px 10px' }}>
                    <option value="">全知/未指定</option>{project.characters.map(character => <option key={character.id} value={character.id}>{character.name}</option>)}
                  </select>
                </div>
                <div style={{ marginBottom: 8 }}>
                  <label style={{ display: 'block', fontSize: 11, color: '#a8a29e', marginBottom: 4 }}>知识披露</label>
                  <select value={disclosure} onChange={event => setDisclosure(event.target.value as typeof disclosure)} className="field-input" style={{ fontSize: 12, padding: '6px 10px' }}>
                    <option value="pov_only">严格限知</option><option value="pov_plus_tagged">限知 + 伏笔边界</option><option value="omniscient">全知</option>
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
                    <select value={aiCharName || project.characters[0]?.name || ''}
                      onChange={e => setAiCharName(e.target.value)} className="field-input" style={{ fontSize: 12, padding: '6px 10px' }}>
                      {project.characters.length === 0
                        ? <option>（请先添加角色）</option>
                        : project.characters.map(c => <option key={c.id} value={c.name}>{c.name}（{c.role}）</option>)
                      }
                    </select>
                  </div>
                )}
                <textarea value={aiInput} onChange={e => setAiInput(e.target.value)} rows={3}
                  placeholder={aiModes.find(m => m.key === aiMode)?.placeholder}
                  className="field-input scrollbar-thin" style={{ resize: 'none', fontSize: 12, lineHeight: 1.7 }} />
                <button onClick={() => void runAI()} disabled={aiLoading || splittingSections} className="btn-primary" style={{ marginTop: 8, width: '100%', justifyContent: 'center', fontSize: 13 }}>
                  {aiLoading
                    ? <><Loader2 size={13} className="animate-spin" /> 生成中…</>
                    : aiMode === 'section'
                      ? (activeTargetScene
                        ? <><Layers size={13} /> {activeTargetScene.drafted ? '重写选中节' : `写第 ${selectedScenes.findIndex(s => s.id === activeTargetScene.id) + 1}/${selectedScenes.length} 节`}</>
                        : writingMode === 'web'
                          ? <><Wand2 size={13} /> 写本话正文（约 {effectiveTargetLength} 字）</>
                          : <><Layers size={13} /> 请先 AI 自动拆节</>)
                      : <><Wand2 size={13} /> 生成</>}
                </button>
              </div>

              <div style={{ flex: 1, overflow: 'auto', padding: '12px 16px' }} className="scrollbar-thin">
                {(deaiBaseText || deaiLoading) && (
                  <div className="animate-fade-in" style={{ marginBottom: 14, padding: '10px 12px', borderRadius: 10, background: '#fff', border: '1px solid #fde68a' }}>
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6, marginBottom: 8 }}>
                      <div>
                        <span style={{ fontSize: 12, fontWeight: 600, color: '#92400e' }}>
                          {deaiLoading ? '去 AI 味精修中…' : '去 AI 味前后对比'}
                        </span>
                        {deaiBeforeAnalysis && deaiAfterAnalysis && (
                          <span style={{ marginLeft: 8, fontSize: 11, color: '#047857', background: '#ecfdf5', padding: '1px 6px', borderRadius: 6 }}>
                            AI 味命中 {deaiBeforeAnalysis.totalHits} → {deaiAfterAnalysis.totalHits}
                          </span>
                        )}
                      </div>
                      <button onClick={resetDeaiState} title="关闭去 AI 味对比" style={{ border: 'none', background: 'transparent', color: '#a8a29e', cursor: 'pointer' }}>
                        <X size={13} />
                      </button>
                    </div>
                    <div style={{ marginBottom: 8 }}>
                      <ModuleModelPicker moduleKey="deai" compact />
                    </div>

                    {deaiBeforeAnalysis && deaiBeforeAnalysis.findings.length > 0 && (
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginBottom: 8 }}>
                        {deaiBeforeAnalysis.findings.slice(0, 6).map((item, idx) => (
                          <span key={idx} style={{ fontSize: 10, padding: '2px 6px', borderRadius: 6, background: '#fff7ed', color: '#9a3412', border: '1px solid #fed7aa' }}>
                            {item.label} ×{item.count}
                          </span>
                        ))}
                      </div>
                    )}

                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6, marginBottom: 8 }}>
                      <div style={{ display: 'flex', gap: 4 }}>
                        {(['diff', 'split', 'after'] as DeaiViewMode[]).map(mode => (
                          <button key={mode} onClick={() => setDeaiViewMode(mode)}
                            style={{
                              padding: '2px 8px', fontSize: 11, borderRadius: 6, border: '1px solid #ede9e3', cursor: 'pointer',
                              background: deaiViewMode === mode ? '#fffbeb' : '#fff',
                              color: deaiViewMode === mode ? '#b45309' : '#78716c',
                            }}>
                            {mode === 'diff' ? '红删绿增' : mode === 'split' ? '原稿对照' : '仅看去味稿'}
                          </button>
                        ))}
                      </div>
                      {!deaiLoading && deaiCandidateId && !deaiResult.startsWith('错误：') && (
                        <button onClick={() => void acceptDeaiResult()}
                          style={{ padding: '3px 9px', border: '1px solid #ffc7d8', borderRadius: 6, background: '#fff1f5', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 3, fontSize: 11, color: '#e11d5a', fontWeight: 500 }}>
                          <ChevronRight size={11} /> 接受去味稿
                        </button>
                      )}
                    </div>

                    {deaiLoading || deaiResult.startsWith('错误：') || deaiViewMode === 'after' ? (
                      <div className="writing-area" style={{ fontSize: 12, color: '#44403c', background: '#fafaf9', borderRadius: 8, padding: '10px', border: '1px solid #ede9e3', whiteSpace: 'pre-wrap', lineHeight: 1.9 }}>
                        {deaiResult || '正在分析句式与禁用词…'}
                      </div>
                    ) : deaiViewMode === 'split' ? (
                      <div style={{ display: 'grid', gridTemplateColumns: '1fr', gap: 8 }}>
                        <div style={{ padding: 8, borderRadius: 8, background: '#fef2f2', border: '1px solid #fecaca', fontSize: 11, color: '#7f1d1d', whiteSpace: 'pre-wrap', lineHeight: 1.8 }}>
                          <div style={{ fontWeight: 600, marginBottom: 4 }}>去味前原稿</div>
                          {deaiBaseText}
                        </div>
                        <div style={{ padding: 8, borderRadius: 8, background: '#f0fdf4', border: '1px solid #bbf7d0', fontSize: 11, color: '#14532d', whiteSpace: 'pre-wrap', lineHeight: 1.8 }}>
                          <div style={{ fontWeight: 600, marginBottom: 4 }}>去 AI 味后</div>
                          {deaiResult}
                        </div>
                      </div>
                    ) : (
                      <div className="writing-area" style={{ fontSize: 12, color: '#44403c', background: '#fafaf9', borderRadius: 8, padding: '10px', border: '1px solid #ede9e3', whiteSpace: 'pre-wrap', lineHeight: 1.9 }}>
                        {deaiParagraphDiff.map((row, idx) => (
                          <div key={idx} style={{
                            marginBottom: 4,
                            padding: row.kind === 'equal' ? 0 : '2px 6px',
                            borderRadius: 4,
                            background: row.kind === 'removed' ? '#fee2e2' : row.kind === 'added' ? '#dcfce7' : 'transparent',
                            color: row.kind === 'removed' ? '#991b1b' : row.kind === 'added' ? '#166534' : '#44403c',
                            textDecoration: row.kind === 'removed' ? 'line-through' : 'none',
                          }}>
                            {row.text || '\u00A0'}
                          </div>
                        ))}
                      </div>
                    )}

                    {!deaiLoading && deaiBaseText && (
                      <div style={{ marginTop: 8, paddingTop: 8, borderTop: '1px dashed #ede9e3' }}>
                        <div style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
                          <input
                            value={quickBannedInput}
                            onChange={e => setQuickBannedInput(e.target.value)}
                            placeholder="发现残留禁用词？输入后追加并重跑（逗号分隔）"
                            className="field-input"
                            style={{ flex: 1, fontSize: 11, padding: '4px 8px' }}
                          />
                          <select
                            value={quickBanScope}
                            onChange={e => setQuickBanScope(e.target.value as 'project' | 'global')}
                            className="field-input"
                            style={{ width: 64, fontSize: 11, padding: '4px 4px' }}
                          >
                            <option value="project">本作</option>
                            <option value="global">全局</option>
                          </select>
                          <button
                            onClick={() => void addQuickBannedWordsAndRerun()}
                            disabled={!quickBannedInput.trim() || deaiLoading}
                            style={{ padding: '4px 8px', fontSize: 11, borderRadius: 6, border: '1px solid #fde68a', background: '#fffbeb', color: '#b45309', cursor: 'pointer', whiteSpace: 'nowrap' }}
                          >
                            追加并重跑
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {aiResult ? (
                  <div className="animate-fade-in">
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 }}>
                      <span style={{ fontSize: 11, color: '#a8a29e' }}>{aiLoading ? '流式生成中…' : rewriteDiff ? '改写对比' : '生成结果'}</span>
                      <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                        {!aiLoading && !aiResult.startsWith('错误：') && (
                          <button
                            onClick={() => void runDeaiPolish(aiResult, aiMode === 'rewrite' ? 'selection' : 'ai_result', aiMode === 'rewrite' ? selection : null)}
                            disabled={deaiLoading}
                            style={{ padding: '3px 8px', border: '1px solid #fde68a', borderRadius: 6, background: '#fffbeb', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 3, fontSize: 11, color: '#b45309' }}>
                            <Sparkles size={11} /> 去 AI 味
                          </button>
                        )}
                        <button onClick={copyResult} style={{ padding: '3px 8px', border: '1px solid #ede9e3', borderRadius: 6, background: '#fff', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 3, fontSize: 11, color: '#78716c' }}>
                          {copied ? <Check size={11} style={{ color: '#22c55e' }} /> : <Copy size={11} />}
                          {copied ? '已复制' : '复制'}
                        </button>
                        {!aiLoading && candidateId && !aiResult.startsWith('错误：') && (
                          <button onClick={() => void insertResult()} style={{ padding: '3px 8px', border: '1px solid #ffc7d8', borderRadius: 6, background: '#fff1f5', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 3, fontSize: 11, color: '#e11d5a' }}>
                            <ChevronRight size={11} /> {aiMode === 'rewrite' ? '接受替换' : deaiCandidateId ? '改用原稿' : '接受'}
                          </button>
                        )}
                      </div>
                    </div>
                    {rewriteDiff ? (
                      <div className="writing-area" style={{ fontSize: 12, color: '#44403c', background: '#fff', borderRadius: 10, padding: '12px', border: '1px solid #ede9e3', whiteSpace: 'pre-wrap', lineHeight: 2 }}>
                        <span>{rewriteDiff.prefix}</span>
                        {rewriteDiff.removed && <del style={{ background: '#fee2e2', color: '#991b1b' }}>{rewriteDiff.removed}</del>}
                        {rewriteDiff.added && <ins style={{ background: '#dcfce7', color: '#166534', textDecoration: 'none' }}>{rewriteDiff.added}</ins>}
                        <span>{rewriteDiff.suffix}</span>
                      </div>
                    ) : (
                      <div className="writing-area" style={{ fontSize: 12, color: '#44403c', background: '#fff', borderRadius: 10, padding: '12px', border: '1px solid #ede9e3', whiteSpace: 'pre-wrap', lineHeight: 2 }}>
                        {aiResult}
                      </div>
                    )}
                  </div>
                ) : !deaiBaseText && !deaiLoading ? (
                  <div style={{ textAlign: 'center', color: '#d6d3d1', marginTop: 32 }}>
                    <Wand2 size={28} style={{ margin: '0 auto 8px', opacity: 0.4 }} />
                    <p style={{ fontSize: 12 }}>选择模式，输入指令<br />生成内容后可再去 AI 味或直接插入</p>
                  </div>
                ) : null}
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
