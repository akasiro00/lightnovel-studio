import React, { useEffect, useState } from 'react';
import { legacyService } from '../services/legacy-service';
import { backupService } from '../services/backup-service';
import type { LegacyProjectEntry } from '../v2-types';

export default function LegacyShelf({ refreshKey, onConverted }: {
  refreshKey: number;
  onConverted(id: string): Promise<void>;
}) {
  const [rows, setRows] = useState<LegacyProjectEntry[]>([]);
  const [preview, setPreview] = useState<LegacyProjectEntry>();
  const [showHidden, setShowHidden] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const load = async () => setRows(await legacyService.list());
  useEffect(() => { void load().catch(e => setError(e instanceof Error ? e.message : '无法读取旧版作品')); }, [refreshKey]);
  const act = async (work: () => Promise<void>) => {
    if (busy) return;
    setBusy(true); setError('');
    try { await work(); await load(); }
    catch (e) { setError(e instanceof Error ? e.message : '旧稿操作失败。'); }
    finally { setBusy(false); }
  };
  if (!rows.length && !error) return null;
  const exportOne = async (id: string) => {
    const backup = await legacyService.export(id);
    await backupService.downloadBackup(backup);
  };
  return <section className="my-8 space-y-4">
    <h2 className="text-sm font-medium text-stone-600">旧版作品（只读）</h2>
    <p className="text-xs text-stone-500 leading-relaxed">旧稿仍保留在本浏览器中。转换前先下载完整备份，V2 副本使用全新 ID，之后不会与旧稿同步。清除浏览器站点数据会同时清除未备份的旧稿。</p>
    {error && <p role="alert" className="text-sm text-rose-700">{error}</p>}
    <div className="flex gap-3 text-xs"><label><input type="checkbox" checked={showHidden} onChange={e => setShowHidden(e.target.checked)} /> 显示已隐藏旧稿</label>
      {rows.every(row => !!row.convertedProjectId) && <button className="underline text-rose-700" disabled={busy} onClick={() => {
        if (window.confirm('全部旧稿均已转换。确定清除旧版浏览器数据？请先确认已经下载完整备份。')) void act(() => legacyService.clearConverted());
      }}>清除已转换旧数据</button>}
    </div>
    {rows.filter(row => showHidden || !row.hidden).map(row => <div key={row.id} className="p-4 bg-white border border-stone-200 rounded-xl">
      <div className="flex justify-between gap-3"><div><h3 className="font-medium">{row.title}</h3><p className="text-xs text-stone-500 mt-1">{row.project.volumes.length} 卷 · {row.project.chapters.length} 章 · {row.project.chapters.reduce((sum, c) => sum + c.wordCount, 0).toLocaleString()} 字{row.convertedProjectId ? ' · 已转换' : ''}</p></div><button className="btn-ghost text-xs" onClick={() => setPreview(row)}>只读查看</button></div>
      <div className="flex flex-wrap gap-2 mt-3">
        <button className="btn-ghost text-xs" disabled={busy} onClick={() => act(() => exportOne(row.id))}>导出旧稿备份</button>
        <button className="btn-primary text-xs" disabled={busy} onClick={() => act(async () => {
          const result = await legacyService.convert(row.id);
          const id = typeof result === 'string' ? result : result.projectId;
          await onConverted(id);
        })}>{row.convertedProjectId ? '打开 V2 副本' : '转为 V2 作品'}</button>
        {row.convertedProjectId && !row.hidden && <button className="btn-ghost text-xs" disabled={busy} onClick={() => act(() => legacyService.hide(row.id))}>隐藏旧稿</button>}
      </div>
    </div>)}
    {preview && <div role="dialog" aria-label="旧稿只读预览" className="fixed inset-0 bg-black/30 z-50 p-8 overflow-auto"><div className="max-w-3xl mx-auto bg-white rounded-2xl p-6 space-y-4">
      <button className="btn-ghost" onClick={() => setPreview(undefined)}>关闭只读预览</button>
      <h2 className="text-xl font-semibold">{preview.title}</h2><p className="text-xs text-amber-700">只读预览；请转换为 V2 后继续编辑。</p>
      <h3 className="font-medium">故事总纲</h3><p className="whitespace-pre-wrap text-sm">{preview.project.storyOutline || preview.project.summary}</p>
      {preview.project.volumes.map(v => <div key={v.id}><h3 className="font-medium">第 {v.number} 卷：{v.title}</h3><p className="text-sm whitespace-pre-wrap">{v.outline}</p></div>)}
      {preview.project.chapters.map(c => <div key={c.id} className="border-t pt-4"><h3 className="font-medium">第 {c.number} 章：{c.title}</h3><p className="text-sm text-stone-500 whitespace-pre-wrap">{c.summary}</p><p className="text-sm mt-3 whitespace-pre-wrap leading-loose">{c.content}</p></div>)}
    </div></div>}
  </section>;
}
