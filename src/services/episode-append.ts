import type { Project, Chapter } from '../types';
import type { AICandidate, PlotThread } from '../v2-types';
import { episodeAppendSchema, type EpisodeAppend } from '../database/episode-schema';
import { sha256Sync } from '../database/hash';
import { buildNextEpisodeOutlinesPrompt } from '../generation';
import { estimateTokens } from './context-builder';
import type { RequestSelectionSummary } from '../llm';
import { getRollingRange, hasSerialOrder } from '../utils/workshop-guide';

export interface SelectedRollingThread {
  id: string;
  title: string;
  description: string;
  reason: string;
  source: string;
}

export function selectRollingThreadsWithReasons(project: Project, rows: PlotThread[]): {
  selected: SelectedRollingThread[];
  excludedCount: number;
  totalOpen: number;
} {
  const arc = project.volumes.at(-1);
  const goal = [arc?.outline, ...project.chapters.slice(-5).map(c => c.summary)].join('\n');
  const names = project.characters.map(c => c.name).filter(name => name && goal.includes(name));
  const scoreOf = (thread: PlotThread) => {
    const text = thread.title + thread.description;
    const goalHit = !!thread.title && goal.includes(thread.title);
    const matchedNames = names.filter(name => text.includes(name));
    return {
      score: Number(goalHit) * 2 + Number(matchedNames.length > 0),
      goalHit,
      matchedNames,
    };
  };
  const open = rows.filter(t => t.projectId === project.id && (t.status === 'open' || t.status === 'developing'));
  const ranked = open
    .map(thread => ({ thread, ...scoreOf(thread) }))
    .sort((a, b) => b.score - a.score
      || (b.thread.lastProgressChapter ?? 0) - (a.thread.lastProgressChapter ?? 0)
      || (a.thread.id < b.thread.id ? -1 : a.thread.id > b.thread.id ? 1 : 0));
  const kept = ranked.slice(0, 12).map(({ thread, goalHit, matchedNames }) => {
    const reasons: string[] = [];
    if (goalHit) reasons.push('命中当前篇纲或近5话目标');
    if (matchedNames.length) reasons.push(`关联角色：${matchedNames.slice(0, 3).join('、')}`);
    if (thread.lastProgressChapter) reasons.push(`第 ${thread.lastProgressChapter} 话近期推进`);
    if (!reasons.length) reasons.push('未回收伏笔按序入选');
    return {
      id: thread.id,
      title: thread.title,
      description: thread.description,
      reason: reasons.join(' · '),
      source: `伏笔 ${thread.id.slice(0, 8)} · ${thread.sourceIds.length} 条原文来源`,
    };
  });
  return { selected: kept, excludedCount: Math.max(0, open.length - kept.length), totalOpen: open.length };
}

export function selectRollingThreads(project: Project, rows: PlotThread[]) {
  return selectRollingThreadsWithReasons(project, rows).selected.map(({ title, description }) => ({ title, description }));
}

export function buildRollingInput(project: Project, volumeId: string, count: number, rows: PlotThread[]) {
  const arc = project.volumes.at(-1);
  if (project.writingMode !== 'web' || !arc || arc.id !== volumeId || !hasSerialOrder(project)
    || !project.storyOutline.trim() || !arc.outline.trim() || arc.outlineStale
    || project.chapters.some(c => c.volumeId === volumeId && c.outlineStale)) throw new Error('连载主线、篇序或话纲已变化，请复核。');
  const range = getRollingRange(project, arc, count);
  if (!count || count !== range.count) throw new Error('规划范围已变化，请核对篇容量。');
  const threadSelection = selectRollingThreadsWithReasons(project, rows);
  const threads = threadSelection.selected.map(({ title, description }) => ({ title, description }));
  const { prompt } = buildNextEpisodeOutlinesPrompt(project, arc, count, threads);
  const threadsTokens = estimateTokens(threads.map(t => `${t.title}：${t.description}`).join('\n'));
  const totalTokens = estimateTokens(prompt);
  const selectionSummary: RequestSelectionSummary = {
    included: threadSelection.selected.map(({ title, reason, source }) => ({ title: `伏笔 · ${title}`, reason, source })),
    excludedCount: threadSelection.excludedCount,
    excludedNote: threadSelection.excludedCount > 0 ? `另有 ${threadSelection.excludedCount} 条未回收伏笔因 12 条上限未入选` : undefined,
    budgetBySection: {
      总输入估算: totalTokens,
      伏笔线索: threadsTokens,
      主线篇纲与近5话: Math.max(0, totalTokens - threadsTokens),
    },
  };
  const inputDigest = sha256Sync(JSON.stringify({ inputVersion: 2, prompt, lang: project.lang, count,
    volumes: project.volumes.map(v => [v.id,v.number,v.outlineStale ?? false]),
    chapters: project.chapters.map(c => [c.id,c.volumeId,c.number,c.title,c.summary,c.outlineStale ?? false]),
  }));
  const tail = project.chapters.at(-1);
  return { arc, threads, selectionSummary, base: { kind:'episode_append', version:1, inputVersion:2, inputDigest,
    tailChapterId: tail?.id ?? null, tailNumber: tail?.number ?? 0, arcSize:range.existing, count } as const };
}

export function appendPreview(project: Project, row: AICandidate, data: EpisodeAppend): Chapter[] {
  const arc = project.volumes.at(-1);
  if (!arc || row.targetId !== arc.id || row.taskType !== 'web_episode_outlines' || row.targetType !== 'outline'
    || row.projectId !== project.id || !row.baseProjectHash || project.writingMode !== 'web' || !hasSerialOrder(project)
    || (project.chapters.at(-1)?.id ?? null) !== data.tailChapterId || data.tailNumber !== project.chapters.length
    || data.arcSize !== getRollingRange(project, arc, data.count).existing) throw new Error('续排目标或末话已变化，请重新规划。');
  return data.episodes.map((episode,i) => ({...episode, id:`${row.id}-episode-${i}`, number:data.tailNumber+i+1,
    volumeId:arc.id, scenes:[], wordCount:0, content:'', outlineStale:false, createdAt:new Date(row.createdAt).toISOString()}));
}

export function appendToCurrent(project: Project, row: AICandidate, rows: PlotThread[]): Project {
  const data = episodeAppendSchema.parse(row.payload);
  const added = appendPreview(project,row,data);
  if (buildRollingInput(project, added[0].volumeId, data.count, rows).base.inputDigest !== data.inputDigest) {
    throw new Error('篇幅进度、已确认设定或话纲已变化，请重新规划。');
  }
  return {...project, chapters:[...project.chapters,...added], volumes:project.volumes.map(v => v.id !== row.targetId ? v
    : {...v,targetChapterCount:Math.max(v.targetChapterCount,data.arcSize+data.count)})};
}

export function diagnoseAppendStaleReason(project: Project, row: AICandidate, rows: PlotThread[]): string {
  const parsed = episodeAppendSchema.safeParse(row.payload);
  if (!parsed.success) return '追加载荷版本不受支持或结构不完整，此候选无法应用，请重新规划。';
  const data = parsed.data;
  try {
    const added = appendPreview(project, row, data);
    try {
      const current = buildRollingInput(project, added[0].volumeId, data.count, rows);
      if (current.base.inputDigest !== data.inputDigest) {
        return '篇幅进度档位、已确认伏笔或前置话纲已变化，此候选不会覆盖新内容，请重新规划。';
      }
    } catch {
      return '连载主线、篇纲或话纲已标记复核，请确认后重新规划。';
    }
  } catch {
    return '末话、目标篇或篇容量已变化，此候选不会覆盖新内容，请重新规划。';
  }
  return '此追加候选来自旧快照或复制导入，已标为失效，请重新规划。';
}
