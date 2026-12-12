import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { db, ALL_DATA_TABLES } from '../../src/database/db';
import { sha256 } from '../../src/database/hash';
import { newChapter, newCharacter, newProject, newVolume } from '../../src/storage';
import { projectService } from '../../src/services/project-service';
import { versionService } from '../../src/services/version-service';
import { manuscriptService } from '../../src/services/manuscript-service';
import { candidateService } from '../../src/services/candidate-service';
import { backupService } from '../../src/services/backup-service';
import { memoryService } from '../../src/services/memory-service';
import { retrievalService } from '../../src/services/retrieval-service';
import { contextBuilder } from '../../src/services/context-builder';
import type { SourceAnchor } from '../../src/v2-types';

beforeEach(async () => {
  await db.open();
  for (const table of ALL_DATA_TABLES) await db.table(table).clear();
});
afterEach(async () => {
  for (const project of await db.projects.toArray()) retrievalService.invalidateProject(project.id);
});

async function draftFixture() {
  const project = newProject();
  const volume = newVolume(1, 1);
  const chapter = newChapter(1, volume.id);
  const hero = { ...newCharacter(), name: '林枫', role: '主角' as const };
  const owner = { ...newCharacter(), name: '洛晴', role: '女主' as const };
  chapter.summary = '两人寻找钟楼。';
  chapter.content = '洛晴把银色钥匙藏在口袋。\n林枫来到钟楼门前。';
  chapter.wordCount = chapter.content.length;
  project.title = '跨模块完整流程';
  project.storyOutline = '两位旅者追查钟楼的秘密。';
  project.volumes = [{ ...volume, outline: '第一卷寻找钟楼。' }];
  project.chapters = [chapter]; project.characters = [hero, owner];
  await projectService.saveAggregate(project);
  return { project, chapter, hero, owner };
}

describe('V2 complete workflow across services', () => {
  it('protects edits, accepts AI with snapshots, reviews sourced memory, and exports a recoverable copy', async () => {
    const { project, chapter, hero, owner } = await draftFixture();
    const initialVersion = await versionService.createSnapshot(project.id, chapter.id, 'manual_snapshot');
    const stale = await candidateService.create({
      projectId: project.id, taskType: 'chapter_draft', targetType: 'chapter', targetId: chapter.id,
      payload: { content: '旧候选不得覆盖手动修改。' },
    });
    const edited = (await projectService.loadView(project.id))!;
    edited.chapters = edited.chapters.map(c => ({ ...c, content: c.content + '\n作者新增一句。' }));
    await projectService.saveAggregate(edited);
    await expect(candidateService.accept(stale.id)).rejects.toThrow();
    expect((await candidateService.get(stale.id))?.status).toBe('stale');
    expect((await projectService.loadView(project.id))!.chapters[0].content).toContain('作者新增一句');

    const finalText = '洛晴把银色钥匙藏在口袋。\n林枫来到钟楼门前。\n两人约定黎明再会。';
    const candidate = await candidateService.create({
      projectId: project.id, taskType: 'chapter_draft', targetType: 'chapter', targetId: chapter.id,
      payload: { content: finalText },
    });
    await candidateService.accept(candidate.id);
    const versions = await versionService.listByChapter(chapter.id);
    expect(versions.some(v => v.reason === 'before_ai_rewrite')).toBe(true);
    const accepted = versions.find(v => v.reason === 'accepted_ai_draft')!;
    expect(accepted.content).toBe(finalText);
    expect((await candidateService.get(candidate.id))?.acceptedVersionId).toBe(accepted.id);

    const quote = '洛晴把银色钥匙藏在口袋。';
    const anchor: SourceAnchor = {
      chapterId: chapter.id, documentVersionId: accepted.id, paragraphIndex: 0,
      startOffset: 0, endOffset: quote.length, quote, quoteHash: await sha256(quote),
    };
    const extraction = await candidateService.create({
      projectId: project.id, taskType: 'memory_extract', targetType: 'memory',
      payload: { proposals: [] },
    });
    const proposal = await memoryService.createProposal({
      projectId: project.id, candidateId: extraction.id, proposedRecordType: 'canon_fact',
      proposedPayload: { subjectEntityId: owner.id, predicate: 'owns', objectValue: '银色钥匙', importance: 'normal' },
      sources: [anchor],
    });
    await memoryService.reviewProposal(proposal.id, { action: 'accept' });
    const facts = await db.canonFacts.where('projectId').equals(project.id).toArray();
    expect(facts).toHaveLength(1);
    expect(facts[0].status).toBe('confirmed');
    const source = await retrievalService.getSourceExcerpt(facts[0].sourceIds[0]);
    expect(source?.text).toBe(quote);
    const hits = await retrievalService.searchExcerpts({ projectId: project.id, query: '银色钥匙' });
    expect(hits.some(hit => hit.documentVersionId === accepted.id)).toBe(true);
    const pack = await contextBuilder.buildContext({
      projectId: project.id, taskType: 'dialogue', chapterId: chapter.id,
      povEntityId: hero.id, participantEntityIds: [hero.id], userInstruction: '林枫询问去钟楼的路。',
      tokenBudget: 6000, reserveForOutput: 1000, disclosure: 'pov_only',
    });
    expect(pack.promptPreview).not.toContain('银色钥匙');
    expect(pack.budgetExceeded).toBe(false);

    const acquiredAtStoryTime = { timelineId: 'main', order: 2, label: '黎明', absolute: '06:00' };
    const knowledge = await memoryService.createProposal({
      projectId: project.id, candidateId: extraction.id, proposedRecordType: 'character_knowledge',
      proposedPayload: {
        characterEntityId: owner.id, targetFactId: facts[0].id, knowledgeStatus: 'confirmed',
        acquiredAtStoryTime, learnedFromEntityIds: [], confidence: 1,
      },
      sources: [anchor],
    });
    await memoryService.reviewProposal(knowledge.id, { action: 'accept' });
    const backup = await backupService.exportProject(project.id);
    const parsed = await backupService.parseBackup(JSON.stringify(backup));
    const imported = await backupService.importBackup(parsed.backup, { mode: 'copy' });
    const importedId = typeof imported === 'string' ? imported : (imported as { projectId: string }).projectId;
    expect(importedId).not.toBe(project.id);
    const copy = await backupService.exportProject(importedId);
    expect(copy.counts).toEqual(backup.counts);
    expect(copy.project.characterKnowledge[0]).toMatchObject({
      acquiredAtStoryTime, timelineId: 'main', storyOrder: 2, storyLabel: '黎明', storyAbsolute: '06:00',
      targetFactId: copy.project.canonFacts[0].id,
    });
    expect(copy.project.chapters[0].contentHash).toBe(backup.project.chapters[0].contentHash);
    expect(copy.project.chapters[0].id).not.toBe(chapter.id);
    expect(copy.project.canonFacts[0].subjectEntityId).not.toBe(owner.id);
    expect((await retrievalService.getSourceExcerpt(copy.project.canonFacts[0].sourceIds[0]))?.text).toBe(quote);

    const restored = await manuscriptService.restoreVersion(initialVersion);
    expect(restored.revision).toBeGreaterThan(accepted.revision);
    expect((await versionService.listByChapter(chapter.id)).some(v => v.id === accepted.id)).toBe(true);
    expect((await projectService.loadView(project.id))!.chapters[0].content).toBe((await versionService.getById(initialVersion))!.content);
  });
});
