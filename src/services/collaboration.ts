import type { CollaborationMode, Project } from '../types';

export type CollaborationIntent = 'review' | 'plan' | 'draft' | 'batch' | 'memory' | 'autoMemory';

export function candidateCollaborationIntent(candidate: { targetType: string; taskType: string; payload?: unknown }): CollaborationIntent {
  if (candidate.targetType === 'chapter') return candidate.taskType === 'jp_original_review' ? 'review' : 'draft';
  if (candidate.targetType === 'outline') {
    return candidate.taskType === 'one_click_planning' || candidate.taskType === 'chapter_outlines' ? 'batch' : 'plan';
  }
  if (candidate.targetType === 'scene') return 'plan';
  if (candidate.targetType === 'memory') {
    const payload = candidate.payload;
    return payload && typeof payload === 'object' && Array.isArray((payload as { proposals?: unknown }).proposals)
      ? 'memory' : 'review';
  }
  return 'review';
}
type Settings = Pick<Project, 'collaborationMode'>;
type CollaborationProject = Settings | { planning: Settings };

export const collaborationLabels: Record<CollaborationMode, string> = {
  editor: '编辑陪写', coauthor: '人机共创', smart: '智能创作',
};

export function collaborationMode(project: CollaborationProject): CollaborationMode {
  const mode = ('planning' in project ? project.planning : project).collaborationMode;
  // Legacy books already allowed explicit batches. No mode opts into paid work.
  return mode === undefined ? 'smart' : mode;
}

export function allowsCollaboration(project: CollaborationProject, intent: CollaborationIntent): boolean {
  const mode = collaborationMode(project);
  switch (intent) {
    case 'review': return true;
    case 'batch': return mode === 'smart';
    case 'plan': case 'draft': case 'memory': case 'autoMemory':
      return mode === 'smart' || mode === 'coauthor';
    default: return false;
  }
}

export function assertCollaboration(project: CollaborationProject, intent: CollaborationIntent): void {
  if (allowsCollaboration(project, intent)) return;
  const label = collaborationLabels[collaborationMode(project)];
  throw new Error(`当前为「${label}」，${intent === 'batch' ? '批量生成需要「智能创作」。' : '仅支持提问、校对和反馈，请手动整理或调整协作方式。'}`);
}

// A single job can issue several requests, including through legacy helpers.
interface SignalAuthorization { intent: CollaborationIntent; projectId: string; collaborationMode?: CollaborationMode }
const jobIntents = new WeakMap<AbortSignal, SignalAuthorization>();
export function markCollaborationIntent(signal: AbortSignal, intent: CollaborationIntent, project: { id: string; collaborationMode?: CollaborationMode }) {
  jobIntents.set(signal, { intent, projectId: project.id, collaborationMode: project.collaborationMode });
}
export function refreshCollaborationAuthorization(signal: AbortSignal | undefined, project: { id: string; collaborationMode?: CollaborationMode }) {
  if (!signal) return;
  const authorization = jobIntents.get(signal);
  if (authorization?.projectId === project.id) authorization.collaborationMode = project.collaborationMode;
}
export function assertSignalCollaboration(signal?: AbortSignal) {
  if (!signal) return;
  const authorization = jobIntents.get(signal);
  if (authorization) assertCollaboration({ collaborationMode: authorization.collaborationMode }, authorization.intent);
}
export function collaborationJobIntent(signal?: AbortSignal) {
  return signal && jobIntents.get(signal)?.intent;
}
