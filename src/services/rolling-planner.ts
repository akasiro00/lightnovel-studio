import { consumeGenerationResults, setNextRequestSelectionSummary } from '../llm';
import { episodeAppendSchema, isAppend } from '../database/episode-schema';
import { appendPreview, buildRollingInput, selectRollingThreads } from './episode-append';
import type { RollingIntent, RollingWorker } from './creation-jobs';
import { db } from '../database/db';
import { generateNextEpisodeOutlines } from '../generation';
import { mergeVolumeOutlines } from '../planning';
import type { ProjectSession } from '../store/ProjectStoreContext';
import type { Chapter, Project, Volume } from '../types';
import type { AICandidate } from '../v2-types';
import { candidateService, type ProjectSnapshotPayload } from './candidate-service';
import { getRollingRange, hasSerialOrder } from '../utils/workshop-guide';
import { readPlanningBase, savePlanningCandidate } from './ai-candidate-helpers';
import { projectService } from './project-service';

export async function openThreadsForPlanning(projectId: string, project?: Project) {
  const threads = await db.plotThreads.where('projectId').equals(projectId).toArray();
  if (project) return selectRollingThreads(project, threads);
  return threads.filter(t => t.status === 'open' || t.status === 'developing')
    .sort((a, b) => (b.lastProgressChapter ?? 0) - (a.lastProgressChapter ?? 0) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    .slice(0, 12)
    .map(({ title, description }) => ({ title, description }));
}

export function pendingEpisodePlan(projectId: string, volumeId: string) {
  return db.aiCandidates.where('targetId').equals(volumeId)
    .filter(c => c.projectId === projectId && c.status === 'pending' && c.taskType === 'web_episode_outlines').first();
}

function matchesPlan(row: AICandidate, projectId: string, volumeId: string) {
  return row.projectId === projectId && row.targetType === 'outline' && row.targetId === volumeId
    && row.taskType === 'web_episode_outlines' && row.status === 'pending' && !!row.baseProjectHash;
}

// The inline view only describes new outlines. Any other snapshot changes need full review.
export function episodePreview(project: Project, volumeId: string, candidate: AICandidate) {
  const arc = project.volumes.at(-1);
  if (isAppend(candidate.payload)) {
    if (!matchesPlan(candidate, project.id, volumeId)) return;
    try { return appendPreview(project, candidate, episodeAppendSchema.parse(candidate.payload)); }
    catch { return undefined; }
  }
  const payload = candidate.payload as Partial<ProjectSnapshotPayload> | undefined;
  const next = payload?.project;
  if (!matchesPlan(candidate, project.id, volumeId) || project.writingMode !== 'web' || arc?.id !== volumeId
    || payload?.kind !== 'project_snapshot' || !next || !Array.isArray(next.chapters) || !Array.isArray(next.volumes)) return;
  const added = next.chapters.slice(project.chapters.length);
  const { count, existing } = getRollingRange(project, arc, added.length);
  if (!count || count !== added.length || next.chapters.some(c => !c) || next.volumes.some(v => !v)
    || !hasSerialOrder(next) || added.some(c => c.volumeId !== volumeId || typeof c.id !== 'string' || !c.id.trim()
      || typeof c.title !== 'string' || !c.title.trim() || typeof c.summary !== 'string' || !c.summary.trim()
      || c.content !== '' || c.wordCount !== 0 || !Array.isArray(c.scenes) || c.scenes.length || c.status || c.outlineStale || c.currentVersionId)) return;
  const expected = { ...project, chapters: [...project.chapters, ...added], volumes: project.volumes.map(v => v.id === volumeId
    ? { ...v, targetChapterCount: Math.max(v.targetChapterCount, existing + count) } : v) };
  if (JSON.stringify(expected) === JSON.stringify(next)) return added;
}

async function requireCurrentPlan(session: ProjectSession, projectId: string, volumeId: string, shown: AICandidate) {
  if (session.getCurrent()?.id !== projectId || !matchesPlan(shown, projectId, volumeId)) throw new Error('作品或续排目标不匹配');
  await session.saveNow();
  const row = await candidateService.get(shown.id);
  if (!row || !matchesPlan(row, projectId, volumeId) || session.getCurrent()?.id !== projectId
    || JSON.stringify(row) !== JSON.stringify(shown)) throw new Error('候选已变化，请重新核对');
  return row;
}

export function editEpisodePlan(session: ProjectSession, projectId: string, volumeId: string, shown: AICandidate,
  changes: Pick<Chapter, 'id' | 'title' | 'summary'>[]) {
  return session.runExclusive(async () => {
    const row = await requireCurrentPlan(session, projectId, volumeId, shown);
    const project = await projectService.loadView(projectId);
    const added = project && episodePreview(project, volumeId, row);
    if (!project || !added || changes.length !== added.length || session.getCurrent()?.id !== projectId) {
      throw new Error('作品或话纲已变化，请重新审核');
    }
    const edited = added.map((chapter, i) => {
      const change = changes[i];
      if (change?.id !== chapter.id || !change.title.trim() || !change.summary.trim()) throw new Error('请核对话号、标题和梗概');
      return { ...chapter, title: change.title.trim(), summary: change.summary.trim() };
    });
    if (isAppend(row.payload)) await candidateService.editAppend(row, edited);
    else {
      const snapshot = (row.payload as ProjectSnapshotPayload).project;
      await candidateService.updateProjectSnapshot(row.id, { ...snapshot, chapters: [...project.chapters, ...edited] }, {}, row);
    }
    await session.reload();
  });
}

export function reviewEpisodePlan(session: ProjectSession, projectId: string, volumeId: string, shown: AICandidate, decision: 'accept' | 'reject') {
  return session.runExclusive(async () => {
    const row = await requireCurrentPlan(session, projectId, volumeId, shown);
    let chapterId: string | undefined;
    if (decision === 'accept') {
      const project = await projectService.loadView(projectId);
      const first = project && episodePreview(project, volumeId, row)?.[0];
      if (!first || session.getCurrent()?.id !== projectId) throw new Error('作品或话纲已变化，请重新审核');
      chapterId = first.id;
      await candidateService.accept(row.id, row);
    } else await candidateService.reject(row.id, row);
    // Acceptance is committed. A failed reload must never send the same decision twice.
    try { await session.reload(); }
    catch { return { chapterId, reloadFailed: true }; }
    return { chapterId, reloadFailed: false };
  });
}

export async function planNextEpisodes(session: ProjectSession, source: Project, target: Volume, requested: number, signal?: AbortSignal) {
  signal?.throwIfAborted();
  await session.saveNow();
  const current = session.getCurrent();
  if (!current || current.id !== source.id) throw new Error('当前作品已切换');
  if (current.chapters.length !== source.chapters.length || !hasSerialOrder(current)) throw new Error('话号或篇序已变化，请重新核对');
  const base = await readPlanningBase(session, current);
  const project = await projectService.loadView(current.id);
  if (!project || project.chapters.length !== current.chapters.length || !hasSerialOrder(project)
    || project.chapters.some((c, i) => c.id !== current.chapters[i].id || c.volumeId !== current.chapters[i].volumeId)) {
    throw new Error('作品结构已变化，请重新载入后核对话号');
  }
  const arc = project.volumes[project.volumes.length - 1];
  if (!arc || arc.id !== target.id || current.volumes[current.volumes.length - 1]?.id !== arc.id) throw new Error('请在最后一篇继续规划');
  if (project.writingMode !== 'web' || !project.storyOutline.trim() || !arc.outline.trim()) {
    throw new Error('请先确认当前作品的连载主线和篇纲');
  }
  if (arc.outlineStale || project.chapters.some(c => c.volumeId === arc.id && c.outlineStale)) throw new Error('请先复核本篇的篇纲和话纲');
  const { count, existing } = getRollingRange(project, arc, requested);
  if (!count) throw new Error('请检查规划数量，本篇满 500 话后需开启下一篇');
  const pending = await pendingEpisodePlan(project.id, arc.id);
  if (pending) throw new Error('本篇已有待审话纲，请先前往候选审核');
  const threadRows = await db.plotThreads.where('projectId').equals(project.id).toArray();
  const rolling = buildRollingInput(project, arc.id, count, threadRows);
  if (await projectService.getAggregateHash(project.id) !== base || session.getCurrent()?.id !== project.id) throw new Error('作品已变化，请重新载入');
  signal?.throwIfAborted();
  setNextRequestSelectionSummary(rolling.selectionSummary);
  let outlines;
  try {
    outlines = await generateNextEpisodeOutlines(project, arc, count, rolling.threads);
  } finally {
    setNextRequestSelectionSummary(undefined);
  }
  signal?.throwIfAborted();
  if (outlines.length !== count || outlines.some((o, i) => o.number !== existing + i + 1)) throw new Error('话纲数量或编号不正确，请重试');
  const latest = await projectService.loadView(project.id);
  const latestThreads = await db.plotThreads.where('projectId').equals(project.id).toArray();
  if (!latest || buildRollingInput(latest, arc.id, count, latestThreads).base.inputDigest !== rolling.base.inputDigest) {
    throw new Error('篇幅进度、已确认伏笔或前置话纲已变化，请重新规划');
  }
  const working = mergeVolumeOutlines(project, arc.id, outlines);
  // Only the capacity changes. Updating the arc plan itself would invalidate already written episodes.
  working.volumes = working.volumes.map(v => v.id === arc.id
    ? { ...v, targetChapterCount: Math.max(v.targetChapterCount, existing + count) } : v);
  const id = await savePlanningCandidate(session, working, 'web_episode_outlines', base, undefined, arc.id);
  return { id, count: outlines.length };
}

export function rollingIntent(project: Project, volume: Volume, count: number): RollingIntent {
  return { kind: 'rolling', projectId: project.id, volumeId: volume.id, count, automatic: false,
    number: project.chapters.length + 1, tailChapterId: project.chapters.at(-1)?.id ?? null };
}

export function createRollingWorker(session: ProjectSession): RollingWorker {
  return async (intent, control) => {
    const { signal } = control;
    const { projectId, volumeId, count } = intent;
    const lock = { waitForIdle: true, signal };
    function checkCurrent() {
      signal.throwIfAborted();
      const current = session.getCurrent();
      if (!current || current.id !== projectId) throw new Error('当前作品已切换');
      return current;
    }
    const prepared = await session.runExclusive(async () => {
      checkCurrent();
      await session.saveNow();
      const hash = await readPlanningBase(session, checkCurrent());
      const project = await projectService.loadView(projectId);
      if (!project || project.chapters.length + 1 !== intent.number || (project.chapters.at(-1)?.id ?? null) !== intent.tailChapterId) {
        const latestArc = project?.volumes.at(-1);
        const latestRange = project && latestArc ? getRollingRange(project, latestArc, count) : undefined;
        const rangeHint = latestRange && latestRange.count > 0
          ? `（最新范围为第 ${latestRange.start}${latestRange.count > 1 ? `～${latestRange.end}` : ''} 话）`
          : '';
        throw new Error(`末话或规划范围已变化${rangeHint}，请确认新范围后再重新发起续排。`);
      }
      if (await pendingEpisodePlan(projectId, volumeId)) throw new Error('本篇已有待审话纲，请先审核。');
      const rows = await db.plotThreads.where('projectId').equals(projectId).toArray();
      return { project, hash, ...buildRollingInput(project, volumeId, count, rows) };
    }, lock);
    checkCurrent();
    control.phase('running');
    setNextRequestSelectionSummary(prepared.selectionSummary);
    let episodes;
    try {
      episodes = await generateNextEpisodeOutlines(prepared.project, prepared.arc, count, prepared.threads);
    } finally {
      setNextRequestSelectionSummary(undefined);
    }
    const telemetry = consumeGenerationResults();
    checkCurrent();
    control.phase('waiting');
    const payload = episodeAppendSchema.parse({ ...prepared.base, episodes });
    for (;;) {
      const result = await session.runExclusive(async () => {
        checkCurrent();
        try { await session.saveNow(); }
        catch { return undefined; }
        checkCurrent();
        control.phase('committing');
        const { id: candidateId } = await candidateService.create({ projectId, taskType: 'web_episode_outlines',
          targetType: 'outline', targetId: volumeId, baseProjectHash: prepared.hash, payload, ...telemetry });
        try { await session.reload(); }
        catch { return { candidateId, reloadFailed: true, message: '话纲已保存，界面刷新失败。请点击「重新载入结果」或前往候选审核查看，无需重新规划。' }; }
        return { candidateId, message: `已生成 ${count} 话候选，确认后才会追加到本篇。` };
      }, lock);
      if (result) return result;
      await control.waitForRetry();
    }
  };
}
