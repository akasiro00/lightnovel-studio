import { beforeEach, describe, expect, it } from 'vitest';
import { db } from '../../src/database/db';
import { contextBuilder } from '../../src/services/context-builder';
import { retrievalService } from '../../src/services/retrieval-service';
import { entity, project, resetDatabase } from '../memory/fixtures';

describe('context prompt completeness and relevant characters', () => {
  beforeEach(async () => { await resetDatabase(); retrievalService.invalidateProject('project-a'); });

  it('includes every relevant participant and only the latest state at the requested time', async () => {
    await db.projects.put(project());
    const entities = Array.from({ length: 7 }, (_, index) => entity(`c${index}`, `角色${index}`));
    await db.entities.bulkPut(entities);
    const timestamp = Date.now();
    await db.characterStates.bulkPut([
      ...entities.map((entry, index) => ({ id: `state-${index}`, projectId: 'project-a', characterEntityId: entry.id, storyTime: { timelineId: 'main', order: 4 }, timelineId: 'main', storyOrder: 4, emotionalCondition: `状态${index}`, currentGoals: [], inventoryEntityIds: [], status: 'confirmed' as const, sourceIds: [], createdAt: timestamp, updatedAt: timestamp })),
      { id: 'future-state', projectId: 'project-a', characterEntityId: 'c0', storyTime: { timelineId: 'main', order: 9 }, timelineId: 'main', storyOrder: 9, emotionalCondition: '未来才会受伤', currentGoals: [], inventoryEntityIds: [], status: 'confirmed', sourceIds: [], createdAt: timestamp, updatedAt: timestamp },
    ]);
    const pack = await contextBuilder.buildContext({
      projectId: 'project-a', taskType: 'scene_plan', povEntityId: 'c0', participantEntityIds: entities.map(entry => entry.id),
      storyTime: { timelineId: 'main', order: 5 }, userInstruction: '安排所有人共同讨论', tokenBudget: 12000,
      reserveForOutput: 1500, disclosure: 'omniscient',
    });
    for (const entry of entities) expect(pack.promptPreview).toContain(entry.canonicalName);
    expect(pack.characters).toHaveLength(7);
    expect(pack.promptPreview).not.toContain('未来才会受伤');
    expect(pack.promptPreview).toContain('# 硬约束与正典');
    expect(pack.promptPreview).toContain('# 当前任务');
  });

  it('renders Japanese system boundaries and task technique for a Japanese project', async () => {
    await db.projects.put(project('project-a', 'ja'));
    const pack = await contextBuilder.buildContext({
      projectId: 'project-a', taskType: 'draft_scene', participantEntityIds: [],
      userInstruction: '雨の場面を書く', tokenBudget: 4000, reserveForOutput: 1000, disclosure: 'omniscient',
    });
    expect(pack.promptPreview).toContain('# システムと境界');
    expect(pack.promptPreview).toContain('# 現在のタスク');
    expect(pack.promptPreview).toContain('観察できる行動');
    expect(pack.promptPreview).not.toContain('# 当前任务');
  });
});

