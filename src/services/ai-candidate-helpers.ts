import type { Project } from '../types';
import type { ChapterRecord } from '../v2-types';
import { db } from '../database/db';
import { candidateService } from './candidate-service';
import type { ProjectSession } from '../store/ProjectStoreContext';
import { consumeGenerationResults } from '../llm';

type WritingBase = Pick<ChapterRecord, 'id' | 'projectId' | 'currentVersionId' | 'contentHash'>;

export async function captureWritingBase(projectId: string, chapter: Pick<ChapterRecord, 'id' | 'content'>): Promise<WritingBase> {
  const saved = await db.chapters.get(chapter.id);
  if (!saved || saved.projectId !== projectId) throw new Error('目标章节不存在或属于其他作品');
  if (saved.content !== chapter.content) throw new Error('正文已变化，请重新载入后再生成');
  return { id: saved.id, projectId, currentVersionId: saved.currentVersionId, contentHash: saved.contentHash };
}

export async function checkWritingBase(base: WritingBase): Promise<void> {
  const saved = await db.chapters.get(base.id);
  if (!saved || saved.projectId !== base.projectId || saved.contentHash !== base.contentHash || saved.currentVersionId !== base.currentVersionId) {
    throw new Error('正文或版本已变化，请重新载入后再生成');
  }
}

export async function capturePlanningBase(session: ProjectSession, project: Project) {
  await session.saveNow();
  return readPlanningBase(session, project);
}

export async function readPlanningBase(session: ProjectSession, project: Project) {
  const row = await db.projects.get(project.id);
  if (!row || session.getCurrent()?.id !== project.id || row.title !== project.title || row.summary !== project.summary
    || row.planning.storyOutline !== project.storyOutline || row.lang !== project.lang || !row.aggregateHash
    || row.planning.targetLength !== project.targetLength || row.planning.writingMode !== project.writingMode
    || row.planning.chapterTargetLength !== project.chapterTargetLength
    || row.planning.webSerial?.episodeTargetLength !== project.webSerial?.episodeTargetLength
    || row.planning.webSerial?.rollingCount !== project.webSerial?.rollingCount
    || row.planning.webSerial?.finaleUnlocked !== project.webSerial?.finaleUnlocked) {
    throw new Error('作品内容已变化，请重新载入再规划');
  }
  return row.aggregateHash;
}

export async function savePlanningCandidate(session: ProjectSession, project: Project, task: string,
  expectedHash: string, existingCandidateId?: string, targetId = project.id) {
  return session.runExclusive(async () => {
    if (session.getCurrent()?.id !== project.id) throw new Error('当前作品已切换，已停止保存规划');
    const id = await createProjectSnapshotCandidate(session, project, task, targetId, existingCandidateId, expectedHash);
    await session.reload();
    return id;
  });
}

async function createProjectSnapshotCandidate(
  session: ProjectSession,
  project: Project,
  taskType: string,
  targetId: string,
  existingCandidateId: string | undefined,
  expectedHash: string,
): Promise<string> {
  await session.saveNow();
  const telemetry = consumeGenerationResults();
  if (existingCandidateId) {
    return (await candidateService.updateProjectSnapshot(existingCandidateId, project, telemetry)).id;
  }
  const baseProjectHash = expectedHash;
  if (!baseProjectHash) throw new Error('作品尚未保存，不能创建 AI 候选');
  const candidate = await candidateService.create({
    projectId: project.id,
    taskType,
    targetType: 'outline',
    targetId,
    baseProjectHash,
    payload: { kind: 'project_snapshot', project },
    ...telemetry,
  });
  return candidate.id;
}

export function saveDraftCandidate(session: ProjectSession, base: WritingBase, task: string, content: string, generated: string, sceneId?: string) {
  return session.runExclusive(async () => {
    if (session.getCurrent()?.id !== base.projectId) throw new Error('当前作品已切换');
    const id = await createChapterContentCandidate(session, base.projectId, base.id, task, content, generated, sceneId, base);
    await session.reload();
    return id;
  });
}

export async function createChapterContentCandidate(
  session: ProjectSession,
  projectId: string,
  chapterId: string,
  taskType: string,
  content: string,
  generatedText?: string,
  sectionSceneId?: string,
  base?: WritingBase,
  rewriteRange?: { start: number; end: number },
): Promise<string> {
  await session.saveNow();
  const telemetry = consumeGenerationResults();
  const chapter = base ?? await db.chapters.get(chapterId);
  if (!chapter || chapter.id !== chapterId || chapter.projectId !== projectId) throw new Error('目标章节不存在或属于其他作品');
  if (base) await checkWritingBase(base);
  const candidate = await candidateService.create({
    projectId,
    taskType,
    targetType: 'chapter',
    targetId: chapterId,
    baseVersionId: chapter.currentVersionId,
    baseContentHash: chapter.contentHash,
    payload: {
      content,
      ...(generatedText === undefined ? {} : { generatedText }),
      ...(sectionSceneId ? { sectionSceneId } : {}),
      ...(rewriteRange ? { rewriteRange } : {}),
    },
    ...telemetry,
  });
  return candidate.id;
}

export async function createAnalysisCandidate(
  session: ProjectSession,
  projectId: string,
  taskType: string,
  payload: Record<string, unknown>,
  targetId: string | undefined,
  baseProjectHash: string,
): Promise<string> {
  if (session.getCurrent()?.id !== projectId || (await db.projects.get(projectId))?.aggregateHash !== baseProjectHash) throw new Error('审校期间作品已变化');
  const candidate = await candidateService.create({ projectId, taskType, targetType: 'memory', targetId, payload, baseProjectHash, ...consumeGenerationResults() });
  return candidate.id;
}
