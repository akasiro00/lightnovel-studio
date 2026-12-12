import React, { useReducer } from 'react';
import { RefreshCw, Trash2 } from 'lucide-react';
import { LLM_MODULE_META } from '../llm';
import { cacheHistory, clearCache } from '../services/cache-telemetry';
import { cacheLabel } from '../services/llm-usage';
import { usePresetDisplay } from './PresetDisplay';

export default function CacheDiagnostics({ projectId }: { projectId: string }) {
  const { label } = usePresetDisplay();
  const [, refresh] = useReducer(n => n + 1, 0);
  const rows = cacheHistory(projectId);
  const remote = rows.filter(row => !row.local);
  const measured = remote.filter(row => row.usage?.cachedInputTokens !== undefined);
  const hits = measured.filter(row => row.usage!.cachedInputTokens! > 0);
  return <details className="border-b bg-white px-6 py-3 text-xs text-stone-600" onToggle={refresh}>
    <summary className="cursor-pointer leading-6"><strong className="text-stone-800">{label('缓存诊断', 'キャッシュ診断')}</strong>
      <span className="ml-4">{rows.length ? `本页 · 接口 ${remote.length} 次 · 命中 ${hits.length} 次 · 未返回 ${remote.length - measured.length} 次 · 本地复用 ${rows.length - remote.length} 次` : '本作品暂无请求记录'}</span></summary>
    <div className="flex items-center gap-3 flex-wrap py-2">
      <span>公共前缀为本地分段估算，命中和用量以上游返回为准。</span>
      <button className="btn-ghost ml-auto" onClick={refresh}><RefreshCw size={13}/>刷新</button>
      <button className="btn-ghost" disabled={!rows.length} onClick={() => { clearCache(projectId); refresh(); }}><Trash2 size={13}/>清除本书诊断与分析缓存</button>
    </div>
    <div className="max-h-72 overflow-auto divide-y divide-stone-100">{rows.map((row, i) => <section key={i} className="flex flex-wrap gap-x-5 gap-y-1 py-2 leading-5">
      <div className="min-w-0 break-all"><strong>{LLM_MODULE_META.find(m => m.key === row.task)?.label} · {row.model}</strong> · {row.protocol} · {row.strategy}</div>
      {row.local ? <span className="text-teal-700">未请求接口</span> : <>
        <span>输入 {row.usage?.inputTokens ?? '—'} / 输出 {row.usage?.outputTokens ?? '—'} · {cacheLabel(row.usage)}</span>
        {row.savings !== undefined && <span>{row.savings < 0 ? '估计多付' : '估计节省'} ¥{Math.abs(row.savings).toFixed(5)}</span>}
        <span>{row.prefixChars === undefined ? '首次记录' : `公共前缀 ≥ ${row.prefixChars} 字符 · ${row.changed === '全文一致' ? row.changed : `首个差异区：${row.changed}`}`}</span>
        <span>{row.first !== undefined && `首字 ${row.first} ms · `}总计 {row.elapsed} ms</span>
      </>}
    </section>)}</div>
  </details>;
}
