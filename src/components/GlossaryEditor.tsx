import React, { useState } from 'react';
import { Check, Pencil, Plus, X } from 'lucide-react';
import type { GlossaryTerm, Project } from '../types';
import { usePresetDisplay } from './PresetDisplay';

const blank: GlossaryTerm = { source: '', japanese: '', aliases: [], reading: '', fromChapter: 1, locked: true, category: 'other' };
export default function GlossaryEditor({ project, onChange }: { project: Project; onChange: (p: Project) => void }) {
  const { label } = usePresetDisplay();
  const terms = project.glossary ?? [];
  const [term, setTerm] = useState(blank);
  const [index, setIndex] = useState(-1);
  const [aliases, setAliases] = useState('');
  const update = (patch: Partial<GlossaryTerm>) => setTerm({ ...term, ...patch });
  const edit = (next = blank, at = -1) => { setTerm(next); setAliases(next.aliases.join('、')); setIndex(at); };
  const affected = project.chapters.filter(c => [terms[index]?.source, term.source, ...(terms[index]?.aliases ?? [])].some(value => value && c.content.includes(value)));
  const valid = term.source.trim() && term.japanese.trim() && Number.isSafeInteger(term.fromChapter) && term.fromChapter > 0;
  const save = () => {
    if (!valid) return;
    const next = { ...term, source: term.source.trim(), japanese: term.japanese.trim(), aliases: aliases.split(/[,，、]/).map(a => a.trim()).filter(Boolean) };
    onChange({ ...project, glossary: index < 0 ? [...terms, next] : terms.map((t, i) => i === index ? next : t) });
    edit();
  };
  return <details className="border-b border-stone-200 py-3 text-xs">
    <summary className="cursor-pointer font-medium">{label('术语库', '用語集')} · {terms.length}</summary>
    {terms.map((t, i) => <div key={i} className="mt-2 flex flex-wrap items-center gap-2">
      <button className="inline-flex items-center gap-1 text-left" onClick={() => edit(t, i)}><Pencil size={13}/>{t.source} → {t.japanese} {t.reading} · 第 {t.fromChapter} 章起 {t.locked && '· 锁定'}</button>
      <button aria-label={`移除术语 ${t.source}`} title="移除术语" onClick={() => { onChange({ ...project, glossary: terms.filter((_, n) => n !== i) }); edit(); }}><X size={14}/></button>
    </div>)}
    <div className="my-3 flex flex-wrap gap-2">
      {project.characters.filter(c => c.name && !terms.some(t => t.source === c.name)).map(c =>
        <button key={c.id} className="inline-flex items-center text-rose-700" onClick={() => edit({ ...blank, source: c.name, category: 'person' })}><Plus size={13}/>{c.name}</button>)}
    </div>
    <div className="grid gap-2" style={{ gridTemplateColumns: 'repeat(auto-fit,minmax(min(100%,130px),1fr))' }}>
      <label>原词<input className="field-input mt-1" value={term.source} onChange={e => update({ source: e.target.value })}/></label>
      <label>日文表记<input className="field-input mt-1" value={term.japanese} onChange={e => update({ japanese: e.target.value })}/></label>
      <label>读音<input className="field-input mt-1" value={term.reading} onChange={e => update({ reading: e.target.value })}/></label>
      <label>别名<input className="field-input mt-1" placeholder="以顿号分隔" value={aliases} onChange={e => setAliases(e.target.value)}/></label>
      <label>类别<select className="field-input mt-1" value={term.category} onChange={e => update({ category: e.target.value as GlossaryTerm['category'] })}>
        <option value="person">{label('人物', '人名')}</option><option value="place">{label('地点', '地名')}</option><option value="other">{label('其他', 'その他')}</option>
      </select></label>
      <label>揭晓章节<input type="number" min={1} className="field-input mt-1" value={term.fromChapter || ''} onChange={e => update({ fromChapter: Number(e.target.value) })}/></label>
    </div>
    <div className="my-2 flex flex-wrap items-center gap-3">
      <label><input type="checkbox" checked={term.locked} onChange={e => update({ locked: e.target.checked })}/> 锁定表记</label>
      <button className="btn-ghost" disabled={!valid} onClick={save}><Check size={13}/>{index < 0 ? '添加术语' : '更新术语'}</button>
      {index >= 0 && <button onClick={() => edit()}>取消修改</button>}
    </div>
    {affected.length > 0 && <details><summary className="cursor-pointer">涉及 {affected.length} 章</summary>
      {affected.map(c => <p key={c.id} className="py-1">第 {c.number} 章 · {c.title}</p>)}</details>}
  </details>;
}
