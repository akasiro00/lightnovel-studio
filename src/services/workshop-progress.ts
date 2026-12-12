import { db } from '../database/db';
import type { Project } from '../types';
import type { ProjectSnapshotPayload } from './candidate-service';
import { z } from 'zod';

const progress = z.object({
  kind: z.enum(['plan', 'write']), stage: z.string(), candidate: z.string().optional(),
  chapters: z.array(z.string()).optional(), completed: z.record(z.string(), z.string()).optional(),
  status: z.enum(['running', 'paused', 'done']), reason: z.string().optional(), time: z.number(),
});
export type Progress = z.infer<typeof progress>;
const key = (projectId: string) => `ln:workshop:${projectId}`;
export function recentTasks(id: string): Progress[] {
  try { return progress.array().parse(JSON.parse(localStorage.getItem(key(id)) ?? '[]')); }
  catch { return []; }
}
export function logTask(id: string, task: Progress) {
  const tasks = [task, ...recentTasks(id).filter(t => t.time !== task.time)].slice(0, 8);
  try { localStorage.setItem(key(id), JSON.stringify(tasks)); }
  catch { /* The candidate remains in IndexedDB even if the task journal is full. */ }
  return tasks;
}
export function failureReason(error: unknown) {
  const message = error instanceof Error ? error.message : '';
  if (/取消|停止|abort/i.test(message)) return '已取消';
  if (/过期|变化|复核/.test(message)) return '稿件或规划需要复核';
  if (/网络|fetch|超时|timeout/i.test(message)) return '网络异常或超时';
  if (/配置|密钥|401|403/.test(message)) return '模型配置或授权异常';
  if (/保存|储存|存储/.test(message)) return '保存失败';
  return '生成未完成，请检查模型输出或前置规划';
}
export async function resumePlan(id: string, candidateId: string, hash: string): Promise<Project> {
  const c = await db.aiCandidates.get(candidateId);
  const snapshot = c?.payload as ProjectSnapshotPayload | undefined;
  if (!c || c.projectId !== id || c.taskType !== 'one_click_planning' || c.targetType !== 'outline' || c.status !== 'pending'
    || c.baseProjectHash !== hash || snapshot?.kind !== 'project_snapshot' || snapshot.project.id !== id) {
    throw new Error('断点已变化或已处理，请从当前作品重新补全');
  }
  return snapshot.project;
}
export async function resumeChapter(projectId: string, chapterId: string, candidateId: string) {
  const [c, chapter] = await Promise.all([db.aiCandidates.get(candidateId), db.chapters.get(chapterId)]);
  const text = (c?.payload as { content?: string } | undefined)?.content;
  if (c?.projectId !== projectId || chapter?.projectId !== projectId || c.targetId !== chapterId || c.status !== 'pending'
    || c.taskType !== 'chapter_draft' || c.targetType !== 'chapter' || c.baseVersionId !== chapter.currentVersionId
    || c.baseContentHash !== chapter.contentHash || typeof text !== 'string' || !text.trim()) throw new Error('正文断点已变化，请复核候选后再继续');
  return text;
}
