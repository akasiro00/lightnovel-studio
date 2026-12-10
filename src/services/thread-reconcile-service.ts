import { z } from 'zod';
import { db } from '../database/db';
import { extractJSON } from '../generation';
import { genWithMeta } from '../llm';
import type { ID, PlotThread } from '../v2-types';

export interface ThreadResolutionSuggestion {
  threadId: ID;
  suggestedStatus: 'resolved' | 'developing' | 'abandoned';
  payoffChapterNumber?: number;
  payoffLabel?: string;
  reason: string;
  confidence: 'high' | 'medium';
}

export interface ThreadDuplicateSuggestion {
  keepThreadId: ID;
  duplicateThreadIds: ID[];
  reason: string;
}

export interface ThreadReconcileReport {
  scannedCount: number;
  resolutions: ThreadResolutionSuggestion[];
  duplicates: ThreadDuplicateSuggestion[];
}

const reconcileResponseSchema = z.object({
  resolutions: z.array(z.object({
    threadId: z.string().trim().min(1),
    suggestedStatus: z.enum(['resolved', 'developing', 'abandoned']),
    payoffChapterNumber: z.coerce.number().int().positive().optional(),
    payoffLabel: z.string().trim().optional(),
    reason: z.string().trim().min(1),
    confidence: z.enum(['high', 'medium']).default('medium'),
  })).default([]),
  duplicates: z.array(z.object({
    keepThreadId: z.string().trim().min(1),
    duplicateThreadIds: z.array(z.string().trim().min(1)).default([]),
    reason: z.string().trim().min(1),
  })).default([]),
});

function buildBatchPrompt(
  lang: 'zh' | 'ja',
  threads: Array<{
    id: string;
    type: PlotThread['type'];
    title: string;
    description: string;
    introducedLabel: string;
    status: PlotThread['status'];
    sourceChapter?: number;
  }>,
  eventsSummary: string[],
  chaptersSummary: string[],
): string {
  if (lang === 'ja') {
    return `あなたは長編小説の連続性編集者です。以下の「未回収・進行中の伏線リスト」を「確定済み出来事タイムライン」および「各話あらすじ」と照合し、
1) すでに回収済み（resolved）・進展中（developing）・実質破棄（abandoned）に更新すべき伏線
2) 同一内容または重複して抽出された伏線グループ
を検出して JSON のみを出力してください。

出力フォーマット（厳守・説明不要）：
{
  "resolutions": [
    { "threadId": "伏線ID", "suggestedStatus": "resolved|developing|abandoned", "payoffChapterNumber": 12, "payoffLabel": "第12話・回収場面", "reason": "根拠となる出来事や章", "confidence": "high|medium" }
  ],
  "duplicates": [
    { "keepThreadId": "最も早期または明確な1件のID", "duplicateThreadIds": ["統合される重複ID"], "reason": "重複理由" }
  ]
}

未回収・進行中の伏線リスト：
${JSON.stringify(threads)}

確定済み出来事タイムライン（時系列）：
${eventsSummary.join('\n') || '（なし）'}

各章・各話の進行状況：
${chaptersSummary.join('\n') || '（なし）'}`;
  }

  return `你是长篇小说连续性审校编辑。请对照下方的「全书已确认事件时间线」与「各章剧情概要」，核查这批「未回收 / 推进中伏笔」：
1. 识别后续章节中**已经实际回收 / 兑现**（resolved）、明显有推进（developing）或已自然作废（abandoned）的伏笔，给出对应的回收章号 ` + '`payoffChapterNumber`' + `、时间标签 ` + '`payoffLabel`' + ` 与依据。
2. 识别**实质相同或高度重复提取**的伏笔，指定保留最完整/最早的一条 ` + '`keepThreadId`' + ` 与需合并的 ` + '`duplicateThreadIds`' + `。
注意：只对列表内真实存在的 id 给出建议，不确定不要硬猜。只输出纯 JSON，不要额外说明。

输出 JSON 格式：
{
  "resolutions": [
    { "threadId": "伏笔ID", "suggestedStatus": "resolved|developing|abandoned", "payoffChapterNumber": 12, "payoffLabel": "第12章 · 回收说明", "reason": "判断依据", "confidence": "high|medium" }
  ],
  "duplicates": [
    { "keepThreadId": "保留的伏笔ID", "duplicateThreadIds": ["待合并重复ID"], "reason": "合并理由" }
  ]
}

待核查伏笔：
${JSON.stringify(threads)}

全书已确认事件时间线（按时间升序）：
${eventsSummary.join('\n') || '（暂无）'}

各章进度摘要：
${chaptersSummary.join('\n') || '（暂无）'}`;
}

export async function analyzePlotThreadsReconciliation(
  projectId: ID,
  options?: {
    signal?: AbortSignal;
    onProgress?: (progress: { completed: number; total: number }) => void;
  },
): Promise<ThreadReconcileReport> {
  const [project, allThreads, allEvents, chapters, sources] = await Promise.all([
    db.projects.get(projectId),
    db.plotThreads.where('projectId').equals(projectId).toArray(),
    db.storyEvents.where('projectId').equals(projectId).toArray(),
    db.chapters.where('projectId').equals(projectId).toArray(),
    db.memorySources.where('projectId').equals(projectId).toArray(),
  ]);
  if (!project) throw new Error('作品不存在');

  const unresolved = allThreads.filter(t => t.status === 'open' || t.status === 'developing');
  if (unresolved.length === 0) {
    return { scannedCount: 0, resolutions: [], duplicates: [] };
  }

  const chapterNumById = new Map(chapters.map(c => [c.id, c.viewNumber ?? (c.order + 1)]));
  const sourceMinChapterByRecord = new Map<ID, number>();
  for (const s of sources) {
    const chNum = chapterNumById.get(s.chapterId);
    if (chNum === undefined) continue;
    const prev = sourceMinChapterByRecord.get(s.recordId);
    if (prev === undefined || chNum < prev) sourceMinChapterByRecord.set(s.recordId, chNum);
  }

  const sortedEvents = allEvents
    .filter(ev => ev.status === 'confirmed')
    .sort((a, b) => a.storyOrder - b.storyOrder || a.createdAt - b.createdAt);
  const eventsSummary = sortedEvents.slice(0, 220).map(ev => {
    const ch = sourceMinChapterByRecord.get(ev.id);
    const prefix = ch !== undefined ? `第${ch}章` : ev.storyTime.label ?? `${ev.storyTime.timelineId}:${ev.storyTime.order}`;
    return `[${prefix}] ${ev.title}：${ev.summary.slice(0, 100)}`;
  });

  const sortedChapters = [...chapters].sort((a, b) => (a.viewNumber ?? a.order) - (b.viewNumber ?? b.order));
  const chaptersSummary = sortedChapters.slice(0, 160).map(ch => {
    const num = ch.viewNumber ?? (ch.order + 1);
    const brief = ch.summary.trim() || ch.content.slice(0, 120).replace(/\s+/g, ' ');
    return `第${num}章 ${ch.title}：${brief.slice(0, 100)}`;
  });

  const validIdSet = new Set(unresolved.map(t => t.id));
  const resolutionsMap = new Map<ID, ThreadResolutionSuggestion>();
  const duplicates: ThreadDuplicateSuggestion[] = [];
  const seenDuplicatePair = new Set<string>();

  const batchSize = 35;
  const totalBatches = Math.ceil(unresolved.length / batchSize);

  for (let batchIndex = 0; batchIndex < totalBatches; batchIndex++) {
    if (options?.signal?.aborted) break;
    const slice = unresolved.slice(batchIndex * batchSize, (batchIndex + 1) * batchSize);
    const payload = slice.map(t => ({
      id: t.id,
      type: t.type,
      title: t.title,
      description: t.description.slice(0, 180),
      introducedLabel: t.introducedAt.label ?? `${t.introducedAt.timelineId}:${t.introducedAt.order}`,
      status: t.status,
      sourceChapter: sourceMinChapterByRecord.get(t.id),
    }));

    const prompt = buildBatchPrompt(project.lang, payload, eventsSummary, chaptersSummary);
    const meta = await genWithMeta(prompt, 4096, options?.signal, undefined, 'memory');
    const parsed = reconcileResponseSchema.parse(extractJSON(meta.text));
    const batchIdSet = new Set(slice.map(t => t.id));

    for (const res of parsed.resolutions) {
      if (!batchIdSet.has(res.threadId) || !validIdSet.has(res.threadId)) continue;
      if (!resolutionsMap.has(res.threadId)) {
        resolutionsMap.set(res.threadId, {
          threadId: res.threadId,
          suggestedStatus: res.suggestedStatus,
          ...(res.payoffChapterNumber !== undefined ? { payoffChapterNumber: res.payoffChapterNumber } : {}),
          ...(res.payoffLabel ? { payoffLabel: res.payoffLabel } : {}),
          reason: res.reason,
          confidence: res.confidence,
        });
      }
    }

    for (const dup of parsed.duplicates) {
      if (!validIdSet.has(dup.keepThreadId)) continue;
      const filteredDups = [...new Set(dup.duplicateThreadIds)].filter(
        dupId => dupId !== dup.keepThreadId && validIdSet.has(dupId),
      );
      if (filteredDups.length === 0) continue;
      const dedupKey = `${dup.keepThreadId}:${[...filteredDups].sort().join(',')}`;
      if (seenDuplicatePair.has(dedupKey)) continue;
      seenDuplicatePair.add(dedupKey);
      duplicates.push({
        keepThreadId: dup.keepThreadId,
        duplicateThreadIds: filteredDups,
        reason: dup.reason,
      });
    }

    options?.onProgress?.({ completed: Math.min(unresolved.length, (batchIndex + 1) * batchSize), total: unresolved.length });
  }

  return {
    scannedCount: unresolved.length,
    resolutions: [...resolutionsMap.values()],
    duplicates,
  };
}
