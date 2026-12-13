import type { Project, SaveStatus, View, Volume } from '../types';
import { allowsCollaboration } from '../services/collaboration';
import { getWebRollingCount, getWritingMode, unitLabels } from './writing-mode';

export function isBackgroundView(view: View) {
  return view === 'reference' || view === 'publish';
}

export function hasSerialOrder(project: Project) {
  const order = new Map(project.volumes.map((v, i) => [v.id, i]));
  if (order.size !== project.volumes.length || project.volumes.some((v, i) => v.number !== i + 1)) return false;
  const seen = new Set<string>();
  let previous = -1;
  return project.chapters.every((chapter, index) => {
    const arc = order.get(chapter.volumeId);
    if (arc === undefined || arc < previous || chapter.number !== index + 1 || seen.has(chapter.id)) return false;
    seen.add(chapter.id);
    previous = arc;
    return true;
  });
}

export function getRollingRange(project: Project, volume: Volume, requested = getWebRollingCount(project)) {
  const existing = project.chapters.filter(c => c.volumeId === volume.id).length;
  const count = Number.isInteger(requested) ? Math.max(0, Math.min(20, requested, 500 - existing)) : 0;
  const start = project.chapters.length + 1;
  return { start, end: start + count - 1, count, existing, limited: requested > count };
}

export type PendingEpisode = { id?: string; projectId: string; targetId?: string; taskType: string };

function pendingAction(project: Project, pending: PendingEpisode[], volume: Volume, next?: Project['chapters'][number]) {
  const find = (id: string, task: string) => pending.find(c => c.projectId === project.id && c.targetId === id && c.taskType === task);
  const draft = next && !next.content.trim() && find(next.id, 'chapter_draft');
  if (draft) return { kind: 'review', task: 'draft', candidateId: draft.id, text: '查看待审正文' } as const;
  const plan = find(volume.id, 'web_episode_outlines');
  if (plan) return { kind: 'review', task: 'outlines', candidateId: plan.id, volume, text: '查看待审话纲' } as const;
}

export function deriveNextStep({ project, chapterId, saveStatus, pending = [] }: {
  project: Project; chapterId: string; saveStatus?: SaveStatus; pending?: PendingEpisode[];
}) {
  if (getWritingMode(project) !== 'web') return { kind: 'none' } as const;
  if (saveStatus === 'error') return { kind: 'retry' } as const;
  if (saveStatus === 'saving' || saveStatus === 'dirty') return { kind: 'wait' } as const;
  const index = project.chapters.findIndex(c => c.id === chapterId);
  if (index < 0 || !hasSerialOrder(project)) return { kind: 'invalid' } as const;
  const current = project.chapters[index];
  if (!current.content.trim()) return { kind: 'none' } as const;

  const next = project.chapters[index + 1] ?? project.chapters.find(c => !c.content.trim());
  const volume = next ? project.volumes.find(v => v.id === next.volumeId) : project.volumes[project.volumes.length - 1];
  if (!volume) return { kind: 'invalid' } as const;
  const review = pendingAction(project, pending, volume, next);
  if (review) return review;
  if (next?.content.trim()) return { kind: 'open', chapter: next } as const;

  const range = getRollingRange(project, volume);
  const manual = next ? { chapter: next } : range.count ? { volume } : undefined;
  const repair = (step: 'story' | 'volumes' | 'plot' | 'full') => ({ kind: 'repair', step: step === 'full' ? 'volumes' : step, full: step === 'full', manual } as const);
  if (!next && !range.count) return repair('full');
  if (!project.storyOutline.trim()) return repair('story');
  if (volume.outlineStale || !volume.outline.trim()) return repair('volumes');
  if (next ? next.outlineStale || !next.summary.trim() : project.chapters.some(c => c.volumeId === volume.id && c.outlineStale)) return repair('plot');
  if (next) return { kind: 'open', chapter: next } as const;
  if (!allowsCollaboration(project, 'plan')) return { kind: 'manual', volume } as const;
  return { kind: 'roll', volume, ...range, early: current.status !== 'complete' } as const;
}

export function workshopAction(project: Project, pending: PendingEpisode[] = [], requested?: number) {
  const mode = getWritingMode(project);
  const labels = unitLabels(mode);
  const repair = (step: 'concept' | 'story' | 'volumes' | 'plot', text: string) => ({ kind: 'repair', step, text } as const);
  if (mode === 'web' && !hasSerialOrder(project)) return repair('plot', '请核对篇序和话号');
  const next = project.chapters.find(c => !c.content.trim());
  const volume = next ? project.volumes.find(v => v.id === next.volumeId) : project.volumes[project.volumes.length - 1];
  const review = mode === 'web' && volume && pendingAction(project, pending, volume, next);
  if (review) return review;
  if (!project.storyOutline.trim()) return repair('concept', `补全${labels.storyTitle}与规划`);
  if (!volume?.outline.trim() || project.volumes.some(v => v.outlineStale)) return repair('volumes', `补全或复核${labels.volumeOutline}`);
  if (project.chapters.some(c => c.outlineStale) || (next && !next.summary.trim())) return repair('plot', `补全或复核${labels.chapterOutline}`);
  if (next) {
    if (!allowsCollaboration(project, 'draft')) {
      return { kind: 'draft', chapter: next, text: `打开第 ${next.number} ${labels.chapter}手写`, manualOnly: true } as const;
    }
    return { kind: 'draft', chapter: next, text: `AI 生成第 ${next.number} ${labels.chapter}正文` } as const;
  }
  if (mode !== 'web') {
    if (project.volumes.some(v => project.chapters.filter(c => c.volumeId === v.id).length < v.targetChapterCount)) return repair('concept', '继续补全全书规划');
    return { kind: 'done', text: '推敲已写正文' } as const;
  }
  const { count, start, end } = getRollingRange(project, volume, requested);
  if (!count) return repair('volumes', '本篇已满 500 话，开启下一篇');
  if (!allowsCollaboration(project, 'plan')) return repair('plot', '编辑陪写模式下请手动添加下一话');
  return { kind: 'roll', volume, count, start, end, text: `规划第 ${start}${count === 1 ? '' : `～${end}`} 话` } as const;
}
