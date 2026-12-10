import { describe, expect, it } from 'vitest';
import type { Chapter, Volume } from '../../src/types';
import {
  groupChaptersByVolume,
  readLastWritingLocation,
  resolveInitialWritingSelection,
  saveLastWritingLocation,
  type StorageLike,
} from '../../src/utils/writing-tree';

function createMemoryStorage(): StorageLike {
  const map = new Map<string, string>();
  return {
    getItem: key => map.get(key) ?? null,
    setItem: (key, value) => { map.set(key, value); },
  };
}

function makeChapter(id: string, volumeId: string, number: number, wordCount = 1000): Chapter {
  return {
    id,
    volumeId,
    number,
    title: `章节${number}`,
    summary: '',
    content: 'a'.repeat(wordCount),
    wordCount,
    status: wordCount > 0 ? 'draft' : 'planned',
    createdAt: new Date(1000 * number).toISOString(),
    scenes: [],
  };
}

describe('writing-tree volume folding and last-location persistence', () => {
  const volumes: Volume[] = [
    { id: 'v1', number: 1, title: '第一卷', outline: '', targetChapterCount: 2 },
    { id: 'v2', number: 2, title: '第二卷', outline: '', targetChapterCount: 2 },
    { id: 'v7', number: 7, title: '第七卷', outline: '', targetChapterCount: 1 },
  ];

  const chapters: Chapter[] = [
    makeChapter('c1', 'v1', 1, 2000),
    makeChapter('c2', 'v1', 2, 1800),
    makeChapter('c3', 'v2', 3, 2100),
    makeChapter('c59', 'v7', 59, 0),
    makeChapter('c-orphan', 'v-missing', 60, 500),
  ];

  it('groups chapters by volume order and keeps unassigned chapters in a fallback group', () => {
    const groups = groupChaptersByVolume(volumes, chapters);
    expect(groups.map(g => g.volumeId)).toEqual(['v1', 'v2', 'v7', '__unassigned__']);
    expect(groups[0].chapters.map(c => c.id)).toEqual(['c1', 'c2']);
    expect(groups[0].totalWords).toBe(3800);
    expect(groups[2].chapters.map(c => c.id)).toEqual(['c59']);
    expect(groups[3].chapters.map(c => c.id)).toEqual(['c-orphan']);
  });

  it('expands only the previously operated volume by default and collapses all other volumes', () => {
    const resolved = resolveInitialWritingSelection(
      { id: 'proj-1', volumes, chapters },
      undefined,
      { chapterId: 'c59', volumeId: 'v7' },
    );
    expect(resolved.chapterId).toBe('c59');
    expect(resolved.expandedVolumeIds).toEqual(['v7']);
  });

  it('prefers explicit initialChapterId over saved location and falls back safely if saved chapter was deleted', () => {
    const withInitial = resolveInitialWritingSelection(
      { id: 'proj-1', volumes, chapters },
      'c3',
      { chapterId: 'c59', volumeId: 'v7' },
    );
    expect(withInitial).toEqual({ chapterId: 'c3', expandedVolumeIds: ['v2'] });

    const withDeletedSaved = resolveInitialWritingSelection(
      { id: 'proj-1', volumes, chapters },
      undefined,
      { chapterId: 'c-deleted', volumeId: 'v7' },
    );
    expect(withDeletedSaved).toEqual({ chapterId: 'c1', expandedVolumeIds: ['v1'] });
  });

  it('persists last writing location isolated per projectId', () => {
    const storage = createMemoryStorage();
    saveLastWritingLocation('proj-a', { chapterId: 'c59', volumeId: 'v7' }, storage);
    saveLastWritingLocation('proj-b', { chapterId: 'c2', volumeId: 'v1' }, storage);

    expect(readLastWritingLocation('proj-a', storage)).toEqual({ chapterId: 'c59', volumeId: 'v7' });
    expect(readLastWritingLocation('proj-b', storage)).toEqual({ chapterId: 'c2', volumeId: 'v1' });
    expect(readLastWritingLocation('proj-c', storage)).toBeNull();
  });
});
