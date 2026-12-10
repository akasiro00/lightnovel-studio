import { beforeEach, describe, expect, it } from 'vitest';
import { db } from '../../src/database/db';
import { contextBuilder } from '../../src/services/context-builder';
import { retrievalService } from '../../src/services/retrieval-service';
import { anchorFor, chapter, entity, project, resetDatabase, version } from '../memory/fixtures';

describe('context builder linkage of character inventory and current location', () => {
  beforeEach(async () => {
    await resetDatabase();
    retrievalService.invalidateProject('project-a');
    retrievalService.invalidateProject('project-b');
  });

  it('adds latest state locationEntityId and inventoryEntityIds into relevantIds for facts, events, and excerpts', async () => {
    const v1 = await version('古老的赤红魔剑只有在满月之夜才会发出共鸣。\n白雾酒馆的地下室曾封印过初代魔王的残魂。', 'project-a', 'ch-1', 'v-1');
    await db.projects.put(project('project-a', 'zh'));
    await db.chapters.put({ ...chapter('project-a', 'ch-1', v1.content), viewNumber: 1, currentVersionId: v1.id });
    await db.documentVersions.put(v1);

    await db.entities.bulkPut([
      entity('hero', '林夜', 'project-a', 'character'),
      entity('npc', '店长', 'project-a', 'character'),
      entity('loc-tavern', '白雾酒馆', 'project-a', 'location'),
      entity('item-sword', '赤红魔剑', 'project-a', 'item'),
    ]);

    const now = Date.now();
    await db.characterStates.put({
      id: 'state-hero-1',
      projectId: 'project-a',
      characterEntityId: 'hero',
      locationEntityId: 'loc-tavern',
      inventoryEntityIds: ['item-sword'],
      storyTime: { timelineId: 'main', order: 2 },
      timelineId: 'main',
      storyOrder: 2,
      emotionalCondition: '警惕',
      currentGoals: ['查探情报'],
      status: 'confirmed',
      sourceIds: [],
      createdAt: now,
      updatedAt: now,
    });

    await db.canonFacts.bulkPut([
      {
        id: 'fact-sword',
        projectId: 'project-a',
        subjectEntityId: 'item-sword',
        predicate: '特性',
        objectValue: '满月之夜会释放灼热魔力',
        status: 'confirmed',
        importance: 'high',
        sourceIds: [],
        createdAt: now,
        updatedAt: now,
      },
      {
        id: 'fact-tavern',
        projectId: 'project-a',
        subjectEntityId: 'loc-tavern',
        predicate: '传闻',
        objectValue: '地下室存在古老结界',
        status: 'confirmed',
        importance: 'normal',
        sourceIds: [],
        createdAt: now,
        updatedAt: now,
      },
    ]);

    // 发生在该地点的历史事件（参与者并不直接包含 hero，检验能否通过当前地点联动召回）
    await db.storyEvents.put({
      id: 'event-tavern',
      projectId: 'project-a',
      title: '酒馆暗门异动',
      summary: '酒馆地下曾传出沉闷钟声',
      storyTime: { timelineId: 'main', order: 1 },
      timelineId: 'main',
      storyOrder: 1,
      participantEntityIds: ['npc'],
      locationEntityId: 'loc-tavern',
      status: 'confirmed',
      sourceIds: [],
      createdAt: now,
      updatedAt: now,
    });

    const pack = await contextBuilder.buildContext({
      projectId: 'project-a',
      taskType: 'draft_scene',
      povEntityId: 'hero',
      participantEntityIds: ['hero'],
      storyTime: { timelineId: 'main', order: 3 },
      userInstruction: '描写林夜走进吧台前观察四周',
      tokenBudget: 12000,
      reserveForOutput: 1500,
      disclosure: 'omniscient',
    });

    const queriedIds = pack.trace.steps[0].query.split(',');
    expect(queriedIds).toContain('loc-tavern');
    expect(queriedIds).toContain('item-sword');
    expect(pack.promptPreview).toContain('满月之夜会释放灼热魔力');
    expect(pack.promptPreview).toContain('地下室存在古老结界');
    expect(pack.promptPreview).toContain('酒馆暗门异动');
    expect(pack.excerpts.some(ex => ex.text.includes('赤红魔剑') || ex.text.includes('白雾酒馆'))).toBe(true);
  });

  it('respects storyTime cutoff so future locations and items are not linked during flashbacks', async () => {
    await db.projects.put(project('project-a', 'zh'));
    await db.entities.bulkPut([
      entity('hero', '林夜', 'project-a', 'character'),
      entity('loc-past', '北方哨站', 'project-a', 'location'),
      entity('loc-future', '王都黑塔', 'project-a', 'location'),
      entity('item-past', '旧木盾', 'project-a', 'item'),
      entity('item-future', '破灭圣杯', 'project-a', 'item'),
    ]);

    const now = Date.now();
    await db.characterStates.bulkPut([
      {
        id: 'state-past',
        projectId: 'project-a',
        characterEntityId: 'hero',
        locationEntityId: 'loc-past',
        inventoryEntityIds: ['item-past'],
        storyTime: { timelineId: 'main', order: 20 },
        timelineId: 'main',
        storyOrder: 20,
        currentGoals: [],
        status: 'confirmed',
        sourceIds: [],
        createdAt: now,
        updatedAt: now,
      },
      {
        id: 'state-future',
        projectId: 'project-a',
        characterEntityId: 'hero',
        locationEntityId: 'loc-future',
        inventoryEntityIds: ['item-future'],
        storyTime: { timelineId: 'main', order: 50 },
        timelineId: 'main',
        storyOrder: 50,
        currentGoals: [],
        status: 'confirmed',
        sourceIds: [],
        createdAt: now,
        updatedAt: now,
      },
    ]);

    await db.canonFacts.bulkPut([
      {
        id: 'fact-past',
        projectId: 'project-a',
        subjectEntityId: 'item-past',
        predicate: '材质',
        objectValue: '寒带橡木制成',
        status: 'confirmed',
        importance: 'normal',
        sourceIds: [],
        createdAt: now,
        updatedAt: now,
      },
      {
        id: 'fact-future',
        projectId: 'project-a',
        subjectEntityId: 'item-future',
        predicate: '诅咒',
        objectValue: '第五卷才现世的灭世圣杯',
        status: 'confirmed',
        importance: 'critical',
        sourceIds: [],
        createdAt: now,
        updatedAt: now,
      },
    ]);

    const pack = await contextBuilder.buildContext({
      projectId: 'project-a',
      taskType: 'draft_scene',
      povEntityId: 'hero',
      participantEntityIds: ['hero'],
      storyTime: { timelineId: 'main', order: 30, label: '回忆第三卷' },
      isFlashback: true,
      userInstruction: '回忆当时巡逻的情形',
      tokenBudget: 10000,
      reserveForOutput: 1500,
      disclosure: 'omniscient',
    });

    const queriedIds = pack.trace.steps[0].query.split(',');
    expect(queriedIds).toContain('loc-past');
    expect(queriedIds).toContain('item-past');
    expect(queriedIds).not.toContain('loc-future');
    expect(queriedIds).not.toContain('item-future');
    expect(pack.promptPreview).toContain('寒带橡木制成');
    expect(pack.promptPreview).not.toContain('第五卷才现世的灭世圣杯');
  });

  it('still enforces POV disclosure boundaries on facts linked via held inventory', async () => {
    const v1 = await version('怀表夹层里藏着皇室暗杀名单。', 'project-a', 'ch-1', 'v-1');
    const anchor = await anchorFor(v1, '怀表夹层里藏着皇室暗杀名单。');
    await db.projects.put(project('project-a', 'zh'));
    await db.chapters.put({ ...chapter('project-a', 'ch-1', v1.content), currentVersionId: v1.id });
    await db.documentVersions.put(v1);
    await db.entities.bulkPut([
      entity('hero', '林夜', 'project-a', 'character'),
      entity('item-watch', '星纹怀表', 'project-a', 'item'),
    ]);

    const now = Date.now();
    await db.characterStates.put({
      id: 'state-hero',
      projectId: 'project-a',
      characterEntityId: 'hero',
      inventoryEntityIds: ['item-watch'],
      storyTime: { timelineId: 'main', order: 1 },
      timelineId: 'main',
      storyOrder: 1,
      currentGoals: [],
      status: 'confirmed',
      sourceIds: [],
      createdAt: now,
      updatedAt: now,
    });
    await db.memorySources.put({
      id: 'src-secret',
      projectId: 'project-a',
      anchor,
      documentVersionId: v1.id,
      chapterId: 'ch-1',
      paragraphIndex: 0,
      recordType: 'canon_fact',
      recordId: 'fact-watch-secret',
      createdAt: now,
      updatedAt: now,
    });
    await db.canonFacts.put({
      id: 'fact-watch-secret',
      projectId: 'project-a',
      subjectEntityId: 'item-watch',
      predicate: '暗格秘密',
      objectValue: '夹层藏着皇室暗杀名单',
      status: 'confirmed',
      importance: 'critical',
      sourceIds: ['src-secret'],
      createdAt: now,
      updatedAt: now,
    });

    const povOnlyPack = await contextBuilder.buildContext({
      projectId: 'project-a',
      taskType: 'draft_scene',
      povEntityId: 'hero',
      participantEntityIds: ['hero'],
      storyTime: { timelineId: 'main', order: 2 },
      userInstruction: '林夜取出怀表看时间',
      tokenBudget: 8000,
      reserveForOutput: 1200,
      disclosure: 'pov_only',
    });
    expect(povOnlyPack.promptPreview).not.toContain('夹层藏着皇室暗杀名单');

    const taggedPack = await contextBuilder.buildContext({
      projectId: 'project-a',
      taskType: 'draft_scene',
      povEntityId: 'hero',
      participantEntityIds: ['hero'],
      storyTime: { timelineId: 'main', order: 2 },
      userInstruction: '林夜取出怀表看时间',
      tokenBudget: 8000,
      reserveForOutput: 1200,
      disclosure: 'pov_plus_tagged',
    });
    expect(taggedPack.promptPreview).toContain('[POV未知');
    expect(taggedPack.promptPreview).toContain('夹层藏着皇室暗杀名单');
  });

  it('ignores missing or cross-project entity IDs stored in CharacterState', async () => {
    await db.projects.bulkPut([project('project-a', 'zh'), project('project-b', 'zh')]);
    await db.entities.bulkPut([
      entity('hero', '林夜', 'project-a', 'character'),
      entity('foreign-loc', '他作秘密基地', 'project-b', 'location'),
      entity('foreign-item', '他作神器', 'project-b', 'item'),
    ]);

    const now = Date.now();
    await db.characterStates.put({
      id: 'state-dirty',
      projectId: 'project-a',
      characterEntityId: 'hero',
      locationEntityId: 'foreign-loc',
      inventoryEntityIds: ['foreign-item', 'non-existent-item'],
      storyTime: { timelineId: 'main', order: 1 },
      timelineId: 'main',
      storyOrder: 1,
      currentGoals: [],
      status: 'confirmed',
      sourceIds: [],
      createdAt: now,
      updatedAt: now,
    });
    await db.canonFacts.put({
      id: 'foreign-fact',
      projectId: 'project-b',
      subjectEntityId: 'foreign-item',
      predicate: '威力',
      objectValue: '他作绝密设定',
      status: 'confirmed',
      importance: 'critical',
      sourceIds: [],
      createdAt: now,
      updatedAt: now,
    });

    const pack = await contextBuilder.buildContext({
      projectId: 'project-a',
      taskType: 'draft_scene',
      povEntityId: 'hero',
      participantEntityIds: ['hero'],
      storyTime: { timelineId: 'main', order: 2 },
      userInstruction: '林夜在屋里休息',
      tokenBudget: 8000,
      reserveForOutput: 1200,
      disclosure: 'omniscient',
    });

    const queriedIds = pack.trace.steps[0].query.split(',');
    expect(queriedIds).toEqual(['hero']);
    expect(pack.promptPreview).not.toContain('他作绝密设定');
  });

  it('ignores date-encoded historical storyOrder when selecting latest character state and breaks same-chapter ties by paragraph index', async () => {
    const v30 = await version('第30章初诣在神社的平静时刻。', 'project-a', 'ch-30', 'v-30');
    const v50 = await version('上午在餐厅见面。\n傍晚在车站道别。', 'project-a', 'ch-50', 'v-50');
    const v52 = await version('第52章河边散步的新目标。', 'project-a', 'ch-52', 'v-52');
    await db.projects.put(project('project-a', 'zh'));
    await db.chapters.bulkPut([
      { ...chapter('project-a', 'ch-30', v30.content), order: 29, viewNumber: 30, title: '第30章', currentVersionId: v30.id },
      { ...chapter('project-a', 'ch-50', v50.content), order: 49, viewNumber: 50, title: '第50章', currentVersionId: v50.id },
      { ...chapter('project-a', 'ch-52', v52.content), order: 51, viewNumber: 52, title: '第52章', currentVersionId: v52.id },
    ]);
    await db.documentVersions.bulkPut([v30, v50, v52]);
    await db.entities.put(entity('hero', '林夜', 'project-a', 'character'));

    const s30 = await anchorFor(v30, '第30章初诣在神社的平静时刻。', 0);
    const s50Early = await anchorFor(v50, '上午在餐厅见面。', 0);
    const s50Late = await anchorFor(v50, '傍晚在车站道别。', 1);
    const s52 = await anchorFor(v52, '第52章河边散步的新目标。', 0);
    const now = Date.now();
    await db.memorySources.bulkPut([
      { id: 'ms-30', projectId: 'project-a', anchor: s30, documentVersionId: v30.id, chapterId: 'ch-30', paragraphIndex: 0, recordType: 'character_state', recordId: 'st-30', createdAt: now, updatedAt: now },
      { id: 'ms-50-1', projectId: 'project-a', anchor: s50Early, documentVersionId: v50.id, chapterId: 'ch-50', paragraphIndex: 0, recordType: 'character_state', recordId: 'st-50-early', createdAt: now, updatedAt: now },
      { id: 'ms-50-2', projectId: 'project-a', anchor: s50Late, documentVersionId: v50.id, chapterId: 'ch-50', paragraphIndex: 1, recordType: 'character_state', recordId: 'st-50-late', createdAt: now, updatedAt: now },
      { id: 'ms-52', projectId: 'project-a', anchor: s52, documentVersionId: v52.id, chapterId: 'ch-52', paragraphIndex: 0, recordType: 'character_state', recordId: 'st-52', createdAt: now, updatedAt: now },
    ]);
    await db.characterStates.bulkPut([
      {
        id: 'st-30', projectId: 'project-a', characterEntityId: 'hero',
        storyTime: { timelineId: 'main', order: 20170101, label: '2017年1月1日' }, timelineId: 'main', storyOrder: 20170101,
        emotionalCondition: '第30章旧状态不应覆盖第52章', currentGoals: [], inventoryEntityIds: [],
        status: 'confirmed', sourceIds: ['ms-30'], createdAt: now, updatedAt: now,
      },
      {
        id: 'st-50-early', projectId: 'project-a', characterEntityId: 'hero',
        storyTime: { timelineId: 'main', order: 201708, label: '2017年8月昼食' }, timelineId: 'main', storyOrder: 201708,
        emotionalCondition: '第50章较早段落状态', currentGoals: [], inventoryEntityIds: [],
        status: 'confirmed', sourceIds: ['ms-50-1'], createdAt: now + 20, updatedAt: now + 20,
      },
      {
        id: 'st-50-late', projectId: 'project-a', characterEntityId: 'hero',
        storyTime: { timelineId: 'main', order: 201708, label: '2017年8月别后' }, timelineId: 'main', storyOrder: 201708,
        emotionalCondition: '第50章较晚段落状态', currentGoals: [], inventoryEntityIds: [],
        status: 'confirmed', sourceIds: ['ms-50-2'], createdAt: now + 10, updatedAt: now + 10,
      },
      {
        id: 'st-52', projectId: 'project-a', characterEntityId: 'hero',
        storyTime: { timelineId: 'main', order: 52, label: '第52章' }, timelineId: 'main', storyOrder: 52,
        emotionalCondition: '第52章真实最新状态', currentGoals: [], inventoryEntityIds: [],
        status: 'confirmed', sourceIds: ['ms-52'], createdAt: now + 30, updatedAt: now + 30,
      },
    ]);

    const latestPack = await contextBuilder.buildContext({
      projectId: 'project-a',
      taskType: 'draft_scene',
      povEntityId: 'hero',
      participantEntityIds: ['hero'],
      storyTime: { timelineId: 'main', order: 53 },
      userInstruction: '继续写第53章',
      tokenBudget: 8000,
      reserveForOutput: 1200,
      disclosure: 'omniscient',
    });
    expect(latestPack.promptPreview).toContain('第52章真实最新状态');
    expect(latestPack.promptPreview).not.toContain('第30章旧状态不应覆盖第52章');

    const ch50Pack = await contextBuilder.buildContext({
      projectId: 'project-a',
      taskType: 'draft_scene',
      povEntityId: 'hero',
      participantEntityIds: ['hero'],
      storyTime: { timelineId: 'main', order: 50 },
      userInstruction: '回看第50章末尾状态',
      tokenBudget: 8000,
      reserveForOutput: 1200,
      disclosure: 'omniscient',
    });
    expect(ch50Pack.promptPreview).toContain('第50章较晚段落状态');
    expect(ch50Pack.promptPreview).not.toContain('第50章较早段落状态');
  });
});
