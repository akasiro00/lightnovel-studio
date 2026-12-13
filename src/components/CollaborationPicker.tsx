import { useId } from 'react';
import type { CollaborationMode, Project } from '../types';
import { collaborationLabels, collaborationMode } from '../services/collaboration';

const descriptions: Record<CollaborationMode, string> = {
  editor: '由你执笔，AI 只提问、校对和反馈。记忆由你手动整理。',
  coauthor: '可逐项发起规划、写作和精修。记忆提取需单独授权。',
  smart: '允许已授权的批量生成。记忆提取需单独授权，候选仍由你审核。',
};

export function CollaborationPicker({ project, onChange, disabled, compact = false }: {
  project: Project;
  onChange: (next: Project) => void;
  disabled?: boolean;
  compact?: boolean;
}) {
  const hintId = useId();
  const mode = collaborationMode(project);
  return <div className={compact ? 'flex min-w-0 items-center gap-1.5 text-xs' : 'flex flex-wrap items-center gap-x-3 gap-y-1 text-xs'}>
    <label className="flex items-center gap-2 font-medium text-stone-700">
      协作方式
      <select className={`rounded-md border border-paper-300 bg-paper-50 px-2 py-1.5 text-stone-900 ${compact ? 'max-w-[122px] truncate' : ''}`} title={descriptions[mode]}
        value={mode} disabled={disabled} aria-describedby={hintId}
        onChange={event => onChange({ ...project, collaborationMode: event.currentTarget.value as CollaborationMode })}>
        {Object.entries(collaborationLabels).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
      </select>
    </label>
    <span id={hintId} className={compact ? 'sr-only' : 'text-stone-600 leading-relaxed'}>
      {project.collaborationMode === undefined && '沿用旧稿权限。'}{descriptions[mode]}
    </span>
  </div>;
}
