import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { RotateCcw, X } from 'lucide-react';
import type { AICandidate, DocumentVersion } from '../v2-types';
import { db } from '../database/db';
import { versionService } from '../services/version-service';
import { manuscriptService } from '../services/manuscript-service';
import { buildVersionProvenanceChain } from '../services/provenance-service';
import { useProjectSession } from '../store/ProjectStoreContext';
import { computeCompactDiff } from '../utils/text-diff';

interface Props { chapterId: string; onClose?: () => void; afterChange?: () => void | Promise<void>; }

function reason(reason: DocumentVersion['reason']): string {
  return ({ manual_snapshot: '手动快照', auto_checkpoint: '自动检查点', before_ai_rewrite: 'AI 改写前',
    accepted_ai_draft: '接受 AI 正文', restore: '恢复版本', import: '导入' })[reason];
}

export default function VersionHistory({ chapterId, onClose, afterChange }: Props) {
  const session = useProjectSession();
  const [versions, setVersions] = useState<DocumentVersion[]>([]);
  const [candidates, setCandidates] = useState<AICandidate[]>([]);
  const [selectedId, setSelectedId] = useState<string>();
  const [compareId, setCompareId] = useState<string>();
  const [pending, setPending] = useState(false);
  const load = useCallback(async () => {
    const rows = (await versionService.listByChapter(chapterId)).sort((a, b) => b.revision - a.revision);
    const projectId = rows[0]?.projectId ?? session.getCurrent()?.id;
    const candidateRows = projectId ? await db.aiCandidates.where('projectId').equals(projectId).toArray() : [];
    setVersions(rows);
    setCandidates(candidateRows);
    setSelectedId(current => rows.some(row => row.id === current) ? current : rows[0]?.id);
  }, [chapterId, session]);
  useEffect(() => { void load().catch(session.onError); }, [load, session]);
  const provenanceByVersionId = useMemo(
    () => new Map(buildVersionProvenanceChain(versions, candidates).map(entry => [entry.versionId, entry])),
    [versions, candidates],
  );
  const selected = versions.find(version => version.id === selectedId);
  const compared = versions.find(version => version.id === compareId);
  const diff = useMemo(() => selected && compared ? computeCompactDiff(compared.content, selected.content) : undefined, [selected, compared]);
  const snapshot = async () => {
    setPending(true);
    try {
      await session.runExclusive(async () => {
        await session.saveNow();
        const project = session.getCurrent();
        if (!project) throw new Error('请先打开作品。');
        const versionId = await versionService.createSnapshot(project.id, chapterId, 'manual_snapshot');
        await session.reload();
        setSelectedId(versionId);
      });
      await load();
    } catch (error) { session.onError(error); }
    finally { setPending(false); }
  };
  const restore = async () => {
    if (!selected || !window.confirm(`恢复到 revision ${selected.revision}？当前正文会先保留为历史版本。`)) return;
    setPending(true);
    try {
      await session.runExclusive(async () => {
        await session.saveNow();
        await manuscriptService.restoreVersion(selected.id);
        await session.reload();
      });
      await load();
      await afterChange?.();
    } catch (error) { session.onError(error); } finally { setPending(false); }
  };
  return <div className="fixed inset-0 z-50 bg-black/30 flex justify-end" role="dialog" aria-label="版本历史">
    <div className="w-full max-w-4xl h-full bg-stone-50 shadow-xl flex flex-col">
      <header className="h-14 px-5 bg-white border-b border-stone-200 flex items-center justify-between">
        <h2 className="font-semibold">版本历史</h2><div className="flex items-center gap-3"><button disabled={pending} className="btn-ghost text-sm" onClick={() => void snapshot()}>创建手动快照</button><button className="btn-ghost p-2" title="关闭版本历史" onClick={onClose}><X size={16} /></button></div>
      </header>
      <div className="flex flex-1 min-h-0">
        <aside className="w-64 border-r border-stone-200 bg-white overflow-auto p-2">
          {!versions.length && <p className="text-sm text-stone-400 p-4">尚无版本快照</p>}
          {versions.map(version => {
            const prov = provenanceByVersionId.get(version.id);
            return <button key={version.id} onClick={() => setSelectedId(version.id)} className={`w-full text-left p-3 rounded-lg mb-1 ${selectedId === version.id ? 'bg-rose-50 text-rose-800' : 'hover:bg-stone-50'}`}>
              <strong className="text-sm">Revision {version.revision}</strong>
              <p className="text-xs mt-1">{reason(version.reason)}</p>
              {prov && <p className={`text-[11px] mt-0.5 ${prov.verifiable ? 'text-aiiro-700' : 'text-stone-500'}`}>{prov.label}</p>}
              <p className="text-[11px] text-stone-400 mt-1">{new Date(version.createdAt).toLocaleString()}</p>
            </button>;
          })}
        </aside>
        <main className="flex-1 min-w-0 overflow-auto p-5">
          {selected && <>
            <div className="flex gap-2 items-center mb-4">
              <select className="field-input text-sm max-w-xs" value={compareId || ''} onChange={event => setCompareId(event.target.value || undefined)}>
                <option value="">查看完整正文</option>{versions.filter(version => version.id !== selected.id).map(version => <option value={version.id} key={version.id}>与 revision {version.revision} 比较</option>)}
              </select>
              <button disabled={pending} className="btn-primary text-sm ml-auto" onClick={() => void restore()}><RotateCcw size={13} /> 恢复此版本</button>
            </div>
            {provenanceByVersionId.get(selected.id) && (
              <div className="mb-3 rounded-lg border border-stone-200 bg-white px-3.5 py-2 text-xs text-stone-600">
                <strong className="text-stone-800">可核对来源：</strong>
                <span>{provenanceByVersionId.get(selected.id)!.label}</span>
                <span className="ml-2 text-stone-500">· {provenanceByVersionId.get(selected.id)!.detail}</span>
              </div>
            )}
            {diff ? <div className="bg-white border border-stone-200 rounded-lg p-5 whitespace-pre-wrap text-sm leading-7"><span>{diff.prefix}</span><del className="bg-red-100 text-red-800">{diff.removed}</del><ins className="bg-green-100 text-green-800 no-underline">{diff.added}</ins><span>{diff.suffix}</span></div>
              : <pre className="bg-white border border-stone-200 rounded-lg p-5 whitespace-pre-wrap font-sans text-sm leading-7">{selected.content}</pre>}
          </>}
        </main>
      </div>
    </div>
  </div>;
}
