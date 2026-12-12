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
  return <div className="h-full overflow-auto bg-white text-sm text-stone-700 lg:flex">
    <aside className="space-y-3 border-r border-stone-200 p-5 lg:w-80 lg:shrink-0 lg:overflow-auto">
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
    </aside>
    <main className="min-w-0 flex-1 lg:overflow-auto">
      <div className="sticky top-0 flex flex-wrap items-center gap-3 border-b bg-white px-5 py-3">
        <strong>稿件预览</strong><span className="text-xs text-stone-500">{book.chapters.length} 章 · {preview.replace(/\s/g, '').length.toLocaleString()} 字</span>
        <select aria-label="文件格式" className="ml-auto rounded border p-2" value={format} onChange={e => setFormat(e.target.value as typeof format)}><option value="txt">TXT</option><option value="md">Markdown</option><option value="epub">EPUB 3</option></select>
        <button className="btn-primary" disabled={waiting || !!book.errors.length} onClick={download}><Download size={15}/>导出作品</button>
      </div>
      {error && <p role="alert" className="p-4 text-rose-700">{error}</p>}
      {waiting ? <p className="p-4">正在核对修订…</p> : <>
        {!!(book.errors.length + book.warnings.length) && <div className="max-h-36 overflow-auto bg-amber-50 p-4 text-xs leading-6 text-amber-900">{[...book.errors, ...book.warnings].map((t, i) => <p key={i}>{t}</p>)}</div>}
        <article className="mx-auto max-w-2xl whitespace-pre-wrap break-words p-8 font-serif text-base leading-loose">{preview}</article>
      </>}
    </main>
  </div>;
}
