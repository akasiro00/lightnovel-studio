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
export function dismissTask(id: string, time: number) {
  const tasks = recentTasks(id).filter(task => task.time !== time);
  try { localStorage.setItem(key(id), JSON.stringify(tasks)); }
  catch { /* Dismissing history must not affect the saved candidate. */ }
  return tasks;
}
export function clearSettledTasks(id: string) {
  const tasks = recentTasks(id).filter(task => task.status === 'running');
  try {
    if (tasks.length) localStorage.setItem(key(id), JSON.stringify(tasks));
    else localStorage.removeItem(key(id));
  } catch { /* Clearing history must not affect saved candidates. */ }
  return tasks;
}
export function failureReason(error: unknown) {
  const message = error instanceof Error ? error.message.split('（原始片段：', 1)[0] : '';
  const name = error instanceof Error ? error.name : '';
  if (name === 'AbortError' || /取消|停止/.test(message)) return '已取消';
  const gateway = /\bHTTP\s+(408|504|524)\b/i.exec(message);
  if (gateway) return `上游网关超时（HTTP ${gateway[1]}）`;
  if (/\bHTTP\s+(401|403)\b/i.test(message)) return '模型配置或授权异常';
  if (/等待模型响应超时（已?超过\s*10\s*分钟）/.test(message)) {
    return message.includes('上游接口等待') ? '本地代理等待上游响应超时（10 分钟）' : '客户端等待模型响应超时（10 分钟）';
  }
  if (name === 'TimeoutError' || /超时|timeout|timed out/i.test(message)) return '请求超时';
  if (/abort/i.test(message)) return '已取消';
  if (/流式连接.*(断开|中断)/.test(message)) return '流式连接中断';
  if (/流式(请求|生成)失败/.test(message)) return '流式生成失败';
  if (message.includes('无法连接本地代理')) return '无法连接本地代理';
  if (message.includes('无法连接上游接口')) return '无法连接上游接口';
  if (message.includes('无法连接 AI 接口')) return '无法连接 AI 接口';
  if (/过期|变化|复核/.test(message)) return '稿件或规划需要复核';
  if (/网络|fetch|network|连接失败/i.test(message)) return '网络连接失败';
  if (/配置|密钥|API Key|\b(401|403)\b/i.test(message)) return '模型配置或授权异常';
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
