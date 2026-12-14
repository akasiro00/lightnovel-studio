import { describe, expect, it } from 'vitest';
import { createPromptConfigStore, type StorageLike } from '../src/services/prompt-config-store';

function createMemoryStorage(): StorageLike {
  const map = new Map<string, string>();
  return {
    getItem: key => map.get(key) ?? null,
    setItem: (key, value) => { map.set(key, value); },
    removeItem: key => { map.delete(key); },
  };
}

describe('promptConfigStore', () => {
  it('strictly isolates prompt overrides, styles, skills, and selections by projectId', () => {
    const store = createPromptConfigStore(createMemoryStorage());

    store.setActiveStyle('global', 'style-bunko-classic');
    store.toggleSkill('global', 'skill-show-dont-tell');
    store.savePromptOverride('global', 'reviewer-ln-editor', '全局审稿规范', 'グローバルレビュー基準');

    store.setActiveStyle({ projectId: 'p1' }, 'style-narou-web');
    store.setActiveSkills({ projectId: 'p1' }, ['skill-jp-typography', 'skill-cliffhanger']);
    store.setNarrativeVoice({ projectId: 'p1' }, 'first_ore');
    store.addCustomPrompt({ projectId: 'p1' }, {
      role: 'validator',
      title: '作品1专查',
      content: '重点核查魔力回路设定',
      contentJa: '魔力回路の整合性を確認',
    });

    const p1DirectivesJa = store.buildWritingDirectives('p1', 'ja');
    const p2DirectivesJa = store.buildWritingDirectives('p2', 'ja');

    expect(p1DirectivesJa).toContain('なろう系・Web軽快体');
    expect(p1DirectivesJa).toContain('一人称「俺」');
    expect(p1DirectivesJa).toContain('日本商業ラノベ組版ルール');
    expect(p1DirectivesJa).not.toContain('文庫本王道');

    expect(p2DirectivesJa).toContain('文庫本王道');
    expect(p2DirectivesJa).not.toContain('一人称「俺」');
    expect(store.getEffective('p2', 'zh').prompts.some(p => p.title === '作品1专查')).toBe(false);
    expect(store.getRolePrompt('p2', 'ja', 'reviewer')).toBe('グローバルレビュー基準');
  });

  it('supports a configurable translator prompt role with project selection and bilingual content', () => {
    const store = createPromptConfigStore(createMemoryStorage());
    const scope = { projectId: 'p-translate' } as const;
    const custom = store.addCustomPrompt(scope, {
      role: 'translator',
      title: '忠实日译补充',
      titleJa: '忠実な日訳の補足',
      content: 'CUSTOM_TRANSLATOR_ZH',
      contentJa: 'CUSTOM_TRANSLATOR_JA',
    });
    const id = custom.customPrompts[0].id;
    store.setActivePrompt(scope, 'translator', id);

    expect(store.getRolePrompt('p-translate', 'zh', 'translator')).toBe('CUSTOM_TRANSLATOR_ZH');
    expect(store.getRolePrompt('p-translate', 'ja', 'translator')).toBe('CUSTOM_TRANSLATOR_JA');
    expect(store.getEffective('p-translate', 'ja').activePromptIds.translator).toBe(id);
  });
  it('supports custom styles/skills/prompts lifecycle, override reset, and strict JSON import/export', () => {
    const store = createPromptConfigStore(createMemoryStorage());
    const p1 = { projectId: 'p1' } as const;

    const withStyle = store.addCustomStyle(p1, {
      name: '电波悬疑体',
      nameJa: '電波サスペンス',
      tags: ['悬疑', '心理'],
      prompt: '强化主角不可靠叙事与时间错位感',
    });
    const styleId = withStyle.customStyles[0].id;
    store.setActiveStyle(p1, styleId);

    const withSkill = store.addCustomSkill(p1, {
      name: '五感食戟描写',
      category: 'prose',
      prompt: '涉及料理必须写清香气与口感层次',
    });
    const skillId = withSkill.customSkills[0].id;
    store.toggleSkill(p1, skillId);

    store.savePromptOverride(p1, 'writer-ln-default', '临时覆盖内容');
    expect(store.getRolePrompt('p1', 'zh', 'writer')).toBe('临时覆盖内容');
    store.resetPromptOverride(p1, 'writer-ln-default');
    expect(store.getRolePrompt('p1', 'zh', 'writer')).not.toBe('临时覆盖内容');

    const exported = store.exportConfigJson('p1');
    const imported = store.importConfigJson(exported, { projectId: 'p3' });
    expect(imported.selection.activeStyleId).toBe(styleId);
    expect(imported.customSkills[0]?.name).toBe('五感食戟描写');

    store.deleteCustomStyle(p1, styleId);
    store.deleteCustomSkill(p1, skillId);
    expect(store.getProject('p1').customStyles).toEqual([]);
    expect(store.getProject('p1').customSkills).toEqual([]);
    expect(store.getProject('p1').selection.activeStyleId).toBe('');

    expect(() => store.importConfigJson('invalid', 'global')).toThrow(/JSON/);
    expect(() => store.importConfigJson('{"foo":1}', 'global')).toThrow(/结构/);
  });

  it('supports built-in style/skill overrides with reset, custom item edits, and backward-compatible JSON import', () => {
    const store = createPromptConfigStore(createMemoryStorage());
    const p1 = { projectId: 'p1' } as const;

    store.setActiveStyle(p1, 'style-bunko-classic');
    store.setActiveSkills(p1, ['skill-cliffhanger']);
    store.saveStyleOverride(p1, 'style-bunko-classic', '本作专属文库镜头感微调', '本作向け文庫カメラワーク調整');
    store.saveSkillOverride(p1, 'skill-cliffhanger', '本作专属：末尾必须留对话反转', '本作専用：末尾に台詞の反転を置く');

    const p1DirectivesZh = store.buildWritingDirectives('p1', 'zh');
    const p1DirectivesJa = store.buildWritingDirectives('p1', 'ja');
    expect(p1DirectivesZh).toContain('本作专属文库镜头感微调');
    expect(p1DirectivesZh).toContain('本作专属：末尾必须留对话反转');
    expect(p1DirectivesJa).toContain('本作向け文庫カメラワーク調整');
    expect(p1DirectivesJa).toContain('本作専用：末尾に台詞の反転を置く');

    // 其他作品不受本作覆写影响
    store.setActiveStyle({ projectId: 'p2' }, 'style-bunko-classic');
    expect(store.buildWritingDirectives('p2', 'zh')).not.toContain('本作专属文库镜头感微调');

    // 还原内置默认
    store.resetStyleOverride(p1, 'style-bunko-classic');
    store.resetSkillOverride(p1, 'skill-cliffhanger');
    expect(store.buildWritingDirectives('p1', 'zh')).not.toContain('本作专属文库镜头感微调');
    expect(store.buildWritingDirectives('p1', 'zh')).not.toContain('本作专属：末尾必须留对话反转');

    // 自定义提示词/文风/Skill 二次编辑与空校验
    const promptState = store.addCustomPrompt(p1, {
      role: 'writer',
      title: '初始作家模板',
      content: '初始作家正文',
    });
    const promptId = promptState.customPrompts[0].id;
    store.updateCustomPrompt(p1, promptId, {
      title: '修订作家模板',
      description: '补充说明',
      content: '修订后的作家正文',
      contentJa: '改訂後の作家指示',
    });
    expect(store.getRolePrompt('p1', 'zh', 'writer', promptId)).toBe('修订后的作家正文');
    expect(store.getRolePrompt('p1', 'ja', 'writer', promptId)).toBe('改訂後の作家指示');
    expect(() => store.updateCustomPrompt(p1, promptId, { title: '   ' })).toThrow(/不能为空/);

    const styleState = store.addCustomStyle(p1, {
      name: '初始文风',
      tags: ['标签A'],
      prompt: '初始指令',
    });
    const customStyleId = styleState.customStyles[0].id;
    store.updateCustomStyle(p1, customStyleId, {
      name: '更新文风',
      tags: ['标签B', '日轻'],
      prompt: '更新后的文风指令',
      promptJa: '更新後の文体指示',
    });
    expect(store.getProject('p1').customStyles[0]).toMatchObject({
      name: '更新文风',
      tags: ['标签B', '日轻'],
      prompt: '更新后的文风指令',
      promptJa: '更新後の文体指示',
    });
    expect(() => store.updateCustomStyle(p1, customStyleId, { prompt: '  ' })).toThrow(/不能为空/);

    const skillState = store.addCustomSkill(p1, {
      name: '初始Skill',
      category: 'custom',
      prompt: '初始规范',
    });
    const customSkillId = skillState.customSkills[0].id;
    store.updateCustomSkill(p1, customSkillId, {
      name: '更新Skill',
      category: 'dialogue',
      prompt: '更新后的Skill规范',
    });
    expect(store.getProject('p1').customSkills[0]).toMatchObject({
      name: '更新Skill',
      category: 'dialogue',
      prompt: '更新后的Skill规范',
    });
    expect(() => store.updateCustomSkill(p1, customSkillId, { name: '' })).toThrow(/不能为空/);

    // 导出导入往返保留 styleOverrides / skillOverrides，同时兼容无这两字段的旧版 JSON
    store.saveStyleOverride(p1, 'style-bunko-classic', '导入导出文风覆盖');
    store.saveSkillOverride(p1, 'skill-cliffhanger', '导入导出Skill覆盖');
    const exported = store.exportConfigJson('p1');
    const roundTrip = store.importConfigJson(exported, { projectId: 'p4' });
    expect(roundTrip.styleOverrides['style-bunko-classic']?.prompt).toBe('导入导出文风覆盖');
    expect(roundTrip.skillOverrides['skill-cliffhanger']?.prompt).toBe('导入导出Skill覆盖');

    const legacyImport = store.importConfigJson(JSON.stringify({
      customPrompts: [],
      promptOverrides: {},
      customStyles: [],
      customSkills: [],
      selection: { activePromptIds: {}, activeSkillIds: ['skill-cliffhanger'] },
    }), { projectId: 'p5' });
    expect(legacyImport.styleOverrides).toEqual({});
    expect(legacyImport.skillOverrides).toEqual({});
    expect(legacyImport.selection.activeSkillIds).toEqual(['skill-cliffhanger']);
  });
});
