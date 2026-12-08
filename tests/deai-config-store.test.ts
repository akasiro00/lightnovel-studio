import { describe, expect, it } from 'vitest';
import { createDeaiConfigStore, type StorageLike } from '../src/services/deai-config-store';

function createMemoryStorage(): StorageLike {
  const map = new Map<string, string>();
  return {
    getItem: key => map.get(key) ?? null,
    setItem: (key, value) => { map.set(key, value); },
    removeItem: key => { map.delete(key); },
  };
}

describe('deaiConfigStore', () => {
  it('isolates project rules and banned words per projectId while merging global defaults', () => {
    const store = createDeaiConfigStore(createMemoryStorage());

    store.addBannedWords('global', '全局禁用词1, 全局禁用词2');
    store.addBannedWords({ projectId: 'p1' }, '作品1禁用词');
    store.addBannedWords({ projectId: 'p2' }, '作品2禁用词');

    store.addCustomRule('global', { title: '全局规则', instruction: '禁止过度使用形容词' });
    store.addCustomRule({ projectId: 'p1' }, { title: '作品1专属规则', instruction: '对话留白' });

    const p1 = store.getEffective('p1', 'zh', '禁用：电脑');
    const p2 = store.getEffective('p2', 'zh');

    expect(p1.bannedWords).toContain('全局禁用词1');
    expect(p1.bannedWords).toContain('作品1禁用词');
    expect(p1.bannedWords).toContain('电脑');
    expect(p1.bannedWords).not.toContain('作品2禁用词');
    expect(p1.rules.some(rule => rule.title === '全局规则')).toBe(true);
    expect(p1.rules.some(rule => rule.title === '作品1专属规则')).toBe(true);

    expect(p2.bannedWords).toContain('作品2禁用词');
    expect(p2.bannedWords).not.toContain('作品1禁用词');
    expect(p2.rules.some(rule => rule.title === '作品1专属规则')).toBe(false);
  });

  it('supports toggling built-in rules, deleting custom rules, removing banned words, and import/export validation', () => {
    const store = createDeaiConfigStore(createMemoryStorage());
    store.toggleRule({ projectId: 'p1' }, 'builtin-no-binary-contrast', false);
    const added = store.addCustomRule({ projectId: 'p1' }, { title: '临时规则', instruction: '短句为主' });
    const ruleId = added.customRules[0].id;
    store.addBannedWords({ projectId: 'p1' }, '测试词A, 测试词B');
    store.removeBannedWord({ projectId: 'p1' }, '测试词A');

    const json = store.exportConfigJson('p1');
    store.resetScope({ projectId: 'p1' });
    expect(store.getProject('p1').bannedWords).toEqual([]);

    const imported = store.importConfigJson(json, { projectId: 'p3' });
    expect(imported.disabledBuiltInIds).toContain('builtin-no-binary-contrast');
    expect(imported.bannedWords).toEqual(['测试词B']);
    expect(imported.customRules[0]?.title).toBe('临时规则');

    store.deleteCustomRule({ projectId: 'p1' }, ruleId);
    expect(store.getProject('p1').customRules).toEqual([]);

    expect(() => store.importConfigJson('not json', 'global')).toThrow(/JSON/);
    expect(() => store.importConfigJson('{"foo": 123}', 'global')).toThrow(/结构/);
  });
});
