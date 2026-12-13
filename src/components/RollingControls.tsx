import React, { useEffect, useState } from 'react';
import { liveQuery } from 'dexie';
import { Settings2, Sparkles } from 'lucide-react';
import { db } from '../database/db';
import { hasConfiguredLLM, LLMConnectionError } from '../llm';
import { canPerform } from '../services/creation-jobs';
import { planNextEpisodes, createRollingWorker, rollingIntent } from '../services/rolling-planner';
import { useProjectSession } from '../store/ProjectStoreContext';
import type { Project, Volume } from '../types';
import type { AICandidate } from '../v2-types';
import { getRollingRange } from '../utils/workshop-guide';
import { getWebRollingCount } from '../utils/writing-mode';
import { useAIActivity } from './AIActivity';

export function usePendingCandidates(projectId: string) {
  const { onError } = useProjectSession();
  const [pending, setPending] = useState<{ projectId: string; rows: AICandidate[] }>();
  useEffect(() => {
    const sub = liveQuery(() => db.aiCandidates.where('status').equals('pending')
      .filter(c => c.projectId === projectId).toArray()).subscribe({ next: rows => setPending({ projectId, rows }), error: onError });
    return () => sub.unsubscribe();
  }, [projectId, onError]);
  return pending?.projectId === projectId ? pending.rows : undefined;
}

interface Props {
  project: Project;
  volume: Volume;
  onChange: (project: Project) => void;
  onSettings: () => void;
  early?: boolean;
  disabled?: boolean;
}

export default function RollingControls({ project, volume, early, disabled, onChange, onSettings }: Props) {
  const session = useProjectSession();
  const activity = useAIActivity();
  const [requested, setRequested] = useState<number>();
  const [adjusting, setAdjusting] = useState(false);
  const [notice, setNotice] = useState('');
  const text = (zh: string, ja: string) => project.lang === 'ja' ? ja : zh;
  const defaultCount = getWebRollingCount(project);
  const selected = requested ?? Math.min(defaultCount, 20);
  const { start, end, count, limited } = getRollingRange(project, volume, requested);
  const range = count === 1 ? `${start}` : `${start}～${end}`;
  const label = text(`${early ? '提前' : ''}规划第 ${range} 话`, `第${range}話を${early ? '先に' : ''}構成する`);
  const append = localStorage.getItem('ln_episode_append') === 'on';
  const blocked = disabled || (append ? canPerform('rolling', activity.jobState, volume.id) === 'block' : activity.busy);
  const plan = async () => {
    if (append) {
      setNotice('');
      try {
        activity.jobs.enqueueRolling(rollingIntent(project, volume, count), createRollingWorker(session));
        setRequested(undefined);
        setNotice(text('已加入后台续排。执行前会复核范围，发送模型请求时仍需确认。', '連載計画をバックグラウンドに登録しました。実行前に範囲を確認し、送信時に確認できます。'));
      } catch (error) {
        setNotice(error instanceof Error ? error.message : text('无法预约续排，请重新检查。', '連載計画を登録できませんでした。内容を確認してください。'));
      }
      return;
    }
    const release = activity.begin(label, { volumeId: volume.id }, 'background', 'plan');
    if (!release) return;
    setNotice('');
    try {
      await planNextEpisodes(session, project, volume, count, release.signal);
      setRequested(undefined);
    } catch (error) {
      const cancelled = release.signal.aborted || (error instanceof Error && error.name === 'AbortError');
      let message = error instanceof Error ? error.message : text('规划失败，请重试', '再試行してください');
      if (cancelled) message = text('已取消规划', 'キャンセルしました。');
      else if (error instanceof LLMConnectionError && project.lang === 'ja') {
        message = error.useProxy ? 'ローカルプロキシに接続できません。開発サーバーの起動状態を確認してください。'
          : 'AI に接続できません。ネットワークと API の接続設定を確認してください。';
      }
      setNotice(message + (release.requestStarted ? text('（服务商若已收到请求，可能计费）', '（送信先で受信済みの場合、料金が発生することがあります）') : ''));
    } finally { release(); }
  };
  if (!hasConfiguredLLM()) return <button type="button" className="btn-ghost text-xs" disabled={blocked} onClick={onSettings}>
    <Settings2 size={13}/>{text('配置 AI', 'AI 設定')}</button>;
  return <div className="flex min-w-0 flex-wrap items-center gap-2 text-xs">
    <button type="button" className="btn-primary px-2.5 py-1.5 text-xs" disabled={blocked || !count} onClick={plan}><Sparkles size={13}/>{label}</button>
    <button type="button" className="btn-ghost px-2 py-1 text-xs" disabled={blocked} aria-expanded={adjusting} onClick={() => setAdjusting(!adjusting)}>
      <Settings2 size={13}/>{text('调整数量', '話数を変更')}</button>
    {adjusting && <>
      <label className="flex items-center gap-1">{text('仅本次', '今回のみ')}
        <select className="rounded border border-paper-300 bg-paper-50 px-1 py-1" disabled={blocked} value={selected} onChange={e => setRequested(Number(e.target.value))}>
          {Array.from({ length: 20 }, (_, i) => <option key={i} value={i + 1}>{i + 1}{text(' 话', '話')}</option>)}
        </select>
      </label>
      <button type="button" className="text-rose-700 hover:underline disabled:text-stone-500" disabled={blocked || selected === defaultCount}
        onClick={() => onChange({ ...project, webSerial: { ...project.webSerial, rollingCount: selected } })}>
        {text(`设为默认（当前 ${defaultCount}）`, `既定にする（現在${defaultCount}）`)}</button>
    </>}
    {limited && <span>{text(`本次最多 ${count} 话`, `今回は最大${count}話`)}</span>}
    {notice && <span role="status" className="break-words text-rose-700">{notice}</span>}
  </div>;
}
