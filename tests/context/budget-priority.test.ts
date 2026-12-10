import { beforeEach, describe, expect, it } from 'vitest';
import { db } from '../../src/database/db';
import { contextBuilder, estimateTokens } from '../../src/services/context-builder';
import { retrievalService } from '../../src/services/retrieval-service';
import { entity, project, resetDatabase } from '../memory/fixtures';
import type { CanonFact } from '../../src/v2-types';

describe('context budget priority', () => {
  beforeEach(async () => { await resetDatabase(); retrievalService.invalidateProject('project-a'); });

  it('never drops hard constraints and stops when those alone exceed budget', async () => {
    const record = project();
    record.world.constraints = '任何魔法都不能逆转死亡。'.repeat(20);
    await db.projects.put(record);
    const pack = await contextBuilder.buildContext({
      projectId: 'project-a', taskType: 'draft_scene', participantEntityIds: [], userInstruction: '写一段',
      tokenBudget: 40, reserveForOutput: 500, disclosure: 'omniscient',
    });
    expect(pack.budgetExceeded).toBe(true);
    expect(pack.hardConstraints.some(entry => entry.id === 'world-constraints')).toBe(true);
    expect(pack.promptPreview).toContain('不能逆转死亡');
  });

  it('accounts for the exact final rendered prompt rather than item text alone', async () => {
    await db.projects.put(project());
    const pack = await contextBuilder.buildContext({
      projectId: 'project-a', taskType: 'continuity_review', participantEntityIds: [], userInstruction: '检查连续性',
      tokenBudget: 3000, reserveForOutput: 800, disclosure: 'omniscient',
    });
    expect(pack.budget.used).toBe(estimateTokens(pack.promptPreview));
    expect(pack.budget.used).toBeLessThanOrEqual(pack.budget.total);
    expect(pack.budget.reserveForOutput).toBe(800);
  });

  it('caps canon facts by priority and relevance instead of failing with budgetExceeded on large canon sets', async () => {
    await db.projects.put(project());
    await db.entities.bulkPut([
      entity('hero', '神崎悠真'),
      entity('ally', '高濑真帆'),
    ]);

    const now = Date.now();
    const facts: CanonFact[] = [];
    for (let i = 0; i < 120; i += 1) {
      const isCritical = i === 119;
      facts.push({
        id: `fact-${i}`,
        projectId: 'project-a',
        subjectEntityId: i % 2 === 0 ? 'hero' : 'ally',
        predicate: isCritical ? '核心底线' : `日常设定-${i}`,
        objectValue: isCritical
          ? '绝不欺骗对方，必须当面回应告白'
          : `这是第 ${i} 条较长的日常补充背景设定文本，用于模拟长篇小说积累的大量正典记忆内容。`,
        status: 'confirmed',
        importance: isCritical ? 'critical' : i % 3 === 0 ? 'high' : i % 2 === 0 ? 'normal' : 'low',
        validFrom: { timelineId: 'main', order: i + 1 },
        sourceIds: [],
        createdAt: now + i,
        updatedAt: now + i,
      });
    }
    await db.canonFacts.bulkPut(facts);

    const pack = await contextBuilder.buildContext({
      projectId: 'project-a',
      taskType: 'draft_scene',
      povEntityId: 'hero',
      participantEntityIds: ['hero', 'ally'],
      storyTime: { timelineId: 'main', order: 120 },
      userInstruction: '两人当面回应告白',
      tokenBudget: 1500,
      reserveForOutput: 800,
      disclosure: 'omniscient',
    });

    expect(pack.budgetExceeded).toBe(false);
    expect(pack.budget.used).toBeLessThanOrEqual(1500);
    expect(pack.hardConstraints.some(entry => entry.id === 'world-constraints')).toBe(true);
    expect(pack.hardConstraints.some(entry => entry.id === 'pov-boundary')).toBe(true);
    expect(pack.hardConstraints.some(entry => entry.id === 'fact:fact-119')).toBe(true);
    expect(pack.dropped.some(entry => entry.itemId.startsWith('fact:'))).toBe(true);
  });
});

