import { beforeEach, describe, expect, it } from 'vitest';
import { db } from '../../src/database/db';
import { contextBuilder } from '../../src/services/context-builder';
import { retrievalService } from '../../src/services/retrieval-service';
import { chapter, entity, project, resetDatabase, version } from '../memory/fixtures';

describe('flashback storyTime as-of cutoff across all memory tables and retrieval', () => {
  beforeEach(async () => {
    await resetDatabase();
    retrievalService.invalidateProject('project-a');
  });

  it('filters future facts, events, relationships, plot threads, and excerpts when recalling volume 3 from volume 6', async () => {
    await db.projects.put(project('project-a', 'zh'));
    await db.entities.bulkPut([
      entity('hero', '林夜'),
      entity('ally', '艾莉丝'),
      entity('villain', '黑幕宰相'),
    ]);

    const ch25Version = await version('林夜与艾莉丝在古塔地下共同寻找星纹怀表。', 'project-a', 'ch-25', 'v-ch25');
    const ch50Version = await version('第五卷决战，艾莉丝在圣殿背叛了林夜并夺走星纹怀表。', 'project-a', 'ch-50', 'v-ch50');
    const ch58Version = await version('圣殿的钟声敲响，林夜的思绪缓缓飘回三年前的雨夜。', 'project-a', 'ch-58', 'v-ch58');
    await db.chapters.bulkPut([
      { ...chapter('project-a', 'ch-25', ch25Version.content), order: 24, viewNumber: 25, title: '第三卷古塔', currentVersionId: ch25Version.id },
      { ...chapter('project-a', 'ch-50', ch50Version.content), order: 49, viewNumber: 50, title: '第五卷背叛', currentVersionId: ch50Version.id },
      { ...chapter('project-a', 'ch-58', ch58Version.content), order: 57, viewNumber: 58, title: '第六卷回想', currentVersionId: ch58Version.id },
    ]);
    await db.documentVersions.bulkPut([ch25Version, ch50Version, ch58Version]);

    const now = Date.now();
    // 1. CanonFact：通用事实 + 第三卷有效事实 + 第二卷已失效事实 + 第五卷未来事实
    await db.canonFacts.bulkPut([
      {
        id: 'fact-timeless', projectId: 'project-a', subjectEntityId: 'hero', predicate: 'trait',
        objectValue: '左撇子剑士', status: 'confirmed', importance: 'normal', sourceIds: [], createdAt: now, updatedAt: now,
      },
      {
        id: 'fact-vol3-active', projectId: 'project-a', subjectEntityId: 'hero', predicate: 'affiliation',
        objectValue: '隶属第三调查队', status: 'confirmed', importance: 'high',
        validFrom: { timelineId: 'main', order: 10 }, validUntil: { timelineId: 'main', order: 40 },
        sourceIds: [], createdAt: now, updatedAt: now,
      },
      {
        id: 'fact-vol2-expired', projectId: 'project-a', subjectEntityId: 'hero', predicate: 'affiliation',
        objectValue: '王立学院预备生', status: 'confirmed', importance: 'normal',
        validFrom: { timelineId: 'main', order: 1 }, validUntil: { timelineId: 'main', order: 20 },
        sourceIds: [], createdAt: now, updatedAt: now,
      },
      {
        id: 'fact-vol5-future', projectId: 'project-a', subjectEntityId: 'ally', predicate: 'fate',
        objectValue: '第五卷已黑化阵亡', status: 'confirmed', importance: 'critical',
        validFrom: { timelineId: 'main', order: 50 },
        sourceIds: [], createdAt: now, updatedAt: now,
      },
    ]);

    // 2. StoryEvent：第三卷事件 vs 第五卷未来事件
    await db.storyEvents.bulkPut([
      {
        id: 'event-vol3', projectId: 'project-a', title: '古塔联手探险', summary: '林夜与艾莉丝首次合作',
        storyTime: { timelineId: 'main', order: 25, label: '第3卷' }, timelineId: 'main', storyOrder: 25,
        participantEntityIds: ['hero', 'ally'], status: 'confirmed', sourceIds: [], createdAt: now, updatedAt: now,
      },
      {
        id: 'event-vol5', projectId: 'project-a', title: '王都圣殿决裂', summary: '艾莉丝公开背叛林夜',
        storyTime: { timelineId: 'main', order: 55, label: '第5卷' }, timelineId: 'main', storyOrder: 55,
        participantEntityIds: ['hero', 'ally'], status: 'confirmed', sourceIds: [], createdAt: now, updatedAt: now,
      },
    ]);

    // 3. Relationship + RelationshipEvent：当前终局状态是决裂 ended，但在第 3 卷时仍为信赖同伴
    await db.relationships.bulkPut([
      {
        id: 'rel-hero-ally', projectId: 'project-a', fromEntityId: 'hero', toEntityId: 'ally',
        relationType: '搭档', currentStage: '决裂仇敌', currentStatus: 'ended', createdAt: now, updatedAt: now,
      },
      {
        id: 'rel-hero-villain', projectId: 'project-a', fromEntityId: 'hero', toEntityId: 'villain',
        relationType: '宿敌', currentStage: '死敌', currentStatus: 'active', createdAt: now, updatedAt: now,
      },
    ]);
    await db.relationshipEvents.bulkPut([
      {
        id: 'rel-ev-1', projectId: 'project-a', relationshipId: 'rel-hero-ally',
        storyTime: { timelineId: 'main', order: 20 }, timelineId: 'main', storyOrder: 20,
        afterState: { currentStage: '信赖同伴', currentStatus: 'active' }, sourceIds: [], createdAt: now, updatedAt: now,
      },
      {
        id: 'rel-ev-2', projectId: 'project-a', relationshipId: 'rel-hero-ally',
        storyTime: { timelineId: 'main', order: 55 }, timelineId: 'main', storyOrder: 55,
        afterState: { currentStage: '决裂仇敌', currentStatus: 'ended' }, sourceIds: [], createdAt: now, updatedAt: now,
      },
      {
        id: 'rel-ev-villain', projectId: 'project-a', relationshipId: 'rel-hero-villain',
        storyTime: { timelineId: 'main', order: 50 }, timelineId: 'main', storyOrder: 50,
        afterState: { currentStage: '死敌', currentStatus: 'active' }, sourceIds: [], createdAt: now, updatedAt: now,
      },
    ]);

    // 4. PlotThread：第2卷埋第4卷收（在第3卷仍应视为未回收） vs 第5卷才埋的新伏笔（第3卷不应出现）
    await db.plotThreads.bulkPut([
      {
        id: 'thread-past-open', projectId: 'project-a', type: 'mystery', title: '怀表铭文之谜',
        description: '表盖内侧刻着未知缩写', introducedAt: { timelineId: 'main', order: 15 },
        status: 'resolved', expectedPayoff: '揭示旧王朝血脉', payoffAt: { timelineId: 'main', order: 42 },
        payoffSourceIds: [], sourceIds: [], createdAt: now, updatedAt: now,
      },
      {
        id: 'thread-future', projectId: 'project-a', type: 'foreshadowing', title: '第五卷黑幕密信',
        description: '第五卷才出现的暗杀指令', introducedAt: { timelineId: 'main', order: 52 },
        status: 'open', payoffSourceIds: [], sourceIds: [], createdAt: now, updatedAt: now,
      },
    ]);

    const pack = await contextBuilder.buildContext({
      projectId: 'project-a',
      taskType: 'draft_scene',
      chapterId: 'ch-58',
      povEntityId: 'hero',
      participantEntityIds: ['hero', 'ally', 'villain'],
      storyTime: { timelineId: 'main', order: 30, label: '第3卷回忆' },
      isFlashback: true,
      cutoffChapterNumber: 30,
      userInstruction: '林夜回忆在古塔与艾莉丝寻找星纹怀表的往事',
      tokenBudget: 12000,
      reserveForOutput: 2000,
      disclosure: 'omniscient',
    });

    // 验证回忆时间硬约束
    expect(pack.hardConstraints.some(item => item.id === 'flashback-boundary')).toBe(true);
    expect(pack.promptPreview).toContain('回忆/倒叙模式');

    // 验证 CanonFact 截断
    expect(pack.promptPreview).toContain('左撇子剑士');
    expect(pack.promptPreview).toContain('隶属第三调查队');
    expect(pack.promptPreview).not.toContain('王立学院预备生');
    expect(pack.promptPreview).not.toContain('第五卷已黑化阵亡');

    // 验证 StoryEvent 截断
    expect(pack.promptPreview).toContain('古塔联手探险');
    expect(pack.promptPreview).not.toContain('王都圣殿决裂');

    // 验证 Relationship 历史回溯与未来关系过滤
    expect(pack.promptPreview).toContain('信赖同伴');
    expect(pack.promptPreview).not.toContain('决裂仇敌');
    expect(pack.promptPreview).not.toContain('死敌');

    // 验证 PlotThread 历史回溯：第 4 卷才回收的伏笔在第 3 卷恢复可见，第 5 卷才埋的被过滤
    expect(pack.promptPreview).toContain('怀表铭文之谜');
    expect(pack.promptPreview).not.toContain('第五卷黑幕密信');

    // 验证 RetrievalService 原文截断：只捞第 25 章，不捞第 50 章及第 58 章未来片段
    expect(pack.excerpts.some(ex => ex.chapterId === 'ch-25')).toBe(true);
    expect(pack.excerpts.some(ex => ex.chapterId === 'ch-50')).toBe(false);
    expect(pack.excerpts.some(ex => ex.chapterId === 'ch-58')).toBe(false);
    expect(pack.promptPreview).not.toContain('背叛了林夜');

    // 验证被拦截项记入 dropped 供调试器查看
    expect(pack.dropped.some(d => d.itemId === 'fact:fact-vol5-future')).toBe(true);
    expect(pack.dropped.some(d => d.itemId === 'event:event-vol5')).toBe(true);
    expect(pack.dropped.some(d => d.itemId === 'thread:thread-future')).toBe(true);
  });

  it('renders Japanese flashback boundary constraint when project lang is ja', async () => {
    await db.projects.put(project('project-a', 'ja'));
    await db.entities.put(entity('hero', 'レン'));

    const pack = await contextBuilder.buildContext({
      projectId: 'project-a',
      taskType: 'draft_scene',
      povEntityId: 'hero',
      participantEntityIds: ['hero'],
      storyTime: { timelineId: 'main', order: 12, label: '第2巻回想' },
      isFlashback: true,
      userInstruction: '過去の回想シーンを書く',
      tokenBudget: 8000,
      reserveForOutput: 1500,
      disclosure: 'pov_only',
    });

    expect(pack.hardConstraints.some(item => item.id === 'flashback-boundary')).toBe(true);
    expect(pack.promptPreview).toContain('回想・過去編モード');
    expect(pack.promptPreview).toContain('第2巻回想');
  });
});
