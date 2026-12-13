import { z, type ZodType } from 'zod';
import { clearGenerationResults, consumeGenerationResults, genWithMeta, type LLMModuleKey, type LLMResult } from '../llm';
import type { AICandidate, ContextPack, SourceAnchor } from '../v2-types';
import { candidateService } from './candidate-service';
import { extractJSON } from '../generation';
import { db } from '../database/db';
import { sha256, splitParagraphs } from './memory-service';
import type { DerivedParagraph } from './memory-service';
import { checkMemoryExtraction, memoryExtractionTables, type MemoryBasis, type MemoryExtractDiffContext } from './memory-extract-workflow';
import { contextDebugHistory, estimateTokens } from './context-builder';
import { normalizeStoryOrder } from '../utils/memory-organizer';

export interface TaskContext { projectId: string; signal?: AbortSignal; lang?: 'zh' | 'ja'; }
export interface LLMTask<I, O> {
  id: string;
  buildPrompt(input: I, ctx: TaskContext): { prompt: string; maxTokens: number; temperature?: number };
  schema: ZodType<O>;
  repair?: (raw: string, error: string, input: I, ctx: TaskContext) => string;
}
export interface TaskRunOptions {
  requireCurrentChapter?: boolean;
  memoryBasis?: Pick<MemoryBasis, 'lang' | 'volumeId' | 'status'>;
  targetType?: 'chapter' | 'scene' | 'memory' | 'outline';
  targetId?: string;
  baseVersionId?: string;
  baseProjectHash?: string;
  persistCandidate?: boolean;
}
export interface TaskRunResult<O> {
  output: O;
  modelInfo?: AICandidate['modelInfo'];
  candidateId?: string;
  usage?: LLMResult['usage'];
  warnings: string[];
  durationMs: number;
}

export { extractJSON } from '../generation';

const repairJSON = (raw: string, error: string) => `修复下面的输出，使其严格符合任务要求的 JSON 结构。JSON だけを出力し、説明は不要です。\n校验错误 / 検証エラー：${error}\n原始输出 / 元の出力：\n${raw}`;
const text = z.string().trim().min(1);
const optionalNonNegInt = z.coerce.number().int().nonnegative().optional();
const extractedSourceSchema = z.object({
  sceneId: text.optional(),
  paragraphIndex: optionalNonNegInt,
  startOffset: optionalNonNegInt,
  endOffset: optionalNonNegInt,
  quote: text,
});

function formatIndexedParagraphs(content: string): string {
  const paragraphs = splitParagraphs(content);
  if (!paragraphs.length) return content;
  return paragraphs.map(p => `[P${p.index}] ${p.text}`).join('\n');
}

function formatValidationError(error: unknown): string {
  if (error instanceof z.ZodError) {
    const total = error.issues.length;
    const head = error.issues.slice(0, 5).map(issue => {
      const path = issue.path.length ? issue.path.join('.') : '(root)';
      return `${path}: ${issue.message}`;
    });
    const suffix = total > 5 ? `（共 ${total} 处字段校验问题）` : '';
    return `${head.join('；')}${suffix}`;
  }
  return error instanceof Error ? error.message : String(error);
}

function cleanQuotePrefix(value: string): string {
  return value.replace(/^\[P\d+\]\s*/i, '').trim();
}

function normalizeSourceEntry(entry: unknown): unknown {
  if (typeof entry === 'string') {
    const quote = cleanQuotePrefix(entry);
    return quote ? { quote } : entry;
  }
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return entry;
  const obj = { ...(entry as Record<string, unknown>) };
  const rawQuote = obj.quote ?? obj.text ?? obj.excerpt ?? obj.content;
  if (typeof rawQuote === 'string') {
    obj.quote = cleanQuotePrefix(rawQuote);
  }
  const start = typeof obj.startOffset === 'number' ? obj.startOffset : Number(obj.startOffset);
  const end = typeof obj.endOffset === 'number' ? obj.endOffset : Number(obj.endOffset);
  if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end <= start) {
    delete obj.startOffset;
    delete obj.endOffset;
  }
  return obj;
}

function normalizeNewEntities(rawEntities: unknown): unknown {
  if (!Array.isArray(rawEntities)) return undefined;
  const validTypes = new Set(['location', 'organization', 'item', 'concept', 'creature']);
  const out: Array<{ name: string; type: 'location' | 'organization' | 'item' | 'concept' | 'creature'; aliases?: string[] }> = [];
  for (const item of rawEntities) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const row = item as Record<string, unknown>;
    const rawName = typeof row.name === 'string'
      ? row.name.trim()
      : typeof row.canonicalName === 'string'
        ? row.canonicalName.trim()
        : '';
    if (!rawName) continue;
    const rawType = typeof row.type === 'string' ? row.type.trim().toLowerCase() : 'concept';
    if (rawType === 'character') continue;
    const type = (validTypes.has(rawType) ? rawType : 'concept') as 'location' | 'organization' | 'item' | 'concept' | 'creature';
    const aliases = Array.isArray(row.aliases)
      ? row.aliases.filter((a): a is string => typeof a === 'string' && a.trim().length > 0).map(a => a.trim())
      : undefined;
    out.push(aliases && aliases.length ? { name: rawName, type, aliases } : { name: rawName, type });
  }
  return out.length ? out : undefined;
}

const TIME_OBJECT_FIELDS = [
  'storyTime',
  'validFrom',
  'validUntil',
  'acquiredAtStoryTime',
  'introducedAt',
  'payoffAt',
] as const;

function sanitizeTimeObjectFields(payload: unknown): unknown {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return payload;
  const next: Record<string, unknown> = { ...(payload as Record<string, unknown>) };
  for (const field of TIME_OBJECT_FIELDS) {
    const rawTime = next[field];
    if (!rawTime || typeof rawTime !== 'object' || Array.isArray(rawTime)) continue;
    const obj = { ...(rawTime as Record<string, unknown>) };
    if (typeof obj.timelineId === 'string') {
      obj.timelineId = obj.timelineId.trim() || 'main';
    } else if (obj.timelineId === undefined) {
      obj.timelineId = 'main';
    }
    if (typeof obj.order === 'string') {
      const parsed = Number(obj.order.trim());
      if (Number.isFinite(parsed)) obj.order = Math.trunc(parsed);
    } else if (typeof obj.order === 'number' && Number.isFinite(obj.order)) {
      obj.order = Math.trunc(obj.order);
    }
    next[field] = obj;
  }
  return next;
}

function normalizeMemoryExtractRaw(raw: unknown): unknown {
  const root = Array.isArray(raw) ? { proposals: raw } : raw;
  if (!root || typeof root !== 'object' || Array.isArray(root)) return raw;
  const rootObj = root as Record<string, unknown>;
  if (!Array.isArray(rootObj.proposals)) return root;
  const normalizedEntities = normalizeNewEntities(rootObj.newEntities);

  return {
    ...rootObj,
    ...(normalizedEntities !== undefined ? { newEntities: normalizedEntities } : {}),
    proposals: rootObj.proposals.map(item => {
      if (!item || typeof item !== 'object' || Array.isArray(item)) return item;
      const row = item as Record<string, unknown>;
      const proposedRecordType = row.proposedRecordType ?? row.recordType ?? row.type;
      const rawPayload = row.proposedPayload ?? row.payload ?? row.data;
      const proposedPayload = sanitizeTimeObjectFields(rawPayload);
      const rawSources = row.sources ?? row.source ?? row.evidence ?? row.evidences ?? row.quotes ?? row.quote;
      let sources = row.sources;
      if (Array.isArray(rawSources)) {
        sources = rawSources.map(normalizeSourceEntry);
      } else if (rawSources !== undefined && rawSources !== null) {
        sources = [normalizeSourceEntry(rawSources)];
      }
      return {
        ...row,
        ...(proposedRecordType !== undefined ? { proposedRecordType } : {}),
        ...(proposedPayload !== undefined ? { proposedPayload } : {}),
        ...(sources !== undefined ? { sources } : {}),
      };
    }),
  };
}

function stripWrappingQuotes(value: string): string {
  const trimmed = value.trim();
  const pairs: Array<[string, string]> = [
    ['"', '"'], ["'", "'"], ['“', '”'], ['‘', '’'], ['「', '」'], ['『', '』'],
  ];
  for (const [left, right] of pairs) {
    if (trimmed.length > left.length + right.length && trimmed.startsWith(left) && trimmed.endsWith(right)) {
      return trimmed.slice(left.length, trimmed.length - right.length).trim();
    }
  }
  return trimmed;
}

function uniqueVariants(quote: string): string[] {
  const trimmed = quote.trim();
  const stripped = stripWrappingQuotes(trimmed);
  return [...new Set([quote, trimmed, stripped].filter(Boolean))];
}

function buildNormalizedMap(text: string): { norm: string; starts: number[]; ends: number[] } {
  let norm = '';
  const starts: number[] = [];
  const ends: number[] = [];
  for (let i = 0; i < text.length; ) {
    const cp = text.codePointAt(i)!;
    const step = cp > 0xffff ? 2 : 1;
    const ch = text.slice(i, i + step);
    if (/[\p{L}\p{N}]/u.test(ch)) {
      const lower = ch.toLowerCase();
      for (let j = 0; j < lower.length; j += 1) {
        norm += lower[j];
        starts.push(i);
        ends.push(i + step);
      }
    }
    i += step;
  }
  return { norm, starts, ends };
}

interface ResolvedAnchor {
  paragraphIndex: number;
  startOffset: number;
  endOffset: number;
  quote: string;
}

function pickClosestMatch<T extends { paragraph: DerivedParagraph; localStart: number }>(
  matches: T[],
  hintParagraphIndex?: number,
  hintStartOffset?: number,
): T | undefined {
  if (!matches.length) return undefined;
  if (matches.length === 1) return matches[0];
  let best = matches[0];
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const match of matches) {
    const distance = hintParagraphIndex !== undefined
      ? Math.abs(match.paragraph.index - hintParagraphIndex) * 10000
      : hintStartOffset !== undefined
        ? Math.abs(match.paragraph.start + match.localStart - hintStartOffset)
        : 0;
    if (distance < bestDistance) {
      bestDistance = distance;
      best = match;
    }
  }
  return best;
}

function searchParagraphsExact(
  paragraphs: DerivedParagraph[],
  variants: string[],
  hintParagraphIndex?: number,
  hintStartOffset?: number,
): ResolvedAnchor | undefined {
  if (hintParagraphIndex !== undefined) {
    const hinted = paragraphs[hintParagraphIndex];
    if (hinted) {
      for (const variant of variants) {
        const idx = hinted.text.indexOf(variant);
        if (idx !== -1) {
          return {
            paragraphIndex: hinted.index,
            startOffset: hinted.start + idx,
            endOffset: hinted.start + idx + variant.length,
            quote: variant,
          };
        }
      }
    }
  }
  for (const variant of variants) {
    const matches: Array<{ paragraph: DerivedParagraph; localStart: number; quote: string }> = [];
    for (const para of paragraphs) {
      let fromIndex = 0;
      while (fromIndex <= para.text.length - variant.length) {
        const idx = para.text.indexOf(variant, fromIndex);
        if (idx === -1) break;
        matches.push({ paragraph: para, localStart: idx, quote: variant });
        fromIndex = idx + Math.max(1, variant.length);
      }
    }
    const chosen = pickClosestMatch(matches, hintParagraphIndex, hintStartOffset);
    if (chosen) {
      return {
        paragraphIndex: chosen.paragraph.index,
        startOffset: chosen.paragraph.start + chosen.localStart,
        endOffset: chosen.paragraph.start + chosen.localStart + chosen.quote.length,
        quote: chosen.quote,
      };
    }
  }
  return undefined;
}

function resolveSourceAnchor(
  content: string,
  paragraphs: DerivedParagraph[],
  anchor: { paragraphIndex?: number; startOffset?: number; endOffset?: number; quote: string },
): ResolvedAnchor | undefined {
  // 1. 若调用方/模型已给出精确的单段偏移且逐字匹配，直接采用
  if (
    anchor.startOffset !== undefined
    && anchor.endOffset !== undefined
    && anchor.endOffset > anchor.startOffset
    && anchor.endOffset <= content.length
    && content.slice(anchor.startOffset, anchor.endOffset) === anchor.quote
  ) {
    const paragraph = paragraphs.find(row => anchor.startOffset! >= row.start && anchor.endOffset! <= row.end);
    if (paragraph) {
      return {
        paragraphIndex: paragraph.index,
        startOffset: anchor.startOffset,
        endOffset: anchor.endOffset,
        quote: anchor.quote,
      };
    }
  }

  // 2 & 3. 优先在指定段、再在全段落精确匹配
  const variants = uniqueVariants(anchor.quote);
  const direct = searchParagraphsExact(paragraphs, variants, anchor.paragraphIndex, anchor.startOffset);
  if (direct) return direct;

  // 4. 含换行或省略号时拆分最长片段定位
  const rawSegments = anchor.quote
    .split(/[\r\n]+|\.{3,}|…+/g)
    .map(part => stripWrappingQuotes(part))
    .filter(Boolean);
  const usableSegments = (rawSegments.length === 1 ? rawSegments : rawSegments.filter(seg => seg.length >= 4))
    .sort((a, b) => b.length - a.length);
  for (const seg of usableSegments) {
    const hit = searchParagraphsExact(paragraphs, uniqueVariants(seg), anchor.paragraphIndex, anchor.startOffset);
    if (hit) return hit;
  }

  // 5. 标点/空白容错：仅保留字符与数字匹配，并映射回原文真实 UTF-16 切片
  const normQueries = [anchor.quote, ...rawSegments]
    .map(q => buildNormalizedMap(q).norm)
    .filter(q => q.length >= 4)
    .sort((a, b) => b.length - a.length);
  if (!normQueries.length) return undefined;

  const searchOrder = anchor.paragraphIndex !== undefined && paragraphs[anchor.paragraphIndex]
    ? [paragraphs[anchor.paragraphIndex], ...paragraphs.filter(p => p.index !== anchor.paragraphIndex)]
    : paragraphs;

  for (const normQuery of normQueries) {
    const matches: Array<{ paragraph: DerivedParagraph; localStart: number; localEnd: number }> = [];
    for (const para of searchOrder) {
      const mapped = buildNormalizedMap(para.text);
      const hit = mapped.norm.indexOf(normQuery);
      if (hit !== -1) {
        const localStart = mapped.starts[hit];
        const localEnd = mapped.ends[hit + normQuery.length - 1];
        if (localStart !== undefined && localEnd !== undefined && localEnd > localStart) {
          matches.push({ paragraph: para, localStart, localEnd });
        }
      }
      if (anchor.paragraphIndex !== undefined && para.index === anchor.paragraphIndex && matches.length) {
        break;
      }
    }
    const chosen = pickClosestMatch(matches, anchor.paragraphIndex, anchor.startOffset);
    if (chosen) {
      const startOffset = chosen.paragraph.start + chosen.localStart;
      const endOffset = chosen.paragraph.start + chosen.localEnd;
      const quote = content.slice(startOffset, endOffset);
      if (quote) {
        return { paragraphIndex: chosen.paragraph.index, startOffset, endOffset, quote };
      }
    }
  }
  return undefined;
}

const nonCharacterEntityTypeSchema = z.enum(['location', 'organization', 'item', 'concept', 'creature']);
const extractedEntitySchema = z.object({
  name: text,
  type: nonCharacterEntityTypeSchema.default('concept'),
  aliases: z.array(text).optional(),
});

export const taskSchemas = {
  memory_extract: z.object({
    proposals: z.array(z.object({
      proposedRecordType: z.enum(['canon_fact', 'story_event', 'character_state', 'character_knowledge', 'relationship', 'plot_thread']),
      proposedPayload: z.record(z.string(), z.unknown()), sources: z.array(extractedSourceSchema).min(1),
    })),
    newEntities: z.array(extractedEntitySchema).optional(),
  }),
  memory_audit: z.object({ findings: z.array(z.object({ proposalIndex: z.number().int().nonnegative(), risk: z.enum(['low', 'medium', 'high', 'critical']), reason: text })) }),
  scene_plan: z.object({ goal: text, conflict: text, turn: text, result: text }),
  draft_scene: z.object({ content: text }),
  rewrite_selection: z.object({ content: text }),
  continuity_review: z.object({ issues: z.array(z.object({ severity: z.enum(['low', 'medium', 'high', 'critical']), category: text, description: text, suggestion: text.optional() })) }),
};

const promptFromContext = (context: ContextPack) => context.promptPreview || JSON.stringify(context);
const localized = (ctx: TaskContext, zh: string, ja: string) => ctx.lang === 'ja' ? ja : zh;

export type MemoryExtractInput = {
  documentVersionId: string;
  chapterId: string;
  chapterNumber?: number;
  content: string;
  entities?: unknown[];
  confirmedFacts?: unknown[];
  openThreads?: unknown[];
  activeRelationships?: unknown[];
  diffContext?: MemoryExtractDiffContext;
};

function buildDiffContextSection(diff: MemoryExtractDiffContext | undefined, lang: 'zh' | 'ja' | undefined): string {
  if (!diff) return '';
  const addedTags = diff.addedParagraphIndices.length
    ? diff.addedParagraphIndices.map(idx => `[P${idx}]`).join(', ')
    : (lang === 'ja' ? 'なし（主に削除・修正）' : '无新增段落（主要为删改）');
  const removedBlock = diff.removedExcerpts.length
    ? diff.removedExcerpts.map((item, idx) => `  ${idx + 1}. ${item}`).join('\n')
    : (lang === 'ja' ? '  なし' : '  无');
  const affectedBlock = diff.affectedMemories.length
    ? diff.affectedMemories.map(item => `  - [${item.recordType} id=${item.recordId}] ${item.summary}（旧引用：「${item.quotedText}」）`).join('\n')
    : (lang === 'ja' ? '  なし' : '  無');

  if (lang === 'ja') {
    return `\n【差分増分抽出モード（前バージョン ${diff.previousVersionId} との比較）】
今回の修正・追加段落（重点抽出対象）：${addedTags}
削除・改稿された旧段落：
${removedBlock}
今回の改稿により元の引用が見つからなくなった確定済み記憶（訂正・更新が必要な場合は supersede 等を反映してください）：
${affectedBlock}
※注意：増分モードでは、主に変更段落から新しく生まれた事実・変化・修正のみを抽出し、未変更段落の既存事実を重複抽出しないでください。また、すべての sources[].quote は必ず下記「最新本文」の単一の [P番号] 段落から逐字引用してください。`;
  }

  return `\n【增量变更比对模式（对比上次提取版本 ${diff.previousVersionId}）】
本次新增/修改的段落编号（请重点提取这些段落中的新事实与变化）：${addedTags}
被删除或改写的旧段落摘录：
${removedBlock}
因改稿导致原引用已不存在的已确认记忆（如新正文推翻/修改了原设定，请提取新 canon_fact 并可在 supersedesFactId 填入原事实 id）：
${affectedBlock}
※重要：请聚焦上述变更段落与受影响记忆做增量提取，避免重复提取未改动段落的已有记忆；且每条 sources[].quote 必须仍从下方最新正文的单个 [P序号] 段落逐字引用。`;
}

function summarizeConfirmedFacts(facts?: unknown[]): unknown[] {
  if (!Array.isArray(facts)) return [];
  return facts.map(item => {
    if (!item || typeof item !== 'object') return item;
    const row = item as Record<string, unknown>;
    if ('subjectEntityId' in row && 'predicate' in row && 'objectValue' in row) {
      return {
        ...(typeof row.id === 'string' ? { id: row.id } : {}),
        subjectEntityId: row.subjectEntityId,
        predicate: row.predicate,
        objectValue: row.objectValue,
      };
    }
    return item;
  });
}

function buildMemoryExtractSchemaGuide(lang: 'zh' | 'ja' | undefined, chapterOrder: number): string {
  if (lang === 'ja') {
    return `出力 JSON 構造（厳守・他の説明不要）：
{
  "newEntities": [
    { "name": "未登録の場所・アイテム・組織などの代表名（任意）", "type": "location|item|organization|concept|creature", "aliases": [] }
  ],
  "proposals": [
    {
      "proposedRecordType": "canon_fact | story_event | character_state | character_knowledge | relationship | plot_thread",
      "proposedPayload": { "...下記タイプの必須フィールド..." },
      "sources": [
        { "paragraphIndex": 0, "quote": "本文の指定段落から一字一句変えずに抜き出した引用（[P0] プレフィックスは含めない）" }
      ]
    }
  ]
}
各タイプ別の proposedPayload 構造（既存エンティティは「エンティティ」一覧の id を使用。本文に初登場の場所・アイテム・組織・概念・生物が未登録の場合は、newEntities に列挙した上でその名前を直接記入可。該当なしの任意フィールドは空文字や「なし」を入れずキーごと省略）：
- canon_fact: {"subjectEntityId":"IDまたは名称","predicate":"属性・関係","objectValue":"値","importance":"low|normal|high|critical","validFrom":{"timelineId":"main","order":${chapterOrder},"label":"第${chapterOrder}話"}}
- story_event: {"title":"出来事名","summary":"概要","storyTime":{"timelineId":"main","order":${chapterOrder},"label":"第${chapterOrder}話"},"participantEntityIds":["ID"],"locationEntityId":"場所IDまたは名称（任意）"}
- character_state: {"characterEntityId":"人物ID","storyTime":{"timelineId":"main","order":${chapterOrder},"label":"第${chapterOrder}話"},"locationEntityId":"場所IDまたは名称（任意）","physicalCondition":"身体状態","emotionalCondition":"感情","currentGoals":["目標"],"inventoryEntityIds":["アイテムIDまたは名称"]}
- character_knowledge: {"characterEntityId":"人物ID","targetFactId":"任意の事実ID","targetEventId":"任意の出来事ID","knowledgeStatus":"unknown|suspected|believed|confirmed|disproved","acquiredAtStoryTime":{"timelineId":"main","order":${chapterOrder},"label":"第${chapterOrder}話"},"confidence":0.9}
- relationship: {"fromEntityId":"人物A ID","toEntityId":"人物B ID","relationType":"関係","currentStage":"段階","strength":60,"currentStatus":"active|ended|unknown"}
- plot_thread: {"type":"foreshadowing|promise|mystery","title":"伏線名","description":"説明","introducedAt":{"timelineId":"main","order":${chapterOrder},"label":"第${chapterOrder}話"},"status":"open|developing|resolved|abandoned","resolvesThreadId":"既存の未回収伏線を進展・回収した場合のID（任意）","payoffAt":{"timelineId":"main","order":${chapterOrder},"label":"第${chapterOrder}話（任意）"}}
※時刻 order 規則：order は章番号スケールの整数のみを使用してください（現在章は ${chapterOrder}、回想・過去は該当過去章番号または ${chapterOrder} 未満の整数、本編以前は 0 以下）。20170101・201708・830 のような日付を整数化して order に入れることは厳禁です。具体的な年月日・時間帯は必ず label に記述し、同一章内の複数状態はすべて order=${chapterOrder} にしてください（段落順で自動整列されます）。`;
  }
  return `输出 JSON 结构（严格遵守，不要输出任何额外说明）：
{
  "newEntities": [
    { "name": "正文中新出现的未建档地点/物品/组织/概念/生物名（可选）", "type": "location|item|organization|concept|creature", "aliases": [] }
  ],
  "proposals": [
    {
      "proposedRecordType": "canon_fact | story_event | character_state | character_knowledge | relationship | plot_thread",
      "proposedPayload": { "...对应类型的字段..." },
      "sources": [
        { "paragraphIndex": 0, "quote": "必须从下文单一段落逐字复制的原文摘录（不要包含 [P0] 标签前缀）" }
      ]
    }
  ]
}
6 种 proposedRecordType 对应的 proposedPayload 字段规范（已知实体请填「实体」列表的 id；若引用正文中未建档的新地点/物品/组织/概念，可先列入顶层 newEntities 并直接在字段填该名称；可选字段无值时请直接省略该键，切勿填 ""、"无" 或 "none"）：
- canon_fact: {"subjectEntityId":"实体ID或名称","predicate":"属性/关系谓词","objectValue":"取值","importance":"low|normal|high|critical","validFrom":{"timelineId":"main","order":${chapterOrder},"label":"第${chapterOrder}章"}}
- story_event: {"title":"事件标题","summary":"简述","storyTime":{"timelineId":"main","order":${chapterOrder},"label":"第${chapterOrder}章"},"participantEntityIds":["实体ID"],"locationEntityId":"可选地点ID或名称"}
- character_state: {"characterEntityId":"角色ID","storyTime":{"timelineId":"main","order":${chapterOrder},"label":"第${chapterOrder}章"},"locationEntityId":"可选地点ID或名称","physicalCondition":"身体状况","emotionalCondition":"情绪心理","currentGoals":["目标"],"inventoryEntityIds":["物品ID或名称"]}
- character_knowledge: {"characterEntityId":"角色ID","targetFactId":"可选事实ID","targetEventId":"可选事件ID","knowledgeStatus":"unknown|suspected|believed|confirmed|disproved","acquiredAtStoryTime":{"timelineId":"main","order":${chapterOrder},"label":"第${chapterOrder}章"},"confidence":0.9}
- relationship: {"fromEntityId":"角色A ID","toEntityId":"角色B ID","relationType":"关系类型","currentStage":"当前阶段","strength":60,"currentStatus":"active|ended|unknown"}
- plot_thread: {"type":"foreshadowing|promise|mystery","title":"伏笔标题","description":"说明","introducedAt":{"timelineId":"main","order":${chapterOrder},"label":"第${chapterOrder}章"},"status":"open|developing|resolved|abandoned","resolvesThreadId":"若推进或回收已有未回收伏笔请填其ID（可选）","payoffAt":{"timelineId":"main","order":${chapterOrder},"label":"第${chapterOrder}章（可选）"}}
※时刻 order 规范：storyTime.order / validFrom.order / acquiredAtStoryTime.order / introducedAt.order 必须使用章节序号整数尺度（本章填 ${chapterOrder}；回忆/倒叙填对应过往章节号或 < ${chapterOrder} 的整数，正篇之前可用 0 或负数）。严禁将日期写成整数填入 order（禁止 20170101、201708、830、725 等），具体年月日或时段一律写在 label 字段；同章多个先后状态均填 order: ${chapterOrder}，应用会按原文段落顺序自动排列。`;
}

export const registeredTasks = {
  memory_extract: {
    id: 'memory_extract', schema: taskSchemas.memory_extract,
    repair: (raw: string, error: string, input: MemoryExtractInput, ctx: TaskContext) => {
      const chapterOrder = input.chapterNumber ?? 1;
      const indexed = formatIndexedParagraphs(input.content).slice(0, 12000);
      const guide = buildMemoryExtractSchemaGuide(ctx.lang, chapterOrder);
      return localized(ctx,
        `修复下面未通过校验的 JSON。每条 proposal 必须同时包含 proposedRecordType、proposedPayload 和非空 sources 数组（每条 source 至少含 quote，且必须逐字摘自下方单个 [P序号] 段落，去掉 [P序号] 前缀）。只输出纯 JSON。\n校验错误：${error}\n${guide}\n原正文（供核对原文 quote）：\n${indexed}\n待修复原始输出：\n${raw.slice(0, 12000)}`,
        `検証エラーになった JSON を修復してください。各 proposal には必ず proposedRecordType、proposedPayload、および空でない sources 配列（各要素に原文と完全一致する quote と任意の paragraphIndex を含め、[P番号] は除いてください）を含めてください。JSON のみを出力してください。\n検証エラー：${error}\n${guide}\n本文（quote 確認用）：\n${indexed}\n元の出力：\n${raw.slice(0, 12000)}`);
    },
    buildPrompt: (input: MemoryExtractInput, ctx) => {
      const chapterOrder = input.chapterNumber ?? 1;
      const indexedContent = formatIndexedParagraphs(input.content);
      const compactFacts = summarizeConfirmedFacts(input.confirmedFacts);
      const compactThreads = Array.isArray(input.openThreads) ? input.openThreads.slice(0, 40) : [];
      const compactRels = Array.isArray(input.activeRelationships) ? input.activeRelationships.slice(0, 40) : [];
      const guide = buildMemoryExtractSchemaGuide(ctx.lang, chapterOrder);
      const diffSection = buildDiffContextSection(input.diffContext, ctx.lang);
      const extraContextZh = [
        compactThreads.length ? `未回收伏笔（若本章回收或推进了其中条目，请在 plot_thread 填 resolvesThreadId 并更新 status 与 payoffAt，勿重复新开一条）：${JSON.stringify(compactThreads)}` : '',
        compactRels.length ? `当前人物关系（仅在关系阶段、立场或强度发生实质变化时提取更新，未变化勿重复提取）：${JSON.stringify(compactRels)}` : '',
      ].filter(Boolean).join('\n');
      const extraContextJa = [
        compactThreads.length ? `未回収伏線（本章で回収・進展した場合は plot_thread に resolvesThreadId を指定し status と payoffAt を更新。重複して新規作成しないこと）：${JSON.stringify(compactThreads)}` : '',
        compactRels.length ? `現在の人物関係（段階・立場・強度に実質的な変化がある場合のみ抽出し、変化なしは重複抽出しないこと）：${JSON.stringify(compactRels)}` : '',
      ].filter(Boolean).join('\n');
      return {
        maxTokens: 8192,
        prompt: localized(ctx,
          `从正文提取可审核的正典事实、事件、人物状态、人物认知、关系与伏笔（${input.diffContext ? '增量模式：仅围绕变更段落按需提取核心变化' : '建议提取 5～15 条核心变化'}，勿遗漏 sources 字段）。
重要规则：
1. 每条 proposal 都必须包含非空 sources 数组，sources[].quote 必须与正文某单一 [P序号] 段落的原文逐字一致（不要带 [P0] 前缀）；startOffset、endOffset 和 quoteHash 由应用自动计算，无需手算。
2. 若正文中包含回忆、倒叙或转述过往剧情，请将其 storyTime / validFrom 标注为该回忆对应的过往时刻（order 填对应的过往章节号或 <= 0 的整数，并在 label 中注明“回忆”），切勿把日期写成整数填入 order（如 20170101、201708、830），也勿混入当前章节的新状态时间点。
3. 若正文推进或回收了下方「未回收伏笔」，请填 resolvesThreadId 并更新状态；「当前人物关系」若无明显阶段变动请勿重复提取。
4. 明确改口时在关系提案中记录谁对谁、旧称与新称、场合与生效时点。戏言、引用和单次省略不能证明关系升级。状态与已确认事实矛盾时保留原句、时间和当事人，交由作者判断。${diffSection}
${guide}
实体：${JSON.stringify(input.entities ?? [])}
已确认事实：${JSON.stringify(compactFacts)}
${extraContextZh ? `${extraContextZh}\n` : ''}正文（已按 [P序号] 分段）：
${indexedContent}`,
          `本文からレビュー可能な正典事実、出来事、人物状態、人物知識、関係、伏線を抽出してください（${input.diffContext ? '増分モード：変更段落を中心に重要な変化を抽出' : '重要な変化を中心に 5〜15 件推奨'}、sources は必須）。
重要ルール：
1. 各 proposal には必ず空でない sources 配列を含め、sources[].quote は本文の単一の [P番号] 段落から一字一句変えずに引用してください（[P0] プレフィックスは不要）。startOffset、endOffset、quoteHash はアプリが自動計算します。
2. 回想・過去の振り返りに該当する出来事や状態は、現在章の時刻ではなく過去時点の章番号ベース order（または 0 以下）に設定し、label に「回想」と明記してください。日付の整数化（20170101 や 201708 等）を order に記入することは禁止です。
3. 下の「未回収伏線」が進展・回収された場合は resolvesThreadId を指定して更新し、「現在の人物関係」に実質変化がなければ重複抽出しないでください。
4. 呼び方の変更が明示された場合は、話者、相手、新旧の呼称、場面、時点を関係の提案に記す。冗談・引用・省略だけで親密になったと判断しない。既存の事実と食い違う状態は原文と時点を残して作者の判断に委ねる。${diffSection}
${guide}
エンティティ：${JSON.stringify(input.entities ?? [])}
確定済み事実：${JSON.stringify(compactFacts)}
${extraContextJa ? `${extraContextJa}\n` : ''}本文（[P番号] 段落付き）：
${indexedContent}`),
      };
    },
  },
  memory_audit: {
    id: 'memory_audit', schema: taskSchemas.memory_audit, repair: repairJSON,
    buildPrompt: (input: { proposals: unknown[]; conflicts?: unknown[]; sources?: unknown[] }, ctx) => ({
      maxTokens: 2048,
      prompt: localized(ctx,
        `复核记忆提案、冲突和证据，输出 {"findings":[{"proposalIndex":0,"risk":"low|medium|high|critical","reason":"..."}]} JSON。\n提案：${JSON.stringify(input.proposals)}\n冲突：${JSON.stringify(input.conflicts ?? [])}\n来源：${JSON.stringify(input.sources ?? [])}`,
        `記憶提案、矛盾、根拠を監査し、{"findings":[{"proposalIndex":0,"risk":"low|medium|high|critical","reason":"..."}]} JSON のみを出力してください。\n提案：${JSON.stringify(input.proposals)}\n矛盾：${JSON.stringify(input.conflicts ?? [])}\n出典：${JSON.stringify(input.sources ?? [])}`),
    }),
  },
  scene_plan: {
    id: 'scene_plan', schema: taskSchemas.scene_plan, repair: repairJSON,
    buildPrompt: (input: { context: ContextPack }, ctx) => ({ maxTokens: 2048,
      prompt: `${promptFromContext(input.context)}\n${localized(ctx, '规划当前场景。只输出 {"goal":"...","conflict":"...","turn":"...","result":"..."} JSON。', '現在のシーンを設計し、{"goal":"...","conflict":"...","turn":"...","result":"..."} JSON のみを出力してください。')}` }),
  },
  draft_scene: {
    id: 'draft_scene', schema: taskSchemas.draft_scene, repair: repairJSON,
    buildPrompt: (input: { context: ContextPack; targetLength?: number }, ctx) => ({
      maxTokens: Math.min(65536, Math.max(512, Math.ceil((input.targetLength ?? 1200) * 1.6))),
      prompt: `${promptFromContext(input.context)}\n${localized(ctx, `按上述约束写场景正文，目标 ${input.targetLength ?? 1200} 字。只输出 {"content":"..."} JSON。`, `上記の制約に従って、約 ${input.targetLength ?? 1200} 字のシーン本文を書き、{"content":"..."} JSON のみを出力してください。`)}`,
    }),
  },
  rewrite_selection: {
    id: 'rewrite_selection', schema: taskSchemas.rewrite_selection, repair: repairJSON,
    buildPrompt: (input: { context: ContextPack; selection: string; instruction: string }, ctx) => ({
      maxTokens: Math.min(65536, Math.max(512, input.selection.length * 2)),
      prompt: `${promptFromContext(input.context)}\n${localized(ctx, `按指令改写选区。指令：${input.instruction}\n选区：\n${input.selection}\n只输出 {"content":"..."} JSON。`, `指示に従って選択範囲を書き直してください。指示：${input.instruction}\n選択範囲：\n${input.selection}\n{"content":"..."} JSON のみを出力してください。`)}`,
    }),
  },
  continuity_review: {
    id: 'continuity_review', schema: taskSchemas.continuity_review, repair: repairJSON,
    buildPrompt: (input: { content: string; hardConstraints?: unknown[]; validatorPrompt?: string }, ctx) => {
      const ruleBlock = input.validatorPrompt?.trim()
        ? (ctx.lang === 'ja' ? `\n【追加検証ガイド】\n${input.validatorPrompt.trim()}` : `\n【本次重点校验规则】\n${input.validatorPrompt.trim()}`)
        : '';
      return {
        maxTokens: 2048,
        prompt: localized(ctx,
          `审查正文的连续性与硬约束。只输出 {"issues":[{"severity":"low|medium|high|critical","category":"...","description":"...","suggestion":"..."}]} JSON。${ruleBlock}\n硬约束：${JSON.stringify(input.hardConstraints ?? [])}\n正文：\n${input.content}`,
          `本文の連続性とハード制約を監査し、{"issues":[{"severity":"low|medium|high|critical","category":"...","description":"...","suggestion":"..."}]} JSON のみを出力してください。${ruleBlock}\nハード制約：${JSON.stringify(input.hardConstraints ?? [])}\n本文：\n${input.content}`),
      };
    },
  },
} satisfies Record<string, LLMTask<any, any>>;

export type RegisteredTaskId = keyof typeof registeredTasks;
const DEFAULT_TARGET: Record<RegisteredTaskId, TaskRunOptions['targetType']> = {
  memory_extract: 'memory', memory_audit: 'memory', scene_plan: 'scene',
  draft_scene: 'chapter', rewrite_selection: 'chapter', continuity_review: 'memory',
};

const TASK_MODULE_MAP: Partial<Record<string, LLMModuleKey>> = {
  memory_extract: 'memory',
  memory_audit: 'memory',
  continuity_review: 'review',
  scene_plan: 'planning',
  draft_scene: 'writing',
  rewrite_selection: 'writing',
};

class ModelOutputError extends Error {}

async function preflightMemory(input: MemoryExtractInput, ctx: TaskContext, options: TaskRunOptions, basis?: MemoryBasis) {
  const versionId = input.documentVersionId;
  if (options.targetType !== undefined && options.targetType !== 'memory') throw new Error('记忆提取的候选目标类型不匹配。');
  if ((options.targetId !== undefined && options.targetId !== versionId)
    || (options.baseVersionId !== undefined && options.baseVersionId !== versionId)) throw new Error('记忆提取的原稿版本不匹配。');
  const checked = await db.transaction('r', memoryExtractionTables(), () => checkMemoryExtraction(ctx.projectId, input,
    basis?.requireCurrentChapter ?? options.requireCurrentChapter === true, ctx.signal, basis ?? options.memoryBasis));
  ctx.signal?.throwIfAborted();
  if (ctx.lang && ctx.lang !== checked.project.lang) throw new Error('作品语言已变化，请重新提取。');
  // Legacy validation of a standalone version can be repeated. Its writes still deduplicate by version.
  if (checked.basis.volumeId === undefined && options.targetType === 'memory' && !options.targetId && !options.baseVersionId) {
    return { ...checked, prior: undefined };
  }
  return checked;
}

export class TaskRunner {
  private readonly tasks = new Map<string, LLMTask<unknown, unknown>>();

  constructor() {
    for (const task of Object.values(registeredTasks)) {
      this.tasks.set(task.id, task as unknown as LLMTask<unknown, unknown>);
    }
  }

  register<I, O>(task: LLMTask<I, O>): void {
    if (this.tasks.has(task.id)) throw new Error(`AI task already registered: ${task.id}`);
    this.tasks.set(task.id, task as LLMTask<unknown, unknown>);
  }

  async run<I, O>(taskId: string, input: I, ctx: TaskContext, options: TaskRunOptions = {}): Promise<TaskRunResult<O>> {
    const task = this.tasks.get(taskId) as LLMTask<I, O> | undefined;
    if (!task) throw new Error(`未注册的 AI 任务：${taskId}`);
    const started = performance.now();
    const warnings: string[] = [];
    const memory = taskId === 'memory_extract' ? await preflightMemory(structuredClone(input as MemoryExtractInput), ctx, options) : undefined;
    const project = memory?.project ?? await db.projects.get(ctx.projectId);
    if (!project) throw new Error('AI 任务所属作品不存在');
    const reuse = (candidate: AICandidate): TaskRunResult<O> => ({
      output: candidate.payload as O, candidateId: candidate.id, modelInfo: candidate.modelInfo, usage: candidate.usage,
      warnings: [...warnings, '此版本已提取，保留已有候选'], durationMs: Math.round(performance.now() - started),
    });
    if (memory?.prior) return reuse(memory.prior);
    if (memory) input = memory.basis.input as I;
    clearGenerationResults();
    const effectiveCtx = { ...ctx, lang: project.lang };
    const request = task.buildPrompt(input, effectiveCtx);
    const context = (input as { context?: ContextPack })?.context;
    if (context) {
      const used = estimateTokens(request.prompt);
      const debugPack = { ...context, promptPreview: request.prompt,
        budget: { ...context.budget, used }, budgetExceeded: used > context.request.tokenBudget };
      contextDebugHistory.record(debugPack);
      if (used > context.request.tokenBudget) throw new Error('最终提示词超过上下文预算，请缩小生成范围');
    }
    const parseAndValidate = async (rawText: string): Promise<O> => {
      let extracted: unknown;
      try { extracted = extractJSON(rawText); }
      catch (error) { throw new ModelOutputError(formatValidationError(error)); }
      const normalized = taskId === 'memory_extract' ? normalizeMemoryExtractRaw(extracted) : extracted;
      const parsed = task.schema.parse(normalized);
      return await this.validateOutput(taskId, input, parsed, warnings) as O;
    };

    const moduleKey = TASK_MODULE_MAP[taskId];
    ctx.signal?.throwIfAborted();
    let meta = await genWithMeta(request.prompt, request.maxTokens, ctx.signal, undefined, moduleKey);
    let output: O;
    try {
      output = await parseAndValidate(meta.text);
    } catch (error) {
      if (!task.repair || ctx.signal?.aborted || !(error instanceof ModelOutputError || error instanceof z.ZodError)) {
        if (error instanceof z.ZodError) {
          throw new Error(`AI 输出结构校验失败：${formatValidationError(error)}`);
        }
        throw error;
      }
      if (memory) {
        const checked = await preflightMemory(memory.basis.input, ctx, options, memory.basis);
        if (checked.prior) return reuse(checked.prior);
      }
      const detail = formatValidationError(error);
      warnings.push('模型首次输出未通过结构校验，已自动修复一次');
      meta = await genWithMeta(task.repair(meta.text, detail, input, effectiveCtx), request.maxTokens, ctx.signal, undefined, moduleKey);
      try {
        output = await parseAndValidate(meta.text);
      } catch (retryError) {
        if (retryError instanceof z.ZodError) {
          throw new Error(`AI 输出结构校验失败：${formatValidationError(retryError)}`);
        }
        throw retryError;
      }
    }

    let candidateId: string | undefined;
    const telemetry = consumeGenerationResults();
    const modelInfo = telemetry.modelInfo ?? { provider: meta.provider, model: meta.model };
    const usage = telemetry.usage ?? meta.usage;
    ctx.signal?.throwIfAborted();
    if (options.persistCandidate !== false) {
      const persist = () => candidateService.create({
        projectId: ctx.projectId,
        taskType: task.id,
        targetType: options.targetType ?? DEFAULT_TARGET[task.id as RegisteredTaskId] ?? 'memory',
        targetId: options.targetId,
        baseVersionId: options.baseVersionId,
        baseProjectHash: options.baseProjectHash ?? project.aggregateHash,
        payload: output,
        modelInfo, usage,
      });
      if (memory) {
        const saved = await this.persistMemory(memory.basis, { output, modelInfo, usage }, options.baseProjectHash);
        candidateId = saved.candidate.id;
        if (saved.duplicate) warnings.push('此版本已提取，保留已有候选');
      } else candidateId = (await persist()).id;
    }
    return { output, candidateId, modelInfo, usage, warnings, durationMs: Math.round(performance.now() - started) };
  }

  async persistMemory(basis: MemoryBasis,
    result: Pick<TaskRunResult<unknown>, 'output' | 'modelInfo' | 'usage' | 'candidateId'>, baseProjectHash?: string) {
    const { projectId, input, requireCurrentChapter, signal } = basis;
    const versionId = input.documentVersionId;
    return db.transaction('rw', memoryExtractionTables(), async () => {
      const { prior, project } = await checkMemoryExtraction(projectId, input, requireCurrentChapter, signal, basis);
      if (result.candidateId && prior?.id !== result.candidateId) throw new Error('复用的候选已失效，请重新提取。');
      const candidate = prior ?? await candidateService.create({ projectId, taskType: 'memory_extract', targetType: 'memory',
        targetId: versionId, baseVersionId: versionId, baseProjectHash: baseProjectHash ?? project.aggregateHash, payload: result.output,
        modelInfo: result.modelInfo, usage: result.usage });
      signal?.throwIfAborted();
      return { candidate, duplicate: !!prior };
    });
  }

  private async validateOutput(taskId: string, input: unknown, parsed: unknown, warnings: string[] = []): Promise<unknown> {
    if (taskId !== 'memory_extract') return parsed;
    const source = input as MemoryExtractInput;
    const chapterNumber = typeof source.chapterNumber === 'number' && Number.isFinite(source.chapterNumber)
      ? Math.trunc(source.chapterNumber)
      : undefined;

    const output = parsed as {
      proposals: Array<{
        proposedRecordType: string;
        proposedPayload: Record<string, unknown>;
        sources: Array<{ sceneId?: string; paragraphIndex?: number; startOffset?: number; endOffset?: number; quote: string }>;
      }>;
    };
    const paragraphs = splitParagraphs(source.content);
    const proposals = [];
    let skippedCount = 0;
    let normalizedOrderCount = 0;

    const normalizePayloadTimeField = (payload: Record<string, unknown>, field: string, allowFutureOrder: boolean): boolean => {
      if (chapterNumber === undefined) return false;
      const rawTime = payload[field];
      if (!rawTime || typeof rawTime !== 'object' || Array.isArray(rawTime)) return false;
      const timeObj = rawTime as Record<string, unknown>;
      if (typeof timeObj.order !== 'number' || !Number.isFinite(timeObj.order)) return false;
      const timelineId = typeof timeObj.timelineId === 'string' && timeObj.timelineId.trim() ? timeObj.timelineId.trim() : 'main';
      const { order, normalized } = normalizeStoryOrder(timeObj.order, {
        timelineId,
        sourceChapterNumber: chapterNumber,
        maxSourceChapterNumber: chapterNumber,
        allowFutureOrder,
      });
      if (!normalized) return false;
      payload[field] = {
        ...timeObj,
        timelineId,
        order,
      };
      return true;
    };

    for (const proposal of output.proposals) {
      const sources: SourceAnchor[] = [];
      for (const anchor of proposal.sources) {
        const resolved = resolveSourceAnchor(source.content, paragraphs, anchor);
        if (!resolved) continue;
        sources.push({
          documentVersionId: source.documentVersionId,
          chapterId: source.chapterId,
          sceneId: anchor.sceneId,
          paragraphIndex: resolved.paragraphIndex,
          startOffset: resolved.startOffset,
          endOffset: resolved.endOffset,
          quote: resolved.quote,
          quoteHash: await sha256(resolved.quote),
        });
      }
      if (!sources.length) {
        skippedCount += 1;
        continue;
      }
      const nextPayload = { ...proposal.proposedPayload };
      let payloadNormalized = false;
      if (normalizePayloadTimeField(nextPayload, 'storyTime', false)) payloadNormalized = true;
      if (normalizePayloadTimeField(nextPayload, 'validFrom', false)) payloadNormalized = true;
      if (normalizePayloadTimeField(nextPayload, 'validUntil', true)) payloadNormalized = true;
      if (normalizePayloadTimeField(nextPayload, 'acquiredAtStoryTime', false)) payloadNormalized = true;
      if (normalizePayloadTimeField(nextPayload, 'introducedAt', false)) payloadNormalized = true;
      if (normalizePayloadTimeField(nextPayload, 'payoffAt', false)) payloadNormalized = true;
      if (payloadNormalized) normalizedOrderCount += 1;
      proposals.push({ ...proposal, proposedPayload: nextPayload, sources });
    }

    if (output.proposals.length > 0 && !proposals.length) {
      throw new ModelOutputError('无法在正文中定位提取项的原文证据，请确保每条 proposals[].sources[].quote 逐字摘自正文单一段落');
    }
    if (skippedCount > 0) {
      warnings.push(`已跳过 ${skippedCount} 条无法在正文精确定位的提取项`);
    }
    if (normalizedOrderCount > 0 && chapterNumber !== undefined) {
      warnings.push(`已自动将 ${normalizedOrderCount} 条记忆提案的异常故事序值校准为第 ${chapterNumber} 章序值`);
    }
    return { ...output, proposals };
  }
}

export const taskRunner = new TaskRunner();
