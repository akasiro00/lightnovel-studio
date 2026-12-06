import { beforeEach, describe, expect, it } from 'vitest';
import { db } from '../../src/database/db';
import { memoryService } from '../../src/services/memory-service';
import { project, resetDatabase } from './fixtures';

const now = () => Date.now();

describe('memory conflict taxonomy', () => {
  beforeEach(async () => { await resetDatabase(); await db.projects.put(project()); });

  it('classifies duplicate and overlapping temporal facts', async () => {
    await db.canonFacts.put({ id: 'old', projectId: 'project-a', subjectEntityId: 'c', predicate: 'age', objectValue: '16', status: 'confirmed', importance: 'normal', validFrom: { timelineId: 'main', order: 1 }, validUntil: { timelineId: 'main', order: 10 }, sourceIds: [], createdAt: now(), updatedAt: now() });
    const duplicate = await memoryService.detectConflicts('project-a', 'p1', 'canon_fact', { subjectEntityId: 'c', predicate: 'age', objectValue: '16', importance: 'normal' });
    const temporal = await memoryService.detectConflicts('project-a', 'p2', 'canon_fact', { subjectEntityId: 'c', predicate: 'age', objectValue: '17', importance: 'normal', validFrom: { timelineId: 'main', order: 5 } });
    expect(duplicate.map(row => row.type)).toContain('duplicate');
    expect(temporal.map(row => row.type)).toContain('temporal');
  });

  it('classifies location and life-boundary temporal conflicts', async () => {
    await db.characterStates.put({ id: 'state', projectId: 'project-a', characterEntityId: 'c', storyTime: { timelineId: 'main', order: 5 }, timelineId: 'main', storyOrder: 5, locationEntityId: 'north', currentGoals: [], inventoryEntityIds: [], status: 'confirmed', sourceIds: [], createdAt: now(), updatedAt: now() });
    await db.canonFacts.put({ id: 'birth', projectId: 'project-a', subjectEntityId: 'c', predicate: 'birth', objectValue: '3', status: 'confirmed', importance: 'critical', sourceIds: [], createdAt: now(), updatedAt: now() });
    const conflicts = await memoryService.detectConflicts('project-a', 'p', 'story_event', { title: '矛盾事件', summary: '', storyTime: { timelineId: 'main', order: 2 }, participantEntityIds: ['c'], locationEntityId: 'south' });
    expect(conflicts.map(row => row.type)).toContain('temporal');
    const location = await memoryService.detectConflicts('project-a', 'p2', 'character_state', { characterEntityId: 'c', storyTime: { timelineId: 'main', order: 5 }, locationEntityId: 'south', currentGoals: [], inventoryEntityIds: [] });
    expect(location.map(row => row.type)).toContain('location');
  });

  it('classifies missing knowledge time, relationship regression, and invalid plot payoff', async () => {
    await db.relationships.put({ id: 'rel', projectId: 'project-a', fromEntityId: 'a', toEntityId: 'b', relationType: 'trust', currentStage: '信任', currentStatus: 'active', createdAt: now(), updatedAt: now() });
    const knowledge = await memoryService.detectConflicts('project-a', 'pk', 'character_knowledge', { characterEntityId: 'a', targetFactId: 'fact', knowledgeStatus: 'confirmed', learnedFromEntityIds: [], confidence: 1 });
    const relationship = await memoryService.detectConflicts('project-a', 'pr', 'relationship', { fromEntityId: 'a', toEntityId: 'b', relationType: 'trust', currentStage: '相识', currentStatus: 'active' });
    const plot = await memoryService.detectConflicts('project-a', 'pp', 'plot_thread', { type: 'foreshadowing', title: '信件', description: '', introducedAt: { timelineId: 'main', order: 8 }, status: 'resolved', payoffAt: { timelineId: 'main', order: 3 }, payoffSourceIds: [] });
    expect(knowledge.map(row => row.type)).toContain('knowledge');
    expect(relationship.map(row => row.type)).toContain('relationship');
    expect(plot.map(row => row.type)).toContain('plot');
  });
});

