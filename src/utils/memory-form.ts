import type {
  DocumentVersion,
  KnowledgeStatus,
  MemoryProposal,
  PlotThreadType,
  ProposedRecordType,
  VersionReason,
} from '../v2-types';

export const RECORD_TYPE_LABELS: Record<ProposedRecordType, string> = {
  canon_fact: '正典事实',
  story_event: '事件',
  character_state: '人物状态',
  character_knowledge: '角色认知',
  relationship: '关系',
  plot_thread: '伏笔',
};

const VERSION_REASON_LABELS: Record<VersionReason, string> = {
  manual_snapshot: '手动快照',
  auto_checkpoint: '自动检查点',
  before_ai_rewrite: 'AI 改写前',
  accepted_ai_draft: '接受 AI 正文',
  restore: '恢复版本',
  import: '导入',
};

export interface ManualFormState {
  subjectEntityId: string;
  predicate: string;
  objectValue: string;
  objectEntityId: string;
  importance: 'low' | 'normal' | 'high' | 'critical';
  notes: string;
  title: string;
  summary: string;
  timelineId: string;
  storyOrder: number;
  storyLabel: string;
  participantEntityIds: string[];
  locationEntityId: string;
  characterEntityId: string;
  physicalCondition: string;
  emotionalCondition: string;
  goalsText: string;
  inventoryEntityIds: string[];
  targetFactId: string;
  targetEventId: string;
  knowledgeStatus: KnowledgeStatus;
  confidence: number;
  learnedFromEntityIds: string[];
  fromEntityId: string;
  toEntityId: string;
  relationType: string;
  currentStage: string;
  strength: string;
  currentStatus: 'active' | 'ended' | 'unknown';
  threadType: PlotThreadType;
  description: string;
  threadStatus: 'open' | 'developing' | 'resolved' | 'abandoned';
  expectedPayoff: string;
}

export function createDefaultManualForm(_type: ProposedRecordType = 'canon_fact'): ManualFormState {
  return {
    subjectEntityId: '',
    predicate: '',
    objectValue: '',
    objectEntityId: '',
    importance: 'normal',
    notes: '',
    title: '',
    summary: '',
    timelineId: 'main',
    storyOrder: 0,
    storyLabel: '',
    participantEntityIds: [],
    locationEntityId: '',
    characterEntityId: '',
    physicalCondition: '',
    emotionalCondition: '',
    goalsText: '',
    inventoryEntityIds: [],
    targetFactId: '',
    targetEventId: '',
    knowledgeStatus: 'confirmed',
    confidence: 1,
    learnedFromEntityIds: [],
    fromEntityId: '',
    toEntityId: '',
    relationType: '',
    currentStage: '',
    strength: '',
    currentStatus: 'active',
    threadType: 'foreshadowing',
    description: '',
    threadStatus: 'open',
    expectedPayoff: '',
  };
}

function buildStoryTime(form: ManualFormState) {
  const label = form.storyLabel.trim();
  return {
    timelineId: form.timelineId.trim() || 'main',
    order: Math.trunc(Number(form.storyOrder) || 0),
    ...(label ? { label } : {}),
  };
}

export function buildManualProposalPayload(
  type: ProposedRecordType,
  form: ManualFormState,
): Record<string, unknown> {
  if (type === 'canon_fact') {
    const objectEntityId = form.objectEntityId.trim();
    const notes = form.notes.trim();
    return {
      subjectEntityId: form.subjectEntityId.trim(),
      predicate: form.predicate.trim(),
      objectValue: form.objectValue.trim(),
      ...(objectEntityId ? { objectEntityId } : {}),
      importance: form.importance,
      ...(notes ? { notes } : {}),
    };
  }
  if (type === 'story_event') {
    const locationEntityId = form.locationEntityId.trim();
    return {
      title: form.title.trim(),
      summary: form.summary.trim(),
      storyTime: buildStoryTime(form),
      participantEntityIds: form.participantEntityIds.filter(Boolean),
      ...(locationEntityId ? { locationEntityId } : {}),
    };
  }
  if (type === 'character_state') {
    const locationEntityId = form.locationEntityId.trim();
    const physical = form.physicalCondition.trim();
    const emotional = form.emotionalCondition.trim();
    const currentGoals = form.goalsText
      .split(/[，,、\n]/)
      .map(item => item.trim())
      .filter(Boolean);
    return {
      characterEntityId: form.characterEntityId.trim(),
      storyTime: buildStoryTime(form),
      ...(locationEntityId ? { locationEntityId } : {}),
      ...(physical ? { physicalCondition: physical } : {}),
      ...(emotional ? { emotionalCondition: emotional } : {}),
      currentGoals,
      inventoryEntityIds: form.inventoryEntityIds.filter(Boolean),
    };
  }
  if (type === 'character_knowledge') {
    const targetFactId = form.targetFactId.trim();
    const targetEventId = form.targetEventId.trim();
    const confidence = Math.max(0, Math.min(1, Number.isFinite(form.confidence) ? form.confidence : 1));
    return {
      characterEntityId: form.characterEntityId.trim(),
      ...(targetFactId ? { targetFactId } : {}),
      ...(targetEventId ? { targetEventId } : {}),
      knowledgeStatus: form.knowledgeStatus,
      acquiredAtStoryTime: buildStoryTime(form),
      learnedFromEntityIds: form.learnedFromEntityIds.filter(Boolean),
      confidence,
    };
  }
  if (type === 'relationship') {
    const currentStage = form.currentStage.trim();
    const parsedStrength = form.strength.trim() ? Number(form.strength.trim()) : undefined;
    return {
      fromEntityId: form.fromEntityId.trim(),
      toEntityId: form.toEntityId.trim(),
      relationType: form.relationType.trim(),
      ...(currentStage ? { currentStage } : {}),
      ...(parsedStrength !== undefined && Number.isFinite(parsedStrength) ? { strength: parsedStrength } : {}),
      currentStatus: form.currentStatus,
    };
  }
  const expectedPayoff = form.expectedPayoff.trim();
  return {
    type: form.threadType,
    title: form.title.trim(),
    description: form.description.trim(),
    introducedAt: buildStoryTime(form),
    status: form.threadStatus,
    ...(expectedPayoff ? { expectedPayoff } : {}),
    payoffSourceIds: [],
  };
}

function entityLabel(names: Map<string, string>, id: unknown): string {
  return typeof id === 'string' && id ? (names.get(id) ?? id) : '未指定';
}

function timeLabel(value: unknown): string {
  if (!value || typeof value !== 'object') return '未指定时刻';
  const time = value as { timelineId?: string; order?: number; label?: string };
  if (time.label) return time.label;
  return `${time.timelineId ?? 'main'}:${time.order ?? 0}`;
}

export function formatProposalSummary(
  proposal: Pick<MemoryProposal, 'proposedRecordType' | 'proposedPayload'>,
  entityNames: Map<string, string>,
): string {
  const payload = (proposal.proposedPayload && typeof proposal.proposedPayload === 'object'
    ? proposal.proposedPayload
    : {}) as Record<string, unknown>;

  switch (proposal.proposedRecordType) {
    case 'canon_fact': {
      const subject = entityLabel(entityNames, payload.subjectEntityId);
      const predicate = String(payload.predicate ?? '属性');
      const object = payload.objectEntityId
        ? entityLabel(entityNames, payload.objectEntityId)
        : String(payload.objectValue ?? '');
      return `${subject} · ${predicate} = ${object || '（空）'}`;
    }
    case 'story_event': {
      const participants = Array.isArray(payload.participantEntityIds)
        ? payload.participantEntityIds.map(id => entityLabel(entityNames, id)).join('、')
        : '';
      const location = payload.locationEntityId ? ` · 地点：${entityLabel(entityNames, payload.locationEntityId)}` : '';
      return `${String(payload.title ?? '未命名事件')}（${timeLabel(payload.storyTime)}）${participants ? ` · 参与：${participants}` : ''}${location}${payload.summary ? ` — ${String(payload.summary)}` : ''}`;
    }
    case 'character_state': {
      const who = entityLabel(entityNames, payload.characterEntityId);
      const details = [
        payload.locationEntityId ? `地点：${entityLabel(entityNames, payload.locationEntityId)}` : '',
        payload.physicalCondition ? `身体：${String(payload.physicalCondition)}` : '',
        payload.emotionalCondition ? `情绪：${String(payload.emotionalCondition)}` : '',
        Array.isArray(payload.currentGoals) && payload.currentGoals.length ? `目标：${payload.currentGoals.join('、')}` : '',
      ].filter(Boolean).join('；');
      return `${who} @ ${timeLabel(payload.storyTime)}${details ? ` · ${details}` : ''}`;
    }
    case 'character_knowledge': {
      const who = entityLabel(entityNames, payload.characterEntityId);
      const target = payload.targetFactId
        ? `事实 ${String(payload.targetFactId)}`
        : payload.targetEventId
          ? `事件 ${String(payload.targetEventId)}`
          : '未指定目标';
      const status = String(payload.knowledgeStatus ?? 'unknown');
      return `${who} 对「${target}」的认知：${status}（${timeLabel(payload.acquiredAtStoryTime)}）`;
    }
    case 'relationship': {
      const from = entityLabel(entityNames, payload.fromEntityId);
      const to = entityLabel(entityNames, payload.toEntityId);
      const stage = payload.currentStage ? `（${String(payload.currentStage)}）` : '';
      return `${from} → ${to}：${String(payload.relationType ?? '关系')}${stage}`;
    }
    case 'plot_thread': {
      const title = String(payload.title ?? '未命名伏笔');
      const status = String(payload.status ?? 'open');
      const desc = payload.description ? ` — ${String(payload.description)}` : '';
      return `${title} [${status}]（${timeLabel(payload.introducedAt)}）${desc}`;
    }
  }
}

export function formatVersionOptionLabel(
  version: Pick<DocumentVersion, 'chapterId' | 'chapterTitle' | 'revision' | 'reason'>,
  chapterNumbers?: Map<string, { number: number; title: string }>,
  includeReason = false,
): string {
  const chapter = chapterNumbers?.get(version.chapterId);
  const head = chapter
    ? `第${chapter.number}章 ${chapter.title || '未命名章节'}`
    : version.chapterTitle
      ? version.chapterTitle
      : version.chapterId;
  const base = `${head} · r${version.revision}`;
  return includeReason ? `${base} · ${VERSION_REASON_LABELS[version.reason] ?? version.reason}` : base;
}
