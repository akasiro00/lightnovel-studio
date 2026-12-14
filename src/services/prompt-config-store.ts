import { z } from 'zod';
import type { Lang } from '../types';
import {
  composeWritingDirectives,
  emptyPromptScopeData,
  getEffectiveRolePromptText,
  mergePromptWorkspace,
  type NarrativeVoice,
  type PromptConfigScopeData,
  type PromptRole,
  type PromptTemplate,
  type WritingSkill,
  type WritingSkillCategory,
  type WritingStylePreset,
} from '../utils/prompt-presets';

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export type PromptScope = 'global' | { projectId: string };

const GLOBAL_KEY = 'lns_prompts_global_v1';
const PROJECT_KEY_PREFIX = 'lns_prompts_project_v1:';

const promptTemplateSchema = z.object({
  id: z.string().min(1).max(120),
  role: z.enum(['writer', 'translator', 'reviewer', 'validator', 'planner']),
  title: z.string().min(1).max(80),
  titleJa: z.string().max(80).optional(),
  description: z.string().max(300).default(''),
  content: z.string().min(1).max(4000),
  contentJa: z.string().max(4000).optional(),
  builtIn: z.boolean().default(false),
  lang: z.enum(['zh', 'ja', 'both']).optional(),
});

const styleSchema = z.object({
  id: z.string().min(1).max(120),
  name: z.string().min(1).max(80),
  nameJa: z.string().max(80).optional(),
  description: z.string().max(300).default(''),
  tags: z.array(z.string().min(1).max(30)).default([]),
  prompt: z.string().min(1).max(4000),
  promptJa: z.string().max(4000).optional(),
  builtIn: z.boolean().default(false),
  lang: z.enum(['zh', 'ja', 'both']).optional(),
});

const skillSchema = z.object({
  id: z.string().min(1).max(120),
  name: z.string().min(1).max(80),
  nameJa: z.string().max(80).optional(),
  description: z.string().max(300).default(''),
  category: z.enum(['jp_format', 'prose', 'dialogue', 'pacing', 'plot', 'custom']).default('custom'),
  prompt: z.string().min(1).max(4000),
  promptJa: z.string().max(4000).optional(),
  builtIn: z.boolean().default(false),
  lang: z.enum(['zh', 'ja', 'both']).optional(),
});

const selectionSchema = z.object({
  activePromptIds: z.object({
    writer: z.string().min(1).optional(),
    translator: z.string().min(1).optional(),
    reviewer: z.string().min(1).optional(),
    validator: z.string().min(1).optional(),
    planner: z.string().min(1).optional(),
  }).default({}),
  activeStyleId: z.string().optional(),
  activeSkillIds: z.array(z.string().min(1)).default([]),
  narrativeVoice: z.enum(['', 'first_ore', 'first_boku', 'first_watashi', 'third_close']).optional(),
});

const overrideSchema = z.object({
  content: z.string().min(1).max(4000),
  contentJa: z.string().max(4000).optional(),
});

const styleOrSkillOverrideSchema = z.object({
  prompt: z.string().min(1).max(4000),
  promptJa: z.string().max(4000).optional(),
});

const normalizedScopeSchema = z.object({
  customPrompts: z.array(promptTemplateSchema).default([]),
  promptOverrides: z.record(z.string(), overrideSchema).default({}),
  customStyles: z.array(styleSchema).default([]),
  styleOverrides: z.record(z.string(), styleOrSkillOverrideSchema).default({}),
  customSkills: z.array(skillSchema).default([]),
  skillOverrides: z.record(z.string(), styleOrSkillOverrideSchema).default({}),
  selection: selectionSchema.default({ activePromptIds: {}, activeSkillIds: [] }),
});

const strictImportScopeSchema = z.object({
  customPrompts: z.array(promptTemplateSchema).optional(),
  promptOverrides: z.record(z.string(), overrideSchema).optional(),
  customStyles: z.array(styleSchema).optional(),
  styleOverrides: z.record(z.string(), styleOrSkillOverrideSchema).optional(),
  customSkills: z.array(skillSchema).optional(),
  skillOverrides: z.record(z.string(), styleOrSkillOverrideSchema).optional(),
  selection: selectionSchema.optional(),
}).strict().refine(
  value => (
    value.customPrompts !== undefined
    || value.promptOverrides !== undefined
    || value.customStyles !== undefined
    || value.styleOverrides !== undefined
    || value.customSkills !== undefined
    || value.skillOverrides !== undefined
    || value.selection !== undefined
  ),
  '提示词配置缺少有效字段',
);

const exportEnvelopeSchema = z.object({
  format: z.literal('lightnovel-studio-prompts'),
  version: z.literal(1).optional(),
  scopeData: normalizedScopeSchema,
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

function keyFor(scope: PromptScope): string {
  if (scope === 'global') return GLOBAL_KEY;
  if (!scope.projectId.trim()) throw new Error('提示词配置缺少有效 projectId');
  return `${PROJECT_KEY_PREFIX}${scope.projectId}`;
}

function sanitizeDirectiveOverrides(
  raw: Record<string, { prompt: string; promptJa?: string }> | undefined,
): Record<string, { prompt: string; promptJa?: string }> {
  const clean: Record<string, { prompt: string; promptJa?: string }> = {};
  for (const [id, ov] of Object.entries(raw ?? {})) {
    const cleanId = id.trim();
    const prompt = ov.prompt.trim();
    if (!cleanId || !prompt) continue;
    clean[cleanId] = {
      prompt,
      ...(ov.promptJa?.trim() ? { promptJa: ov.promptJa.trim() } : {}),
    };
  }
  return clean;
}

function sanitizeScopeData(input: PromptConfigScopeData): PromptConfigScopeData {
  const seenPrompts = new Set<string>();
  const customPrompts: PromptTemplate[] = [];
  for (const item of input.customPrompts) {
    const id = item.id.trim();
    const title = item.title.trim();
    const content = item.content.trim();
    if (!id || !title || !content || seenPrompts.has(id)) continue;
    seenPrompts.add(id);
    customPrompts.push({
      ...item,
      id,
      title,
      content,
      titleJa: item.titleJa?.trim() || undefined,
      contentJa: item.contentJa?.trim() || undefined,
      description: item.description.trim(),
      builtIn: false,
      lang: item.lang ?? 'both',
    });
  }

  const promptOverrides: Record<string, { content: string; contentJa?: string }> = {};
  for (const [id, ov] of Object.entries(input.promptOverrides)) {
    const cleanId = id.trim();
    const content = ov.content.trim();
    if (!cleanId || !content) continue;
    promptOverrides[cleanId] = {
      content,
      ...(ov.contentJa?.trim() ? { contentJa: ov.contentJa.trim() } : {}),
    };
  }

  const seenStyles = new Set<string>();
  const customStyles: WritingStylePreset[] = [];
  for (const style of input.customStyles) {
    const id = style.id.trim();
    const name = style.name.trim();
    const prompt = style.prompt.trim();
    if (!id || !name || !prompt || seenStyles.has(id)) continue;
    seenStyles.add(id);
    customStyles.push({
      ...style,
      id,
      name,
      prompt,
      nameJa: style.nameJa?.trim() || undefined,
      promptJa: style.promptJa?.trim() || undefined,
      description: style.description.trim(),
      tags: style.tags.map(t => t.trim()).filter(Boolean),
      builtIn: false,
      lang: style.lang ?? 'both',
    });
  }

  const seenSkills = new Set<string>();
  const customSkills: WritingSkill[] = [];
  for (const skill of input.customSkills) {
    const id = skill.id.trim();
    const name = skill.name.trim();
    const prompt = skill.prompt.trim();
    if (!id || !name || !prompt || seenSkills.has(id)) continue;
    seenSkills.add(id);
    customSkills.push({
      ...skill,
      id,
      name,
      prompt,
      nameJa: skill.nameJa?.trim() || undefined,
      promptJa: skill.promptJa?.trim() || undefined,
      description: skill.description.trim(),
      builtIn: false,
      lang: skill.lang ?? 'both',
    });
  }

  const styleOverrides = sanitizeDirectiveOverrides(input.styleOverrides);
  const skillOverrides = sanitizeDirectiveOverrides(input.skillOverrides);

  return {
    customPrompts,
    promptOverrides,
    customStyles,
    styleOverrides,
    customSkills,
    skillOverrides,
    selection: {
      activePromptIds: { ...input.selection.activePromptIds },
      ...(input.selection.activeStyleId !== undefined ? { activeStyleId: input.selection.activeStyleId } : {}),
      activeSkillIds: [...new Set(input.selection.activeSkillIds.map(id => id.trim()).filter(Boolean))],
      ...(input.selection.narrativeVoice !== undefined ? { narrativeVoice: input.selection.narrativeVoice } : {}),
    },
  };
}

export function createPromptConfigStore(storage: StorageLike = defaultStorage()) {
  const read = (scope: PromptScope): PromptConfigScopeData => {
    const raw = storage.getItem(keyFor(scope));
    if (!raw) return emptyPromptScopeData();
    try {
      const parsed = normalizedScopeSchema.safeParse(JSON.parse(raw));
      return parsed.success ? sanitizeScopeData(parsed.data) : emptyPromptScopeData();
    } catch {
      return emptyPromptScopeData();
    }
  };

  const write = (scope: PromptScope, data: PromptConfigScopeData): PromptConfigScopeData => {
    const clean = sanitizeScopeData(data);
    storage.setItem(keyFor(scope), JSON.stringify(clean));
    return clean;
  };

  const update = (
    scope: PromptScope,
    updater: (current: PromptConfigScopeData) => PromptConfigScopeData,
  ): PromptConfigScopeData => write(scope, updater(read(scope)));

  return {
    getGlobal(): PromptConfigScopeData {
      return read('global');
    },
    getProject(projectId: string): PromptConfigScopeData {
      return read({ projectId });
    },
    getEffective(projectId: string, lang: Lang) {
      return mergePromptWorkspace(read('global'), read({ projectId }), lang);
    },
    setActivePrompt(scope: PromptScope, role: PromptRole, promptId: string): PromptConfigScopeData {
      return update(scope, current => ({
        ...current,
        selection: {
          ...current.selection,
          activePromptIds: {
            ...current.selection.activePromptIds,
            [role]: promptId.trim(),
          },
        },
      }));
    },
    setActiveStyle(scope: PromptScope, styleId?: string): PromptConfigScopeData {
      const clean = styleId?.trim() ?? '';
      return update(scope, current => ({
        ...current,
        selection: {
          ...current.selection,
          activeStyleId: clean,
        },
      }));
    },
    toggleSkill(scope: PromptScope, skillId: string): PromptConfigScopeData {
      const target = skillId.trim();
      if (!target) return read(scope);
      return update(scope, current => {
        const exists = current.selection.activeSkillIds.includes(target);
        return {
          ...current,
          selection: {
            ...current.selection,
            activeSkillIds: exists
              ? current.selection.activeSkillIds.filter(id => id !== target)
              : [...current.selection.activeSkillIds, target],
          },
        };
      });
    },
    setActiveSkills(scope: PromptScope, skillIds: string[]): PromptConfigScopeData {
      return update(scope, current => ({
        ...current,
        selection: {
          ...current.selection,
          activeSkillIds: [...new Set(skillIds.map(id => id.trim()).filter(Boolean))],
        },
      }));
    },
    setNarrativeVoice(scope: PromptScope, voice: NarrativeVoice): PromptConfigScopeData {
      return update(scope, current => ({
        ...current,
        selection: {
          ...current.selection,
          narrativeVoice: voice,
        },
      }));
    },
    savePromptOverride(scope: PromptScope, promptId: string, content: string, contentJa?: string): PromptConfigScopeData {
      const cleanId = promptId.trim();
      const cleanContent = content.trim();
      if (!cleanId || !cleanContent) throw new Error('提示词内容不能为空');
      return update(scope, current => {
        const isCustom = current.customPrompts.some(p => p.id === cleanId);
        if (isCustom) {
          return {
            ...current,
            customPrompts: current.customPrompts.map(p => (
              p.id === cleanId
                ? { ...p, content: cleanContent, ...(contentJa !== undefined ? { contentJa: contentJa.trim() || undefined } : {}) }
                : p
            )),
          };
        }
        return {
          ...current,
          promptOverrides: {
            ...current.promptOverrides,
            [cleanId]: {
              content: cleanContent,
              ...(contentJa?.trim() ? { contentJa: contentJa.trim() } : {}),
            },
          },
        };
      });
    },
    resetPromptOverride(scope: PromptScope, promptId: string): PromptConfigScopeData {
      const cleanId = promptId.trim();
      return update(scope, current => {
        const nextOverrides = { ...current.promptOverrides };
        delete nextOverrides[cleanId];
        return { ...current, promptOverrides: nextOverrides };
      });
    },
    addCustomPrompt(
      scope: PromptScope,
      input: {
        role: PromptRole;
        title: string;
        titleJa?: string;
        description?: string;
        content: string;
        contentJa?: string;
        lang?: Lang | 'both';
      },
    ): PromptConfigScopeData {
      const title = input.title.trim();
      const content = input.content.trim();
      if (!title || !content) throw new Error('请填写提示词名称与正文内容');
      const tpl: PromptTemplate = {
        id: `prompt-${input.role}-${crypto.randomUUID().slice(0, 8)}`,
        role: input.role,
        title,
        titleJa: input.titleJa?.trim() || undefined,
        description: input.description?.trim() || '',
        content,
        contentJa: input.contentJa?.trim() || undefined,
        builtIn: false,
        lang: input.lang ?? 'both',
      };
      return update(scope, current => ({
        ...current,
        customPrompts: [...current.customPrompts, tpl],
      }));
    },
    updateCustomPrompt(
      scope: PromptScope,
      id: string,
      patch: Partial<Pick<PromptTemplate, 'title' | 'titleJa' | 'description' | 'content' | 'contentJa' | 'lang'>>,
    ): PromptConfigScopeData {
      const cleanId = id.trim();
      return update(scope, current => {
        const target = current.customPrompts.find(item => item.id === cleanId);
        if (!target) throw new Error('未找到对应的自定义提示词模板');
        const nextTitle = (patch.title !== undefined ? patch.title : target.title).trim();
        const nextContent = (patch.content !== undefined ? patch.content : target.content).trim();
        if (!nextTitle || !nextContent) throw new Error('提示词名称与正文内容不能为空');
        return {
          ...current,
          customPrompts: current.customPrompts.map(item => (
            item.id === cleanId
              ? {
                ...item,
                ...patch,
                title: nextTitle,
                content: nextContent,
                ...(patch.titleJa !== undefined ? { titleJa: patch.titleJa.trim() || undefined } : {}),
                ...(patch.description !== undefined ? { description: patch.description.trim() } : {}),
                ...(patch.contentJa !== undefined ? { contentJa: patch.contentJa.trim() || undefined } : {}),
                builtIn: false,
              }
              : item
          )),
        };
      });
    },
    deleteCustomPrompt(scope: PromptScope, id: string): PromptConfigScopeData {
      return update(scope, current => {
        const activePromptIds = { ...current.selection.activePromptIds };
        for (const role of Object.keys(activePromptIds) as PromptRole[]) {
          if (activePromptIds[role] === id) delete activePromptIds[role];
        }
        return {
          ...current,
          customPrompts: current.customPrompts.filter(p => p.id !== id),
          selection: { ...current.selection, activePromptIds },
        };
      });
    },
    addCustomStyle(
      scope: PromptScope,
      input: {
        name: string;
        nameJa?: string;
        description?: string;
        tags?: string[];
        prompt: string;
        promptJa?: string;
        lang?: Lang | 'both';
      },
    ): PromptConfigScopeData {
      const name = input.name.trim();
      const prompt = input.prompt.trim();
      if (!name || !prompt) throw new Error('请填写文风名称与风格指令');
      const style: WritingStylePreset = {
        id: `style-custom-${crypto.randomUUID().slice(0, 8)}`,
        name,
        nameJa: input.nameJa?.trim() || undefined,
        description: input.description?.trim() || '',
        tags: input.tags?.map(t => t.trim()).filter(Boolean) ?? ['自定义'],
        prompt,
        promptJa: input.promptJa?.trim() || undefined,
        builtIn: false,
        lang: input.lang ?? 'both',
      };
      return update(scope, current => ({
        ...current,
        customStyles: [...current.customStyles, style],
      }));
    },
    saveStyleOverride(scope: PromptScope, styleId: string, prompt: string, promptJa?: string): PromptConfigScopeData {
      const cleanId = styleId.trim();
      const cleanPrompt = prompt.trim();
      if (!cleanId || !cleanPrompt) throw new Error('文风指令不能为空');
      return update(scope, current => {
        const isCustom = current.customStyles.some(s => s.id === cleanId);
        if (isCustom) {
          return {
            ...current,
            customStyles: current.customStyles.map(s => (
              s.id === cleanId
                ? { ...s, prompt: cleanPrompt, ...(promptJa !== undefined ? { promptJa: promptJa.trim() || undefined } : {}) }
                : s
            )),
          };
        }
        return {
          ...current,
          styleOverrides: {
            ...current.styleOverrides,
            [cleanId]: {
              prompt: cleanPrompt,
              ...(promptJa?.trim() ? { promptJa: promptJa.trim() } : {}),
            },
          },
        };
      });
    },
    resetStyleOverride(scope: PromptScope, styleId: string): PromptConfigScopeData {
      const cleanId = styleId.trim();
      return update(scope, current => {
        const nextOverrides = { ...current.styleOverrides };
        delete nextOverrides[cleanId];
        return { ...current, styleOverrides: nextOverrides };
      });
    },
    updateCustomStyle(
      scope: PromptScope,
      id: string,
      patch: Partial<Pick<WritingStylePreset, 'name' | 'nameJa' | 'description' | 'tags' | 'prompt' | 'promptJa' | 'lang'>>,
    ): PromptConfigScopeData {
      const cleanId = id.trim();
      return update(scope, current => {
        const target = current.customStyles.find(item => item.id === cleanId);
        if (!target) throw new Error('未找到对应的自定义文风');
        const nextName = (patch.name !== undefined ? patch.name : target.name).trim();
        const nextPrompt = (patch.prompt !== undefined ? patch.prompt : target.prompt).trim();
        if (!nextName || !nextPrompt) throw new Error('文风名称与风格指令不能为空');
        return {
          ...current,
          customStyles: current.customStyles.map(item => (
            item.id === cleanId
              ? {
                ...item,
                ...patch,
                name: nextName,
                prompt: nextPrompt,
                ...(patch.nameJa !== undefined ? { nameJa: patch.nameJa.trim() || undefined } : {}),
                ...(patch.description !== undefined ? { description: patch.description.trim() } : {}),
                ...(patch.tags !== undefined ? { tags: patch.tags.map(t => t.trim()).filter(Boolean) } : {}),
                ...(patch.promptJa !== undefined ? { promptJa: patch.promptJa.trim() || undefined } : {}),
                builtIn: false,
              }
              : item
          )),
        };
      });
    },
    deleteCustomStyle(scope: PromptScope, id: string): PromptConfigScopeData {
      return update(scope, current => ({
        ...current,
        customStyles: current.customStyles.filter(s => s.id !== id),
        selection: {
          ...current.selection,
          activeStyleId: current.selection.activeStyleId === id ? '' : current.selection.activeStyleId,
        },
      }));
    },
    addCustomSkill(
      scope: PromptScope,
      input: {
        name: string;
        nameJa?: string;
        description?: string;
        category?: WritingSkillCategory;
        prompt: string;
        promptJa?: string;
        lang?: Lang | 'both';
      },
    ): PromptConfigScopeData {
      const name = input.name.trim();
      const prompt = input.prompt.trim();
      if (!name || !prompt) throw new Error('请填写写作 Skill 名称与执行规范');
      const skill: WritingSkill = {
        id: `skill-custom-${crypto.randomUUID().slice(0, 8)}`,
        name,
        nameJa: input.nameJa?.trim() || undefined,
        description: input.description?.trim() || '',
        category: input.category ?? 'custom',
        prompt,
        promptJa: input.promptJa?.trim() || undefined,
        builtIn: false,
        lang: input.lang ?? 'both',
      };
      return update(scope, current => ({
        ...current,
        customSkills: [...current.customSkills, skill],
      }));
    },
    saveSkillOverride(scope: PromptScope, skillId: string, prompt: string, promptJa?: string): PromptConfigScopeData {
      const cleanId = skillId.trim();
      const cleanPrompt = prompt.trim();
      if (!cleanId || !cleanPrompt) throw new Error('写作 Skill 执行规范不能为空');
      return update(scope, current => {
        const isCustom = current.customSkills.some(s => s.id === cleanId);
        if (isCustom) {
          return {
            ...current,
            customSkills: current.customSkills.map(s => (
              s.id === cleanId
                ? { ...s, prompt: cleanPrompt, ...(promptJa !== undefined ? { promptJa: promptJa.trim() || undefined } : {}) }
                : s
            )),
          };
        }
        return {
          ...current,
          skillOverrides: {
            ...current.skillOverrides,
            [cleanId]: {
              prompt: cleanPrompt,
              ...(promptJa?.trim() ? { promptJa: promptJa.trim() } : {}),
            },
          },
        };
      });
    },
    resetSkillOverride(scope: PromptScope, skillId: string): PromptConfigScopeData {
      const cleanId = skillId.trim();
      return update(scope, current => {
        const nextOverrides = { ...current.skillOverrides };
        delete nextOverrides[cleanId];
        return { ...current, skillOverrides: nextOverrides };
      });
    },
    updateCustomSkill(
      scope: PromptScope,
      id: string,
      patch: Partial<Pick<WritingSkill, 'name' | 'nameJa' | 'description' | 'category' | 'prompt' | 'promptJa' | 'lang'>>,
    ): PromptConfigScopeData {
      const cleanId = id.trim();
      return update(scope, current => {
        const target = current.customSkills.find(item => item.id === cleanId);
        if (!target) throw new Error('未找到对应的自定义写作 Skill');
        const nextName = (patch.name !== undefined ? patch.name : target.name).trim();
        const nextPrompt = (patch.prompt !== undefined ? patch.prompt : target.prompt).trim();
        if (!nextName || !nextPrompt) throw new Error('写作 Skill 名称与执行规范不能为空');
        return {
          ...current,
          customSkills: current.customSkills.map(item => (
            item.id === cleanId
              ? {
                ...item,
                ...patch,
                name: nextName,
                prompt: nextPrompt,
                ...(patch.nameJa !== undefined ? { nameJa: patch.nameJa.trim() || undefined } : {}),
                ...(patch.description !== undefined ? { description: patch.description.trim() } : {}),
                ...(patch.promptJa !== undefined ? { promptJa: patch.promptJa.trim() || undefined } : {}),
                builtIn: false,
              }
              : item
          )),
        };
      });
    },
    deleteCustomSkill(scope: PromptScope, id: string): PromptConfigScopeData {
      return update(scope, current => ({
        ...current,
        customSkills: current.customSkills.filter(s => s.id !== id),
        selection: {
          ...current.selection,
          activeSkillIds: current.selection.activeSkillIds.filter(sid => sid !== id),
        },
      }));
    },
    resetScope(scope: PromptScope): PromptConfigScopeData {
      storage.removeItem(keyFor(scope));
      return emptyPromptScopeData();
    },
    exportConfigJson(projectId?: string): string {
      const scopeData = projectId ? read({ projectId }) : read('global');
      return JSON.stringify({
        format: 'lightnovel-studio-prompts',
        version: 1,
        scope: projectId ? 'project' : 'global',
        scopeData,
      }, null, 2);
    },
    importConfigJson(raw: string, scope: PromptScope): PromptConfigScopeData {
      let json: unknown;
      try {
        json = JSON.parse(raw);
      } catch {
        throw new Error('提示词文件不是合法的 JSON');
      }
      const envelope = exportEnvelopeSchema.safeParse(json);
      if (envelope.success) {
        return write(scope, envelope.data.scopeData);
      }
      const direct = strictImportScopeSchema.safeParse(json);
      if (direct.success) {
        return write(scope, {
          customPrompts: direct.data.customPrompts ?? [],
          promptOverrides: direct.data.promptOverrides ?? {},
          customStyles: direct.data.customStyles ?? [],
          styleOverrides: direct.data.styleOverrides ?? {},
          customSkills: direct.data.customSkills ?? [],
          skillOverrides: direct.data.skillOverrides ?? {},
          selection: direct.data.selection ?? { activePromptIds: {}, activeSkillIds: [] },
        });
      }
      throw new Error('提示词 JSON 缺少有效的 customPrompts / promptOverrides / customStyles / styleOverrides / customSkills / skillOverrides / selection 结构');
    },
    buildWritingDirectives(projectId: string, lang: Lang): string {
      const merged = this.getEffective(projectId, lang);
      const writerPrompt = getEffectiveRolePromptText(merged, 'writer', lang);
      const style = merged.activeStyleId
        ? merged.styles.find(s => s.id === merged.activeStyleId)
        : undefined;
      const skills = merged.skills.filter(s => merged.activeSkillIds.includes(s.id));
      return composeWritingDirectives({
        writerPrompt,
        style,
        skills,
        narrativeVoice: merged.narrativeVoice,
        lang,
      });
    },
    getRolePrompt(projectId: string, lang: Lang, role: PromptRole, overrideTemplateId?: string): string {
      const merged = this.getEffective(projectId, lang);
      return getEffectiveRolePromptText(merged, role, lang, overrideTemplateId);
    },
  };
}

export const promptConfigStore = createPromptConfigStore();
