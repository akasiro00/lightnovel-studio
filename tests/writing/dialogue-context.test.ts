import { beforeEach, expect, it, vi } from 'vitest';
import { db } from '../../src/database/db';
import { ProjectRepository } from '../../src/database/project-repository';
import { generateDialogue, generateScene, continueWriting, resolveWritingFocus, rewriteSelection } from '../../src/generation';
import { draftSection, draftWebEpisode } from '../../src/services/section-writer';
import { gen } from '../../src/llm';
import { contextBuilder } from '../../src/services/context-builder';
import { captureWritingBase, checkWritingBase } from '../../src/services/ai-candidate-helpers';
import { versionService } from '../../src/services/version-service';
import { makeCharacter, makeProject } from '../database/fixtures';
import { applyCharacterPreset, characterPresets } from '../../src/utils/character-presets';

vi.mock('../../src/llm', () => ({ gen: vi.fn(async () => '「……佐藤くんは？」') }));

function umbrella() {
  const book = makeProject(1);
  book.lang = 'ja';
  book.characters = [
    { ...makeCharacter('yuto'), name: '悠斗', role: '主角' },
    { ...makeCharacter('minase'), name: '水瀬', speech: '佐藤くん', privateFace: '不可透露的拒绝原因' },
  ];
  const chapter = book.chapters[0];
  chapter.content = '傘を差し出した。';
  Object.assign(chapter.scenes[0], { pov: '悠斗', povEntityId: 'yuto', characters: '悠斗、水瀬' });
  return book;
}

beforeEach(async () => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
  await db.delete();
  await db.open();
});

it('only changes the tail of a dialogue request when the author instruction alone changes', async () => {
  const book = umbrella();
  book.writingSamples = { ja: '息をひそめる。'.repeat(100) };
  await new ProjectRepository(db).saveAggregate(book);
  for (const instruction of ['递伞', '还伞']) await generateDialogue(book, '水瀬', instruction, book.chapters[0]);
  const [a, b] = vi.mocked(gen).mock.calls.map(call => call[0]);
  expect(a.indexOf('递伞')).toBeGreaterThan(a.indexOf('傘を差し出した。'));
  expect(a.indexOf('息をひそめる。')).toBeLessThan(a.indexOf('傘を差し出した。'));
  expect(a.slice(0, a.indexOf('递伞'))).toBe(b.slice(0, b.indexOf('还伞')));
  expect(a.match(/递伞/g)).toHaveLength(1);
});

it('keeps the narrator separate from the speaker in the final request', async () => {
  const book = umbrella();
  await new ProjectRepository(db).saveAggregate(book);
  const build = vi.spyOn(contextBuilder, 'buildContext');
  await generateDialogue(book, '水瀬', '没接伞，不解释原因', book.chapters[0]);
  expect(build.mock.calls[0][0]).toMatchObject({ povEntityId: 'yuto', disclosure: 'pov_only', sceneId: 'scene-1' });
  expect(build.mock.calls[0][0].participantEntityIds).toContain('minase');
  const prompt = vi.mocked(gen).mock.calls[0][0];
  expect(prompt).toContain('佐藤くん');
  expect(prompt).toContain('悠斗');
  expect(prompt).not.toContain('不可透露的拒绝原因');
});

it('reviews the actual writing request before sending; optional context can only be removed', async () => {
  const book = umbrella();
  book.writingSamples = { ja: '小さな音が、ひとつ。', zh: '中文样本不混入' };
  await new ProjectRepository(db).saveAggregate(book);
  let approved = '';
  await generateDialogue(book, '水瀬', '递伞', book.chapters[0], 'pov_only', undefined, undefined, '【文体】一人称', {
    review: async review => {
      expect(gen).not.toHaveBeenCalled();
      expect(review.items.some(item => item.text.includes('不可透露的拒绝原因'))).toBe(false);
      const id = review.items.find(item => item.text.includes('傘を差し出した。'))!.id;
      expect(review.preview([]).prompt).toContain('傘を差し出した。');
      const revised = review.preview([id, 'unknown-id']);
      expect(revised.prompt).not.toContain('傘を差し出した。');
      expect(revised.prompt).toContain('【文体】一人称');
      expect(revised.prompt).toContain(book.writingSamples!.ja);
      expect(revised.prompt).not.toContain(book.writingSamples!.zh);
      expect(revised.prompt).toContain('pov_only');
      approved = revised.prompt;
      return [id];
    },
  });
  expect(vi.mocked(gen).mock.calls[0][0]).toBe(approved);
});

it('cancelling a section review stops before model dispatch', async () => {
  const book = umbrella();
  await new ProjectRepository(db).saveAggregate(book);
  await expect(draftSection(book, book.chapters[0], 'scene-1', {
    disclosure: 'pov_only', timeOverride: { review: async () => null },
  })).rejects.toMatchObject({ name: 'AbortError' });
  expect(gen).not.toHaveBeenCalled();
});

it('keeps excluded text, other scenes and undisclosed plans out of the section request', async () => {
  const book = umbrella();
  const chapter = book.chapters[0];
  chapter.scenes[0].foreshadowing = '秘密の手紙';
  chapter.scenes.push({ ...chapter.scenes[0], id: 'later', title: '明日の告白', events: '手紙を開ける' });
  await new ProjectRepository(db).saveAggregate(book);
  await draftSection(book, chapter, 'scene-1', {
    disclosure: 'pov_only', povEntityId: 'minase',
    timeOverride: { review: async review => review.items.filter(row => row.text.includes('傘を差し出した。')).map(row => row.id) },
  });
  const prompt = vi.mocked(gen).mock.calls[0][0];
  expect(prompt).not.toMatch(/傘を差し出した。|秘密の手紙|明日の告白|手紙を開ける|視点：悠斗/);
  expect(prompt).toContain('視点：水瀬');
});

it('does not append unfiltered previous episodes to the reviewed web draft', async () => {
  const book = umbrella();
  const chapter = book.chapters[0];
  chapter.scenes = [];
  await new ProjectRepository(db).saveAggregate(book);
  await draftWebEpisode(book, chapter, {
    disclosure: 'pov_only', povEntityId: 'yuto', prevChapterContent: '旧稿の秘密', recentChapterSummaries: ['非公開の要約'],
    timeOverride: { review: async () => [] },
  });
  expect(vi.mocked(gen).mock.calls[0][0]).not.toMatch(/旧稿の秘密|非公開の要約/);
});

it('honors a Chinese first person scene and enforces the complete request budget', async () => {
  const book = umbrella();
  book.lang = 'zh';
  await new ProjectRepository(db).saveAggregate(book);
  await generateScene(book, '递伞', book.chapters[0], 'pov_only', undefined, undefined, undefined, '第一人称');
  const prompt = vi.mocked(gen).mock.calls[0][0];
  expect(prompt).toContain('第一人称');
  expect(prompt).not.toMatch(/第三人称过去时|1-2个比喻/);
  await expect(continueWriting(book, book.chapters[0], '续写', 'pov_only', undefined, undefined, undefined,
    '长指令'.repeat(3000), { inputBudget: 2000 })).rejects.toThrow(/预算/);
  expect(gen).toHaveBeenCalledTimes(1);
});

it('does not guess a scene, narrator or duplicate speaker', async () => {
  const book = umbrella();
  const chapter = book.chapters[0];
  const run = () => generateDialogue(book, '水瀬', '下雨了', chapter);
  chapter.scenes.push({ ...chapter.scenes[0], id: 'other' });
  await expect(run()).rejects.toThrow(/场景/);
  chapter.scenes = [];
  await expect(run()).rejects.toThrow(/视角/);
  book.characters.push({ ...book.characters[1], id: 'other' });
  await expect(run()).rejects.toThrow(/同名/);
  expect(gen).not.toHaveBeenCalled();
});

it('rejects a review after the saved text changes, even if a later revision restores that text', async () => {
  const book = umbrella();
  const chapter = book.chapters[0];
  const repository = new ProjectRepository(db);
  await repository.saveAggregate(book);
  const base = await captureWritingBase(book.id, chapter);
  await checkWritingBase(base);
  await expect(captureWritingBase('other', chapter)).rejects.toThrow(/作品/);
  const content = chapter.content;
  chapter.content = '別の結末。';
  await repository.saveAggregate(book);
  await expect(checkWritingBase(base)).rejects.toThrow(/已变化/);
  chapter.content = content;
  await repository.saveAggregate(book);
  await versionService.createSnapshot(book, chapter.id, 'manual_snapshot');
  await expect(checkWritingBase(base)).rejects.toThrow(/已变化/);
});

it('uses the next scene’s own focus; only an explicit choice resolves an ambiguous name', () => {
  const book = umbrella();
  const chapter = book.chapters[0];
  chapter.scenes.push({ ...chapter.scenes[0], id: 'next', pov: '水瀬', povEntityId: 'minase' });
  const input = { disclosure: 'pov_only', sceneId: 'next' } as const;
  expect(resolveWritingFocus(book, chapter, input).narrator?.id).toBe('minase');
  book.characters.push({ ...book.characters[1], id: 'other' });
  delete chapter.scenes[1].povEntityId;
  expect(resolveWritingFocus(book, chapter, input).issue).toContain('视角');
  expect(resolveWritingFocus(book, chapter, { ...input, povEntityId: 'other' }).narrator?.id).toBe('other');
  expect(resolveWritingFocus(book, chapter, { ...input, povEntityId: 'foreign' }).issue).toContain('视角');
});

it('selects the directed name active at the flashback, not a future nickname', async () => {
  const book = umbrella();
  const chapter = book.chapters[0];
  book.characters[1].speech = '短句';
  book.characters[1].addressRules = [
    { targetId: 'yuto', timelineId: 'main', from: 1, address: '佐藤くん' },
    { targetId: 'yuto', timelineId: 'main', from: 4, address: 'ユウちゃん' },
    { targetId: 'yuto', timelineId: 'elsewhere', from: 1, address: '另一条线' },
  ];
  await new ProjectRepository(db).saveAggregate(book);
  for (const order of [8, 2]) {
    await generateDialogue(book, '水瀬', '递伞', chapter, 'pov_only', undefined, undefined, undefined,
      { storyTime: { timelineId: 'main', order }, isFlashback: order === 2 });
  }
  const [now, earlier] = vi.mocked(gen).mock.calls.map(([prompt]) => prompt);
  expect(now).toContain('ユウちゃん');
  expect(earlier).toContain('佐藤くん');
  expect(earlier).not.toMatch(/ユウちゃん|另一条线/);
});

it('uses the same confirmed voice and occasion in dialogue, continuation and sections without importing unrelated speakers', async () => {
  const book = umbrella();
  const chapter = book.chapters[0];
  chapter.scenes[0].participantEntityIds = ['yuto', 'minase'];
  const speaker = applyCharacterPreset({ ...book.characters[1], speech: '' }, characterPresets[6]);
  speaker.speech = '使わない旧口調';
  speaker.addressRules = [
    { targetId: 'yuto', timelineId: 'main', from: 1, address: '佐藤先輩', occasion: 'public' },
    { targetId: 'yuto', timelineId: 'main', from: 1, address: 'ゆうちゃん', occasion: 'private' },
  ];
  book.characters[1] = speaker;
  book.characters.push({ ...makeCharacter('else'), speech: '別の場面の口調' });
  await new ProjectRepository(db).saveAggregate(book);
  await generateDialogue(book, '水瀬', '递伞', chapter, 'pov_only', undefined, undefined, undefined, { occasion: 'public' });
  await continueWriting(book, chapter, '接着写', 'pov_only', undefined, undefined, undefined, undefined, { occasion: 'private' });
  await draftSection(book, chapter, 'scene-1', { disclosure: 'pov_only', timeOverride: { occasion: 'private' } });
  await rewriteSelection(book, chapter, chapter.content, '保留语气', 'pov_only', undefined, undefined, undefined, undefined, { occasion: 'private' });
  await draftWebEpisode(book, chapter, { disclosure: 'pov_only', timeOverride: { occasion: 'private' } });
  await generateScene(book, '递伞', chapter, 'pov_only', undefined, undefined, undefined, undefined, {
    occasion: 'private', review: async review => {
      expect(review.voiceNotes).toContain('ゆうちゃん');
      expect(review.preview(review.items.map(row => row.id)).prompt).toContain(review.voiceNotes);
      return [];
    },
  });
  const [dialogue, ...others] = vi.mocked(gen).mock.calls.map(([prompt]) => prompt);
  expect(others).toHaveLength(5);
  expect(dialogue).toContain('佐藤先輩');
  expect(dialogue).not.toContain('ゆうちゃん');
  for (const prompt of others) {
    expect(prompt).toContain('ゆうちゃん');
    expect(prompt).not.toContain('佐藤先輩');
  }
  for (const prompt of [dialogue, ...others]) {
    expect(prompt).toContain('俺');
    expect(prompt).not.toMatch(/使わない旧口調|別の場面の口調|不可透露的拒绝原因/);
  }
});
