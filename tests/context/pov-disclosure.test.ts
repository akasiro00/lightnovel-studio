import { beforeEach, describe, expect, it, vi } from 'vitest';
import { saveRules, loadRules } from '../../src/services/reference-preferences';
import { db } from '../../src/database/db';
import { contextBuilder } from '../../src/services/context-builder';
import { retrievalService } from '../../src/services/retrieval-service';
import { anchorFor, chapter, entity, project, resetDatabase, version } from '../memory/fixtures';

describe('POV disclosure across structured context and excerpts', () => {
  beforeEach(async () => { await resetDatabase(); retrievalService.invalidateProject('project-a'); });

  async function seed() {
    const targetVersion = await version('洛晴走进雨中的广场。', 'project-a', 'target', 'target-v1');
    const evidenceVersion = await version('洛晴知道银钥匙在桌上。\n密室真正的主人是国王。', 'project-a', 'evidence', 'evidence-v1');
    const knownAnchor = await anchorFor(evidenceVersion, '洛晴知道银钥匙在桌上。', 0);
    const secretAnchor = await anchorFor(evidenceVersion, '密室真正的主人是国王。', 1);
    await db.projects.put(project());
    await db.chapters.bulkPut([
      { ...chapter('project-a', 'target', targetVersion.content), currentVersionId: targetVersion.id },
      { ...chapter('project-a', 'evidence', evidenceVersion.content), title: '证据章', currentVersionId: evidenceVersion.id },
    ]);
    await db.documentVersions.bulkPut([targetVersion, evidenceVersion]);
    await db.entities.bulkPut([entity('pov', '洛晴'), entity('king', '国王')]);
    const timestamp = Date.now();
    await db.memorySources.bulkPut([
      { id: 'known-source', projectId: 'project-a', anchor: knownAnchor, documentVersionId: evidenceVersion.id, chapterId: 'evidence', paragraphIndex: 0, recordType: 'canon_fact', recordId: 'known-fact', createdAt: timestamp, updatedAt: timestamp },
      { id: 'secret-source', projectId: 'project-a', anchor: secretAnchor, documentVersionId: evidenceVersion.id, chapterId: 'evidence', paragraphIndex: 1, recordType: 'canon_fact', recordId: 'secret-fact', createdAt: timestamp, updatedAt: timestamp },
    ]);
    await db.canonFacts.bulkPut([
      { id: 'known-fact', projectId: 'project-a', subjectEntityId: 'pov', predicate: 'knows_key_location', objectValue: '银钥匙在桌上', status: 'confirmed', importance: 'high', sourceIds: ['known-source'], createdAt: timestamp, updatedAt: timestamp },
      { id: 'secret-fact', projectId: 'project-a', subjectEntityId: 'pov', predicate: 'secret_owner', objectValue: '密室真正的主人是国王', status: 'confirmed', importance: 'critical', sourceIds: ['secret-source'], createdAt: timestamp, updatedAt: timestamp },
    ]);
    await db.characterKnowledge.put({ id: 'knowledge', projectId: 'project-a', characterEntityId: 'pov', targetFactId: 'known-fact', knowledgeStatus: 'confirmed', acquiredAtStoryTime: { timelineId: 'main', order: 2 }, learnedFromEntityIds: [], sourceIds: ['known-source'], confidence: 1, status: 'confirmed', createdAt: timestamp, updatedAt: timestamp });
  }

  it('removes unknown facts and their source excerpts in pov_only mode', async () => {
    await seed();
    const pack = await contextBuilder.buildContext({
      projectId: 'project-a', taskType: 'dialogue', chapterId: 'target', povEntityId: 'pov', participantEntityIds: ['pov'],
      storyTime: { timelineId: 'main', order: 5 }, userInstruction: '洛晴谈论钥匙和密室', tokenBudget: 8000,
      reserveForOutput: 1200, disclosure: 'pov_only',
    });
    expect(pack.promptPreview).toContain('银钥匙在桌上');
    expect(pack.promptPreview).not.toContain('密室真正的主人是国王');
    expect(pack.excerpts.every(excerpt => !excerpt.text.includes('密室真正'))).toBe(true);
  });

  it('applies persistent preferences only within a book and after knowledge checks', async () => {
    await seed();
    const state = new Map<string, string>();
    vi.stubGlobal('localStorage', { getItem: state.get.bind(state), setItem: state.set.bind(state) });
    try {
      saveRules('project-a', { 'excerpt:evidence-v1:1': 'pin', 'excerpt:evidence-v1:0': 'omit' });
      expect(loadRules('project-b')).toEqual({});
      const pack = await contextBuilder.buildContext({
        projectId: 'project-a', taskType: 'dialogue', chapterId: 'target', povEntityId: 'pov', participantEntityIds: ['pov'],
        storyTime: { timelineId: 'main', order: 5 }, userInstruction: '洛晴谈论钥匙和密室', tokenBudget: 8000,
        reserveForOutput: 1200, disclosure: 'pov_only',
      });
      expect(pack.promptPreview).not.toContain('密室真正的主人是国王');
      expect(pack.excerpts.some(e => e.documentVersionId === 'evidence-v1')).toBe(false);
      expect(pack.dropped.some(d => d.reason === '作者长期排除')).toBe(true);
      expect(pack.promptPreview).toContain('银钥匙在桌上');
    } finally { vi.unstubAllGlobals(); }
  });

  it('keeps unknown material explicitly tagged in pov_plus_tagged mode', async () => {
    await seed();
    const pack = await contextBuilder.buildContext({
      projectId: 'project-a', taskType: 'draft_scene', chapterId: 'target', povEntityId: 'pov', participantEntityIds: ['pov'],
      storyTime: { timelineId: 'main', order: 5 }, userInstruction: '在密室外埋设线索', tokenBudget: 8000,
      reserveForOutput: 1200, disclosure: 'pov_plus_tagged',
    });
    expect(pack.promptPreview).toContain('[POV未知');
    expect(pack.promptPreview).toContain('密室真正的主人是国王');
    const secretExcerpts = pack.excerpts.filter(excerpt => excerpt.text.includes('密室真正'));
    expect(secretExcerpts.length).toBeGreaterThan(0);
    expect(secretExcerpts.every(excerpt => (excerpt as typeof excerpt & { knownToPov?: boolean }).knownToPov === false)).toBe(true);
  });

  it('refuses a limited disclosure request without a POV instead of silently becoming omniscient', async () => {
    await seed();
    await expect(contextBuilder.buildContext({
      projectId: 'project-a', taskType: 'dialogue', participantEntityIds: [], userInstruction: '写对话',
      tokenBudget: 3000, reserveForOutput: 800, disclosure: 'pov_only',
    })).rejects.toThrow('必须指定 POV');
  });
});

