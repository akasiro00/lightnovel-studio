import type { Project, SaveState, VersionReason } from '../types';
import { newProject, storage } from '../storage';
import type { ProjectSummary } from '../v2-types';

type MaybePromise<T> = T | Promise<T>;

export interface ProjectPersistence {
  getAll(): MaybePromise<Project[]>;
  getById?(id: string): MaybePromise<Project | undefined>;
  listSummaries?(): MaybePromise<ProjectSummary[]>;
  save(project: Project): MaybePromise<Project>;
  delete(id: string): MaybePromise<void>;
  getActiveId(): string | null;
  setActiveId(id: string | null): MaybePromise<void>;
}

type SnapshotWriter = (project: Project, chapterId: string, reason: VersionReason, note?: string) => Promise<string>;

export interface ProjectStore {
  load(projectId: string): Promise<void>;
  getCurrent(): Project | null;
  update(next: Project): void;
  updateWith(mutator: (draft: Project) => Project): void;
  saveNow(): Promise<void>;
  createSnapshot(chapterId: string, reason: VersionReason, note?: string): Promise<string>;
  saveStatus(): SaveState;
  subscribe(listener: () => void): () => void;
  listProjects(): Promise<Project[]>;
  listSummaries(): Promise<ProjectSummary[]>;
  reload(): Promise<void>;
  setReadOnly(reason?: string): void;
  getActiveId(): string | null;
  create(): Promise<void>;
  remove(projectId: string): Promise<void>;
  close(): Promise<void>;
}

function saveError(error: unknown): string {
  if (error instanceof Error && error.name === 'QuotaExceededError') {
    return '浏览器存储空间不足，修改仍保留在当前页面。请勿关闭页面，腾出空间后重试保存。';
  }
  if (error instanceof Error && error.name === 'SecurityError') {
    return '浏览器禁止访问存储，修改仍保留在当前页面。请允许存储后重试。';
  }
  return error instanceof Error ? error.message : '保存失败，请重试。';
}

// App 只创建一个实例；面板继续使用不可变的 project + onChange。
export function createProjectStore(
  persistence: ProjectPersistence = storage,
  writeSnapshot?: SnapshotWriter,
): ProjectStore {
  let current: Project | null = null;
  let state: SaveState = { status: 'clean', pendingChanges: 0 };
  let revision = 0;
  let savedRevision = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let saving: Promise<void> | undefined;
  let transitioning = false;
  let readOnlyReason: string | undefined;
  const listeners = new Set<() => void>();
  const notify = () => listeners.forEach(listener => listener());
  const clearTimer = () => { clearTimeout(timer); timer = undefined; };
  const reset = (project: Project | null) => {
    current = project;
    revision = savedRevision = 0;
    const timestamp = project ? Date.parse(project.updatedAt) : NaN;
    state = { status: 'clean', pendingChanges: 0, lastSavedAt: Number.isFinite(timestamp) ? timestamp : undefined };
    notify();
  };

  async function drain(): Promise<void> {
    try {
      while (current && revision > savedRevision) {
        clearTimer();
        const project = current;
        const savingRevision = revision;
        state = { ...state, status: 'saving', errorMessage: undefined };
        notify();
        // 同步后端在首次 await 前写盘，pagehide 也能立即 flush localStorage。
        const saved = await persistence.save(project);
        savedRevision = savingRevision;
        current = revision === savingRevision ? saved : {
          ...current,
          updatedAt: saved.updatedAt,
          chapters: current.chapters.map(chapter => {
            const versionId = saved.chapters.find(c => c.id === chapter.id)?.currentVersionId;
            return versionId ? { ...chapter, currentVersionId: versionId } : chapter;
          }),
        };
        state = {
          status: revision > savedRevision ? 'dirty' : 'saved',
          lastSavedAt: Date.now(),
          pendingChanges: revision - savedRevision,
        };
        notify();
      }
    } catch (error) {
      clearTimer();
      state = { ...state, status: 'error', errorMessage: saveError(error), pendingChanges: revision - savedRevision };
      notify();
      throw error;
    }
  }

  function saveNow(): Promise<void> {
    clearTimer();
    if (saving) return saving;
    if (!current || revision === savedRevision) return Promise.resolve();
    // 先登记 Promise 再通知订阅者，避免重入保存造成并发写入。
    let resolve!: () => void;
    let reject!: (error: unknown) => void;
    saving = new Promise<void>((ok, fail) => { resolve = ok; reject = fail; });
    const pending = saving;
    const fail = (error: unknown) => { saving = undefined; reject(error); };
    const finish = () => {
      // 订阅者可能在微任务中提交新编辑；saveNow 仍须等待这些编辑落盘。
      if (current && revision > savedRevision) void drain().then(finish, fail);
      else { saving = undefined; resolve(); }
    };
    void drain().then(finish, fail);
    return pending;
  }

  async function transition(action: () => Promise<void>): Promise<void> {
    if (transitioning) throw new Error('正在切换作品，请稍候。');
    transitioning = true;
    try {
      await saveNow();
      await action();
    } finally { transitioning = false; }
  }

  const store: ProjectStore = {
    getCurrent: () => current,
    saveStatus: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    listProjects: async () => persistence.getAll(),
    listSummaries: async () => {
      if (persistence.listSummaries) return persistence.listSummaries();
      return (await persistence.getAll()).map(p => ({
        id: p.id, title: p.title, genre: p.genre, lang: p.lang, summary: p.summary,
        createdAt: Date.parse(p.createdAt), updatedAt: Date.parse(p.updatedAt),
        chapterCount: p.chapters.length, volumeCount: p.volumes.length, characterCount: p.characters.length,
        wordCount: p.chapters.reduce((sum, chapter) => sum + chapter.wordCount, 0),
        completedChapterCount: p.chapters.filter(chapter => chapter.wordCount > 0).length,
      }));
    },
    setReadOnly(reason) { readOnlyReason = reason; },
    getActiveId: () => persistence.getActiveId(),
    load: projectId => transition(async () => {
      const project = persistence.getById ? await persistence.getById(projectId)
        : (await persistence.getAll()).find(p => p.id === projectId);
      if (!project) throw new Error('作品不存在，无法打开。');
      await persistence.setActiveId(projectId);
      reset(project);
    }),
    reload: () => transition(async () => {
      if (!current) return;
      const project = persistence.getById ? await persistence.getById(current.id)
        : (await persistence.getAll()).find(p => p.id === current!.id);
      if (!project) throw new Error('作品不存在，无法重新读取。');
      reset(project);
    }),
    update(next) {
      if (readOnlyReason) throw new Error(readOnlyReason);
      if (transitioning) throw new Error('正在切换作品，请稍候再编辑。');
      if (!current || next.id !== current.id) throw new Error('编辑的作品与当前作品不一致，已阻止写入。');
      current = { ...next };
      revision += 1;
      state = { ...state, status: 'dirty', errorMessage: undefined, pendingChanges: revision - savedRevision };
      clearTimer();
      timer = setTimeout(() => { void saveNow().catch(() => { /* 错误由保存状态展示，等待用户重试。 */ }); }, 500);
      notify();
    },
    updateWith(mutator) {
      if (!current) throw new Error('请先打开作品。');
      store.update(mutator(structuredClone(current)));
    },
    saveNow,
    async createSnapshot(chapterId, reason, note) {
      if (!writeSnapshot) throw new Error('版本服务尚未接入，无法创建快照。');
      let versionId = '';
      await transition(async () => {
        if (!current?.chapters.some(c => c.id === chapterId)) throw new Error('当前作品中不存在此章节。');
        // 版本服务由 Task 2 注入；Task 1 不伪造已创建的版本 ID。
        versionId = await writeSnapshot(structuredClone(current), chapterId, reason, note);
      });
      return versionId;
    },
    create: () => transition(async () => {
      if (readOnlyReason) throw new Error(readOnlyReason);
      // 先验证旧数据可读，避免把损坏数据当成空书架覆盖。
      if (!persistence.getById) await persistence.getAll();
      reset(newProject());
      revision = 1;
      state = { status: 'dirty', pendingChanges: 1 };
      notify();
      await saveNow();
      await persistence.setActiveId(current!.id);
    }),
    close: () => transition(async () => {
      await persistence.setActiveId(null);
      reset(null);
    }),
    remove: projectId => transition(async () => {
      if (readOnlyReason) throw new Error(readOnlyReason);
      await persistence.delete(projectId);
      if (current?.id === projectId) reset(null);
    }),
  };
  return store;
}

export function attachProjectLifecycle(
  store: ProjectStore,
  page: Pick<Window, 'addEventListener' | 'removeEventListener'> = window,
  documentPage: Pick<Document, 'addEventListener' | 'removeEventListener' | 'visibilityState'> = document,
): () => void {
  const flush = () => { void store.saveNow().catch(() => { /* 保留 error 状态，不产生未处理的拒绝。 */ }); };
  const visibility = () => { if (documentPage.visibilityState === 'hidden') flush(); };
  page.addEventListener('pagehide', flush);
  documentPage.addEventListener('visibilitychange', visibility);
  return () => {
    page.removeEventListener('pagehide', flush);
    documentPage.removeEventListener('visibilitychange', visibility);
    flush();
  };
}
