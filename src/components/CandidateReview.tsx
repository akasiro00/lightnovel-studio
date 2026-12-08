import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { ArrowRight, Check, Clock3, RefreshCw, Trash2 } from 'lucide-react';
import type { Project } from '../types';
import type { AICandidate, CandidateStatus } from '../v2-types';
import { db } from '../database/db';
import { candidateService } from '../services/candidate-service';
import { useProjectSession } from '../store/ProjectStoreContext';
import { computeParagraphDiff } from '../utils/text-diff';

interface Props { projectId: string; targetId?: string; afterChange?: () => void | Promise<void>; onNavigateMemory?: () => void; }

const STATUS_LABEL: Record<CandidateStatus, string> = {
  pending: '待审核', accepted: '已接受', partially_accepted: '部分接受', rejected: '已拒绝',
  stale: '已过期', invalid: '无效',
};

function preview(payload: unknown): string {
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

function summarizeOutlineSnapshot(current: Project | null, next: Project) {
  const worldKeys = ['overview', 'era', 'geography', 'organizations', 'magicSystem', 'constraints', 'notes'] as const;
  const worldChanged = current
    ? worldKeys.filter(key => (current.world?.[key] ?? '') !== (next.world?.[key] ?? '')).length
    : worldKeys.filter(key => Boolean(next.world?.[key]?.trim())).length;
  const currentVolumes = new Map((current?.volumes ?? []).map(v => [v.id, v]));
  const volumeOutlinesChanged = next.volumes.filter(v => (currentVolumes.get(v.id)?.outline ?? '') !== v.outline).length;
  const currentChapters = new Map((current?.chapters ?? []).map(c => [c.id, c]));
  const chapterSummariesChanged = next.chapters.filter(c => (currentChapters.get(c.id)?.summary ?? '') !== c.summary).length;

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
  };
}

export default function CandidateReview({ projectId, targetId, afterChange, onNavigateMemory }: Props) {
  const session = useProjectSession();
  const [items, setItems] = useState<AICandidate[]>([]);
  const [status, setStatus] = useState<CandidateStatus | 'all'>('pending');
  const [kind, setKind] = useState<'all' | 'prose' | 'planning' | 'memory'>('all');
  const [selectedId, setSelectedId] = useState<string>();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [viewMode, setViewMode] = useState<'diff' | 'raw'>('diff');
  const [baseText, setBaseText] = useState<string>('');
  const [baseReady, setBaseReady] = useState(false);

  const load = useCallback(async () => {
    const rows = await candidateService.list(projectId, status === 'all' ? undefined : [status]);
    const filtered = rows.filter(row => (!targetId || row.targetId === targetId)
      && (kind === 'all' || (kind === 'prose' && row.targetType === 'chapter')
        || (kind === 'planning' && (row.targetType === 'outline' || row.targetType === 'scene'))
        || (kind === 'memory' && row.targetType === 'memory')));
    setItems(filtered);
    setSelectedId(current => filtered.some(row => row.id === current) ? current : filtered[0]?.id);
  }, [kind, projectId, status, targetId]);

  useEffect(() => { void load().catch(session.onError); }, [load, session]);
  const selected = items.find(item => item.id === selectedId);

  useEffect(() => {
    let cancelled = false;
    setBaseReady(false);
    setBaseText('');
    if (!selected || selected.targetType !== 'chapter' || !selected.targetId) return;
    void (async () => {
      const version = selected.baseVersionId ? await db.documentVersions.get(selected.baseVersionId) : undefined;
      const content = version?.content ?? (await db.chapters.get(selected.targetId!))?.content ?? '';
      if (!cancelled) {
        setBaseText(content);
        setBaseReady(true);
      }
    })();
    return () => { cancelled = true; };
  }, [selected]);

  const chapterText = useMemo(() => (selected?.targetType === 'chapter' ? preview(selected.payload) : ''), [selected]);
  const chapterDiff = useMemo(
    () => (selected?.targetType === 'chapter' && baseReady ? computeParagraphDiff(baseText, chapterText) : []),
    [baseReady, baseText, chapterText, selected?.targetType],
  );
  const outlineSnapshot = useMemo(() => (selected?.targetType === 'outline' ? snapshotProject(selected.payload) : undefined), [selected]);
  const outlineSummary = useMemo(
    () => (outlineSnapshot ? summarizeOutlineSnapshot(session.getCurrent(), outlineSnapshot) : undefined),
    [outlineSnapshot, session],
  );

  const act = async (action: 'accept' | 'reject') => {
    if (!selected) return;
    const acceptedMemory = action === 'accept' && selected.targetType === 'memory' && selected.taskType === 'memory_extract';
    setPending(true); setError('');
    try {
      await session.runExclusive(async () => {
        await session.saveNow();
        if (action === 'accept') await candidateService.accept(selected.id);
        else await candidateService.reject(selected.id);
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

  return <div className="h-full flex bg-stone-50">
    <aside className="w-72 shrink-0 border-r border-stone-200 bg-white flex flex-col">
      <div className="p-4 border-b border-stone-200 flex items-center gap-2">
        <select className="field-input text-sm" value={status} onChange={event => setStatus(event.target.value as CandidateStatus | 'all')}>
          <option value="pending">待审核</option><option value="all">全部状态</option><option value="accepted">已接受</option>
          <option value="partially_accepted">部分接受</option><option value="rejected">已拒绝</option><option value="stale">已过期</option><option value="invalid">无效</option>
        </select>
        <button className="btn-ghost p-2" title="刷新候选" onClick={() => void load()}><RefreshCw size={14} /></button>
      </div>
      <div className="px-3 py-2 border-b border-stone-100 grid grid-cols-4 gap-1">
        {([['all', '全部'], ['prose', '正文'], ['planning', '规划'], ['memory', '记忆']] as const).map(([value, label]) => <button key={value} onClick={() => setKind(value)} className={`text-xs py-1.5 rounded ${kind === value ? 'bg-rose-50 text-rose-700' : 'text-stone-500 hover:bg-stone-50'}`}>{label}</button>)}
      </div>
      <div className="flex-1 overflow-auto p-2">
        {!items.length && <p className="text-sm text-stone-400 p-5 text-center">没有符合条件的候选</p>}
        {items.map(item => <button key={item.id} onClick={() => setSelectedId(item.id)}
          className={`w-full text-left p-3 rounded-lg mb-1 border ${selectedId === item.id ? 'bg-rose-50 border-rose-200' : 'bg-white border-transparent hover:bg-stone-50'}`}>
          <div className="flex justify-between gap-2"><strong className="text-sm text-stone-800">{item.taskType}</strong><span className="text-[11px] text-stone-400">{STATUS_LABEL[item.status]}</span></div>
          <p className="text-xs text-stone-400 mt-1">{new Date(item.createdAt).toLocaleString()}</p>
        </button>)}
      </div>
    </aside>
    <section className="flex-1 min-w-0 p-6 overflow-auto">
      {notice && <div role="status" className="max-w-3xl mx-auto mb-4 p-3 bg-amber-50 border border-amber-200 rounded-lg text-sm text-amber-900 flex items-center justify-between gap-3"><span>{notice}</span>{onNavigateMemory && <button className="btn-ghost text-xs whitespace-nowrap" onClick={onNavigateMemory}>前往记忆中心 <ArrowRight size={12} /></button>}</div>}
      {selected ? <div className="max-w-3xl mx-auto">
        <div className="flex justify-between items-start gap-4 mb-4">
          <div><h2 className="text-lg font-semibold">{selected.taskType}</h2><p className="text-xs text-stone-400 mt-1">模型 {selected.modelInfo?.model || '未知'} · 输入 {selected.usage?.inputTokens ?? '-'} / 输出 {selected.usage?.outputTokens ?? '-'} tokens</p></div>
          {selected.status === 'pending' && <div className="flex gap-2">
            <button disabled={pending} className="btn-ghost text-sm" onClick={() => void act('reject')}><Trash2 size={13} /> 拒绝</button>
            <button disabled={pending} className="btn-primary text-sm" onClick={() => void act('accept')}><Check size={13} /> 接受</button>
          </div>}
        </div>
        {error && <p role="alert" className="text-sm text-rose-700 bg-rose-50 p-3 rounded-lg mb-4">{error}</p>}
        {selected.status === 'stale' && <p className="text-sm text-amber-800 bg-amber-50 p-3 rounded-lg mb-4">生成后的正典内容已经变化。此候选不会覆盖新内容，请重新生成。</p>}
        {(selected.targetType === 'chapter' || outlineSummary) && (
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
            })() : <p className="text-xs text-stone-500">规划快照变更概览</p>}
            <div className="inline-flex rounded-lg border border-stone-200 bg-white p-0.5 text-xs">
              <button onClick={() => setViewMode('diff')} className={`px-2.5 py-1 rounded-md ${viewMode === 'diff' ? 'bg-rose-50 text-rose-700 font-medium' : 'text-stone-500'}`}>
                {selected.targetType === 'chapter' ? '差异对比' : '变更摘要'}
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
        ) : outlineSummary && viewMode === 'diff' && outlineSnapshot ? (
          <div className="bg-white border border-stone-200 rounded-lg p-5 space-y-4 text-sm">
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
              <div className="p-3 rounded-lg bg-stone-50 border border-stone-100">
                <p className="text-xs text-stone-400">故事总纲</p>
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
                <p className="text-xs text-stone-400">分卷与卷纲</p>
                <p className="font-medium text-stone-800 mt-1">{outlineSummary.volumesBefore} → {outlineSummary.volumesAfter} 卷（{outlineSummary.volumeOutlinesChanged} 卷更新）</p>
              </div>
              <div className="p-3 rounded-lg bg-stone-50 border border-stone-100 sm:col-span-2">
                <p className="text-xs text-stone-400">章节与章纲</p>
                <p className="font-medium text-stone-800 mt-1">{outlineSummary.chaptersBefore} → {outlineSummary.chaptersAfter} 章（{outlineSummary.chapterSummariesChanged} 章章纲变化）</p>
              </div>
            </div>
            {outlineSnapshot.storyOutline && (
              <div>
                <p className="text-xs text-stone-400 mb-1">候选总纲预览</p>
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
                <summary className="cursor-pointer text-xs font-medium text-stone-600">分卷卷纲预览（{outlineSnapshot.volumes.length} 卷）</summary>
                <div className="mt-2 space-y-2 text-xs text-stone-700">
                  {outlineSnapshot.volumes.map(v => (
                    <div key={v.id} className="bg-white rounded p-2 border border-stone-100">
                      <p className="font-semibold text-stone-800">第{v.number}卷 · {v.title}（{v.targetChapterCount} 章）</p>
                      {v.outline.trim() && <p className="mt-1 whitespace-pre-wrap leading-6 text-stone-600">{v.outline}</p>}
                    </div>
                  ))}
                </div>
              </details>
            )}
            {outlineSnapshot.chapters.some(c => c.summary.trim()) && (
              <details className="bg-stone-50 rounded-lg p-3" open={outlineSummary.chapterSummariesChanged > 0}>
                <summary className="cursor-pointer text-xs font-medium text-stone-600">章节章纲预览（{outlineSnapshot.chapters.length} 章）</summary>
                <div className="mt-2 space-y-1.5 text-xs text-stone-700 max-h-80 overflow-auto">
                  {outlineSnapshot.chapters.map(c => (
                    <div key={c.id} className="bg-white rounded p-2 border border-stone-100">
                      <p className="font-semibold text-stone-800">第{c.number}章 · {c.title}</p>
                      {c.summary.trim() && <p className="mt-0.5 text-stone-600 leading-5">{c.summary}</p>}
                    </div>
                  ))}
                </div>
              </details>
            )}
          </div>
        ) : (
          <pre className="whitespace-pre-wrap text-sm leading-7 bg-white border border-stone-200 rounded-lg p-5 font-sans">{preview(selected.payload)}</pre>
        )}
      </div> : <div className="h-full flex flex-col items-center justify-center text-stone-300"><Clock3 size={32} /><p className="text-sm mt-3">选择一个候选查看</p></div>}
    </section>
  </div>;
}
