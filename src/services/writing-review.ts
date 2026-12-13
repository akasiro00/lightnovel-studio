import type { ContextPack } from '../v2-types';
import { estimateTokens, renderPrompt, sectionBudgets } from './context-builder';
import { referenceId } from './reference-preferences';

export interface DroppedCategorySummary {
  category: string;
  count: number;
}

export interface WritingReview {
  projectId: string;
  narrator: string;
  voiceNotes?: string;
  disclosure: ContextPack['request']['disclosure'];
  limit: number;
  output: number;
  items: { id: string; title: string; text: string; ruleId?: string; reason: string }[];
  droppedSummary: DroppedCategorySummary[];
  preview: (excluded: string[]) => { prompt: string; used: number; bySection: Record<string, number> };
}

function summarizeDropped(dropped: ContextPack['dropped']): DroppedCategorySummary[] {
  const counts = new Map<string, number>();
  for (const entry of dropped) {
    const r = entry.reason;
    const category = r.includes('pov_only') ? '视角权限过滤（不展示隐藏内容）'
      : r.includes('storyTime') || r.includes('故事时刻') ? '叙事时间过滤'
      : r.includes('作者长期排除') || r.includes('作者本次排除') ? '作者手动排除'
      : r.includes('预算') ? '预算裁剪'
      : '其他过滤';
    counts.set(category, (counts.get(category) ?? 0) + 1);
  }
  return [...counts.entries()].map(([category, count]) => ({ category, count }));
}

export type ReviewWriting = (review: WritingReview) => Promise<string[] | null>;

// Only offer material that survived the project's time, knowledge and budget filters.
export function prepareWritingReview(pack: ContextPack, lang: 'zh' | 'ja', prompt: string, limit: number, output: number, voiceNotes?: string) {
  const start = prompt.indexOf(pack.promptPreview);
  if (!pack.promptPreview || start < 0 || start !== prompt.lastIndexOf(pack.promptPreview)) {
    throw new Error('无法确认上下文在请求中的位置，已停止生成');
  }
  const before = prompt.slice(0, start);
  const after = prompt.slice(start + pack.promptPreview.length);
  const items: WritingReview['items'] = [];
  const groups = [
    ['characters', '人物状态'], ['events', '相关事件'], ['relationships', '关系'], ['threads', '伏笔'],
    ['excerpts', '原文证据'], ['currentText', '当前正文'],
  ] as const;
  for (const [key, title] of groups) {
    pack[key].forEach((entry, index) => {
      const detail = typeof entry === 'string' ? `段落 ${index + 1}`
        : 'chapterTitle' in entry ? `${entry.chapterTitle} · 第 ${entry.paragraphIndex + 1} 段` : entry.title;
      const reason = typeof entry === 'string' ? '当前章节 · 保持行文衔接'
        : 'chapterTitle' in entry ? `全文检索 · 版本 ${entry.documentVersionId.slice(0, 8)} · 字符 ${entry.startOffset}–${entry.endOffset}`
        : `${entry.knownToPov === true ? '视角已知' : entry.knownToPov === false ? '伏笔标记' : '关联记忆'} · ${entry.sourceIds.length} 条来源 · ${entry.recordIds[0] ?? entry.id}`;
      items.push({ id: `${key}:${index}`, title: `${title} · ${detail}`, text: typeof entry === 'string' ? entry : entry.text,
        ruleId: typeof entry === 'string' ? undefined : referenceId(entry), reason });
    });
  }
  function select(excluded: string[]): ContextPack {
    const omitted = new Set(excluded);
    const keep = (key: typeof groups[number][0]) => (_entry: unknown, index: number) => !omitted.has(`${key}:${index}`);
    const adjusted = {
      ...pack,
      characters: pack.characters.filter(keep('characters')),
      events: pack.events.filter(keep('events')),
      relationships: pack.relationships.filter(keep('relationships')),
      threads: pack.threads.filter(keep('threads')),
      excerpts: pack.excerpts.filter(keep('excerpts')),
      currentText: pack.currentText.filter(keep('currentText')),
    };
    const finalPrompt = omitted.size ? before + renderPrompt(adjusted, lang) + after : prompt;
    const used = estimateTokens(finalPrompt);
    return {
      ...adjusted, promptPreview: finalPrompt, budgetExceeded: used > limit,
      budget: { total: limit, used, reserveForOutput: output, bySection: sectionBudgets(adjusted, finalPrompt, lang) },
      dropped: [...pack.dropped, ...items.filter(row => omitted.has(row.id)).map(row => ({
        itemId: row.id, title: row.title, tokens: estimateTokens(row.text), reason: '作者本次排除',
      }))],
    };
  }
  const review: WritingReview = {
    projectId: pack.request.projectId, narrator: pack.pov.name, disclosure: pack.request.disclosure, limit, output, items, voiceNotes,
    droppedSummary: summarizeDropped(pack.dropped),
    preview: excluded => {
      const result = select(excluded);
      return { prompt: result.promptPreview, used: result.budget.used, bySection: result.budget.bySection };
    },
  };
  return { review, select };
}
