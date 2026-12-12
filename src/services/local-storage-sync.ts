import { db, type LightNovelStudioDatabase } from '../database/db';
import { backupService, type BackupService } from './backup-service';
import type { LocalDiskProjectMeta } from '../../server/local-storage';
import { sha256Sync } from '../database/hash';

export type LocalSyncStatus = 'idle' | 'syncing' | 'synced' | 'unavailable' | 'error';

export interface LocalSyncSummary {
  uploaded: number;
  downloaded: number;
  skipped: number;
  failed: number;
}

export interface LocalSyncState {
  available: boolean;
  status: LocalSyncStatus;
  dataDir?: string;
  diskProjectCount: number;
  lastSyncedAt?: number;
  lastSummary?: LocalSyncSummary;
  errorMessage?: string;
}

export type SyncFetcher = typeof fetch;

export interface LocalStorageSyncDeps {
  database?: LightNovelStudioDatabase;
  backup?: BackupService;
  fetcher?: SyncFetcher;
}

interface DiskProjectsResponse {
  available?: boolean;
  dataDir?: string;
  projects?: LocalDiskProjectMeta[];
}

const API_BASE = '/api/local-storage';

function defaultFetcher(): SyncFetcher | undefined {
  return typeof fetch === 'function' ? fetch.bind(globalThis) : undefined;
}

function isJsonResponse(response: Response): boolean {
  const contentType = response.headers?.get?.('content-type') ?? '';
  return contentType.includes('application/json');
}

function emptySummary(): LocalSyncSummary {
  return { uploaded: 0, downloaded: 0, skipped: 0, failed: 0 };
}

export class LocalStorageSyncService {
  private readonly database: LightNovelStudioDatabase;
  private readonly backup: BackupService;
  private readonly customFetcher?: SyncFetcher;
  private readonly listeners = new Set<() => void>();
  private readonly queuedProjectIds = new Set<string>();
  private queueChain: Promise<void> = Promise.resolve();
  private syncInFlight: Promise<LocalSyncSummary> | null = null;
  private state: LocalSyncState = {
    available: false,
    status: 'idle',
    diskProjectCount: 0,
  };

  constructor(deps: LocalStorageSyncDeps = {}) {
    this.database = deps.database ?? db;
    this.backup = deps.backup ?? backupService;
    this.customFetcher = deps.fetcher;
  }

  private resolveFetcher(): SyncFetcher | undefined {
    return this.customFetcher ?? defaultFetcher();
  }

  getState(): LocalSyncState {
    return {
      ...this.state,
      ...(this.state.lastSummary ? { lastSummary: { ...this.state.lastSummary } } : {}),
    };
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private setState(patch: Partial<LocalSyncState>): void {
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) {
      listener();
    }
  }

  private async readDiskProjects(fetcher: SyncFetcher): Promise<DiskProjectsResponse | null> {
    let response: Response;
    try {
      response = await fetcher(`${API_BASE}/projects`, {
        method: 'GET',
        headers: { 'x-ln-studio': '1' },
      });
    } catch {
      this.setState({ available: false, status: 'unavailable', errorMessage: undefined });
      return null;
    }

    if (response.status === 404 || !isJsonResponse(response)) {
      this.setState({ available: false, status: 'unavailable', errorMessage: undefined });
      return null;
    }

    if (!response.ok) {
      const message = await this.extractErrorMessage(response, '读取本地存储目录失败');
      throw new Error(message);
    }

    return (await response.json()) as DiskProjectsResponse;
  }

  private async extractErrorMessage(response: Response, fallback: string): Promise<string> {
    try {
      if (isJsonResponse(response)) {
        const body = (await response.json()) as { error?: { message?: string } };
        if (body?.error?.message) return body.error.message;
      }
    } catch {
      return fallback;
    }
    return fallback;
  }

  private async uploadProject(fetcher: SyncFetcher, projectId: string, expectedChecksum?: string): Promise<LocalDiskProjectMeta | undefined> {
    const existing = await this.database.projects.get(projectId);
    if (!existing) return undefined;

    const backup = await this.backup.exportProject(projectId, undefined, { includeDeleted: true });
    let response: Response;
    try {
      response = await fetcher(`${API_BASE}/projects/${encodeURIComponent(projectId)}`, {
        method: 'PUT',
        headers: {
          'x-ln-studio': '1',
          'content-type': 'application/json',
        },
        body: JSON.stringify({ backup, expectedChecksum: expectedChecksum ?? null }),
      });
    } catch (error) {
      if (error instanceof TypeError) {
        this.setState({ available: false, status: 'unavailable', errorMessage: undefined });
        return undefined;
      }
      throw error;
    }

    if (response.status === 404 || !isJsonResponse(response)) {
      this.setState({ available: false, status: 'unavailable', errorMessage: undefined });
      return undefined;
    }

    if (!response.ok) {
      throw new Error(await this.extractErrorMessage(response, '写入本地磁盘失败'));
    }

    const payload = (await response.json()) as { dataDir?: string; meta?: LocalDiskProjectMeta };
    if (payload.meta?.checksum && backup.checksum) {
      await this.database.syncBases.put({ projectId, checksum: payload.meta.checksum, localChecksum: backup.checksum.value });
    }
    if (payload.dataDir) {
      this.setState({ dataDir: payload.dataDir });
    }
    return payload.meta;
  }

  private async downloadProject(fetcher: SyncFetcher, projectId: string, expectedLocal?: string, conflict = false): Promise<'unchanged' | 'restored'> {
    const response = await fetcher(`${API_BASE}/projects/${encodeURIComponent(projectId)}`, {
      method: 'GET',
      headers: { 'x-ln-studio': '1' },
    });
    if (!response.ok) {
      throw new Error(await this.extractErrorMessage(response, `从本地磁盘读取作品 ${projectId} 失败`));
    }
    const text = await response.text();
    const parsed = await this.backup.parseBackup(text);
    const original = JSON.parse(text);
    if (parsed.backup.project.project.id !== projectId || (original.checksum && sha256Sync(JSON.stringify(original.project)) !== original.checksum.value)) {
      throw new Error('磁盘备份的作品或校验和不一致，已停止恢复。');
    }
    const diskChecksum = original.checksum?.value ?? sha256Sync(JSON.stringify(original.project));
    if (expectedLocal && sha256Sync(JSON.stringify(parsed.backup.project)) === expectedLocal) {
      await this.database.syncBases.put({ projectId, checksum: diskChecksum, localChecksum: expectedLocal });
      return 'unchanged';
    }
    if (conflict) {
      const local = await this.backup.exportProject(projectId, undefined, { includeDeleted: true });
      if (local.checksum?.value !== expectedLocal) throw new Error('同步期间浏览器稿件发生变化，请重试。');
      await this.backup.importBackup(local, { mode: 'copy', copyTitle: `${local.project.project.title}（同步冲突副本）` });
    }
    await this.backup.restoreExactBackup(parsed.backup, { expectedLocal, diskChecksum });
    return 'restored';
  }

  scheduleProjectSync(projectId: string): void {
    if (!projectId) return;
    const fetcher = this.resolveFetcher();
    if (!fetcher) return;

    this.queuedProjectIds.add(projectId);
    this.queueChain = this.queueChain.then(async () => {
      if (!this.queuedProjectIds.delete(projectId)) return;
      try {
        const base = await this.database.syncBases.get(projectId);
        const meta = await this.uploadProject(fetcher, projectId, base?.checksum);
        if (!meta) return;
        const list = await this.readDiskProjects(fetcher);
        this.setState({
          available: true,
          status: 'synced',
          ...(list?.dataDir ? { dataDir: list.dataDir } : {}),
          diskProjectCount: list?.projects?.length ?? Math.max(this.state.diskProjectCount, 1),
          lastSyncedAt: Date.now(),
          errorMessage: undefined,
        });
      } catch (error) {
        this.setState({
          status: 'error',
          errorMessage: error instanceof Error ? error.message : '自动写入本地磁盘失败',
        });
      }
    });
  }

  async waitForIdle(): Promise<void> {
    if (this.syncInFlight) {
      await this.syncInFlight.catch(() => undefined);
    }
    await this.queueChain;
  }

  async syncAll(): Promise<LocalSyncSummary> {
    if (this.syncInFlight) return this.syncInFlight;

    const work = (async (): Promise<LocalSyncSummary> => {
      await this.queueChain;
      const fetcher = this.resolveFetcher();
      if (!fetcher) {
        this.setState({ available: false, status: 'unavailable', errorMessage: undefined });
        return emptySummary();
      }

      this.setState({ status: 'syncing', errorMessage: undefined });
      let diskPayload: DiskProjectsResponse | null;
      try {
        diskPayload = await this.readDiskProjects(fetcher);
      } catch (error) {
        this.setState({
          available: true,
          status: 'error',
          errorMessage: error instanceof Error ? error.message : '本地存储目录检查失败',
        });
        return { ...emptySummary(), failed: 1 };
      }

      if (!diskPayload || diskPayload.available === false) {
        return emptySummary();
      }

      const diskProjects = diskPayload.projects ?? [];
      const diskMap = new Map(diskProjects.map(item => [item.id, item]));
      const localProjects = await this.database.projects.toArray();
      const localMap = new Map(localProjects.map(item => [item.id, item]));
      const allIds = new Set([...localMap.keys(), ...diskMap.keys()]);

      const summary = emptySummary();
      const errors: string[] = [];

      for (const projectId of allIds) {
        const local = localMap.get(projectId);
        const disk = diskMap.get(projectId);
        try {
          if (local && !disk) {
            const uploaded = await this.uploadProject(fetcher, projectId);
            if (uploaded) summary.uploaded += 1;
            else if (this.state.status === 'unavailable') return summary;
          } else if (!local && disk) {
            await this.downloadProject(fetcher, projectId);
            summary.downloaded += 1;
          } else if (local && disk) {
            const current = await this.backup.exportProject(projectId, undefined, { includeDeleted: true });
            const checksum = current.checksum!.value;
            const base = await this.database.syncBases.get(projectId);
            if (checksum === disk.checksum || (base && base.localChecksum === checksum && base.checksum === disk.checksum)) {
              await this.database.syncBases.put({ projectId, checksum: disk.checksum!, localChecksum: checksum });
              summary.skipped += 1;
            } else if (base && base.checksum === disk.checksum) {
              const uploaded = await this.uploadProject(fetcher, projectId, disk.checksum);
              if (uploaded) summary.uploaded += 1;
            } else {
              const conflict = !base || base.localChecksum !== checksum;
              const result = await this.downloadProject(fetcher, projectId, checksum, conflict);
              if (result === 'unchanged') { summary.skipped += 1; continue; }
              if (conflict) errors.push(`《${local.title}》存在不同版本，已在书架保留浏览器冲突副本。`);
              summary.downloaded += 1;
            }
          }
        } catch (error) {
          summary.failed += 1;
          errors.push(error instanceof Error ? error.message : `作品 ${projectId} 同步失败`);
        }
      }

      let finalCount = diskProjects.length;
      try {
        const latest = await this.readDiskProjects(fetcher);
        if (latest?.projects) finalCount = latest.projects.length;
      } catch {
        finalCount = Math.max(finalCount, summary.uploaded);
      }

      this.setState({
        available: true,
        status: errors.length ? 'error' : 'synced',
        dataDir: diskPayload.dataDir ?? this.state.dataDir,
        diskProjectCount: finalCount,
        lastSyncedAt: Date.now(),
        lastSummary: summary,
        errorMessage: errors.length ? errors[0] : undefined,
      });
      return summary;
    })();

    this.syncInFlight = work;
    try {
      return await work;
    } finally {
      this.syncInFlight = null;
    }
  }

  syncAllOnStartup(): Promise<LocalSyncSummary> {
    return this.syncAll();
  }

  syncAllNow(): Promise<LocalSyncSummary> {
    return this.syncAll();
  }
}

export const localStorageSync = new LocalStorageSyncService();
