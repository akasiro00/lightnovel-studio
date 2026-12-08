import { z, type ZodType } from 'zod';
import { clearGenerationResults, consumeGenerationResults, genWithMeta, type LLMResult } from '../llm';
import type { ContextPack, SourceAnchor } from '../v2-types';
import { candidateService } from './candidate-service';
import { extractJSON } from '../generation';
import { db } from '../database/db';
import { sha256 } from '../database/hash';
import { splitParagraphs } from '../database/paragraphs';
import { contextDebugHistory, estimateTokens } from './context-builder';

export interface TaskContext { projectId: string; signal?: AbortSignal; lang?: 'zh' | 'ja'; }
export interface LLMTask<I, O> {
  id: string;
  buildPrompt(input: I, ctx: TaskContext): { prompt: string; maxTokens: number; temperature?: number };
  schema: ZodType<O>;
  repair?: (raw: string, error: string) => string;
}
export interface TaskRunOptions {
  targetType?: 'chapter' | 'scene' | 'memory' | 'outline';
  targetId?: string;
  baseVersionId?: string;
  baseProjectHash?: string;
  persistCandidate?: boolean;
}
export interface TaskRunResult<O> {
  output: O;
  candidateId?: string;
  usage?: LLMResult['usage'];
  warnings: string[];
  durationMs: number;
}

export { extractJSON } from '../generation';

const repairJSON = (raw: string, error: string) => `修复下面的输出，使其严格符合任务要求的 JSON 结构。JSON だけを出力し、説明は不要です。\n校验错误 / 検証エラー：${error}\n原始输出 / 元の出力：\n${raw}`;
const text = z.string().trim().min(1);
const extractedSourceSchema = z.object({
  sceneId: text.optional(), paragraphIndex: z.number().int().nonnegative().optional(),
  startOffset: z.number().int().nonnegative(), endOffset: z.number().int().nonnegative(), quote: text,
}).refine(source => source.endOffset > source.startOffset, 'endOffset must be after startOffset');

export const taskSchemas = {
  memory_extract: z.object({ proposals: z.array(z.object({
    proposedRecordType: z.enum(['canon_fact', 'story_event', 'character_state', 'character_knowledge', 'relationship', 'plot_thread']),
    proposedPayload: z.record(z.string(), z.unknown()), sources: z.array(extractedSourceSchema).min(1),
  })) }),
  memory_audit: z.object({ findings: z.array(z.object({ proposalIndex: z.number().int().nonnegative(), risk: z.enum(['low', 'medium', 'high', 'critical']), reason: text })) }),
  scene_plan: z.object({ goal: text, conflict: text, turn: text, result: text }),
  draft_scene: z.object({ content: text }),
  rewrite_selection: z.object({ content: text }),
  continuity_review: z.object({ issues: z.array(z.object({ severity: z.enum(['low', 'medium', 'high', 'critical']), category: text, description: text, suggestion: text.optional() })) }),
};

const promptFromContext = (context: ContextPack) => context.promptPreview || JSON.stringify(context);
const localized = (ctx: TaskContext, zh: string, ja: string) => ctx.lang === 'ja' ? ja : zh;

export const registeredTasks = {
  memory_extract: {
    id: 'memory_extract', schema: taskSchemas.memory_extract, repair: repairJSON,
    buildPrompt: (input: { documentVersionId: string; chapterId: string; content: string; entities?: unknown[]; confirmedFacts?: unknown[] }, ctx) => ({
      maxTokens: 4096,
      prompt: localized(ctx,
        `从正文提取可审核的正典事实、事件、人物状态、人物认知、关系与伏笔。每项 sources 只填写原文 quote、startOffset、endOffset，可选 paragraphIndex/sceneId；ID 和哈希由应用补全。quote 必须与指定偏移的原文逐字一致。只输出 {"proposals": [...]} JSON。\n实体：${JSON.stringify(input.entities ?? [])}\n已确认事实：${JSON.stringify(input.confirmedFacts ?? [])}\n正文：\n${input.content}`,
        `本文から、レビュー可能な正典事実、出来事、人物状態、人物知識、関係、伏線を抽出してください。各 sources には原文そのままの quote、startOffset、endOffset と、任意の paragraphIndex/sceneId だけを記載します。ID とハッシュはアプリが補完します。JSON {"proposals":[...]} のみを出力してください。\nエンティティ：${JSON.stringify(input.entities ?? [])}\n確定済み事実：${JSON.stringify(input.confirmedFacts ?? [])}\n本文：\n${input.content}`),
    }),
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
    clearGenerationResults();
    const warnings: string[] = [];
    const project = await db.projects.get(ctx.projectId);
    if (!project) throw new Error('AI 任务所属作品不存在');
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
    let meta = await genWithMeta(request.prompt, request.maxTokens, ctx.signal);
    let output: O;
    try {
      output = await this.validateOutput(taskId, input, task.schema.parse(extractJSON(meta.text))) as O;
    } catch (error) {
      if (!task.repair || ctx.signal?.aborted) throw error;
      const detail = error instanceof Error ? error.message : String(error);
      warnings.push('模型首次输出未通过结构校验，已自动修复一次');
      meta = await genWithMeta(task.repair(meta.text, detail), request.maxTokens, ctx.signal);
      output = await this.validateOutput(taskId, input, task.schema.parse(extractJSON(meta.text))) as O;
    }

    let candidateId: string | undefined;
    const telemetry = consumeGenerationResults();
    if (options.persistCandidate !== false) {
      const candidate = await candidateService.create({
        projectId: ctx.projectId,
        taskType: task.id,
        targetType: options.targetType ?? DEFAULT_TARGET[task.id as RegisteredTaskId] ?? 'memory',
        targetId: options.targetId,
        baseVersionId: options.baseVersionId,
        baseProjectHash: options.baseProjectHash,
        payload: output,
        modelInfo: telemetry.modelInfo ?? { provider: meta.provider, model: meta.model },
        usage: telemetry.usage ?? meta.usage,
      });
      candidateId = candidate.id;
    }
    return { output, candidateId, usage: telemetry.usage ?? meta.usage, warnings, durationMs: Math.round(performance.now() - started) };
  }

  private async validateOutput(taskId: string, input: unknown, parsed: unknown): Promise<unknown> {
    if (taskId !== 'memory_extract') return parsed;
    const source = input as { documentVersionId?: string; chapterId?: string; content?: string };
    if (!source.documentVersionId || !source.chapterId || typeof source.content !== 'string') {
      throw new Error('memory_extract 缺少 documentVersionId、chapterId 或正文');
    }
    const version = await db.documentVersions.get(source.documentVersionId);
    if (!version || version.chapterId !== source.chapterId || version.content !== source.content) {
      throw new Error('memory_extract 必须使用已保存且不可变的正文版本');
    }
    const output = parsed as { proposals: Array<{ sources: Array<{ sceneId?: string; paragraphIndex?: number; startOffset: number; endOffset: number; quote: string }> }> };
    const paragraphs = splitParagraphs(source.content);
    const proposals = [];
    for (const proposal of output.proposals) {
      const sources: SourceAnchor[] = [];
      for (const anchor of proposal.sources) {
        if (source.content.slice(anchor.startOffset, anchor.endOffset) !== anchor.quote) {
          throw new Error(`quote 与正文偏移 ${anchor.startOffset}-${anchor.endOffset} 不匹配`);
        }
        const paragraph = paragraphs.find(row => anchor.startOffset >= row.start && anchor.endOffset <= row.end);
        if (!paragraph) throw new Error('来源 quote 跨越段落或 paragraphIndex 无效');
        sources.push({
          documentVersionId: source.documentVersionId, chapterId: source.chapterId,
          sceneId: anchor.sceneId, paragraphIndex: paragraph.index,
          startOffset: anchor.startOffset, endOffset: anchor.endOffset,
          quote: anchor.quote, quoteHash: await sha256(anchor.quote),
        });
      }
      proposals.push({ ...proposal, sources });
    }
    return { ...output, proposals };
  }
}

export const taskRunner = new TaskRunner();
