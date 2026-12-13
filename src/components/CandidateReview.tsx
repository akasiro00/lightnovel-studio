import { episodeAppendSchema } from '../database/episode-schema';
import { diagnoseAppendStaleReason } from '../services/episode-append';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowRight, Check, Clock3, Loader2, RefreshCw, Trash2 } from 'lucide-react';
import type { Project } from '../types';
import type { AICandidate, CandidateStatus } from '../v2-types';
import { db } from '../database/db';
import { checkTextVoices } from '../services/book-health';
import { candidateService, type BatchAcceptResult } from '../services/candidate-service';
import { useProjectSession } from '../store/ProjectStoreContext';
import { computeParagraphDiff } from '../utils/text-diff';
import { getWritingMode, unitLabels } from '../utils/writing-mode';
import CandidateExplanation from './CandidateExplanation';
import { cacheLabel } from '../services/llm-usage';
import { usePresetDisplay } from './PresetDisplay';

interface Props { projectId: string; targetId?: string; initialCandidateId?: string; afterChange?: () => void | Promise<void>; onNavigateMemory?: () => void; }

const STATUS_LABEL: Record<CandidateStatus, string> = {
  pending: '待审核', accepted: '已接受', partially_accepted: '部分接受', rejected: '已拒绝',
  stale: '已过期', invalid: '无效',
};

const TASK_LABEL: Record<string, string> = {
  rewrite_selection: '选区改写', dialogue: '对话生成', continue: '续写', scene: '场景展开',
  jp_original_review: '日文原创审稿', jp_translation: '日文化', jp_proofread: '译稿审校',
  manuscript_reverse_analysis: '已有稿件反向分析',
  outline_import: '成熟大纲导入与拆解',
  one_click_planning: '一键全书规划',
  idea_title: '多风格书名',
  idea_summary: '故事方向',
  story_outline: '故事总纲',
  volume_outline: '分卷卷纲',
  chapter_outlines: '批量章纲',
  chapter_outline_rewrite: '章纲重写',
  web_episode_outlines: '滚动话纲',
  chapter_sections: '章节拆节',
  section_draft: '按节写作',
  world_design: '世界观设定',
  character_cast: '角色群设定',
  chapter_draft: '章节正文',
  chapter_continue: '正文续写',
  chapter_dialogue: '对话生成',
  chapter_scene: '场景展开',
  chapter_rewrite: '选区改写',
  deai_polish: 'AI 润色',
  memory_extract: '记忆提案提取',
  memory_audit: '记忆审计',
  scene_plan: '场景规划',
  continuity_review: '连续性审查',
  reader_review: '读者视角审稿',
};

function taskDisplayName(taskType: string): string {
  return TASK_LABEL[taskType] ?? taskType;
}

function preview(payload: unknown): string {
  if (payload && typeof payload === 'object' && 'base' in payload && 'replacement' in payload && typeof payload.replacement === 'string') return payload.replacement;
  if (typeof payload === 'string') return payload;
  if (payload && typeof payload === 'object' && typeof (payload as { content?: unknown }).content === 'string') {
    return (payload as { content: string }).content;
  }
  try { return JSON.stringify(payload, null, 2); } catch { return String(payload); }
}

function snapshotProject(payload: unknown): Project | undefined {
  if (!payload || typeof payload !== 'object') return undefined;
  const candidate = payload as { kind?: unknown; project?: unknown };
  if (candidate.kind === 'project_snapshot' && candidate.project && typeof candidate.project === 'object') {
    return candidate.project as Project;
  }
  return undefined;
}

function countWords(text: string): number {
  return text.replace(/\s/g, '').length;
}

interface MemoryProposalItemPreview {
  proposedRecordType: string;
  proposedPayload?: Record<string, unknown>;
  sources?: Array<{ paragraphIndex?: number; quote?: string }>;
}

const MEMORY_TYPE_LABEL: Record<string, string> = {
  canon_fact: '正典事实',
  story_event: '剧情事件',
  character_state: '人物状态',
  character_knowledge: '人物认知',
  relationship: '人物关系',
  plot_thread: '伏笔线索',
};

const ENTITY_TYPE_LABEL: Record<string, string> = {
  location: '地点',
  item: '物品',
  organization: '组织',
  concept: '概念',
  creature: '生物',
};

interface MemoryDeclaredEntityPreview {
  name: string;
  type: string;
  aliases?: string[];
}

function memoryNewEntitiesFromPayload(payload: unknown): MemoryDeclaredEntityPreview[] {
  if (!payload || typeof payload !== 'object') return [];
  const list = (payload as { newEntities?: unknown }).newEntities;
  if (!Array.isArray(list)) return [];
  return list.filter((item): item is MemoryDeclaredEntityPreview =>
    Boolean(item) && typeof item === 'object' && typeof (item as { name?: unknown }).name === 'string');
}

function memoryProposalsFromPayload(payload: unknown): MemoryProposalItemPreview[] | undefined {
  if (!payload || typeof payload !== 'object') return undefined;
  const list = (payload as { proposals?: unknown }).proposals;
  if (!Array.isArray(list)) return undefined;
  return list.filter((item): item is MemoryProposalItemPreview => Boolean(item) && typeof item === 'object');
}

function summarizeMemoryPayload(item: MemoryProposalItemPreview): string {
  const p = item.proposedPayload ?? {};
  if (item.proposedRecordType === 'canon_fact') {
    return `${String(p.predicate ?? '')}：${String(p.objectValue ?? '')}`;
  }
  if (item.proposedRecordType === 'story_event') {
    return `${String(p.title ?? '')}${p.summary ? ` — ${String(p.summary)}` : ''}`;
  }
  if (item.proposedRecordType === 'character_state') {
    return [p.physicalCondition, p.emotionalCondition].filter(Boolean).map(String).join(' / ') || '状态变更';
  }
  if (item.proposedRecordType === 'character_knowledge') {
    return `认知状态：${String(p.knowledgeStatus ?? '')}`;
  }
  if (item.proposedRecordType === 'relationship') {
    return `${String(p.relationType ?? '')}${p.currentStage ? ` · ${String(p.currentStage)}` : ''}`;
  }
  if (item.proposedRecordType === 'plot_thread') {
    return `${String(p.title ?? '')}${p.description ? ` — ${String(p.description)}` : ''}`;
  }
  return '';
}

function summarizeOutlineSnapshot(current: Project | null, next: Project) {
  const worldKeys = ['overview', 'era', 'geography', 'organizations', 'magicSystem', 'constraints', 'notes'] as const;
  const worldChanged = current
    ? worldKeys.filter(key => (current.world?.[key] ?? '') !== (next.world?.[key] ?? '')).length
    : worldKeys.filter(key => Boolean(next.world?.[key]?.trim())).length;
  const currentVolumes = new Map((current?.volumes ?? []).map(v => [v.id, v]));
  const volumeOutlinesChanged = next.volumes.filter(v => (currentVolumes.get(v.id)?.outline ?? '') !== v.outline).length;
  const currentChapters = new Map((current?.chapters ?? []).map(c => [c.id, c]));
  const chapterSummariesChanged = next.chapters.filter(c => (currentChapters.get(c.id)?.summary ?? '') !== c.summary).length;
  const scenesBefore = (current?.chapters ?? []).reduce((sum, c) => sum + c.scenes.length, 0);
  const scenesAfter = next.chapters.reduce((sum, c) => sum + c.scenes.length, 0);

  return {
    storyOutlineChanged: (current?.storyOutline ?? '') !== next.storyOutline,
    worldChanged,
    charactersBefore: current?.characters.length ?? 0,
    charactersAfter: next.characters.length,
    volumesBefore: current?.volumes.length ?? 0,
    volumesAfter: next.volumes.length,
    volumeOutlinesChanged,
    chaptersBefore: current?.chapters.length ?? 0,
    chaptersAfter: next.chapters.length,
    chapterSummariesChanged,
    scenesBefore,
    scenesAfter,
  };
}

function rewriteDetails(candidate?: AICandidate) {
  if (candidate?.taskType !== 'rewrite_selection' || candidate.targetType !== 'chapter' || !candidate.baseContentHash) return;
  const data = candidate.payload as { rewriteRange?: { start: number; end: number }; generatedText?: string } | null;
  const range = data?.rewriteRange;
  if (!range || !Number.isSafeInteger(range.start) || !Number.isSafeInteger(range.end) || range.start < 0 || range.end <= range.start || typeof data?.generatedText !== 'string') return;
  return { ...range, text: data.generatedText };
}

export default function CandidateReview({ projectId, targetId, initialCandidateId, afterChange, onNavigateMemory }: Props) {
  const session = useProjectSession();
  const { label } = usePresetDisplay();
  const [items, setItems] = useState<AICandidate[]>([]);
  const [status, setStatus] = useState<CandidateStatus | 'all'>('pending');
  const [kind, setKind] = useState<'all' | 'prose' | 'planning' | 'memory'>('all');
  const [selectedId, setSelectedId] = useState(initialCandidateId);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [viewMode, setViewMode] = useState<'diff' | 'raw'>('diff');
  const [baseText, setBaseText] = useState<string>('');
  const [baseReady, setBaseReady] = useState(false);
  const [checkedIds, setCheckedIds] = useState<Set<string>>(() => new Set());
  const [batchProgress, setBatchProgress] = useState<{ completed: number; total: number } | null>(null);
  const selectAllRef = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => {
    const rows = await candidateService.list(projectId, status === 'all' ? undefined : [status]);
    const filtered = rows.filter(row => (!targetId || row.targetId === targetId)
      && (kind === 'all' || (kind === 'prose' && (row.targetType === 'chapter' || row.targetType === 'edition'))
        || (kind === 'planning' && (row.targetType === 'outline' || row.targetType === 'scene'))
        || (kind === 'memory' && row.targetType === 'memory')));
    setItems(filtered);
    setSelectedId(current => filtered.some(row => row.id === current) ? current : filtered[0]?.id);
  }, [kind, projectId, status, targetId]);

  useEffect(() => { void load().catch(session.onError); }, [load, session]);
  const selected = items.find(item => item.id === selectedId);
  const rewrite = rewriteDetails(selected);
  const alternatives = selected && rewrite ? items.flatMap(row => {
    const detail = rewriteDetails(row);
    if (!detail || detail.start !== rewrite.start || detail.end !== rewrite.end || row.projectId !== projectId
      || row.targetId !== selected.targetId || row.baseVersionId !== selected.baseVersionId || row.baseContentHash !== selected.baseContentHash) return [];
    return [{ id: row.id, text: detail.text }];
  }) : [];

  const pendingItems = useMemo(() => items.filter(item => item.status === 'pending' && item.targetType !== 'edition' && item.taskType !== 'jp_original_review'), [items]);
  const checkedPendingIds = useMemo(
    () => pendingItems.filter(item => checkedIds.has(item.id)).map(item => item.id),
    [checkedIds, pendingItems],
  );
  const allPendingChecked = pendingItems.length > 0 && checkedPendingIds.length === pendingItems.length;

  useEffect(() => {
    const validPendingIds = new Set(pendingItems.map(item => item.id));
    setCheckedIds(prev => {
      if (prev.size === 0) return prev;
      const next = new Set([...prev].filter(id => validPendingIds.has(id)));
      return next.size === prev.size ? prev : next;
    });
  }, [pendingItems]);

  useEffect(() => {
    if (selectAllRef.current) {
      selectAllRef.current.indeterminate = checkedPendingIds.length > 0 && !allPendingChecked;
    }
  }, [allPendingChecked, checkedPendingIds.length]);

  useEffect(() => {
    let cancelled = false;
    setBaseReady(false);
    setBaseText('');
    if (!selected || selected.targetType !== 'chapter' || !selected.targetId) return;
    void (async () => {
      const version = selected.baseVersionId ? await db.documentVersions.get(selected.baseVersionId) : undefined;
      const chapter = await db.chapters.get(selected.targetId!);
      const content = version?.projectId === projectId && version.chapterId === selected.targetId ? version.content
        : chapter?.projectId === projectId ? chapter.content : '';
      if (!cancelled) {
        setBaseText(content);
        setBaseReady(true);
      }
    })();
    return () => { cancelled = true; };
  }, [selected]);

  const chapterText = useMemo(() => (selected?.targetType === 'chapter' ? preview(selected.payload) : ''), [selected]);
  const voiceConflicts = useMemo(() => {
    const current = session.getCurrent();
    if (!current || selected?.targetType !== 'chapter' || !chapterText) return [];
    const chapter = current.chapters.find(c => c.id === selected.targetId);
    const storyTime = chapter
      ? { order: chapter.scenes[0]?.storyOrder ?? chapter.number, timelineId: chapter.scenes[0]?.timelineId ?? 'main' }
      : undefined;
    return checkTextVoices(current, chapterText, { chapterId: selected.targetId, storyTime });
  }, [chapterText, selected?.targetId, selected?.targetType, session]);
  const chapterDiff = useMemo(
    () => (selected?.targetType === 'chapter' && baseReady ? computeParagraphDiff(baseText, chapterText) : []),
    [baseReady, baseText, chapterText, selected?.targetType],
  );
  const append = episodeAppendSchema.safeParse(selected?.payload).data;
  const [appendStaleReason, setAppendStaleReason] = useState<string>('');
  useEffect(() => {
    let cancelled = false;
    if (!selected || selected.status !== 'stale' || !append) {
      setAppendStaleReason('');
      return;
    }
    const currentProject = session.getCurrent();
    if (!currentProject || currentProject.id !== selected.projectId) {
      setAppendStaleReason('此追加候选与当前作品不匹配，请重新规划。');
      return;
    }
    void db.plotThreads.where('projectId').equals(selected.projectId).toArray().then(rows => {
      if (!cancelled) setAppendStaleReason(diagnoseAppendStaleReason(currentProject, selected, rows));
    });
    return () => { cancelled = true; };
  }, [append, selected, session]);
  const outlineSnapshot = useMemo(() => (selected?.targetType === 'outline' ? snapshotProject(selected.payload) : undefined), [selected]);
  const outlineSummary = useMemo(
    () => (outlineSnapshot ? summarizeOutlineSnapshot(session.getCurrent(), outlineSnapshot) : undefined),
    [outlineSnapshot, session],
  );
  const memoryProposals = useMemo(
    () => (selected?.targetType === 'memory' && selected.taskType === 'memory_extract' ? memoryProposalsFromPayload(selected.payload) : undefined),
    [selected],
  );
  const memoryNewEntities = useMemo(
    () => (selected?.targetType === 'memory' && selected.taskType === 'memory_extract' ? memoryNewEntitiesFromPayload(selected.payload) : []),
    [selected],
  );

  const act = async (action: 'accept' | 'reject') => {
    if (!selected) return;
    const acceptedMemory = action === 'accept' && selected.targetType === 'memory' && selected.taskType === 'memory_extract';
    setPending(true); setError('');
    try {
      await session.runExclusive(async () => {
        await session.saveNow();
        if (action === 'accept') await candidateService.accept(selected.id, selected);
        else await candidateService.reject(selected.id, selected);
        await session.reload();
      });
      await load();
      await afterChange?.();
      if (acceptedMemory) setNotice('提取结果已转为记忆提案，仍需在记忆中心逐条审核后才会成为正典。');
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : '候选处理失败';
      setError(message); session.onError(cause); await load();
    } finally { setPending(false); }
  };

  const toggleSelectAll = () => {
    if (allPendingChecked) {
      setCheckedIds(new Set());
    } else {
      setCheckedIds(new Set(pendingItems.map(item => item.id)));
    }
  };

  const toggleItemChecked = (candidateId: string, checked: boolean) => {
    setCheckedIds(prev => {
      const next = new Set(prev);
      if (checked) next.add(candidateId);
      else next.delete(candidateId);
      return next;
    });
  };

  const batchAccept = async () => {
    const targetIds = checkedPendingIds;
    if (!targetIds.length) return;
    setPending(true);
    setError('');
    setNotice('');
    setBatchProgress({ completed: 0, total: targetIds.length });
    try {
      let result: BatchAcceptResult = { accepted: [], stale: [], failed: [] };
      await session.runExclusive(async () => {
        await session.saveNow();
        result = await candidateService.acceptMany(projectId, targetIds, {
          onProgress: progress => setBatchProgress({ completed: progress.completed, total: progress.total }),
        });
        await session.reload();
      });
      setCheckedIds(new Set());
      await load();
      await afterChange?.();

      const acceptedCount = result.accepted.length;
      const invalidCount = result.accepted.filter(item => item.status === 'invalid').length;
      const staleCount = result.stale.length;
      const failedCount = result.failed.length;
      const hasMemoryExtract = result.accepted.some(item => item.targetType === 'memory' && item.taskType === 'memory_extract');

      const summaryParts = [`批量接受完成：成功 ${acceptedCount} 条`];
      if (invalidCount > 0) summaryParts.push(`其中 ${invalidCount} 条提案全部无效`);
      if (staleCount > 0) summaryParts.push(`已过期跳过 ${staleCount} 条`);
      if (failedCount > 0) summaryParts.push(`失败 ${failedCount} 条`);
      const memoryHint = hasMemoryExtract ? '记忆提取结果已转入记忆中心，仍需逐条审核后才会成为正典。' : '';
      setNotice(`${summaryParts.join('，')}。${memoryHint}`);

      const issues = [...result.failed, ...result.stale];
      if (issues.length > 0) {
        const details = issues.slice(0, 3)
          .map(item => `${item.taskType ? `${taskDisplayName(item.taskType)}：` : ''}${item.reason}`)
          .join('；');
        setError(issues.length > 3 ? `${details}（另有 ${issues.length - 3} 条未列出）` : details);
      }
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : '批量接受候选失败';
      setError(message);
      session.onError(cause);
      await load();
    } finally {
      setBatchProgress(null);
      setPending(false);
    }
  };

  return <div className="h-full flex bg-stone-50">
    <aside className="w-72 shrink-0 border-r border-stone-200 bg-white flex flex-col">
      <div className="p-4 border-b border-stone-200 flex items-center gap-2">
        <select className="field-input text-sm" value={status} onChange={event => setStatus(event.target.value as CandidateStatus | 'all')}>
          <option value="pending">{label('待审核', '確認待ち')}</option><option value="all">{label('全部状态', 'すべて')}</option><option value="accepted">{label('已接受', '採用済み')}</option>
          <option value="partially_accepted">{label('部分接受', '一部採用')}</option><option value="rejected">{label('已拒绝', '不採用')}</option><option value="stale">{label('已过期', '期限切れ')}</option><option value="invalid">{label('无效', '無効')}</option>
        </select>
        <button className="btn-ghost p-2" title="刷新候选" disabled={pending} onClick={() => void load()}><RefreshCw size={14} /></button>
      </div>
      <div className="px-3 py-2 border-b border-stone-100 grid grid-cols-4 gap-1">
        {([['all', '全部'], ['prose', '正文'], ['planning', '规划'], ['memory', '记忆']] as const).map(([value, label]) => <button key={value} onClick={() => setKind(value)} className={`text-xs py-1.5 rounded ${kind === value ? 'bg-rose-50 text-rose-700' : 'text-stone-500 hover:bg-stone-50'}`}>{label}</button>)}
      </div>
      {pendingItems.length > 0 && (
        <div className="px-3 py-2 border-b border-stone-100 bg-stone-50/70 flex items-center justify-between gap-2">
          <label className="inline-flex items-center gap-1.5 text-xs text-stone-600 cursor-pointer select-none">
            <input
              ref={selectAllRef}
              type="checkbox"
              aria-label="全选待审核候选"
              disabled={pending}
              checked={allPendingChecked}
              onChange={toggleSelectAll}
              className="rounded border-stone-300 text-rose-600 focus:ring-rose-500"
            />
            <span>全选 ({checkedPendingIds.length}/{pendingItems.length})</span>
          </label>
          <button
            type="button"
            disabled={pending || checkedPendingIds.length === 0}
            onClick={() => void batchAccept()}
            className="btn-primary text-xs px-2.5 py-1 inline-flex items-center gap-1"
          >
            {pending && batchProgress
              ? <><Loader2 size={12} className="animate-spin" /> {batchProgress.completed}/{batchProgress.total}</>
              : <><Check size={12} /> 批量接受{checkedPendingIds.length > 0 ? ` (${checkedPendingIds.length})` : ''}</>}
          </button>
        </div>
      )}
      <div className="flex-1 overflow-auto p-2">
        {!items.length && <p className="text-sm text-stone-400 p-5 text-center">没有符合条件的候选</p>}
        {items.map(item => {
          const isPending = item.status === 'pending' && item.targetType !== 'edition' && item.taskType !== 'jp_original_review';
          return (
            <div key={item.id} className={`flex items-start gap-2 p-3 rounded-lg mb-1 border ${selectedId === item.id ? 'bg-rose-50 border-rose-200' : 'bg-white border-transparent hover:bg-stone-50'}`}>
              {pendingItems.length > 0 && (
                <input
                  type="checkbox"
                  aria-label={`选择候选 ${taskDisplayName(item.taskType)}`}
                  disabled={!isPending || pending}
                  checked={isPending && checkedIds.has(item.id)}
                  onChange={event => toggleItemChecked(item.id, event.target.checked)}
                  onClick={event => event.stopPropagation()}
                  className="mt-1 shrink-0 rounded border-stone-300 text-rose-600 focus:ring-rose-500 disabled:opacity-40"
                />
              )}
              <button type="button" onClick={() => setSelectedId(item.id)} className="flex-1 min-w-0 text-left">
                <div className="flex justify-between gap-2">
                  <strong className="text-sm text-stone-800 truncate">{taskDisplayName(item.taskType)}</strong>
                  <span className="text-[11px] text-stone-400 shrink-0">{STATUS_LABEL[item.status]}</span>
                </div>
                <p className="text-xs text-stone-400 mt-1">{new Date(item.createdAt).toLocaleString()}</p>
              </button>
            </div>
          );
        })}
      </div>
    </aside>
    <section className="flex-1 min-w-0 p-6 overflow-auto">
      {notice && <div role="status" className="max-w-3xl mx-auto mb-4 p-3 bg-amber-50 border border-amber-200 rounded-lg text-sm text-amber-900 flex items-center justify-between gap-3"><span>{notice}</span>{onNavigateMemory && <button className="btn-ghost text-xs whitespace-nowrap" onClick={onNavigateMemory}>前往记忆中心 <ArrowRight size={12} /></button>}</div>}
      {selected ? <div className="max-w-3xl mx-auto">
        <div className="flex justify-between items-start gap-4 mb-4">
          <div><h2 className="text-lg font-semibold">{taskDisplayName(selected.taskType)}</h2><p className="text-xs text-stone-500 mt-1">模型 {selected.modelInfo?.model || '未知'} · 输入 {selected.usage?.inputTokens ?? '-'} / 输出 {selected.usage?.outputTokens ?? '-'} tokens · {cacheLabel(selected.usage)}</p></div>
          {selected.status === 'pending' && <div className="flex gap-2">
            <button disabled={pending} className="btn-ghost text-sm" onClick={() => void act('reject')}>
              {pending ? <Loader2 size={13} className="animate-spin" /> : <Trash2 size={13} />} {pending ? '处理中…' : '拒绝'}
            </button>
            {selected.targetType === 'edition' ? <span className="text-xs text-stone-600">请在双语对照中逐项确认</span> : <button disabled={pending} className="btn-primary text-sm" onClick={() => void act('accept')}>
              {pending ? <Loader2 size={13} className="animate-spin" /> : <Check size={13} />} {pending ? '处理中…' : '接受'}
            </button>}
          </div>}
        </div>
        {error && <p role="alert" className="text-sm text-rose-700 bg-rose-50 p-3 rounded-lg mb-4">{error}</p>}
        {selected.status === 'stale' && <p className="text-sm text-amber-800 bg-amber-50 p-3 rounded-lg mb-4">{appendStaleReason || '生成后的正典内容已经变化。此候选不会覆盖新内容，请重新生成。'}</p>}
        {voiceConflicts.length > 0 && (
          <section role="status" className="mb-4 rounded-lg border border-amber-200 bg-amber-50/80 p-3 text-xs text-stone-700 space-y-1.5">
            <strong className="font-medium text-amber-900">
              角色口吻与称呼复核（硬冲突 {voiceConflicts.filter(v => v.severity === 'hard').length} · 强提醒 {voiceConflicts.filter(v => v.severity === 'strong').length} · 软建议 {voiceConflicts.filter(v => v.severity === 'soft').length}）
            </strong>
            <ul className="space-y-1">
              {voiceConflicts.slice(0, 6).map((issue, idx) => (
                <li key={idx} className="leading-relaxed">
                  <span className={`inline-block rounded px-1.5 py-0.5 mr-1.5 text-[10px] font-medium ${
                    issue.severity === 'hard' ? 'bg-rose-100 text-rose-800'
                      : issue.severity === 'strong' ? 'bg-amber-200 text-amber-900'
                        : 'bg-stone-200 text-stone-700'
                  }`}>
                    {issue.severity === 'hard' ? '锁定硬冲突' : issue.severity === 'strong' ? '强提醒' : '软建议'}
                  </span>
                  第 {issue.line} 行：{issue.tip}
                  {issue.excusedContext ? `（${issue.excusedContext}）` : ''}
                </li>
              ))}
            </ul>
          </section>
        )}
        {alternatives.length > 1 && <section className="mb-4 border-y py-3 text-sm">
          <strong>{label('同一选区的改写方案', '同じ範囲の改稿案')} · {alternatives.length}</strong>
          <div className="mt-2 grid gap-4" style={{ gridTemplateColumns: 'repeat(auto-fit,minmax(min(100%,220px),1fr))' }}>
            {alternatives.map((alternative, i) => <div key={alternative.id} className="min-w-0">
              <button type="button" className="btn-ghost text-xs" disabled={pending} aria-pressed={alternative.id === selected.id} onClick={() => setSelectedId(alternative.id)}>
                {alternative.id === selected.id ? <Check size={13}/> : <ArrowRight size={13}/>}方案 {i + 1}</button>
              <p className="max-h-72 overflow-auto whitespace-pre-wrap break-words leading-relaxed">{alternative.text}</p>
            </div>)}
          </div>
        </section>}
        {(selected.targetType === 'edition' || (selected.targetType === 'chapter' && session.getCurrent()?.lang === 'ja')) &&
          <CandidateExplanation key={selected.id} projectId={projectId} text={rewrite?.text ?? preview(selected.payload)}/>}
        {(selected.targetType === 'chapter' || outlineSummary || memoryProposals) && (
          <div className="flex items-center justify-between gap-3 mb-3">
            {selected.targetType === 'chapter' ? (() => {
              const beforeWords = countWords(baseText);
              const afterWords = countWords(chapterText);
              const delta = afterWords - beforeWords;
              return (
                <p className="text-xs text-stone-500">
                  {baseReady ? `原文 ${beforeWords} 字 → 候选 ${afterWords} 字（${delta >= 0 ? `+${delta}` : delta} 字）` : '正在加载对比基准…'}
                </p>
              );
            })() : memoryProposals ? <p className="text-xs text-stone-500">共提取 {memoryProposals.length} 条记忆提案（接受后将转入记忆中心逐条审核）</p>
              : <p className="text-xs text-stone-500">规划快照变更概览</p>}
            <div className="inline-flex rounded-lg border border-stone-200 bg-white p-0.5 text-xs">
              <button onClick={() => setViewMode('diff')} className={`px-2.5 py-1 rounded-md ${viewMode === 'diff' ? 'bg-rose-50 text-rose-700 font-medium' : 'text-stone-500'}`}>
                {selected.targetType === 'chapter' ? '差异对比' : memoryProposals ? '提案概览' : '变更摘要'}
              </button>
              <button onClick={() => setViewMode('raw')} className={`px-2.5 py-1 rounded-md ${viewMode === 'raw' ? 'bg-rose-50 text-rose-700 font-medium' : 'text-stone-500'}`}>
                {selected.targetType === 'chapter' ? '完整内容' : '原始 JSON'}
              </button>
            </div>
          </div>
        )}
        {selected.targetType === 'chapter' && viewMode === 'diff' && baseReady ? (
          <div className="bg-white border border-stone-200 rounded-lg p-5 space-y-1.5 text-sm leading-7">
            {chapterDiff.length === 0 ? <p className="text-stone-400">正文内容与对比基准完全一致。</p> : chapterDiff.map((entry, idx) => (
              <p key={idx} className={
                entry.kind === 'removed' ? 'bg-red-50 text-red-900 px-2 py-0.5 rounded line-through whitespace-pre-wrap'
                  : entry.kind === 'added' ? 'bg-green-50 text-green-900 px-2 py-0.5 rounded whitespace-pre-wrap'
                    : 'text-stone-700 px-2 whitespace-pre-wrap'
              }>
                {entry.kind === 'removed' ? `- ${entry.text}` : entry.kind === 'added' ? `+ ${entry.text}` : entry.text || ' '}
              </p>
            ))}
          </div>
        ) : append && viewMode === 'diff' ? <section className="space-y-3 text-sm">
          <h3>仅追加 {append.count} 话，原有正文不变</h3>
          {append.episodes.map((e,i) => <article key={e.number}><strong>第 {append.tailNumber+i+1} 话 · {e.title}</strong>
            <p className="whitespace-pre-wrap break-words">{e.summary}</p></article>)}
        </section> : outlineSummary && viewMode === 'diff' && outlineSnapshot ? (() => {
          const snapshotLabels = unitLabels(getWritingMode(outlineSnapshot));
          return <div className="bg-white border border-stone-200 rounded-lg p-5 space-y-4 text-sm">
            {outlineSnapshot.summary !== session.getCurrent()?.summary && <p className="whitespace-pre-wrap break-words text-stone-700">新作品概念：{outlineSnapshot.summary}</p>}
            {outlineSnapshot.title !== session.getCurrent()?.title && <p className="break-words text-stone-600">
              作品名：{session.getCurrent()?.title || '未命名'} → <strong className="text-stone-900">{outlineSnapshot.title}</strong>
            </p>}
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
              <div className="p-3 rounded-lg bg-stone-50 border border-stone-100">
                <p className="text-xs text-stone-400">{snapshotLabels.storyTitle}</p>
                <p className="font-medium text-stone-800 mt-1">{outlineSummary.storyOutlineChanged ? '已更新' : '未变化'}</p>
              </div>
              <div className="p-3 rounded-lg bg-stone-50 border border-stone-100">
                <p className="text-xs text-stone-400">世界观字段</p>
                <p className="font-medium text-stone-800 mt-1">{outlineSummary.worldChanged} 项变化</p>
              </div>
              <div className="p-3 rounded-lg bg-stone-50 border border-stone-100">
                <p className="text-xs text-stone-400">角色设定</p>
                <p className="font-medium text-stone-800 mt-1">{outlineSummary.charactersBefore} → {outlineSummary.charactersAfter} 个</p>
              </div>
              <div className="p-3 rounded-lg bg-stone-50 border border-stone-100">
                <p className="text-xs text-stone-400">{snapshotLabels.volumeTitle}</p>
                <p className="font-medium text-stone-800 mt-1">{outlineSummary.volumesBefore} → {outlineSummary.volumesAfter} {snapshotLabels.volume}（{outlineSummary.volumeOutlinesChanged} {snapshotLabels.volume}更新）</p>
              </div>
              <div className="p-3 rounded-lg bg-stone-50 border border-stone-100">
                <p className="text-xs text-stone-400">{snapshotLabels.chapterTitle}</p>
                <p className="font-medium text-stone-800 mt-1">{outlineSummary.chaptersBefore} → {outlineSummary.chaptersAfter} {snapshotLabels.chapter}（{outlineSummary.chapterSummariesChanged} {snapshotLabels.chapter}变化）</p>
              </div>
              <div className="p-3 rounded-lg bg-stone-50 border border-stone-100">
                <p className="text-xs text-stone-400">分节 / 场景</p>
                <p className="font-medium text-stone-800 mt-1">{outlineSummary.scenesBefore} → {outlineSummary.scenesAfter} 节</p>
              </div>
            </div>
            {outlineSnapshot.chapters.some(c => c.scenes.length > 0 && selected?.taskType === 'chapter_sections' && (!selected.targetId || c.id === selected.targetId)) && (
              <details className="bg-rose-50/50 border border-rose-100 rounded-lg p-3" open>
                <summary className="cursor-pointer text-xs font-medium text-rose-800">拆节结果预览</summary>
                <div className="mt-2 space-y-2 text-xs text-stone-700">
                  {outlineSnapshot.chapters.filter(c => !selected?.targetId || c.id === selected.targetId).map(ch => (
                    <div key={ch.id} className="space-y-1.5">
                      <p className="font-semibold text-stone-800">第{ch.number}{snapshotLabels.chapter} · {ch.title}（共 {ch.scenes.length} 节）</p>
                      {ch.scenes.map((s, idx) => (
                        <div key={s.id} className="bg-white rounded p-2 border border-stone-100">
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-medium text-stone-800">{idx + 1}. {s.title}</span>
                            <span className="text-stone-400">{s.drafted ? '✓ 已写' : `待写 · 约 ${s.targetLength ?? '-'} 字`}</span>
                          </div>
                          {s.events && <p className="mt-1 text-stone-600">{s.events}</p>}
                        </div>
                      ))}
                    </div>
                  ))}
                </div>
              </details>
            )}
            {outlineSnapshot.storyOutline && (
              <div>
                <p className="text-xs text-stone-400 mb-1">候选{snapshotLabels.storyTitle}预览</p>
                <p className="text-stone-700 leading-7 whitespace-pre-wrap bg-stone-50 rounded-lg p-3">{outlineSnapshot.storyOutline}</p>
              </div>
            )}
            {Object.values(outlineSnapshot.world).some(v => v?.trim()) && (
              <details className="bg-stone-50 rounded-lg p-3" open={outlineSummary.worldChanged > 0}>
                <summary className="cursor-pointer text-xs font-medium text-stone-600">世界观详情（{outlineSummary.worldChanged} 项变更）</summary>
                <div className="mt-2 space-y-1.5 text-xs text-stone-700 leading-6">
                  {([
                    ['overview', '世界概况'],
                    ['era', '时代背景'],
                    ['geography', '地理环境'],
                    ['organizations', '势力组织'],
                    ['magicSystem', '能力体系'],
                    ['constraints', '禁用词汇'],
                    ['notes', '其他备注'],
                  ] as const).map(([key, label]) => outlineSnapshot.world[key]?.trim() ? (
                    <p key={key} className="whitespace-pre-wrap"><strong className="text-stone-800">{label}：</strong>{outlineSnapshot.world[key]}</p>
                  ) : null)}
                </div>
              </details>
            )}
            {outlineSnapshot.characters.length > 0 && (
              <details className="bg-stone-50 rounded-lg p-3" open={outlineSummary.charactersAfter !== outlineSummary.charactersBefore}>
                <summary className="cursor-pointer text-xs font-medium text-stone-600">角色列表预览（{outlineSnapshot.characters.length} 个）</summary>
                <div className="mt-2 space-y-2 text-xs text-stone-700">
                  {outlineSnapshot.characters.map(c => (
                    <div key={c.id} className="bg-white rounded p-2 border border-stone-100">
                      <span className="font-semibold text-stone-800">{c.name}</span>
                      <span className="ml-2 text-stone-400">[{c.role}]</span>
                      {c.personalityKeywords && <span className="ml-2 text-stone-500">{c.personalityKeywords}</span>}
                      {c.motivation && <p className="mt-1 text-stone-600">动机：{c.motivation}{c.arc ? ` ｜ 弧线：${c.arc}` : ''}</p>}
                    </div>
                  ))}
                </div>
              </details>
            )}
            {outlineSnapshot.volumes.some(v => v.outline.trim()) && (
              <details className="bg-stone-50 rounded-lg p-3" open={outlineSummary.volumeOutlinesChanged > 0}>
                <summary className="cursor-pointer text-xs font-medium text-stone-600">{snapshotLabels.volumeOutline}预览（{outlineSnapshot.volumes.length} {snapshotLabels.volume}）</summary>
                <div className="mt-2 space-y-2 text-xs text-stone-700">
                  {outlineSnapshot.volumes.map(v => (
                    <div key={v.id} className="bg-white rounded p-2 border border-stone-100">
                      <p className="font-semibold text-stone-800">第{v.number}{snapshotLabels.volume} · {v.title}（{v.targetChapterCount} {snapshotLabels.chapter}）</p>
                      {v.outline.trim() && <p className="mt-1 whitespace-pre-wrap leading-6 text-stone-600">{v.outline}</p>}
                    </div>
                  ))}
                </div>
              </details>
            )}
            {outlineSnapshot.chapters.some(c => c.summary.trim()) && (
              <details className="bg-stone-50 rounded-lg p-3" open={outlineSummary.chapterSummariesChanged > 0}>
                <summary className="cursor-pointer text-xs font-medium text-stone-600">{snapshotLabels.chapterOutline}预览（{outlineSnapshot.chapters.length} {snapshotLabels.chapter}）</summary>
                <div className="mt-2 space-y-1.5 text-xs text-stone-700 max-h-80 overflow-auto">
                  {outlineSnapshot.chapters.map(c => (
                    <div key={c.id} className="bg-white rounded p-2 border border-stone-100">
                      <p className="font-semibold text-stone-800">第{c.number}{snapshotLabels.chapter} · {c.title}</p>
                      {c.summary.trim() && <p className="mt-0.5 text-stone-600 leading-5">{c.summary}</p>}
                    </div>
                  ))}
                </div>
              </details>
            )}
          </div>;
        })() : memoryProposals && viewMode === 'diff' ? (
          <div className="bg-white border border-stone-200 rounded-lg p-5 space-y-3 text-sm">
            <div className="flex flex-wrap gap-2">
              {Object.entries(memoryProposals.reduce<Record<string, number>>((acc, row) => {
                acc[row.proposedRecordType] = (acc[row.proposedRecordType] ?? 0) + 1;
                return acc;
              }, {})).map(([type, count]) => (
                <span key={type} className="px-2.5 py-1 rounded-full bg-stone-100 text-stone-700 text-xs font-medium">
                  {MEMORY_TYPE_LABEL[type] ?? type} · {count}
                </span>
              ))}
            </div>
            {memoryNewEntities.length > 0 && (
              <div className="p-2.5 rounded-lg bg-amber-50/70 border border-amber-200/80 space-y-1.5">
                <p className="text-[11px] font-medium text-amber-900">将自动补建的非角色实体（{memoryNewEntities.length} 个）：</p>
                <div className="flex flex-wrap gap-1.5">
                  {memoryNewEntities.map((ent, idx) => (
                    <span key={`${ent.name}-${idx}`} className="px-2 py-0.5 rounded bg-white border border-amber-200 text-amber-900 text-[11px]">
                      {ENTITY_TYPE_LABEL[ent.type] ?? ent.type} · {ent.name}
                    </span>
                  ))}
                </div>
              </div>
            )}
            <div className="space-y-2 max-h-[56vh] overflow-auto pr-1">
              {memoryProposals.map((item, idx) => (
                <div key={idx} className="p-3 rounded-lg border border-stone-100 bg-stone-50/70 space-y-1">
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <span className="font-semibold text-stone-800">
                      #{idx + 1} · {MEMORY_TYPE_LABEL[item.proposedRecordType] ?? item.proposedRecordType}
                    </span>
                    {item.sources?.[0]?.paragraphIndex !== undefined && (
                      <span className="text-stone-400">第 {item.sources[0].paragraphIndex + 1} 段</span>
                    )}
                  </div>
                  {summarizeMemoryPayload(item) && (
                    <p className="text-xs text-stone-700 leading-relaxed">{summarizeMemoryPayload(item)}</p>
                  )}
                  {item.sources?.[0]?.quote && (
                    <p className="text-[11px] text-stone-500 bg-white border border-stone-100 rounded px-2 py-1 italic">
                      “{item.sources[0].quote}”
                    </p>
                  )}
                </div>
              ))}
            </div>
          </div>
        ) : (
          <pre className="whitespace-pre-wrap text-sm leading-7 bg-white border border-stone-200 rounded-lg p-5 font-sans">{preview(selected.payload)}</pre>
        )}
      </div> : <div className="h-full flex flex-col items-center justify-center text-stone-300"><Clock3 size={32} /><p className="text-sm mt-3">选择一个候选查看</p></div>}
    </section>
  </div>;
}
