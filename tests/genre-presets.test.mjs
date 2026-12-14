import assert from 'node:assert/strict';
import test from 'node:test';
import {
  BUILT_IN_GENRE_PRESETS,
  GENRE_CATEGORY_META,
  applyGenrePresetToProject,
  buildGenrePlanningDirective,
  buildGenreWorldGuidance,
  composeGenrePlannerDirective,
  findGenrePreset,
  getProjectSubversionOps,
  toggleProjectSubversion,
  addCustomSubversionOp,
  removeCustomSubversionOp,
  getGenreAccentColor,
  getGenreDisplayLabel,
  getGenresByCategory,
} from '../src/utils/genre-presets.ts';
import {
  BUILT_IN_WRITING_SKILLS,
  BUILT_IN_WRITING_STYLES,
} from '../src/utils/prompt-presets.ts';

function makeProject(overrides = {}) {
  return {
    id: 'p-test',
    title: '新建作品',
    genre: '轻小说',
    lang: 'zh',
    theme: '',
    summary: '',
    storyOutline: '',
    volumes: [],
    emotionCurve: '',
    targetLength: '100000',
    world: { overview: '', geography: '', organizations: '', magicSystem: '', constraints: '', era: '', notes: '' },
    characters: [],
    chapters: [],
    foreshadowing: '',
    createdAt: '2026-12-09T00:00:00.000Z',
    updatedAt: '2026-12-09T00:00:00.000Z',
    ...overrides,
  };
}

const LEGACY_GENRES = [
  '轻小说', '玄幻', '言情', '都市', '悬疑', '科幻', '历史', '武侠', '奇幻',
  '異世界転生', '魔法学園', '剣と魔法', 'ラブコメ', 'ハーレム', '能力バトル',
  'ダンジョン攻略', 'VRゲーム', '悪役令嬢', 'チート無双', '日常系', '転生悪魔', 'ざまぁ系',
];

test('built-in genre catalog covers all categories, deep jp_core templates, and valid prompt references', () => {
  const categories = Object.keys(GENRE_CATEGORY_META);
  assert.deepEqual(categories, ['jp_core', 'jp_classic', 'general']);

  const jpCore = getGenresByCategory('jp_core');
  assert.equal(jpCore.length, 7);
  assert.deepEqual(
    jpCore.map(item => item.id),
    [
      'isekai-fantasy',
      'villainess-engagement',
      'banished-slowlife',
      'modern-dungeon-stream',
      'modern-romcom',
      'cozy-mystery',
      'mockumentary-horror',
    ],
  );
  assert.equal(getGenresByCategory('jp_classic').length, 9);
  assert.equal(getGenresByCategory('general').length, 9);
  assert.equal(getGenresByCategory().length, BUILT_IN_GENRE_PRESETS.length);

  const ids = new Set();
  const values = new Set();
  const validStyleIds = new Set(BUILT_IN_WRITING_STYLES.map(s => s.id));
  const validSkillIds = new Set(BUILT_IN_WRITING_SKILLS.map(s => s.id));

  for (const preset of BUILT_IN_GENRE_PRESETS) {
    assert.ok(preset.id.trim().length > 0);
    assert.ok(!ids.has(preset.id), `duplicate genre preset id: ${preset.id}`);
    ids.add(preset.id);

    assert.ok(preset.value.trim().length > 0);
    assert.ok(!values.has(preset.value), `duplicate genre value: ${preset.value}`);
    values.add(preset.value);

    assert.match(preset.accentColor, /^#[0-9a-fA-F]{6}$/);
    assert.ok(preset.plotSlots.length >= 3);
    assert.ok(preset.subversionOps.length >= 2);
    assert.ok(preset.plannerDirectiveZh.trim().length > 0);
    assert.ok(preset.plannerDirectiveJa.trim().length > 0);

    if (preset.recommendedStyleId) {
      assert.ok(
        validStyleIds.has(preset.recommendedStyleId),
        `unknown style id ${preset.recommendedStyleId} on ${preset.id}`,
      );
    }
    for (const skillId of preset.recommendedSkillIds) {
      assert.ok(
        validSkillIds.has(skillId),
        `unknown skill id ${skillId} on ${preset.id}`,
      );
    }
  }
});

test('all legacy genre strings and bilingual aliases resolve cleanly with safe custom fallback', () => {
  for (const legacy of LEGACY_GENRES) {
    const matched = findGenrePreset(legacy);
    assert.ok(matched, `legacy genre not found: ${legacy}`);
    assert.match(getGenreAccentColor(legacy), /^#[0-9a-fA-F]{6}$/);
  }

  assert.equal(findGenrePreset('恶役千金')?.id, 'villainess-engagement');
  assert.equal(findGenrePreset('  追放流  ')?.id, 'banished-slowlife');
  assert.equal(findGenrePreset('伪纪录片恐怖')?.id, 'mockumentary-horror');
  assert.equal(getGenreDisplayLabel('悪役令嬢', 'zh'), '恶役令嬢与婚约破弃');
  assert.equal(getGenreDisplayLabel('悪役令嬢', 'ja'), '悪役令嬢・婚約破棄');

  assert.equal(findGenrePreset('克苏鲁蒸汽朋克'), undefined);
  assert.equal(getGenreAccentColor('克苏鲁蒸汽朋克'), '#e11d5a');
  assert.equal(getGenreDisplayLabel('克苏鲁蒸汽朋克', 'zh'), '克苏鲁蒸汽朋克');
});

test('planning and world directives build bilingual guidance and compose cleanly', () => {
  const zhPlan = buildGenrePlanningDirective('日常ミステリー', 'zh');
  assert.match(zhPlan, /题材结构蓝图/);
  assert.match(zhPlan, /真相逆算/);

  const jaPlan = buildGenrePlanningDirective('悪役令嬢', 'ja');
  assert.match(jaPlan, /ジャンル構造設計ガイド/);
  assert.match(jaPlan, /婚約破棄/);

  assert.equal(buildGenrePlanningDirective('未知自创流派', 'zh'), '');
  assert.equal(buildGenreWorldGuidance('未知自创流派', 'ja'), '');

  const combined = composeGenrePlannerDirective('注重群像刻画。', '追放・スローライフ', 'zh');
  assert.match(combined, /^注重群像刻画。\n\n【题材结构蓝图/);
  assert.equal(composeGenrePlannerDirective('', '日常ミステリー', 'zh'), zhPlan);
  assert.equal(composeGenrePlannerDirective('只保留基础规则', '自定义', 'zh'), '只保留基础规则');

  const jaWorld = buildGenreWorldGuidance('ダンジョン攻略', 'ja');
  assert.match(jaWorld, /ジャンル「現代ダンジョン・配信」/);
});

test('applyGenrePresetToProject updates genre, fills only empty starter fields, and appends subversion idempotently', () => {
  const preset = findGenrePreset('villainess-engagement');
  assert.ok(preset);

  const blankProject = makeProject();
  const filled = applyGenrePresetToProject(blankProject, preset, {
    fillEmptyFields: true,
    syncLang: true,
    appendSubversion: preset.subversionOps[0],
  });
  assert.equal(filled.genre, '悪役令嬢');
  assert.equal(filled.lang, 'ja');
  assert.equal(filled.theme, preset.starterTheme);
  assert.equal(filled.emotionCurve, preset.starterEmotionCurve);
  assert.equal(filled.world.constraints, preset.starterWorldConstraints);
  assert.equal(filled.summary, `反套路设定：${preset.subversionOps[0]}`);

  const twice = applyGenrePresetToProject(filled, preset, {
    appendSubversion: preset.subversionOps[0],
  });
  assert.equal(twice.summary, filled.summary);

  const authored = makeProject({
    theme: '作者自定主题',
    emotionCurve: '作者自定曲线',
    world: { overview: '', geography: '', organizations: '', magicSystem: '', constraints: '作者自定禁用词', era: '', notes: '' },
    summary: '原有概念',
  });
  const preserved = applyGenrePresetToProject(authored, preset, {
    fillEmptyFields: true,
    appendSubversion: preset.subversionOps[1],
  });
  assert.equal(preserved.theme, '作者自定主题');
  assert.equal(preserved.emotionCurve, '作者自定曲线');
  assert.equal(preserved.world.constraints, '作者自定禁用词');
  assert.equal(preserved.summary, `原有概念\n反套路设定：${preset.subversionOps[1]}`);
});

test('subversion operators toggle cleanly and custom operators are reusable per project', () => {
  const concept = '主角要找到失踪的姐姐。\n补充：不要把配角写成工具人。';
  const project = makeProject({ summary: concept });
  const operator = '误会不靠角色故意隐瞒推进';

  const added = toggleProjectSubversion(project, operator);
  assert.equal(added.summary, concept);
  assert.deepEqual(getProjectSubversionOps(added), [operator]);
  const removed = toggleProjectSubversion(added, operator);
  assert.equal(removed.summary, concept);
  assert.deepEqual(getProjectSubversionOps(removed), []);

  const extended = toggleProjectSubversion(added, '其他自定义方向');
  assert.deepEqual(getProjectSubversionOps(extended), [operator, '其他自定义方向']);
  const custom = addCustomSubversionOp(extended, '  让配角拥有独立目标  ');
  assert.deepEqual(custom.customSubversionOps, ['让配角拥有独立目标']);
  assert.equal(addCustomSubversionOp(custom, '让配角拥有独立目标').customSubversionOps.length, 1);
  const activeCustom = toggleProjectSubversion(custom, '让配角拥有独立目标');
  const deleted = removeCustomSubversionOp(activeCustom, '让配角拥有独立目标');
  assert.deepEqual(deleted.customSubversionOps, []);
  assert.deepEqual(getProjectSubversionOps(deleted), [operator, '其他自定义方向']);
});

test('legacy selected subversions are read and removed without changing surrounding concept text', () => {
  const summary = '开场在雨夜。\r\n反套路设定：不靠隐瞒制造误会\r\n结尾留下选择。';
  const project = makeProject({ summary });
  assert.deepEqual(getProjectSubversionOps(project), ['不靠隐瞒制造误会']);
  const next = toggleProjectSubversion(project, '不靠隐瞒制造误会');
  assert.equal(next.summary, '开场在雨夜。\r\n结尾留下选择。');
  assert.deepEqual(next.subversionOps, []);
});
