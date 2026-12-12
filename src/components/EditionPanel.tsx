import React, { useEffect, useState } from 'react';
import { BookOpen, Check, Download, History, Languages, RotateCcw, Save, SearchCheck, X } from 'lucide-react';
import { z } from 'zod';
import type { Chapter, Project, SpeechOccasion } from '../types';
import type { AICandidate, EditionRevision } from '../v2-types';
import { db } from '../database/db';
import { editionPayloadSchema } from '../database/schemas';
import { sha256Sync } from '../database/hash';
import { consumeGenerationResults, genWithMeta, resolveLLMProfile } from '../llm';
import { analysisSlot } from '../services/cache-telemetry';
import { cacheLabel } from '../services/llm-usage';
import { projectRepository } from '../database/project-repository';
import CostEstimate from './CostEstimate';
import { extractJSON } from '../generation';
import { candidateService } from '../services/candidate-service';
import { estimateTokens } from '../services/context-builder';
import { acceptEdition, beginEdition, editionHistory, proposeEdition, saveEdition, verifyEdition, type TextRange } from '../services/edition-service';
import { editionModes, localWarnings, readFindings, reviewPrompt, termsFor, translationPrompt, type EditionMode, type ReviewPass } from '../utils/edition-prompts';
import { occasions } from '../utils/character-voice';
import { useProjectSession } from '../store/ProjectStoreContext';
import { useAIActivity } from './AIActivity';
import { usePresetDisplay } from './PresetDisplay';
import GlossaryEditor from './GlossaryEditor';
import CandidateExplanation from './CandidateExplanation';

function download(title: string, text: string) {
  const a = document.createElement('a');
  a.download = `${title.replace(/[\\/:*?"<>|]/g, '_')}.txt`;
  a.href = URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' }));
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

function selection(field: HTMLTextAreaElement, original: string) {
  const offset = (n: number) => {
    let i = 0;
    for (let j = 0; j < n; j++) i += original[i] === '\r' && original[i + 1] === '\n' ? 2 : 1;
    return i;
  };
  return field.selectionStart === field.selectionEnd ? undefined : { start: offset(field.selectionStart), end: offset(field.selectionEnd) };
}

type Props = { project: Project; onChange: (project: Project) => void };
export default function EditionPanel({ project, onChange }: Props) {
  const [chapterId, setChapterId] = useState('');
  const chapter = project.chapters.find(c => c.id === chapterId) ?? project.chapters[0];
  const { label } = usePresetDisplay();
  const original = project.lang === 'ja';
  const [sampleLang, setSampleLang] = useState<'ja' | 'zh'>('ja');
  const [bookPreview, setBookPreview] = useState('');
  const session = useProjectSession();
  async function preview(lang: 'ja' | 'zh') {
    if (!original) {
      const unsaved = project.chapters.find(c => sessionStorage.getItem(`edition-draft:${project.id}:${c.id}`) !== null);
      if (unsaved) throw new Error(`第 ${unsaved.number} 章还有未保存的日文编辑，请先处理草稿。`);
    }
    const rows = await db.editionRevisions.where('projectId').equals(project.id).sortBy('revision');
    const editions = new Map(rows.map(row => [row.chapterId, row.content]));
    const texts = project.chapters.map(c => lang === project.lang ? c.content : editions.get(c.id));
    if (texts.some(t => !t?.trim())) throw new Error('部分章节尚无已保存稿件，整书导出已停止。');
    setBookPreview(texts.join('\n\n\n'));
  }
  return <div className="h-full overflow-auto bg-white px-5 py-4 text-sm text-stone-700 scrollbar-thin">
    <div className="mx-auto max-w-6xl">
      <div className="flex flex-wrap items-center gap-3 border-b border-stone-200 pb-3">
        <h2 className="flex items-center gap-2 text-base font-semibold"><Languages size={18}/>{original ? label('日文审稿', '日本語校正') : label('双语对照', '対訳')}</h2>
        {chapter && <select aria-label="对照章节" className="field-input" style={{ width: 'min(300px,100%)' }} value={chapter.id} onChange={e => setChapterId(e.target.value)}>
          {project.chapters.map(c => <option key={c.id} value={c.id}>第 {c.number} 章 · {c.title}</option>)}
        </select>}
        <button className="btn-ghost ml-auto text-xs" disabled={!chapter} onClick={() => void preview('ja').catch(session.onError)}><BookOpen size={14}/>日文发布预览</button>
        {!original && <button className="btn-ghost text-xs" disabled={!chapter} onClick={() => download(`${project.title}_zh`, project.chapters.map(c => c.content).join('\n\n\n'))}><Download size={14}/>中文全书</button>}
      </div>
      {bookPreview && <section className="border-b border-stone-200 py-3">
        <div className="flex items-center gap-3"><button className="btn-ghost" onClick={() => download(`${project.title}_ja`, bookPreview)}><Download size={14}/>日文全书</button>
          <button aria-label="关闭发布预览" onClick={() => setBookPreview('')}><X size={15}/></button></div>
        <article lang="ja" className="mx-auto my-3 max-h-96 max-w-2xl overflow-auto whitespace-pre-wrap break-words font-serif text-base leading-loose">{bookPreview}</article>
      </section>}
      {!original && <GlossaryEditor project={project} onChange={onChange}/>}
      <details className="border-b border-stone-200 py-3 text-xs"><summary className="cursor-pointer">{label('作者文风样本', '文体見本')}</summary>
        <div className="my-2 flex items-center gap-3">{(['zh','ja'] as const).map(lang => <button key={lang} className={lang === sampleLang ? 'text-rose-700 font-medium' : ''} aria-pressed={lang === sampleLang} onClick={() => setSampleLang(lang)}>{lang === 'ja' ? '日文' : '中文'}</button>)}
          <span>{project.writingSamples?.[sampleLang]?.length ?? 0} / 2000</span></div>
        <textarea className="field-input" aria-label="作者文风样本" rows={4} maxLength={2000} value={project.writingSamples?.[sampleLang] ?? ''}
          onChange={e => onChange({ ...project, writingSamples: { ...project.writingSamples, [sampleLang]: e.target.value } })}/>
      </details>
      {chapter ? <ChapterEdition key={`${project.id}:${chapter.id}:${project.lang}`} project={project} chapter={chapter} invalidate={() => setBookPreview('')}/>
        : <p className="py-8 text-stone-500">暂无章节</p>}
    </div>
  </div>;
}

function ChapterEdition({ project, chapter, invalidate }: { project: Project; chapter: Chapter; invalidate: () => void }) {
  const { label } = usePresetDisplay();
  const session = useProjectSession();
  const activity = useAIActivity();
  const original = project.lang === 'ja';
  const [history, setHistory] = useState<EditionRevision[]>([]);
  const [oldSource, setOldSource] = useState('');
  const [candidates, setCandidates] = useState<AICandidate[]>([]);
  const [draft, setDraft] = useState('');
  const [recovered, setRecovered] = useState<string>();
  const [ready, setReady] = useState(false);
  const [tick, setTick] = useState(0);
  const [mode, setMode] = useState<EditionMode>('natural');
  const [occasion, setOccasion] = useState<SpeechOccasion>('general');
  const [sceneId, setSceneId] = useState('');
  const [instruction, setInstruction] = useState('');
  const [sourceRange, setSourceRange] = useState<TextRange>();
  const [targetRange, setTargetRange] = useState<TextRange>();
  const [job, setJob] = useState<'translate' | ReviewPass>('translate');
  const [preview, setPreview] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [checks, setChecks] = useState<Partial<Record<ReviewPass, string>>>({});
  const current = history[0];
  const saved = original ? chapter.content : current?.content ?? '';
  const dirty = !original && draft !== saved;
  const sourceChanged = !!current && oldSource !== chapter.content;
  const key = `edition-draft:${project.id}:${chapter.id}`;
  const terms = termsFor(project, chapter, chapter.content);
  const warnings = localWarnings(original ? '' : chapter.content, original ? saved : draft, terms);
  const alternatives = new Map<string, { mode: EditionMode; text: string; id: string }[]>();
  for (const c of candidates) {
    const parsed = editionPayloadSchema.safeParse(c.payload);
    if (!parsed.success || parsed.data.mode === 'proofread') continue;
    const { base, mode, replacement } = parsed.data;
    const key = JSON.stringify([base.projectHash, base.source.documentVersionId, base.source.startOffset, base.source.endOffset, base.targetId, base.range.start, base.range.end]);
    const group = alternatives.get(key) ?? [];
    group.push({ mode, text: replacement, id: c.id });
    alternatives.set(key, group);
  }
  const report = (e: unknown) => setError(e instanceof Error ? e.message : '操作失败');
  useEffect(() => {
    let active = true;
    async function load() {
      const [rows, all] = await Promise.all([editionHistory(project.id, chapter.id), candidateService.list(project.id, ['pending'])]);
      const source = rows[0] && await db.documentVersions.get(rows[0].source.documentVersionId);
      if (!active) return;
      setOldSource(source?.projectId === project.id && source.chapterId === chapter.id ? source.content : '');
      setHistory(rows);
      setCandidates(all.filter(c => c.targetId === chapter.id && (original ? c.taskType === 'jp_original_review' && c.targetType === 'chapter' : c.targetType === 'edition')));
      let text = rows[0]?.content ?? '';
      try {
        const recovery = JSON.parse(sessionStorage.getItem(key) ?? 'null');
        if (recovery && typeof recovery.text === 'string') {
          if (recovery.id === rows[0]?.id && recovery.hash === sha256Sync(chapter.content)) {
            text = recovery.text;
            setNotice('已恢复未保存的编辑。');
          } else setRecovered(recovery.text);
        }
      } catch { setNotice('浏览器临时草稿不可用，请及时保存修订。'); }
      setDraft(text); setReady(true);
    }
    void load().catch(report);
    return () => { active = false; };
  }, [project.id, chapter.id, key, tick, original]);

  const edit = (text: string) => {
    invalidate(); setDraft(text); setPreview(false); setTargetRange(undefined); setChecks({});
    try {
      if (text === saved) sessionStorage.removeItem(key);
      else sessionStorage.setItem(key, JSON.stringify({ text, id: current?.id, hash: sha256Sync(chapter.content) }));
    } catch { setNotice('临时草稿不可用，请及时保存修订。'); }
  };
  async function locked<T>(work: () => Promise<T>) {
    return session.runExclusive(async () => {
      await session.saveNow();
      const value = await work();
      await session.reload();
      return value;
    });
  }
  function refresh(message: string, clear = false) {
    if (clear) {
      try { sessionStorage.removeItem(key); } catch { setError('临时草稿未清理'); }
      setChecks({}); invalidate();
    }
    setPreview(false); setSourceRange(undefined); setTargetRange(undefined);
    setReady(false); setTick(n => n + 1); setNotice(message);
  }
  async function save(restoreId?: string) {
    setError('');
    await locked(async () => {
      const base = await beginEdition(project.id, chapter.id, chapter.content, current?.id);
      await saveEdition(base, draft, restoreId);
    });
    refresh(restoreId ? '已恢复为新的修订。' : '已保存日文修订。', true);
  }
  async function decide(c: AICandidate, accept: boolean) {
    setError('');
    await locked(async () => {
      if (c.projectId !== project.id || c.targetId !== chapter.id) throw new Error('候选章节不匹配');
      if (!accept) return candidateService.reject(c.id);
      if (original) await candidateService.accept(c.id);
      else await acceptEdition(project.id, c.id);
    });
    refresh(accept ? '已接受并创建新修订，其余同基准建议须重新核对。' : '已拒绝候选。', accept);
  }
  const partial = !!(sourceRange || targetRange);
  const source = sourceRange ? chapter.content.slice(sourceRange.start, sourceRange.end) : chapter.content;
  const surroundings = targetRange ? `${saved.slice(Math.max(0, targetRange.start - 180), targetRange.start)}【差し替え箇所】${saved.slice(targetRange.end, targetRange.end + 180)}` : '';
  const prompt = !preview || !chapter.content.trim() || (job === 'translate' ? !source.trim() : !saved.trim()) ? '' : job === 'translate'
    ? translationPrompt(project, chapter, source, mode, occasion, instruction, surroundings, sceneId)
    : reviewPrompt(job, saved, chapter.content, terms);
  const output = job === 'translate' ? Math.min(32000, Math.max(2048, source.length * 3 + 800)) : 6000;
  const moduleKey = job === 'translate' ? 'writing' : 'review';
  const profile = resolveLLMProfile(moduleKey);
  const model = profile?.model;
  const reviewCache = () => job === 'translate' || !prompt ? undefined : analysisSlot(project.id, job,
    JSON.stringify([chapter.id, current?.id, chapter.content, prompt]), resolveLLMProfile(moduleKey));
  const reusable = reviewCache()?.available();
  function prepare(next: typeof job) {
    setNotice(''); setError('');
    if (!chapter.content.trim()) return setError('原文为空。');
    if (next === 'translate' && partial && !(sourceRange && targetRange)) return setError('局部重译须同时选择原文和已有译稿。');
    if (next === 'translate' && !source.trim()) return setError('原文为空。');
    if (next !== 'translate' && !saved.trim()) return setError('暂无日文稿。');
    setJob(next); setPreview(true);
  }
  async function send(local = false) {
    const release = activity.begin(job === 'translate' ? '正在生成日文候选' : '正在审校日文', { chapterId: chapter.id, volumeId: chapter.volumeId });
    if (!release) return;
    setError(''); setNotice('');
    try {
      const base = await locked(async () => {
        const hash = await db.transaction('r', db.tables, async () => {
          const latest = await projectRepository.loadView(project.id);
          const row = latest?.chapters.find(c => c.id === chapter.id);
          if (!latest || !row || latest.lang !== project.lang || row.content !== chapter.content) throw new Error('原稿已变化，请重新预览。');
          const checked = job === 'translate' ? translationPrompt(latest, row, source, mode, occasion, instruction, surroundings, sceneId)
            : reviewPrompt(job, saved, row.content, termsFor(latest, row, row.content));
          if (checked !== prompt) throw new Error('请求材料已变化，请重新预览。');
          return (await db.projects.get(project.id))!.aggregateHash;
        });
        return beginEdition(project.id, chapter.id, chapter.content, current?.id,
          job === 'translate' ? sourceRange : undefined, job === 'translate' ? targetRange : undefined, hash);
      });
      release.signal.throwIfAborted();
      const cache = reviewCache();
      if (local && job !== 'translate') {
        const summary = await locked(async () => {
          await verifyEdition(base, original);
          return cache?.read();
        });
        if (!summary) throw new Error('本地审校记录已失效，未发送请求。请重新确认。');
        setChecks(old => ({ ...old, [job]: summary }));
        refresh(`本地复用：${summary}。未调用接口，已处理的建议不会重新出现。`);
        return;
      }
      const response = await genWithMeta(prompt, output, release.signal, undefined, moduleKey, true);
      release.signal.throwIfAborted();
      const info = consumeGenerationResults();
      if (response.finishReason === 'length' || response.finishReason === 'content_filter') throw new Error('模型返回不完整，请缩小范围重试。');
      const raw = response.text.trim();
      if (job === 'translate') {
        const result = mode === 'adapt' ? z.object({ text: z.string().min(1), changes: z.array(z.string()) }).parse(extractJSON(raw)) : { text: raw, changes: [] };
        if (/^(```|\{\s*"|【翻訳対象】)/.test(result.text.trim())) throw new Error('返回内容含格式标记，请重新生成日文正文。');
        await locked(() => proposeEdition(base, result.text, mode, info, result.changes.join('\n')));
        refresh('译稿候选已生成，等待确认。');
      } else {
        const findings = readFindings(raw, saved);
        await locked(() => db.transaction('rw', [db.projects, db.chapters, db.documentVersions, db.aiCandidates, db.editionRevisions], async () => {
          await verifyEdition(base, original);
          const pending = await db.aiCandidates.where('targetId').equals(chapter.id).and(c => c.projectId === project.id && c.status === 'pending'
            && c.baseVersionId === base.source.documentVersionId && c.taskType === (original ? 'jp_original_review' : 'jp_proofread')).toArray();
          const seen = new Set<string>();
          for (const candidate of pending) {
            const proposal = editionPayloadSchema.safeParse(candidate.payload);
            if (proposal.success && proposal.data.base.targetId === base.targetId && proposal.data.base.projectHash === base.projectHash) {
              const { start, end } = proposal.data.base.range;
              seen.add(JSON.stringify([saved.slice(start, end), proposal.data.replacement]));
            } else if (original) {
              const edit = z.object({ quote: z.string(), replacement: z.string() }).safeParse(candidate.payload);
              if (edit.success) seen.add(JSON.stringify([edit.data.quote, edit.data.replacement]));
            }
          }
          let first = true;
          for (const item of findings) {
            const id = JSON.stringify([item.quote, item.replacement]);
            if (seen.has(id)) continue;
            seen.add(id);
            const telemetry = first ? info : { modelInfo: info.modelInfo };
            first = false;
            const start = saved.indexOf(item.quote);
            const end = start + item.quote.length;
            const note = `${item.risk === 'high' ? '高风险' : '建议'} · ${item.reason}`;
            if (original) {
              await candidateService.create({ projectId: project.id, targetType: 'chapter', targetId: chapter.id, taskType: 'jp_original_review',
                baseVersionId: base.source.documentVersionId, baseContentHash: base.sourceHash,
                payload: { content: saved.slice(0, start) + item.replacement + saved.slice(end), note, quote: item.quote, replacement: item.replacement }, ...telemetry });
            } else {
              await proposeEdition({ ...base, partial: true, range: { start, end } }, item.replacement, 'proofread', telemetry, note);
            }
          }
        }));
        const summary = findings.length ? `上次发现 ${findings.length} 处疑点` : '未发现问题';
        cache?.save(summary);
        setChecks(old => ({ ...old, [job]: summary }));
        refresh(findings.length ? '请逐条核对审校建议。' : '本次未发现问题。');
      }
    } catch (e) {
      if (job !== 'translate') setChecks(old => ({ ...old, [job]: release.signal.aborted ? '已取消' : '检查失败' }));
      if (!release.signal.aborted) report(e);
    } finally { release(); }
  }

  return <section className="py-3">
    {recovered !== undefined && <details className="mb-3 bg-amber-50 p-3 text-xs"><summary>发现旧基准草稿 · 未覆盖现稿</summary>
      <p className="my-2 whitespace-pre-wrap break-words">{recovered}</p>
      <button className="btn-ghost" disabled={dirty} onClick={() => { edit(recovered); setRecovered(undefined); }}><RotateCcw size={14}/>载入为未保存编辑</button>
      <button className="btn-ghost" disabled={dirty} onClick={() => { edit(saved); setRecovered(undefined); }}><X size={14}/>丢弃旧草稿</button>
    </details>}
    <div className="mb-3 flex flex-wrap items-center gap-2 text-xs">
      {!original && <>
        <select aria-label="日文化模式" className="field-input" style={{ width: 'auto', maxWidth: '100%' }} value={mode} onChange={e => setMode(e.target.value as EditionMode)}>
          {Object.entries(editionModes).map(([id, pair]) => <option key={id} value={id}>{label(pair[0], pair[1])}</option>)}
        </select>
        {chapter.scenes.length > 1 && <select aria-label="声线参考场景" className="field-input" style={{ width: 'auto', maxWidth: '100%' }} value={sceneId} onChange={e => { setSceneId(e.target.value); setOccasion('general'); }}>
          <option value="">不指定参考场景</option>{chapter.scenes.map(s => <option key={s.id} value={s.id}>{s.title}</option>)}
        </select>}
        <select aria-label="译稿称呼场合" className="field-input" style={{ width: 'auto' }} value={occasion} onChange={e => setOccasion(e.target.value as SpeechOccasion)}>
          {Object.entries(occasions).map(([id, pair]) => <option key={id} value={id}>{label(pair[0], pair[1])}</option>)}
        </select>
        <button className="btn-primary" disabled={!ready || dirty || !chapter.content.trim()} onClick={() => prepare('translate')}><Languages size={14}/>{partial ? '预览选区重译' : '预览整章日文化'}</button>
        {partial && <button className="btn-ghost" onClick={() => { setSourceRange(undefined); setTargetRange(undefined); setPreview(false); }}><X size={13}/>清除选区</button>}
      </>}
      <span className="ml-auto text-stone-500">{original ? '日文原创' : dirty ? '未保存编辑' : current ? `日文修订 ${current.revision}${current.partial ? ' · 局部对齐' : ''}` : '未生成'}</span>
    </div>
    {sourceChanged && <details className="mb-3 bg-amber-50 p-3 text-xs text-amber-900"><summary className="cursor-pointer">{dirty || current.reason === 'manual' ? '双边变更' : '原文已变'} · 查看旧原文</summary><p className="mt-2 whitespace-pre-wrap">{oldSource}</p></details>}
    {!original && <input className="field-input mb-3" aria-label="日文化要求" value={instruction} placeholder="本次日文化要求（可选）" onChange={e => setInstruction(e.target.value)}/>}
    <div className="grid gap-4" style={{ gridTemplateColumns: 'repeat(auto-fit,minmax(min(100%,320px),1fr))' }}>
      {!original && <div className="min-w-0"><div className="mb-1 flex h-8 items-center gap-2 text-xs"><strong>中文原稿</strong> · {sourceRange ? `选中 ${source.length}` : chapter.content.length} 字
        <button className="ml-auto" title="导出本章中文" aria-label="导出本章中文" onClick={() => download(`${chapter.title}_zh`, chapter.content)}><Download size={15}/></button></div>
        <textarea readOnly aria-label="中文原稿" value={chapter.content} className="field-input font-serif" rows={12} style={{ lineHeight: 2, background: '#fafaf9' }} onSelect={e => { setSourceRange(selection(e.currentTarget, chapter.content)); setPreview(false); }}/>
      </div>}
      <div className="min-w-0"><div className="mb-1 flex h-8 items-center gap-2 text-xs"><strong>日文稿</strong> · {targetRange ? `选中 ${targetRange.end - targetRange.start}` : (original ? saved : draft).length} 字
        {!original && <button className="btn-ghost ml-auto" disabled={!dirty || !ready || !draft.trim() || !chapter.content.trim()} onClick={() => void save().catch(report)}><Save size={13}/>保存修订</button>}
        <button className={original ? 'ml-auto' : ''} title="导出本章日文" aria-label="导出本章日文" disabled={!saved || dirty} onClick={() => download(`${chapter.title}_ja`, saved)}><Download size={15}/></button></div>
        <textarea lang="ja" aria-label="日文稿" placeholder="暂无日文稿" readOnly={original || !ready || recovered !== undefined} value={original ? saved : draft} className="field-input font-serif" rows={12} style={{ lineHeight: 2 }}
          onChange={e => edit(e.target.value)} onSelect={e => { if (!original) { setTargetRange(selection(e.currentTarget, draft)); setPreview(false); } }}/>
      </div>
    </div>
    <div className="my-3 flex flex-wrap items-center gap-3 text-xs">
      {(['style','fidelity'] as const).filter(pass => !original || pass === 'style').map(pass => <button className="btn-ghost" key={pass} disabled={!ready || dirty || !saved.trim()} onClick={() => prepare(pass)}>
        <SearchCheck size={14}/>{pass === 'style' ? label('日文审读', '日本語校正') : label('原文核对', '原文照合')} · {checks[pass] ?? '未运行'}
      </button>)}
      {dirty && <button className="btn-ghost" onClick={() => edit(saved)}><RotateCcw size={14}/>撤销未保存编辑</button>}
    </div>
    {warnings.map((w,i) => <p className="mb-1 text-xs text-amber-800" key={i}>本地疑点 · {w}</p>)}
    {error && <p role="alert" className="my-2 break-words text-sm text-rose-700">{error}</p>}
    {notice && <p role="status" className="my-2 text-xs text-teal-700">{notice}</p>}
    {preview && prompt && <div className="my-3 border-y border-stone-200 py-3">
      <div className="flex flex-wrap items-center gap-3 text-xs"><span>{model || '未配置模型，仅预览'} · {reusable ? '可本地复用 · 重新审校需 1 次请求' : '1 次请求'} · 预计输入 {estimateTokens(prompt)} / 输出上限 {output} tokens</span>
        {reusable && <button className="btn-primary ml-auto" disabled={activity.busy || !ready || dirty} onClick={() => void send(true)}><History size={14}/>本地复用</button>}
        <button className={reusable ? 'btn-ghost' : 'btn-primary ml-auto'} disabled={activity.busy || !model || estimateTokens(prompt) > 28000 || !ready || dirty} onClick={() => void send()}>{reusable ? '重新审校（调用模型）' : '确认发送'}</button>
        <button className="btn-ghost" onClick={() => setPreview(false)}>取消</button></div>
      {estimateTokens(prompt) > 28000 && <p role="alert">输入超出预算，请缩小范围。</p>}
      <CostEstimate input={estimateTokens(prompt)} output={output} prices={profile?.prices}/>
      <details className="mt-3 text-xs"><summary className="cursor-pointer">完整提示词</summary><pre className="max-h-64 overflow-auto whitespace-pre-wrap break-words py-3 leading-relaxed">{prompt}</pre></details>
    </div>}
    {Array.from(alternatives.entries()).filter(([, rows]) => rows.length > 1).map(([group, rows]) => <details key={group} className="border-t py-3 text-xs">
      <summary className="cursor-pointer font-medium">{label('同段译稿比较', '訳文の比較')} · {rows.length}</summary>
      <div className="mt-3 grid gap-4" style={{ gridTemplateColumns: 'repeat(auto-fit,minmax(min(100%,245px),1fr))' }}>
        {rows.map((row, i) => <div key={row.id} className="min-w-0"><a className="text-teal-800 underline" href={`#proposal-${row.id}`}>{i + 1} · {label(editionModes[row.mode][0], editionModes[row.mode][1])}</a>
          <p lang="ja" className="max-h-80 overflow-auto whitespace-pre-wrap break-words py-2 font-serif text-sm leading-loose">{row.text}</p></div>)}
      </div>
    </details>)}
    {candidates.map(c => {
      const parsed = editionPayloadSchema.safeParse(c.payload);
      const proposal = parsed.success ? parsed.data : undefined;
      const correction = z.object({ note: z.string(), quote: z.string(), replacement: z.string() }).safeParse(c.payload);
      if (!proposal && !correction.success) return <p role="alert" key={c.id}>候选格式异常，无法应用。</p>;
      const note = proposal?.note ?? correction.data?.note;
      const replacement = proposal?.replacement ?? correction.data?.replacement ?? '';
      const before = proposal ? saved.slice(proposal.base.range.start, proposal.base.range.end) : correction.data?.quote;
      const outdated = c.baseContentHash !== sha256Sync(chapter.content) || (proposal && proposal.base.targetId !== current?.id);
      return <article key={c.id} id={`proposal-${c.id}`} className="border-t border-stone-200 py-4">
        <div className="flex flex-wrap items-center gap-2 text-xs"><strong>{proposal && proposal.mode !== 'proofread' ? label(editionModes[proposal.mode][0], editionModes[proposal.mode][1]) : '审校建议'}</strong>
          <span>{outdated ? '基准已变化' : '待确认'}</span>
          {(c.usage || (proposal && proposal.mode !== 'proofread')) && <span>{cacheLabel(c.usage)}</span>}
          <button className="btn-ghost ml-auto" disabled={!ready || dirty} onClick={() => void decide(c, false).catch(report)}><X size={14}/>拒绝</button>
          <button disabled={!ready || dirty || recovered !== undefined || !!outdated} className="btn-primary" onClick={() => void decide(c, true).catch(report)}><Check size={14}/>接受此项</button></div>
        {note && <p className="my-2 whitespace-pre-wrap text-amber-800">{note}</p>}
        {proposal && <details className="mt-2 text-xs"><summary className="cursor-pointer">对应原文</summary><p className="whitespace-pre-wrap">{proposal.base.source.quote}</p></details>}
        {before && <p className="mt-2 whitespace-pre-wrap break-words text-stone-500">{before}</p>}
        <p lang="ja" className="my-2 whitespace-pre-wrap break-words leading-loose text-teal-800">{replacement}</p>
        {proposal && proposal.mode !== 'proofread' && localWarnings(proposal.base.source.quote, replacement, termsFor(project, chapter, proposal.base.source.quote)).map(w => <p key={w} className="text-xs text-amber-800">{w}</p>)}
        <CandidateExplanation projectId={project.id} text={replacement}/>
      </article>;
    })}
    {history.length > 0 && <details className="border-t border-stone-200 py-3 text-xs"><summary className="cursor-pointer"><History size={14} className="inline"/> 日文修订记录 · {history.length}</summary>
      {history.map(row => <details key={row.id} className="py-2"><summary className="cursor-pointer">修订 {row.revision} · {new Date(row.createdAt).toLocaleString()} · {row.content.length} 字</summary>
        <p className="my-2 whitespace-pre-wrap break-words leading-loose">{row.content}</p>
        <button disabled={dirty || recovered !== undefined || !ready || row.id === current.id} className="btn-ghost" onClick={() => void save(row.id).catch(report)}><RotateCcw size={14}/>恢复为新修订</button>
      </details>)}
    </details>}
  </section>;
}
