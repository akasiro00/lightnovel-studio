import { afterEach, expect, it } from 'vitest';
import { db } from '../../src/database/db';
import { ProjectRepository } from '../../src/database/project-repository';
import { BackupService } from '../../src/services/backup-service';
import { characterPresets, applyCharacterPreset, mergeCharacterSuggestion } from '../../src/utils/character-presets';
import { makeCharacter, makeProject } from '../database/fixtures';
import { suggestAddress, voicePrompt, resolveAddress } from '../../src/utils/character-voice';
import { storyEntitySchema } from '../../src/database/schemas';

afterEach(async () => { await db.delete(); });

it('provides three bilingual auditions per distinct archetype', () => {
  expect(new Set(characterPresets.map(item => item.id)).size).toBeGreaterThanOrEqual(8);
  for (const preset of characterPresets) {
    expect(preset.lines).toHaveLength(3);
    const applied = applyCharacterPreset(makeCharacter(), preset);
    expect(applied.voice?.phrase).toBeTruthy();
    expect(voicePrompt(applied, 'ja')).toContain(applied.voice?.pronoun);
    for (const [zh, ja] of preset.lines) {
      expect(zh).toMatch(/\p{Script=Han}/u);
      expect(ja).toMatch(/[ぁ-んァ-ン]/);
    }
  }
});

it('preserves edits and locked blank fields on fill and AI suggestions', () => {
  const character = makeCharacter();
  character.publicFace = '紧张时话反而变多';
  character.lockedTraits = ['speech'];
  const next = applyCharacterPreset(character, characterPresets[0]);
  expect(next.publicFace).toBe(character.publicFace);
  expect(next.speech).toBe('');
  expect(next.voice).toBeUndefined();
  expect(next.goal).not.toBe('');
  expect(character.goal).toBe('');
  expect(mergeCharacterSuggestion(next, { speech: '改口', goal: '覆盖', id: '意外替换' })).toMatchObject({
    id: character.id, speech: '', goal: next.goal,
  });
});

it('keeps manual speech and makes the structured voice an explicit alternative', () => {
  const old = { ...makeCharacter(), speech: '以前の口調' };
  const person = applyCharacterPreset(old, characterPresets[0]);
  expect(person.voice).toBeUndefined();
  expect(voicePrompt(person, 'ja')).toBe(old.speech);
  const combined = applyCharacterPreset(makeCharacter(), characterPresets[0], characterPresets[6]);
  expect(combined.voice?.pronoun).toBe('俺');
  const voice = { ...combined.voice!, phrase: '特別な口癖', frequency: 'off' as const };
  expect(voicePrompt({ ...old, voice }, 'ja')).not.toMatch(/以前の口調|特別な口癖/);
  expect(voicePrompt({ ...old, voice: { ...voice, enabled: false } }, 'ja')).toBe(old.speech);
});

it('suggests a form only for a unique directed relationship and never invents a surname', () => {
  const target = { ...makeCharacter('t'), name: '佐藤 悠斗' };
  const source = { ...makeCharacter('s'), relations: [{ name: target.name, type: '同班同学', feeling: '暗恋' }] };
  expect(suggestAddress(source, target, [source, target])?.address).toBe('佐藤さん');
  expect(suggestAddress(source, target, [source, target, { ...target, id: 'other' }])).toBeUndefined();
  expect(suggestAddress(target, source, [source, target])).toBeUndefined();
  expect(source).not.toHaveProperty('addressRules');
});

it('uses the matching occasion, then the general rule; never falls back to private or future names', () => {
  const person = makeCharacter();
  const general = { targetId: 't', timelineId: 'main', from: 1, address: '佐藤さん' };
  person.addressRules = [general, { ...general, occasion: 'private', from: 4, address: '悠斗' },
    { ...general, occasion: 'private', from: 8, address: 'ゆう' }];
  const time = { timelineId: 'main', order: 6 };
  expect(resolveAddress(person, 't', time, 'private')).toBe('悠斗');
  expect(resolveAddress(person, 't', time, 'public')).toBe('佐藤さん');
  expect(resolveAddress(person, 't', time)).toBe('佐藤さん');
  expect(resolveAddress(person, 't', { ...time, order: 2 }, 'private')).toBe('佐藤さん');
  expect(resolveAddress(person, 't', { ...time, timelineId: 'elsewhere' }, 'private')).toBeUndefined();
});

it('round-trips applied traits and locks through a fresh project copy', async () => {
  await db.open();
  const repo = new ProjectRepository(db);
  const book = makeProject(1);
  const person = applyCharacterPreset(book.characters[0], characterPresets[1]);
  person.lockedTraits = ['speech'];
  person.addressRules = [{ targetId: 'second', timelineId: 'main', from: 1, address: '佐藤くん', occasion: 'public' }];
  book.characters = [person, { ...makeCharacter('second'), name: '佐藤' }];
  await repo.saveAggregate(book);
  const backup = new BackupService(db);
  const result = await backup.importBackup(await backup.exportProject(book.id), { mode: 'copy' });
  const copy = await backup.exportProject(result.projectId);
  const target = copy.project.entities.find(entity => entity.canonicalName === '佐藤');
  expect(target?.id).not.toBe('second');
  expect(copy.project.entities.find(entity => entity.canonicalName === person.name)?.profile).toMatchObject({
    speech: person.speech, lockedTraits: ['speech'], archetype: person.archetype,
    voice: person.voice,
    addressRules: [{ targetId: target?.id, timelineId: 'main', from: 1, address: '佐藤くん', occasion: 'public' }],
  });
  expect(storyEntitySchema.safeParse({ ...target, profile: { voice: { ...person.voice, frequency: 'invalid' } } }).success).toBe(false);
  expect(storyEntitySchema.safeParse({ ...target, profile: { addressRules: [{ ...person.addressRules[0], occasion: 'invalid' }] } }).success).toBe(false);
});
