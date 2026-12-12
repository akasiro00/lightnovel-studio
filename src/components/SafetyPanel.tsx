import React, { useEffect, useState } from 'react';
import { backupService } from '../services/backup-service';
import { projectService } from '../services/project-service';
import { versionService } from '../services/version-service';
import { manuscriptService } from '../services/manuscript-service';
import { migrationService, type DatabaseBackupV1 } from '../services/migration-service';
import { tokenUsageCalibration } from '../services/token-usage-calibration';
import { contextDebugHistory } from '../services/context-builder';
import { useProjectSession } from '../store/ProjectStoreContext';
import { localStorageSync, type LocalSyncState } from '../services/local-storage-sync';
import { formatBytes, inspectStorage, markBackup, type StorageHealth } from '../services/storage-health';
import type { DocumentVersion, ProjectSummary } from '../v2-types';

type ParsedBackup = Awaited<ReturnType<typeof backupService.parseBackup>>;

export default function SafetyPanel({ projectId, onImported, onRefresh, databaseUnavailable = false }: {
  projectId?: string;
  databaseUnavailable?: boolean;
  onImported?: (id: string) => Promise<void>;
  onRefresh?: () => Promise<void>;
}) {
  const session = useProjectSession();
  const [health, setHealth] = useState<StorageHealth>();
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [selected, setSelected] = useState(projectId || '');
  const [parsed, setParsed] = useState<ParsedBackup>();
  const [databaseBackup, setDatabaseBackup] = useState<DatabaseBackupV1>();
  const [mode, setMode] = useState<'copy' | 'overwrite'>('copy');
  const [overwriteId, setOverwriteId] = useState(projectId || '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [versionCount, setVersionCount] = useState(0);
  const [deletedSnapshots, setDeletedSnapshots] = useState<DocumentVersion[]>([]);
  const [debugEnabled, setDebugEnabled] = useState(() => contextDebugHistory.getSettings().enabled);
  const [localSync, setLocalSync] = useState<LocalSyncState>(() => localStorageSync.getState());
  const calibration = tokenUsageCalibration.summary();

  const refresh = async () => {
    setHealth(await inspectStorage());
    if (databaseUnavailable) return;
    setProjects(await projectService.listSummaries());
    if (projectId) {
      setVersionCount(await versionService.countProjectVersions(projectId));
      setDeletedSnapshots(await versionService.listDeletedChapterSnapshots(projectId));
    }
  };
  useEffect(() => { void refresh().catch(e => setError(String(e))); }, [projectId, databaseUnavailable]);
  useEffect(() => localStorageSync.subscribe(() => setLocalSync(localStorageSync.getState())), []);

  const act = async (work: () => Promise<void>) => {
    if (busy) return;
    setBusy(true); setError(''); setMessage('');
    try { await work(); }
    catch (e) { setError(e instanceof Error ? e.message : '操作失败'); }
    finally { setBusy(false); }
  };
  const syncLocalDisk = () => act(() => session.runExclusive(async () => {
    await session.saveNow();
    const summary = await localStorageSync.syncAll();
    const latest = localStorageSync.getState();
    if (!latest.available) {
      setMessage('当前为纯浏览器模式，未检测到本地存储服务（仅本地 npm run dev 模式启用自动落盘）。');
      return;
    }
    await onRefresh?.();
    await refresh();
    if (projectId && session.getCurrent()?.id === projectId && summary.downloaded > 0) {
      await session.reload();
    }
    setMessage(`本地文件夹同步完成：上传 ${summary.uploaded} 部，从磁盘恢复 ${summary.downloaded} 部，一致跳过 ${summary.skipped} 部${summary.failed > 0 ? `，失败 ${summary.failed} 部` : ''}。`);
    if (summary.failed > 0 && latest.errorMessage) {
      setError(latest.errorMessage);
    }
  }, { alreadySyncing: true }));
  const exportOne = () => act(async () => {
    const id = selected || projectId;
    if (!id) throw new Error('请先选择作品。');
    // 失败时仍导出内存里的最新稿件，不能先要求成功保存。
    const memory = session.getCurrent();
    const backup = await backupService.exportProject(id, memory?.id === id ? memory : undefined);
    await backupService.downloadBackup(backup);
    if (!backup.warnings?.length) markBackup(id);
    const counts = backup.counts;
    setMessage(`已导出「${backup.project.project.title}」：${counts.volumes || 0} 卷、${counts.chapters || 0} 章、${counts.documentVersions || 0} 个版本；文件 ${formatBytes(new Blob([JSON.stringify(backup)]).size)}。`);
    if (backup.warnings?.length) setError(backup.warnings.join('；'));
    await refresh();
  });
  const importOne = () => act(() => session.runExclusive(async () => {
    if (!parsed) return;
    if (databaseUnavailable) throw new Error('请先恢复数据库或重试数据库升级，再导入单个作品备份。');
    if (mode === 'overwrite' && !overwriteId) throw new Error('请选择要覆盖的作品。');
    if (mode === 'overwrite' && !window.confirm('将先下载目标作品完整备份，再覆盖指定作品。确定继续？')) return;
    await session.saveNow();
    const result = await backupService.importBackup(parsed.backup, { mode, targetProjectId: mode === 'overwrite' ? overwriteId : undefined });
    const importedId = typeof result === 'string' ? result : result.projectId;
    setParsed(undefined);
    setMessage('导入完成，全部数据已校验并写入。');
    await refresh();
    await onRefresh?.();
    await onImported?.(importedId);
  }));

  return <div className="h-full overflow-y-auto p-6 space-y-6">
    <h2 className="text-lg font-semibold">作品安全与设置</h2>
    {error && <div role="alert" className="p-3 rounded-xl bg-rose-50 text-rose-700">{error}</div>}
    {message && <div role="status" className="p-3 rounded-xl bg-green-50 text-green-800">{message}</div>}
    <section className="bg-white border border-stone-200 rounded-xl p-5 space-y-3">
      <h3 className="font-medium">浏览器存储</h3>
      <p className="text-sm text-stone-600">已用 {formatBytes(health?.usage)} / 配额 {formatBytes(health?.quota)}；{health?.persisted ? '已获得持久存储许可' : '未获得持久存储许可，请定期备份'}。</p>
      {health?.error && <p className="text-sm text-rose-700">{health.error}</p>}
      <button className="btn-ghost" disabled={busy} onClick={() => act(refresh)}>刷新存储用量</button>
    </section>
    <section className="bg-white border border-stone-200 rounded-xl p-5 space-y-3">
      <div className="flex items-center justify-between gap-3">
        <h3 className="font-medium">本地文件夹自动存储</h3>
        <span className={`text-xs px-2 py-0.5 rounded-full ${
          !localSync.available
            ? 'bg-stone-100 text-stone-500'
            : localSync.status === 'error'
              ? 'bg-rose-50 text-rose-700'
              : 'bg-emerald-50 text-emerald-700'
        }`}>
          {!localSync.available
            ? '未启用（纯浏览器模式）'
            : localSync.status === 'syncing'
              ? '同步中…'
              : localSync.status === 'error'
                ? '同步异常'
                : '已连接本地磁盘'}
        </span>
      </div>
      <p className="text-sm text-stone-500">
        本地开发模式下自动把每部作品同步到工作目录 <code>local-data/projects/&lt;projectId&gt;/</code>（可通过环境变量 <code>LN_DATA_DIR</code> 自定义），包含完整备份 <code>project.json</code>、纯文本全稿 <code>manuscript.txt</code> 与元信息 <code>meta.json</code>，不包含接口密钥。
      </p>
      {localSync.available && (
        <div className="text-xs text-stone-600 space-y-1 bg-stone-50 rounded-lg p-3 border border-stone-100">
          <p>磁盘目录：<code>{localSync.dataDir}</code></p>
          <p>
            已落盘作品：{localSync.diskProjectCount} 部
            {localSync.lastSyncedAt ? ` · 最近同步：${new Date(localSync.lastSyncedAt).toLocaleString()}` : ''}
          </p>
          {localSync.lastSummary && (
            <p>上次全量同步：上传 {localSync.lastSummary.uploaded} · 恢复 {localSync.lastSummary.downloaded} · 一致跳过 {localSync.lastSummary.skipped}{localSync.lastSummary.failed > 0 ? ` · 失败 ${localSync.lastSummary.failed}` : ''}</p>
          )}
          {localSync.errorMessage && <p className="text-rose-700">错误：{localSync.errorMessage}</p>}
        </div>
      )}
      <button className="btn-ghost" disabled={busy || localSync.status === 'syncing'} onClick={syncLocalDisk}>
        {localSync.status === 'syncing' ? '同步中…' : '立即全量同步'}
      </button>
    </section>
    <section className="bg-white border border-stone-200 rounded-xl p-5 space-y-3">
      <h3 className="font-medium">完整备份</h3>
      <p className="text-sm text-stone-500">包含总纲、卷、章、场景、角色、版本、记忆、候选与审核记录。接口密钥和模型配置不包含在备份中。</p>
      <select aria-label="选择备份作品" className="field-input" value={selected} onChange={e => setSelected(e.target.value)}>
        <option value="">请选择作品</option>{projects.map(p => <option key={p.id} value={p.id}>{p.title}</option>)}
      </select>
      <button className="btn-primary" disabled={busy || !(selected || projectId)} onClick={exportOne}>下载完整备份</button>
    </section>
    <section className="bg-white border border-stone-200 rounded-xl p-5 space-y-3">
      <h3 className="font-medium">导入与恢复</h3>
      <label className="block text-sm">选择项目备份文件<input aria-label="选择项目备份文件" type="file" accept=".json,application/json" disabled={busy} className="block mt-2" onChange={e => {
        const file = e.target.files?.[0];
        e.target.value = '';
        if (file) void act(async () => {
          setParsed(undefined); setDatabaseBackup(undefined);
          const contents = await file.text();
          if (JSON.parse(contents)?.format === 'lightnovel-studio-database') {
            setDatabaseBackup(migrationService.parseDatabaseBackup(contents));
          } else {
            setParsed(await backupService.parseBackup(contents));
          }
        });
      }} /></label>
      {databaseBackup && <div className="space-y-3 border-t border-stone-100 pt-3">
        <p className="font-medium">数据库升级前备份 · Schema {databaseBackup.schemaVersion}</p>
        <p className="text-sm">备份时间：{new Date(databaseBackup.exportedAt).toLocaleString()}；共 {Object.keys(databaseBackup.stores).length} 张表、{Object.values(databaseBackup.counts).reduce((sum, count) => sum + count, 0)} 条记录。</p>
        <p className="text-sm text-amber-800">此备份恢复会替换当前浏览器的全部作品。操作前会先下载当前数据库备份，恢复后页面会重新载入。</p>
        <button className="btn-primary" disabled={busy} onClick={() => act(() => session.runExclusive(async () => {
          if (!window.confirm('确定用此数据库备份替换当前浏览器的全部作品、版本与记忆？操作前将下载当前数据库备份。')) return;
          await session.saveNow();
          await migrationService.restoreDatabaseBackup(databaseBackup);
          window.location.reload();
        }))}>恢复数据库备份</button>
        <button className="btn-ghost ml-3" disabled={busy} onClick={() => setDatabaseBackup(undefined)}>取消</button>
      </div>}
      {parsed && <div className="space-y-3 border-t border-stone-100 pt-3">
        <p className="font-medium">预览：{parsed.backup.project.project.title}</p>
        <p className="text-sm">{parsed.backup.counts.volumes || 0} 卷 · {parsed.backup.counts.chapters || 0} 章 · {parsed.backup.project.chapters.reduce((sum, c) => sum + c.wordCount, 0).toLocaleString()} 字 · {parsed.backup.counts.documentVersions || 0} 个版本</p>
        <p className="text-xs text-stone-500">创建：{new Date(parsed.backup.project.project.createdAt).toLocaleString()} · 修改：{new Date(parsed.backup.project.project.updatedAt).toLocaleString()}</p>
        {parsed.warnings.map((warning, i) => <p key={i} className="text-sm text-amber-700">{warning}</p>)}
        <label className="block text-sm"><input type="radio" checked={mode === 'copy'} onChange={() => setMode('copy')} /> 导入为新作品（重建全部 ID）</label>
        <label className="block text-sm"><input type="radio" checked={mode === 'overwrite'} onChange={() => setMode('overwrite')} /> 覆盖指定作品（覆盖前自动备份）</label>
        {mode === 'overwrite' && <select aria-label="覆盖目标作品" className="field-input" value={overwriteId} onChange={e => setOverwriteId(e.target.value)}><option value="">请选择目标</option>{projects.map(p => <option value={p.id} key={p.id}>{p.title}</option>)}</select>}
        {databaseUnavailable && <p className="text-sm text-amber-800">请先恢复数据库升级前备份，或关闭设置并重试数据库升级，再导入单个作品。</p>}
        <button className="btn-primary" disabled={busy || databaseUnavailable} onClick={importOne}>确认导入</button>
        <button className="btn-ghost ml-3" disabled={busy} onClick={() => setParsed(undefined)}>取消</button>
      </div>}
    </section>
    <section className="bg-white border border-stone-200 rounded-xl p-5 space-y-3">
      <h3 className="font-medium">版本保留与上下文记录</h3>
      <p className="text-sm text-stone-500">每章自动检查点保留最近 20 条；手动、AI 接受、改写前和恢复版本不会自动删除。</p>
      {versionCount > 5000 && <p className="text-amber-700 text-sm">版本占用较大，建议清理自动检查点并下载备份。</p>}
      <button className="btn-ghost" disabled={busy || !projectId} onClick={() => act(async () => {
        if (!projectId) return;
        const count = await versionService.cleanupAutoCheckpoints(projectId);
        await refresh();
        setMessage(`已清理 ${count} 条自动检查点；其他版本保留。`);
      })}>清理当前作品自动检查点</button>
      <p className="text-xs text-stone-500">当前作品共 {versionCount} 个版本。</p>
      <p className="text-xs text-stone-500">Token 用量校准：已记录 {calibration.sampleCount}/50 次接口返回的真实用量。
        {calibration.ready ? ` 估算校准系数 ${calibration.coefficient?.toFixed(3)}。` : ' 达到 50 次后提供校准系数。'}</p>
      <label className="block text-sm"><input type="checkbox" checked={debugEnabled} onChange={e => {
        try { contextDebugHistory.setSettings({ enabled: e.target.checked, maxEntries: 30 }); setDebugEnabled(e.target.checked); }
        catch (error) { setError(error instanceof Error ? error.message : '设置保存失败。'); }
      }} /> 保留最近 30 次上下文调试记录</label>
    </section>
    {!!deletedSnapshots.length && <section className="bg-white border border-stone-200 rounded-xl p-5 space-y-3">
      <h3 className="font-medium">已删除章节的正文快照</h3>
      <p className="text-xs text-stone-500">删除章节前的正文仍保留在版本历史中，恢复将新建版本并重建章节。</p>
      {deletedSnapshots.map(version => <details key={version.id} className="border-t border-stone-100 pt-3">
        <summary className="cursor-pointer text-sm">{version.chapterTitle || '已删除章节'} · r{version.revision} · {new Date(version.createdAt).toLocaleString()}</summary>
        <pre className="whitespace-pre-wrap text-sm leading-loose my-3">{version.content}</pre>
        <button className="btn-ghost text-sm" disabled={busy} onClick={() => act(() => session.runExclusive(async () => {
          await session.saveNow();
          await manuscriptService.restoreVersion(version.id);
          if (session.getCurrent()?.id === projectId) await session.reload();
          await refresh();
          setMessage('已恢复章节并创建新的恢复版本。');
        }))}>恢复此章节</button>
      </details>)}
    </section>}
  </div>;
}
