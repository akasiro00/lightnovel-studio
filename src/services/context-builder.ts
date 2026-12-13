import { db } from '../database/db';
import { compilePrompt } from './prompt-compiler';
import { loadRules, prioritize, referenceId } from './reference-preferences';
import type {
  CanonFact,
  CharacterKnowledge,
  CharacterState,
  ContextItem,
  ContextPack,
  ContextRequest,
  ID,
  KnowledgeDisclosure,
  PlotThread,
  Relationship,
  RetrievalTrace,
  SourceExcerpt,
  StoryEntity,
  StoryEvent,
  StoryTime,
  WritingTaskType,
} from '../v2-types';
import { retrievalService, type ScoredExcerpt } from './retrieval-service';
import { splitParagraphs } from './memory-service';
import { normalizeStoryOrder, selectEffectiveRelationships } from '../utils/memory-organizer';

const HISTORY_KEY = 'lns_context_debug_history_v2';
const HISTORY_SETTINGS_KEY = 'lns_context_debug_settings_v2';

interface DebugSettings {
  fullText?: boolean;
  enabled: boolean;
  maxEntries: number;
}

interface SectionWeights {
  characters: number;
  events: number;
  relationships: number;
  threads: number;
  excerpts: number;
  techniques: number;
  currentText: number;
  knowledge: number;
}

const TASK_WEIGHTS: Record<WritingTaskType, SectionWeights> = {
  chapter_plan: { characters: .14, events: .19, relationships: .08, threads: .18, excerpts: .13, techniques: .07, currentText: .06, knowledge: .05 },
  scene_plan: { characters: .16, events: .15, relationships: .10, threads: .12, excerpts: .12, techniques: .07, currentText: .13, knowledge: .05 },
  draft_scene: { characters: .15, events: .11, relationships: .08, threads: .08, excerpts: .18, techniques: .05, currentText: .20, knowledge: .05 },
  continue_scene: { characters: .13, events: .09, relationships: .07, threads: .06, excerpts: .16, techniques: .04, currentText: .30, knowledge: .05 },
  rewrite_selection: { characters: .10, events: .08, relationships: .06, threads: .05, excerpts: .13, techniques: .08, currentText: .35, knowledge: .05 },
  dialogue: { characters: .18, events: .08, relationships: .17, threads: .05, excerpts: .14, techniques: .08, currentText: .15, knowledge: .05 },
  continuity_review: { characters: .13, events: .18, relationships: .11, threads: .13, excerpts: .20, techniques: .02, currentText: .08, knowledge: .05 },
};

const TECHNIQUES: Record<WritingTaskType, { zh: string; ja: string }> = {
  chapter_plan: { zh: '先确定本章的目标、冲突、转折与结尾悬念；每个节拍必须推进至少一条剧情线。', ja: '章の目標、対立、転換、最後の引きを先に定め、各ビートで少なくとも一つの筋を進める。' },
  scene_plan: { zh: '用目标—阻力—转折—结果组织场景，明确进入和离开场景时发生了什么变化。', ja: '目標・障害・転換・結果でシーンを組み、開始時と終了時の変化を明確にする。' },
  draft_scene: { zh: '从眼下要做的事切入。让阻力改变人物的下一步，用读者看得见的选择或变化收住，不替人物总结感受。', ja: '視点人物が観察できる行動や会話から、相手の狙いをにじませる。思惑が外れた瞬間の反応を追い、選択の結果を見せたところで止める。' },
  continue_scene: { zh: '沿用前文人称、时态和叙述距离。先回应尚未结束的动作或问话，保持空间与持物连续，不另起一遍开场。', ja: '直前の人称と語りの距離を保つ。返事を待つ台詞や途中の動作を受け、立ち位置と手にした物を引き継ぐ。場面を最初から説明し直さない。' },
  rewrite_selection: { zh: '只处理指定的表达问题。逐一核对动作主体、否定范围、先后与专名，保留原有歧义，不把暗示改成明说。', ja: '指定箇所の表現だけを直す。動作主、否定の範囲、出来事の順序、固有名詞は変えない。意図的な曖昧さを残し、行間を説明で埋めない。' },
  dialogue: { zh: '每个角色使用其已知信息和说话习惯；潜台词来自目标差异，不用台词直接解释设定。', ja: '各人物は自分が知る情報と話し方だけを使い、目的のずれを含意にし、台詞で設定を直接説明しない。' },
  continuity_review: { zh: '逐项核对时间、地点、持有物、角色知识、关系阶段与未回收承诺。', ja: '時間、場所、所持品、人物の認識、関係段階、未回収の約束を順に照合する。' },
};

export function estimateTokens(text: string): number {
  const cjk = (text.match(/[　-鿿＀-￯]/g) ?? []).length;
  const latin = (text.match(/[A-Za-z0-9_]+/g) ?? []).length;
  const punct = (text.match(/[^\sA-Za-z0-9_　-鿿＀-￯]/g) ?? []).length;
  return Math.ceil(cjk * 0.85 + latin * 1.35 + punct * 0.5);
}

function item(
  value: Omit<ContextItem, 'tokens'>,
): ContextItem {
  return { ...value, tokens: estimateTokens(value.text) };
}

function entityName(entities: Map<ID, StoryEntity>, entityId?: ID): string {
  return entityId ? entities.get(entityId)?.canonicalName ?? `未知实体(${entityId})` : '未指定';
}

function storyTimeLabel(time?: { timelineId: string; order: number; label?: string }, lang: 'zh' | 'ja' = 'zh'): string {
  if (!time) return lang === 'ja' ? '未指定' : '未指定时刻';
  return time.label ? `${time.label}（${time.timelineId}:${time.order}）` : `${time.timelineId}:${time.order}`;
}

function factText(fact: CanonFact, entities: Map<ID, StoryEntity>, lang: 'zh' | 'ja'): string {
  const object = fact.objectEntityId ? entityName(entities, fact.objectEntityId) : fact.objectValue;
  const range = fact.validFrom || fact.validUntil
    ? `；${lang === 'ja' ? '有効期間' : '有效期'} ${storyTimeLabel(fact.validFrom, lang)} → ${storyTimeLabel(fact.validUntil, lang)}`
    : '';
  return `${entityName(entities, fact.subjectEntityId)} · ${fact.predicate} = ${object}${range}`;
}

function stateText(state: CharacterState, entities: Map<ID, StoryEntity>, lang: 'zh' | 'ja'): string {
  const labels = lang === 'ja'
    ? { location: '場所', physical: '身体', emotion: '感情', goals: '目標', inventory: '所持' }
    : { location: '地点', physical: '身体', emotion: '情绪', goals: '目标', inventory: '持有' };
  return [
    `${entityName(entities, state.characterEntityId)} @ ${storyTimeLabel(state.storyTime, lang)}`,
    state.locationEntityId ? `${labels.location}：${entityName(entities, state.locationEntityId)}` : '',
    state.physicalCondition ? `${labels.physical}：${state.physicalCondition}` : '',
    state.emotionalCondition ? `${labels.emotion}：${state.emotionalCondition}` : '',
    state.currentGoals.length ? `${labels.goals}：${state.currentGoals.join('、')}` : '',
    state.inventoryEntityIds.length ? `${labels.inventory}：${state.inventoryEntityIds.map(id => entityName(entities, id)).join('、')}` : '',
  ].filter(Boolean).join('；');
}

function eventText(event: StoryEvent, entities: Map<ID, StoryEntity>, lang: 'zh' | 'ja'): string {
  const participants = event.participantEntityIds.map(id => entityName(entities, id)).join('、');
  const location = event.locationEntityId ? entityName(entities, event.locationEntityId) : (lang === 'ja' ? '未指定' : '未指定');
  return `${event.title} @ ${storyTimeLabel(event.storyTime, lang)}；${lang === 'ja' ? '人物' : '人物'}：${participants || (lang === 'ja' ? 'なし' : '无')}；${lang === 'ja' ? '場所' : '地点'}：${location}；${event.summary}`;
}

function knowledgeIsAvailable(record: CharacterKnowledge, request: ContextRequest): boolean {
  if (record.status !== 'confirmed' || ['unknown', 'disproved'].includes(record.knowledgeStatus)) return false;
  if (!request.storyTime) return Boolean(record.acquiredAtStoryTime);
  return Boolean(record.acquiredAtStoryTime
    && record.acquiredAtStoryTime.timelineId === request.storyTime.timelineId
    && record.acquiredAtStoryTime.order <= request.storyTime.order);
}

function factActiveAtTime(fact: CanonFact, time?: StoryTime): { active: boolean; reason?: string } {
  if (!time) return { active: true };
  if (fact.validFrom) {
    if (fact.validFrom.timelineId !== time.timelineId) {
      return { active: false, reason: 'storyTime：事实属于其他时间线' };
    }
    if (fact.validFrom.order > time.order) {
      return { active: false, reason: 'storyTime：事实在此刻之后才生效' };
    }
  }
  if (fact.validUntil) {
    if (fact.validUntil.timelineId !== time.timelineId) {
      return { active: false, reason: 'storyTime：事实属于其他时间线' };
    }
    if (fact.validUntil.order < time.order) {
      return { active: false, reason: 'storyTime：事实在此刻之前已失效' };
    }
  }
  return { active: true };
}

function eventOccurredByTime(event: StoryEvent, time?: StoryTime): boolean {
  if (!time) return true;
  return event.storyTime.timelineId === time.timelineId && event.storyTime.order <= time.order;
}

function resolvePlotThreadAtTime(
  thread: PlotThread,
  time?: StoryTime,
): { include: boolean; historicalStatus: PlotThread['status']; reason?: string } {
  if (!time) {
    return {
      include: ['open', 'developing'].includes(thread.status),
      historicalStatus: thread.status,
    };
  }
  if (thread.status === 'abandoned') {
    return { include: false, historicalStatus: thread.status, reason: '剧情线已废弃' };
  }
  if (thread.introducedAt.timelineId !== time.timelineId || thread.introducedAt.order > time.order) {
    return { include: false, historicalStatus: thread.status, reason: 'storyTime：伏笔在此刻之后才埋下' };
  }
  if (thread.status === 'resolved') {
    if (thread.payoffAt && thread.payoffAt.timelineId === time.timelineId && thread.payoffAt.order > time.order) {
      return { include: true, historicalStatus: 'open' };
    }
    return { include: false, historicalStatus: thread.status, reason: 'storyTime：伏笔在此刻之前已回收' };
  }
  return { include: true, historicalStatus: thread.status };
}

function privacyPrefix(disclosure: KnowledgeDisclosure, known: boolean, lang: 'zh' | 'ja'): string {
  return disclosure === 'pov_plus_tagged' && !known
    ? lang === 'ja'
      ? '[POV未認識：伏線のためだけに使用し、POVに直接発言・確認・行動させないこと] '
      : '[POV未知：仅供埋设线索，不得让 POV 直接说出、确认或据此行动] '
    : '';
}

function renderItems(items: ContextItem[]): string {
  return items.map(entry => `- ${entry.title}: ${entry.text}`).join('\n');
}

function renderExcerpts(excerpts: SourceExcerpt[], lang: 'zh' | 'ja'): string {
  return excerpts.map(excerpt =>
    `- [${excerpt.chapterTitle} / v:${excerpt.documentVersionId} / p:${excerpt.paragraphIndex} / ${excerpt.startOffset}-${excerpt.endOffset}] ${(excerpt as SourceExcerpt & { knownToPov?: boolean }).knownToPov === false ? privacyPrefix('pov_plus_tagged', false, lang) : ''}${excerpt.text}`,
  ).join('\n');
}

function taskLayers(pack: Omit<ContextPack, 'promptPreview'>, lang: 'zh' | 'ja') {
  const request = pack.request;
  const ja = lang === 'ja';
  const rules = [
    ja ? '# システムと境界' : '# 系统与边界',
    ja ? 'あなたは小説執筆の協力者である。確認済みの正典を類似本文より優先し、提示されていない事実を捏造せず、人物の認識境界を越えさせないこと。' : '你是小说写作协作者。已确认正典高于相似文本；不得编造未提供的事实或让角色越过知识边界。',
    '',
    ja ? '# 現在のタスク' : '# 当前任务',
    `${ja ? 'タスク種別' : '任务类型'}：${request.taskType}`,
  ].join('\n');
  const focus = [
    `${ja ? '章' : '章节'}：${request.chapterId ?? (ja ? '未指定' : '未指定')}；${ja ? 'シーン' : '场景'}：${request.sceneId ?? (ja ? '未指定' : '未指定')}；${ja ? '物語時刻' : '故事时刻'}：${storyTimeLabel(request.storyTime, lang)}`,
    `POV：${pack.pov.name}；${ja ? '開示モード' : '披露模式'}：${request.disclosure}`,
  ].join('\n');
  return { rules, focus, instruction: `${ja ? '作者指示' : '作者指令'}：${request.userInstruction}` };
}

export function renderPrompt(pack: Omit<ContextPack, 'promptPreview'>, lang: 'zh' | 'ja'): string {
  const ja = lang === 'ja';
  const { rules, focus, instruction } = taskLayers(pack, lang);
  const references = [
    ja ? '# ハード制約と正典' : '# 硬约束与正典',
    renderItems(pack.hardConstraints) || (ja ? '- なし' : '- 无'),
    '',
    focus,
    '',
    ja ? '# POVの認識' : '# POV 认知',
    renderItems(pack.pov.knowledge) || (ja ? '- 設定済みの認識なし' : '- 无已建立认知'),
    '',
    ja ? '# 関連人物の状態' : '# 相关人物状态',
    renderItems(pack.characters) || (ja ? '- なし' : '- 无'),
    '',
    ja ? '# 関連イベント' : '# 相关事件',
    renderItems(pack.events) || (ja ? '- なし' : '- 无'),
    '',
    ja ? '# 関係' : '# 关系',
    renderItems(pack.relationships) || (ja ? '- なし' : '- 无'),
    '',
    ja ? '# プロットスレッド' : '# 剧情线',
    renderItems(pack.threads) || (ja ? '- なし' : '- 无'),
  ].join('\n');
  const body = [
    ja ? '# 動的技法' : '# 动态技法',
    renderItems(pack.techniques) || (ja ? '- なし' : '- 无'),
    '',
    ja ? '# 原文根拠' : '# 原文证据',
    renderExcerpts(pack.excerpts, lang) || (ja ? '- なし' : '- 无'),
    '',
    ja ? '# 現在の本文' : '# 当前文本',
    pack.currentText.map(text => `- ${text}`).join('\n') || (ja ? '- なし' : '- 无'),
  ].join('\n');
  return compilePrompt({ rules: [rules], references: [references], body: [body], request: [instruction] });
}

export function sectionBudgets(pack: Omit<ContextPack, 'promptPreview'>, promptPreview: string, lang: 'zh' | 'ja'): Record<string, number> {
  const { rules, focus, instruction } = taskLayers(pack, lang);
  const extra = Math.max(0, estimateTokens(promptPreview) - estimateTokens(renderPrompt(pack, lang)));
  return {
    task: estimateTokens([rules, focus, instruction].join('\n')) + extra,
    hardConstraints: estimateTokens(renderItems(pack.hardConstraints)),
    knowledge: estimateTokens(renderItems(pack.pov.knowledge)),
    characters: estimateTokens(renderItems(pack.characters)),
    events: estimateTokens(renderItems(pack.events)),
    relationships: estimateTokens(renderItems(pack.relationships)),
    threads: estimateTokens(renderItems(pack.threads)),
    excerpts: estimateTokens(renderExcerpts(pack.excerpts, lang)),
    currentText: estimateTokens(pack.currentText.join('\n')),
    techniques: estimateTokens(renderItems(pack.techniques)),
  };
}

function safeStorage(): Storage | undefined {
  try { return typeof localStorage === 'undefined' ? undefined : localStorage; }
  catch { return undefined; }
}

type DebugSummary = { request: Pick<ContextRequest, 'projectId' | 'taskType'>; budget: { used: number } };
export type DebugEntry = ContextPack | DebugSummary;
function summary(entry: DebugEntry): DebugSummary {
  return { request: { projectId: entry.request.projectId, taskType: entry.request.taskType }, budget: { used: entry.budget.used } };
}

export class ContextDebugHistory {
  getSettings(): DebugSettings {
    const storage = safeStorage();
    if (!storage) return { enabled: true, maxEntries: 30 };
    try {
      const parsed = JSON.parse(storage.getItem(HISTORY_SETTINGS_KEY) ?? '{}') as Partial<DebugSettings>;
      return {
        enabled: parsed.enabled ?? true,
        fullText: parsed.fullText === true,
        maxEntries: Math.max(1, Math.min(100, parsed.maxEntries ?? 30)),
      };
    } catch { return { enabled: true, maxEntries: 30 }; }
  }

  setSettings(settings: Partial<DebugSettings>): DebugSettings {
    const next = { ...this.getSettings(), ...settings };
    next.maxEntries = Math.max(1, Math.min(100, Math.round(next.maxEntries)));
    const storage = safeStorage();
    if (storage) {
      if (!next.fullText || !this.getSettings().fullText) this.read(false);
      storage.setItem(HISTORY_SETTINGS_KEY, JSON.stringify(next));
    }
    return next;
  }

  private read(fullText = this.getSettings().fullText): DebugEntry[] {
    const storage = safeStorage();
    if (!storage) return [];
    try {
      const entries = JSON.parse(storage.getItem(HISTORY_KEY) ?? '[]') as DebugEntry[];
      if (fullText) return entries;
      const safe = entries.map(summary);
      if (entries.some(e => 'promptPreview' in e)) storage.setItem(HISTORY_KEY, JSON.stringify(safe));
      return safe;
    } catch { return []; }
  }

  list(projectId: ID) {
    return this.read().filter(entry => entry.request.projectId === projectId);
  }

  record(pack: ContextPack): void {
    const storage = safeStorage();
    const settings = this.getSettings();
    if (!storage || !settings.enabled) return;
    try {
      const existing = this.read(settings.fullText);
      storage.setItem(HISTORY_KEY, JSON.stringify([settings.fullText ? pack : summary(pack), ...existing].slice(0, settings.maxEntries)));
    } catch {
      // Debug history must never block generation when browser storage is full.
    }
  }

  clear(projectId?: ID): void {
    const storage = safeStorage();
    if (!storage) return;
    if (!projectId) { storage.removeItem(HISTORY_KEY); return; }
    try {
      const existing = JSON.parse(storage.getItem(HISTORY_KEY) ?? '[]') as ContextPack[];
      storage.setItem(HISTORY_KEY, JSON.stringify(existing.filter(entry => entry.request.projectId !== projectId)));
    } catch { storage.removeItem(HISTORY_KEY); }
  }
}

export const contextDebugHistory = new ContextDebugHistory();
contextDebugHistory.list(''); // Sanitize legacy histories before an opt-in can expose them.

export class ContextBuilder {
  async buildContext(request: ContextRequest): Promise<ContextPack> {
    if (request.tokenBudget <= 0) throw new Error('tokenBudget 必须大于 0');
    if (request.reserveForOutput < 0) throw new Error('reserveForOutput 不能为负数');
    const trace: RetrievalTrace = { steps: [] };
    const dropped: ContextPack['dropped'] = [];
    const structuredStart = performance.now();
    const [project, entityRows, facts, states, knowledge, events, relationships, relationshipEvents, threads, allSources, chapterRows, chapter, scene] = await Promise.all([
      db.projects.get(request.projectId),
      db.entities.where('projectId').equals(request.projectId).toArray(),
      db.canonFacts.where('projectId').equals(request.projectId).toArray(),
      db.characterStates.where('projectId').equals(request.projectId).toArray(),
      db.characterKnowledge.where('projectId').equals(request.projectId).toArray(),
      db.storyEvents.where('projectId').equals(request.projectId).toArray(),
      db.relationships.where('projectId').equals(request.projectId).toArray(),
      db.relationshipEvents.where('projectId').equals(request.projectId).toArray(),
      db.plotThreads.where('projectId').equals(request.projectId).toArray(),
      db.memorySources.where('projectId').equals(request.projectId).toArray(),
      db.chapters.where('projectId').equals(request.projectId).toArray(),
      request.chapterId ? db.chapters.get(request.chapterId) : undefined,
      request.sceneId ? db.scenes.get(request.sceneId) : undefined,
    ]);
    if (!project) throw new Error('作品不存在');
    if (request.disclosure !== 'omniscient' && !request.povEntityId) {
      throw new Error('限知披露模式必须指定 POV 角色，不能默认为全知。');
    }
    if (chapter && chapter.projectId !== request.projectId) throw new Error('章节属于其他作品');
    if (scene && scene.projectId !== request.projectId) throw new Error('场景属于其他作品');
    const entities = new Map(entityRows.map(entity => [entity.id, entity]));
    const requestedEntityIds = [request.povEntityId, request.locationEntityId, ...request.participantEntityIds].filter(Boolean) as ID[];
    const foreignOrMissing = requestedEntityIds.find(entityId => !entities.has(entityId));
    if (foreignOrMissing) throw new Error(`上下文引用的实体不存在或属于其他作品：${foreignOrMissing}`);
    const relevantIds = new Set(requestedEntityIds);

    const chapterOrderById = new Map(chapterRows.map(ch => [ch.id, ch.viewNumber ?? (ch.order + 1)]));
    const sourcesById = new Map(allSources.map(src => [src.id, src]));
    const sourcesByRecordId = new Map<ID, typeof allSources>();
    for (const src of allSources) {
      const list = sourcesByRecordId.get(src.recordId);
      if (list) list.push(src);
      else sourcesByRecordId.set(src.recordId, [src]);
    }

    const resolveStateLocation = (state: CharacterState): {
      timelineId: string;
      effectiveOrder: number;
      sourceChapterNumber?: number;
      sourceParagraphIndex?: number;
    } => {
      const seen = new Set<ID>();
      let minChapter: number | undefined;
      let maxChapter: number | undefined;
      let minPara: number | undefined;
      for (const src of sourcesByRecordId.get(state.id) ?? []) {
        if (seen.has(src.id)) continue;
        seen.add(src.id);
        const chNum = chapterOrderById.get(src.chapterId);
        if (chNum === undefined) continue;
        if (maxChapter === undefined || chNum > maxChapter) maxChapter = chNum;
        const paraIdx = src.paragraphIndex ?? src.anchor.paragraphIndex;
        if (minChapter === undefined || chNum < minChapter || (chNum === minChapter && paraIdx < (minPara ?? Number.MAX_SAFE_INTEGER))) {
          minChapter = chNum;
          minPara = paraIdx;
        }
      }
      for (const srcId of state.sourceIds) {
        if (seen.has(srcId)) continue;
        const src = sourcesById.get(srcId);
        if (!src) continue;
        seen.add(src.id);
        const chNum = chapterOrderById.get(src.chapterId);
        if (chNum === undefined) continue;
        if (maxChapter === undefined || chNum > maxChapter) maxChapter = chNum;
        const paraIdx = src.paragraphIndex ?? src.anchor.paragraphIndex;
        if (minChapter === undefined || chNum < minChapter || (chNum === minChapter && paraIdx < (minPara ?? Number.MAX_SAFE_INTEGER))) {
          minChapter = chNum;
          minPara = paraIdx;
        }
      }
      const timelineId = state.storyTime.timelineId.trim() || 'main';
      const { order } = normalizeStoryOrder(state.storyTime.order, {
        timelineId,
        sourceChapterNumber: minChapter,
        maxSourceChapterNumber: maxChapter,
      });
      return {
        timelineId,
        effectiveOrder: order,
        sourceChapterNumber: minChapter,
        sourceParagraphIndex: minPara,
      };
    };

    const confirmedFacts = facts.filter(fact => fact.status === 'confirmed');
    const latestRankedByCharacter = new Map<ID, {
      state: CharacterState;
      timelineId: string;
      effectiveOrder: number;
      sourceChapterNumber?: number;
      sourceParagraphIndex?: number;
    }>();
    const isLaterState = (
      cand: { state: CharacterState; timelineId: string; effectiveOrder: number; sourceChapterNumber?: number; sourceParagraphIndex?: number },
      prev: { state: CharacterState; timelineId: string; effectiveOrder: number; sourceChapterNumber?: number; sourceParagraphIndex?: number },
    ): boolean => {
      if (!request.storyTime && cand.timelineId !== prev.timelineId) {
        if (cand.timelineId === 'main') return true;
        if (prev.timelineId === 'main') return false;
      }
      if (cand.effectiveOrder !== prev.effectiveOrder) return cand.effectiveOrder > prev.effectiveOrder;
      const candCh = cand.sourceChapterNumber ?? -1;
      const prevCh = prev.sourceChapterNumber ?? -1;
      if (candCh !== prevCh) return candCh > prevCh;
      const candPara = cand.sourceParagraphIndex ?? -1;
      const prevPara = prev.sourceParagraphIndex ?? -1;
      if (candPara !== prevPara) return candPara > prevPara;
      return cand.state.createdAt >= prev.state.createdAt;
    };
    for (const state of states) {
      if (state.status !== 'confirmed') continue;
      const ranked = { state, ...resolveStateLocation(state) };
      if (request.storyTime) {
        if (ranked.timelineId !== request.storyTime.timelineId || ranked.effectiveOrder > request.storyTime.order) {
          continue;
        }
      }
      const previous = latestRankedByCharacter.get(state.characterEntityId);
      if (!previous || isLaterState(ranked, previous)) {
        latestRankedByCharacter.set(state.characterEntityId, ranked);
      }
    }
    const latestStateByCharacter = new Map<ID, CharacterState>(
      [...latestRankedByCharacter.entries()].map(([charId, entry]) => [charId, entry.state]),
    );
    const confirmedStates = [...latestStateByCharacter.values()];
    for (const entityId of requestedEntityIds) {
      const state = latestStateByCharacter.get(entityId);
      if (!state) continue;
      if (state.locationEntityId && entities.has(state.locationEntityId)) {
        relevantIds.add(state.locationEntityId);
      }
      for (const itemId of state.inventoryEntityIds) {
        if (entities.has(itemId)) relevantIds.add(itemId);
      }
    }
    const confirmedEvents = events.filter(event => event.status === 'confirmed');
    const confirmedKnowledge = knowledge.filter(record => record.characterEntityId === request.povEntityId && knowledgeIsAvailable(record, request));
    const knownRecordIds = new Set(confirmedKnowledge.flatMap(record => [record.targetFactId, record.targetEventId].filter(Boolean) as ID[]));

    const candidateFacts = confirmedFacts.filter(fact => relevantIds.has(fact.subjectEntityId) || Boolean(fact.objectEntityId && relevantIds.has(fact.objectEntityId)));
    const relatedFacts: CanonFact[] = [];
    for (const fact of candidateFacts) {
      const check = factActiveAtTime(fact, request.storyTime);
      if (check.active) relatedFacts.push(fact);
      else dropped.push({ itemId: `fact:${fact.id}`, title: `正典 · ${fact.predicate}`, tokens: estimateTokens(fact.objectValue), reason: check.reason ?? '超出故事时刻范围' });
    }

    const candidateEvents = confirmedEvents.filter(event => event.participantEntityIds.some(id => relevantIds.has(id))
      || Boolean(event.locationEntityId && relevantIds.has(event.locationEntityId)));
    const relatedEvents: StoryEvent[] = [];
    for (const event of candidateEvents) {
      if (eventOccurredByTime(event, request.storyTime)) relatedEvents.push(event);
      else dropped.push({ itemId: `event:${event.id}`, title: `事件 · ${event.title}`, tokens: estimateTokens(event.summary), reason: 'storyTime：事件发生在此刻之后' });
    }
    for (const event of relatedEvents) event.participantEntityIds.forEach(entityId => relevantIds.add(entityId));

    const projectRelationships = relationships.filter(rel => rel.projectId === request.projectId);
    const effectiveRelationships = selectEffectiveRelationships(
      projectRelationships,
      relationshipEvents,
      allSources,
      chapterOrderById,
      request.storyTime,
      request.cutoffChapterNumber,
    );
    const resolvedRelationships: Relationship[] = [];
    for (const entry of effectiveRelationships) {
      const relationship = entry.relationship;
      if (entry.dropped) {
        if (relevantIds.has(relationship.fromEntityId) || relevantIds.has(relationship.toEntityId)) {
          dropped.push({
            itemId: `relationship:${relationship.id}`,
            title: `${entityName(entities, relationship.fromEntityId)} → ${entityName(entities, relationship.toEntityId)}`,
            tokens: estimateTokens(relationship.relationType),
            reason: entry.reason ?? '不在当前故事时刻',
          });
        }
        continue;
      }
      resolvedRelationships.push(relationship);
      if (relevantIds.has(relationship.fromEntityId) || relevantIds.has(relationship.toEntityId)) {
        relevantIds.add(relationship.fromEntityId);
        relevantIds.add(relationship.toEntityId);
      }
    }
    const relatedStates = confirmedStates.filter(state => relevantIds.has(state.characterEntityId));
    const relatedRelationships = resolvedRelationships.filter(relationship =>
      relevantIds.has(relationship.fromEntityId) || relevantIds.has(relationship.toEntityId));

    const relatedThreads: Array<{ thread: PlotThread; historicalStatus: PlotThread['status'] }> = [];
    for (const thread of threads) {
      if (thread.milestone === 'planned') continue;
      const resolved = resolvePlotThreadAtTime(thread, request.storyTime);
      if (resolved.include) relatedThreads.push({ thread, historicalStatus: resolved.historicalStatus });
      else if (resolved.reason) {
        dropped.push({ itemId: `thread:${thread.id}`, title: `${thread.type} · ${thread.title}`, tokens: estimateTokens(thread.description), reason: resolved.reason });
      }
    }
    trace.steps.push({
      stage: 'structured',
      query: [...relevantIds].join(','),
      hits: relatedFacts.length + relatedStates.length + relatedEvents.length + relatedRelationships.length + relatedThreads.length,
      kept: 0,
      ms: performance.now() - structuredStart,
    });

    const disclosureAllows = (recordIds: ID[], fallbackKnown = false): { include: boolean; known: boolean } => {
      if (!request.povEntityId || request.disclosure === 'omniscient') return { include: true, known: true };
      const known = fallbackKnown || recordIds.some(recordId => knownRecordIds.has(recordId));
      return { include: request.disclosure !== 'pov_only' || known, known };
    };
    const applyDisclosure = (entry: ContextItem, fallbackKnown = false): ContextItem | undefined => {
      const decision = disclosureAllows(entry.recordIds, fallbackKnown);
      if (!decision.include) {
        dropped.push({ itemId: entry.id, title: entry.title, tokens: entry.tokens, reason: 'pov_only：POV 尚未知晓' });
        return undefined;
      }
      const text = `${privacyPrefix(request.disclosure, decision.known, project.lang)}${entry.text}`;
      return { ...entry, text, tokens: estimateTokens(text), knownToPov: decision.known };
    };

    const povName = entityName(entities, request.povEntityId);
    const boundaryText = project.lang === 'ja'
      ? request.disclosure === 'pov_only'
        ? '厳密な一元視点：このプロンプトでPOV既知とされた情報だけを使用し、除外情報を暗示・利用しないこと。'
        : request.disclosure === 'pov_plus_tagged'
          ? 'タグ付き一元視点：「POV未認識」の内容は伏線設計にだけ使い、POVに直接発言・確認・行動させないこと。'
          : '全知開示：正典全体を利用できるが、会話と行動では各人物の認識境界を守ること。'
      : request.disclosure === 'pov_only'
        ? '严格限知：只可使用本提示中标记为 POV 已知的信息；不得暗示或利用被过滤的信息。'
        : request.disclosure === 'pov_plus_tagged'
          ? '限知带标签：标为“POV未知”的内容只供安排伏笔；POV 不得直接说出、确认或据此行动。'
          : '全知披露：可使用全部正典，但仍须保持各角色在对话和行动中的知识边界。';
    const fixedHardConstraints: ContextItem[] = [item({
      id: 'pov-boundary', kind: 'hard_constraint', title: project.lang === 'ja' ? 'POV認識境界' : 'POV 知识边界', text: boundaryText,
      priority: 100, sourceIds: [], recordIds: [], knownToPov: true,
    })];
    if (request.isFlashback) {
      const timeLabel = storyTimeLabel(request.storyTime, project.lang);
      const flashbackBoundaryText = project.lang === 'ja'
        ? `回想・過去編モード（基準時刻：${timeLabel}）：回想内の人物状態・台詞・所持品・関係・知識はこの時刻までに確定した内容だけに厳密制限し、これより後の巻の展開や結末を場面内で先取りさせないこと。`
        : `回忆/倒叙模式（时间截点：${timeLabel}）：回忆画面内人物的状态、认知、对话、关系与事件必须严格限定在此刻及之前；不得让当时角色知晓、提及或暗示此时间点之后的剧情发展。`;
      fixedHardConstraints.unshift(item({
        id: 'flashback-boundary',
        kind: 'hard_constraint',
        title: project.lang === 'ja' ? '回想時刻境界' : '回忆时间边界',
        text: flashbackBoundaryText,
        priority: 100,
        sourceIds: [],
        recordIds: [],
        knownToPov: true,
      }));
    }
    if (project.world.constraints.trim()) fixedHardConstraints.push(item({
      id: 'world-constraints', kind: 'hard_constraint', title: project.lang === 'ja' ? '世界の制約' : '世界规则', text: project.world.constraints.trim(),
      priority: 100, sourceIds: [], recordIds: [], knownToPov: true,
    }));

    const requestedEntityIdSet = new Set(requestedEntityIds);
    const querySourceText = `${request.userInstruction} ${scene?.events ?? ''}`.toLowerCase();
    const queryTerms = new Set<string>(
      querySourceText.split(/[\s，。、！？「」『』（）(),.!?;:]+/).filter(t => t.length >= 2),
    );
    for (const run of querySourceText.match(/[一-鿿ぁ-んァ-ヶー]{2,}/g) ?? []) {
      for (let idx = 0; idx + 1 < run.length; idx += 1) queryTerms.add(run.slice(idx, idx + 2));
    }
    const countFactKeywordHits = (fact: CanonFact): number => {
      if (queryTerms.size === 0) return 0;
      const hay = `${fact.predicate} ${fact.objectValue}`.toLowerCase();
      let hits = 0;
      for (const term of queryTerms) {
        if (hay.includes(term)) hits += 1;
      }
      return hits;
    };

    const canonFactCandidates: Array<{
      fact: CanonFact;
      entry: ContextItem;
      directHit: boolean;
      keywordHits: number;
    }> = [];
    for (const fact of relatedFacts) {
      const entry = applyDisclosure(item({
        id: `fact:${fact.id}`, kind: 'canon_fact', title: `正典 · ${fact.predicate}`, text: factText(fact, entities, project.lang),
        priority: { low: 80, normal: 86, high: 94, critical: 99 }[fact.importance],
        sourceIds: fact.sourceIds, recordIds: [fact.id],
      }));
      if (!entry) continue;
      const directHit = requestedEntityIdSet.has(fact.subjectEntityId)
        || Boolean(fact.objectEntityId && requestedEntityIdSet.has(fact.objectEntityId));
      canonFactCandidates.push({
        fact,
        entry,
        directHit,
        keywordHits: countFactKeywordHits(fact),
      });
    }
    canonFactCandidates.sort((a, b) => {
      if (b.entry.priority !== a.entry.priority) return b.entry.priority - a.entry.priority;
      if (b.directHit !== a.directHit) return Number(b.directHit) - Number(a.directHit);
      if (b.keywordHits !== a.keywordHits) return b.keywordHits - a.keywordHits;
      const aOrder = a.fact.validFrom?.order ?? -1;
      const bOrder = b.fact.validFrom?.order ?? -1;
      if (bOrder !== aOrder) return bOrder - aOrder;
      return b.fact.createdAt - a.fact.createdAt || (a.fact.id < b.fact.id ? -1 : a.fact.id > b.fact.id ? 1 : 0);
    });

    const emptyBudget = { total: request.tokenBudget, used: 0, reserveForOutput: request.reserveForOutput, bySection: {} as Record<string, number> };
    const skeletonMutable: Omit<ContextPack, 'promptPreview'> = {
      request,
      hardConstraints: fixedHardConstraints,
      pov: { entityId: request.povEntityId, name: povName, knowledge: [] },
      characters: [], events: [], relationships: [], threads: [], excerpts: [], techniques: [], currentText: [],
      budget: emptyBudget,
      budgetExceeded: false,
      dropped,
      trace,
    };
    const fixedHardUsed = estimateTokens(renderPrompt(skeletonMutable, project.lang));
    const fixedExceeded = fixedHardUsed > request.tokenBudget;
    const selectedFacts: ContextItem[] = [];
    if (!fixedExceeded) {
      const remainingAfterFixed = Math.max(0, request.tokenBudget - fixedHardUsed);
      const canonFactCap = Math.floor(remainingAfterFixed * 0.45);
      let usedFactTokens = 0;
      for (const candidate of canonFactCandidates) {
        const lineTokens = estimateTokens(`- ${candidate.entry.title}: ${candidate.entry.text}\n`);
        if (usedFactTokens + lineTokens <= canonFactCap) {
          selectedFacts.push(candidate.entry);
          usedFactTokens += lineTokens;
        } else {
          dropped.push({
            itemId: candidate.entry.id,
            title: candidate.entry.title,
            tokens: candidate.entry.tokens,
            reason: '正典事实超出预算配额，已按重要度与相关性优先保留核心正典',
          });
        }
      }
    }
    const hardConstraints: ContextItem[] = [...fixedHardConstraints, ...selectedFacts];

    const knowledgeItems = confirmedKnowledge.map(record => item({
      id: `knowledge:${record.id}`,
      kind: 'knowledge' as const,
      title: `POV ${record.knowledgeStatus}`,
      text: project.lang === 'ja'
        ? `${record.targetFactId ? `事実 ${record.targetFactId}` : `イベント ${record.targetEventId}`}；獲得時点 ${storyTimeLabel(record.acquiredAtStoryTime, project.lang)}；確信度 ${record.confidence}`
        : `${record.targetFactId ? `事实 ${record.targetFactId}` : `事件 ${record.targetEventId}`}；获得于 ${storyTimeLabel(record.acquiredAtStoryTime, project.lang)}；置信度 ${record.confidence}`,
      priority: 96,
      knownToPov: true,
      sourceIds: record.sourceIds,
      recordIds: [record.id, ...(record.targetFactId ? [record.targetFactId] : []), ...(record.targetEventId ? [record.targetEventId] : [])],
    }));

    const characterItems = relatedStates.map(state => applyDisclosure(item({
      id: `state:${state.id}`, kind: 'character_state', title: `${project.lang === 'ja' ? '人物状態' : '人物状态'} · ${entityName(entities, state.characterEntityId)}`,
      text: stateText(state, entities, project.lang), priority: state.characterEntityId === request.povEntityId ? 92 : 76,
      sourceIds: state.sourceIds, recordIds: [state.id, ...(state.eventId ? [state.eventId] : [])],
    }), state.characterEntityId === request.povEntityId)).filter((entry): entry is ContextItem => Boolean(entry));

    const eventItems = relatedEvents.map(event => applyDisclosure(item({
      id: `event:${event.id}`, kind: 'event', title: `${project.lang === 'ja' ? 'イベント' : '事件'} · ${event.title}`, text: eventText(event, entities, project.lang),
      priority: 74, sourceIds: event.sourceIds, recordIds: [event.id],
    }))).filter((entry): entry is ContextItem => Boolean(entry));

    const relationshipItems = relatedRelationships.map(relationship => applyDisclosure(item({
      id: `relationship:${relationship.id}`, kind: 'relationship',
      title: `${entityName(entities, relationship.fromEntityId)} → ${entityName(entities, relationship.toEntityId)}`,
      text: project.lang === 'ja'
        ? `${relationship.relationType}；段階：${relationship.currentStage ?? '未記録'}；状態：${relationship.currentStatus}${relationship.strength === undefined ? '' : `；強度補助値：${relationship.strength}`}`
        : `${relationship.relationType}；阶段：${relationship.currentStage ?? '未记录'}；状态：${relationship.currentStatus}${relationship.strength === undefined ? '' : `；强度辅助值：${relationship.strength}`}`,
      priority: 68, sourceIds: [], recordIds: [relationship.id],
    })))
      .filter((entry): entry is ContextItem => Boolean(entry));

    const queryNames = [...relevantIds].map(entityId => entityName(entities, entityId)).filter(name => !name.startsWith('未知实体'));
    const lowerQueryNames = queryNames.map(name => name.toLowerCase()).filter(Boolean);
    const scoreThreadPriority = (thread: PlotThread): number => {
      const hay = `${thread.title} ${thread.description}`.toLowerCase();
      let keywordHits = 0;
      for (const term of queryTerms) {
        if (hay.includes(term)) keywordHits += 1;
      }
      const entityHits = lowerQueryNames.filter(name => hay.includes(name)).length;
      const recencyBonus = Math.min(4, Math.floor((thread.lastProgressChapter ?? 0) / 10));
      return 70 + Math.min(12, keywordHits * 4) + Math.min(8, entityHits * 4) + recencyBonus;
    };
    const threadItems = relatedThreads.map(({ thread, historicalStatus }) => applyDisclosure(item({
      id: `thread:${thread.id}`, kind: 'plot_thread', title: `${thread.type} · ${thread.title}`,
      text: project.lang === 'ja'
        ? `${thread.description}；状態：${historicalStatus}；導入：${storyTimeLabel(thread.introducedAt, project.lang)}${thread.expectedPayoff && historicalStatus !== 'resolved' ? `；想定回収：${thread.expectedPayoff}` : ''}`
        : `${thread.description}；状态：${historicalStatus}；引入：${storyTimeLabel(thread.introducedAt, project.lang)}${thread.expectedPayoff && historicalStatus !== 'resolved' ? `；预期回收：${thread.expectedPayoff}` : ''}`,
      priority: scoreThreadPriority(thread), sourceIds: thread.sourceIds, recordIds: [thread.id],
    }))).filter((entry): entry is ContextItem => Boolean(entry));

    const retrievalStart = performance.now();
    const query = [request.userInstruction, scene?.events, ...queryNames].filter(Boolean).join(' ');
    const searchHits = query.trim() ? await retrievalService.searchExcerpts({
      projectId: request.projectId,
      query,
      limit: 24,
      entityIds: [...relevantIds],
      storyTime: request.storyTime,
      strictStoryTimeCutoff: Boolean(request.storyTime || request.cutoffChapterNumber !== undefined),
      cutoffChapterNumber: request.cutoffChapterNumber,
    }) : [];
    const includedSourceIds = new Set([
      ...hardConstraints, ...knowledgeItems, ...characterItems, ...eventItems, ...relationshipItems, ...threadItems,
    ].flatMap(entry => entry.sourceIds));
    const knownSourceIds = new Set([
      ...hardConstraints.filter(entry => entry.knownToPov), ...knowledgeItems,
      ...characterItems.filter(entry => entry.knownToPov), ...eventItems.filter(entry => entry.knownToPov),
      ...relationshipItems.filter(entry => entry.knownToPov), ...threadItems.filter(entry => entry.knownToPov),
    ].flatMap(entry => entry.sourceIds));
    const sourceExcerpts = (await Promise.all([...includedSourceIds].map(async sourceId => ({
      sourceId,
      excerpt: await retrievalService.getSourceExcerpt(sourceId),
    })))).filter((entry): entry is { sourceId: string; excerpt: SourceExcerpt } => Boolean(entry.excerpt));
    const excerptMap = new Map<string, SourceExcerpt>();
    const sourcedParagraphs = new Set<string>();
    for (const { sourceId, excerpt } of sourceExcerpts) {
      const known = knownSourceIds.has(sourceId);
      const contextualExcerpt: SourceExcerpt & { knownToPov: boolean } = {
        ...excerpt,
        knownToPov: request.disclosure === 'omniscient' ? true : known,
      };
      excerptMap.set(`${excerpt.documentVersionId}:${excerpt.paragraphIndex}:${excerpt.startOffset}`, contextualExcerpt);
      sourcedParagraphs.add(`${excerpt.documentVersionId}:${excerpt.paragraphIndex}`);
    }
    if (request.disclosure !== 'pov_only') {
      for (const hit of searchHits) {
        if (sourcedParagraphs.has(`${hit.documentVersionId}:${hit.paragraphIndex}`)) continue;
        const contextualExcerpt: SourceExcerpt & { knownToPov: boolean } = {
          ...hit,
          knownToPov: request.disclosure === 'omniscient',
        };
        excerptMap.set(hit.id, contextualExcerpt);
      }
    } else {
      const allowed = new Set<string>();
      const knownSources = await db.memorySources.where('id').anyOf([...knownSourceIds]).toArray();
      for (const source of knownSources) allowed.add(`${source.documentVersionId}:${source.paragraphIndex}:${source.anchor.startOffset}`);
      for (const key of [...excerptMap.keys()]) if (!allowed.has(key)) excerptMap.delete(key);
    }
    const excerpts = [...excerptMap.values()];
    trace.steps.push({ stage: 'full_text', query, hits: searchHits.length, kept: excerpts.length, ms: performance.now() - retrievalStart });
    trace.steps[0].kept = hardConstraints.length + characterItems.length + eventItems.length + relationshipItems.length + threadItems.length;

    const techniqueItems = [item({
      id: `technique:${request.taskType}`, kind: 'technique', title: `${project.lang === 'ja' ? 'タスク技法' : '任务技法'} · ${request.taskType}`,
      text: TECHNIQUES[request.taskType][project.lang], priority: 35, sourceIds: [], recordIds: [], knownToPov: true,
    })];
    const rawCurrentText = chapter ? splitParagraphs(chapter.content).map(paragraph => paragraph.text) : [];
    if (!rawCurrentText.length && chapter && request.disclosure === 'omniscient' && !request.isFlashback
      && ['draft_scene', 'continue_scene'].includes(request.taskType)) {
      const n = chapterOrderById.get(chapter.id)!;
      const prev = chapterRows.find(row => chapterOrderById.get(row.id) === n - 1);
      if (prev && n - 1 <= (request.cutoffChapterNumber ?? n) && prev.content.trim()) {
        rawCurrentText.push((project.lang === 'ja' ? '【前章の末尾】' : '【上章结尾】') + prev.content.trimEnd().slice(-450));
      }
    }
    let currentText = rawCurrentText;
    if (request.disclosure === 'pov_only') {
      const canonicalRecordIds = new Set<ID>([
        ...confirmedFacts.map(record => record.id),
        ...states.filter(record => record.status === 'confirmed').map(record => record.id),
        ...confirmedEvents.map(record => record.id),
        ...knowledge.filter(record => record.status === 'confirmed').map(record => record.id),
        ...relationships.map(record => record.id),
        ...threads.map(record => record.id),
      ]);
      const canonicalSourceIds = new Set<ID>([
        ...confirmedFacts.flatMap(record => record.sourceIds),
        ...states.filter(record => record.status === 'confirmed').flatMap(record => record.sourceIds),
        ...confirmedEvents.flatMap(record => record.sourceIds),
        ...knowledge.filter(record => record.status === 'confirmed').flatMap(record => record.sourceIds),
        ...threads.flatMap(record => record.sourceIds),
        ...allSources.filter(source => canonicalRecordIds.has(source.recordId)).map(source => source.id),
      ]);
      const hiddenQuotes = allSources
        .filter(source => canonicalSourceIds.has(source.id) && !knownSourceIds.has(source.id))
        .map(source => source.anchor.quote.trim())
        .filter(Boolean);
      currentText = rawCurrentText.filter((paragraph, paragraphIndex) => {
        const hidden = hiddenQuotes.some(quote => paragraph.includes(quote));
        if (hidden) {
          dropped.push({
            itemId: `current:privacy:${paragraphIndex}`,
            title: project.lang === 'ja' ? 'POV未認識の現在本文' : 'POV 未知的当前文本',
            tokens: estimateTokens(paragraph),
            reason: 'pov_only：段落包含未获知记忆的原文证据',
          });
        }
        return !hidden;
      });
      trace.steps.push({
        stage: 'pov_current_text',
        query: `${hiddenQuotes.length} hidden source quotes`,
        hits: rawCurrentText.length,
        kept: currentText.length,
        ms: 0,
      });
    }

    const mutable: Omit<ContextPack, 'promptPreview'> = {
      request,
      hardConstraints,
      pov: { entityId: request.povEntityId, name: povName, knowledge: [] },
      characters: [], events: [], relationships: [], threads: [], excerpts: [], techniques: [], currentText: [],
      budget: emptyBudget,
      budgetExceeded: false,
      dropped,
      trace,
    };
    if (fixedExceeded) {
      mutable.budgetExceeded = true;
      for (const candidate of canonFactCandidates) {
        dropped.push({ itemId: candidate.entry.id, title: candidate.entry.title, tokens: candidate.entry.tokens, reason: '硬约束已经超出预算，已中止可选上下文' });
      }
      for (const entry of [...knowledgeItems, ...characterItems, ...eventItems, ...relationshipItems, ...threadItems, ...techniqueItems]) {
        dropped.push({ itemId: entry.id, title: entry.title, tokens: entry.tokens, reason: '硬约束已经超出预算，已中止可选上下文' });
      }
      for (const excerpt of excerpts) dropped.push({ itemId: `excerpt:${excerpt.documentVersionId}:${excerpt.paragraphIndex}`, title: excerpt.chapterTitle, tokens: estimateTokens(excerpt.text), reason: '硬约束已经超出预算' });
      const promptPreview = renderPrompt(mutable, project.lang);
      mutable.budget.used = estimateTokens(promptPreview);
      mutable.budget.bySection = sectionBudgets(mutable, promptPreview, project.lang);
      const pack = { ...mutable, promptPreview };
      contextDebugHistory.record(pack);
      return pack;
    }

    const weights = TASK_WEIGHTS[request.taskType];
    const rules = loadRules(request.projectId);
    let surplusBudget = 0;
    const itemOverflow: Array<{ section: 'knowledge' | 'characters' | 'events' | 'relationships' | 'threads' | 'techniques'; entry: ContextItem }> = [];
    const takeItems = (
      entries: ContextItem[],
      section: 'knowledge' | 'characters' | 'events' | 'relationships' | 'threads' | 'techniques',
    ): ContextItem[] => {
      const cap = Math.max(0, Math.floor(request.tokenBudget * weights[section]));
      let used = 0;
      const kept: ContextItem[] = [];
      const ordered = [...entries].sort((left, right) => right.priority - left.priority || (left.id < right.id ? -1 : left.id > right.id ? 1 : 0));
      for (const entry of prioritize(ordered, rules)) {
        if (rules[entry.id] === 'omit') {
          dropped.push({ itemId: entry.id, title: entry.title, tokens: entry.tokens, reason: '作者长期排除' });
          continue;
        }
        if (used + entry.tokens <= cap) { kept.push(entry); used += entry.tokens; }
        else itemOverflow.push({ section, entry });
      }
      surplusBudget += Math.max(0, cap - used);
      return kept;
    };
    mutable.pov.knowledge = takeItems(knowledgeItems, 'knowledge');
    mutable.characters = takeItems(characterItems, 'characters');
    mutable.events = takeItems(eventItems, 'events');
    mutable.relationships = takeItems(relationshipItems, 'relationships');
    mutable.threads = takeItems(threadItems, 'threads');
    mutable.techniques = takeItems(techniqueItems, 'techniques');

    const excerptCap = Math.floor(request.tokenBudget * weights.excerpts);
    let excerptUsed = 0;
    const excerptOverflow: Array<{ excerpt: SourceExcerpt; tokens: number }> = [];
    for (const excerpt of prioritize(excerpts, rules)) {
      const tokens = estimateTokens(excerpt.text);
      if (rules[referenceId(excerpt)] === 'omit') {
        dropped.push({ itemId: referenceId(excerpt), title: excerpt.chapterTitle, tokens, reason: '作者长期排除' });
        continue;
      }
      if (excerptUsed + tokens <= excerptCap) { mutable.excerpts.push(excerpt); excerptUsed += tokens; }
      else excerptOverflow.push({ excerpt, tokens });
    }
    surplusBudget += Math.max(0, excerptCap - excerptUsed);

    const textCap = Math.floor(request.tokenBudget * weights.currentText);
    let textUsed = 0;
    const textOverflow: Array<{ paragraph: string; index: number; tokens: number }> = [];
    for (let idx = currentText.length - 1; idx >= 0; idx -= 1) {
      const paragraph = currentText[idx];
      const tokens = estimateTokens(paragraph);
      if (textUsed + tokens <= textCap) { mutable.currentText.unshift(paragraph); textUsed += tokens; }
      else textOverflow.push({ paragraph, index: idx, tokens });
    }
    surplusBudget += Math.max(0, textCap - textUsed);

    // 分类预算有余量时，按优先级转借给仍有相关候选的其他分类（不突破总预算上限）
    if (surplusBudget > 0) {
      const sectionTarget: Record<'knowledge' | 'characters' | 'events' | 'relationships' | 'threads' | 'techniques', ContextItem[]> = {
        knowledge: mutable.pov.knowledge,
        characters: mutable.characters,
        events: mutable.events,
        relationships: mutable.relationships,
        threads: mutable.threads,
        techniques: mutable.techniques,
      };
      itemOverflow.sort((a, b) => b.entry.priority - a.entry.priority || (a.entry.id < b.entry.id ? -1 : a.entry.id > b.entry.id ? 1 : 0));
      for (const overflow of itemOverflow) {
        if (overflow.entry.tokens <= surplusBudget) {
          sectionTarget[overflow.section].push(overflow.entry);
          surplusBudget -= overflow.entry.tokens;
        } else {
          dropped.push({ itemId: overflow.entry.id, title: overflow.entry.title, tokens: overflow.entry.tokens, reason: `${overflow.section} 分区预算不足` });
        }
      }
      for (const overflow of excerptOverflow) {
        if (overflow.tokens <= surplusBudget) {
          mutable.excerpts.push(overflow.excerpt);
          surplusBudget -= overflow.tokens;
        } else {
          dropped.push({
            itemId: `excerpt:${overflow.excerpt.documentVersionId}:${overflow.excerpt.paragraphIndex}`,
            title: overflow.excerpt.chapterTitle,
            tokens: overflow.tokens,
            reason: 'excerpts 分区预算不足',
          });
        }
      }
      for (const overflow of textOverflow) {
        if (overflow.tokens <= surplusBudget) {
          mutable.currentText.unshift(overflow.paragraph);
          surplusBudget -= overflow.tokens;
        } else {
          dropped.push({ itemId: `current:${overflow.index}`, title: '当前文本较早段落', tokens: overflow.tokens, reason: 'currentText 分区预算不足' });
        }
      }
    } else {
      for (const overflow of itemOverflow) {
        dropped.push({ itemId: overflow.entry.id, title: overflow.entry.title, tokens: overflow.entry.tokens, reason: `${overflow.section} 分区预算不足` });
      }
      for (const overflow of excerptOverflow) {
        dropped.push({
          itemId: `excerpt:${overflow.excerpt.documentVersionId}:${overflow.excerpt.paragraphIndex}`,
          title: overflow.excerpt.chapterTitle,
          tokens: overflow.tokens,
          reason: 'excerpts 分区预算不足',
        });
      }
      for (const overflow of textOverflow) {
        dropped.push({ itemId: `current:${overflow.index}`, title: '当前文本较早段落', tokens: overflow.tokens, reason: 'currentText 分区预算不足' });
      }
    }

    const removeLowest = <T>(entries: T[], describe: (entry: T) => { id: string; title: string; tokens: number }): boolean => {
      const removed = entries.pop();
      if (!removed) return false;
      const meta = describe(removed);
      dropped.push({ itemId: meta.id, title: meta.title, tokens: meta.tokens, reason: '最终完整提示词超过总预算' });
      return true;
    };
    while (estimateTokens(renderPrompt(mutable, project.lang)) > request.tokenBudget) {
      if (removeLowest(mutable.techniques, entry => ({ id: entry.id, title: entry.title, tokens: entry.tokens }))) continue;
      if (removeLowest(mutable.events, entry => ({ id: entry.id, title: entry.title, tokens: entry.tokens }))) continue;
      if (removeLowest(mutable.excerpts, entry => ({ id: `excerpt:${entry.documentVersionId}:${entry.paragraphIndex}`, title: entry.chapterTitle, tokens: estimateTokens(entry.text) }))) continue;
      if (removeLowest(mutable.relationships, entry => ({ id: entry.id, title: entry.title, tokens: entry.tokens }))) continue;
      if (removeLowest(mutable.threads, entry => ({ id: entry.id, title: entry.title, tokens: entry.tokens }))) continue;
      if (removeLowest(mutable.characters, entry => ({ id: entry.id, title: entry.title, tokens: entry.tokens }))) continue;
      if (removeLowest(mutable.pov.knowledge, entry => ({ id: entry.id, title: entry.title, tokens: entry.tokens }))) continue;
      if (mutable.currentText.length) {
        const removed = mutable.currentText.shift()!;
        dropped.push({ itemId: 'current:overflow', title: '当前文本较早段落', tokens: estimateTokens(removed), reason: '最终完整提示词超过总预算' });
        continue;
      }
      let removedFactIndex = -1;
      for (let idx = mutable.hardConstraints.length - 1; idx >= 0; idx -= 1) {
        if (mutable.hardConstraints[idx].kind === 'canon_fact') {
          removedFactIndex = idx;
          break;
        }
      }
      if (removedFactIndex >= 0) {
        const [removedFact] = mutable.hardConstraints.splice(removedFactIndex, 1);
        dropped.push({ itemId: removedFact.id, title: removedFact.title, tokens: removedFact.tokens, reason: '最终完整提示词超过总预算' });
        continue;
      }
      mutable.budgetExceeded = true;
      break;
    }
    const promptPreview = renderPrompt(mutable, project.lang);
    mutable.budget.used = estimateTokens(promptPreview);
    mutable.budget.bySection = sectionBudgets(mutable, promptPreview, project.lang);
    const pack = { ...mutable, promptPreview };
    contextDebugHistory.record(pack);
    return pack;
  }
}

export const contextBuilder = new ContextBuilder();

