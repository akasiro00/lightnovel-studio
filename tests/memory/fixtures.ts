import { db } from '../../src/database/db';
import { sha256 } from '../../src/services/memory-service';
import type {
  AICandidate, ChapterRecord, DocumentVersion, ProjectRecord, SourceAnchor, StoryEntity,
} from '../../src/v2-types';

export async function resetDatabase(): Promise<void> {
  db.close();
  await db.delete();
  await db.open();
}

export function project(id = 'project-a', lang: 'zh' | 'ja' = 'zh'): ProjectRecord {
  const now = Date.now();
  return {
    id, schemaVersion: 3, title: id, genre: '奇幻', lang, summary: '',
    planning: { storyOutline: '', theme: '', emotionCurve: '', foreshadowing: '', targetLength: '' },
    world: { overview: '', geography: '', organizations: '', magicSystem: '', constraints: '魔法不能使死者复生。', era: '', notes: '' },
    metadata: {}, statistics: { volumeCount: 0, chapterCount: 1, sceneCount: 0, characterCount: 0, wordCount: 0, completedChapterCount: 0 },
    aggregateHash: '', createdAt: now, updatedAt: now,
  };
}

export function chapter(projectId = 'project-a', id = 'chapter-a', content = ''): ChapterRecord {
  const now = Date.now();
  return {
    id, projectId, volumeId: 'volume-a', order: 0, title: '第一章', summary: '', outlineStale: false,
    content, contentHash: '', wordCount: content.length, status: 'draft', createdAt: now, updatedAt: now,
  };
}

export async function version(
  content: string,
  projectId = 'project-a',
  chapterId = 'chapter-a',
  id = 'version-a',
  revision = 1,
): Promise<DocumentVersion> {
  return {
    id, projectId, chapterId, revision, content, contentHash: await sha256(content), wordCount: content.length,
    reason: 'manual_snapshot', createdAt: Date.now(), createdBy: 'user',
  };
}

export async function anchorFor(
  document: DocumentVersion,
  quote: string,
  paragraphIndex = 0,
): Promise<SourceAnchor> {
  const startOffset = document.content.indexOf(quote);
  return {
    documentVersionId: document.id, chapterId: document.chapterId, paragraphIndex,
    startOffset, endOffset: startOffset + quote.length, quote, quoteHash: await sha256(quote),
  };
}

export function candidate(projectId = 'project-a', id = 'candidate-a'): AICandidate {
  const now = Date.now();
  return {
    id, projectId, taskType: 'memory_extract', targetType: 'memory', payload: {}, status: 'pending',
    createdAt: now, updatedAt: now,
  };
}

export function entity(id: string, name: string, projectId = 'project-a', type: StoryEntity['type'] = 'character'): StoryEntity {
  const now = Date.now();
  return { id, projectId, type, canonicalName: name, aliases: [], profile: {}, createdAt: now, updatedAt: now };
}

