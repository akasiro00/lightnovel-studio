import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import ts from 'typescript';

const asModule = code => 'data:text/javascript;base64,' + Buffer.from(code).toString('base64');
async function compiled(path) {
  return ts.transpileModule(await readFile(new URL(path, import.meta.url), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2020 },
  }).outputText;
}
const storageCode = await compiled('../src/storage.ts');
const storageUrl = asModule(storageCode);
const { normalizeProject, newProject, newChapter, newVolume, storage } = await import(storageUrl);
const planningCode = (await compiled('../src/planning.ts')).replace("'./storage'", JSON.stringify(storageUrl));
const { mergeVolumeOutlines, orderChapters, volumeOutlineSlots, updateStoryOutline, updateVolumePlan, confirmAllOutlinesReviewed, confirmVolumeOutlinesReviewed, getStaleOutlineSummary } = await import(asModule(planningCode));
const values = new Map();
globalThis.localStorage = { getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value), removeItem: key => values.delete(key) };

test('legacy flat chapters migrate into a stable first volume without losing manuscripts or scenes', () => {
  const original = newProject();
  delete original.storyOutline; delete original.volumes;
  const chapter = { ...newChapter(1), summary: '旧章纲', content: '已有正文', scenes: [{ id: 'scene', events: '已有场景' }] };
  delete chapter.volumeId;
  original.chapters = [chapter];
  const first = normalizeProject(original), second = normalizeProject(original);
  assert.equal(first.storyOutline, '');
  assert.equal(first.volumes.length, 1);
  assert.equal(first.volumes[0].id, second.volumes[0].id);
  assert.equal(first.chapters[0].volumeId, first.volumes[0].id);
  assert.deepEqual({ ...first.chapters[0], volumeId: undefined }, { ...chapter, volumeId: undefined });
  assert.deepEqual(normalizeProject(first), first);
  assert.equal(original.volumes, undefined);
});

test('three outline levels persist independently and survive reload', () => {
  values.clear();
  const project = newProject(), volume = newVolume(1, 3);
  project.storyOutline = '全书主线与结局';
  project.volumes = [{ ...volume, outline: '第一卷核心冲突' }];
  project.chapters = [{ ...newChapter(1, volume.id), summary: '本章事件和伏笔', content: '已有正文' }];
  storage.save(project);
  const loaded = storage.getAll()[0];
  assert.equal(loaded.storyOutline, project.storyOutline);
  assert.equal(loaded.volumes[0].outline, '第一卷核心冲突');
  assert.equal(loaded.chapters[0].summary, '本章事件和伏笔');
  storage.save({ ...loaded, storyOutline: '修改全书脉络' });
  const reloaded = storage.getAll()[0];
  assert.equal(reloaded.volumes[0].outline, '第一卷核心冲突');
  assert.deepEqual(reloaded.chapters, project.chapters);
});

test('volume checkpoints and chapter rewrites preserve other volumes, stable IDs, prose and scenes', () => {
  const project = newProject(), first = newVolume(1, 2), second = newVolume(2, 1);
  project.volumes = [first, second];
  const one = { ...newChapter(1, first.id), summary: '手填章纲', content: '不能丢失的正文', scenes: [{ id: 's' }] };
  const two = { ...newChapter(2, second.id), summary: '第二卷手填章纲' };
  project.chapters = [one, two];
  const updated = mergeVolumeOutlines(project, first.id, [{ number: 2, title: '新增', summary: '新增章纲' }]);
  assert.deepEqual(updated.chapters.map(c => c.volumeId), [first.id, first.id, second.id]);
  assert.deepEqual(updated.chapters.map(c => c.number), [1, 2, 3]);
  assert.deepEqual(updated.chapters[0], one);
  assert.equal(updated.chapters[2].id, two.id);
  assert.equal(updated.chapters[2].summary, two.summary);
  const rewritten = mergeVolumeOutlines(updated, first.id, [{ number: 1, title: '新标题', summary: '重写章纲' }]);
  assert.equal(rewritten.chapters[0].id, one.id);
  assert.equal(rewritten.chapters[0].content, one.content);
  assert.deepEqual(rewritten.chapters[0].scenes, one.scenes);
  assert.deepEqual(volumeOutlineSlots(rewritten, first.id).map(c => c.number), [1, 2]);
  assert.equal(project.chapters.length, 2);
  const moved = { ...rewritten, chapters: rewritten.chapters.map(c => c.id === one.id ? { ...c, volumeId: second.id } : c) };
  assert.deepEqual(orderChapters(moved).map(c => c.volumeId), [first.id, second.id, second.id]);
});

test('upstream edits mark descendants for review without changing their content', () => {
  const project = newProject(), volume = { ...newVolume(1), outline: '已有卷纲' };
  const chapter = { ...newChapter(1, volume.id), summary: '已有章纲', content: '已有正文' };
  project.volumes = [volume]; project.chapters = [chapter];
  const changed = updateStoryOutline(project, '新总纲');
  assert.equal(changed.volumes[0].outlineStale, true);
  assert.equal(changed.chapters[0].outlineStale, true);
  assert.equal(changed.chapters[0].content, '已有正文');
  const reviewed = updateVolumePlan(changed, volume.id, { outlineStale: false });
  assert.equal(reviewed.volumes[0].outlineStale, false);
  assert.equal(reviewed.chapters[0].outlineStale, true);
  const sameRewrite = mergeVolumeOutlines(reviewed, volume.id, [{ number: 1, title: chapter.title, summary: chapter.summary }]);
  assert.equal(sameRewrite.chapters[0].outlineStale, false);
  assert.equal(sameRewrite.chapters[0].content, chapter.content);
  const replanned = updateVolumePlan(project, volume.id, { outline: '新卷纲' });
  assert.equal(replanned.chapters[0].outlineStale, true);
  assert.equal(project.chapters[0].outlineStale, undefined);
});

test('stale outline helpers summarize and confirm volume or project without mutating content', () => {
  const project = newProject();
  const v1 = { ...newVolume(1), outline: '第一卷卷纲' };
  const v2 = { ...newVolume(2), outline: '第二卷卷纲' };
  const c1 = { ...newChapter(1, v1.id), summary: '第一章章纲', content: '第一章正文', scenes: [{ id: 's1', title: '场景1', location: '', time: '', pov: '', characters: '', events: '', emotion: '', keyDialogue: '', foreshadowing: '' }] };
  const c2 = { ...newChapter(2, v2.id), summary: '第二章章纲', content: '第二章正文' };
  project.volumes = [v1, v2];
  project.chapters = [c1, c2];

  const changed = updateStoryOutline(project, '调整后的总纲');
  const summaryAfterStory = getStaleOutlineSummary(changed);
  assert.deepEqual(summaryAfterStory, {
    staleVolumeIds: [v1.id, v2.id],
    staleChapterIds: [c1.id, c2.id],
    hasStale: true,
  });

  const v1Confirmed = confirmVolumeOutlinesReviewed(changed, v1.id, true);
  assert.equal(v1Confirmed.volumes[0].outlineStale, false);
  assert.equal(v1Confirmed.chapters[0].outlineStale, false);
  assert.equal(v1Confirmed.volumes[1].outlineStale, true);
  assert.equal(v1Confirmed.chapters[1].outlineStale, true);
  assert.equal(v1Confirmed.volumes[0].outline, '第一卷卷纲');
  assert.equal(v1Confirmed.chapters[0].summary, '第一章章纲');
  assert.equal(v1Confirmed.chapters[0].content, '第一章正文');
  assert.deepEqual(v1Confirmed.chapters[0].scenes, c1.scenes);

  const allConfirmed = confirmAllOutlinesReviewed(changed);
  assert.deepEqual(getStaleOutlineSummary(allConfirmed), {
    staleVolumeIds: [],
    staleChapterIds: [],
    hasStale: false,
  });
  assert.equal(allConfirmed.volumes[1].outline, '第二卷卷纲');
  assert.equal(allConfirmed.chapters[1].content, '第二章正文');
});
