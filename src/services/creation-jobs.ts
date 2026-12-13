import type { Chapter, CollaborationMode } from '../types';
import { allowsCollaboration, assertCollaboration, markCollaborationIntent, refreshCollaborationAuthorization, type CollaborationIntent } from './collaboration';

export interface MemoryIntent {
  projectId: string;
  chapterId: string;
  volumeId: string;
  number: number;
  unit?: string;
  contentHash: string;
  baseVersionId?: string;
  status: Chapter['status'];
  automatic: boolean;
  mode: 'auto' | 'full' | 'incremental';
}

export interface RollingIntent {
  kind: 'rolling'; projectId: string; volumeId: string; tailChapterId: string | null;
  number: number; count: number; automatic: false; chapterId?: undefined;
}
type Intent = MemoryIntent | RollingIntent;
type Job = Intent & { id: number; epoch: number; collaborationIntent: CollaborationIntent };
type Phase = 'preparing' | 'running' | 'waiting' | 'retry' | 'committing';
type Result = { message: string; candidateId?: string; reloadFailed?: boolean };
export interface Snapshot {
  immediate: boolean;
  active?: Job & { phase: Phase; signal: AbortSignal };
  queued: Job[];
  notice?: Result & { id: number; rolling: boolean };
}
interface Control {
  signal: AbortSignal;
  phase(value: Phase): void;
  waitForRetry(): Promise<void>;
}
export type MemoryWorker = (intent: MemoryIntent, control: Control) => Promise<Result>;
export type RollingWorker = (intent: RollingIntent, control: Control) => Promise<Result>;
type Entry = { job: Job; run: (control: Control) => Promise<Result> };

export function chapterLabel(job: Intent) {
  if ('kind' in job) return '第 ' + job.number + (job.count > 1 ? '～' + (job.number + job.count - 1) : '') + ' 话';
  return `第 ${job.number} ${job.unit || '章'}`;
}

function liveJobs({ active, queued }: Snapshot) {
  return active && !active.signal.aborted ? [active, ...queued] : queued;
}

export function canPerform(operation: 'write' | 'read' | 'memory' | 'rolling' | 'immediate' | 'destructive',
  state: Snapshot, chapterId?: string) {
  if (!state.immediate && !state.active && !state.queued.length) return 'allow';
  if (operation === 'read' || (operation === 'write' && !state.immediate)) return 'allow';
  if (operation === 'rolling') return state.immediate || liveJobs(state).some(job => 'kind' in job && job.volumeId === chapterId) ? 'block' : 'queue';
  if (operation === 'memory') return liveJobs(state).some(job => job.chapterId === chapterId) ? 'block' : 'queue';
  return 'block';
}

// The provider owns the lane. Waiting entries contain identifiers and a session worker, never a rendered project.
export class CreationJobs {
  private readonly open: (job: Job, controller: AbortController) => () => void;
  private readonly listeners = new Set<() => void>();
  private projectId?: string;
  private collaborationMode?: CollaborationMode;
  private epoch = 0;
  private sequence = 0;
  private queue: Entry[] = [];
  private controller?: AbortController;
  private resume?: () => void;
  private state: Snapshot = { immediate: false, queued: [] };

  constructor(open: CreationJobs['open']) { this.open = open; }
  snapshot = () => this.state;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };
  private publish(change: Partial<Snapshot>) {
    this.state = { ...this.state, ...change, queued: this.queue.map(entry => entry.job) };
    this.listeners.forEach(listener => listener());
  }
  setProject(project?: { id: string; collaborationMode?: CollaborationMode }) {
    const id = project?.id;
    const changedProject = id !== this.projectId;
    const changedMode = project?.collaborationMode !== this.collaborationMode;
    if (!changedProject && !changedMode) return;
    this.projectId = id;
    this.collaborationMode = project?.collaborationMode;
    if (changedProject) {
      this.epoch++;
      this.queue = [];
      if (this.state.active?.phase !== 'committing') this.controller?.abort();
      this.publish({ notice: undefined });
      return;
    }
    const permissions = { collaborationMode: this.collaborationMode };
    this.queue = this.queue.filter(entry => allowsCollaboration(permissions, entry.job.collaborationIntent));
    const active = this.state.active;
    refreshCollaborationAuthorization(active?.signal, { id: id!, collaborationMode: this.collaborationMode });
    if (active && !allowsCollaboration(permissions, active.collaborationIntent) && active.phase !== 'committing') {
      this.controller?.abort(new DOMException('协作权限已收紧，任务已取消。', 'AbortError'));
    }
    this.publish({});
    this.pump();
  }
  holdImmediate() {
    if (canPerform('immediate', this.state) !== 'allow') return null;
    this.publish({ immediate: true });
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.publish({ immediate: false });
      this.pump();
    };
  }
  enqueue(intent: MemoryIntent, run: MemoryWorker) {
    if (this.projectId !== intent.projectId) throw new Error('作品已切换，请重新检查。');
    const duplicate = liveJobs(this.state).find(job => job.epoch === this.epoch
      && !('kind' in job) && job.chapterId === intent.chapterId && job.contentHash === intent.contentHash
      && job.baseVersionId === intent.baseVersionId && job.status === intent.status);
    if (duplicate) return duplicate.id;
    return this.schedule(intent, control => run(intent, control));
  }
  enqueueRolling(intent: RollingIntent, run: RollingWorker) {
    if (this.projectId !== intent.projectId) throw new Error('作品已切换，请重新检查。');
    const duplicate = liveJobs(this.state).find(
      (job): job is Job & RollingIntent => job.epoch === this.epoch && 'kind' in job && job.volumeId === intent.volumeId,
    );
    if (!duplicate) return this.schedule(intent, control => run(intent, control));
    if (duplicate.number !== intent.number || duplicate.tailChapterId !== intent.tailChapterId || duplicate.count !== intent.count) {
      throw new Error('本篇已有不同范围的续排任务，请先取消旧任务再预约。');
    }
    return duplicate.id;
  }
  private schedule(intent: Intent, run: Entry['run']) {
    const collaborationIntent: CollaborationIntent = 'kind' in intent
      ? 'plan'
      : intent.automatic ? 'autoMemory' : 'memory';
    assertCollaboration({ collaborationMode: this.collaborationMode }, collaborationIntent);
    const job = { ...intent, collaborationIntent, id: ++this.sequence, epoch: this.epoch };
    this.queue.push({ job, run });
    this.queue.sort((a, b) => Number(a.job.automatic) - Number(b.job.automatic));
    this.publish({});
    this.pump();
    return job.id;
  }
  cancel(id: number) {
    if (this.state.active?.id === id) {
      if (this.state.active.phase !== 'committing') {
        this.controller?.abort();
        this.publish({});
      }
    } else {
      this.queue = this.queue.filter(entry => entry.job.id !== id);
      this.publish({});
    }
  }
  retry() { this.resume?.(); }
  dismiss() { this.publish({ notice: undefined }); }
  private pump() {
    if (this.controller || this.state.immediate) return;
    const next = this.queue.shift();
    if (next) void this.execute(next);
  }
  private async execute({ job, run }: Entry) {
    const controller = new AbortController();
    this.controller = controller;
    const { signal } = controller;
    const phase = (value: Phase) => {
      // A late response or a permission change must not cross into the next task phase.
      signal.throwIfAborted();
      assertCollaboration({ collaborationMode: this.collaborationMode }, job.collaborationIntent);
      markCollaborationIntent(signal, job.collaborationIntent, { id: job.projectId, collaborationMode: this.collaborationMode });
      if (controller !== this.controller || job.epoch !== this.epoch) throw new DOMException('任务已结束', 'AbortError');
      this.publish({ active: { ...job, phase: value, signal } });
    };
    const waitForRetry = () => new Promise<void>((resolve, reject) => {
      signal.throwIfAborted();
      const abort = () => {
        this.resume = undefined;
        reject(signal.reason);
      };
      signal.addEventListener('abort', abort, { once: true });
      this.resume = () => {
        this.resume = undefined;
        signal.removeEventListener('abort', abort);
        phase('waiting');
        resolve();
      };
      phase('retry');
    });
    let close: (() => void) | undefined;
    let result: Result;
    try {
      close = this.open(job, controller);
      markCollaborationIntent(signal, job.collaborationIntent, { id: job.projectId, collaborationMode: this.collaborationMode });
      phase('preparing');
      signal.throwIfAborted();
      result = await run({ signal, phase, waitForRetry });
      if (this.state.active?.phase !== 'committing') signal.throwIfAborted();
    } catch (error) {
      const cancelled = signal.aborted || (error instanceof Error && error.name === 'AbortError');
      const task = 'kind' in job ? '话纲规划' : '记忆提取';
      const sent = close && 'requestStarted' in close && close.requestStarted;
      const message = cancelled ? task + '已取消。' : error instanceof Error ? error.message : task + '失败，请重新检查。';
      result = { message: message + (sent ? '服务商若已收到请求，可能计费。' : '') };
    } finally {
      close?.();
      this.resume = undefined;
      this.controller = undefined;
    }
    this.publish({ active: undefined, notice: job.epoch === this.epoch ? {
      ...result, rolling: 'kind' in job, id: job.id, message: `${chapterLabel(job)} · ${result.message}`,
    } : undefined });
    this.pump();
  }
}
