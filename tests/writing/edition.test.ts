import { beforeEach, expect, it } from 'vitest';
import { db } from '../../src/database/db';
import { sha256Sync } from '../../src/database/hash';
import { ProjectRepository } from '../../src/database/project-repository';
import { BackupService } from '../../src/services/backup-service';
import { candidateService } from '../../src/services/candidate-service';
import { beginEdition, proposeEdition, acceptEdition, saveEdition, editionHistory } from '../../src/services/edition-service';
import { translationPrompt, reviewPrompt, readFindings, localWarnings } from '../../src/utils/edition-prompts';
import { makeProject } from '../database/fixtures';

const repo = new ProjectRepository(db);
const project = makeProject(1);
const chapter = project.chapters[0];
chapter.content = '雨停了。\n她没有接伞。';
const zh = chapter.content;
const ja = '雨がやんだ。\n彼女は傘を受け取らなかった。';
const begin = (id?: string) => beginEdition(project.id, chapter.id, zh, id);

beforeEach(async () => {
  await db.delete();
  await db.open();
  await repo.saveAggregate(project);
});

it('preserves new and legacy usage when copying a backup with pending editions', async () => {
  const usage = { inputTokens: 200, outputTokens: 40, cachedInputTokens: 80, cacheWriteTokens: 25, uncachedInputTokens: 95,
    reasoningTokens: 12, totalTokens: 240, partial: true };
  const old = { inputTokens: 30, outputTokens: 10 };
  const base = await begin();
  await proposeEdition(base, ja, 'natural', { usage });
  await proposeEdition(base, ja, 'faithful', { usage: old });
  const backups = new BackupService(db);
  const copy = await backups.importBackup(await backups.exportProject(project.id), { mode: 'copy' });
  const rows = await candidateService.list(copy.projectId, ['pending']);
  expect(rows.map(row => row.usage)).toEqual(expect.arrayContaining([usage, old]));
});

it('keeps the source intact, requires a separate approval, and restores by appending', async () => {
  const base = await begin();
  const candidate = await proposeEdition(base, ja, 'natural');
  expect(await editionHistory(project.id, chapter.id)).toHaveLength(0);
  await expect(candidateService.accept(candidate.id)).rejects.toThrow(/双语/);
  await expect(acceptEdition('foreign', candidate.id)).rejects.toThrow(/作品/);
  const first = await acceptEdition(project.id, candidate.id);
  expect((await acceptEdition(project.id, candidate.id)).id).toBe(first.id);
  const edit = await saveEdition(await begin(first.id), ja + '……');
  const restored = await saveEdition(await begin(edit.id), ja, first.id);
  expect(restored.revision).toBe(3);
  expect(restored.parentId).toBe(edit.id);
  expect((await db.chapters.get(chapter.id))?.content).toBe(zh);
  expect((await editionHistory(project.id, chapter.id)).map(row => row.content)).toEqual([ja, ja + '……', ja]);
});

it('blocks source drift, target drift and changed glossary between preview and acceptance', async () => {
  const base = await begin();
  const stale = await proposeEdition(base, ja, 'natural');
  const manual = await saveEdition(base, '手書き。');
  await expect(acceptEdition(project.id, stale.id)).rejects.toThrow(/变化|过期/);
  await expect(proposeEdition(base, ja, 'faithful')).rejects.toThrow(/变化/);
  const current = await begin(manual.id);
  const view = (await repo.loadView(project.id))!;
  view.glossary = [{ source: '伞', japanese: '傘', reading: '', category: 'other', locked: true, aliases: [], fromChapter: 1 }];
  await repo.saveAggregate(view);
  await expect(proposeEdition(current, ja, 'natural')).rejects.toThrow(/变化/);
  const next = await begin(manual.id);
  view.chapters[0].content = '她接了伞。';
  await repo.saveAggregate(view);
  await expect(saveEdition(next, ja)).rejects.toThrow(/变化/);
});

it('anchors a partial rewrite, remaps IDs in a copy and rejects broken source ranges', async () => {
  const first = await saveEdition(await begin(), ja);
  const base = await beginEdition(project.id, chapter.id, zh, first.id, { start: 5, end: zh.length }, { start: 7, end: ja.length });
  const c = await proposeEdition(base, '傘には手を伸ばさなかった。', 'natural');
  const next = await acceptEdition(project.id, c.id);
  expect(next.content).toBe(ja.slice(0, 7) + '傘には手を伸ばさなかった。');
  expect(next.source.quote).toBe('她没有接伞。');
  expect(next.source.paragraphIndex).toBe(1);
  const backups = new BackupService(db);
  const backup = await backups.exportProject(project.id);
  const copy = await backups.importBackup(backup, { mode: 'copy' });
  const data = (await backups.exportProject(copy.projectId)).project;
  expect(data.editionRevisions).toHaveLength(2);
  expect(data.editionRevisions.every(row => row.chapterId === data.chapters[0].id && row.source.documentVersionId !== next.source.documentVersionId)).toBe(true);
  backup.project.editionRevisions[0].source.startOffset = 2;
  await expect(backups.restoreExactBackup(backup)).rejects.toThrow(/锚点/);
});

it('restricts terminology to its reveal time and keeps the first editorial pass monolingual', () => {
  const term = { source: '伞', japanese: '秘密の傘', reading: '', category: 'other' as const, locked: true, aliases: [], fromChapter: 2 };
  expect(translationPrompt({ ...project, glossary: [term] }, chapter, zh, 'natural')).not.toContain(term.japanese);
  expect(translationPrompt(project, chapter, zh, 'natural', 'general', '', '', undefined, 'CUSTOM_TRANSLATOR_PROMPT')).toContain('CUSTOM_TRANSLATOR_PROMPT');
  expect(reviewPrompt('style', ja, zh)).not.toContain(zh);
  expect(reviewPrompt('fidelity', ja, zh)).toContain(zh);
  expect(localWarnings(zh, '傘を受け取った。', [])).not.toHaveLength(0);
  expect(() => readFindings('[{"quote":"不存在","reason":"疑点","replacement":"修订","risk":"high"}]', ja)).toThrow();
});

it('can accept a remapped pending proposal without modifying its original, and rejects forged offsets', async () => {
  const c = await proposeEdition(await begin(), ja, 'natural');
  const backups = new BackupService(db);
  const backup = await backups.exportProject(project.id);
  const copy = await backups.importBackup(backup, { mode: 'copy' });
  const pending = await db.aiCandidates.where('projectId').equals(copy.projectId).first();
  expect((await acceptEdition(copy.projectId, pending!.id)).content).toBe(ja);
  expect((await db.aiCandidates.get(c.id))?.status).toBe('pending');
  const payload = backup.project.aiCandidates[0].payload as {base: {range: {end: number}}};
  payload.base.range.end = 100;
  await expect(backups.importBackup(backup, { mode: 'copy' })).rejects.toThrow(/译稿/);
});

it('upgrades old backups without a revision table but refuses a truncated v4 backup', async () => {
  const backups = new BackupService(db);
  const backup = JSON.parse(JSON.stringify(await backups.exportProject(project.id)));
  delete backup.project.editionRevisions;
  delete backup.counts.editionRevisions;
  backup.checksum.value = sha256Sync(JSON.stringify(backup.project));
  await expect(backups.parseBackup(JSON.stringify(backup))).rejects.toThrow(/译稿/);
  backup.schemaVersion = 3;
  const parsed = await backups.parseBackup(JSON.stringify(backup));
  expect(parsed.backup.project.editionRevisions).toEqual([]);
  expect(parsed.warnings).toEqual([]);
});
