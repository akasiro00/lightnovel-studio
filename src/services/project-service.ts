import type { Project } from '../types';
import type { ProjectSummary } from '../v2-types';
import { db, type LightNovelStudioDatabase } from '../database/db';
import {
  ProjectRepository,
  StaleAggregateError,
  projectRepository,
  type SaveAggregateOptions,
} from '../database/project-repository';
import { VersionService } from './version-service';

export { StaleAggregateError };

export class ProjectService {
  private readonly repository: ProjectRepository;
  private readonly versions: VersionService;

  constructor(database: LightNovelStudioDatabase = db) {
    this.repository = database === db ? projectRepository : new ProjectRepository(database);
    this.versions = new VersionService(database);
  }

  async initialize(): Promise<void> {
    await this.repository.database.open();
  }

  loadView(id: string): Promise<Project | undefined> {
    return this.repository.loadView(id);
  }

  async saveAggregate(view: Project, options?: SaveAggregateOptions): Promise<Project> {
    const existing = await this.repository.currentRows(view.id);
    if (existing) {
      const currentMode = existing.project.planning.collaborationMode;
      const modeChange = options?.collaborationModeChange;
      if (modeChange && (modeChange.expectedMode !== currentMode || modeChange.nextMode !== view.collaborationMode)) {
        throw new Error('协作方式已变化，请重新载入后调整。');
      }
      if (!options?.acceptCandidateId && !modeChange && currentMode !== view.collaborationMode) {
        throw new Error('协作方式已变化，请重新载入后调整。');
      }
      const retained = new Set(view.chapters.map(chapter => chapter.id));
      for (const chapter of existing.chapters) {
        if (!retained.has(chapter.id) && chapter.content) {
          await this.versions.createSnapshot(view.id, chapter.id, 'manual_snapshot', '删除章节前自动快照');
        }
      }
    }
    return this.repository.saveAggregate(view, options);
  }

  listSummaries(): Promise<ProjectSummary[]> {
    return this.repository.listSummaries(false);
  }

  listTrash(): Promise<ProjectSummary[]> {
    return this.repository.listSummaries(true).then(items => items.filter(item => item.deletedAt !== undefined));
  }

  softDelete(id: string): Promise<void> {
    return this.repository.softDelete(id);
  }

  restore(id: string): Promise<void> {
    return this.repository.restore(id);
  }

  purge(id: string): Promise<void> {
    return this.repository.purge(id);
  }

  async getAggregateHash(id: string): Promise<string | undefined> {
    return (await this.repository.getById(id))?.aggregateHash;
  }
}

export const projectService = new ProjectService();
