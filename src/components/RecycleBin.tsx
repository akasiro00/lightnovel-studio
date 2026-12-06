import React, { useEffect, useState } from 'react';
import { projectService } from '../services/project-service';
import type { ProjectSummary } from '../v2-types';

export default function RecycleBin({ onChange }: { onChange(): Promise<void> }) {
  const [rows, setRows] = useState<ProjectSummary[]>([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const load = async () => setRows(await projectService.listTrash());
  useEffect(() => { void load().catch(e => setError(String(e))); }, []);
  const act = async (work: () => Promise<void>) => {
    if (busy) return;
    setBusy(true); setError('');
    try { await work(); await load(); await onChange(); }
    catch (e) { setError(e instanceof Error ? e.message : '回收站操作失败。'); }
    finally { setBusy(false); }
  };
  return <section className="bg-white border border-stone-200 p-5 rounded-xl my-5 space-y-4">
    <h3 className="font-semibold">回收站</h3>
    <p className="text-xs text-stone-500">作品可随时恢复；移入回收站满 30 天后可手动永久删除。</p>
    {error && <p role="alert" className="text-rose-700 text-sm">{error}</p>}
    {!rows.length && <p className="text-sm text-stone-400">回收站为空</p>}
    {rows.map(p => <div key={p.id} className="flex items-center justify-between border-t border-stone-100 pt-3 gap-4">
      <div><p className="font-medium">{p.title}</p><p className="text-xs text-stone-500">{p.chapterCount} 章 · {p.wordCount.toLocaleString()} 字 · 删除于 {new Date(p.deletedAt || 0).toLocaleDateString()}</p></div>
      <div className="flex gap-2">
        <button className="btn-ghost text-sm" disabled={busy} onClick={() => act(() => projectService.restore(p.id))}>恢复作品</button>
        <button className="btn-ghost text-sm text-rose-700" disabled={busy || Date.now() - (p.deletedAt || Date.now()) < 30 * 86400_000} onClick={() => {
          if (window.confirm(`永久删除「${p.title}」及其全部版本、记忆、来源与候选？此操作无法恢复。`)) void act(() => projectService.purge(p.id));
        }}>永久删除</button>
      </div>
    </div>)}
  </section>;
}
