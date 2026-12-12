import React, { useState, useEffect, useCallback, useRef, useMemo, Suspense } from 'react';
import { Activity, BookDown } from 'lucide-react';
import type { ChatScope } from './database/chat-store';
import { Project, SaveState, View } from './types';
import { attachProjectLifecycle, createProjectStore } from './store/project-store';
import { hasConfiguredLLM, initLLM, loadLLMConfig, loadLLMRoutingConfig, subscribeLLMConfig, setGenerationScope } from './llm';
import { AIActivityProvider, useAIActivity } from './components/AIActivity';
import { PresetDisplayProvider } from './components/PresetDisplay';
import { ProjectSessionProvider } from './store/ProjectStoreContext';
import { projectService } from './services/project-service';
import { versionService } from './services/version-service';
import { backupService } from './services/backup-service';
import { migrationService } from './services/migration-service';
import { inspectStorage, formatBytes, backupReminderDue, dismissBackupReminder, markBackup, type StorageHealth } from './services/storage-health';
import type { ProjectSummary } from './v2-types';
import RecycleBin from './components/RecycleBin';
import LegacyShelf from './components/LegacyShelf';
import { candidateService } from './services/candidate-service';
import { localStorageSync, type LocalSyncState } from './services/local-storage-sync';
import { getGenreAccentColor, getGenreDisplayLabel } from './utils/genre-presets';
import { getWritingMode, unitLabels } from './utils/writing-mode';
import type { ReverseAnalysisMergeMode } from './services/manuscript-analysis-service';

const ChatPanel = React.lazy(() => import('./components/ChatPanel'));
const PromptStudioPanel = React.lazy(() => import('./components/PromptStudioPanel'));
const CreativeWorkshop = React.lazy(() => import('./components/CreativeWorkshop'));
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
const ApiKeyModal = React.lazy(() => import('./components/ApiKeyModal'));

// ─── Icons (inline SVG to avoid library issues) ───────────────

const Icon = {
  zap: <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/></svg>,
  globe: <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="10"/><line x1="2" y1="12" x2="22" y2="12"/><path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"/></svg>,
  users: <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg>,
  book: <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"/></svg>,
  pen: <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"/></svg>,
  shield: <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/></svg>,
  key: <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M21 2l-2 2m-7.61 7.61a5.5 5.5 0 1 1-7.778 7.778 5.5 5.5 0 0 1 7.777-7.777zm0 0L15.5 7.5m0 0l3 3L22 7l-3-3m-3.5 3.5L19 4"/></svg>,
  save: <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z"/><polyline points="17 21 17 13 7 13 7 21"/><polyline points="7 3 7 8 15 8"/></svg>,
  back: <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><polyline points="15 18 9 12 15 6"/></svg>,
  plus: <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>,
  trash: <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/></svg>,
  book2: <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"/></svg>,
  chat: <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>,
  sliders: <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><line x1="4" y1="21" x2="4" y2="14"/><line x1="4" y1="10" x2="4" y2="3"/><line x1="12" y1="21" x2="12" y2="12"/><line x1="12" y1="8" x2="12" y2="3"/><line x1="20" y1="21" x2="20" y2="16"/><line x1="20" y1="12" x2="20" y2="3"/><line x1="1" y1="14" x2="7" y2="14"/><line x1="9" y1="8" x2="15" y2="8"/><line x1="17" y1="16" x2="23" y2="16"/></svg>,
};

const NAV: { key: View; label: string; icon: React.ReactNode; sub?: string }[] = [
  { key: 'workshop',   label: '创作引导', icon: Icon.zap,    sub: '从总纲到正文' },
  { key: 'chat',       label: '创作讨论', icon: Icon.chat,   sub: '多轮讨论并应用' },
  { key: 'world',      label: '世界观',      icon: Icon.globe  },
  { key: 'characters', label: '角色',        icon: Icon.users  },
  { key: 'story',      label: '故事总纲',    icon: Icon.book   },
  { key: 'volumes',    label: '分卷与卷纲',  icon: Icon.book2  },
  { key: 'plot',       label: '章节与章纲',  icon: Icon.book   },
  { key: 'write',      label: '写作台',      icon: Icon.pen    },
  { key: 'edition',    label: '双语对照',    icon: Icon.book, sub: '日文化与日文审稿' },
  { key: 'revise',     label: '推敲',        icon: Icon.shield },
  { key: 'health', label: '作品健康', icon: <Activity size={16}/>, sub: '衔接 · 伏笔 · AI 费用' },
  { key: 'publish',    label: '作品导出',    icon: <BookDown size={16}/>, sub: 'TXT · Markdown · EPUB' },
  { key: 'prompts',    label: '提示词与文风', icon: Icon.sliders, sub: '作家/审核/校验/Skill' },
  { key: 'memory',     label: '记忆中心',    icon: Icon.users },
  { key: 'candidates', label: '候选审核',    icon: Icon.shield },
  { key: 'context',    label: '上下文调试',  icon: Icon.globe },
  { key: 'settings',   label: '安全与设置',  icon: Icon.save },
];

// ─── 项目卡片 ─────────────────────────────────────────────────

function ProjectCard({ project, onOpen, onDelete, featured = false }: {
  project: ProjectSummary; onOpen: () => void; onDelete: () => void; featured?: boolean;
}) {
  const totalWords = project.wordCount;
  const accentColor = getGenreAccentColor(project.genre);
  const genreLabel = getGenreDisplayLabel(project.genre, project.lang);
  const isComplete = project.chapterCount > 0 && project.completedChapterCount === project.chapterCount;

  return (
    <div onClick={onOpen} style={{ transition: 'all 0.15s ease', borderTop: `3px solid ${accentColor}` }}
      className="bg-white rounded-2xl border border-stone-200 hover:border-stone-300 hover:shadow-panel cursor-pointer group overflow-hidden">
      <div className="p-5">
        <div className="flex items-start justify-between mb-2">
          <div className="flex-1 min-w-0 pr-2">
            <h3 style={{ fontSize: featured ? 18 : 15 }} className="font-semibold text-stone-900 group-hover:text-rose-700 transition-colors truncate">
              {project.title.trim() || '未命名作品'}
            </h3>
            <div className="flex items-center gap-2 mt-1">
              <span className="text-xs text-stone-400">{genreLabel}</span>
              {project.lang === 'ja' && <span className="text-[10px] bg-stone-100 text-stone-500 px-1.5 py-0.5 rounded">日本語</span>}
              {isComplete && <span className="text-[10px] bg-green-50 text-green-600 px-1.5 py-0.5 rounded font-medium">完稿</span>}
            </div>
          </div>
          <button onClick={e => { e.stopPropagation(); onDelete(); }}
            className="p-1 text-stone-200 hover:text-rose-400 opacity-0 group-hover:opacity-100 transition-all rounded-lg flex-shrink-0">
            {Icon.trash}
          </button>
        </div>
        {project.summary && (
          <p className="text-sm text-stone-500 mb-3 leading-relaxed" style={{ display: '-webkit-box', WebkitLineClamp: featured ? 3 : 2, WebkitBoxOrient: 'vertical', overflow: 'hidden' }}>
            {project.summary}
          </p>
        )}
        <div className="flex items-center gap-3 text-xs text-stone-400 pt-2 border-t border-stone-100">
          <span>{project.characterCount} 角色</span>
          <span>{project.volumeCount} 卷 · {project.chapterCount} 章</span>
          <span style={{ color: totalWords > 0 ? '#78716c' : undefined, fontWeight: totalWords > 0 ? 500 : undefined }}>
            {totalWords.toLocaleString()} 字
          </span>
          <span className="ml-auto">{new Date(project.updatedAt).toLocaleDateString('zh-CN', { month: 'short', day: 'numeric' })}</span>
        </div>
      </div>
    </div>
  );
}

// ─── 主应用 ───────────────────────────────────────────────────

function AppContent() {
  const { busy: aiBusy } = useAIActivity();
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [activeProject, setActiveProject] = useState<Project | null>(null);
  React.useLayoutEffect(() => {
    setGenerationScope(activeProject ? { projectId: activeProject.id, lang: activeProject.lang } : undefined);
    return () => setGenerationScope();
  }, [activeProject?.id, activeProject?.lang]);
  const [view, setView] = useState<View>('workshop');
  const [chatInitialScope, setChatInitialScope] = useState<ChatScope | undefined>(undefined);
  const [memoryEntry, setMemoryEntry] = useState<'entities' | 'proposals'>('entities');
  const [showApiModal, setShowApiModal] = useState(false);
  const [llmMeta, setLlmMeta] = useState(() => ({
    configured: hasConfiguredLLM(),
    count: loadLLMRoutingConfig().profiles.length,
  }));
  const [store] = useState(() => {
    const checkpointContent = new Map<string, string>();
    return createProjectStore({
    getAll: async () => {
      const summaries = await projectService.listSummaries();
      return (await Promise.all(summaries.map(p => projectService.loadView(p.id)))).filter((p): p is Project => !!p);
    },
    getById: id => projectService.loadView(id),
    listSummaries: () => projectService.listSummaries(),
    save: async project => {
      const saved = await projectService.saveAggregate(project);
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
  const [operationPending, setOperationPending] = useState(false);
  const operationLock = useRef(false);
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
  }, [refreshPendingCandidates, activeProject?.updatedAt, view]);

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
      try { await localStorageSync.syncAll(); } catch { /* 启动同步失败不阻断书架打开，状态栏会提示 */ }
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
    if (operationLock.current) return;
    operationLock.current = true;
    setOperationPending(true);
    setActionError('');
    try {
      await action();
      const summaries = await store.listSummaries();
      setProjects(summaries);
      setBackupReminder(backupReminderDue(summaries));
      setShelfRefresh(value => value + 1);
    } catch (error) {
      setActionError(error instanceof Error ? error.message : '作品操作失败，请重试。');
    } finally { operationLock.current = false; setOperationPending(false); }
  };

  const handleChange = useCallback((updated: Project) => {
    try { store.update(updated); }
    catch (error) { setActionError(error instanceof Error ? error.message : '无法更新作品。'); }
  }, [store]);

  const openProject = (p: { id: string }) => runAction(async () => {
    await store.load(p.id);
    setView('workshop');
  });

  const createProject = () => runAction(async () => {
    setView('workshop');
    await store.create();
  });

  const deleteProject = (id: string) => {
    if (!window.confirm('将这部作品移入回收站？可在回收站恢复。')) return;
    void runAction(() => store.remove(id));
  };

  const closeProject = () => runAction(() => store.close());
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
  const session = useMemo(() => ({
    saveNow: store.saveNow, reload: store.reload, getCurrent: store.getCurrent,
    onError: (error: unknown) => setActionError(error instanceof Error ? error.message : '操作失败。'),
    runExclusive: async <T,>(action: () => Promise<T>, options?: { alreadySyncing?: boolean }): Promise<T> => {
      if (operationLock.current) throw new Error('正在保存作品，请稍候再操作。');
      operationLock.current = true; setOperationPending(true);
      try {
        const result = await action();
        const currentId = store.getCurrent()?.id;
        if (currentId && !options?.alreadySyncing) localStorageSync.scheduleProjectSync(currentId);
        return result;
      }
      finally { operationLock.current = false; setOperationPending(false); }
    },
  }), [store]);
  const lastSaved = saveState.lastSavedAt === undefined ? '尚无成功保存记录'
    : `最后成功保存于 ${new Date(saveState.lastSavedAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false })}`;
  const saveLabel = { clean: '已载入', dirty: '有未保存修改', saving: '保存中…', saved: '已保存', error: '保存失败，点击重试' }[saveState.status];
  const storageFeedback = (saveState.status === 'error' || actionError) && (
    <div role="alert" style={{ padding: '12px 24px', background: '#fff1f2', borderBottom: '1px solid #fecdd3', color: '#9f1239', fontSize: 13, flexShrink: 0 }}>
      <p>{saveState.status === 'error' ? `保存失败：${saveState.errorMessage}` : actionError}</p>
      {saveState.status === 'error' && <p style={{ marginTop: 4 }}>{lastSaved}。当前修改尚未落盘，请勿关闭或刷新页面。</p>}
      <div style={{ display: 'flex', gap: 12, marginTop: 8 }}>
        {saveState.status === 'error' && <button className="btn-ghost text-sm" disabled={operationPending} onClick={() => runAction(() => store.saveNow())}>重试保存</button>}
        {activeProject && <button className="btn-ghost text-sm" disabled={operationPending} onClick={exportCurrent}>立即导出备份</button>}
        {!activeProject && <button className="btn-ghost text-sm" disabled={operationPending} onClick={() => dbUnavailable ? retryDatabase() : runAction(refreshShelf)}>{dbUnavailable ? '重试数据库升级' : '重新读取书架'}</button>}
        {dbUnavailable && <button className="btn-ghost text-sm" onClick={() => setShowSafety(true)}>从备份恢复</button>}
        {saveState.status !== 'error' && <button className="btn-ghost text-sm" onClick={() => setActionError('')}>关闭提示</button>}
      </div>
    </div>
  );

  const midwayModalNode = midwayModal.open ? (
    <Suspense fallback={<div role="status" className="fixed inset-0 z-50 bg-black/30 flex items-center justify-center text-white text-sm">正在载入导入向导…</div>}>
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

  // ── 首页：书架 ──────────────────────────────────────────────

  if (!activeProject) {
    return (
      <ProjectSessionProvider value={session}><div className="h-full overflow-y-auto bg-paper-100" style={{ background: 'linear-gradient(160deg, #f9f7f4 0%, #f3ede5 100%)' }}>
        <div className="max-w-3xl mx-auto px-6 py-14">
          {/* 页头 */}
          <div className="flex items-center justify-between mb-12">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-2xl flex items-center justify-center text-white"
                style={{ background: 'linear-gradient(135deg, #e11d5a, #be1249)' }}>
                {Icon.book2}
              </div>
              <div>
                <h1 className="text-lg font-semibold text-stone-900 leading-none">轻小说创作台</h1>
                <p className="text-xs text-stone-400 mt-0.5 font-mono tracking-wide">Light Novel Studio</p>
              </div>
            </div>
            <div className="flex items-center gap-2"><button className="btn-ghost text-[13px]" disabled={!ready} onClick={() => setShowSafety(true)}>备份与设置</button><button onClick={() => setShowApiModal(true)}
              className="btn-ghost text-[13px] gap-2">
              {Icon.key} AI 接口配置{llmMeta.count > 0 ? ` · ${llmMeta.count}` : ''}
            </button></div>
          </div>

          {storageFeedback}
          {!ready && <p role="status" className="text-sm text-stone-500 mb-5">正在读取作品…</p>}
          {health?.showPersistenceNotice && <div role="status" className="bg-amber-50 text-amber-800 p-3 rounded-xl mb-5 text-sm">浏览器尚未授予持久存储许可，请定期下载完整备份。<button className="ml-3 underline" onClick={() => setHealth({ ...health, showPersistenceNotice: false })}>知道了</button></div>}
          {backupReminder && <div className="bg-amber-50 text-amber-800 p-3 rounded-xl mb-5 text-sm">有超过一万字的作品七天未备份。<button className="ml-3 underline" onClick={() => setShowSafety(true)}>现在备份</button><button className="ml-3 underline" onClick={() => { dismissBackupReminder(); setBackupReminder(false); }}>七天后提醒</button></div>}
          <div className="flex justify-between items-center text-xs text-stone-400 mb-5"><span>存储 {formatBytes(health?.usage)} / {formatBytes(health?.quota)}</span><button className="btn-ghost text-xs" disabled={!ready || dbUnavailable} onClick={() => setShowTrash(!showTrash)}>回收站</button></div>
          {showTrash && <RecycleBin onChange={async () => { await refreshShelf(); const items = await store.listSummaries(); items.forEach(item => localStorageSync.scheduleProjectSync(item.id)); }} />}

          {/* 书架 */}
          <div inert={!ready || operationPending || dbUnavailable} className="flex items-center gap-2 mb-5">
            <h2 className="text-sm font-medium text-stone-500 mr-auto">我的作品</h2>
            <button onClick={() => setMidwayModal({ open: true, initialStep: 'source' })} className="btn-ghost text-[13px]">
              导入已有小说
            </button>
            <button onClick={createProject} className="btn-primary text-[13px]">
              {Icon.plus} 新建作品
            </button>
          </div>

          {/* 字数统计 */}
          {projects.length > 0 && (
            <div className="flex items-center gap-6 mb-5 text-sm text-stone-400 font-mono">
              <span>{projects.length} 部作品</span>
              <span>{projects.reduce((s, p) => s + p.wordCount, 0).toLocaleString()} 字</span>
              <span>{projects.filter(p => p.chapterCount > 0 && p.completedChapterCount === p.chapterCount).length} 部完稿</span>
            </div>
          )}

          <div inert={!ready || operationPending || dbUnavailable}>
          {projects.length === 0 ? (
            <div className="text-center py-24 text-stone-300">
              <div className="w-16 h-16 rounded-3xl border-2 border-dashed border-stone-200 flex items-center justify-center mx-auto mb-4">
                {Icon.pen}
              </div>
              <p className="text-sm text-stone-400 mb-4">{actionError ? '作品尚未载入，请先重试读取' : '还没有作品，从这里开始你的创作'}</p>
              <button onClick={createProject} className="btn-ghost text-sm">新建第一部作品</button>
            </div>
          ) : (
            <div>
              {/* 首部作品：大卡 */}
              {projects[0] && (
                <div className="mb-4">
                  <ProjectCard project={projects[0]} onOpen={() => openProject(projects[0])} onDelete={() => deleteProject(projects[0].id)} featured={true} />
                </div>
              )}
              {/* 其余：3列小卡 */}
              {projects.length > 1 && (
                <div className="grid grid-cols-3 gap-3">
                  {projects.slice(1).map(p => (
                    <ProjectCard key={p.id} project={p} onOpen={() => openProject(p)} onDelete={() => deleteProject(p.id)} />
                  ))}
                </div>
              )}
            </div>
          )}
          </div>
          <div inert={!ready || dbUnavailable || operationPending}><LegacyShelf refreshKey={shelfRefresh} onConverted={async id => { await refreshShelf(); await openProject({ id }); }} /></div>
          <div className="mt-8 pt-4 border-t border-stone-200/70 flex flex-wrap items-center justify-between gap-2 text-xs text-stone-400">
            {localSync.available ? (
              <>
                <span className="truncate">
                  {localSync.status === 'syncing'
                    ? '本地文件夹自动存储：正在同步…'
                    : localSync.status === 'error'
                      ? `本地文件夹同步异常：${localSync.errorMessage || '请重试'}`
                      : `本地文件夹自动存储：${localSync.dataDir || 'local-data'} · 已同步 ${localSync.diskProjectCount} 部${localSync.lastSyncedAt ? `（${new Date(localSync.lastSyncedAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false })}）` : ''}`}
                </span>
                <button
                  type="button"
                  disabled={!ready || localSync.status === 'syncing'}
                  onClick={() => void localStorageSync.syncAll().then(refreshShelf)}
                  className="text-stone-500 hover:text-stone-700 underline disabled:opacity-50"
                >
                  {localSync.status === 'error' ? '重试同步' : '立即同步'}
                </button>
              </>
            ) : localSync.status === 'unavailable' ? (
              <span>纯浏览器存储模式（未检测到本地开发服务，不写入本地文件夹）</span>
            ) : null}
          </div>
        </div>
        {showApiModal && <Suspense fallback={null}><ApiKeyModal onClose={() => setShowApiModal(false)} /></Suspense>}
        {showSafety && <div role="dialog" aria-label="备份与设置" className="fixed inset-0 z-50 bg-black/30 p-8 overflow-auto"><div className="bg-paper-100 rounded-2xl max-w-3xl mx-auto bg-stone-50"><button className="btn-ghost m-3" onClick={() => setShowSafety(false)}>关闭设置</button><Suspense fallback={<div style={{ padding: 24, fontSize: 13, color: '#78716c' }}>正在载入设置…</div>}><SafetyPanel databaseUnavailable={dbUnavailable} onImported={async id => { await store.load(id); setView('workshop'); setShowSafety(false); }} onRefresh={refreshShelf} /></Suspense></div></div>}
        {midwayModalNode}
      </div></ProjectSessionProvider>
    );
  }

  // ── 编辑器 ──────────────────────────────────────────────────

  const totalWords = activeProject.chapters.reduce((s, c) => s + c.wordCount, 0);
  const activeMode = getWritingMode(activeProject);
  const activeLabels = unitLabels(activeMode);
  const navItems = NAV.map(item => {
    if (item.key === 'story') return { ...item, label: activeLabels.storyTitle };
    if (item.key === 'volumes') return { ...item, label: activeLabels.volumeTitle };
    if (item.key === 'plot') return { ...item, label: activeLabels.chapterTitle };
    return item;
  });

  return (
    <ProjectSessionProvider value={session}><div className="flex h-full w-full overflow-hidden" style={{ background: '#f9f7f4' }}>

      {/* 浅色侧边栏 */}
      <aside inert={aiBusy || operationPending || !ready} style={{ width: 220, height: '100%', minHeight: 0, overflow: 'hidden', background: '#fff', flexShrink: 0, display: 'flex', flexDirection: 'column', borderRight: '1px solid #ede9e3', opacity: aiBusy ? 0.6 : 1 }}>

        {/* 作品名 */}
        <div style={{ padding: '20px 16px 16px', borderBottom: '1px solid #f0ece6', flexShrink: 0 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <div style={{ width: 32, height: 32, borderRadius: 10, background: 'linear-gradient(135deg,#e11d5a,#be1249)', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#fff" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"/></svg>
            </div>
            <div style={{ minWidth: 0, flex: 1 }}>
              <input
                value={activeProject.title}
                placeholder="未命名作品"
                onChange={e => handleChange({ ...activeProject, title: e.target.value })}
                style={{ fontSize: 13, fontWeight: 600, color: '#1c1917', background: 'transparent', border: 'none', outline: 'none', width: '100%', lineHeight: 1.2 }}
                title="点击编辑作品名"
              />
              <p style={{ fontSize: 11, color: '#a8a29e', marginTop: 2 }}>{getGenreDisplayLabel(activeProject.genre, activeProject.lang)}</p>
            </div>
          </div>
        </div>

        {/* 导航 */}
        <nav style={{ flex: 1, minHeight: 0, padding: '8px 8px', overflow: 'hidden auto' }}>
          {navItems.map(n => {
            const active = view === n.key;
            return (
              <button key={n.key} onClick={() => { if (n.key === 'memory') setMemoryEntry('entities'); setView(n.key); }}
                style={{
                  width: '100%', display: 'flex', alignItems: 'center', gap: 10,
                  padding: '9px 10px', borderRadius: 10, marginBottom: 2,
                  border: 'none', cursor: 'pointer', textAlign: 'left',
                  background: active ? 'rgba(225,29,90,0.08)' : 'transparent',
                  boxShadow: active ? 'inset 3px 0 0 #e11d5a' : 'none',
                  color: active ? '#be1249' : '#78716c',
                  transition: 'all 0.12s ease',
                }}
                onMouseEnter={e => { if (!active) (e.currentTarget as HTMLElement).style.background = '#f5f5f4'; }}
                onMouseLeave={e => { if (!active) (e.currentTarget as HTMLElement).style.background = 'transparent'; }}
              >
                <span style={{ flexShrink: 0, opacity: active ? 1 : 0.55 }}>{n.icon}</span>
                <div style={{ flex: 1 }}>
                  <p style={{ fontSize: 13, fontWeight: active ? 500 : 400, lineHeight: 1.2 }}>{n.label}</p>
                  {n.sub && <p style={{ fontSize: 11, opacity: 0.5, marginTop: 1 }}>{n.sub}</p>}
                </div>
                {n.key === 'candidates' && pendingCandidates > 0 && (
                  <span style={{ fontSize: 10, fontWeight: 600, padding: '1px 6px', borderRadius: 999, background: '#e11d5a', color: '#fff', flexShrink: 0 }}>
                    {pendingCandidates}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        {/* 底部操作区 */}
        <div style={{ padding: '8px', borderTop: '1px solid #f0ece6', flexShrink: 0 }}>
          {/* 字数统计 */}
          <div style={{ padding: '8px 10px', marginBottom: 4 }}>
            <p style={{ fontSize: 11, color: '#a8a29e' }}>
              {activeProject.chapters.length} {activeLabels.chapter} · {totalWords.toLocaleString()} 字
            </p>
          </div>

          {/* 保存状态 */}
          <button onClick={() => runAction(() => store.saveNow())}
            disabled={operationPending}
            onMouseEnter={e => (e.currentTarget as HTMLElement).style.background = '#f5f5f4'}
            onMouseLeave={e => (e.currentTarget as HTMLElement).style.background = 'transparent'}
            style={{
              width: '100%', display: 'flex', alignItems: 'center', gap: 8,
              padding: '8px 10px', borderRadius: 8, border: 'none', cursor: 'pointer',
              background: 'transparent', color: saveState.status === 'error' ? '#be123c' : saveState.status === 'dirty' ? '#d97706' : '#78716c',
              fontSize: 13, textAlign: 'left', transition: 'all 0.12s',
            }}>
            {Icon.save}
            {saveLabel}
          </button>
          <p style={{ padding: '0 10px 8px', fontSize: 11, color: '#a8a29e' }}>{lastSaved}</p>

          <button onClick={() => setShowApiModal(true)}
            onMouseEnter={e => (e.currentTarget as HTMLElement).style.background = '#f5f5f4'}
            onMouseLeave={e => (e.currentTarget as HTMLElement).style.background = 'transparent'}
            style={{ width: '100%', display: 'flex', alignItems: 'center', gap: 8, padding: '8px 10px', borderRadius: 8, border: 'none', cursor: 'pointer', background: 'transparent', color: '#78716c', fontSize: 13, textAlign: 'left', transition: 'all 0.12s' }}>
            {Icon.key} AI 接口{llmMeta.count > 0 ? ` · ${llmMeta.count}` : ''}
          </button>

          <button onClick={closeProject}
            onMouseEnter={e => (e.currentTarget as HTMLElement).style.background = '#f5f5f4'}
            onMouseLeave={e => (e.currentTarget as HTMLElement).style.background = 'transparent'}
            style={{ width: '100%', display: 'flex', alignItems: 'center', gap: 8, padding: '8px 10px', borderRadius: 8, border: 'none', cursor: 'pointer', background: 'transparent', color: '#78716c', fontSize: 13, textAlign: 'left', transition: 'all 0.12s' }}>
            {Icon.back} 返回书架
          </button>
        </div>
      </aside>

      {/* 主内容区 */}
      <main style={{ flex: 1, height: '100%', minHeight: 0, minWidth: 0, display: 'flex', flexDirection: 'column', overflow: 'hidden', background: '#f9f7f4' }}>

        {/* 顶部面包屑 */}
        <div style={{ height: 48, padding: '0 24px', borderBottom: '1px solid #ede9e3', display: 'flex', alignItems: 'center', justifyContent: 'space-between', background: '#fff', flexShrink: 0 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <span style={{ color: '#e11d5a', flexShrink: 0 }}>{navItems.find(n => n.key === view)?.icon}</span>
            <span style={{ fontSize: 14, fontWeight: 500, color: '#1c1917' }}>{navItems.find(n => n.key === view)?.label}</span>{activeMode === 'web' && <span className="text-[11px] px-2 py-0.5 rounded-full bg-rose-50 text-rose-700 border border-rose-200 font-medium">Web 连载</span>}
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 16, fontSize: 12, color: '#a8a29e' }}>
            <span>{activeProject.characters.length} 角色</span>
            <span>{activeProject.volumes.length} {activeLabels.volume} · {activeProject.chapters.length} {activeLabels.chapter}</span>
            <span style={{ color: '#78716c', fontWeight: 500 }}>{totalWords.toLocaleString()} 字</span>
          </div>
        </div>

        {storageFeedback}
        {otherTab && <div role="status" className="p-3 text-sm bg-amber-50 text-amber-800">该作品已在另一个标签页打开。同时编辑会以后保存的内容为准，请关闭另一处编辑页面。</div>}

        {/* API 未配置提示 */}
        {!llmMeta.configured && (
          <div style={{ padding: '10px 24px', background: '#fef3c7', borderBottom: '1px solid #fde68a', display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexShrink: 0 }}>
            <span style={{ fontSize: 13, color: '#92400e' }}>AI 功能尚未配置，点击右侧按钮填入 API Key 才能使用生成功能</span>
            <button onClick={() => setShowApiModal(true)}
              style={{ padding: '4px 14px', borderRadius: 8, border: 'none', background: '#d97706', color: '#fff', fontSize: 12, cursor: 'pointer', fontWeight: 500 }}>
              立即配置
            </button>
          </div>
        )}

        {/* 面板内容 */}
        <div key={activeProject.id} inert={aiBusy || operationPending || !ready || dbUnavailable} style={{ flex: 1, minHeight: 0, minWidth: 0, position: 'relative', overflow: 'hidden' }}>
          <div style={{ position: 'absolute', inset: 0, overflow: 'hidden' }}>
          <Suspense fallback={<div style={{ padding: 24, fontSize: 13, color: '#78716c' }}>正在载入模块…</div>}>
            {view === 'workshop'   && <CreativeWorkshop project={activeProject} onChange={handleChange} onNavigate={v => setView(v as View)} onOpenMidwayImport={tab => setMidwayModal({ open: true, initialTab: tab ?? 'import', initialStep: 'source' })} onOpenWritingChapter={chapterId => { if (chapterId) setWritingInitialChapterId(chapterId); setView('write'); }} />}
            {view === 'chat'       && <ChatPanel project={activeProject} initialScope={chatInitialScope} onConsumeInitialScope={() => setChatInitialScope(undefined)} />}
            {view === 'world'      && <WorldPanel       project={activeProject} onChange={handleChange} onNavigateCandidates={() => setView('candidates')} />}
            {view === 'characters' && <CharacterPanel   project={activeProject} onChange={handleChange} onNavigateCandidates={() => setView('candidates')} />}
            {view === 'story'      && <StoryOutlinePanel project={activeProject} onChange={handleChange} onNavigateCandidates={() => setView('candidates')} />}
            {view === 'volumes'    && <VolumeOutlinePanel project={activeProject} onChange={handleChange} onNavigateCandidates={() => setView('candidates')} />}
            {view === 'plot'       && <PlotPanel        project={activeProject} onChange={handleChange} onNavigateCandidates={() => setView('candidates')} />}
            {view === 'write'      && <WritingPanel     project={activeProject} onChange={handleChange} onNavigate={v => setView(v as View)} initialChapterId={writingInitialChapterId} onConsumeInitialChapter={() => setWritingInitialChapterId(undefined)} onOpenChatForChapter={chapterId => { setChatInitialScope({ kind: 'chapter', targetId: chapterId }); setView('chat'); }} />}
            {view === 'revise'     && <RevisionPanel    project={activeProject} onNavigate={v => setView(v as View)} />}
            {view === 'edition'    && <EditionPanel project={activeProject} onChange={handleChange} />}
            {view === 'health' && <HealthPanel project={activeProject} navigate={(v, id) => { if (v === 'write') setWritingInitialChapterId(id); setView(v); }} />}
            {view === 'publish' && <PublicationPanel key={activeProject.id} project={activeProject} />}
            {view === 'prompts'    && <PromptStudioPanel project={activeProject} />}
            {view === 'memory'     && <MemoryCenter projectId={activeProject.id} initialTab={memoryEntry} onNavigateCandidates={() => setView('candidates')} />}
            {view === 'candidates' && <CandidateReview projectId={activeProject.id} afterChange={refreshPendingCandidates} onNavigateMemory={() => { setMemoryEntry('proposals'); setView('memory'); }} />}
            {view === 'context'    && <ContextDebugger projectId={activeProject.id} />}
            {view === 'settings'   && <SafetyPanel projectId={activeProject.id} onRefresh={refreshShelf} onImported={async id => { await store.load(id); }} />}
          </Suspense>
          </div>
        </div>
      </main>
      {midwayModalNode}



      {showApiModal && <ApiKeyModal onClose={() => setShowApiModal(false)} />}
    </div></ProjectSessionProvider>
  );
}

export default function App() {
  return <AIActivityProvider><PresetDisplayProvider><AppContent /></PresetDisplayProvider></AIActivityProvider>;
}
