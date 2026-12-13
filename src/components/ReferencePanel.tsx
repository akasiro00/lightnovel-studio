import React, { useMemo, useState } from 'react';
import { BookOpen, Check, Copy, NotebookPen, Search } from 'lucide-react';
import type { Project } from '../types';
import { getWritingMode, unitLabels } from '../utils/writing-mode';
import { analyzeStyleSample, clearStyleProfile, loadStyleProfile, saveStyleProfile, type StyleProfile } from '../services/style-profile';

type ReferenceGroup = 'all' | 'outline' | 'character' | 'volume' | 'chapter';

const GROUP_OPTIONS: { key: ReferenceGroup; label: string }[] = [
  { key: 'all', label: '全部' },
  { key: 'outline', label: '设定与总纲' },
  { key: 'character', label: '角色' },
  { key: 'volume', label: '卷纲' },
  { key: 'chapter', label: '正文' },
];

export default function ReferencePanel({ project }: { project: Project }) {
  const key = `workshop-notes:${project.id}`;
  const [scratch, setScratch] = useState(() => {
    try { return { text: sessionStorage.getItem(key) ?? '', saved: true }; }
    catch { return { text: '', saved: false }; }
  });
  const [query, setQuery] = useState('');
  const [group, setGroup] = useState<ReferenceGroup>('all');
  const [selected, setSelected] = useState('story');
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'failed'>('idle');
  const [styleSample, setStyleSample] = useState('');
  const [styleAuthorized, setStyleAuthorized] = useState(false);
  const [styleProfile, setStyleProfile] = useState<StyleProfile | null>(() => loadStyleProfile(project.id));
  const [styleError, setStyleError] = useState('');

  const items = useMemo(() => {
    const labels = unitLabels(getWritingMode(project));
    return [
      { id: 'story', group: 'outline' as const, title: labels.storyTitle, text: [project.summary, project.storyOutline].filter(Boolean).join('\n\n') },
      { id: 'world', group: 'outline' as const, title: '世界观', text: Object.values(project.world).filter(Boolean).join('\n\n') },
      ...project.characters.map(c => ({ id: c.id, group: 'character' as const, title: `${c.role} · ${c.name}`, text: [c.personalityKeywords, c.motivation, c.goal, c.arc, c.speech].filter(Boolean).join('\n\n') })),
      ...project.volumes.map(v => ({ id: v.id, group: 'volume' as const, title: `第${v.number}${labels.volume} · ${v.title}`, text: v.outline })),
      ...project.chapters.map(c => ({ id: c.id, group: 'chapter' as const, title: `第${c.number}${labels.chapter} · ${c.title}`, text: [c.summary, c.content].filter(Boolean).join('\n\n') })),
    ];
  }, [project]);

  const results = useMemo(() => {
    const q = query.trim();
    return items.filter(item =>
      (group === 'all' || item.group === group)
      && (!q || item.title.includes(q) || item.text.includes(q)),
    );
  }, [items, group, query]);

  const current = results.find(item => item.id === selected) ?? results[0];

  const update = (text: string) => {
    setCopyState('idle');
    try { sessionStorage.setItem(key, text); setScratch({ text, saved: true }); }
    catch { setScratch({ text, saved: false }); }
  };

  const copyScratch = async () => {
    if (!scratch.text) return;
    try {
      await navigator.clipboard.writeText(scratch.text);
      setCopyState('copied');
      window.setTimeout(() => setCopyState(prev => (prev === 'copied' ? 'idle' : prev)), 1800);
    } catch {
      setCopyState('failed');
    }
  };

  const scratchChars = scratch.text.replace(/\s/g, '').length;
  const currentChars = current ? current.text.replace(/\s/g, '').length : 0;

  return (
    <div className="h-full overflow-auto bg-paper-100 p-5 sm:p-7">
      <div className="mx-auto grid max-w-6xl gap-6 lg:grid-cols-[minmax(0,2fr)_minmax(290px,1fr)]">
        {/* 左栏：作品资料 · 只读 */}
        <section className="paper-sheet min-w-0 overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-paper-300 bg-paper-50 px-5 py-4">
            <div className="flex flex-wrap items-center gap-2">
              <BookOpen size={17} className="shrink-0 text-aiiro-600" />
              <h2 className="font-serif text-base font-semibold text-stone-900">作品资料 · 只读</h2>
              <span className="rounded-full border border-aiiro-200 bg-aiiro-50 px-2 py-0.5 text-[11px] font-medium text-aiiro-700">
                只读
              </span>
              <span className="text-xs text-stone-400 tabular-nums">
                {results.length} 条
              </span>
            </div>
            <label className="relative flex min-w-[200px] flex-1 items-center sm:max-w-xs">
              <Search size={15} className="pointer-events-none absolute left-3 text-stone-400" />
              <input
                className="field-input pl-9"
                aria-label="搜索作品资料"
                placeholder="查找角色、设定或原文"
                value={query}
                onChange={e => setQuery(e.target.value)}
              />
            </label>
          </div>

          <div className="space-y-4 p-5">
            {/* 分组快筛胶囊 */}
            <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="资料分类筛选">
              {GROUP_OPTIONS.map(opt => {
                const active = group === opt.key;
                return (
                  <button
                    key={opt.key}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setGroup(opt.key)}
                    className={`rounded-full px-3 py-1 text-xs transition-colors ${
                      active
                        ? 'bg-ink-900 font-medium text-paper-50'
                        : 'bg-paper-200/70 text-stone-600 hover:bg-paper-200 hover:text-stone-900'
                    }`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>

            {current ? (
              <>
                <select
                  className="field-input"
                  aria-label="选择资料"
                  value={current.id}
                  onChange={e => setSelected(e.target.value)}
                >
                  {results.map(item => (
                    <option key={item.id} value={item.id}>{item.title}</option>
                  ))}
                </select>

                <div className="mt-4 rounded-xl border border-paper-200 bg-paper-50/70 px-5 py-4">
                  <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-paper-200 pb-2.5">
                    <h3 className="font-serif text-base font-semibold text-stone-900">{current.title}</h3>
                    <span className="text-xs text-stone-400 tabular-nums">{currentChars.toLocaleString()} 字</span>
                  </div>
                  <article
                    key={current.id}
                    className="mt-3 whitespace-pre-wrap break-words font-serif text-[15px] leading-[2.05] text-stone-800"
                  >
                    {current.text || '暂无内容'}
                  </article>
                </div>
              </>
            ) : (
              <div className="rounded-xl border border-dashed border-paper-300 bg-paper-100/50 px-5 py-10 text-center text-sm text-stone-500">
                未找到匹配的资料
              </div>
            )}
          </div>
        </section>

        {/* 右栏：灵感便签 */}
        <section className="paper-sheet self-start overflow-hidden lg:sticky lg:top-0">
          <div className="flex items-center justify-between gap-2 border-b border-paper-300 bg-ochre-50/70 px-4 py-3">
            <label htmlFor="scratch" className="flex items-center gap-2 font-serif text-sm font-semibold text-stone-900">
              <NotebookPen size={16} className="text-ochre-700" />
              <span>灵感便签</span>
            </label>
            <div className="flex items-center gap-2">
              <span className="text-[11px] text-stone-500 tabular-nums">{scratchChars.toLocaleString()} 字</span>
              {scratch.text && (
                <button
                  type="button"
                  onClick={() => void copyScratch()}
                  className="inline-flex items-center gap-1 rounded-md border border-paper-300 bg-paper-50 px-2 py-0.5 text-[11px] text-stone-700 transition-colors hover:border-rose-300 hover:text-rose-700"
                >
                  {copyState === 'copied' ? <Check size={11} className="text-celadon-600" /> : <Copy size={11} />}
                  <span>{copyState === 'copied' ? '已复制' : copyState === 'failed' ? '复制失败' : '复制'}</span>
                </button>
              )}
            </div>
          </div>

          <div className="p-4">
            <textarea
              id="scratch"
              rows={13}
              className="field-input resize-y font-serif leading-7"
              placeholder="记下一段对白，或下一话的转折……"
              value={scratch.text}
              onChange={e => update(e.target.value)}
            />
            {scratch.saved ? (
              <p role="status" className="mt-2.5 flex items-center gap-1.5 text-xs text-stone-500">
                <span aria-hidden="true" className="h-1.5 w-1.5 shrink-0 rounded-full bg-celadon-500" />
                <span>仅本标签页暂存，不写入作品，不发送给 AI。</span>
              </p>
            ) : (
              <p role="status" className="mt-2.5 rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-1.5 text-xs text-rose-700">
                暂存失败，离开本页前请复制便签。
              </p>
            )}
          </div>
        </section>

        {/* G02 样文风格分析（纯本地抽象统计，未授权不分析，移除样文即清除） */}
        <section className="paper-sheet lg:col-span-2 overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-paper-300 bg-paper-50 px-5 py-3">
            <div>
              <h3 className="font-serif text-sm font-semibold text-stone-900">
                {project.lang === 'ja' ? 'サンプル文体分析（ローカル専用）' : '样文风格分析（仅本地抽象统计）'}
              </h3>
              <p className="text-[11px] text-stone-500">
                {project.lang === 'ja'
                  ? '作者提供のサンプルのみをローカルで統計分析し、外部送信や原文引用は行いません。'
                  : '仅在本地提取句长、视角与对话分布等抽象特征，不外发样文，输出不夹带原文段落。'}
              </p>
            </div>
            {styleProfile && (
              <button
                type="button"
                className="btn-ghost text-xs text-rose-700"
                onClick={() => {
                  clearStyleProfile(project.id);
                  setStyleProfile(null);
                  setStyleSample('');
                  setStyleAuthorized(false);
                  setStyleError('');
                }}
              >
                移除样文与分析结果
              </button>
            )}
          </div>
          <div className="p-5 space-y-3 text-xs text-stone-700">
            <textarea
              rows={4}
              className="field-input resize-y font-serif leading-6"
              placeholder={project.lang === 'ja' ? '分析したい自作サンプル文を貼り付けてください…' : '粘贴你本人提供或拥有授权的测试样文……'}
              value={styleSample}
              onChange={e => { setStyleSample(e.target.value); setStyleError(''); }}
            />
            <div className="flex flex-wrap items-center justify-between gap-3">
              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={styleAuthorized}
                  onChange={e => { setStyleAuthorized(e.target.checked); setStyleError(''); }}
                />
                <span>我确认拥有此样文的使用授权，并同意仅在本地提取抽象风格特征（不外发原文）</span>
              </label>
              <button
                type="button"
                className="btn-primary px-3 py-1.5 text-xs"
                disabled={!styleSample.trim() || !styleAuthorized}
                onClick={() => {
                  try {
                    const next = analyzeStyleSample(styleSample, project.lang, styleAuthorized);
                    saveStyleProfile(project.id, next);
                    setStyleProfile(next);
                    setStyleError('');
                  } catch (err) {
                    setStyleError(err instanceof Error ? err.message : '分析失败');
                  }
                }}
              >
                提取抽象风格特征
              </button>
            </div>
            {styleError && <p role="alert" className="text-rose-700">{styleError}</p>}
            {styleProfile && (
              <div className="rounded-xl border border-paper-300 bg-paper-50 p-3.5 space-y-1.5">
                <div className="flex flex-wrap items-center gap-2">
                  <strong className="text-stone-900">节奏类型：{styleProfile.pacingLabel}</strong>
                  <span className="text-stone-500 tabular-nums">样本约 {styleProfile.charCount} 字 · {styleProfile.sentenceCount} 句</span>
                </div>
                <ul className="list-disc pl-4 space-y-0.5 text-stone-600">
                  {styleProfile.abstractTraits.map((trait, idx) => <li key={idx}>{trait}</li>)}
                </ul>
              </div>
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
