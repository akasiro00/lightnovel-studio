import type { Project, Chapter, Volume } from './types';
import { newChapter } from './storage';

export function updateStoryOutline(project: Project, storyOutline: string): Project {
  if (project.storyOutline === storyOutline) return project;
  return { ...project, storyOutline,
    volumes: project.volumes.map(v => v.outline.trim() ? { ...v, outlineStale: true } : v),
    chapters: project.chapters.map(c => c.summary.trim() ? { ...c, outlineStale: true } : c),
  };
}

export function updateVolumePlan(project: Project, volumeId: string, patch: Partial<Volume>): Project {
  const volume = project.volumes.find(v => v.id === volumeId);
  const changed = (patch.outline !== undefined && patch.outline !== volume?.outline)
    || (patch.targetChapterCount !== undefined && patch.targetChapterCount !== volume?.targetChapterCount);
  return { ...project,
    volumes: project.volumes.map(v => v.id === volumeId ? { ...v, ...patch, ...(patch.outline !== undefined ? { outlineStale: false } : {}) } : v),
    chapters: changed ? project.chapters.map(c => c.volumeId === volumeId && c.summary.trim() ? { ...c, outlineStale: true } : c) : project.chapters,
  };
}

// 全书章号随卷顺序排列；章节身份、正文和场景不依赖章号。
export function orderChapters(project: Project): Chapter[] {
  const chapters = project.volumes.flatMap(v => project.chapters.filter(c => c.volumeId === v.id));
  const ids = new Set(chapters.map(c => c.id));
  chapters.push(...project.chapters.filter(c => !ids.has(c.id)));
  return chapters.map((c, i) => ({ ...c, number: i + 1 }));
}

export function volumeOutlineSlots(project: Project, volumeId: string) {
  return project.chapters.filter(c => c.volumeId === volumeId)
    .map((c, i) => ({ number: i + 1, title: c.title, summary: c.summary }));
}

export function mergeVolumeOutlines(project: Project, volumeId: string,
  outlines: { number: number; title: string; summary: string }[]): Project {
  const chapters = project.chapters.filter(c => c.volumeId === volumeId);
  for (const outline of outlines) {
    const index = outline.number - 1;
    const existing = chapters[index];
    chapters[index] = { ...(existing || newChapter(outline.number, volumeId)), title: outline.title, summary: outline.summary,
      ...(!existing?.outlineStale && existing?.title === outline.title && existing?.summary === outline.summary ? {} : { outlineStale: false }) };
  }
  const updated = { ...project, chapters: [...project.chapters.filter(c => c.volumeId !== volumeId), ...chapters] };
  return { ...updated, chapters: orderChapters(updated) };
}

export function getStaleOutlineSummary(project: Project): {
  staleVolumeIds: string[];
  staleChapterIds: string[];
  hasStale: boolean;
} {
  const staleVolumeIds = project.volumes.filter(v => v.outlineStale).map(v => v.id);
  const staleChapterIds = project.chapters.filter(c => c.outlineStale).map(c => c.id);
  return {
    staleVolumeIds,
    staleChapterIds,
    hasStale: staleVolumeIds.length > 0 || staleChapterIds.length > 0,
  };
}

export function confirmVolumeOutlinesReviewed(
  project: Project,
  volumeId: string,
  includeChapters = true,
): Project {
  return {
    ...project,
    volumes: project.volumes.map(v => (v.id === volumeId ? { ...v, outlineStale: false } : v)),
    chapters: includeChapters
      ? project.chapters.map(c => (c.volumeId === volumeId ? { ...c, outlineStale: false } : c))
      : project.chapters,
  };
}

export function confirmAllOutlinesReviewed(project: Project): Project {
  return {
    ...project,
    volumes: project.volumes.map(v => (v.outlineStale ? { ...v, outlineStale: false } : v)),
    chapters: project.chapters.map(c => (c.outlineStale ? { ...c, outlineStale: false } : c)),
  };
}
