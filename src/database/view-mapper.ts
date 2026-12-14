import Dexie from 'dexie';
import type { Character, Chapter, Project, Scene, Volume } from '../types';
import type {
  ChapterRecord,
  CharacterEntityRecord,
  ProjectRecord,
  SceneRecord,
  VolumeRecord,
} from '../v2-types';
import { countWords, hashProjectView, sha256 } from './hash';

export interface AggregateRows {
  project: ProjectRecord;
  volumes: VolumeRecord[];
  chapters: ChapterRecord[];
  scenes: SceneRecord[];
  entities: CharacterEntityRecord[];
}

function timestamp(value: string | undefined, fallback: number): number {
  const parsed = value ? Date.parse(value) : NaN;
  return Number.isFinite(parsed) ? parsed : fallback;
}

function characterProfile(character: Character): CharacterEntityRecord['profile'] {
  const { id: _id, createdAt: _createdAt, ...profile } = character;
  return structuredClone(profile);
}

async function nativeDigest(value: string): Promise<string> {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
}

export async function projectViewToRows(project: Project, now = Date.now()): Promise<AggregateRows> {
  // Awaiting Web Crypto inside an IndexedDB transaction can close it prematurely.
  const digest = !Dexie.currentTransaction && globalThis.crypto?.subtle ? nativeDigest : sha256;
  const createdAt = timestamp(project.createdAt, now);
  const updatedAt = timestamp(project.updatedAt, now);
  const chapterOrder = new Map<string, number>();
  const scenes: SceneRecord[] = [];

  const volumes = project.volumes.map((volume, order): VolumeRecord => ({
    id: volume.id,
    projectId: project.id,
    order,
    viewNumber: volume.number,
    title: volume.title,
    outline: volume.outline,
    outlineStale: volume.outlineStale ?? false,
    targetChapterCount: volume.targetChapterCount,
    createdAt,
    updatedAt,
  }));

  const chapterHashes = await Promise.all(project.chapters.map(chapter => digest(chapter.content)));
  const chapters = project.chapters.map((chapter, index): ChapterRecord => {
    const order = chapterOrder.get(chapter.volumeId) ?? 0;
    chapterOrder.set(chapter.volumeId, order + 1);
    chapter.scenes.forEach((scene, sceneOrder) => {
      const extra = scene as Scene & Partial<SceneRecord>;
      scenes.push({
        id: scene.id,
        projectId: project.id,
        chapterId: chapter.id,
        order: sceneOrder,
        title: scene.title,
        location: scene.location,
        time: scene.time,
        pov: scene.pov,
        characters: scene.characters,
        events: scene.events,
        emotion: scene.emotion,
        keyDialogue: scene.keyDialogue,
        foreshadowing: scene.foreshadowing,
        objective: extra.objective,
        conflict: extra.conflict,
        turn: extra.turn,
        outcome: extra.outcome,
        povEntityId: extra.povEntityId,
        participantEntityIds: extra.participantEntityIds,
        locationEntityId: extra.locationEntityId,
        timelineId: extra.timelineId,
        storyOrder: extra.storyOrder,
        ...(extra.targetLength === undefined ? {} : { targetLength: extra.targetLength }),
        ...(extra.drafted === undefined ? {} : { drafted: extra.drafted }),
        createdAt: timestamp((scene as Scene & { createdAt?: string }).createdAt, createdAt),
        updatedAt,
      });
    });
    const extra = chapter as Chapter & Partial<ChapterRecord>;
    return {
      id: chapter.id,
      projectId: project.id,
      volumeId: chapter.volumeId,
      order,
      viewNumber: chapter.number,
      title: chapter.title,
      summary: chapter.summary,
      outlineStale: chapter.outlineStale ?? false,
      content: chapter.content,
      contentHash: chapterHashes[index],
      wordCount: countWords(chapter.content),
      status: extra.status ?? (chapter.content ? 'draft' : 'planned'),
      currentVersionId: extra.currentVersionId,
      createdAt: timestamp(chapter.createdAt, createdAt),
      updatedAt,
    };
  });

  const entities = project.characters.map((character): CharacterEntityRecord => ({
    id: character.id,
    projectId: project.id,
    type: 'character',
    canonicalName: character.name,
    aliases: [],
    profile: characterProfile(character),
    createdAt: timestamp(character.createdAt, createdAt),
    updatedAt,
  }));

  const wordCount = chapters.reduce((sum, chapter) => sum + chapter.wordCount, 0);
  return {
    project: {
      id: project.id,
      schemaVersion: 4,
      title: project.title,
      genre: project.genre,
      lang: project.lang,
      summary: project.summary,
      planning: {
        storyOutline: project.storyOutline,
        theme: project.theme,
        emotionCurve: project.emotionCurve,
        foreshadowing: project.foreshadowing,
        targetLength: project.targetLength,
        targetChapterCount: project.targetChapterCount,
        ...(project.writingMode === undefined ? {} : { writingMode: project.writingMode }),
        ...(project.collaborationMode === undefined ? {} : { collaborationMode: project.collaborationMode }),
        ...(project.chapterTargetLength === undefined ? {} : { chapterTargetLength: project.chapterTargetLength }),
        ...(project.webSerial === undefined ? {} : { webSerial: structuredClone(project.webSerial) }),
        ...(project.glossary ? { glossary: structuredClone(project.glossary) } : {}),
        ...(project.writingSamples ? { writingSamples: structuredClone(project.writingSamples) } : {}),
        ...(project.subversionOps ? { subversionOps: [...project.subversionOps] } : {}),
        ...(project.customSubversionOps ? { customSubversionOps: [...project.customSubversionOps] } : {}),
      },
      world: structuredClone(project.world),
      metadata: {},
      statistics: {
        volumeCount: volumes.length,
        chapterCount: chapters.length,
        sceneCount: scenes.length,
        characterCount: entities.length,
        wordCount,
        completedChapterCount: chapters.filter(chapter => chapter.status === 'complete').length,
      },
      aggregateHash: await hashProjectView(project, digest),
      createdAt,
      updatedAt,
    },
    volumes,
    chapters,
    scenes,
    entities,
  };
}

export function rowsToProjectView(rows: AggregateRows): Project {
  const volumes = [...rows.volumes]
    .sort((a, b) => a.order - b.order)
    .map((volume): Volume => ({
      id: volume.id,
      number: volume.viewNumber ?? volume.order + 1,
      title: volume.title,
      outline: volume.outline,
      outlineStale: volume.outlineStale,
      targetChapterCount: volume.targetChapterCount,
    }));

  const scenesByChapter = new Map<string, SceneRecord[]>();
  for (const scene of rows.scenes) {
    const list = scenesByChapter.get(scene.chapterId) ?? [];
    list.push(scene);
    scenesByChapter.set(scene.chapterId, list);
  }

  const volumeOrder = new Map(volumes.map((volume, index) => [volume.id, index]));
  const chapters = [...rows.chapters]
    .sort((a, b) => (volumeOrder.get(a.volumeId) ?? 0) - (volumeOrder.get(b.volumeId) ?? 0)
      || a.order - b.order)
    .map((chapter): Chapter => {
      const mappedScenes = (scenesByChapter.get(chapter.id) ?? [])
        .sort((a, b) => a.order - b.order)
        .map((scene): Scene => ({
          id: scene.id,
          title: scene.title,
          location: scene.location,
          time: scene.time,
          pov: scene.pov,
          characters: scene.characters,
          events: scene.events,
          emotion: scene.emotion,
          keyDialogue: scene.keyDialogue,
          foreshadowing: scene.foreshadowing,
          ...(scene.objective === undefined ? {} : { objective: scene.objective }),
          ...(scene.conflict === undefined ? {} : { conflict: scene.conflict }),
          ...(scene.turn === undefined ? {} : { turn: scene.turn }),
          ...(scene.outcome === undefined ? {} : { outcome: scene.outcome }),
          ...(scene.povEntityId === undefined ? {} : { povEntityId: scene.povEntityId }),
          ...(scene.participantEntityIds === undefined ? {} : { participantEntityIds: scene.participantEntityIds }),
          ...(scene.locationEntityId === undefined ? {} : { locationEntityId: scene.locationEntityId }),
          ...(scene.timelineId === undefined ? {} : { timelineId: scene.timelineId }),
          ...(scene.storyOrder === undefined ? {} : { storyOrder: scene.storyOrder }),
          ...(scene.targetLength === undefined ? {} : { targetLength: scene.targetLength }),
          ...(scene.drafted === undefined ? {} : { drafted: scene.drafted }),
        } as Scene));
      return {
        id: chapter.id,
        volumeId: chapter.volumeId,
        outlineStale: chapter.outlineStale,
        number: chapter.viewNumber ?? chapter.order + 1,
        title: chapter.title,
        summary: chapter.summary,
        scenes: mappedScenes,
        content: chapter.content,
        wordCount: chapter.wordCount,
        createdAt: new Date(chapter.createdAt).toISOString(),
        ...(chapter.status === undefined ? {} : { status: chapter.status }),
        ...(chapter.currentVersionId === undefined ? {} : { currentVersionId: chapter.currentVersionId }),
      } as Chapter;
    });

  const characters = rows.entities
    .filter((entity): entity is CharacterEntityRecord => entity.type === 'character' && !!entity.profile)
    .map((entity): Character => ({
      id: entity.id,
      ...(structuredClone(entity.profile)),
      name: entity.canonicalName,
      createdAt: new Date(entity.createdAt).toISOString(),
    }));

  const record = rows.project;
  return {
    id: record.id,
    title: record.title,
    genre: record.genre,
    lang: record.lang,
    theme: record.planning.theme,
    summary: record.summary,
    storyOutline: record.planning.storyOutline,
    volumes,
    emotionCurve: record.planning.emotionCurve,
    targetLength: record.planning.targetLength,
    targetChapterCount: record.planning.targetChapterCount,
    ...(record.planning.writingMode === undefined ? {} : { writingMode: record.planning.writingMode }),
    ...(record.planning.collaborationMode === undefined ? {} : { collaborationMode: record.planning.collaborationMode }),
    ...(record.planning.chapterTargetLength === undefined ? {} : { chapterTargetLength: record.planning.chapterTargetLength }),
    ...(record.planning.webSerial === undefined ? {} : { webSerial: structuredClone(record.planning.webSerial) }),
    ...(record.planning.glossary ? { glossary: structuredClone(record.planning.glossary) } : {}),
    ...(record.planning.writingSamples ? { writingSamples: structuredClone(record.planning.writingSamples) } : {}),
    ...(record.planning.subversionOps ? { subversionOps: [...record.planning.subversionOps] } : {}),
    ...(record.planning.customSubversionOps ? { customSubversionOps: [...record.planning.customSubversionOps] } : {}),
    world: structuredClone(record.world),
    characters,
    chapters,
    foreshadowing: record.planning.foreshadowing,
    createdAt: new Date(record.createdAt).toISOString(),
    updatedAt: new Date(record.updatedAt).toISOString(),
  };
}
