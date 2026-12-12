import React, { useEffect, useMemo, useState } from 'react';
import { Check, ChevronDown, Clipboard, ExternalLink, Play, Trash2 } from 'lucide-react';
import type { ContextItem, ContextPack, ContextRequest, SourceExcerpt, WritingTaskType } from '../v2-types';
import { contextBuilder, contextDebugHistory, type DebugEntry } from '../services/context-builder';
import { memoryService } from '../services/memory-service';
import { useProjectSession } from '../store/ProjectStoreContext';
import SourceViewer from './SourceViewer';
import CacheDiagnostics from './CacheDiagnostics';
import { usePresetDisplay } from './PresetDisplay';

export interface ContextDebuggerProps {
  projectId: string;
  initialPack?: ContextPack;
  onNavigateSource?: (source: SourceExcerpt) => void;
}

const TASKS: Array<{ id: WritingTaskType; label: string }> = [
  { id: 'chapter_plan', label: '章节规划' }, { id: 'scene_plan', label: '场景规划' },
  { id: 'draft_scene', label: '起草场景' }, { id: 'continue_scene', label: '续写场景' },
  { id: 'rewrite_selection', label: '改写选段' }, { id: 'dialogue', label: '角色对话' },
  { id: 'continuity_review', label: '连续性审查' },
];

function ItemList({ title, items }: { title: string; items: ContextItem[] }) {
  return <details open className="border-b border-stone-100 last:border-0 py-3">
    <summary className="cursor-pointer list-none flex items-center justify-between text-sm font-medium text-stone-800"><span>{title}</span><span className="font-mono text-xs text-stone-400">{items.length}</span></summary>
    <div className="mt-2 space-y-2">{items.length ? items.map(entry => <div key={entry.id} className="border-l-2 border-stone-200 pl-3 py-1">
      <div className="flex items-center justify-between gap-3"><span className="text-xs font-medium text-stone-700">{entry.title}</span><span className="text-[11px] font-mono text-stone-400">{entry.tokens} tok · p{entry.priority}{entry.knownToPov === false ? ' · POV未知' : ''}</span></div>
      <p className="text-xs text-stone-600 leading-5 mt-1 whitespace-pre-wrap">{entry.text}</p>
      {entry.recordIds.length > 0 && <p className="text-[11px] text-stone-400 mt-1">记录：{entry.recordIds.join('、')}</p>}
    </div>) : <p className="text-xs text-stone-400">无</p>}</div>
  </details>;
}

export default function ContextDebugger({ projectId, initialPack, onNavigateSource }: ContextDebuggerProps) {
  const { label } = usePresetDisplay();
  const taskNames: Record<WritingTaskType, string> = { chapter_plan: '章構成', scene_plan: '場面設計', draft_scene: '場面の下書き',
    continue_scene: '場面の続き', rewrite_selection: '選択範囲の改稿', dialogue: '会話', continuity_review: '整合性チェック' };
  const session = useProjectSession();
  const project = session.getCurrent();
  const [pack, setPack] = useState<ContextPack | undefined>(initialPack);
  const [history, setHistory] = useState<DebugEntry[]>([]);
  const [entities, setEntities] = useState<Array<{ id: string; name: string; type: string }>>([]);
  const [taskType, setTaskType] = useState<WritingTaskType>('draft_scene');
  const [chapterId, setChapterId] = useState(project?.chapters[0]?.id ?? '');
  const [povEntityId, setPovEntityId] = useState('');
  const [participantIds, setParticipantIds] = useState<Set<string>>(new Set());
  const [instruction, setInstruction] = useState('');
  const [disclosure, setDisclosure] = useState<ContextRequest['disclosure']>('pov_plus_tagged');
  const [timelineId, setTimelineId] = useState('main');
  const [storyOrderText, setStoryOrderText] = useState('');
  const [cutoffChapterText, setCutoffChapterText] = useState('');
  const [isFlashback, setIsFlashback] = useState(false);
  const [tokenBudget, setTokenBudget] = useState(6000);
  const [reserveForOutput, setReserveForOutput] = useState(1800);
  const [settings, setSettings] = useState(contextDebugHistory.getSettings());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [copied, setCopied] = useState(false);
  const [sourcePreview, setSourcePreview] = useState<SourceExcerpt>();

  useEffect(() => {
    let cancelled = false;
    setHistory(contextDebugHistory.list(projectId));
    void (async () => {
      await session.saveNow();
      return memoryService.listEntities(projectId);
    })().then(rows => { if (!cancelled) setEntities(rows.map(row => ({ id: row.id, name: row.canonicalName, type: row.type }))); })
      .catch(loadError => {
        if (cancelled) return;
        setError(loadError instanceof Error ? loadError.message : '无法读取实体');
        session.onError(loadError);
      });
    return () => { cancelled = true; };
  }, [projectId, session]);

  const characterEntities = useMemo(() => entities.filter(entity => entity.type === 'character'), [entities]);

  const build = async () => {
    setBusy(true);
    setError('');
    try {
      const parsedOrder = storyOrderText.trim() !== '' ? Number(storyOrderText) : NaN;
      const parsedCutoffChapter = cutoffChapterText.trim() !== '' ? Number(cutoffChapterText) : NaN;
      const request: ContextRequest = {
        projectId, taskType, chapterId: chapterId || undefined, povEntityId: povEntityId || undefined,
        participantEntityIds: [...participantIds], userInstruction: instruction.trim(), tokenBudget,
        reserveForOutput, disclosure,
        storyTime: Number.isFinite(parsedOrder) ? { timelineId: timelineId.trim() || 'main', order: Math.trunc(parsedOrder) } : undefined,
        isFlashback: isFlashback || undefined,
        cutoffChapterNumber: Number.isFinite(parsedCutoffChapter) ? Math.trunc(parsedCutoffChapter) : undefined,
      };
      const next = await session.runExclusive(async () => {
        await session.saveNow();
        return contextBuilder.buildContext(request);
      });
      setPack(next);
      setHistory(contextDebugHistory.list(projectId));
    } catch (buildError) {
      setError(buildError instanceof Error ? buildError.message : '上下文构建失败');
      session.onError(buildError);
    } finally { setBusy(false); }
  };

  const copyPrompt = async () => {
    if (!pack) return;
    try {
      await navigator.clipboard.writeText(pack.promptPreview);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch { setError('浏览器未允许复制，请在提示词框内手动选择。'); }
  };

  const updateHistorySettings = (next: Partial<{ enabled: boolean; maxEntries: number; fullText: boolean }>) => {
    setSettings(contextDebugHistory.setSettings(next));
    setHistory(contextDebugHistory.list(projectId));
  };

  return <div className="h-full overflow-auto bg-stone-50">
    <header className="px-6 py-5 border-b border-stone-200 bg-white">
      <h2 className="font-semibold text-stone-900">上下文调试器</h2>
      <p className="text-xs text-stone-500 mt-1">检查发送给模型的事实、知识边界、预算与完整提示词</p>
    </header>
    <CacheDiagnostics projectId={projectId}/>

    <div className="grid grid-cols-1 xl:grid-cols-[320px_minmax(0,1fr)] min-h-[calc(100vh-150px)]">
      <aside className="bg-white border-r border-stone-200 p-5 space-y-4">
        <label className="block"><span className="text-xs font-medium text-stone-600">任务</span><select value={taskType} onChange={event => setTaskType(event.target.value as WritingTaskType)} className="mt-1 w-full border border-stone-300 rounded px-3 py-2 text-sm bg-white">{TASKS.map(task => <option key={task.id} value={task.id}>{label(task.label, taskNames[task.id])}</option>)}</select></label>
        <label className="block"><span className="text-xs font-medium text-stone-600">章节</span><select value={chapterId} onChange={event => setChapterId(event.target.value)} className="mt-1 w-full border border-stone-300 rounded px-3 py-2 text-sm bg-white"><option value="">不指定</option>{project?.chapters.map(chapter => <option key={chapter.id} value={chapter.id}>{chapter.number}. {chapter.title || '未命名章节'}</option>)}</select></label>
        <label className="block"><span className="text-xs font-medium text-stone-600">POV 角色</span><select value={povEntityId} onChange={event => {
          setPovEntityId(event.target.value); if (event.target.value) setParticipantIds(previous => new Set(previous).add(event.target.value));
        }} className="mt-1 w-full border border-stone-300 rounded px-3 py-2 text-sm bg-white"><option value="">不指定</option>{characterEntities.map(entity => <option key={entity.id} value={entity.id}>{entity.name}</option>)}</select></label>
        <fieldset><legend className="text-xs font-medium text-stone-600 mb-1">参与角色</legend><div className="max-h-36 overflow-auto border border-stone-200 rounded p-2 space-y-1">{characterEntities.length ? characterEntities.map(entity => <label key={entity.id} className="flex items-center gap-2 text-xs text-stone-700 py-1"><input type="checkbox" checked={participantIds.has(entity.id)} onChange={event => setParticipantIds(previous => {
          const next = new Set(previous); if (event.target.checked) next.add(entity.id); else next.delete(entity.id); return next;
        })} /> {entity.name}</label>) : <p className="text-xs text-stone-400">尚无角色实体</p>}</div></fieldset>
        <label className="block"><span className="text-xs font-medium text-stone-600">披露模式</span><select value={disclosure} onChange={event => setDisclosure(event.target.value as ContextRequest['disclosure'])} className="mt-1 w-full border border-stone-300 rounded px-3 py-2 text-sm bg-white"><option value="pov_only">{label('严格限知', '一元視点')}</option><option value="pov_plus_tagged">{label('限知＋伏笔标记', '伏線付き')}</option><option value="omniscient">{label('全知', '全知視点')}</option></select></label>
        <div className="p-3 rounded border border-stone-200 bg-stone-50/70 space-y-2">
          <label className="flex items-center gap-2 text-xs font-medium text-stone-700 cursor-pointer">
            <input type="checkbox" checked={isFlashback} onChange={e => setIsFlashback(e.target.checked)} />
            <span>回忆 / 时间点截断调试</span>
          </label>
          <div className="grid grid-cols-3 gap-2">
            <input aria-label="时间线" value={timelineId} onChange={e => setTimelineId(e.target.value)} placeholder="main" className="border border-stone-300 rounded px-2 py-1 text-xs bg-white" />
            <input aria-label="故事时刻序号" type="number" value={storyOrderText} onChange={e => setStoryOrderText(e.target.value)} placeholder="时刻序号" className="border border-stone-300 rounded px-2 py-1 text-xs bg-white" />
            <input aria-label="截止章号" type="number" value={cutoffChapterText} onChange={e => setCutoffChapterText(e.target.value)} placeholder="截止章号" className="border border-stone-300 rounded px-2 py-1 text-xs bg-white" />
          </div>
        </div>
        <div className="grid grid-cols-2 gap-3"><label><span className="text-xs font-medium text-stone-600">提示预算</span><input type="number" min={256} step={256} value={tokenBudget} onChange={event => setTokenBudget(Number(event.target.value))} className="mt-1 w-full border border-stone-300 rounded px-2 py-2 text-sm" /></label><label><span className="text-xs font-medium text-stone-600">输出预留</span><input type="number" min={0} step={256} value={reserveForOutput} onChange={event => setReserveForOutput(Number(event.target.value))} className="mt-1 w-full border border-stone-300 rounded px-2 py-2 text-sm" /></label></div>
        <label className="block"><span className="text-xs font-medium text-stone-600">作者指令</span><textarea value={instruction} onChange={event => setInstruction(event.target.value)} rows={4} className="mt-1 w-full border border-stone-300 rounded px-3 py-2 text-sm resize-y" placeholder="说明这次生成要完成什么" /></label>
        <button type="button" onClick={() => void build()} disabled={busy || !instruction.trim() || (disclosure !== 'omniscient' && !povEntityId)} className="btn-primary w-full justify-center text-sm"><Play size={14} /> {busy ? '构建中…' : '构建上下文'}</button>
        {disclosure !== 'omniscient' && !povEntityId && <p className="text-xs text-amber-700">限知模式必须选择 POV 角色。</p>}
        {error && <p role="alert" className="text-xs text-rose-700 bg-rose-50 border border-rose-200 rounded p-2">{error}</p>}

        <div className="pt-4 border-t border-stone-200">
          <div className="flex items-center justify-between"><h3 className="text-xs font-medium text-stone-700">调试记录</h3><label className="flex items-center gap-1.5 text-xs text-stone-500"><input type="checkbox" checked={settings.enabled} onChange={event => updateHistorySettings({ enabled: event.target.checked })} />保留</label></div>
          <label className="flex items-center justify-between mt-2 text-xs text-stone-500"><span>最近条数</span><input aria-label="调试记录条数" type="number" min={1} max={100} value={settings.maxEntries} onChange={event => updateHistorySettings({ maxEntries: Number(event.target.value) })} className="w-16 border border-stone-300 rounded px-2 py-1" /></label>
          <label className="mt-2 block text-xs text-stone-600"><input type="checkbox" checked={!!settings.fullText} onChange={e => updateHistorySettings({ fullText: e.target.checked })}/> 本机保留完整提示词和正文</label>
          <div className="mt-2 max-h-44 overflow-auto space-y-1">{history.map((entry, index) => <button key={`${entry.request.taskType}:${index}`} disabled={!('promptPreview' in entry)} type="button" onClick={() => 'promptPreview' in entry && setPack(entry)} className="w-full text-left px-2 py-1.5 rounded hover:bg-stone-100 text-xs text-stone-600"><span className="font-medium">{TASKS.find(task => task.id === entry.request.taskType)?.label}</span><span className="float-right font-mono text-stone-400">{entry.budget.used}</span><span className="block truncate text-stone-400 mt-0.5">{'promptPreview' in entry ? entry.request.userInstruction : '仅统计'}</span></button>)}</div>
          {history.length > 0 && <button type="button" onClick={() => { contextDebugHistory.clear(projectId); setHistory([]); }} className="mt-2 inline-flex items-center gap-1 text-xs text-stone-500 hover:text-rose-700"><Trash2 size={12} /> 清空记录</button>}
        </div>
      </aside>

      <main className="p-6 min-w-0">
        {!pack ? <div className="h-full min-h-80 flex items-center justify-center text-sm text-stone-400">构建一次上下文，或选择左侧历史记录</div> : <div className="max-w-5xl mx-auto space-y-5">
          <section className={`border rounded bg-white p-4 ${pack.budgetExceeded ? 'border-rose-300' : 'border-stone-200'}`}>
            <div className="flex items-start justify-between gap-4"><div><h3 className="text-sm font-medium text-stone-900">预算</h3><p className="text-xs text-stone-500 mt-1">提示词 {pack.budget.used} / {pack.budget.total} tokens · 输出预留 {pack.budget.reserveForOutput}</p></div>{pack.budgetExceeded && <span className="text-xs font-medium text-rose-700">硬约束超预算，必须中止生成</span>}</div>
            <div className="h-2 bg-stone-100 rounded mt-3 overflow-hidden"><div className={`h-full ${pack.budgetExceeded ? 'bg-rose-600' : 'bg-emerald-600'}`} style={{ width: `${Math.min(100, (pack.budget.used / pack.budget.total) * 100)}%` }} /></div>
            <div className="flex flex-wrap gap-x-4 gap-y-1 mt-3 text-[11px] text-stone-500">{Object.entries(pack.budget.bySection).map(([section, tokens]) => <span key={section}>{section}: <b className="font-mono font-normal">{tokens}</b></span>)}</div>
          </section>

          <section className="bg-white border border-stone-200 rounded px-4">
            <ItemList title="硬约束与正典" items={pack.hardConstraints} />
            <ItemList title={`POV 认知 · ${pack.pov.name}`} items={pack.pov.knowledge} />
            <ItemList title="相关人物" items={pack.characters} />
            <ItemList title="相关事件" items={pack.events} />
            <ItemList title="关系" items={pack.relationships} />
            <ItemList title="剧情线" items={pack.threads} />
            <ItemList title="动态技法" items={pack.techniques} />
          </section>

          <details open className="bg-white border border-stone-200 rounded p-4"><summary className="cursor-pointer list-none flex items-center justify-between text-sm font-medium"><span>原文证据</span><span className="font-mono text-xs text-stone-400">{pack.excerpts.length}</span></summary><div className="mt-3 divide-y divide-stone-100">{pack.excerpts.map((excerpt, index) => <div key={`${excerpt.documentVersionId}:${excerpt.paragraphIndex}:${index}`} className="py-3 first:pt-0 last:pb-0"><div className="flex items-center justify-between gap-3"><span className="text-xs text-stone-500">{excerpt.chapterTitle} · 段落 {excerpt.paragraphIndex} · {excerpt.startOffset}-{excerpt.endOffset}{(excerpt as SourceExcerpt & { knownToPov?: boolean }).knownToPov === false ? ' · POV未知' : ''}</span><button type="button" title="跳转原文" onClick={() => onNavigateSource ? onNavigateSource(excerpt) : setSourcePreview(excerpt)} className="p-1 text-rose-700"><ExternalLink size={14} /></button></div><p className="text-xs text-stone-700 leading-5 mt-1 whitespace-pre-wrap">{excerpt.text}</p></div>)}</div></details>

          <details className="bg-white border border-stone-200 rounded p-4"><summary className="cursor-pointer list-none flex items-center justify-between text-sm font-medium"><span>裁剪项与检索轨迹</span><ChevronDown size={15} /></summary><div className="mt-3 grid md:grid-cols-2 gap-6"><div><h4 className="text-xs font-medium text-stone-600 mb-2">被裁项 {pack.dropped.length}</h4>{pack.dropped.map((entry, index) => <p key={`${entry.itemId}:${index}`} className="text-xs text-stone-500 py-1">{entry.title} · {entry.tokens} tok · {entry.reason}</p>)}</div><div><h4 className="text-xs font-medium text-stone-600 mb-2">检索轨迹</h4>{pack.trace.steps.map((step, index) => <p key={`${step.stage}:${index}`} className="text-xs text-stone-500 py-1">{step.stage} · 命中 {step.hits} / 保留 {step.kept} · {step.ms.toFixed(1)}ms<span className="block truncate text-stone-400">{step.query}</span></p>)}</div></div></details>

          <section className="bg-white border border-stone-200 rounded p-4"><div className="flex items-center justify-between gap-3 mb-3"><div><h3 className="text-sm font-medium">最终完整提示词</h3><p className="text-xs text-stone-400 mt-1">预算以此处完整内容重新估算</p></div><button type="button" onClick={() => void copyPrompt()} className="btn-ghost text-xs gap-1">{copied ? <Check size={13} /> : <Clipboard size={13} />}{copied ? '已复制' : '复制'}</button></div><textarea readOnly aria-label="最终完整提示词" value={pack.promptPreview} className="w-full h-[420px] border border-stone-200 rounded bg-stone-50 p-4 font-mono text-xs leading-5 resize-y" /></section>
        </div>}
      </main>
    </div>

    {sourcePreview && <SourceViewer source={sourcePreview} onClose={() => setSourcePreview(undefined)} />}
  </div>;
}

