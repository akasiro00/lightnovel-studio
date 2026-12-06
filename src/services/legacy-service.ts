import type { Project } from '../types';
import type { LegacyProjectEntry, ProjectBackupV1 } from '../v2-types';
import { db, type LightNovelStudioDatabase } from '../database/db';
import { normalizeProject } from '../storage';
import { BackupService, backupService } from './backup-service';

const LEGACY_PROJECTS_KEY = 'ln_studio_projects';

interface LegacyMarker {
  convertedProjectId: string;
  convertedAt: number;
  hidden?: boolean;
}

type LegacyStoredProject = Project & { v2Migration?: LegacyMarker };

interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

function browserStorage(): StorageLike {
  if (typeof localStorage === 'undefined') throw new Error('当前环境无法读取旧版浏览器存储。');
  return localStorage;
}

export class LegacyService {
  constructor(
    readonly database: LightNovelStudioDatabase = db,
    private readonly backups: BackupService = backupService,
    private readonly storage?: StorageLike,
  ) {}

  private storageApi(): StorageLike {
    return this.storage ?? browserStorage();
  }

  private readRaw(): LegacyStoredProject[] {
    let value: unknown;
    try {
      value = JSON.parse(this.storageApi().getItem(LEGACY_PROJECTS_KEY) || '[]');
    } catch {
      throw new Error('旧版作品数据不是有效 JSON，请先保留原始浏览器数据。');
    }
    if (!Array.isArray(value)) throw new Error('旧版作品数据格式无效。');
    for (const project of value) {
      if (!project || typeof project !== 'object' || typeof project.id !== 'string'
        || typeof project.title !== 'string' || !Array.isArray(project.chapters)
        || !Array.isArray(project.characters) || !project.world) {
        throw new Error('旧版作品数据格式无效。');
      }
    }
    return value as LegacyStoredProject[];
  }

  private writeRaw(projects: LegacyStoredProject[]): void {
    this.storageApi().setItem(LEGACY_PROJECTS_KEY, JSON.stringify(projects));
  }

  async list(): Promise<LegacyProjectEntry[]> {
    return this.readRaw().map(raw => ({
      id: raw.id,
      title: raw.title,
      project: normalizeProject(structuredClone(raw)),
      convertedProjectId: raw.v2Migration?.convertedProjectId,
      hidden: raw.v2Migration?.hidden ?? false,
    }));
  }

  async export(id: string): Promise<ProjectBackupV1> {
    const raw = this.readRaw().find(project => project.id === id);
    if (!raw) throw new Error('旧版作品不存在。');
    return this.backups.createBackupFromView(normalizeProject(structuredClone(raw)));
  }

  async convert(id: string): Promise<{ projectId: string }> {
    const projects = this.readRaw();
    const index = projects.findIndex(project => project.id === id);
    if (index < 0) throw new Error('旧版作品不存在。');
    const existingId = projects[index].v2Migration?.convertedProjectId;
    if (existingId && await this.database.projects.get(existingId)) return { projectId: existingId };

    const backup = await this.backups.createBackupFromView(normalizeProject(structuredClone(projects[index])));
    const result = await this.backups.importBackup(backup, { mode: 'copy' });
    projects[index] = {
      ...projects[index],
      v2Migration: {
        convertedProjectId: result.projectId,
        convertedAt: Date.now(),
        hidden: false,
      },
    };
    this.writeRaw(projects);
    return result;
  }

  async hide(id: string): Promise<void> {
    const projects = this.readRaw();
    const index = projects.findIndex(project => project.id === id);
    if (index < 0 || !projects[index].v2Migration) throw new Error('只有已转换的旧稿可以隐藏。');
    projects[index] = {
      ...projects[index],
      v2Migration: { ...projects[index].v2Migration!, hidden: true },
    };
    this.writeRaw(projects);
  }

  async clearConverted(): Promise<void> {
    const projects = this.readRaw();
    if (projects.some(project => !project.v2Migration?.convertedProjectId)) {
      throw new Error('仍有旧版作品尚未转换，已阻止清除。');
    }
    this.storageApi().removeItem(LEGACY_PROJECTS_KEY);
  }
}

export const legacyService = new LegacyService();
