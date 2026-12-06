import { beforeEach, describe, expect, it } from 'vitest';
import { db } from '../../src/database/db';
import { contextBuilder, estimateTokens } from '../../src/services/context-builder';
import { retrievalService } from '../../src/services/retrieval-service';
import { project, resetDatabase } from '../memory/fixtures';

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
});

