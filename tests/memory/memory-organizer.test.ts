import { describe, expect, it } from 'vitest';
import type {
  CanonFact,
  CharacterKnowledge,
  CharacterState,
  MemorySource,
  PlotThread,
  Relationship,
  RelationshipEvent,
  StoryEntity,
  StoryEvent,
} from '../../src/v2-types';
import {
  buildChronologyContext,
  groupEntitiesByCategory,
  groupEventsByVolume,
  groupFactsByEntity,
  groupKnowledgeByCharacter,
  groupPlotThreadsByStatus,
  groupRelationshipsByPair,
  groupStatesByCharacter,
  searchMemorySnapshot,
  selectEffectiveRelationships,
  type MemoryOrganizeSnapshot,
} from '../../src/utils/memory-organizer';

function makeSource(id: string, recordType: string, recordId: string, chapterId: string, paragraphIndex = 0, quote = '原文片段'): MemorySource {
  return {
    id,
    projectId: 'p1',
    anchor: {
      documentVersionId: `v-${chapterId}`,
      chapterId,
      paragraphIndex,
      startOffset: 0,
      endOffset: quote.length,
      quote,
      quoteHash: '0'.repeat(64),
    },
    documentVersionId: `v-${chapterId}`,
    chapterId,
    paragraphIndex,
    recordType,
    recordId,
    createdAt: 1,
    updatedAt: 1,
  };
}

describe('memory organizer utilities', () => {
  const volumes = [
    { id: 'vol1', number: 1, title: '入学篇' },
    { id: 'vol2', number: 2, title: '学园祭篇' },
  ];
  const chapters = [
    { id: 'c1', volumeId: 'vol1', number: 1, title: '第一话' },
    { id: 'c5', volumeId: 'vol1', number: 5, title: '第五话' },
    { id: 'c12', volumeId: 'vol2', number: 12, title: '第十二话' },
    { id: 'c20', volumeId: 'vol2', number: 20, title: '第二十话' },
  ];

  const entities: StoryEntity[] = [
    { id: 'e-yuma', projectId: 'p1', type: 'character', canonicalName: '神崎悠真', aliases: ['悠真'], createdAt: 1, updatedAt: 1 },
    { id: 'e-maho', projectId: 'p1', type: 'character', canonicalName: '高濑真帆', aliases: ['真帆'], createdAt: 1, updatedAt: 1 },
    { id: 'e-clip', projectId: 'p1', type: 'item', canonicalName: '水色玻璃发夹', aliases: ['玻璃发夹'], createdAt: 1, updatedAt: 1 },
    { id: 'e-club', projectId: 'p1', type: 'location', canonicalName: '文芸部室', aliases: ['部室'], createdAt: 1, updatedAt: 1 },
  ];

  const facts: CanonFact[] = [
    {
      id: 'f2', projectId: 'p1', subjectEntityId: 'e-yuma', predicate: '持有物品', objectValue: '水色玻璃发夹',
      objectEntityId: 'e-clip', status: 'confirmed', importance: 'high',
      validFrom: { timelineId: 'main', order: 12, label: '第12话' }, sourceIds: ['s-f2'], createdAt: 20, updatedAt: 20,
    },
    {
      id: 'f1', projectId: 'p1', subjectEntityId: 'e-yuma', predicate: '逆行前年龄', objectValue: '29岁',
      status: 'confirmed', importance: 'critical',
      validFrom: { timelineId: 'main', order: 1, label: '第1话' }, sourceIds: ['s-f1'], createdAt: 10, updatedAt: 10,
    },
  ];

  const events: StoryEvent[] = [
    {
      id: 'ev2', projectId: 'p1', title: '模拟店约定', summary: '学园祭第一天约定轮班',
      storyTime: { timelineId: 'main', order: 12, label: '第12话' }, timelineId: 'main', storyOrder: 12,
      participantEntityIds: ['e-yuma', 'e-maho'], status: 'confirmed', sourceIds: ['s-ev2'], createdAt: 2, updatedAt: 2,
    },
    {
      id: 'ev1', projectId: 'p1', title: '部室初遇', summary: '在文芸部室整理书籍',
      storyTime: { timelineId: 'main', order: 5, label: '第5话' }, timelineId: 'main', storyOrder: 5,
      participantEntityIds: ['e-yuma'], locationEntityId: 'e-club', status: 'confirmed', sourceIds: ['s-ev1'], createdAt: 1, updatedAt: 1,
    },
  ];

  const states: CharacterState[] = [
    {
      id: 'st-later', projectId: 'p1', characterEntityId: 'e-yuma',
      storyTime: { timelineId: 'main', order: 20, label: '第20话' }, timelineId: 'main', storyOrder: 20,
      emotionalCondition: '坚定做出选择', currentGoals: ['给出答复'], inventoryEntityIds: [],
      status: 'confirmed', sourceIds: ['s-st2'], createdAt: 20, updatedAt: 20,
    },
    {
      id: 'st-early', projectId: 'p1', characterEntityId: 'e-yuma',
      storyTime: { timelineId: 'main', order: 1, label: '第1话' }, timelineId: 'main', storyOrder: 1,
      emotionalCondition: '重生后迷茫冷静', currentGoals: ['平稳度过大学'], inventoryEntityIds: [],
      status: 'confirmed', sourceIds: ['s-st1'], createdAt: 10, updatedAt: 10,
    },
  ];

  const knowledge: CharacterKnowledge[] = [
    {
      id: 'kn1', projectId: 'p1', characterEntityId: 'e-yuma', targetFactId: 'f1',
      knowledgeStatus: 'confirmed', acquiredAtStoryTime: { timelineId: 'main', order: 1 },
      learnedFromEntityIds: [], sourceIds: [], confidence: 1, status: 'confirmed', createdAt: 1, updatedAt: 1,
    },
  ];

  const relationships: Relationship[] = [
    { id: 'r-ym-1', projectId: 'p1', fromEntityId: 'e-yuma', toEntityId: 'e-maho', relationType: '同学', currentStage: '刚重逢保持距离', strength: 40, currentStatus: 'active', createdAt: 10, updatedAt: 10 },
    { id: 'r-ym-2', projectId: 'p1', fromEntityId: 'e-yuma', toEntityId: 'e-maho', relationType: '好友', currentStage: '轻松闲聊的大学同伴', strength: 65, currentStatus: 'active', createdAt: 20, updatedAt: 20 },
    { id: 'r-my-1', projectId: 'p1', fromEntityId: 'e-maho', toEntityId: 'e-yuma', relationType: '在意', currentStage: '主动约电影', strength: 75, currentStatus: 'active', createdAt: 30, updatedAt: 30 },
  ];

  const relationshipEvents: RelationshipEvent[] = [];

  const threads: PlotThread[] = [
    {
      id: 'th-open', projectId: 'p1', type: 'promise', title: '1月2日拉面之约', description: '约定考完去吃拉面',
      introducedAt: { timelineId: 'main', order: 5, label: '第5话' }, status: 'open',
      payoffSourceIds: [], sourceIds: ['s-th1'], createdAt: 10, updatedAt: 10,
    },
    {
      id: 'th-res', projectId: 'p1', type: 'foreshadowing', title: '水色玻璃发夹', description: '学园祭赠礼伏笔',
      introducedAt: { timelineId: 'main', order: 1, label: '第1话' },
      payoffAt: { timelineId: 'main', order: 20, label: '第20话·佩戴赴约' },
      status: 'resolved', payoffSourceIds: ['s-th2-pay'], sourceIds: ['s-th2'], createdAt: 5, updatedAt: 20,
    },
  ];

  const sources: MemorySource[] = [
    makeSource('s-f1', 'canon_fact', 'f1', 'c1'),
    makeSource('s-f2', 'canon_fact', 'f2', 'c12'),
    makeSource('s-ev1', 'story_event', 'ev1', 'c5'),
    makeSource('s-ev2', 'story_event', 'ev2', 'c12'),
    makeSource('s-st1', 'character_state', 'st-early', 'c1'),
    makeSource('s-st2', 'character_state', 'st-later', 'c20'),
    makeSource('s-rym1', 'relationship', 'r-ym-1', 'c1'),
    makeSource('s-rym2', 'relationship', 'r-ym-2', 'c12'),
    makeSource('s-rmy1', 'relationship', 'r-my-1', 'c20'),
    makeSource('s-th1', 'plot_thread', 'th-open', 'c5'),
    makeSource('s-th2', 'plot_thread', 'th-res', 'c1'),
    makeSource('s-th2-pay', 'plot_thread', 'th-res:payoff', 'c20'),
  ];

  const snapshot: MemoryOrganizeSnapshot = {
    entities, facts, events, states, knowledge, relationships, relationshipEvents, threads, sources,
  };
  const ctx = buildChronologyContext(chapters, volumes, sources, '话');
  const entitiesById = new Map(entities.map(e => [e.id, e]));

  it('organizes entities, facts, events, states, knowledge, relationships, and plot threads by category and chronology', () => {
    const entityCats = groupEntitiesByCategory(snapshot, ctx);
    expect(entityCats.map(g => g.type)).toEqual(['character', 'location', 'item']);
    expect(entityCats[0].items[0].firstChapterNumber).toBe(1);

    const factGroups = groupFactsByEntity(facts, entitiesById, ctx);
    expect(factGroups).toHaveLength(1);
    expect(factGroups[0].items.map(i => i.fact.id)).toEqual(['f1', 'f2']);

    const eventGroups = groupEventsByVolume(events, ctx, '卷');
    expect(eventGroups.map(g => g.volumeId)).toEqual(['vol1', 'vol2']);
    expect(eventGroups[0].items[0].chronology.chapterBadge).toBe('第5话');

    const stateGroups = groupStatesByCharacter(states, entitiesById, ctx);
    expect(stateGroups[0].items.map(i => i.state.id)).toEqual(['st-early', 'st-later']);
    expect(stateGroups[0].latest?.state.id).toBe('st-later');

    const knowledgeGroups = groupKnowledgeByCharacter(
      knowledge,
      entitiesById,
      new Map(facts.map(f => [f.id, f])),
      new Map(events.map(e => [e.id, e])),
      ctx,
    );
    expect(knowledgeGroups[0].items[0].targetSummary).toContain('神崎悠真 · 逆行前年龄 = 29岁');

    const pairGroups = groupRelationshipsByPair(relationships, relationshipEvents, entitiesById, ctx);
    expect(pairGroups).toHaveLength(1);
    expect(pairGroups[0].duplicateDirectionCount).toBe(1);
    expect(pairGroups[0].timeline.map(n => n.relationshipId)).toEqual(['r-ym-1', 'r-ym-2', 'r-my-1']);
    expect(pairGroups[0].latestByDirection.find(d => d.fromEntityId === 'e-yuma')?.stage).toBe('轻松闲聊的大学同伴');

    const threadGroups = groupPlotThreadsByStatus(threads, ctx);
    expect(threadGroups.stats).toEqual({ total: 2, active: 1, open: 1, developing: 0, resolved: 1, abandoned: 0 });
    expect(threadGroups.resolved[0].payoffChronology?.timeLabel).toBe('第20话·佩戴赴约');
  });

  it('deduplicates same-direction scatter relationships and enforces cutoffChapterNumber in context selection', () => {
    const chapterOrderById = new Map(chapters.map(c => [c.id, c.number]));
    const fullDecisions = selectEffectiveRelationships(relationships, [], sources, chapterOrderById);
    const keptFull = fullDecisions.filter(d => !d.dropped).map(d => d.relationship.id);
    expect(keptFull.sort()).toEqual(['r-my-1', 'r-ym-2']);
    expect(fullDecisions.find(d => d.relationship.id === 'r-ym-1')?.dropped).toBe(true);

    const cutoffDecisions = selectEffectiveRelationships(relationships, [], sources, chapterOrderById, undefined, 10);
    const keptAtCh10 = cutoffDecisions.filter(d => !d.dropped).map(d => d.relationship.id);
    expect(keptAtCh10).toEqual(['r-ym-1']);
    expect(cutoffDecisions.find(d => d.relationship.id === 'r-my-1')?.dropped).toBe(true);
  });

  it('supports multi-term alias search and strict entity filtering across all memory types', () => {
    const aliasSearch = searchMemorySnapshot(snapshot, '真帆 电影', { ctx });
    expect(aliasSearch.relationships.map(r => r.id)).toEqual(['r-my-1']);

    const entitySearch = searchMemorySnapshot(snapshot, '', { entityId: 'e-clip', ctx });
    expect(entitySearch.entities.map(e => e.id)).toEqual(['e-clip']);
    expect(entitySearch.facts.map(f => f.fact.id)).toEqual(['f2']);
    expect(entitySearch.states).toHaveLength(0);
  });

  it('normalizes date-encoded and inflated storyTime orders back to source chapter chronology without breaking valid flashbacks', () => {
    const chList = [
      { id: 'c15', volumeId: 'vol1', number: 15, title: '第15章' },
      { id: 'c30', volumeId: 'vol2', number: 30, title: '第30章' },
      { id: 'c50', volumeId: 'vol2', number: 50, title: '第50章' },
      { id: 'c52', volumeId: 'vol2', number: 52, title: '第52章' },
      { id: 'c58', volumeId: 'vol2', number: 58, title: '第58章' },
    ];
    const messyStates: CharacterState[] = [
      {
        id: 'st-ch52', projectId: 'p1', characterEntityId: 'e-yuma',
        storyTime: { timelineId: 'main', order: 52, label: '八月三十日夕方' }, timelineId: 'main', storyOrder: 52,
        emotionalCondition: '第52章最新心情', currentGoals: ['解决感情'], inventoryEntityIds: [],
        status: 'confirmed', sourceIds: ['ms-52'], createdAt: 50, updatedAt: 50,
      },
      {
        id: 'st-ch15', projectId: 'p1', characterEntityId: 'e-yuma',
        storyTime: { timelineId: 'main', order: 201607, label: '七月下旬・莉子との会話中' }, timelineId: 'main', storyOrder: 201607,
        emotionalCondition: '第15章对话', currentGoals: [], inventoryEntityIds: [],
        status: 'confirmed', sourceIds: ['ms-15'], createdAt: 10, updatedAt: 10,
      },
      {
        id: 'st-ch50-farewell', projectId: 'p1', characterEntityId: 'e-yuma',
        storyTime: { timelineId: 'main', order: 201708, label: '2017年8月・莉子との別れ後' }, timelineId: 'main', storyOrder: 201708,
        emotionalCondition: '第50章分别后', currentGoals: [], inventoryEntityIds: [],
        status: 'confirmed', sourceIds: ['ms-50-p20'], createdAt: 30, updatedAt: 30,
      },
      {
        id: 'st-ch50-lunch', projectId: 'p1', characterEntityId: 'e-yuma',
        storyTime: { timelineId: 'main', order: 201708, label: '2017年8月・莉子との昼食中' }, timelineId: 'main', storyOrder: 201708,
        emotionalCondition: '第50章午餐', currentGoals: [], inventoryEntityIds: [],
        status: 'confirmed', sourceIds: ['ms-50-p5'], createdAt: 31, updatedAt: 31,
      },
      {
        id: 'st-ch30', projectId: 'p1', characterEntityId: 'e-yuma',
        storyTime: { timelineId: 'main', order: 20170101, label: '2017年1月1日午後・初詣中' }, timelineId: 'main', storyOrder: 20170101,
        emotionalCondition: '第30章初诣', currentGoals: [], inventoryEntityIds: [],
        status: 'confirmed', sourceIds: ['ms-30'], createdAt: 20, updatedAt: 20,
      },
      // 合法回忆：第 58 章中回忆第 25 章、以及正篇前的过去（order <= sourceChapterNumber），应保留原 order
      {
        id: 'st-ch58-flashback-25', projectId: 'p1', characterEntityId: 'e-yuma',
        storyTime: { timelineId: 'main', order: 25, label: '第25章回忆' }, timelineId: 'main', storyOrder: 25,
        emotionalCondition: '回忆第25章', currentGoals: [], inventoryEntityIds: [],
        status: 'confirmed', sourceIds: ['ms-58-fb1'], createdAt: 60, updatedAt: 60,
      },
      {
        id: 'st-ch30-prequel', projectId: 'p1', characterEntityId: 'e-yuma',
        storyTime: { timelineId: 'main', order: -2, label: '逆行前回忆' }, timelineId: 'main', storyOrder: -2,
        emotionalCondition: '正篇前', currentGoals: [], inventoryEntityIds: [],
        status: 'confirmed', sourceIds: ['ms-30-pre'], createdAt: 25, updatedAt: 25,
      },
      // 非 main 时间线不应覆盖 main 成为最新状态，且排在 main 之前
      {
        id: 'st-branch-flashback', projectId: 'p1', characterEntityId: 'e-yuma',
        storyTime: { timelineId: 'flashback', order: 99, label: '三年前雨夜' }, timelineId: 'flashback', storyOrder: 99,
        emotionalCondition: '支线时间线', currentGoals: [], inventoryEntityIds: [],
        status: 'confirmed', sourceIds: ['ms-58-fb2'], createdAt: 70, updatedAt: 70,
      },
    ];
    const messySources: MemorySource[] = [
      makeSource('ms-15', 'character_state', 'st-ch15', 'c15', 3),
      makeSource('ms-30', 'character_state', 'st-ch30', 'c30', 4),
      makeSource('ms-30-pre', 'character_state', 'st-ch30-prequel', 'c30', 1),
      makeSource('ms-50-p5', 'character_state', 'st-ch50-lunch', 'c50', 5),
      makeSource('ms-50-p20', 'character_state', 'st-ch50-farewell', 'c50', 20),
      makeSource('ms-52', 'character_state', 'st-ch52', 'c52', 2),
      makeSource('ms-58-fb1', 'character_state', 'st-ch58-flashback-25', 'c58', 2),
      makeSource('ms-58-fb2', 'character_state', 'st-ch58-flashback-25', 'c58', 8),
    ];
    // 修正 ms-58-fb2 指向 st-branch-flashback
    messySources[7].recordId = 'st-branch-flashback';

    const messyCtx = buildChronologyContext(chList, volumes, messySources, '章');
    const stateGroups = groupStatesByCharacter(messyStates, entitiesById, messyCtx);
    expect(stateGroups).toHaveLength(1);
    expect(stateGroups[0].items.map(i => i.state.id)).toEqual([
      'st-branch-flashback',
      'st-ch30-prequel',
      'st-ch15',
      'st-ch58-flashback-25',
      'st-ch30',
      'st-ch50-lunch',
      'st-ch50-farewell',
      'st-ch52',
    ]);
    expect(stateGroups[0].latest?.state.id).toBe('st-ch52');
    expect(stateGroups[0].items.find(i => i.state.id === 'st-ch30')?.chronology.orderNormalized).toBe(true);
    expect(stateGroups[0].items.find(i => i.state.id === 'st-ch58-flashback-25')?.chronology.orderNormalized).toBeUndefined();
    expect(stateGroups[0].items.find(i => i.state.id === 'st-ch30-prequel')?.chronology.orderNormalized).toBeUndefined();
  });

  it('derives RelationshipEvent chronology from event own sourceIds instead of parent relationship sources', () => {
    const rels: Relationship[] = [
      { id: 'r-ym', projectId: 'p1', fromEntityId: 'e-yuma', toEntityId: 'e-maho', relationType: '同伴', currentStage: '恋人', currentStatus: 'active', createdAt: 1, updatedAt: 2 },
    ];
    const relEvents: RelationshipEvent[] = [
      {
        id: 'rel-ev-20', projectId: 'p1', relationshipId: 'r-ym',
        storyTime: { timelineId: 'main', order: 20, label: '第20话' }, timelineId: 'main', storyOrder: 20,
        afterState: { currentStage: '恋人', currentStatus: 'active' }, sourceIds: ['s-rel-ev-20'], createdAt: 2, updatedAt: 2,
      },
    ];
    const relSources: MemorySource[] = [
      makeSource('s-rel-parent', 'relationship', 'r-ym', 'c1', 0),
      makeSource('s-rel-ev-20', 'relationship', 'r-ym', 'c20', 3),
    ];
    const relCtx = buildChronologyContext(chapters, volumes, relSources, '话');
    const groups = groupRelationshipsByPair(rels, relEvents, entitiesById, relCtx);
    expect(groups).toHaveLength(1);
    expect(groups[0].timeline[0].chronology.chapterBadge).toBe('第20话');
  });
});
