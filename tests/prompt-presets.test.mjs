import assert from 'node:assert/strict';
import test from 'node:test';
import {
  BUILT_IN_PROMPTS,
  BUILT_IN_WRITING_SKILLS,
  BUILT_IN_WRITING_STYLES,
  composeWritingDirectives,
  emptyPromptScopeData,
  getEffectiveRolePromptText,
  getLocalizedSkillPrompt,
  getLocalizedStylePrompt,
  mergePromptWorkspace,
} from '../src/utils/prompt-presets.ts';

test('built-in prompts, Japanese light novel styles, and writing skills cover all five roles', () => {
  const roles = new Set(BUILT_IN_PROMPTS.map(item => item.role));
  assert.deepEqual([...roles].sort(), ['planner', 'reviewer', 'translator', 'validator', 'writer']);
  assert.equal(BUILT_IN_WRITING_STYLES.length, 6);
  assert.equal(BUILT_IN_WRITING_SKILLS.length, 8);

  for (const style of BUILT_IN_WRITING_STYLES) {
    assert.ok(getLocalizedStylePrompt(style, 'zh').length > 0);
    assert.ok(getLocalizedStylePrompt(style, 'ja').length > 0);
  }
  for (const skill of BUILT_IN_WRITING_SKILLS) {
    assert.ok(getLocalizedSkillPrompt(skill, 'zh').length > 0);
    assert.ok(getLocalizedSkillPrompt(skill, 'ja').length > 0);
  }
});

test('mergePromptWorkspace prioritizes project overrides and selections over global defaults', () => {
  const globalData = emptyPromptScopeData();
  globalData.selection.activeStyleId = 'style-bunko-classic';
  globalData.selection.activeSkillIds = ['skill-show-dont-tell'];
  globalData.promptOverrides['writer-ln-default'] = {
    content: '全局自定义作家方针',
    contentJa: 'グローバル独自作家方針',
  };

  const projectData = emptyPromptScopeData();
  projectData.selection.activeStyleId = 'style-narou-web';
  projectData.selection.activeSkillIds = ['skill-jp-typography', 'skill-cliffhanger'];
  projectData.selection.narrativeVoice = 'first_ore';
  projectData.promptOverrides['writer-ln-default'] = {
    content: '本作专属作家方针',
    contentJa: '本作専用の作家方針',
  };

  const mergedJa = mergePromptWorkspace(globalData, projectData, 'ja');
  assert.equal(mergedJa.activeStyleId, 'style-narou-web');
  assert.deepEqual(mergedJa.activeSkillIds, ['skill-jp-typography', 'skill-cliffhanger']);
  assert.equal(mergedJa.narrativeVoice, 'first_ore');
  assert.equal(getEffectiveRolePromptText(mergedJa, 'writer', 'ja'), '本作専用の作家方針');

  const mergedZh = mergePromptWorkspace(globalData, projectData, 'zh');
  assert.equal(getEffectiveRolePromptText(mergedZh, 'writer', 'zh'), '本作专属作家方针');
});

test('composeWritingDirectives renders bilingual structured sections cleanly and skips empty pieces', () => {
  const style = BUILT_IN_WRITING_STYLES.find(item => item.id === 'style-romcom-banter');
  const skills = BUILT_IN_WRITING_SKILLS.filter(item => ['skill-jp-typography', 'skill-dialogue-voice'].includes(item.id));

  const jaDirectives = composeWritingDirectives({
    writerPrompt: 'テンポ重視で会話を回す。',
    style,
    skills,
    narrativeVoice: 'first_boku',
    lang: 'ja',
  });
  assert.match(jaDirectives, /【作家基本方針】/);
  assert.match(jaDirectives, /【採用文体：ラブコメ・掛け合い特化】/);
  assert.match(jaDirectives, /【人称・視点指定】/);
  assert.match(jaDirectives, /一人称「僕」/);
  assert.match(jaDirectives, /【適用執筆スキル】/);
  assert.match(jaDirectives, /三点リーダー/);

  const zhDirectives = composeWritingDirectives({
    writerPrompt: '重视悬念和动作镜头。',
    skills: [],
    lang: 'zh',
  });
  assert.match(zhDirectives, /【作家核心设定】/);
  assert.doesNotMatch(zhDirectives, /【选定文风/);
  assert.doesNotMatch(zhDirectives, /【叠加写作 Skill】/);
});

test('mergePromptWorkspace merges styleOverrides and skillOverrides with project priority and updates directives', () => {
  const globalData = emptyPromptScopeData();
  globalData.styleOverrides['style-narou-web'] = {
    prompt: '全局微调：增加每章对话比例',
    promptJa: 'グローバル微調整：会話比率を高める',
  };
  globalData.skillOverrides['skill-show-dont-tell'] = {
    prompt: '全局微调：侧重视线与呼吸描写',
    promptJa: 'グローバル微調整：視線と呼吸で感情を表す',
  };

  const projectData = emptyPromptScopeData();
  projectData.selection.activeStyleId = 'style-narou-web';
  projectData.selection.activeSkillIds = ['skill-show-dont-tell'];
  projectData.styleOverrides['style-narou-web'] = {
    prompt: '本作专用：缩短独白并加快吐槽切入',
    promptJa: '本作専用：ツッコミのテンポをさらに速める',
  };

  const mergedJa = mergePromptWorkspace(globalData, projectData, 'ja');
  const style = mergedJa.styles.find(item => item.id === 'style-narou-web');
  const skills = mergedJa.skills.filter(item => mergedJa.activeSkillIds.includes(item.id));
  const jaDirectives = composeWritingDirectives({ style, skills, lang: 'ja' });

  assert.match(jaDirectives, /本作専用：ツッコミのテンポをさらに速める/);
  assert.doesNotMatch(jaDirectives, /グローバル微調整：会話比率/);
  assert.match(jaDirectives, /グローバル微調整：視線と呼吸で感情を表す/);

  const mergedZh = mergePromptWorkspace(globalData, projectData, 'zh');
  assert.equal(mergedZh.styles.find(item => item.id === 'style-narou-web')?.prompt, '本作专用：缩短独白并加快吐槽切入');
  assert.equal(mergedZh.skills.find(item => item.id === 'skill-show-dont-tell')?.prompt, '全局微调：侧重视线与呼吸描写');
});
