import type { Project } from '../types';
import { db } from '../database/db';
import { projectService } from './project-service';
import { candidateService } from './candidate-service';
import type { ProjectSession } from '../store/ProjectStoreContext';
import { consumeGenerationResults } from '../llm';

export async function createProjectSnapshotCandidate(
  session: ProjectSession,
  project: Project,
  taskType: string,
  targetId?: string,
  existingCandidateId?: string,
): Promise<string> {
  await session.saveNow();
  const telemetry = consumeGenerationResults();
  if (existingCandidateId) {
    return (await candidateService.updateProjectSnapshot(existingCandidateId, project, telemetry)).id;
  }
  const baseProjectHash = await projectService.getAggregateHash(project.id);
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

export async function createChapterContentCandidate(
  session: ProjectSession,
  projectId: string,
  chapterId: string,
  taskType: string,
  content: string,
  generatedText?: string,
  sectionSceneId?: string,
): Promise<string> {
  await session.saveNow();
  const telemetry = consumeGenerationResults();
  const chapter = await db.chapters.get(chapterId);
  if (!chapter || chapter.projectId !== projectId) throw new Error('目标章节不存在或属于其他作品');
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
  targetId?: string,
): Promise<string> {
  await session.saveNow();
  const candidate = await candidateService.create({ projectId, taskType, targetType: 'memory', targetId, payload, ...consumeGenerationResults() });
  return candidate.id;
}
