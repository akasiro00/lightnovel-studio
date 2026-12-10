import MiniSearch from 'minisearch';
import { db } from '../database/db';
import type { DocumentVersion, ID, SourceAnchor, SourceExcerpt, StoryTime } from '../v2-types';
import { sha256, splitParagraphs } from './memory-service';

interface SegmentPart {
  segment: string;
  isWordLike?: boolean;
}

interface ParagraphDocument extends SourceExcerpt {
  id: string;
  projectId: string;
  recordType: 'paragraph';
  entityIds: string[];
  timelineId?: string;
  storyOrder?: number;
  chapterNumber?: number;
}

interface ProjectIndex {
  index: MiniSearch<ParagraphDocument>;
  documents: Map<string, ParagraphDocument>;
  chapterDocumentIds: Map<string, Set<string>>;
  versionIds: Set<string>;
  chapterVersions: Map<string, string>;
}

export interface ExcerptSearchRequest {
  projectId: ID;
  query: string;
  limit?: number;
  entityIds?: ID[];
  storyTime?: StoryTime;
  strictStoryTimeCutoff?: boolean;
  cutoffChapterNumber?: number;
}

export interface ScoredExcerpt extends SourceExcerpt {
  id: string;
  score: number;
  scoring: {
    keywordRelevance: number;
    entityOverlap: number;
    storyTimeRelevance: number;
    importance: number;
    statusReliability: number;
  };
}

export function makeTokenizer(lang: 'zh' | 'ja'): (text: string) => string[] {
  const Segmenter = (Intl as unknown as {
    Segmenter?: new (locale: string, options: { granularity: 'word' }) => { segment: (value: string) => Iterable<SegmentPart> };
  }).Segmenter;
  const segmenter = Segmenter ? new Segmenter(lang === 'ja' ? 'ja' : 'zh', { granularity: 'word' }) : undefined;
  return (text: string) => {
    const out: string[] = [];
    if (segmenter) {
      for (const part of segmenter.segment(text)) {
        if (part.isWordLike) out.push(part.segment.toLowerCase());
      }
    } else {
      out.push(...text.toLowerCase().split(/[^\p{L}\p{N}_]+/u).filter(Boolean));
    }
    const cjk = text.match(/[一-鿿]+/g) ?? [];
    for (const run of cjk) {
      for (let index = 0; index + 1 < run.length; index += 1) out.push(run.slice(index, index + 2));
    }
    return [...new Set(out)];
  };
}

function createIndex(lang: 'zh' | 'ja'): ProjectIndex {
  const tokenize = makeTokenizer(lang);
  return {
    index: new MiniSearch<ParagraphDocument>({
      fields: ['text', 'chapterTitle'],
      storeFields: [
        'projectId', 'recordType', 'text', 'chapterId', 'chapterTitle', 'sceneId',
        'documentVersionId', 'paragraphIndex', 'startOffset', 'endOffset', 'entityIds',
        'timelineId', 'storyOrder', 'chapterNumber',
      ],
      tokenize,
      processTerm: term => term.toLowerCase(),
      searchOptions: { prefix: true, fuzzy: 0.15, boost: { chapterTitle: 1.4 } },
    }),
    documents: new Map(),
    chapterDocumentIds: new Map(),
    versionIds: new Set(),
    chapterVersions: new Map(),
  };
}

function latestVersions(versions: DocumentVersion[]): Map<string, DocumentVersion> {
  const latest = new Map<string, DocumentVersion>();
  for (const version of versions) {
    const previous = latest.get(version.chapterId);
    if (!previous || version.revision > previous.revision) latest.set(version.chapterId, version);
  }
  return latest;
}

export class RetrievalService {
  private readonly indexes = new Map<ID, ProjectIndex>();
  private readonly builds = new Map<ID, Promise<ProjectIndex>>();

  async ensureProjectIndex(projectId: ID): Promise<ProjectIndex> {
    const existing = this.indexes.get(projectId);
    if (existing) return existing;
    const activeBuild = this.builds.get(projectId);
    if (activeBuild) return activeBuild;
    const build = this.buildProjectIndex(projectId).finally(() => this.builds.delete(projectId));
    this.builds.set(projectId, build);
    return build;
  }

  private async buildProjectIndex(projectId: ID): Promise<ProjectIndex> {
    const project = await db.projects.get(projectId);
    if (!project) throw new Error('无法为不存在的作品建立检索索引');
    const state = createIndex(project.lang);
    const [chapters, versions, entities, scenes] = await Promise.all([
      db.chapters.where('projectId').equals(projectId).toArray(),
      db.documentVersions.where('projectId').equals(projectId).toArray(),
      db.entities.where('projectId').equals(projectId).toArray(),
      db.scenes.where('projectId').equals(projectId).toArray(),
    ]);
    const scenesById = new Map(scenes.map(scene => [scene.id, scene]));
    const byId = new Map(versions.map(version => [version.id, version]));
    const latest = latestVersions(versions);
    for (const chapter of chapters) {
      const version = chapter.currentVersionId ? byId.get(chapter.currentVersionId) : latest.get(chapter.id);
      const scene = version?.sceneId ? scenesById.get(version.sceneId) : undefined;
      if (version) this.addVersion(
        state,
        chapter.title,
        version,
        entities.map(entity => ({ id: entity.id, names: [entity.canonicalName, ...entity.aliases] })),
        scene?.timelineId && scene.storyOrder !== undefined ? { timelineId: scene.timelineId, storyOrder: scene.storyOrder } : undefined,
        chapter.viewNumber ?? (chapter.order + 1),
      );
    }
    this.indexes.set(projectId, state);
    return state;
  }

  private addVersion(
    state: ProjectIndex,
    chapterTitle: string,
    version: DocumentVersion,
    entities: Array<{ id: string; names: string[] }>,
    storyTime?: { timelineId: string; storyOrder: number },
    chapterNumber?: number,
  ): void {
    const ids = new Set<string>();
    const documents = splitParagraphs(version.content).map(paragraph => {
      const documentId = `${version.id}:${paragraph.index}`;
      ids.add(documentId);
      return {
        id: documentId,
        projectId: version.projectId,
        recordType: 'paragraph' as const,
        text: paragraph.text,
        chapterId: version.chapterId,
        chapterTitle,
        sceneId: version.sceneId,
        documentVersionId: version.id,
        paragraphIndex: paragraph.index,
        startOffset: paragraph.start,
        endOffset: paragraph.end,
        entityIds: entities.filter(entity => entity.names.some(name => name && paragraph.text.includes(name))).map(entity => entity.id),
        timelineId: storyTime?.timelineId,
        storyOrder: storyTime?.storyOrder,
        chapterNumber,
      };
    });
    if (documents.length) state.index.addAll(documents);
    for (const document of documents) state.documents.set(document.id, document);
    state.chapterDocumentIds.set(version.chapterId, ids);
    state.versionIds.add(version.id);
    state.chapterVersions.set(version.chapterId, version.id);
  }

  async refreshChapter(projectId: ID, chapterId: ID, versionId?: ID): Promise<void> {
    const state = await this.ensureProjectIndex(projectId);
    const oldVersionId = state.chapterVersions.get(chapterId);
    if (oldVersionId) state.versionIds.delete(oldVersionId);
    const previousIds = state.chapterDocumentIds.get(chapterId) ?? new Set();
    for (const documentId of previousIds) {
      state.index.discard(documentId);
      const previous = state.documents.get(documentId);
      if (previous) state.versionIds.delete(previous.documentVersionId);
      state.documents.delete(documentId);
    }
    state.chapterDocumentIds.delete(chapterId);
    const [chapter, entities] = await Promise.all([
      db.chapters.get(chapterId),
      db.entities.where('projectId').equals(projectId).toArray(),
    ]);
    if (!chapter || chapter.projectId !== projectId) return;
    let version = versionId ? await db.documentVersions.get(versionId) : undefined;
    if (!version && chapter.currentVersionId) version = await db.documentVersions.get(chapter.currentVersionId);
    if (!version) {
      const versions = await db.documentVersions.where('chapterId').equals(chapterId).toArray();
      version = versions.sort((left, right) => right.revision - left.revision)[0];
    }
    if (!version || version.projectId !== projectId || version.chapterId !== chapterId) return;
    const scene = version.sceneId ? await db.scenes.get(version.sceneId) : undefined;
    this.addVersion(
      state,
      chapter.title,
      version,
      entities.map(entity => ({ id: entity.id, names: [entity.canonicalName, ...entity.aliases] })),
      scene?.projectId === projectId && scene.timelineId && scene.storyOrder !== undefined
        ? { timelineId: scene.timelineId, storyOrder: scene.storyOrder }
        : undefined,
      chapter.viewNumber ?? (chapter.order + 1),
    );
  }

  async searchExcerpts(request: ExcerptSearchRequest): Promise<ScoredExcerpt[]> {
    const state = await this.ensureProjectIndex(request.projectId);
    const chapters = await db.chapters.where('projectId').equals(request.projectId).toArray();
    const liveChapterIds = new Set(chapters.map(chapter => chapter.id));
    for (const indexedChapterId of [...state.chapterDocumentIds.keys()]) {
      if (!liveChapterIds.has(indexedChapterId)) await this.removeChapter(state, indexedChapterId);
    }
    for (const chapter of chapters) {
      if (chapter.currentVersionId && state.chapterVersions.get(chapter.id) !== chapter.currentVersionId) {
        await this.refreshChapter(request.projectId, chapter.id, chapter.currentVersionId);
      }
    }
    const raw = state.index.search(request.query).filter(result => result.projectId === request.projectId);
    const highestKeywordScore = raw[0]?.score || 1;
    const requestedEntities = new Set(request.entityIds ?? []);
    const scored: ScoredExcerpt[] = [];
    for (const result of raw) {
      const document = state.documents.get(String(result.id));
      if (!document || document.projectId !== request.projectId) continue;
      if (request.strictStoryTimeCutoff) {
        if (
          request.storyTime
          && document.timelineId === request.storyTime.timelineId
          && document.storyOrder !== undefined
          && document.storyOrder > request.storyTime.order
        ) {
          continue;
        }
        if (
          request.cutoffChapterNumber !== undefined
          && document.chapterNumber !== undefined
          && document.chapterNumber > request.cutoffChapterNumber
        ) {
          continue;
        }
      }
      const entityOverlap = requestedEntities.size
        ? document.entityIds.filter(entityId => requestedEntities.has(entityId)).length / requestedEntities.size
        : 0;
      const scoring = {
        keywordRelevance: Math.min(1, result.score / highestKeywordScore),
        entityOverlap,
        storyTimeRelevance: request.storyTime
          ? document.timelineId === request.storyTime.timelineId && document.storyOrder !== undefined
            ? 1 / (1 + Math.abs(document.storyOrder - request.storyTime.order))
            : 0.5
          : 0.5,
        importance: 0.5,
        statusReliability: 1,
      };
      const score = 0.30 * scoring.keywordRelevance
        + 0.25 * scoring.entityOverlap
        + 0.20 * scoring.storyTimeRelevance
        + 0.15 * scoring.importance
        + 0.10 * scoring.statusReliability;
      scored.push({
        id: document.id,
        score,
        scoring,
        text: document.text,
        chapterId: document.chapterId,
        chapterTitle: document.chapterTitle,
        sceneId: document.sceneId,
        documentVersionId: document.documentVersionId,
        paragraphIndex: document.paragraphIndex,
        startOffset: document.startOffset,
        endOffset: document.endOffset,
      });
    }
    return scored.sort((left, right) => right.score - left.score).slice(0, request.limit ?? 12);
  }

  async getSourceExcerpt(sourceId: ID): Promise<SourceExcerpt | undefined> {
    const source = await db.memorySources.get(sourceId);
    if (!source) return undefined;
    return this.getExcerpt(source.projectId, source.anchor);
  }

  async getExcerpt(projectId: ID, anchor: SourceAnchor): Promise<SourceExcerpt | undefined> {
    const [version, chapter] = await Promise.all([
      db.documentVersions.get(anchor.documentVersionId),
      db.chapters.get(anchor.chapterId),
    ]);
    if (!version || version.projectId !== projectId || (chapter && chapter.projectId !== projectId)) return undefined;
    if (version.content.slice(anchor.startOffset, anchor.endOffset) !== anchor.quote) return undefined;
    if (await sha256(anchor.quote) !== anchor.quoteHash.toLowerCase()) return undefined;
    if (await sha256(version.content) !== version.contentHash.toLowerCase()) return undefined;
    return {
      text: anchor.quote,
      chapterId: anchor.chapterId,
      chapterTitle: chapter?.title ?? `已删除章节 (${version.chapterId})`,
      sceneId: anchor.sceneId,
      documentVersionId: anchor.documentVersionId,
      paragraphIndex: anchor.paragraphIndex,
      startOffset: anchor.startOffset,
      endOffset: anchor.endOffset,
    };
  }

  getIndexedVersionIds(projectId: ID): string[] {
    return [...(this.indexes.get(projectId)?.versionIds ?? [])];
  }

  private async removeChapter(state: ProjectIndex, chapterId: ID): Promise<void> {
    const ids = state.chapterDocumentIds.get(chapterId) ?? new Set();
    for (const documentId of ids) {
      state.index.discard(documentId);
      state.documents.delete(documentId);
    }
    const versionId = state.chapterVersions.get(chapterId);
    if (versionId) state.versionIds.delete(versionId);
    state.chapterDocumentIds.delete(chapterId);
    state.chapterVersions.delete(chapterId);
  }

  invalidateProject(projectId: ID): void {
    this.indexes.delete(projectId);
    this.builds.delete(projectId);
  }
}

export const retrievalService = new RetrievalService();
