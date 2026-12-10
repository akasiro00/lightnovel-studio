import type { Chapter, Lang, Project, Volume } from '../types';
import { newChapter, newProject, newVolume } from '../storage';
import { orderChapters } from '../planning';
import { countWords } from '../database/hash';
import { db, type LightNovelStudioDatabase } from '../database/db';
import { ProjectService } from './project-service';
import { VersionService } from './version-service';
import type { ParsedManuscript } from '../utils/manuscript-parser';

export interface ImportNewProjectOptions {
  title: string;
  genre?: string;
  lang: Lang;
  markLastChapterAsDraft?: boolean;
  database?: LightNovelStudioDatabase;
}

export interface AppendManuscriptOptions {
  mode: 'append_last_volume' | 'new_volumes';
  markLastChapterAsDraft?: boolean;
  database?: LightNovelStudioDatabase;
}

export interface ManuscriptImportResult {
  projectId: string;
  project: Project;
  importedVolumeIds: string[];
  importedChapterIds: string[];
  snapshotVersionIds: string[];
}

function buildImportedChapters(
  parsed: ParsedManuscript,
  volumeIds: string[],
  startNumber: number,
  markLastChapterAsDraft: boolean,
): Chapter[] {
  const totalChapters = parsed.volumes.reduce((sum, vol) => sum + vol.chapters.length, 0);
  const chapters: Chapter[] = [];
  let running = 0;

  parsed.volumes.forEach((vol, volIdx) => {
    const volumeId = volumeIds[volIdx];
    for (const draft of vol.chapters) {
      running += 1;
      const isLast = running === totalChapters;
      const content = draft.content.trim();
      const base = newChapter(startNumber + running - 1, volumeId);
      const status: Chapter['status'] = !content
        ? 'planned'
        : markLastChapterAsDraft && isLast
          ? 'draft'
          : 'complete';
      chapters.push({
        ...base,
        title: draft.title.trim() || base.title,
        content,
        wordCount: countWords(content),
        status,
      });
    }
  });

  return chapters;
}

async function createImportSnapshots(
  versions: VersionService,
  projectId: string,
  chapters: Chapter[],
): Promise<string[]> {
  const versionIds: string[] = [];
  for (const chapter of chapters) {
    if (!chapter.content.trim()) continue;
    const versionId = await versions.createSnapshot(projectId, chapter.id, 'import', '中途导入原稿');
    versionIds.push(versionId);
  }
  return versionIds;
}

export async function importManuscriptAsNewProject(
  parsed: ParsedManuscript,
  options: ImportNewProjectOptions,
): Promise<ManuscriptImportResult> {
  const validVolumes = parsed.volumes.filter(v => v.chapters.length > 0);
  if (!validVolumes.length) {
    throw new Error('导入稿件至少需要包含 1 个有效章节。');
  }

  const database = options.database ?? db;
  const projects = new ProjectService(database);
  const versions = new VersionService(database);

  const base = newProject();
  const markLastAsDraft = options.markLastChapterAsDraft !== false;
  const volumes: Volume[] = validVolumes.map((vol, index) => ({
    ...newVolume(index + 1, Math.max(vol.chapters.length, 1)),
    title: vol.title.trim() || `第${index + 1}卷`,
  }));
  const volumeIds = volumes.map(vol => vol.id);
  const chapters = buildImportedChapters(
    { ...parsed, volumes: validVolumes },
    volumeIds,
    1,
    markLastAsDraft,
  );

  const nextProject: Project = {
    ...base,
    title: options.title.trim() || parsed.suggestedTitle || base.title,
    genre: options.genre?.trim() || base.genre,
    lang: options.lang,
    targetChapterCount: chapters.length,
    volumes,
    chapters: orderChapters({ ...base, volumes, chapters }),
  };

  await projects.saveAggregate(nextProject);
  const snapshotVersionIds = await createImportSnapshots(versions, nextProject.id, nextProject.chapters);
  const loaded = await projects.loadView(nextProject.id);
  if (!loaded) {
    throw new Error('导入作品落盘后读取失败，请重试。');
  }

  return {
    projectId: loaded.id,
    project: loaded,
    importedVolumeIds: volumeIds,
    importedChapterIds: nextProject.chapters.map(c => c.id),
    snapshotVersionIds,
  };
}

export async function appendManuscriptToProject(
  project: Project,
  parsed: ParsedManuscript,
  options: AppendManuscriptOptions,
): Promise<ManuscriptImportResult> {
  const validVolumes = parsed.volumes.filter(v => v.chapters.length > 0);
  if (!validVolumes.length) {
    throw new Error('导入稿件至少需要包含 1 个有效章节。');
  }

  const database = options.database ?? db;
  const projects = new ProjectService(database);
  const versions = new VersionService(database);
  const markLastAsDraft = options.markLastChapterAsDraft !== false;

  const existingVolumes = [...project.volumes];
  const createdVolumeIds: string[] = [];
  let targetVolumeIds: string[] = [];
  let nextVolumes: Volume[];

  if (options.mode === 'append_last_volume' && existingVolumes.length > 0 && validVolumes.length === 1) {
    const lastVol = existingVolumes[existingVolumes.length - 1];
    const existingCountInLast = project.chapters.filter(c => c.volumeId === lastVol.id).length;
    const neededCount = existingCountInLast + validVolumes[0].chapters.length;
    nextVolumes = existingVolumes.map(v =>
      v.id === lastVol.id
        ? { ...v, targetChapterCount: Math.max(v.targetChapterCount, neededCount) }
        : v,
    );
    targetVolumeIds = [lastVol.id];
  } else {
    const startVolNumber = existingVolumes.length + 1;
    const appendedVolumes: Volume[] = validVolumes.map((vol, index) => ({
      ...newVolume(startVolNumber + index, Math.max(vol.chapters.length, 1)),
      title: vol.title.trim() || `第${startVolNumber + index}卷`,
    }));
    createdVolumeIds.push(...appendedVolumes.map(v => v.id));
    targetVolumeIds = appendedVolumes.map(v => v.id);
    nextVolumes = [...existingVolumes, ...appendedVolumes];
  }

  const importedChapters = buildImportedChapters(
    { ...parsed, volumes: validVolumes },
    targetVolumeIds,
    project.chapters.length + 1,
    markLastAsDraft,
  );

  const combined: Project = {
    ...project,
    volumes: nextVolumes,
    chapters: orderChapters({
      ...project,
      volumes: nextVolumes,
      chapters: [...project.chapters, ...importedChapters],
    }),
  };

  await projects.saveAggregate(combined);
  const snapshotVersionIds = await createImportSnapshots(versions, project.id, importedChapters);
  const loaded = await projects.loadView(project.id);
  if (!loaded) {
    throw new Error('追加稿件落盘后读取失败，请重试。');
  }

  return {
    projectId: loaded.id,
    project: loaded,
    importedVolumeIds: createdVolumeIds,
    importedChapterIds: importedChapters.map(c => c.id),
    snapshotVersionIds,
  };
}
