import { z } from 'zod';
import type { Lang } from '../types';
import {
  emptyDeaiRuleSet,
  mergeEffectiveDeaiConfig,
  parseBannedWordsInput,
  type DeaiRule,
  type DeaiRuleCategory,
  type DeaiRuleSet,
} from '../utils/deai-rules';

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export type DeaiScope = 'global' | { projectId: string };

const GLOBAL_KEY = 'lns_deai_global_v1';
const PROJECT_KEY_PREFIX = 'lns_deai_project_v1:';

const ruleSchema = z.object({
  id: z.string().min(1).max(120),
  title: z.string().min(1).max(80),
  instruction: z.string().min(1).max(1000),
  category: z.enum(['structure', 'preaching', 'emotion', 'dialogue', 'punctuation', 'custom']),
  enabled: z.boolean(),
  builtIn: z.boolean(),
  lang: z.enum(['zh', 'ja', 'both']).optional(),
});

const ruleSetSchema = z.object({
  disabledBuiltInIds: z.array(z.string().min(1)).optional(),
  customRules: z.array(ruleSchema).optional(),
  bannedWords: z.array(z.string().min(1)).optional(),
}).strict().refine(
  value => value.disabledBuiltInIds !== undefined || value.customRules !== undefined || value.bannedWords !== undefined,
  '规则结构缺少有效的字段',
);

const normalizedRuleSetSchema = z.object({
  disabledBuiltInIds: z.array(z.string().min(1)).default([]),
  customRules: z.array(ruleSchema).default([]),
  bannedWords: z.array(z.string().min(1)).default([]),
});

const exportEnvelopeSchema = z.object({
  format: z.literal('lightnovel-studio-deai-rules'),
  version: z.literal(1).optional(),
  ruleSet: normalizedRuleSetSchema,
}).passthrough();

function fallbackStorage(): StorageLike {
  const memory = new Map<string, string>();
  return {
    getItem: key => memory.get(key) ?? null,
    setItem: (key, value) => { memory.set(key, value); },
    removeItem: key => { memory.delete(key); },
  };
}

function defaultStorage(): StorageLike {
  try {
    if (typeof globalThis !== 'undefined' && 'localStorage' in globalThis && globalThis.localStorage) {
      return globalThis.localStorage;
    }
  } catch {
    return fallbackStorage();
  }
  return fallbackStorage();
}

function keyFor(scope: DeaiScope): string {
  if (scope === 'global') return GLOBAL_KEY;
  if (!scope.projectId.trim()) throw new Error('去 AI 味配置缺少有效 projectId');
  return `${PROJECT_KEY_PREFIX}${scope.projectId}`;
}

function sanitizeRuleSet(input: DeaiRuleSet): DeaiRuleSet {
  const disabledBuiltInIds = [...new Set(input.disabledBuiltInIds.map(id => id.trim()).filter(Boolean))];
  const bannedWords = [...new Set(input.bannedWords.map(word => word.trim()).filter(Boolean))];
  const customRules: DeaiRule[] = [];
  const seen = new Set<string>();
  for (const rule of input.customRules) {
    const id = rule.id.trim();
    const title = rule.title.trim();
    const instruction = rule.instruction.trim();
    if (!id || !title || !instruction || seen.has(id)) continue;
    seen.add(id);
    customRules.push({
      id,
      title,
      instruction,
      category: rule.category,
      enabled: Boolean(rule.enabled),
      builtIn: false,
      lang: rule.lang ?? 'both',
    });
  }
  return { disabledBuiltInIds, customRules, bannedWords };
}

export function createDeaiConfigStore(storage: StorageLike = defaultStorage()) {
  const read = (scope: DeaiScope): DeaiRuleSet => {
    const raw = storage.getItem(keyFor(scope));
    if (!raw) return emptyDeaiRuleSet();
    try {
      const parsed = normalizedRuleSetSchema.safeParse(JSON.parse(raw));
      return parsed.success ? sanitizeRuleSet(parsed.data) : emptyDeaiRuleSet();
    } catch {
      return emptyDeaiRuleSet();
    }
  };

  const write = (scope: DeaiScope, set: DeaiRuleSet): DeaiRuleSet => {
    const clean = sanitizeRuleSet(set);
    storage.setItem(keyFor(scope), JSON.stringify(clean));
    return clean;
  };

  const update = (scope: DeaiScope, updater: (current: DeaiRuleSet) => DeaiRuleSet): DeaiRuleSet => {
    return write(scope, updater(read(scope)));
  };

  return {
    getGlobal(): DeaiRuleSet {
      return read('global');
    },
    saveGlobal(set: DeaiRuleSet): DeaiRuleSet {
      return write('global', set);
    },
    getProject(projectId: string): DeaiRuleSet {
      return read({ projectId });
    },
    saveProject(projectId: string, set: DeaiRuleSet): DeaiRuleSet {
      return write({ projectId }, set);
    },
    getEffective(projectId: string, lang: Lang, worldConstraints = '') {
      return mergeEffectiveDeaiConfig(read('global'), read({ projectId }), lang, worldConstraints);
    },
    addBannedWords(scope: DeaiScope, rawWords: string | string[]): DeaiRuleSet {
      const incoming = Array.isArray(rawWords)
        ? rawWords.map(w => w.trim()).filter(Boolean)
        : parseBannedWordsInput(rawWords);
      if (!incoming.length) return read(scope);
      return update(scope, current => ({
        ...current,
        bannedWords: [...new Set([...current.bannedWords, ...incoming])],
      }));
    },
    removeBannedWord(scope: DeaiScope, word: string): DeaiRuleSet {
      const target = word.trim();
      return update(scope, current => ({
        ...current,
        bannedWords: current.bannedWords.filter(item => item !== target),
      }));
    },
    addCustomRule(
      scope: DeaiScope,
      input: { title: string; instruction: string; category?: DeaiRuleCategory; lang?: Lang | 'both' },
    ): DeaiRuleSet {
      const title = input.title.trim();
      const instruction = input.instruction.trim();
      if (!title || !instruction) throw new Error('请填写规则名称与具体约束描述');
      const rule: DeaiRule = {
        id: `custom-${crypto.randomUUID().slice(0, 8)}`,
        title,
        instruction,
        category: input.category ?? 'custom',
        enabled: true,
        builtIn: false,
        lang: input.lang ?? 'both',
      };
      return update(scope, current => ({
        ...current,
        customRules: [...current.customRules, rule],
      }));
    },
    toggleRule(scope: DeaiScope, ruleId: string, enabled: boolean): DeaiRuleSet {
      return update(scope, current => {
        const hasCustom = current.customRules.some(rule => rule.id === ruleId);
        if (hasCustom) {
          return {
            ...current,
            customRules: current.customRules.map(rule => (rule.id === ruleId ? { ...rule, enabled } : rule)),
          };
        }
        const disabled = new Set(current.disabledBuiltInIds);
        if (enabled) disabled.delete(ruleId);
        else disabled.add(ruleId);
        return { ...current, disabledBuiltInIds: [...disabled] };
      });
    },
    deleteCustomRule(scope: DeaiScope, ruleId: string): DeaiRuleSet {
      return update(scope, current => ({
        ...current,
        customRules: current.customRules.filter(rule => rule.id !== ruleId),
      }));
    },
    resetScope(scope: DeaiScope): DeaiRuleSet {
      storage.removeItem(keyFor(scope));
      return emptyDeaiRuleSet();
    },
    exportConfigJson(projectId?: string): string {
      const ruleSet = projectId ? read({ projectId }) : read('global');
      return JSON.stringify({
        format: 'lightnovel-studio-deai-rules',
        version: 1,
        scope: projectId ? 'project' : 'global',
        ruleSet,
      }, null, 2);
    },
    importConfigJson(raw: string, scope: DeaiScope): DeaiRuleSet {
      let json: unknown;
      try {
        json = JSON.parse(raw);
      } catch {
        throw new Error('规则文件不是合法的 JSON');
      }
      const envelope = exportEnvelopeSchema.safeParse(json);
      if (envelope.success) {
        return write(scope, envelope.data.ruleSet);
      }
      const direct = ruleSetSchema.safeParse(json);
      if (direct.success) {
        return write(scope, {
          disabledBuiltInIds: direct.data.disabledBuiltInIds ?? [],
          customRules: direct.data.customRules ?? [],
          bannedWords: direct.data.bannedWords ?? [],
        });
      }
      throw new Error('规则 JSON 缺少有效的 disabledBuiltInIds / customRules / bannedWords 结构');
    },
  };
}

export const deaiConfigStore = createDeaiConfigStore();
