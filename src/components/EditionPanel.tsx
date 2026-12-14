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
import { promptConfigStore } from '../services/prompt-config-store';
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

  return (
    <div className="flex h-full flex-col overflow-hidden bg-paper-100 text-sm text-stone-700">
      {/* 顶部工作台工具栏 */}
      <header className="flex shrink-0 flex-wrap items-center gap-3 border-b border-paper-300 bg-paper-50 px-5 py-3">
        <h2 className="flex items-center gap-2 font-serif text-base font-semibold text-stone-900">
          <Languages size={17} className="text-aiiro-600" />
          {original ? label('日文审稿', '日本語校正') : label('双语对照', '対訳')}
        </h2>
        {chapter && (
          <select
            aria-label="对照章节"
            className="field-input py-1.5 px-3 text-xs"
            style={{ width: 'min(280px, 100%)' }}
            value={chapter.id}
            onChange={e => setChapterId(e.target.value)}
          >
            {project.chapters.map(c => <option key={c.id} value={c.id}>第 {c.number} 章 · {c.title}</option>)}
          </select>
        )}
        <div className="ml-auto flex flex-wrap items-center gap-2">
          <button
            type="button"
            className="btn-ghost px-3 py-1.5 text-xs"
            disabled={!chapter}
            onClick={() => void preview('ja').catch(session.onError)}
          >
            <BookOpen size={13} /> 日文发布预览
          </button>
          {!original && (
            <button
              type="button"
              className="btn-ghost px-3 py-1.5 text-xs"
              disabled={!chapter}
              onClick={() => download(`${project.title}_zh`, project.chapters.map(c => c.content).join('\n\n\n'))}
            >
              <Download size={13} /> 中文全书
            </button>
          )}
        </div>
      </header>

      <div className="scrollbar-thin flex-1 min-h-0 overflow-auto p-4 sm:p-5">
        <div className="mx-auto max-w-[1440px] space-y-4">
          {bookPreview && (
            <section className="paper-sheet p-5">
              <div className="mb-3 flex items-center gap-3 border-b border-paper-200 pb-3">
                <span className="text-xs font-semibold text-stone-800">日文全书发布预览</span>
                <button type="button" className="btn-ghost ml-auto px-3 py-1 text-xs" onClick={() => download(`${project.title}_ja`, bookPreview)}>
                  <Download size={13} /> 下载日文全书
                </button>
                <button type="button" aria-label="关闭发布预览" onClick={() => setBookPreview('')} className="rounded p-1 text-stone-400 hover:bg-paper-200 hover:text-stone-700">
                  <X size={15} />
                </button>
              </div>
              <article lang="ja" className="scrollbar-thin mx-auto max-h-96 max-w-2xl overflow-auto whitespace-pre-wrap break-words font-serif text-base leading-loose text-stone-900">
                {bookPreview}
              </article>
            </section>
          )}

          {/* 术语表与作者文风样本轻量折叠条 */}
          <div className="paper-sheet px-4 py-2.5 space-y-2">
            {!original && <GlossaryEditor project={project} onChange={onChange} />}
            <details className="text-xs">
              <summary className="cursor-pointer py-1 font-medium text-stone-600 hover:text-stone-900">
                {label('作者文风样本', '文体見本')} · {project.writingSamples?.[sampleLang]?.length ?? 0} / 2000
              </summary>
              <div className="mt-2 space-y-2 border-t border-paper-200 pt-2">
                <div className="flex items-center gap-3">
                  {(['zh', 'ja'] as const).map(lang => (
                    <button
                      key={lang}
                      type="button"
                      className={`rounded-full px-2.5 py-0.5 text-xs ${
                        lang === sampleLang ? 'bg-rose-50 font-medium text-rose-700' : 'text-stone-500 hover:bg-paper-200'
                      }`}
                      aria-pressed={lang === sampleLang}
                      onClick={() => setSampleLang(lang)}
                    >
                      {lang === 'ja' ? '日文' : '中文'}
                    </button>
                  ))}
                  <span className="text-stone-400 tabular-nums">{project.writingSamples?.[sampleLang]?.length ?? 0} / 2000</span>
                </div>
                <textarea
                  className="field-input"
                  aria-label="作者文风样本"
                  rows={3}
                  maxLength={2000}
                  value={project.writingSamples?.[sampleLang] ?? ''}
                  onChange={e => onChange({ ...project, writingSamples: { ...project.writingSamples, [sampleLang]: e.target.value } })}
                />
              </div>
            </details>
          </div>

          {chapter ? (
            <ChapterEdition key={`${project.id}:${chapter.id}:${project.lang}`} project={project} chapter={chapter} invalidate={() => setBookPreview('')} />
          ) : (
            <div className="paper-sheet py-14 text-center text-stone-500">暂无章节</div>
          )}
        </div>
      </div>
    </div>
  );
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
    const groupKey = JSON.stringify([base.projectHash, base.source.documentVersionId, base.source.startOffset, base.source.endOffset, base.targetId, base.range.start, base.range.end]);
    const group = alternatives.get(groupKey) ?? [];
    group.push({ mode, text: replacement, id: c.id });
    alternatives.set(groupKey, group);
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
    ? translationPrompt(project, chapter, source, mode, occasion, instruction, surroundings, sceneId, promptConfigStore.getRolePrompt(project.id, project.lang, 'translator'))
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
    const release = activity.begin(job === 'translate' ? '正在生成日文候选' : '正在审校日文', { chapterId: chapter.id, volumeId: chapter.volumeId }, undefined, job === 'translate' ? 'draft' : 'review');
    if (!release) return;
    setError(''); setNotice('');
    try {
      const base = await locked(async () => {
        const hash = await db.transaction('r', db.tables, async () => {
          const latest = await projectRepository.loadView(project.id);
          const row = latest?.chapters.find(c => c.id === chapter.id);
          if (!latest || !row || latest.lang !== project.lang || row.content !== chapter.content) throw new Error('原稿已变化，请重新预览。');
          const checked = job === 'translate' ? translationPrompt(latest, row, source, mode, occasion, instruction, surroundings, sceneId, promptConfigStore.getRolePrompt(latest.id, latest.lang, 'translator'))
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

  const statusText = original
    ? '日文原创'
    : dirty
      ? '未保存编辑'
      : current
        ? `修订 v${current.revision}${current.partial ? ' · 局部对齐' : ' · 已同步'}`
        : '未生成';

  return (
    <div className="grid grid-cols-1 gap-4 xl:grid-cols-[minmax(0,1fr)_360px] items-start">
      {/* 左侧悬浮双栏对照稿纸卡 */}
      <section className="paper-sheet p-4 sm:p-5 space-y-3.5">
        {recovered !== undefined && (
          <details className="rounded-xl border border-ochre-200 bg-ochre-50 p-3 text-xs text-ochre-700">
            <summary className="cursor-pointer font-medium">发现旧基准草稿 · 未覆盖现稿</summary>
            <p className="my-2 whitespace-pre-wrap break-words text-stone-700">{recovered}</p>
            <div className="flex flex-wrap gap-2">
              <button type="button" className="btn-ghost px-2.5 py-1 text-xs" disabled={dirty} onClick={() => { edit(recovered); setRecovered(undefined); }}>
                <RotateCcw size={13} /> 载入为未保存编辑
              </button>
              <button type="button" className="btn-ghost px-2.5 py-1 text-xs" disabled={dirty} onClick={() => { edit(saved); setRecovered(undefined); }}>
                <X size={13} /> 丢弃旧草稿
              </button>
            </div>
          </details>
        )}

        {/* 模式胶囊、场合与状态 */}
        <div className="flex flex-wrap items-center gap-2 text-xs">
          {!original && (
            <>
              <div role="group" aria-label="日文化模式" className="inline-flex rounded-full border border-paper-300 bg-paper-100 p-0.5">
                {(Object.entries(editionModes) as [EditionMode, readonly [string, string, string]][]).map(([id, pair]) => (
                  <button
                    key={id}
                    type="button"
                    aria-pressed={mode === id}
                    onClick={() => setMode(id)}
                    className={`rounded-full px-3 py-1 text-xs transition-colors ${
                      mode === id
                        ? 'bg-ink-900 font-medium text-paper-50 shadow-sm'
                        : 'text-stone-600 hover:text-stone-900'
                    }`}
                  >
                    {label(pair[0], pair[1])}
                  </button>
                ))}
              </div>

              {chapter.scenes.length > 1 && (
                <select
                  aria-label="声线参考场景"
                  className="field-input py-1 px-2.5 text-xs"
                  style={{ width: 'auto', maxWidth: '100%' }}
                  value={sceneId}
                  onChange={e => { setSceneId(e.target.value); setOccasion('general'); }}
                >
                  <option value="">不指定参考场景</option>
                  {chapter.scenes.map(s => <option key={s.id} value={s.id}>{s.title}</option>)}
                </select>
              )}

              <select
                aria-label="译稿称呼场合"
                className="field-input py-1 px-2.5 text-xs"
                style={{ width: 'auto' }}
                value={occasion}
                onChange={e => setOccasion(e.target.value as SpeechOccasion)}
              >
                {Object.entries(occasions).map(([id, pair]) => <option key={id} value={id}>{label(pair[0], pair[1])}</option>)}
              </select>
            </>
          )}

          <div className="ml-auto flex flex-wrap items-center gap-2">
            <span className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-medium ${
              dirty
                ? 'border-ochre-200 bg-ochre-50 text-ochre-700'
                : current
                  ? 'border-celadon-200 bg-celadon-50 text-celadon-700'
                  : 'border-paper-300 bg-paper-100 text-stone-500'
            }`}>
              <span className={`h-1.5 w-1.5 rounded-full ${dirty ? 'bg-ochre-600' : current ? 'bg-celadon-600' : 'bg-paper-400'}`} />
              {statusText}
            </span>

            {!original && (
              <>
                <button
                  type="button"
                  className="btn-primary px-3.5 py-1.5 text-xs"
                  disabled={!ready || dirty || !chapter.content.trim()}
                  onClick={() => prepare('translate')}
                >
                  <Languages size={13} /> {partial ? '预览选区重译' : '预览整章日文化'}
                </button>
                {partial && (
                  <button
                    type="button"
                    className="btn-ghost px-2.5 py-1.5 text-xs"
                    onClick={() => { setSourceRange(undefined); setTargetRange(undefined); setPreview(false); }}
                  >
                    <X size={13} /> 清除选区
                  </button>
                )}
              </>
            )}
          </div>
        </div>

        {sourceChanged && (
          <details className="rounded-xl border border-ochre-200 bg-ochre-50 p-3 text-xs text-ochre-700">
            <summary className="cursor-pointer font-medium">{dirty || current.reason === 'manual' ? '双边变更' : '原文已变'} · 查看旧原文</summary>
            <p className="mt-2 whitespace-pre-wrap text-stone-700">{oldSource}</p>
          </details>
        )}

        {!original && (
          <input
            className="field-input text-xs"
            aria-label="日文化要求"
            value={instruction}
            placeholder="本次日文化要求（可选，如：对话节奏更克制、保留末尾余韵）"
            onChange={e => setInstruction(e.target.value)}
          />
        )}

        {terms.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5 rounded-lg border border-aiiro-100 bg-aiiro-50/60 px-3 py-1.5 text-[11px] text-aiiro-700">
            <span className="font-medium">命中术语：</span>
            {terms.map(t => (
              <span
                key={`${t.source}:${t.japanese}`}
                className={`rounded px-1.5 py-0.5 ${
                  t.locked ? 'border-b-2 border-aiiro-600 bg-paper-50 font-medium' : 'bg-paper-50 text-stone-600'
                }`}
              >
                {t.source} → {t.japanese}
              </span>
            ))}
          </div>
        )}

        {/* 双栏对照画布 */}
        <div className={`grid gap-0 rounded-xl border border-paper-300 bg-paper-50 overflow-hidden ${
          original ? 'grid-cols-1' : 'grid-cols-1 md:grid-cols-[minmax(0,1fr)_24px_minmax(0,1fr)]'
        }`}>
          {!original && (
            <div className="flex min-w-0 flex-col">
              <div className="flex items-center justify-between border-b border-paper-200 bg-paper-100/70 px-4 py-2 text-xs">
                <span className="font-medium text-stone-700">
                  中文原稿 · <span className="text-stone-400 tabular-nums">{sourceRange ? `选中 ${source.length}` : chapter.content.length} 字</span>
                </span>
                <button
                  type="button"
                  title="导出本章中文"
                  aria-label="导出本章中文"
                  onClick={() => download(`${chapter.title}_zh`, chapter.content)}
                  className="rounded p-1 text-stone-500 hover:bg-paper-200 hover:text-stone-800"
                >
                  <Download size={14} />
                </button>
              </div>
              <textarea
                readOnly
                aria-label="中文原稿"
                value={chapter.content}
                className="scrollbar-thin w-full flex-1 resize-none border-none bg-paper-100/40 p-4 font-serif text-[15px] leading-[2.05] text-stone-800 outline-none"
                rows={16}
                onSelect={e => { setSourceRange(selection(e.currentTarget, chapter.content)); setPreview(false); }}
              />
            </div>
          )}

          {/* 中央分隔与对齐锚点装饰 */}
          {!original && (
            <div aria-hidden="true" className="hidden md:flex flex-col items-center justify-around border-x border-paper-200 bg-paper-100/40 py-10">
              <span className="h-2 w-2 rounded-full bg-aiiro-600/80" />
              <span className="h-2 w-2 rounded-full bg-aiiro-600/80" />
              <span className="h-2 w-2 rounded-full bg-aiiro-600/80" />
            </div>
          )}

          <div className="flex min-w-0 flex-col">
            <div className="flex items-center justify-between gap-2 border-b border-paper-200 bg-paper-100/70 px-4 py-2 text-xs">
              <span className="font-medium text-stone-800">
                日文稿 · <span className="text-stone-400 tabular-nums">{targetRange ? `选中 ${targetRange.end - targetRange.start}` : (original ? saved : draft).length} 字</span>
              </span>
              <div className="flex items-center gap-1.5">
                {!original && dirty && (
                  <button
                    type="button"
                    onClick={() => edit(saved)}
                    className="inline-flex items-center gap-1 rounded-md border border-paper-300 bg-paper-50 px-2 py-0.5 text-[11px] text-stone-600 hover:bg-paper-200"
                  >
                    <RotateCcw size={11} /> 撤销
                  </button>
                )}
                {!original && (
                  <button
                    type="button"
                    disabled={!dirty || !ready || !draft.trim() || !chapter.content.trim()}
                    onClick={() => void save().catch(report)}
                    className="inline-flex items-center gap-1 rounded-md bg-celadon-600 px-2.5 py-0.5 text-[11px] font-medium text-paper-50 hover:bg-celadon-700 disabled:opacity-40"
                  >
                    <Save size={11} /> 保存修订
                  </button>
                )}
                <button
                  type="button"
                  title="导出本章日文"
                  aria-label="导出本章日文"
                  disabled={!saved || dirty}
                  onClick={() => download(`${chapter.title}_ja`, saved)}
                  className="rounded p-1 text-stone-500 hover:bg-paper-200 hover:text-stone-800 disabled:opacity-40"
                >
                  <Download size={14} />
                </button>
              </div>
            </div>
            <textarea
              lang="ja"
              aria-label="日文稿"
              placeholder="暂无日文稿"
              readOnly={original || !ready || recovered !== undefined}
              value={original ? saved : draft}
              className="scrollbar-thin w-full flex-1 resize-none border-none bg-paper-50 p-4 font-serif text-[15px] leading-[2.05] text-stone-900 outline-none"
              rows={16}
              onChange={e => edit(e.target.value)}
              onSelect={e => { if (!original) { setTargetRange(selection(e.currentTarget, draft)); setPreview(false); } }}
            />
          </div>
        </div>
      </section>

      {/* 右侧双步审校、预览与候选抽屉 */}
      <aside className="paper-sheet bg-stone-50 p-4 space-y-3.5">
        <div>
          <p className="mb-2 text-xs font-semibold text-stone-800">双步日文审校</p>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-1">
            {(['style', 'fidelity'] as const).filter(pass => !original || pass === 'style').map(pass => {
              const active = preview && job === pass;
              return (
                <button
                  key={pass}
                  type="button"
                  disabled={!ready || dirty || !saved.trim()}
                  onClick={() => prepare(pass)}
                  className={`flex items-center justify-between gap-2 rounded-xl border px-3 py-2 text-left text-xs transition-colors disabled:opacity-45 ${
                    active
                      ? 'border-rose-300 bg-rose-50 text-rose-800'
                      : 'border-paper-300 bg-paper-50 text-stone-700 hover:border-paper-400'
                  }`}
                >
                  <span className="inline-flex items-center gap-1.5 font-medium">
                    <SearchCheck size={14} className={active ? 'text-rose-600' : 'text-aiiro-600'} />
                    {pass === 'style' ? label('日文审读', '日本語校正') : label('原文核对', '原文照合')}
                  </span>
                  <span className="truncate text-[11px] text-stone-400">{checks[pass] ?? '未运行'}</span>
                </button>
              );
            })}
          </div>
        </div>

        {warnings.length > 0 && (
          <div className="space-y-1 rounded-xl border border-ochre-200 bg-ochre-50 p-3 text-xs text-ochre-700">
            <p className="font-semibold">本地检查预警</p>
            {warnings.map((w, i) => <p key={i}>· {w}</p>)}
          </div>
        )}

        {error && <p role="alert" className="rounded-xl border border-rose-200 bg-rose-50 p-3 break-words text-xs text-rose-700">{error}</p>}
        {notice && <p role="status" className="rounded-xl border border-celadon-200 bg-celadon-50 p-3 text-xs text-celadon-700">{notice}</p>}

        {preview && prompt && (
          <div className="rounded-xl border border-paper-300 bg-paper-50 p-3.5 space-y-2.5 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-semibold text-stone-800">发送前确认</span>
              <span className="text-[11px] text-stone-500 tabular-nums">
                {model || '未配置模型'} · {reusable ? '可本地复用' : '1 次请求'}
              </span>
            </div>
            <p className="text-[11px] text-stone-500 tabular-nums">
              预计输入 {estimateTokens(prompt)} / 输出上限 {output} tokens
            </p>
            {estimateTokens(prompt) > 28000 && <p role="alert" className="text-rose-700">输入超出预算，请缩小范围。</p>}
            <CostEstimate input={estimateTokens(prompt)} output={output} prices={profile?.prices} />
            <div className="flex flex-wrap items-center gap-2 pt-1">
              {reusable && (
                <button type="button" className="btn-primary px-3 py-1.5 text-xs" disabled={activity.busy || !ready || dirty} onClick={() => void send(true)}>
                  <History size={13} /> 本地复用
                </button>
              )}
              <button
                type="button"
                className={reusable ? 'btn-ghost px-3 py-1.5 text-xs' : 'btn-primary px-3 py-1.5 text-xs'}
                disabled={activity.busy || !model || estimateTokens(prompt) > 28000 || !ready || dirty}
                onClick={() => void send()}
              >
                {reusable ? '重新审校（调用模型）' : '确认发送'}
              </button>
              <button type="button" className="btn-ghost px-2.5 py-1.5 text-xs" onClick={() => setPreview(false)}>取消</button>
            </div>
            <details className="border-t border-paper-200 pt-2 text-[11px]">
              <summary className="cursor-pointer text-stone-500">查看完整提示词</summary>
              <pre className="scrollbar-thin mt-2 max-h-56 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-paper-100 p-2.5 leading-relaxed text-stone-700">{prompt}</pre>
            </details>
          </div>
        )}

        {Array.from(alternatives.entries()).filter(([, rows]) => rows.length > 1).map(([group, rows]) => (
          <details key={group} className="rounded-xl border border-paper-300 bg-paper-50 p-3 text-xs">
            <summary className="cursor-pointer font-medium text-stone-800">{label('同段译稿比较', '訳文の比較')} · {rows.length}</summary>
            <div className="mt-2.5 space-y-3">
              {rows.map((row, i) => (
                <div key={row.id} className="border-t border-paper-200 pt-2">
                  <a className="font-medium text-aiiro-600 underline" href={`#proposal-${row.id}`}>
                    {i + 1} · {label(editionModes[row.mode][0], editionModes[row.mode][1])}
                  </a>
                  <p lang="ja" className="scrollbar-thin mt-1 max-h-48 overflow-auto whitespace-pre-wrap break-words font-serif text-xs leading-loose text-stone-700">{row.text}</p>
                </div>
              ))}
            </div>
          </details>
        ))}

        {/* 候选与审校建议卡片列表 */}
        <div className="space-y-3">
          {candidates.map(c => {
            const parsed = editionPayloadSchema.safeParse(c.payload);
            const proposal = parsed.success ? parsed.data : undefined;
            const correction = z.object({ note: z.string(), quote: z.string(), replacement: z.string() }).safeParse(c.payload);
            if (!proposal && !correction.success) return <p role="alert" key={c.id} className="text-xs text-rose-700">候选格式异常，无法应用。</p>;
            const note = proposal?.note ?? correction.data?.note;
            const replacement = proposal?.replacement ?? correction.data?.replacement ?? '';
            const before = proposal ? saved.slice(proposal.base.range.start, proposal.base.range.end) : correction.data?.quote;
            const outdated = c.baseContentHash !== sha256Sync(chapter.content) || (proposal && proposal.base.targetId !== current?.id);
            const isProofread = !proposal || proposal.mode === 'proofread';
            const isHighRisk = Boolean(note?.startsWith('高风险'));

            return (
              <article key={c.id} id={`proposal-${c.id}`} className="rounded-xl border border-paper-300 bg-paper-50 p-3.5 text-xs space-y-2.5">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className={`rounded-full px-2 py-0.5 text-[10px] font-medium ${
                    isHighRisk
                      ? 'bg-ochre-100 text-ochre-700'
                      : isProofread
                        ? 'bg-aiiro-100 text-aiiro-700'
                        : 'bg-rose-50 text-rose-700'
                  }`}>
                    {proposal && proposal.mode !== 'proofread' ? label(editionModes[proposal.mode][0], editionModes[proposal.mode][1]) : '审校建议'}
                  </span>
                  <span className={`text-[11px] ${outdated ? 'font-medium text-rose-700' : 'text-stone-400'}`}>
                    {outdated ? '基准已变化' : '待确认'}
                  </span>
                  {(c.usage || (proposal && proposal.mode !== 'proofread')) && (
                    <span className="ml-auto text-[10px] text-stone-400">{cacheLabel(c.usage)}</span>
                  )}
                </div>

                {note && <p className="whitespace-pre-wrap leading-relaxed text-ochre-700">{note}</p>}

                {proposal && (
                  <details className="text-[11px] text-stone-500">
                    <summary className="cursor-pointer">对应原文</summary>
                    <p className="mt-1 whitespace-pre-wrap rounded bg-paper-100 p-2 text-stone-700">{proposal.base.source.quote}</p>
                  </details>
                )}

                {before && (
                  <p className="whitespace-pre-wrap break-words rounded-lg bg-paper-100 px-2.5 py-1.5 text-stone-500 line-through">{before}</p>
                )}

                <p lang="ja" className="whitespace-pre-wrap break-words rounded-lg border border-celadon-200 bg-celadon-50/70 px-2.5 py-2 font-serif leading-loose text-celadon-700">
                  {replacement}
                </p>

                {proposal && proposal.mode !== 'proofread' && localWarnings(proposal.base.source.quote, replacement, termsFor(project, chapter, proposal.base.source.quote)).map(w => (
                  <p key={w} className="text-[11px] text-ochre-700">· {w}</p>
                ))}

                <div className="rounded-lg border border-paper-200 bg-paper-100/60 overflow-hidden">
                  <CandidateExplanation projectId={project.id} text={replacement} />
                </div>

                <div className="flex items-center justify-end gap-2 pt-1">
                  <button
                    type="button"
                    className="btn-ghost px-2.5 py-1 text-xs"
                    disabled={!ready || dirty}
                    onClick={() => void decide(c, false).catch(report)}
                  >
                    <X size={13} /> 拒绝
                  </button>
                  <button
                    type="button"
                    disabled={!ready || dirty || recovered !== undefined || !!outdated}
                    className="btn-primary px-3 py-1 text-xs"
                    onClick={() => void decide(c, true).catch(report)}
                  >
                    <Check size={13} /> 接受此项
                  </button>
                </div>
              </article>
            );
          })}
        </div>

        {history.length > 0 && (
          <details className="rounded-xl border border-paper-300 bg-paper-50 p-3 text-xs">
            <summary className="cursor-pointer font-medium text-stone-700">
              <History size={13} className="mr-1 inline" /> 日文修订记录 · {history.length}
            </summary>
            <div className="mt-2 divide-y divide-paper-200">
              {history.map(row => (
                <details key={row.id} className="py-2">
                  <summary className="cursor-pointer text-stone-600 tabular-nums">
                    修订 {row.revision} · {new Date(row.createdAt).toLocaleString()} · {row.content.length} 字
                  </summary>
                  <p className="my-2 whitespace-pre-wrap break-words font-serif leading-loose text-stone-700">{row.content}</p>
                  <button
                    type="button"
                    disabled={dirty || recovered !== undefined || !ready || row.id === current.id}
                    className="btn-ghost px-2.5 py-1 text-xs"
                    onClick={() => void save(row.id).catch(report)}
                  >
                    <RotateCcw size={13} /> 恢复为新修订
                  </button>
                </details>
              ))}
            </div>
          </details>
        )}
      </aside>
    </div>
  );
}
