import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildManualProposalPayload,
  createDefaultManualForm,
  formatProposalSummary,
  formatVersionOptionLabel,
} from '../src/utils/memory-form.ts';

test('buildManualProposalPayload produces valid structures for all 6 record types', () => {
  const base = createDefaultManualForm('canon_fact');

  const fact = buildManualProposalPayload('canon_fact', {
    ...base,
    subjectEntityId: 'char_1',
    predicate: '持有',
    objectValue: '银钥匙',
    importance: 'high',
    notes: '第一卷取得',
  });
  assert.deepEqual(fact, {
    subjectEntityId: 'char_1',
    predicate: '持有',
    objectValue: '银钥匙',
    importance: 'high',
    notes: '第一卷取得',
  });

  const event = buildManualProposalPayload('story_event', {
    ...base,
    title: '夜探钟楼',
    summary: '主角发现密门',
    timelineId: 'main',
    storyOrder: 12.8,
    participantEntityIds: ['char_1', 'char_2'],
    locationEntityId: 'loc_1',
  });
  assert.deepEqual(event, {
    title: '夜探钟楼',
    summary: '主角发现密门',
    storyTime: { timelineId: 'main', order: 12 },
    participantEntityIds: ['char_1', 'char_2'],
    locationEntityId: 'loc_1',
  });

  const state = buildManualProposalPayload('character_state', {
    ...base,
    characterEntityId: 'char_1',
    storyOrder: 3,
    physicalCondition: '轻伤',
    goalsText: '逃出钟楼，找到同伴',
    inventoryEntityIds: ['item_1'],
  });
  assert.deepEqual(state, {
    characterEntityId: 'char_1',
    storyTime: { timelineId: 'main', order: 3 },
    physicalCondition: '轻伤',
    currentGoals: ['逃出钟楼', '找到同伴'],
    inventoryEntityIds: ['item_1'],
  });

  const knowledge = buildManualProposalPayload('character_knowledge', {
    ...base,
    characterEntityId: 'char_1',
    targetFactId: 'fact_1',
    knowledgeStatus: 'believed',
    confidence: 0.8,
    storyOrder: 5,
  });
  assert.deepEqual(knowledge, {
    characterEntityId: 'char_1',
    targetFactId: 'fact_1',
    knowledgeStatus: 'believed',
    acquiredAtStoryTime: { timelineId: 'main', order: 5 },
    learnedFromEntityIds: [],
    confidence: 0.8,
  });

  const relation = buildManualProposalPayload('relationship', {
    ...base,
    fromEntityId: 'char_1',
    toEntityId: 'char_2',
    relationType: '搭档',
    currentStage: '信任',
    strength: '80',
    currentStatus: 'active',
  });
  assert.deepEqual(relation, {
    fromEntityId: 'char_1',
    toEntityId: 'char_2',
    relationType: '搭档',
    currentStage: '信任',
    strength: 80,
    currentStatus: 'active',
  });

  const thread = buildManualProposalPayload('plot_thread', {
    ...base,
    threadType: 'mystery',
    title: '怀表裂纹',
    description: '指针总停在三点',
    storyOrder: 2,
    threadStatus: 'developing',
    expectedPayoff: '第三卷揭晓',
  });
  assert.deepEqual(thread, {
    type: 'mystery',
    title: '怀表裂纹',
    description: '指针总停在三点',
    introducedAt: { timelineId: 'main', order: 2 },
    status: 'developing',
    expectedPayoff: '第三卷揭晓',
    payoffSourceIds: [],
  });
});

test('formatProposalSummary resolves entity IDs and formatVersionOptionLabel prioritizes chapter info', () => {
  const names = new Map([
    ['c1', '林雾'],
    ['c2', '白夜'],
  ]);
  assert.equal(
    formatProposalSummary({
      proposedRecordType: 'relationship',
      proposedPayload: { fromEntityId: 'c1', toEntityId: 'c2', relationType: '宿敌', currentStage: '敌对' },
    }, names),
    '林雾 → 白夜：宿敌（敌对）',
  );
  assert.equal(
    formatProposalSummary({
      proposedRecordType: 'canon_fact',
      proposedPayload: { subjectEntityId: 'c1', predicate: '能力', objectValue: '影跃' },
    }, names),
    '林雾 · 能力 = 影跃',
  );

  const chapterNumbers = new Map([['ch-1', { number: 2, title: '雨夜归途' }]]);
  assert.equal(
    formatVersionOptionLabel({ chapterId: 'ch-1', chapterTitle: '旧标题', revision: 4, reason: 'manual_snapshot' }, chapterNumbers, true),
    '第2章 雨夜归途 · r4 · 手动快照',
  );
  assert.equal(
    formatVersionOptionLabel({ chapterId: 'ch-deleted', chapterTitle: '已删章节', revision: 1, reason: 'restore' }, chapterNumbers),
    '已删章节 · r1',
  );
});
