import React, { useEffect, useMemo, useState } from 'react';
import { ArrowRight, CheckCircle2, CornerDownRight } from 'lucide-react';
import type { Project, View } from '../types';
import type { PlotThread } from '../v2-types';
import { memoryService, type MemoryCenterSnapshot } from '../services/memory-service';
import { checkVoices, handoff, milestones, nextAction, phase, threadReminder } from '../services/book-health';
import { usageReport } from '../services/usage-ledger';
import { useProjectSession } from '../store/ProjectStoreContext';
import { usePresetDisplay } from './PresetDisplay';
import RollingControls, { usePendingCandidates } from './RollingControls';

type Props = { project: Project; onChange: (project: Project) => void; navigate: (view: View, targetId?: string) => void };
const tabs = [['健康检查', '点検'], ['章节衔接', '章のつながり'], ['伏笔进度', '伏線'], ['AI 费用', 'AI 利用料']];

function Usage({ project }: Pick<Props, 'project'>) {
  const { total, volumes, chapters } = usageReport(project);
  const rows = [{ id: 'total', title: '全书合计', ...total }, ...volumes.filter(r => r.calls), ...chapters.filter(r => r.calls)];
  return <div className="overflow-auto"><table className="w-full whitespace-nowrap text-right text-xs leading-9 tabular-nums">
    <thead className="text-stone-500"><tr><th className="text-left">统计范围</th>{['请求', '输入', '输出', '缓存读', '缓存写', '已知估费 / 元', '未计价'].map(h => <th className="pl-4" key={h}>{h}</th>)}</tr></thead>
    <tbody>{rows.map(r => <tr className="border-t" key={r.id}><td className="max-w-60 truncate text-left">{r.title}</td>
      <td>{r.calls}</td><td>{r.input.toLocaleString()}</td><td>{r.output.toLocaleString()}</td><td>{r.noCacheInfo === r.calls ? '未知' : r.cached}</td><td>{r.write}</td>
      <td>{r.unknown === r.calls ? '未知' : r.cost.toFixed(6)}</td><td>{r.unknown}</td></tr>)}</tbody>
  </table><p className="my-4 text-xs text-stone-500">本机累计 · 仅含接口已返回的用量 · {total.noCacheInfo} 次未返回缓存读取量 · 未计价请求不计入金额</p></div>;
}

export default function HealthPanel({ project, navigate, onChange }: Props) {
  const { label } = usePresetDisplay();
  const session = useProjectSession();
  const [tab, select] = useState(0);
  const [memory, load] = useState<MemoryCenterSnapshot>();
  const candidates = usePendingCandidates(project.id);
  const action = nextAction(project, candidates);
  const arc = project.volumes.find(v => v.id === action.volumeId);
  const [id, setId] = useState(action.chapterId ?? project.chapters.at(-1)?.id ?? '');
  const chapter = project.chapters.find(c => c.id === id);
  const bridge = handoff(project, id);
  const voices = useMemo(() => checkVoices(project), [project]);
  const last = project.chapters.reduce((n, c) => c.content.trim() ? Math.max(n, c.number) : n, 0);
  const issues: { text: string; view: View; id?: string }[] = [];
  if (!project.storyOutline.trim()) issues.push({ text: '缺少故事总纲', view: 'story' });
  if (!project.volumes.length) issues.push({ text: '尚未分卷', view: 'volumes' });
  for (const v of project.volumes) {
    if (!v.outline.trim() || v.outlineStale) issues.push({ text: `${v.title} · 卷纲${v.outlineStale ? '待复核' : '为空'}`, view: 'volumes' });
    if (project.chapters.filter(c => c.volumeId === v.id).length < v.targetChapterCount) issues.push({ text: `${v.title} · 未达到目标章数`, view: 'plot' });
  }
  for (const c of project.chapters) {
    if (c.outlineStale || !c.summary.trim()) issues.push({ text: `${c.title} · 章纲${c.outlineStale ? '待复核' : '为空'}`, view: 'plot' });
    if (c.number < last && !c.content.trim()) issues.push({ text: `${c.title} · 正文断档`, view: 'write', id: c.id });
  }
  const pending = new Set(memory?.proposals.filter(p => p.status === 'pending').map(p => p.id));
  for (const conflict of memory?.conflicts ?? []) if (pending.has(conflict.proposalId)) issues.push({ text: `记忆冲突 · ${conflict.explanation}`, view: 'memory' });
  const threads = memory?.threads ?? [];
  const open = threads.filter(t => threadReminder(t, last));
  useEffect(() => {
    let active = true;
    memoryService.getSnapshot(project.id).then(rows => { if (active) load(rows); }).catch(session.onError);
    return () => { active = false; };
  }, [project.id, session]);
  const time = { timelineId: chapter?.scenes[0]?.timelineId || 'main', order: chapter?.scenes[0]?.storyOrder ?? chapter?.number ?? 0 };
  const states = memory?.states.filter(s => s.status === 'confirmed' && s.storyTime.timelineId === time.timelineId && s.storyTime.order <= time.order)
    .sort((a, b) => b.storyTime.order - a.storyTime.order || b.updatedAt - a.updatedAt)
    .filter((s, index, all) => all.findIndex(x => x.characterEntityId === s.characterEntityId) === index) ?? [];
  const name = (entity?: string) => memory?.entities.find(e => e.id === entity)?.canonicalName;
  async function change(t: PlotThread, value: keyof typeof milestones) {
    await session.runExclusive(async () => {
      await session.saveNow();
      if (session.getCurrent()?.id !== project.id) throw new Error('作品已切换');
      const finished = value === 'resolved' || value === 'abandoned';
      const updated = await memoryService.updatePlotThreadStatus(project.id, t.id, {
        status: finished ? value : value === 'planned' || value === 'planted' ? 'open' : 'developing',
        milestone: finished ? undefined : value, lastProgressChapter: chapter?.number,
        payoffAt: value === 'resolved' && chapter ? time : undefined,
      });
      await session.reload();
      load(prev => prev && { ...prev, threads: prev.threads.map(row => row.id === t.id ? updated : row) });
    });
  }
  return <div className="h-full overflow-auto bg-paper-100 text-sm text-stone-700 scrollbar-thin">
    <nav className="flex flex-wrap gap-4 border-b border-paper-300 bg-paper-50 px-6">{tabs.map(([zh, ja], i) => <button key={zh} onClick={() => select(i)} className={`border-b-2 py-3 transition-colors ${i === tab ? 'border-rose-600 font-medium text-rose-700' : 'border-transparent text-stone-500 hover:text-stone-800'}`}>{label(zh, ja)}</button>)}</nav>
    <div className="mx-auto max-w-5xl p-6">
      <div className="paper-sheet p-5 sm:p-6 space-y-4">
      {tab === 0 && <>
        {arc ? <RollingControls project={project} volume={arc} onChange={onChange} disabled={!candidates} onSettings={() => navigate('settings')} />
          : <button className="btn-primary" disabled={project.writingMode === 'web' && !candidates} onClick={() => navigate(action.view, action.candidateId ?? action.chapterId)}>下一步 · {action.text}<ArrowRight size={15}/></button>}
        <h3 className="font-semibold">规划与连续性 · {issues.length}</h3>
        {!issues.length && memory && <p className="flex items-center gap-2 text-moss-600"><CheckCircle2 size={16}/>未发现规划缺口或待处理冲突</p>}
        <div className="divide-y">{issues.map((issue, i) => <button key={i} className="flex w-full items-center justify-between gap-3 py-3 text-left" onClick={() => navigate(issue.view, issue.id)}>{issue.text}<ArrowRight size={14}/></button>)}</div>
        <button className="btn-ghost" onClick={() => select(2)}>待跟进伏笔 · {open.length}<ArrowRight size={14}/></button>
        <h3 className="font-semibold">
          声线与称呼 · {voices.length} 处待复核
          {voices.length > 0 && (
            <span className="ml-2 text-xs font-normal text-stone-500">
              （锁定硬冲突 {voices.filter(v => v.severity === 'hard').length} · 强提醒 {voices.filter(v => v.severity === 'strong').length} · 软建议 {voices.filter(v => v.severity === 'soft').length}）
            </span>
          )}
        </h3>
        {voices.map((row, i) => (
          <div key={i} className="border-b pb-3 space-y-1">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${
                  row.severity === 'hard' ? 'bg-rose-100 text-rose-800'
                    : row.severity === 'strong' ? 'bg-amber-100 text-amber-900'
                      : 'bg-stone-200 text-stone-700'
                }`}>
                  {row.severity === 'hard' ? '锁定硬冲突' : row.severity === 'strong' ? '强提醒' : '软建议'}
                </span>
                <span className="text-rose-700">
                  {project.chapters.find(c => c.id === row.chapterId)?.title} · 第 {row.line} 行 · {row.tip}
                </span>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button type="button" className="text-aiiro-700 hover:underline" onClick={() => navigate('write', row.chapterId)}>查看原文</button>
                <button type="button" className="text-stone-600 hover:underline" onClick={() => navigate('characters')}>修订角色规则</button>
              </div>
            </div>
            {row.excusedContext && <p className="text-[11px] text-amber-800">{row.excusedContext}</p>}
            <p className="break-words font-serif">{row.quote}</p>
          </div>
        ))}
      </>}
      {(tab === 1 || tab === 2) && <label className="block">{tab === 2 ? '本次推进章节' : '衔接目标'}<select className="field-input mt-2" value={id} onChange={e => setId(e.target.value)}>{project.chapters.map(c => <option key={c.id} value={c.id}>{c.number} · {c.title}</option>)}</select></label>}
      {tab === 1 && chapter && <>
        <h3 className="font-semibold">上章落点 · {bridge.previous?.title || '开篇'}</h3>
        <p className="whitespace-pre-wrap break-words border-l-2 border-rose-300 pl-4 font-serif leading-loose">{bridge.ending || '暂无前文'}</p>
        {bridge.unclosed && <p>上章冲突与结果：{bridge.unclosed}</p>}
        <h3 className="font-semibold">人物近况 · {states.length}</h3>
        {states.map(s => <p key={s.id}>{[name(s.characterEntityId), name(s.locationEntityId), s.physicalCondition, s.emotionalCondition, ...s.currentGoals].filter(Boolean).join(' · ')}</p>)}
        <h3 className="font-semibold">本章推进</h3><p>{bridge.goal || '缺少章纲'}</p>
        {open.filter(t => phase(t) !== 'planned' && t.introducedAt.timelineId === time.timelineId && t.introducedAt.order <= time.order).map(t => <p key={t.id}>{t.title} · {threadReminder(t, chapter.number)}</p>)}
        <h3 className="font-semibold">开场暂不披露</h3><p>{[...bridge.hold, ...open.filter(t => phase(t) === 'planned').map(t => t.title)].join('；') || '暂无后续节落点或计划伏笔'}</p>
        <button className="btn-primary" onClick={() => navigate('write', id)}><CornerDownRight size={15}/>进入写作台</button>
      </>}
      {tab === 2 && <>{!threads.length && <button className="btn-ghost" onClick={() => navigate('memory')}>前往记忆中心添加伏笔<ArrowRight size={14}/></button>}
        {threads.map(t => <div className="flex flex-wrap items-center justify-between gap-3 border-b pb-3" key={t.id}>
          <div className="min-w-0 flex-1 break-words"><strong>{t.title}</strong><p className="mt-1 text-xs text-stone-500">{threadReminder(t, last) || milestones[phase(t)][0]}</p></div>
          <select className="rounded border p-2" aria-label={t.title} value={phase(t)} onChange={e => change(t, e.target.value as keyof typeof milestones).catch(session.onError)}>
            {Object.entries(milestones).map(([v, pair]) => <option value={v} key={v}>{label(pair[0], pair[1])}</option>)}
          </select></div>)}
      </>}
      {tab === 3 && <Usage project={project}/>}
      </div>
    </div>
  </div>;
}
