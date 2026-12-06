import { beforeEach, describe, expect, it } from 'vitest';
import { db } from '../../src/database/db';
import { memoryService } from '../../src/services/memory-service';
import { entity, project, resetDatabase } from './fixtures';

describe('character knowledge boundary', () => {
  beforeEach(resetDatabase);

  it('returns only knowledge acquired at or before the requested story time', async () => {
    await db.projects.put(project());
    await db.entities.put(entity('pov', '洛晴'));
    const now = Date.now();
    await db.characterKnowledge.bulkPut([
      { id: 'past', projectId: 'project-a', characterEntityId: 'pov', targetFactId: 'fact-a', knowledgeStatus: 'confirmed', acquiredAtStoryTime: { timelineId: 'main', order: 3 }, learnedFromEntityIds: [], sourceIds: [], confidence: 1, status: 'confirmed', createdAt: now, updatedAt: now },
      { id: 'future', projectId: 'project-a', characterEntityId: 'pov', targetFactId: 'fact-b', knowledgeStatus: 'confirmed', acquiredAtStoryTime: { timelineId: 'main', order: 8 }, learnedFromEntityIds: [], sourceIds: [], confidence: 1, status: 'confirmed', createdAt: now, updatedAt: now },
    ]);
    const result = await memoryService.getCharacterKnowledgeAt('project-a', 'pov', { timelineId: 'main', order: 5 });
    expect(result.records.map(record => record.id)).toEqual(['past']);
    expect(result.boundaryEstablished).toBe(true);
  });

  it('treats an absent boundary as unknown and returns a warning', async () => {
    await db.projects.put(project());
    const result = await memoryService.getCharacterKnowledgeAt('project-a', 'pov', { timelineId: 'main', order: 1 });
    expect(result.records).toEqual([]);
    expect(result.boundaryEstablished).toBe(false);
    expect(result.warning).toContain('unknown');
  });
});

