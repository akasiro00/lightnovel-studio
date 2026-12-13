import React, { useState, useEffect, useCallback, useRef, useMemo, Suspense } from 'react';
import {
  Activity,
  ArrowLeft,
  ArrowRight,
  BookDown,
  BookOpen,
  BrainCircuit,
  ChevronLeft,
  ChevronRight,
  Compass,
  HardDrive,
  KeyRound,
  Languages,
  NotebookPen,
  PenLine,
  Plus,
  RefreshCw,
  Save,
  SlidersHorizontal,
  Trash2,
  X,
} from 'lucide-react';
import type { ChatScope } from './database/chat-store';
import { Project, SaveState, View } from './types';
import type { CollaborationMode } from './types';
import { attachProjectLifecycle, createProjectStore } from './store/project-store';
import { hasConfiguredLLM, initLLM, loadLLMConfig, loadLLMRoutingConfig, subscribeLLMConfig, setGenerationScope } from './llm';
import { AIActivityProvider, useAIActivity } from './components/AIActivity';
import { PresetDisplayProvider } from './components/PresetDisplay';
import { flushSync } from 'react-dom';
import { ProjectSessionProvider, type ProjectSession } from './store/ProjectStoreContext';
import { OperationGate, type OperationState } from './store/operation-gate';
import { projectService } from './services/project-service';
import { versionService } from './services/version-service';
import { backupService } from './services/backup-service';
import { migrationService } from './services/migration-service';
import { inspectStorage, formatBytes, backupReminderDue, dismissBackupReminder, markBackup, type StorageHealth } from './services/storage-health';
import type { ProjectSummary } from './v2-types';
import RecycleBin from './components/RecycleBin';
import LegacyShelf from './components/LegacyShelf';
import BunkoBookCover from './components/BunkoBookCover';
import { CollaborationPicker } from './components/CollaborationPicker';
import { candidateService } from './services/candidate-service';
import { memoryService } from './services/memory-service';
import { localStorageSync, type LocalSyncState } from './services/local-storage-sync';

async function syncDiskWithRepair() {
  try {
    await memoryService.repairMergedProposalReferences();
  } catch (err) {
    console.warn('repairMergedProposalReferences skipped', err);
  }
  return localStorageSync.syncAll();
}
import { getGenreDisplayLabel } from './utils/genre-presets';
import { getWritingMode, unitLabels } from './utils/writing-mode';
import { isBackgroundView } from './utils/workshop-guide';
import type { ReverseAnalysisMergeMode } from './services/manuscript-analysis-service';

const ChatPanel = React.lazy(() => import('./components/ChatPanel'));
const PromptStudioPanel = React.lazy(() => import('./components/PromptStudioPanel'));
const CreativeWorkshop = React.lazy(() => import('./components/CreativeWorkshop'));
const ReferencePanel = React.lazy(() => import('./components/ReferencePanel'));
const WorldPanel = React.lazy(() => import('./components/WorldPanel'));
const CharacterPanel = React.lazy(() => import('./components/CharacterPanel'));
const StoryOutlinePanel = React.lazy(() => import('./components/OutlinePanels').then(m => ({ default: m.StoryOutlinePanel })));
const VolumeOutlinePanel = React.lazy(() => import('./components/OutlinePanels').then(m => ({ default: m.VolumeOutlinePanel })));
const PlotPanel = React.lazy(() => import('./components/PlotPanel'));
const WritingPanel = React.lazy(() => import('./components/WritingPanel'));
const RevisionPanel = React.lazy(() => import('./components/RevisionPanel'));
const EditionPanel = React.lazy(() => import('./components/EditionPanel'));
const PublicationPanel = React.lazy(() => import('./components/PublicationPanel'));
const HealthPanel = React.lazy(() => import('./components/HealthPanel'));
const MemoryCenter = React.lazy(() => import('./components/MemoryCenter'));
const CandidateReview = React.lazy(() => import('./components/CandidateReview'));
const ContextDebugger = React.lazy(() => import('./components/ContextDebugger'));
const SafetyPanel = React.lazy(() => import('./components/SafetyPanel'));
const MidwayImportModal = React.lazy(() => import('./components/MidwayImportModal'));
const OutlineImportModal = React.lazy(() => import('./components/OutlineImportModal'));
const ApiKeyModal = React.lazy(() => import('./components/ApiKeyModal'));

type NavGroupKey = 'planning' | 'writing' | 'edition' | 'memory' | 'studio';

interface NavGroupDef {
  key: NavGroupKey;
  label: string;
  icon: React.ReactNode;
  views: View[];
}

const NAV_GROUPS: NavGroupDef[] = [
  { key: 'planning', label: '构思与规划', icon: <Compass size={18} strokeWidth={1.7} />, views: ['workshop', 'story', 'world', 'characters', 'volumes', 'plot', 'reference', 'chat'] },
  { key: 'writing',  label: '写作与推敲', icon: <PenLine size={18} strokeWidth={1.7} />, views: ['write', 'revise'] },
  { key: 'edition',  label: '双语对照',   icon: <Languages size={18} strokeWidth={1.7} />, views: ['edition'] },
  { key: 'memory',   label: '记忆与健康', icon: <BrainCircuit size={18} strokeWidth={1.7} />, views: ['memory', 'candidates', 'health', 'context'] },
  { key: 'studio',   label: '文风与出版', icon: <SlidersHorizontal size={18} strokeWidth={1.7} />, views: ['prompts', 'publish', 'settings'] },
];

const BASE_VIEW_LABELS: Record<View, { label: string; sub?: string }> = {
  workshop:   { label: '创作引导',     sub: '从总纲到正文' },
  reference:  { label: '资料与便签' },
  chat:       { label: '创作讨论',     sub: '多轮讨论并应用' },
  world:      { label: '世界观' },
  characters: { label: '角色' },
  story:      { label: '故事总纲' },
  volumes:    { label: '分卷与卷纲' },
  plot:       { label: '章节与章纲' },
  write:      { label: '写作台' },
  revise:     { label: '推敲' },
  edition:    { label: '双语对照',     sub: '日文化与日文审稿' },
  memory:     { label: '记忆中心' },
  candidates: { label: '候选审核' },
  health:     { label: '作品健康',     sub: '衔接 · 伏笔 · AI 费用' },
  context:    { label: '上下文调试' },
  prompts:    { label: '提示词与文风', sub: '作家/审核/校验/Skill' },
  publish:    { label: '作品导出',     sub: 'TXT · Markdown · EPUB' },
  settings:   { label: '安全与设置' },
};

function BrandSeal({ size = 'md' }: { size?: 'sm' | 'md' }) {
  const dim = size === 'sm' ? 'h-8 w-8 rounded-lg' : 'h-10 w-10 rounded-xl';
  return (
    <div
      className={`${dim} flex shrink-0 items-center justify-center bg-rose-600 text-paper-50 shadow-sm`}
      style={{ boxShadow: 'inset 0 0 0 1px rgba(255,255,255,0.18), 0 2px 6px rgba(194,59,75,0.28)' }}
    >
      <span className={`font-serif font-semibold leading-none ${size === 'sm' ? 'text-sm' : 'text-base'}`}>軽</span>
    </div>
  );
}

// ─── 首页主推精装作品卡片 ────────────────────────────────────

const LAST_OPENED_PROJECT_KEY = 'ln_last_opened_project_id';

function readLastOpenedProjectId(): string | undefined {
  try {
    return globalThis.localStorage?.getItem(LAST_OPENED_PROJECT_KEY) || undefined;
  } catch {
    return undefined;
  }
}

function saveLastOpenedProjectId(projectId: string) {
  try {
    globalThis.localStorage?.setItem(LAST_OPENED_PROJECT_KEY, projectId);
  } catch {
    // 忽略受限存储环境
  }
}

function FeaturedProjectCard({
  project,
  paletteIndex,
  badgeText,
  onOpen,
  onDelete,
}: {
  project: ProjectSummary;
  paletteIndex: number;
  badgeText?: string;
  onOpen: (initialView?: View) => void;
  onDelete: () => void;
}) {
  const genreLabel = getGenreDisplayLabel(project.genre, project.lang);
  const progress = project.chapterCount > 0 ? Math.min(100, Math.round((project.completedChapterCount / project.chapterCount) * 100)) : 0;
  const isComplete = project.chapterCount > 0 && project.completedChapterCount === project.chapterCount;

  return (
    <article
      onClick={() => onOpen('write')}
      className="paper-sheet group relative cursor-pointer p-5 sm:p-6 transition-all duration-150 hover:border-paper-400"
    >
      <div className="flex flex-col gap-5 sm:flex-row sm:items-center">
        <div className="flex justify-center sm:block">
          <BunkoBookCover title={project.title} size="hero" paletteIndex={paletteIndex} subtitle={genreLabel} />
        </div>

        <div className="min-w-0 flex-1">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="truncate font-serif text-xl font-semibold tracking-tight text-stone-900 group-hover:text-rose-700 transition-colors">
                  《{project.title.trim() || '未命名作品'}》
                </h3>
                {badgeText && (
                  <span className="rounded-full bg-rose-50 px-2.5 py-0.5 text-[11px] font-medium text-rose-700 border border-rose-200">
                    {badgeText}
                  </span>
                )}
              </div>
              <div className="mt-2 flex flex-wrap items-center gap-2 text-[11px]">
                <span className={`rounded-full px-2.5 py-0.5 font-medium ${
                  project.lang === 'ja' ? 'bg-aiiro-100 text-aiiro-700' : 'bg-celadon-100 text-celadon-700'
                }`}>
                  {project.lang === 'ja' ? '日本語' : '中文'}
                </span>
                <span className="rounded-full border border-paper-300 bg-paper-100 px-2.5 py-0.5 text-stone-600">
                  {genreLabel}
                </span>
                {isComplete && (
                  <span className="rounded-full bg-celadon-100 px-2.5 py-0.5 font-medium text-celadon-700">
                    已完稿
                  </span>
                )}
              </div>
            </div>
            <button
              type="button"
              title="移入回收站"
              aria-label={`删除作品 ${project.title || '未命名作品'}`}
              onClick={e => { e.stopPropagation(); onDelete(); }}
              className="rounded-lg p-1.5 text-stone-300 opacity-0 transition-all hover:bg-rose-50 hover:text-rose-600 group-hover:opacity-100 focus:opacity-100"
            >
              <Trash2 size={15} />
            </button>
          </div>

          {project.summary && (
            <p
              className="mt-3 text-sm leading-relaxed text-stone-600"
              style={{ display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden' }}
            >
              {project.summary}
            </p>
          )}

          {/* 进度与统计 */}
          <div className="mt-4 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-stone-500 tabular-nums">
              <span>
                {project.volumeCount} 卷 · {project.chapterCount} 章 · <strong className="font-medium text-stone-800">{project.wordCount.toLocaleString()}</strong> 字
              </span>
              <div className="flex items-center gap-2">
                <span className="inline-flex items-center gap-1 rounded-full bg-celadon-50 px-2 py-0.5 text-[11px] text-celadon-700">
                  <span className="h-1.5 w-1.5 rounded-full bg-celadon-600" />
                  完稿 {project.completedChapterCount}/{project.chapterCount || 0} 章
                </span>
                <span className="text-[11px] text-stone-400">
                  更新于 {new Date(project.updatedAt).toLocaleDateString('zh-CN', { month: 'short', day: 'numeric' })}
                </span>
              </div>
            </div>
            <div className="h-1.5 w-full overflow-hidden rounded-full bg-paper-200">
              <div
                className="h-full rounded-full bg-rose-600 transition-all duration-300"
                style={{ width: `${progress}%` }}
              />
            </div>
          </div>

          {/* 快捷直达操作 */}
          <div className="mt-4 flex flex-wrap items-center gap-2 pt-1">
            <button
              type="button"
              onClick={e => { e.stopPropagation(); onOpen('write'); }}
              className="btn-primary text-xs px-4 py-2"
            >
              继续写作 <ArrowRight size={14} />
            </button>
            <button
              type="button"
              onClick={e => { e.stopPropagation(); onOpen('edition'); }}
              className="btn-ghost text-xs px-3 py-1.5"
            >
              <Languages size={13} /> {project.lang === 'ja' ? '日文审稿' : '双语对照'}
            </button>
            <button
              type="button"
              onClick={e => { e.stopPropagation(); onOpen('publish'); }}
              className="btn-ghost text-xs px-3 py-1.5"
            >
              <BookDown size={13} /> 作品导出
            </button>
            <button
              type="button"
              onClick={e => { e.stopPropagation(); onOpen('health'); }}
              className="btn-ghost text-xs px-3 py-1.5"
            >
              <Activity size={13} /> 作品健康
            </button>
          </div>
        </div>
      </div>
    </article>
  );
}

// ─── 书架网格作品小卡 ─────────────────────────────────────────

function BookshelfCard({
  project,
  index,
  selected,
  onSelect,
  onOpen,
  onDelete,
}: {
  project: ProjectSummary;
  index: number;
  selected: boolean;
  onSelect: () => void;
  onOpen: () => void;
  onDelete: () => void;
}) {
  const genreLabel = getGenreDisplayLabel(project.genre, project.lang);
  const isComplete = project.chapterCount > 0 && project.completedChapterCount === project.chapterCount;

  return (
    <article
      role="button"
      tabIndex={0}
      aria-pressed={selected}
      onClick={onSelect}
      onDoubleClick={onOpen}
      onKeyDown={e => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onSelect();
        }
      }}
      className={`paper-sheet group w-[264px] shrink-0 snap-start flex cursor-pointer items-center gap-3.5 p-3.5 transition-all duration-150 ${
        selected
          ? 'border-rose-500 bg-rose-50/35 ring-2 ring-rose-500/20'
          : 'hover:border-paper-400 hover:-translate-y-0.5'
      }`}
    >
      <BunkoBookCover title={project.title} size="card" paletteIndex={index} subtitle={project.lang === 'ja' ? '日本語' : '中文'} />
      <div className="min-w-0 flex-1">
        <div className="flex items-start justify-between gap-1.5">
          <h3 className={`truncate font-serif text-[14px] font-semibold transition-colors ${
            selected ? 'text-rose-700' : 'text-stone-900 group-hover:text-rose-700'
          }`}>
            《{project.title.trim() || '未命名作品'}》
          </h3>
          <button
            type="button"
            title="移入回收站"
            aria-label={`删除作品 ${project.title || '未命名作品'}`}
            onClick={e => { e.stopPropagation(); onDelete(); }}
            className="shrink-0 rounded p-1 text-stone-300 opacity-0 transition-all hover:bg-rose-50 hover:text-rose-600 group-hover:opacity-100 focus:opacity-100"
          >
            <Trash2 size={13} />
          </button>
        </div>

        <p className="mt-1 truncate text-xs text-stone-500 tabular-nums">
          {project.wordCount.toLocaleString()} 字
        </p>

        <div className="mt-2 flex flex-wrap items-center gap-1.5 text-[10px]">
          {selected && (
            <span className="rounded bg-rose-100 px-1.5 py-0.5 font-medium text-rose-700">
              当前展示
            </span>
          )}
          <span className={`rounded px-1.5 py-0.5 font-medium ${
            project.lang === 'ja' ? 'bg-aiiro-50 text-aiiro-700' : 'bg-celadon-50 text-celadon-700'
          }`}>
            {project.lang === 'ja' ? '日本語' : '中文原创'}
          </span>
          <span className="truncate max-w-[92px] rounded bg-paper-200 px-1.5 py-0.5 text-stone-600">
            {genreLabel}
          </span>
          {isComplete && <span className="rounded bg-celadon-100 px-1.5 py-0.5 text-celadon-700 font-medium">完稿</span>}
        </div>

        <div className="mt-2.5 flex items-center justify-between text-[11px] text-stone-400 tabular-nums">
          <span>{project.volumeCount} 卷 · {project.chapterCount} 章</span>
          <span>{new Date(project.updatedAt).toLocaleDateString('zh-CN', { month: 'short', day: 'numeric' })}</span>
        </div>
      </div>
    </article>
  );
}

// ─── 主应用 ───────────────────────────────────────────────────

function AppContent() {
  const { busy: aiBusy, background, jobs, jobState, setProject: setActivityProject } = useAIActivity();
  const memoryBusy = !!jobState.active;
  const blockingAI = aiBusy && !memoryBusy;
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [featuredProjectId, setFeaturedProjectId] = useState<string | undefined>(() => readLastOpenedProjectId());
  const shelfCarouselRef = useRef<HTMLDivElement | null>(null);
  const [activeProject, setActiveProject] = useState<Project | null>(null);
  React.useLayoutEffect(() => setActivityProject(activeProject ?? undefined), [setActivityProject, activeProject?.id, activeProject?.collaborationMode]);
  React.useLayoutEffect(() => {
    setGenerationScope(activeProject ? { projectId: activeProject.id, lang: activeProject.lang } : undefined);
    return () => setGenerationScope();
  }, [activeProject?.id, activeProject?.lang]);
  const [view, setView] = useState<View>('workshop');
  const reading = isBackgroundView(view);
  const [taskAway, setTaskAway] = useState(false);
  useEffect(() => {
    if (!reading) setTaskAway(false);
    else if (background) setTaskAway(true);
  }, [background, reading]);
  const [chatInitialScope, setChatInitialScope] = useState<ChatScope | undefined>(undefined);
  const [memoryEntry, setMemoryEntry] = useState<'entities' | 'proposals'>('entities');
  const [showApiModal, setShowApiModal] = useState(false);
  const [llmMeta, setLlmMeta] = useState(() => ({
    configured: hasConfiguredLLM(),
    count: loadLLMRoutingConfig().profiles.length,
  }));
  const collaborationModeChange = useRef<{ expectedMode: CollaborationMode | undefined; nextMode: CollaborationMode | undefined } | undefined>(undefined);
  const collaborationModeSave = useRef<{ expectedMode: CollaborationMode | undefined; nextMode: CollaborationMode | undefined } | undefined>(undefined);  const [store] = useState(() => {
    const checkpointContent = new Map<string, string>();
    return createProjectStore({
      getAll: async () => {
        const summaries = await projectService.listSummaries();
        return (await Promise.all(summaries.map(p => projectService.loadView(p.id)))).filter((p): p is Project => !!p);
      },
      getById: id => projectService.loadView(id),
      listSummaries: () => projectService.listSummaries(),
      save: async project => {
        const authorization = collaborationModeChange.current?.nextMode === project.collaborationMode
          ? collaborationModeChange.current : undefined;
        if (authorization) collaborationModeSave.current = authorization;
        let saved: Project;
        try {
          saved = await projectService.saveAggregate(project, authorization ? { collaborationModeChange: authorization } : undefined);
          if (authorization) {
            if (collaborationModeChange.current === authorization) collaborationModeChange.current = undefined;
            else if (collaborationModeChange.current) {
              collaborationModeChange.current = { ...collaborationModeChange.current, expectedMode: authorization.nextMode };
            }
          }
        } catch (error) {
          if (authorization && collaborationModeChange.current && collaborationModeChange.current !== authorization) {
            collaborationModeChange.current = { ...collaborationModeChange.current, expectedMode: authorization.expectedMode };
          }
          throw error;
        } finally {
          if (collaborationModeSave.current === authorization) collaborationModeSave.current = undefined;
        }
        const checkpointIds = new Map<string, string>();
        for (const chapter of project.chapters) {
          if (checkpointContent.get(chapter.id) !== chapter.content) {
            const versionId = await versionService.createAutoCheckpointIfNeeded(project.id, chapter.id);
            if (versionId) checkpointIds.set(chapter.id, versionId);
            checkpointContent.set(chapter.id, chapter.content);
          }
        }
        localStorageSync.scheduleProjectSync(project.id);
        return checkpointIds.size ? { ...saved, chapters: saved.chapters.map(chapter => (
          checkpointIds.has(chapter.id) ? { ...chapter, currentVersionId: checkpointIds.get(chapter.id) } : chapter
        )) } : saved;
      },
      delete: async id => { await projectService.softDelete(id); localStorageSync.scheduleProjectSync(id); },
      getActiveId: () => localStorage.getItem('lns_v2_active'),
      setActiveId: id => { if (id) localStorage.setItem('lns_v2_active', id); else localStorage.removeItem('lns_v2_active'); },
    }, async (project, chapterId, reason, note) => {
      return versionService.createSnapshot(project, chapterId, reason, note);
    });
  });
  const [saveState, setSaveState] = useState<SaveState>(store.saveStatus);
  const [actionError, setActionError] = useState('');
  const [ready, setReady] = useState(false);
  const [operation, setOperation] = useState<OperationState>('idle');
  const operationPending = operation !== 'idle';
  const [gate] = useState(() => new OperationGate(state => {
    // Apply readOnly before a background save can transition into reload.
    if (state === 'background') flushSync(() => setOperation(state));
    else setOperation(state);
  }));
  const startup = useRef<Promise<ProjectSummary[]> | null>(null);
  const [health, setHealth] = useState<StorageHealth>();
  const [dbUnavailable, setDbUnavailable] = useState(false);
  const [showSafety, setShowSafety] = useState(false);
  const [showTrash, setShowTrash] = useState(false);
  const [backupReminder, setBackupReminder] = useState(false);
  const [shelfRefresh, setShelfRefresh] = useState(0);
  const [otherTab, setOtherTab] = useState(false);
  const [localSync, setLocalSync] = useState<LocalSyncState>(() => localStorageSync.getState());
  const [pendingCandidates, setPendingCandidates] = useState(0);
  const [writingInitialChapterId, setWritingInitialChapterId] = useState<string | undefined>(undefined);
  const [initialCandidateId, setInitialCandidateId] = useState<string>();
  useEffect(() => { if (view !== 'candidates') setInitialCandidateId(undefined); }, [view]);
  const availableView = (next: string) => !memoryBusy || next === 'write' || isBackgroundView(next as View);
  const navigatePanel = (next: string, targetId?: string) => {
    if (!availableView(next)) {
      setActionError('请等待后台任务完成，或取消任务后再打开此页面。');
      return;
    }
    if (next !== view) gate.endComposition();
    if (next === 'write') setWritingInitialChapterId(targetId);
    if (next === 'candidates') setInitialCandidateId(targetId);
    setView(next as View);
  };
  const [outlineModalOpen, setOutlineModalOpen] = useState(false);
  const [midwayModal, setMidwayModal] = useState<{
    open: boolean;
    initialTab?: 'import' | 'analyze_existing';
    initialStep?: 'source' | 'preview' | 'analyze';
    autoStartAnalysis?: boolean;
    mergeMode?: ReverseAnalysisMergeMode;
  }>({ open: false });

  useEffect(() => localStorageSync.subscribe(() => setLocalSync(localStorageSync.getState())), []);

  const refreshPendingCandidates = useCallback(async () => {
    if (!activeProject?.id) { setPendingCandidates(0); return; }
    try {
      const rows = await candidateService.list(activeProject.id, ['pending']);
      setPendingCandidates(rows.length);
    } catch {
      setPendingCandidates(0);
    }
  }, [activeProject?.id]);

  useEffect(() => {
    void refreshPendingCandidates();
  }, [refreshPendingCandidates, activeProject?.updatedAt, view, aiBusy]);

  useEffect(() => {
    if (!activeProject?.id || typeof BroadcastChannel === 'undefined') return;
    const channel = new BroadcastChannel(`lns_project_${activeProject.id}`);
    const sessionId = crypto.randomUUID();
    channel.onmessage = event => {
      if (event.data?.id === sessionId) return;
      if (event.data?.type === 'hello') {
        setOtherTab(true); channel.postMessage({ type: 'present', id: sessionId });
      } else if (event.data?.type === 'present') setOtherTab(true);
      else if (event.data?.type === 'bye') setOtherTab(false);
    };
    channel.postMessage({ type: 'hello', id: sessionId });
    return () => { channel.postMessage({ type: 'bye', id: sessionId }); channel.close(); setOtherTab(false); };
  }, [activeProject?.id]);

  useEffect(() => {
    let mounted = true;
    const sync = () => {
      setActiveProject(store.getCurrent());
      setSaveState(store.saveStatus());
    };
    const unsubscribe = store.subscribe(sync);
    const detachLifecycle = attachProjectLifecycle(store);
    sync();
    // StrictMode 会重新挂载 effect；共用初始化 Promise，避免重复打开作品。
    if (!startup.current) startup.current = (async () => {
      const report = await inspectStorage();
      setHealth(report);
      await migrationService.initializeDatabase();
      await projectService.initialize();
      try { await syncDiskWithRepair(); } catch { /* 启动同步失败不阻断书架打开，状态栏会提示 */ }
      const all = await store.listSummaries();
      const activeId = store.getActiveId();
      if (activeId && all.some(p => p.id === activeId)) await store.load(activeId);
      return all;
    })();
    void startup.current.then(all => { if (mounted) { setProjects(all); setBackupReminder(backupReminderDue(all)); } })
      .catch(error => {
        if (mounted) {
          setActionError(error instanceof Error ? error.message : '无法读取作品，请重试。');
          setDbUnavailable(true);
          store.setReadOnly('本地数据库不可用。请导出可读取的稿件，修复浏览器存储后重试。');
        }
      })
      .finally(() => { if (mounted) setReady(true); });
    return () => { mounted = false; unsubscribe(); detachLifecycle(); };
  }, [store]);

  useEffect(() => {
    const cfg = loadLLMConfig();
    const routing = loadLLMRoutingConfig();
    const def = routing.profiles.find(p => p.id === routing.defaultProfileId) ?? routing.profiles[0];
    if (def) initLLM(def);
    else if (cfg) initLLM(cfg);
    return subscribeLLMConfig(() => {
      setLlmMeta({
        configured: hasConfiguredLLM(),
        count: loadLLMRoutingConfig().profiles.length,
      });
    });
  }, []);

  const runAction = async (action: () => Promise<void>) => {
    setActionError('');
    try {
      await gate.run(async () => {
        await action();
        const summaries = await store.listSummaries();
        setProjects(summaries);
        setBackupReminder(backupReminderDue(summaries));
        setShelfRefresh(value => value + 1);
      });
    } catch (error) {
      setActionError(error instanceof Error ? error.message : '作品操作失败，请重试。');
    }
  };

  const handleChange = useCallback((updated: Project) => {
    if (background) {
      const current = store.getCurrent();
      if (!current || current.id !== updated.id) return;
      const { collaborationMode: currentMode, ...currentContent } = current;
      const { collaborationMode: nextMode, ...updatedContent } = updated;
      if (currentMode === nextMode || JSON.stringify(currentContent) !== JSON.stringify(updatedContent)) {
        setActionError('整书规划期间仅可调整协作方式。');
        return;
      }
      setActivityProject(updated);
      try {
        store.update(updated);
        if (current.collaborationMode !== updated.collaborationMode) {
          const inFlight = collaborationModeSave.current;
          const pending = collaborationModeChange.current;
          collaborationModeChange.current = {
            expectedMode: inFlight?.nextMode ?? pending?.expectedMode ?? current.collaborationMode,
            nextMode: updated.collaborationMode,
          };
        }
      } catch (error) { setActionError(error instanceof Error ? error.message : '无法更新协作方式。'); }
      return;
    }
    setActivityProject(updated);
    try {
      const previous = store.getCurrent();
      store.update(updated);
      if (previous && previous.collaborationMode !== updated.collaborationMode) {
        const inFlight = collaborationModeSave.current;
        const pending = collaborationModeChange.current;
        collaborationModeChange.current = {
          expectedMode: inFlight?.nextMode ?? pending?.expectedMode ?? previous.collaborationMode,
          nextMode: updated.collaborationMode,
        };
      }
    } catch (error) { setActionError(error instanceof Error ? error.message : '无法更新作品。'); }
  }, [store, background, setActivityProject]);

  const openProject = (p: { id: string }, initialView: View = 'workshop') => runAction(async () => {
    saveLastOpenedProjectId(p.id);
    setFeaturedProjectId(p.id);
    await store.load(p.id);
    setView(initialView);
  });

  const createProject = () => runAction(async () => {
    setView('workshop');
    await store.create();
    const createdId = store.getCurrent()?.id;
    if (createdId) {
      saveLastOpenedProjectId(createdId);
      setFeaturedProjectId(createdId);
    }
  });

  const deleteProject = (id: string) => {
    if (!window.confirm('将这部作品移入回收站？可在回收站恢复。')) return;
    void runAction(() => store.remove(id));
  };

  const closeProject = () => {
    if (memoryBusy && !window.confirm('当前作品仍有后台任务在运行或排队，返回书架将取消尚未提交的任务。是否确认取消并返回？')) {
      return;
    }
    void runAction(() => store.close());
  };
  const refreshShelf = async () => {
    const all = await store.listSummaries();
    setProjects(all); setBackupReminder(backupReminderDue(all));
  };
  const retryDatabase = () => runAction(async () => {
    await migrationService.initializeDatabase();
    store.setReadOnly(undefined); setDbUnavailable(false);
    await refreshShelf();
  });
  const exportCurrent = () => runAction(async () => {
    const project = store.getCurrent();
    if (!project) return;
    const backup = await backupService.exportProject(project.id, project);
    await backupService.downloadBackup(backup);
    if (!backup.warnings?.length) markBackup(project.id);
    if (backup.warnings?.length) setActionError(backup.warnings.join('；'));
  });
  const session = useMemo<ProjectSession>(() => ({
    saveNow: store.saveNow, reload: store.reload, getCurrent: store.getCurrent,
    onError: (error: unknown) => setActionError(error instanceof Error ? error.message : '操作失败。'),
    runExclusive: (action, options) => gate.run(async () => {
      if (!options?.waitForIdle && jobs.snapshot().active) {
        throw new Error('请等待后台任务完成或取消任务后再操作。');
      }
      const result = await action();
      const currentId = store.getCurrent()?.id;
      if (currentId && !options?.alreadySyncing) localStorageSync.scheduleProjectSync(currentId);
      return result;
    }, options),
  }), [store, gate, jobs]);
  const lastSaved = saveState.lastSavedAt === undefined ? '尚无成功保存记录'
    : `最后成功保存于 ${new Date(saveState.lastSavedAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false })}`;
  const saveLabel = { clean: '已载入', dirty: '有未保存修改', saving: '保存中…', saved: '已保存', error: '保存失败，点击重试' }[saveState.status];
  const storageFeedback = (saveState.status === 'error' || actionError) && (
    <div role="alert" className="shrink-0 border-b border-rose-200 bg-rose-50 px-6 py-3 text-xs text-rose-900">
      <p>{saveState.status === 'error' ? `保存失败：${saveState.errorMessage}` : actionError}</p>
      {saveState.status === 'error' && <p className="mt-1">{lastSaved}。当前修改尚未落盘，请勿关闭或刷新页面。</p>}
      <div className="mt-2 flex flex-wrap gap-2">
        {saveState.status === 'error' && <button className="btn-ghost text-xs py-1 px-2.5" disabled={operationPending || blockingAI} onClick={() => runAction(() => store.saveNow())}>重试保存</button>}
        {activeProject && <button className="btn-ghost text-xs py-1 px-2.5" disabled={operationPending || blockingAI} onClick={exportCurrent}>立即导出备份</button>}
        {!activeProject && <button className="btn-ghost text-xs py-1 px-2.5" disabled={operationPending} onClick={() => dbUnavailable ? retryDatabase() : runAction(refreshShelf)}>{dbUnavailable ? '重试数据库升级' : '重新读取书架'}</button>}
        {dbUnavailable && <button className="btn-ghost text-xs py-1 px-2.5" onClick={() => setShowSafety(true)}>从备份恢复</button>}
        {saveState.status !== 'error' && <button className="btn-ghost text-xs py-1 px-2.5" onClick={() => setActionError('')}>关闭提示</button>}
      </div>
    </div>
  );

  const midwayModalNode = midwayModal.open ? (
    <Suspense fallback={<div role="status" className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 text-sm text-white">正在载入导入向导…</div>}>
      <MidwayImportModal
        mode={activeProject ? 'existing_project' : 'new_project'}
        project={activeProject ?? undefined}
        initialTab={midwayModal.initialTab}
        initialStep={midwayModal.initialStep}
        autoStartAnalysis={midwayModal.autoStartAnalysis}
        initialMergeMode={midwayModal.mergeMode}
        onClose={() => setMidwayModal({ open: false })}
        onProjectCreated={async (projectId, opts) => {
          await store.load(projectId);
          await refreshShelf();
          setView('workshop');
          if (opts.autoAnalyze) {
            setMidwayModal({
              open: true,
              initialStep: 'analyze',
              autoStartAnalysis: true,
              mergeMode: opts.mergeMode,
            });
          } else {
            setMidwayModal({ open: false });
          }
        }}
        onOpenWriting={chapterId => {
          if (chapterId) setWritingInitialChapterId(chapterId);
          setView('write');
        }}
        onNavigate={nextView => setView(nextView)}
      />
    </Suspense>
  ) : null;

  const outlineModalNode = outlineModalOpen ? (
    <Suspense fallback={<div role="status" className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 text-sm text-white">正在载入大纲导入向导…</div>}>
      <OutlineImportModal
        mode={activeProject ? 'existing_project' : 'new_project'}
        project={activeProject ?? undefined}
        onClose={() => setOutlineModalOpen(false)}
        onProjectCreated={async projectId => {
          await store.load(projectId);
          await refreshShelf();
          setView('workshop');
        }}
        onNavigate={nextView => setView(nextView)}
      />
    </Suspense>
  ) : null;

  // ── 首页：书架与工作室总览 ────────────────────────────────────

  if (!activeProject) {
    const totalShelfWords = projects.reduce((s, p) => s + p.wordCount, 0);
    const completedCount = projects.filter(p => p.chapterCount > 0 && p.completedChapterCount === p.chapterCount).length;

    return (
      <ProjectSessionProvider value={session}>
        <div className="h-full overflow-y-auto bg-paper-100 scrollbar-thin">
          {/* 顶部导航条 */}
          <header className="sticky top-0 z-10 border-b border-paper-300 bg-paper-50/95 backdrop-blur-sm">
            <div className="mx-auto flex max-w-5xl flex-wrap items-center justify-between gap-3 px-6 py-3.5">
              <div className="flex items-center gap-3">
                <BrandSeal />
                <div>
                  <h1 className="text-base font-semibold leading-none tracking-tight text-stone-900">轻小说创作台</h1>
                  <p className="mt-1 font-mono text-[11px] tracking-wide text-stone-400">Light Novel Studio · 文库编辑部</p>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {localSync.available && (
                  <button
                    type="button"
                    disabled={!ready || localSync.status === 'syncing'}
                    onClick={() => void syncDiskWithRepair().then(refreshShelf)}
                    title={localSync.dataDir ? `本地目录：${localSync.dataDir}` : '点击立即双向同步'}
                    className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs transition-colors ${
                      localSync.status === 'error'
                        ? 'border-rose-200 bg-rose-50 text-rose-700'
                        : 'border-celadon-200 bg-celadon-50 text-celadon-700 hover:bg-celadon-100'
                    }`}
                  >
                    <span className={`h-1.5 w-1.5 rounded-full ${
                      localSync.status === 'error' ? 'bg-rose-600' : localSync.status === 'syncing' ? 'bg-ochre-600 animate-pulse' : 'bg-celadon-600'
                    }`} />
                    {localSync.status === 'syncing' ? '同步中' : localSync.status === 'error' ? '同步异常' : '本地已同步'}
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => setShowApiModal(true)}
                  className="btn-ghost rounded-full px-3 py-1.5 text-xs"
                >
                  <KeyRound size={13} />
                  AI 接口{llmMeta.count > 0 ? ` · ${llmMeta.count}` : ''}
                </button>

                <button
                  type="button"
                  disabled={!ready}
                  onClick={() => setShowSafety(true)}
                  className="btn-ghost rounded-full px-3 py-1.5 text-xs"
                >
                  <HardDrive size={13} /> 备份与设置
                </button>

                <button
                  type="button"
                  disabled={!ready || operationPending || dbUnavailable}
                  onClick={() => setOutlineModalOpen(true)}
                  className="btn-ghost px-3.5 py-1.5 text-xs"
                >
                  导入大纲
                </button>

                <button
                  type="button"
                  disabled={!ready || operationPending || dbUnavailable}
                  onClick={() => setMidwayModal({ open: true, initialStep: 'source' })}
                  className="btn-ghost px-3.5 py-1.5 text-xs"
                >
                  导入已有小说
                </button>

                <button
                  type="button"
                  disabled={!ready || operationPending || dbUnavailable}
                  onClick={createProject}
                  className="btn-primary px-4 py-1.5 text-xs"
                >
                  <Plus size={14} /> 新建作品
                </button>
              </div>
            </div>
          </header>

          <div className="mx-auto max-w-5xl px-6 py-8">
            {storageFeedback}
            {!ready && <p role="status" className="mb-4 text-sm text-stone-500">正在读取作品…</p>}
            {health?.showPersistenceNotice && (
              <div role="status" className="mb-4 rounded-xl border border-ochre-200 bg-ochre-50 px-4 py-3 text-xs text-ochre-700">
                浏览器尚未授予持久存储许可，请定期下载完整备份。
                <button className="ml-3 underline" onClick={() => setHealth({ ...health, showPersistenceNotice: false })}>知道了</button>
              </div>
            )}
            {backupReminder && (
              <div className="mb-4 rounded-xl border border-ochre-200 bg-ochre-50 px-4 py-3 text-xs text-ochre-700">
                有超过一万字的作品七天未备份。
                <button className="ml-3 underline" onClick={() => setShowSafety(true)}>现在备份</button>
                <button className="ml-3 underline" onClick={() => { dismissBackupReminder(); setBackupReminder(false); }}>七天后提醒</button>
              </div>
            )}

            {/* 工作室统计细条 */}
            <div className="mb-6 flex flex-wrap items-center justify-between gap-2 text-xs text-stone-500 tabular-nums">
              <div className="flex flex-wrap items-center gap-4">
                <span>{projects.length} 部作品</span>
                <span>{totalShelfWords.toLocaleString()} 字</span>
                <span>{completedCount} 部完稿</span>
                <span className="text-stone-400">存储 {formatBytes(health?.usage)} / {formatBytes(health?.quota)}</span>
              </div>
              <button
                type="button"
                className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-xs text-stone-500 transition-colors hover:bg-paper-200 hover:text-stone-800 disabled:opacity-40"
                disabled={!ready || dbUnavailable}
                onClick={() => setShowTrash(!showTrash)}
              >
                <Trash2 size={13} /> 回收站
              </button>
            </div>

            {showTrash && (
              <div className="mb-6">
                <RecycleBin onChange={async () => {
                  await refreshShelf();
                  const items = await store.listSummaries();
                  items.forEach(item => localStorageSync.scheduleProjectSync(item.id));
                }} />
              </div>
            )}

            {/* 主书架内容 */}
            <div inert={!ready || operationPending || dbUnavailable}>
              {projects.length === 0 ? (
                <div className="paper-sheet py-20 text-center">
                  <div className="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-2xl border border-dashed border-paper-400 bg-paper-100 text-stone-400">
                    <PenLine size={24} />
                  </div>
                  <p className="mb-4 text-sm text-stone-500">
                    {actionError ? '作品尚未载入，请先重试读取' : '还没有作品，从这里开启第一部轻小说'}
                  </p>
                  <button onClick={createProject} className="btn-primary text-xs">
                    <Plus size={14} /> 新建第一部作品
                  </button>
                </div>
              ) : (() => {
                const matchedIdx = featuredProjectId ? projects.findIndex(p => p.id === featuredProjectId) : -1;
                const featuredIndex = matchedIdx >= 0 ? matchedIdx : 0;
                const featuredProject = projects[featuredIndex];
                const lastOpenedId = readLastOpenedProjectId();
                const badgeText = featuredProject.id === lastOpenedId ? '最后打开' : featuredIndex === 0 ? '最近编辑' : '当前预览';
                const scrollShelf = (direction: -1 | 1) => {
                  shelfCarouselRef.current?.scrollBy({ left: direction * 300, behavior: 'smooth' });
                };
                return (
                  <div className="space-y-8">
                    <FeaturedProjectCard
                      project={featuredProject}
                      paletteIndex={featuredIndex}
                      badgeText={badgeText}
                      onOpen={initialView => openProject(featuredProject, initialView)}
                      onDelete={() => deleteProject(featuredProject.id)}
                    />

                    <section aria-label="全部作品轮播">
                      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <h2 className="text-xs font-semibold tracking-wide text-stone-500">全部作品 / 书架</h2>
                          <span className="text-xs text-stone-400 tabular-nums">{projects.length} 部 · 点击切换上方展示</span>
                        </div>
                        {projects.length > 1 && (
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              aria-label="向左滚动作品"
                              onClick={() => scrollShelf(-1)}
                              className="inline-flex h-7 w-7 items-center justify-center rounded-full border border-paper-300 bg-paper-50 text-stone-600 transition-colors hover:bg-paper-200 hover:text-stone-900"
                            >
                              <ChevronLeft size={14} />
                            </button>
                            <button
                              type="button"
                              aria-label="向右滚动作品"
                              onClick={() => scrollShelf(1)}
                              className="inline-flex h-7 w-7 items-center justify-center rounded-full border border-paper-300 bg-paper-50 text-stone-600 transition-colors hover:bg-paper-200 hover:text-stone-900"
                            >
                              <ChevronRight size={14} />
                            </button>
                          </div>
                        )}
                      </div>
                      <div
                        ref={shelfCarouselRef}
                        className="flex gap-4 overflow-x-auto pb-2 snap-x snap-mandatory scrollbar-thin"
                      >
                        {projects.map((p, idx) => (
                          <BookshelfCard
                            key={p.id}
                            project={p}
                            index={idx}
                            selected={p.id === featuredProject.id}
                            onSelect={() => setFeaturedProjectId(p.id)}
                            onOpen={() => openProject(p)}
                            onDelete={() => deleteProject(p.id)}
                          />
                        ))}
                      </div>
                    </section>
                  </div>
                );
              })()}
            </div>

            <div className="mt-6" inert={!ready || dbUnavailable || operationPending}>
              <LegacyShelf refreshKey={shelfRefresh} onConverted={async id => { await refreshShelf(); await openProject({ id }); }} />
            </div>

            <footer className="mt-8 flex flex-wrap items-center justify-between gap-2 border-t border-paper-300 pt-4 text-xs text-stone-400">
              {localSync.available ? (
                <>
                  <span className="truncate">
                    {localSync.status === 'syncing'
                      ? '本地文件夹自动存储：正在同步…'
                      : localSync.status === 'error'
                        ? `本地文件夹同步异常：${localSync.errorMessage || '请重试'}`
                        : `本地目录 ${localSync.dataDir || 'local-data'} · 已同步 ${localSync.diskProjectCount} 部${localSync.lastSyncedAt ? `（${new Date(localSync.lastSyncedAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false })}）` : ''}`}
                  </span>
                  <button
                    type="button"
                    disabled={!ready || localSync.status === 'syncing'}
                    onClick={() => void syncDiskWithRepair().then(refreshShelf)}
                    className="inline-flex items-center gap-1 text-stone-600 underline hover:text-stone-900 disabled:opacity-50"
                  >
                    <RefreshCw size={12} />
                    {localSync.status === 'error' ? '重试同步' : '立即同步'}
                  </button>
                </>
              ) : localSync.status === 'unavailable' ? (
                <span>纯浏览器存储模式（未检测到本地开发服务，不写入本地文件夹）</span>
              ) : null}
            </footer>
          </div>

          {showApiModal && <Suspense fallback={null}><ApiKeyModal onClose={() => setShowApiModal(false)} /></Suspense>}
          {showSafety && (
            <div role="dialog" aria-label="备份与设置" className="fixed inset-0 z-50 overflow-auto bg-black/35 p-6 sm:p-8">
              <div className="mx-auto max-w-3xl rounded-2xl border border-paper-300 bg-paper-50 shadow-panel">
                <div className="border-b border-paper-300 px-4 py-3">
                  <button className="btn-ghost text-xs py-1.5 px-3" onClick={() => setShowSafety(false)}>关闭设置</button>
                </div>
                <Suspense fallback={<div className="p-6 text-xs text-stone-500">正在载入设置…</div>}>
                  <SafetyPanel
                    databaseUnavailable={dbUnavailable}
                    onImported={async id => { await store.load(id); setView('workshop'); setShowSafety(false); }}
                    onRefresh={refreshShelf}
                  />
                </Suspense>
              </div>
            </div>
          )}
          {midwayModalNode}
          {outlineModalNode}
        </div>
      </ProjectSessionProvider>
    );
  }

  // ── 编辑器主外壳：深松烟墨窄轨 + 上下文子导航 ───────────────

  const totalWords = activeProject.chapters.reduce((s, c) => s + c.wordCount, 0);
  const activeMode = getWritingMode(activeProject);
  const activeLabels = unitLabels(activeMode);

  const viewMeta = (key: View) => {
    const base = BASE_VIEW_LABELS[key];
    if (key === 'story') return { ...base, label: activeLabels.storyTitle };
    if (key === 'volumes') return { ...base, label: activeLabels.volumeTitle };
    if (key === 'plot') return { ...base, label: activeLabels.chapterTitle };
    return base;
  };

  const activeGroup = NAV_GROUPS.find(g => g.views.includes(view)) ?? NAV_GROUPS[0];
  const saveDotClass = saveState.status === 'error'
    ? 'bg-rose-500'
    : saveState.status === 'dirty'
      ? 'bg-ochre-500'
      : saveState.status === 'saving'
        ? 'bg-ochre-500 animate-pulse'
        : 'bg-celadon-500';

  return (
    <ProjectSessionProvider value={session}>
      <div className="flex h-full w-full overflow-hidden bg-paper-100">

        {/* 深松烟墨极简图标导航轨 (56px) */}
        <aside
          inert={blockingAI || operationPending || !ready}
          aria-label="主工作区导航"
          className={`flex h-full w-14 shrink-0 flex-col items-center bg-ink-900 py-3 text-paper-400 shadow-nav-rail select-none ${
            blockingAI ? 'opacity-65' : ''
          }`}
        >
          {/* 品牌书印（点击返回书架） */}
          <button
            type="button"
            onClick={closeProject}
            disabled={operationPending}
            title="轻小说创作台 · 返回书架"
            aria-label="返回书架"
            className="mb-4 rounded-lg transition-transform hover:scale-105"
          >
            <BrandSeal size="sm" />
          </button>

          {/* 五组核心工作台图标 */}
          <nav className="flex w-full flex-1 flex-col items-center gap-1.5 px-1.5">
            {NAV_GROUPS.map(group => {
              const active = activeGroup.key === group.key;
              const nextView = group.views.find(availableView);
              const badge = group.key === 'memory' && pendingCandidates > 0 ? pendingCandidates : 0;
              return (
                <button
                  key={group.key}
                  type="button"
                  disabled={!nextView}
                  title={!nextView ? '后台任务完成后可用' : memoryBusy ? viewMeta(nextView).label : group.label}
                  aria-label={group.label}
                  aria-current={active ? 'page' : undefined}
                  onClick={() => {
                    if (active || !nextView) return;
                    if (nextView === 'memory') setMemoryEntry('entities');
                    navigatePanel(nextView);
                  }}
                  className={`relative flex h-10 w-full items-center justify-center rounded-lg transition-colors disabled:opacity-40 ${
                    active
                      ? 'bg-ink-700 text-paper-50'
                      : 'text-paper-400 hover:bg-ink-800 hover:text-paper-100'
                  }`}
                >
                  {active && (
                    <span
                      aria-hidden="true"
                      className="absolute left-0 top-2 bottom-2 w-[3px] rounded-r bg-rose-600"
                    />
                  )}
                  {group.icon}
                  {badge > 0 && (
                    <span className="absolute right-1 top-1 min-w-[15px] rounded-full bg-rose-600 px-1 text-center text-[9px] font-semibold leading-[15px] text-paper-50">
                      {badge > 99 ? '99+' : badge}
                    </span>
                  )}
                </button>
              );
            })}
          </nav>

          {/* 底部状态与全局工具 */}
          <div className="flex w-full flex-col items-center gap-1.5 border-t border-white/10 px-1.5 pt-3">
            <button
              type="button"
              onClick={() => runAction(() => store.saveNow())}
              disabled={operationPending}
              title={`${saveLabel} · ${lastSaved}（点击立即保存）`}
              aria-label={`保存作品：${saveLabel}`}
              className="relative flex h-9 w-full items-center justify-center rounded-lg text-paper-400 transition-colors hover:bg-ink-800 hover:text-paper-100 disabled:opacity-40"
            >
              <Save size={16} />
              <span className={`absolute right-2 top-1.5 h-2 w-2 rounded-full ring-2 ring-ink-900 ${saveDotClass}`} />
            </button>

            <button
              type="button"
              onClick={() => setShowApiModal(true)}
              title={`AI 接口配置${llmMeta.count > 0 ? `（已配置 ${llmMeta.count} 个）` : '（未配置）'}`}
              disabled={memoryBusy}
              aria-label="AI 接口配置"
              className="relative flex h-9 w-full items-center justify-center rounded-lg text-paper-400 transition-colors hover:bg-ink-800 hover:text-paper-100"
            >
              <KeyRound size={16} />
              <span
                className={`absolute right-2 top-1.5 h-2 w-2 rounded-full ring-2 ring-ink-900 ${
                  llmMeta.configured ? 'bg-celadon-500' : 'bg-ochre-500'
                }`}
              />
            </button>

            <button
              type="button"
              onClick={closeProject}
              disabled={operationPending}
              title="返回书架"
              aria-label="返回书架"
              className="flex h-9 w-full items-center justify-center rounded-lg text-paper-400 transition-colors hover:bg-ink-800 hover:text-paper-100"
            >
              <ArrowLeft size={16} />
            </button>
          </div>
        </aside>

        {/* 主内容区 */}
        <main className="flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-paper-100">

          {/* 顶部上下文栏（作品名 + 分组子导航 + 统计） */}
          <header inert={blockingAI || operationPending || !ready} className="flex h-12 shrink-0 items-center justify-between gap-3 border-b border-paper-300 bg-paper-50 px-4 sm:px-5">
            <div className="flex min-w-0 flex-1 items-center gap-3">
              {/* 内联编辑作品名 */}
              <div className="flex min-w-0 max-w-[180px] items-center gap-2 shrink-0">
                <BookOpen size={14} className="shrink-0 text-rose-600" />
                <input
                  value={activeProject.title}
                  readOnly={memoryBusy}
                  placeholder="未命名作品"
                  aria-label="作品名称"
                  onChange={e => handleChange({ ...activeProject, title: e.target.value })}
                  title="点击编辑作品名"
                  className="w-full truncate border-none bg-transparent text-xs font-semibold text-stone-900 outline-none focus:underline"
                />
              </div>

              <span aria-hidden="true" className="h-4 w-px shrink-0 bg-paper-300" />

              {/* 当前组内子视图胶囊切换 */}
              <nav aria-label={`${activeGroup.label}子菜单`} className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto scrollbar-thin py-1">
                {activeGroup.views.map(key => {
                  const meta = viewMeta(key);
                  const active = view === key;
                  return (
                    <React.Fragment key={key}>
                      {activeGroup.key === 'planning' && key === 'reference' && (
                        <span aria-hidden="true" className="mx-1 h-3.5 w-px shrink-0 bg-paper-300" />
                      )}
                      <button
                        type="button"
                        disabled={!availableView(key)}
                        onClick={() => {
                          if (key === 'memory') setMemoryEntry('entities');
                          navigatePanel(key);
                        }}
                        className={`inline-flex shrink-0 items-center gap-1.5 rounded-full px-3 py-1 text-xs transition-colors disabled:opacity-40 ${
                          active
                            ? 'bg-ink-900 font-medium text-paper-50'
                            : 'text-stone-500 hover:bg-paper-200 hover:text-stone-900'
                        }`}
                      >
                        <span>{meta.label}</span>
                        {key === 'candidates' && pendingCandidates > 0 && (
                          <span className={`rounded-full px-1.5 text-[10px] font-semibold ${
                            active ? 'bg-rose-600 text-paper-50' : 'bg-rose-100 text-rose-700'
                          }`}>
                            {pendingCandidates}
                          </span>
                        )}
                      </button>
                    </React.Fragment>
                  );
                })}
                {activeMode === 'web' && (
                  <span className="ml-1 shrink-0 rounded-full border border-rose-200 bg-rose-50 px-2 py-0.5 text-[10px] font-medium text-rose-700">
                    Web 连载
                  </span>
                )}
              </nav>
            </div>

            {/* 右侧统计与保存提示 */}
            <div className="hidden md:flex shrink-0 items-center gap-4 text-xs text-stone-400 tabular-nums">
              <span>{activeProject.characters.length} 角色</span>
              <span>{activeProject.volumes.length} {activeLabels.volume} · {activeProject.chapters.length} {activeLabels.chapter}</span>
              <span className="font-medium text-stone-700">{totalWords.toLocaleString()} 字</span>
              <span className="flex items-center gap-1.5 text-[11px]" title={lastSaved}>
                <span className={`h-1.5 w-1.5 rounded-full ${saveDotClass}`} />
                {saveLabel}
              </span>
            </div>
          </header>

          <div className="flex shrink-0 justify-end border-b border-paper-300 bg-paper-50 px-4 py-1">
            <CollaborationPicker project={activeProject} onChange={handleChange} disabled={operationPending} compact />
          </div>

          {jobState.active && 'kind' in jobState.active && (
            <div role="status" className="shrink-0 border-b border-aiiro-200 bg-aiiro-50 px-4 py-1 text-xs text-aiiro-800">
              后台续排运行中：可继续编辑不参与本次规划的正文；若修改连载主线、篇纲或已确认伏笔，生成结果将标为过期并需重新规划。
            </div>
          )}
          {jobState.notice && <div className="flex shrink-0 items-center gap-2 border-b border-paper-300 bg-paper-50 px-4 py-1 text-xs text-stone-700">
            <span role="status" className="min-w-0 flex-1 break-words">{jobState.notice.message}</span>
            {jobState.notice.reloadFailed && <button type="button" className="btn-ghost shrink-0 px-2 py-1 text-xs"
              disabled={operationPending} onClick={() => { void runAction(async () => { await store.reload(); jobs.dismiss(); }); }}>
              重新载入结果
            </button>}
            {jobState.notice.candidateId && <button type="button" className="btn-ghost shrink-0 px-2 py-1 text-xs"
              disabled={aiBusy || operationPending} onClick={() => { navigatePanel('candidates', jobState.notice?.candidateId); jobs.dismiss(); }}>
              <BrainCircuit size={14}/>{jobState.notice.rolling ? '审核话纲' : '审核记忆'}
            </button>}
            <button type="button" className="shrink-0 rounded p-1.5 hover:bg-paper-200" aria-label="关闭任务提示" title="关闭任务提示"
              onClick={() => jobs.dismiss()}><X size={14}/></button>
          </div>}
          {storageFeedback}
          {otherTab && (
            <div role="status" className="shrink-0 border-b border-ochre-200 bg-ochre-50 px-5 py-2 text-xs text-ochre-700">
              该作品已在另一个标签页打开。同时编辑会以后保存的内容为准，请关闭另一处编辑页面。
            </div>
          )}

          {/* API 未配置提示 */}
          {!llmMeta.configured && (
            <div className="flex shrink-0 items-center justify-between gap-3 border-b border-ochre-200 bg-ochre-50 px-5 py-2">
              <span className="text-xs text-ochre-700">AI 功能尚未配置，填入 API Key 后即可启用生成与审校功能</span>
              <button
                type="button"
                onClick={() => setShowApiModal(true)}
                disabled={aiBusy || operationPending}
                className="rounded-md bg-ochre-600 px-3 py-1 text-xs font-medium text-paper-50 hover:bg-ochre-700 transition-colors"
              >
                立即配置
              </button>
            </div>
          )}

          {(background || (reading && taskAway)) && (
            <div
              role="status"
              className={`flex shrink-0 flex-wrap items-center gap-3 border-b px-5 py-2 text-xs ${
                background
                  ? 'border-rose-200 bg-rose-50/90 text-rose-800'
                  : 'border-celadon-200 bg-celadon-50 text-celadon-700'
              }`}
            >
              <span className="flex items-center gap-2 font-medium">
                <span aria-hidden="true" className={`h-2 w-2 shrink-0 rounded-full ${background ? 'bg-rose-500 animate-pulse' : 'bg-celadon-500'}`} />
                {background ? 'AI 正在后台生成，作品暂时只读。请保持本标签页打开。' : '后台任务已结束'}
              </span>
              {view !== 'workshop' && (
                <button
                  type="button"
                  className="inline-flex items-center gap-1.5 rounded-full border border-paper-300 bg-paper-50 px-2.5 py-1 text-xs font-medium text-stone-700 hover:border-rose-300 hover:text-rose-700 transition-colors"
                  onClick={() => setView('workshop')}
                >
                  <ArrowLeft size={13}/>返回创作引导{!background && '查看结果'}
                </button>
              )}
              {background && view !== 'reference' && (
                <button
                  type="button"
                  className="inline-flex items-center gap-1.5 rounded-full border border-paper-300 bg-paper-50 px-2.5 py-1 text-xs font-medium text-stone-700 hover:border-rose-300 hover:text-rose-700 transition-colors"
                  onClick={() => setView('reference')}
                >
                  <NotebookPen size={13}/>查资料、记灵感
                </button>
              )}
              {background && view !== 'publish' && (
                <button
                  type="button"
                  className="inline-flex items-center gap-1.5 rounded-full border border-paper-300 bg-paper-50 px-2.5 py-1 text-xs font-medium text-stone-700 hover:border-rose-300 hover:text-rose-700 transition-colors"
                  onClick={() => setView('publish')}
                >
                  <BookDown size={13}/>导出已确认内容
                </button>
              )}
            </div>
          )}

          {/* 面板内容 */}
          <div key={activeProject.id} inert={((blockingAI || operation === 'foreground') && !(background && reading)) || !ready || dbUnavailable}
            onCompositionStartCapture={() => gate.startComposition()}
            onCompositionEndCapture={() => gate.endComposition()}
            onBlurCapture={() => gate.endComposition()}
            className="relative min-h-0 min-w-0 flex-1 overflow-hidden">
            <div className="absolute inset-0 overflow-hidden">
              <Suspense fallback={<div className="p-6 text-xs text-stone-500">正在载入模块…</div>}>
                {(view === 'workshop' || reading) && <div hidden={view !== 'workshop'} className="h-full">
                  <CreativeWorkshop project={activeProject} onChange={handleChange} onNavigate={navigatePanel} onOpenMidwayImport={tab => setMidwayModal({ open: true, initialTab: tab ?? 'import', initialStep: 'source' })} onOpenOutlineImport={() => setOutlineModalOpen(true)} onOpenWritingChapter={chapterId => navigatePanel('write', chapterId)} />
                </div>}
                {view === 'reference' && <ReferencePanel project={activeProject} />}
                {view === 'chat'       && <ChatPanel project={activeProject} initialScope={chatInitialScope} onConsumeInitialScope={() => setChatInitialScope(undefined)} />}
                {view === 'world'      && <WorldPanel       project={activeProject} onChange={handleChange} onNavigateCandidates={() => setView('candidates')} />}
                {view === 'characters' && <CharacterPanel   project={activeProject} onChange={handleChange} onNavigateCandidates={() => setView('candidates')} />}
                {view === 'story'      && <StoryOutlinePanel project={activeProject} onChange={handleChange} onNavigateCandidates={() => setView('candidates')} />}
                {view === 'volumes'    && <VolumeOutlinePanel project={activeProject} onChange={handleChange} onNavigateCandidates={() => setView('candidates')} />}
                {view === 'plot'       && <PlotPanel        project={activeProject} onChange={handleChange} onNavigate={navigatePanel} />}
                {view === 'write'      && <WritingPanel project={activeProject} saveStatus={saveState.status} writeLocked={operationPending} onChange={handleChange} onNavigate={navigatePanel} initialChapterId={writingInitialChapterId} onConsumeInitialChapter={() => setWritingInitialChapterId(undefined)} onOpenChatForChapter={chapterId => { setChatInitialScope({ kind: 'chapter', targetId: chapterId }); navigatePanel('chat'); }} />}
                {view === 'revise'     && <RevisionPanel    project={activeProject} onNavigate={v => setView(v as View)} />}
                {view === 'edition'    && <EditionPanel project={activeProject} onChange={handleChange} />}
                {view === 'health'     && <HealthPanel project={activeProject} onChange={handleChange} navigate={navigatePanel} />}
                {view === 'publish'    && <PublicationPanel key={activeProject.id} project={activeProject} />}
                {view === 'prompts'    && <PromptStudioPanel project={activeProject} />}
                {view === 'memory'     && <MemoryCenter projectId={activeProject.id} initialTab={memoryEntry} onNavigateCandidates={() => setView('candidates')} />}
                {view === 'candidates' && <CandidateReview key={initialCandidateId} projectId={activeProject.id} initialCandidateId={initialCandidateId} afterChange={refreshPendingCandidates} onNavigateMemory={() => { setMemoryEntry('proposals'); setView('memory'); }} />}
                {view === 'context'    && <ContextDebugger projectId={activeProject.id} />}
                {view === 'settings'   && <SafetyPanel projectId={activeProject.id} onRefresh={refreshShelf} onImported={async id => { await store.load(id); }} />}
              </Suspense>
            </div>
          </div>
        </main>
        {midwayModalNode}
        {outlineModalNode}
        {showApiModal && <Suspense fallback={null}><ApiKeyModal onClose={() => setShowApiModal(false)} /></Suspense>}
      </div>
    </ProjectSessionProvider>
  );
}

export default function App() {
  return <AIActivityProvider><PresetDisplayProvider><AppContent /></PresetDisplayProvider></AIActivityProvider>;
}
