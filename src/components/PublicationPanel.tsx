import PublicationPreview from './PublicationPreview';
import React, { useEffect, useMemo, useState } from 'react';
import { Download } from 'lucide-react';
import { liveQuery } from 'dexie';
import type { Project } from '../types';
import type { EditionRevision } from '../v2-types';
import { db } from '../database/db';
import { prepareBook, epub, renderBook, type PublicationOptions } from '../services/publication';
import { usePresetDisplay } from './PresetDisplay';

export default function PublicationPanel({ project }: { project: Project }) {
  const { label } = usePresetDisplay();
  const [options, set] = useState<PublicationOptions>({ language: 'original', toc: true, indent: false, author: '', tags: '', description: '' });
  const [scope, setScope] = useState('all');
  const [ids, select] = useState<string[]>([]);
  const [format, setFormat] = useState<'txt' | 'md' | 'epub'>('txt');
  const [vertical, setVertical] = useState(false);
  const [editions, load] = useState<EditionRevision[]>();
  const [error, report] = useState('');
  const translated = options.language !== 'original';
  useEffect(() => {
    report('');
    if (!translated) return;
    const sub = liveQuery(() => db.editionRevisions.where('projectId').equals(project.id).toArray())
      .subscribe({ next: load, error: () => report('无法读取日文修订，仍可导出原稿。') });
    return () => sub.unsubscribe();
  }, [project.id, translated]);
  const book = useMemo(() => {
    const drafts = new Set<string>();
    if (translated) for (const c of project.chapters) {
      try { if (sessionStorage.getItem(`edition-draft:${project.id}:${c.id}`) !== null) drafts.add(c.id); }
      catch { drafts.add(c.id); }
    }
    return prepareBook(project, { ...options, ids: scope === 'all' ? undefined : scope === 'custom' ? ids : project.chapters.filter(c => c.volumeId === scope).map(c => c.id) }, editions, drafts);
  }, [project, options, ids, scope, editions, translated]);
  const preview = useMemo(() => renderBook(book, format === 'md' ? 'md' : 'txt'), [book, format]);
  const waiting = translated && !editions;
  function download() {
    if (book.errors.length || waiting) return;
    if (book.warnings.length && !window.confirm(`有 ${book.warnings.length} 项提醒，仍按当前预览导出吗？`)) return;
    try {
      const blob = format === 'epub' ? new Blob([new Uint8Array(epub(book))], { type: 'application/epub+zip' })
        : new Blob([preview], { type: `text/${format === 'md' ? 'markdown' : 'plain'};charset=utf-8` });
      const a = document.createElement('a');
      const name = Array.from(book.title.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_')).slice(0, 80).join('');
      a.download = `${name}_${options.language === 'original' ? project.lang : options.language}.${format}`;
      a.href = URL.createObjectURL(blob);
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 3000);
      report('');
    } catch (e) { report(e instanceof Error ? e.message : '导出失败'); }
  }
  return <div className="h-full overflow-auto bg-paper-100 text-sm text-stone-700 lg:flex">
    <aside className="space-y-3 border-r border-paper-300 bg-paper-200/70 p-5 lg:w-80 lg:shrink-0 lg:overflow-auto scrollbar-thin">
      <label className="block">稿件<select className="field-input" value={options.language} onChange={e => set({ ...options, language: e.target.value as PublicationOptions['language'] })}>
        <option value="original">{project.lang === 'zh' ? label('中文原稿', '中国語原稿') : label('日文原稿', '日本語原稿')}</option>
        {project.lang === 'zh' && <><option value="ja">{label('日文修订', '日本語改訂稿')}</option><option value="both">{label('中日对照', '日中対訳')}</option></>}
      </select></label>
      <label className="block">导出范围<select className="field-input" value={scope} onChange={e => setScope(e.target.value)}>
        <option value="all">{label('全书', '全巻')}</option><option value="custom">{label('指定章节', '章を選択')}</option>
        {project.volumes.map(v => <option key={v.id} value={v.id}>{v.title || `第${v.number}卷`}</option>)}
      </select></label>
      {scope === 'custom' && <div className="max-h-48 overflow-auto">{project.chapters.map(c => <label className="block py-1" key={c.id}><input type="checkbox" checked={ids.includes(c.id)} onChange={e => select(e.target.checked ? [...ids, c.id] : ids.filter(id => id !== c.id))}/> {c.number} · {c.title}</label>)}</div>}
      <label className="block">发布书名<input className="field-input" value={options.title ?? project.title} onChange={e => set({ ...options, title: e.target.value })}/></label>
      <label className="block">署名<input className="field-input" value={options.author} onChange={e => set({ ...options, author: e.target.value })}/></label>
      <label className="block">投稿简介<textarea className="field-input" rows={3} value={options.description} onChange={e => set({ ...options, description: e.target.value })}/></label>
      <label className="block">标签<input className="field-input" placeholder="用逗号分隔" value={options.tags} onChange={e => set({ ...options, tags: e.target.value })}/></label>
      <label className="block"><input type="checkbox" checked={options.toc} onChange={e => set({ ...options, toc: e.target.checked })}/> {label('卷首目录', '巻頭目次')}</label>
      {(translated || project.lang === 'ja') && <label className="block"><input type="checkbox" checked={options.indent} onChange={e => set({ ...options, indent: e.target.checked })}/> {label('日文段首缩进', '地の文の字下げ')}</label>}
      <label className="block">{label('正文标记', '本文の記法')}<select className="field-input" value={options.markup ?? 'raw'} onChange={e => {
        const markup = e.target.value as PublicationOptions['markup'];
        if (markup === 'typeset') setFormat('epub');
        set({ ...options, markup });
      }}>
        <option value="raw">{label('原标记（默认）', '原文のまま')}</option>
        <option value="plain">{label('纯文字（去掉读音和旁点）', 'ルビ・傍点なし')}</option>
        <option value="typeset">{label('排版预览与导出（EPUB）', '組版プレビュー・出力（EPUB）')}</option>
      </select></label>
      <p className="text-xs leading-5 text-stone-500">{label('仅识别单行标记', '一行内の記法のみ')}　｜星空《ほしぞら》 · 《《重点》》</p>
      {options.markup === 'typeset' && <label className="block"><input type="checkbox" checked={vertical} onChange={e => setVertical(e.target.checked)}/> {label('纵排预览（不改变文件方向）', '縦書きで確認（表示のみ）')}</label>}
    </aside>
    <main className="min-w-0 flex-1 bg-paper-100 lg:overflow-auto scrollbar-thin">
      <div className="sticky top-0 flex flex-wrap items-center gap-3 border-b border-paper-300 bg-paper-50 px-5 py-3">
        <strong className="text-stone-900">稿件预览</strong><span className="text-xs text-stone-500 tabular-nums">{book.chapters.length} 章 · {preview.replace(/\s/g, '').length.toLocaleString()} 字</span>
        <select aria-label="文件格式" className="field-input ml-auto py-1.5 px-2.5 text-xs" style={{ width: 'auto' }} value={format} onChange={e => {
          if (e.target.value !== 'epub' && options.markup === 'typeset') set({ ...options, markup: 'raw' });
          setFormat(e.target.value as typeof format);
        }}><option value="txt">TXT</option><option value="md">Markdown</option><option value="epub">EPUB 3</option></select>
        <button className="btn-primary" disabled={waiting || !!book.errors.length} onClick={download}><Download size={15}/>导出作品</button>
      </div>
      {error && <p role="alert" className="p-4 text-rose-700">{error}</p>}
      {waiting ? <p className="p-4">正在核对修订…</p> : <div className="p-4 sm:p-6">
        {!!(book.errors.length + book.warnings.length) && <div className="mx-auto mb-4 max-w-2xl max-h-36 overflow-auto rounded-xl border border-ochre-200 bg-ochre-50 p-4 text-xs leading-6 text-ochre-700">{[...book.errors, ...book.warnings].map((t, i) => <p key={i}>{t}</p>)}</div>}
        <p className="mx-auto mb-3 max-w-2xl text-xs text-stone-600">{format.toUpperCase()} · {scope === 'all' ? label('全书', '全巻') : scope === 'custom' ? label('指定章节', '選択した章') : project.volumes.find(v => v.id === scope)?.title} · {book.chapters.length} 章 · {options.markup === 'typeset' ? label('排版', '組版') : options.markup === 'plain' ? label('纯文字', 'テキスト') : label('原标记', '原文のまま')}</p>
        {options.markup === 'typeset' ? <article className="paper-sheet mx-auto max-w-2xl space-y-5 p-6">
          <h2 className="text-lg font-semibold">{book.title}</h2>
          {[book.author, book.description, book.tags].filter(Boolean).map((value, i) => <p key={i} className="whitespace-pre-wrap break-words">{value}</p>)}
          {book.chapters.map((chapter, i) => <section key={i}>
            <h3 className="mb-3 font-medium">{[chapter.volume, chapter.heading].filter(Boolean).join(' · ')}</h3>
            {chapter.parsed && <PublicationPreview parsed={chapter.parsed} vertical={vertical}/>}
          </section>)}
        </article> : <article className="paper-sheet mx-auto max-w-2xl whitespace-pre-wrap break-words p-8 font-serif text-base leading-loose text-stone-900">{preview}</article>}
      </div>}
    </main>
  </div>;
}
