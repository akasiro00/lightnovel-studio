import type { Chapter, Project, Volume } from '../types';

export const WRITING_LAST_LOCATION_KEY = 'lns_writing_last_location_v1';

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export interface WritingLastLocation {
  chapterId: string;
  volumeId?: string;
}

export interface VolumeChapterGroup {
  volumeId: string;
  volumeNumber?: number;
  volumeTitle: string;
  chapters: Chapter[];
  totalWords: number;
  completedCount: number;
}

function safeLocalStorage(storage?: StorageLike): StorageLike | undefined {
  if (storage) return storage;
  try {
    return typeof globalThis.localStorage === 'undefined' ? undefined : globalThis.localStorage;
  } catch (error) {
    void error;
    return undefined;
  }
}

function readAllStoredLocations(storageOverride?: StorageLike): Record<string, WritingLastLocation> {
  const storage = safeLocalStorage(storageOverride);
  if (!storage) return {};
  try {
    const raw = storage.getItem(WRITING_LAST_LOCATION_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    return parsed as Record<string, WritingLastLocation>;
  } catch (error) {
    void error;
    return {};
  }
}

export function readLastWritingLocation(projectId: string, storage?: StorageLike): WritingLastLocation | null {
  if (!projectId) return null;
  const entry = readAllStoredLocations(storage)[projectId];
  if (!entry || typeof entry.chapterId !== 'string' || !entry.chapterId) return null;
  return {
    chapterId: entry.chapterId,
    ...(typeof entry.volumeId === 'string' && entry.volumeId ? { volumeId: entry.volumeId } : {}),
  };
}

export function saveLastWritingLocation(projectId: string, location: WritingLastLocation, storageOverride?: StorageLike): void {
  const storage = safeLocalStorage(storageOverride);
  if (!storage || !projectId || !location.chapterId) return;
  try {
    const all = readAllStoredLocations(storage);
    all[projectId] = {
      chapterId: location.chapterId,
      ...(location.volumeId ? { volumeId: location.volumeId } : {}),
    };
    storage.setItem(WRITING_LAST_LOCATION_KEY, JSON.stringify(all));
  } catch (error) {
    void error;
  }
}

export function groupChaptersByVolume(volumes: Volume[], chapters: Chapter[]): VolumeChapterGroup[] {
  const sortedVolumes = [...volumes].sort((a, b) => a.number - b.number);
  const volumeIds = new Set(sortedVolumes.map(v => v.id));
  const chaptersByVolume = new Map<string, Chapter[]>();
  const unassigned: Chapter[] = [];

  for (const ch of chapters) {
    if (volumeIds.has(ch.volumeId)) {
      const list = chaptersByVolume.get(ch.volumeId) ?? [];
      list.push(ch);
      chaptersByVolume.set(ch.volumeId, list);
    } else {
      unassigned.push(ch);
    }
  }

  const buildMetrics = (list: Chapter[]) => {
    const ordered = [...list].sort((a, b) => a.number - b.number);
    return {
      chapters: ordered,
      totalWords: ordered.reduce((sum, ch) => sum + ch.wordCount, 0),
      completedCount: ordered.filter(ch => ch.status === 'complete' || ch.content.trim().length > 0).length,
    };
  };

  const groups: VolumeChapterGroup[] = sortedVolumes.map(vol => {
    const metrics = buildMetrics(chaptersByVolume.get(vol.id) ?? []);
    return {
      volumeId: vol.id,
      volumeNumber: vol.number,
      volumeTitle: vol.title,
      ...metrics,
    };
  });

  if (unassigned.length > 0) {
    const metrics = buildMetrics(unassigned);
    groups.push({
      volumeId: '__unassigned__',
      volumeNumber: undefined,
      volumeTitle: '未归类',
      ...metrics,
    });
  }

  return groups;
}

export function resolveInitialWritingSelection(
  project: Pick<Project, 'id' | 'chapters' | 'volumes'>,
  initialChapterId?: string,
  savedLocation?: WritingLastLocation | null,
): { chapterId: string | null; expandedVolumeIds: string[] } {
  const validInitial = initialChapterId
    ? project.chapters.find(c => c.id === initialChapterId)
    : undefined;
  const validSaved = !validInitial && savedLocation?.chapterId
    ? project.chapters.find(c => c.id === savedLocation.chapterId)
    : undefined;
  const fallbackFirst = !validInitial && !validSaved ? project.chapters[0] : undefined;
  const targetChapter = validInitial ?? validSaved ?? fallbackFirst;

  const knownVolumeIds = new Set(project.volumes.map(v => v.id));
  if (targetChapter) {
    const groupKey = knownVolumeIds.has(targetChapter.volumeId)
      ? targetChapter.volumeId
      : '__unassigned__';
    return { chapterId: targetChapter.id, expandedVolumeIds: [groupKey] };
  }

  if (savedLocation?.volumeId && knownVolumeIds.has(savedLocation.volumeId)) {
    return { chapterId: null, expandedVolumeIds: [savedLocation.volumeId] };
  }

  const firstSortedVolume = [...project.volumes].sort((a, b) => a.number - b.number)[0];
  return {
    chapterId: null,
    expandedVolumeIds: firstSortedVolume ? [firstSortedVolume.id] : [],
  };
}
