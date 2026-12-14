import React, { useEffect, useMemo, useState } from 'react';
import {
  Check,
  Download,
  Eye,
  FileText,
  Layers,
  Plus,
  RotateCcw,
  Save,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  Upload,
} from 'lucide-react';
import type { Project } from '../types';
import { DisplayOrder, usePresetDisplay } from './PresetDisplay';
import { PREVIEW_OTHER_TASKS } from '../llm';
import { promptConfigStore, type PromptScope } from '../services/prompt-config-store';
import {
  BUILT_IN_PROMPTS,
  BUILT_IN_WRITING_SKILLS,
  BUILT_IN_WRITING_STYLES,
  NARRATIVE_VOICE_OPTIONS,
  PROMPT_ROLE_META,
  type NarrativeVoice,
  type PromptRole,
  type WritingSkillCategory,
} from '../utils/prompt-presets';

interface Props {
  project: Project;
}

type Section = PromptRole | 'styles' | 'skills';

export default function PromptStudioPanel({ project }: Props) {
  const { label, voiceLabel } = usePresetDisplay();
  const SKILL_CATEGORY_LABELS: Record<WritingSkillCategory, string> = {
    jp_format: label('日轻组版规范', '組版ルール'), prose: label('文笔与演出', '文章と演出'), dialogue: label('对话与内心', '会話と心情'),
    pacing: label('节奏与钩子', 'テンポと引き'), plot: label('伏笔与视角', '伏線と視点'), custom: label('自定义', 'カスタム'),
  };
  const [scopeKind, setScopeKind] = useState<'project' | 'global'>('project');
  const [section, setSection] = useState<Section>('writer');
  const [tick, setTick] = useState(0);
  const [notice, setNotice] = useState('');
  const [showImport, setShowImport] = useState(false);
  const [importJson, setImportJson] = useState('');
  const [showPreview, setShowPreview] = useState(false);

  const [selectedPromptId, setSelectedPromptId] = useState<string>('writer-ln-default');
  const [editPromptTitle, setEditPromptTitle] = useState('');
  const [editPromptTitleJa, setEditPromptTitleJa] = useState('');
  const [editPromptDesc, setEditPromptDesc] = useState('');
  const [editContent, setEditContent] = useState('');
  const [editContentJa, setEditContentJa] = useState('');

  const [selectedStyleId, setSelectedStyleId] = useState<string>('style-narou-web');
  const [editStyleName, setEditStyleName] = useState('');
  const [editStyleNameJa, setEditStyleNameJa] = useState('');
  const [editStyleTags, setEditStyleTags] = useState('');
  const [editStyleDesc, setEditStyleDesc] = useState('');
  const [editStylePrompt, setEditStylePrompt] = useState('');
  const [editStylePromptJa, setEditStylePromptJa] = useState('');

  const [selectedSkillId, setSelectedSkillId] = useState<string>('skill-jp-typography');
  const [editSkillName, setEditSkillName] = useState('');
  const [editSkillNameJa, setEditSkillNameJa] = useState('');
  const [editSkillCat, setEditSkillCat] = useState<WritingSkillCategory>('custom');
  const [editSkillDesc, setEditSkillDesc] = useState('');
  const [editSkillPrompt, setEditSkillPrompt] = useState('');
  const [editSkillPromptJa, setEditSkillPromptJa] = useState('');

  const [showNewPrompt, setShowNewPrompt] = useState(false);
  const [newPromptTitle, setNewPromptTitle] = useState('');
  const [newPromptTitleJa, setNewPromptTitleJa] = useState('');
  const [newPromptDesc, setNewPromptDesc] = useState('');
  const [newPromptContent, setNewPromptContent] = useState('');
  const [newPromptContentJa, setNewPromptContentJa] = useState('');

  const [showNewStyle, setShowNewStyle] = useState(false);
  const [newStyleName, setNewStyleName] = useState('');
  const [newStyleNameJa, setNewStyleNameJa] = useState('');
  const [newStyleTags, setNewStyleTags] = useState('日轻, 自定义');
  const [newStyleDesc, setNewStyleDesc] = useState('');
  const [newStylePrompt, setNewStylePrompt] = useState('');
  const [newStylePromptJa, setNewStylePromptJa] = useState('');

  const [showNewSkill, setShowNewSkill] = useState(false);
  const [newSkillName, setNewSkillName] = useState('');
  const [newSkillNameJa, setNewSkillNameJa] = useState('');
  const [newSkillCat, setNewSkillCat] = useState<WritingSkillCategory>('custom');
  const [newSkillDesc, setNewSkillDesc] = useState('');
  const [newSkillPrompt, setNewSkillPrompt] = useState('');
  const [newSkillPromptJa, setNewSkillPromptJa] = useState('');

  const activeScope: PromptScope = scopeKind === 'global' ? 'global' : { projectId: project.id };

  const workspace = useMemo(() => {
    void tick;
    const globalData = promptConfigStore.getGlobal();
    const projectData = promptConfigStore.getProject(project.id);
    const scopeData = scopeKind === 'global' ? globalData : projectData;
    const merged = promptConfigStore.getEffective(project.id, project.lang);
    const assembledDirectives = promptConfigStore.buildWritingDirectives(project.id, project.lang);
    return { globalData, projectData, scopeData, merged, assembledDirectives };
  }, [tick, scopeKind, project.id, project.lang]);

  const bump = (msg = '') => {
    setTick(v => v + 1);
    if (msg) setNotice(msg);
  };

  const isRoleSection = section === 'writer' || section === 'translator' || section === 'reviewer' || section === 'validator' || section === 'planner';
  const rolePrompts = useMemo(
    () => (isRoleSection ? workspace.merged.prompts.filter(p => p.role === section) : []),
    [isRoleSection, section, workspace.merged.prompts],
  );

  const selectedPrompt = useMemo(
    () => rolePrompts.find(p => p.id === selectedPromptId) || rolePrompts[0],
    [rolePrompts, selectedPromptId],
  );
  const selectedStyle = useMemo(
    () => workspace.merged.styles.find(s => s.id === selectedStyleId) || workspace.merged.styles[0],
    [workspace.merged.styles, selectedStyleId],
  );
  const selectedSkill = useMemo(
    () => workspace.merged.skills.find(s => s.id === selectedSkillId) || workspace.merged.skills[0],
    [workspace.merged.skills, selectedSkillId],
  );

  useEffect(() => {
    if (!isRoleSection) return;
    if (!rolePrompts.some(p => p.id === selectedPromptId)) {
      const preferredId = workspace.merged.activePromptIds[section];
      setSelectedPromptId(preferredId || rolePrompts[0]?.id || '');
    }
  }, [isRoleSection, rolePrompts, selectedPromptId, section, workspace.merged.activePromptIds]);

  useEffect(() => {
    if (!workspace.merged.styles.some(s => s.id === selectedStyleId)) {
      setSelectedStyleId(workspace.merged.activeStyleId || workspace.merged.styles[0]?.id || '');
    }
  }, [workspace.merged.styles, workspace.merged.activeStyleId, selectedStyleId]);

  useEffect(() => {
    if (!workspace.merged.skills.some(s => s.id === selectedSkillId)) {
      setSelectedSkillId(workspace.merged.activeSkillIds[0] || workspace.merged.skills[0]?.id || '');
    }
  }, [workspace.merged.skills, workspace.merged.activeSkillIds, selectedSkillId]);

  useEffect(() => {
    if (selectedPrompt) {
      setEditPromptTitle(selectedPrompt.title);
      setEditPromptTitleJa(selectedPrompt.titleJa || '');
      setEditPromptDesc(selectedPrompt.description || '');
      setEditContent(selectedPrompt.content);
      setEditContentJa(selectedPrompt.contentJa || '');
    }
  }, [
    selectedPrompt?.id,
    selectedPrompt?.title,
    selectedPrompt?.titleJa,
    selectedPrompt?.description,
    selectedPrompt?.content,
    selectedPrompt?.contentJa,
  ]);

  useEffect(() => {
    if (selectedStyle) {
      setEditStyleName(selectedStyle.name);
      setEditStyleNameJa(selectedStyle.nameJa || '');
      setEditStyleTags(selectedStyle.tags.join(', '));
      setEditStyleDesc(selectedStyle.description || '');
      setEditStylePrompt(selectedStyle.prompt);
      setEditStylePromptJa(selectedStyle.promptJa || '');
    }
  }, [
    selectedStyle?.id,
    selectedStyle?.name,
    selectedStyle?.nameJa,
    selectedStyle?.description,
    selectedStyle?.tags,
    selectedStyle?.prompt,
    selectedStyle?.promptJa,
  ]);

  useEffect(() => {
    if (selectedSkill) {
      setEditSkillName(selectedSkill.name);
      setEditSkillNameJa(selectedSkill.nameJa || '');
      setEditSkillCat(selectedSkill.category);
      setEditSkillDesc(selectedSkill.description || '');
      setEditSkillPrompt(selectedSkill.prompt);
      setEditSkillPromptJa(selectedSkill.promptJa || '');
    }
  }, [
    selectedSkill?.id,
    selectedSkill?.name,
    selectedSkill?.nameJa,
    selectedSkill?.category,
    selectedSkill?.description,
    selectedSkill?.prompt,
    selectedSkill?.promptJa,
  ]);

  const isCustomPromptInScope = Boolean(
    selectedPrompt && workspace.scopeData.customPrompts.some(p => p.id === selectedPrompt.id),
  );
  const isCustomStyleInScope = Boolean(
    selectedStyle && workspace.scopeData.customStyles.some(s => s.id === selectedStyle.id),
  );
  const isCustomSkillInScope = Boolean(
    selectedSkill && workspace.scopeData.customSkills.some(s => s.id === selectedSkill.id),
  );

  const handleSavePrompt = () => {
    if (!selectedPrompt) return;
    try {
      if (isCustomPromptInScope) {
        promptConfigStore.updateCustomPrompt(activeScope, selectedPrompt.id, {
          title: editPromptTitle,
          titleJa: editPromptTitleJa,
          description: editPromptDesc,
          content: editContent,
          contentJa: editContentJa,
        });
      } else {
        promptConfigStore.savePromptOverride(activeScope, selectedPrompt.id, editContent, editContentJa);
      }
      bump(`已保存「${isCustomPromptInScope ? editPromptTitle.trim() || selectedPrompt.title : selectedPrompt.title}」的${scopeKind === 'global' ? '全局' : '本作'}提示词`);
    } catch (e) {
      setNotice(`保存失败：${e instanceof Error ? e.message : String(e)}`);
    }
  };

  const handleResetPrompt = () => {
    if (!selectedPrompt) return;
    promptConfigStore.resetPromptOverride(activeScope, selectedPrompt.id);
    const builtIn = BUILT_IN_PROMPTS.find(p => p.id === selectedPrompt.id);
    const fallbackGlobal = workspace.globalData.customPrompts.find(p => p.id === selectedPrompt.id);
    const base = builtIn || fallbackGlobal;
    if (base) {
      setEditContent(base.content);
      setEditContentJa(base.contentJa || '');
    }
    bump(`已还原「${selectedPrompt.title}」在本作用域的修改`);
  };

  const handleSaveStyle = () => {
    if (!selectedStyle) return;
    try {
      if (isCustomStyleInScope) {
        const tags = editStyleTags.split(/[\n,，、;；]+/).map(s => s.trim()).filter(Boolean);
        promptConfigStore.updateCustomStyle(activeScope, selectedStyle.id, {
          name: editStyleName,
          nameJa: editStyleNameJa,
          tags,
          description: editStyleDesc,
          prompt: editStylePrompt,
          promptJa: editStylePromptJa,
        });
      } else {
        promptConfigStore.saveStyleOverride(activeScope, selectedStyle.id, editStylePrompt, editStylePromptJa);
      }
      bump(`已保存文风「${isCustomStyleInScope ? editStyleName.trim() || selectedStyle.name : selectedStyle.name}」的${scopeKind === 'global' ? '全局' : '本作'}指令`);
    } catch (e) {
      setNotice(`保存失败：${e instanceof Error ? e.message : String(e)}`);
    }
  };

  const handleResetStyle = () => {
    if (!selectedStyle) return;
    promptConfigStore.resetStyleOverride(activeScope, selectedStyle.id);
    const builtIn = BUILT_IN_WRITING_STYLES.find(s => s.id === selectedStyle.id);
    const fallbackGlobal = workspace.globalData.customStyles.find(s => s.id === selectedStyle.id);
    const base = builtIn || fallbackGlobal;
    if (base) {
      setEditStylePrompt(base.prompt);
      setEditStylePromptJa(base.promptJa || '');
    }
    bump(`已还原文风「${selectedStyle.name}」在本作用域的修改`);
  };

  const handleSaveSkill = () => {
    if (!selectedSkill) return;
    try {
      if (isCustomSkillInScope) {
        promptConfigStore.updateCustomSkill(activeScope, selectedSkill.id, {
          name: editSkillName,
          nameJa: editSkillNameJa,
          category: editSkillCat,
          description: editSkillDesc,
          prompt: editSkillPrompt,
          promptJa: editSkillPromptJa,
        });
      } else {
        promptConfigStore.saveSkillOverride(activeScope, selectedSkill.id, editSkillPrompt, editSkillPromptJa);
      }
      bump(`已保存写作 Skill「${isCustomSkillInScope ? editSkillName.trim() || selectedSkill.name : selectedSkill.name}」的${scopeKind === 'global' ? '全局' : '本作'}规范`);
    } catch (e) {
      setNotice(`保存失败：${e instanceof Error ? e.message : String(e)}`);
    }
  };

  const handleResetSkill = () => {
    if (!selectedSkill) return;
    promptConfigStore.resetSkillOverride(activeScope, selectedSkill.id);
    const builtIn = BUILT_IN_WRITING_SKILLS.find(s => s.id === selectedSkill.id);
    const fallbackGlobal = workspace.globalData.customSkills.find(s => s.id === selectedSkill.id);
    const base = builtIn || fallbackGlobal;
    if (base) {
      setEditSkillPrompt(base.prompt);
      setEditSkillPromptJa(base.promptJa || '');
    }
    bump(`已还原写作 Skill「${selectedSkill.name}」在本作用域的修改`);
  };

  const handleAddPrompt = (e: React.FormEvent) => {
    e.preventDefault();
    if (!isRoleSection) return;
    try {
      const updated = promptConfigStore.addCustomPrompt(activeScope, {
        role: section,
        title: newPromptTitle,
        titleJa: newPromptTitleJa,
        description: newPromptDesc,
        content: newPromptContent,
        contentJa: newPromptContentJa,
      });
      const created = updated.customPrompts[updated.customPrompts.length - 1];
      setShowNewPrompt(false);
      setNewPromptTitle('');
      setNewPromptTitleJa('');
      setNewPromptDesc('');
      setNewPromptContent('');
      setNewPromptContentJa('');
      if (created) setSelectedPromptId(created.id);
      bump('已添加自定义提示词');
    } catch (err) {
      setNotice(`添加失败：${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const handleAddStyle = (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const tags = newStyleTags.split(/[\n,，、;；]+/).map(s => s.trim()).filter(Boolean);
      const updated = promptConfigStore.addCustomStyle(activeScope, {
        name: newStyleName,
        nameJa: newStyleNameJa,
        tags,
        description: newStyleDesc,
        prompt: newStylePrompt,
        promptJa: newStylePromptJa,
      });
      const created = updated.customStyles[updated.customStyles.length - 1];
      if (created) {
        promptConfigStore.setActiveStyle(activeScope, created.id);
        setSelectedStyleId(created.id);
      }
      setShowNewStyle(false);
      setNewStyleName('');
      setNewStyleNameJa('');
      setNewStyleDesc('');
      setNewStylePrompt('');
      setNewStylePromptJa('');
      bump('已创建并应用自定义文风');
    } catch (err) {
      setNotice(`创建失败：${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const handleAddSkill = (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const updated = promptConfigStore.addCustomSkill(activeScope, {
        name: newSkillName,
        nameJa: newSkillNameJa,
        category: newSkillCat,
        description: newSkillDesc,
        prompt: newSkillPrompt,
        promptJa: newSkillPromptJa,
      });
      const created = updated.customSkills[updated.customSkills.length - 1];
      if (created) {
        promptConfigStore.toggleSkill(activeScope, created.id);
        setSelectedSkillId(created.id);
      }
      setShowNewSkill(false);
      setNewSkillName('');
      setNewSkillNameJa('');
      setNewSkillDesc('');
      setNewSkillPrompt('');
      setNewSkillPromptJa('');
      bump('已创建并启用自定义写作 Skill');
    } catch (err) {
      setNotice(`创建失败：${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const handleExport = () => {
    const json = promptConfigStore.exportConfigJson(scopeKind === 'project' ? project.id : undefined);
    const blob = new Blob([json], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${scopeKind === 'global' ? 'global' : project.title}_prompts_skills.json`;
    a.click();
    URL.revokeObjectURL(url);
    setNotice('已导出提示词与文风 JSON');
  };

  const handleImport = () => {
    try {
      promptConfigStore.importConfigJson(importJson, activeScope);
      setImportJson('');
      setShowImport(false);
      bump('已导入并应用提示词配置');
    } catch (err) {
      setNotice(`导入失败：${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const sections: Array<{ key: Section; label: string; sub: string }> = [
    { key: 'writer', label: PROMPT_ROLE_META.writer.label, sub: PROMPT_ROLE_META.writer.sub },
    { key: 'translator', label: PROMPT_ROLE_META.translator.label, sub: PROMPT_ROLE_META.translator.sub },
    { key: 'reviewer', label: PROMPT_ROLE_META.reviewer.label, sub: PROMPT_ROLE_META.reviewer.sub },
    { key: 'validator', label: PROMPT_ROLE_META.validator.label, sub: PROMPT_ROLE_META.validator.sub },
    { key: 'planner', label: PROMPT_ROLE_META.planner.label, sub: PROMPT_ROLE_META.planner.sub },
    { key: 'styles', label: '日轻文风预设库', sub: '单选叙事基调（なろう/文庫/ラブコメ…）' },
    { key: 'skills', label: '写作 Skill 库', sub: '多选技法包（日轻组版/Show/台词/钩子…）' },
  ];

  const hasOverrideInScope = Boolean(selectedPrompt && workspace.scopeData.promptOverrides[selectedPrompt.id]);
  const baseline = BUILT_IN_PROMPTS.find(p => p.id === selectedPrompt?.id);
  const hasStyleOverrideInScope = Boolean(selectedStyle && workspace.scopeData.styleOverrides[selectedStyle.id]);
  const hasSkillOverrideInScope = Boolean(selectedSkill && workspace.scopeData.skillOverrides[selectedSkill.id]);

  return (
    <div className="flex h-full bg-stone-50">
      {/* 左侧目录 */}
      <aside className="w-64 shrink-0 border-r border-stone-200 bg-white flex flex-col p-4 overflow-y-auto scrollbar-thin">
        <div className="flex items-center gap-2 mb-3">
          <SlidersHorizontal size={16} className="text-rose-600" />
          <h2 className="text-sm font-semibold text-stone-800">提示词与文风工作台</h2>
          <DisplayOrder />
        </div>
        <label className="mb-4 flex items-start gap-2 text-xs leading-relaxed"><input type="checkbox" className="mt-1" defaultChecked={localStorage.getItem(PREVIEW_OTHER_TASKS) === '1'}
          onChange={e => localStorage.setItem(PREVIEW_OTHER_TASKS, e.target.checked ? '1' : '0')}/>{label('本机：规划、推敲与记忆发送前确认', 'プロット・推敲・記憶の送信前確認')}</label>

        <div className="mb-4 p-1 bg-stone-100 rounded-lg grid grid-cols-2 gap-1 text-xs">
          <button
            onClick={() => { setScopeKind('project'); setNotice(''); }}
            className={`py-1.5 rounded-md font-medium transition-colors ${scopeKind === 'project' ? 'bg-white text-rose-700 shadow-sm' : 'text-stone-500'}`}
          >
            当前作品配置
          </button>
          <button
            onClick={() => { setScopeKind('global'); setNotice(''); }}
            className={`py-1.5 rounded-md font-medium transition-colors ${scopeKind === 'global' ? 'bg-white text-rose-700 shadow-sm' : 'text-stone-500'}`}
          >
            全局默认模板
          </button>
        </div>

        <div className="space-y-1.5 mb-5">
          {sections.map(item => (
            <button
              key={item.key}
              onClick={() => { setSection(item.key); setShowNewPrompt(false); setShowNewStyle(false); setShowNewSkill(false); }}
              className={`w-full text-left px-3 py-2.5 rounded-xl border transition-all ${
                section === item.key
                  ? 'border-rose-200 bg-rose-50/70 text-rose-700'
                  : 'border-transparent hover:bg-stone-100 text-stone-700'
              }`}
            >
              <p className="text-xs font-medium">{item.label}</p>
              <p className="text-[11px] text-stone-400 mt-0.5 leading-snug">{item.sub}</p>
            </button>
          ))}
        </div>

        <div className="border-t border-stone-100 pt-3 mt-auto space-y-2">
          <label className="block text-[11px] font-medium text-stone-500">
            写作人称/视角偏好
            <select
              value={workspace.merged.narrativeVoice}
              onChange={e => {
                promptConfigStore.setNarrativeVoice(activeScope, e.target.value as NarrativeVoice);
                bump('已更新人称视角偏好');
              }}
              className="field-input mt-1 text-xs py-1.5"
            >
              {NARRATIVE_VOICE_OPTIONS.map(opt => (
                <option key={opt.value || 'default'} value={opt.value}>{voiceLabel(opt.value)}</option>
              ))}
            </select>
          </label>

          <div className="flex gap-1.5 pt-1">
            <button onClick={handleExport} className="btn-ghost text-xs flex-1 justify-center py-1.5">
              <Download size={12} /> 导出
            </button>
            <button onClick={() => setShowImport(v => !v)} className="btn-ghost text-xs flex-1 justify-center py-1.5">
              <Upload size={12} /> 导入
            </button>
            <button
              onClick={() => {
                if (!window.confirm(`确定重置${scopeKind === 'global' ? '全局' : '当前作品'}的自定义提示词、文风与选择？`)) return;
                promptConfigStore.resetScope(activeScope);
                bump('已重置当前作用域配置');
              }}
              title="重置本作用域配置"
              className="btn-ghost text-xs px-2 py-1.5 text-stone-400 hover:text-rose-600"
            >
              <RotateCcw size={12} />
            </button>
          </div>
        </div>
      </aside>

      {/* 右侧主区域 */}
      <div className="flex-1 flex flex-col overflow-hidden">
        {/* 顶栏状态与最终指令预览开关 */}
        <div className="px-6 py-3 bg-white border-b border-stone-200 flex flex-wrap items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-3 text-xs text-stone-500">
            <span className="px-2 py-0.5 rounded bg-stone-100 text-stone-700 font-medium">
              作品语言：{project.lang === 'ja' ? '日本語（将优先注入日文提示词）' : '中文（使用中文提示词）'}
            </span>
            <span>
              当前文风：
              <strong className="text-stone-800 ml-1">
                {workspace.merged.styles.find(s => s.id === workspace.merged.activeStyleId)?.name || '默认'}
              </strong>
            </span>
            <span>
              已启 Skill：<strong className="text-rose-700">{workspace.merged.activeSkillIds.length}</strong> 个
            </span>
          </div>

          <button
            onClick={() => setShowPreview(v => !v)}
            className="btn-ghost text-xs py-1.5"
          >
            <Eye size={13} /> {showPreview ? '收起最终写作指令预览' : '预览写作拼接指令'}
          </button>
        </div>

        {notice && (
          <div role="status" className="px-6 py-2 bg-emerald-50 border-b border-emerald-200 text-xs text-emerald-800 flex items-center justify-between">
            <span>{notice}</span>
            <button onClick={() => setNotice('')} className="text-emerald-700 hover:underline">关闭</button>
          </div>
        )}

        {showImport && (
          <div className="px-6 py-3 bg-white border-b border-stone-200">
            <p className="text-xs font-medium text-stone-700 mb-1.5">粘贴提示词与文风 JSON（导入到{scopeKind === 'global' ? '全局' : '当前作品'}）</p>
            <textarea
              rows={4}
              value={importJson}
              onChange={e => setImportJson(e.target.value)}
              placeholder='{"format":"lightnovel-studio-prompts","version":1,"scopeData":{...}}'
              className="field-input text-xs font-mono mb-2"
            />
            <div className="flex gap-2">
              <button onClick={handleImport} className="btn-primary text-xs py-1.5">确认导入</button>
              <button onClick={() => setShowImport(false)} className="btn-ghost text-xs py-1.5">取消</button>
            </div>
          </div>
        )}

        {showPreview && (
          <div className="px-6 py-3 bg-amber-50/70 border-b border-amber-200 max-h-60 overflow-auto scrollbar-thin">
            <p className="text-xs font-semibold text-amber-900 mb-1.5">
              以下指令会在写作台生成/续写/改写及创作引导写正文时自动注入到模型 Prompt：
            </p>
            <pre className="text-xs text-stone-700 whitespace-pre-wrap leading-relaxed font-sans bg-white/80 p-3 rounded-lg border border-amber-200/70">
              {workspace.assembledDirectives || '（当前未启用任何附加文风或 Skill）'}
            </pre>
          </div>
        )}

        {/* 主体内容 */}
        <div className="flex-1 overflow-auto p-6 scrollbar-thin">
          {isRoleSection && (
            <div className="max-w-5xl mx-auto grid grid-cols-12 gap-5">
              {/* 左侧模板列表 */}
              <div className="col-span-5 space-y-2.5">
                <div className="flex items-center justify-between mb-1">
                  <h3 className="text-sm font-semibold text-stone-800">{PROMPT_ROLE_META[section].label}</h3>
                  <button onClick={() => setShowNewPrompt(v => !v)} className="btn-ghost text-xs py-1 px-2">
                    <Plus size={12} /> 新建模板
                  </button>
                </div>

                {showNewPrompt && (
                  <form onSubmit={handleAddPrompt} className="bg-white border border-rose-200 rounded-xl p-3.5 space-y-2 shadow-sm">
                    <p className="text-xs font-semibold text-rose-700">新建{PROMPT_ROLE_META[section].label}</p>
                    <input
                      value={newPromptTitle}
                      onChange={e => setNewPromptTitle(e.target.value)}
                      placeholder="模板名称（如：百合日常细腻风）"
                      className="field-input text-xs py-1.5"
                    />
                    <input
                      value={newPromptTitleJa}
                      onChange={e => setNewPromptTitleJa(e.target.value)}
                      placeholder="日文标题（可选）"
                      className="field-input text-xs py-1.5"
                    />
                    <input
                      value={newPromptDesc}
                      onChange={e => setNewPromptDesc(e.target.value)}
                      placeholder="适用场景说明（可选）"
                      className="field-input text-xs py-1.5"
                    />
                    <textarea
                      rows={3}
                      value={newPromptContent}
                      onChange={e => setNewPromptContent(e.target.value)}
                      placeholder="中文提示词指令正文"
                      className="field-input text-xs"
                    />
                    <textarea
                      rows={3}
                      value={newPromptContentJa}
                      onChange={e => setNewPromptContentJa(e.target.value)}
                      placeholder="日文提示词指令正文（写日本語作品时优先使用）"
                      className="field-input text-xs"
                    />
                    <div className="flex gap-2">
                      <button type="submit" className="btn-primary text-xs py-1.5">保存模板</button>
                      <button type="button" onClick={() => setShowNewPrompt(false)} className="btn-ghost text-xs py-1.5">取消</button>
                    </div>
                  </form>
                )}

                {rolePrompts.map(tpl => {
                  const active = workspace.merged.activePromptIds[section] === tpl.id;
                  const selected = selectedPrompt?.id === tpl.id;
                  const overridden = Boolean(workspace.scopeData.promptOverrides[tpl.id]);
                  return (
                    <div
                      key={tpl.id}
                      onClick={() => setSelectedPromptId(tpl.id)}
                      className={`p-3.5 rounded-xl border cursor-pointer transition-all bg-white ${
                        selected ? 'border-rose-300 ring-1 ring-rose-200' : 'border-stone-200 hover:border-stone-300'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <p className="text-xs font-semibold text-stone-800 flex items-center gap-1.5 flex-wrap">
                            <span>{label(tpl.title, tpl.titleJa)}</span>
                            {active && <span className="text-[10px] px-1.5 py-0.5 rounded bg-rose-100 text-rose-700">当前生效</span>}
                            {!tpl.builtIn && <span className="text-[10px] px-1.5 py-0.5 rounded bg-sky-100 text-sky-700">自定义</span>}
                            {overridden && <span className="text-[10px] px-1.5 py-0.5 rounded bg-amber-100 text-amber-800">已改写</span>}
                          </p>
                        </div>
                        <button
                          type="button"
                          onClick={e => {
                            e.stopPropagation();
                            promptConfigStore.setActivePrompt(activeScope, section, tpl.id);
                            bump(`已将「${tpl.title}」设为当前${PROMPT_ROLE_META[section].label}`);
                          }}
                          className={`text-[11px] px-2 py-1 rounded-lg border shrink-0 ${
                            active
                              ? 'border-rose-200 bg-rose-50 text-rose-700'
                              : 'border-stone-200 bg-white text-stone-600 hover:bg-stone-50'
                          }`}
                        >
                          {active ? '生效中' : '启用'}
                        </button>
                      </div>
                      {tpl.description && <p className="text-[11px] text-stone-500 mt-1.5 leading-relaxed">{tpl.description}</p>}
                    </div>
                  );
                })}
              </div>

              {/* 右侧模板编辑器 */}
              <div className="col-span-7">
                {selectedPrompt ? (
                  <div className="bg-white border border-stone-200 rounded-2xl p-5 space-y-4">
                    <div className="flex items-start justify-between gap-3">
                      <div>
                        <h4 className="text-base font-semibold text-stone-900 flex items-center gap-2">
                          <FileText size={16} className="text-rose-600" />
                          {selectedPrompt.title}
                          {hasOverrideInScope && (
                            <span className="text-[10px] px-1.5 py-0.5 rounded bg-amber-100 text-amber-800 font-normal">已改写</span>
                          )}
                        </h4>
                        <p className="text-xs text-stone-400 mt-1">{selectedPrompt.description || '编辑此模板的中/日双语指令内容'}</p>
                      </div>
                      {isCustomPromptInScope && (
                        <button
                          onClick={() => {
                            if (!window.confirm(`删除自定义模板「${selectedPrompt.title}」？`)) return;
                            promptConfigStore.deleteCustomPrompt(activeScope, selectedPrompt.id);
                            bump('已删除自定义模板');
                          }}
                          className="text-xs text-stone-400 hover:text-rose-600 flex items-center gap-1 shrink-0"
                        >
                          <Trash2 size={13} /> 删除
                        </button>
                      )}
                    </div>

                    {isCustomPromptInScope && (
                      <div className="grid grid-cols-2 gap-3 bg-stone-50/80 p-3 rounded-xl border border-stone-100">
                        <div>
                          <label className="block text-[11px] font-medium text-stone-500 mb-1">模板名称</label>
                          <input value={editPromptTitle} onChange={e => setEditPromptTitle(e.target.value)} className="field-input text-xs py-1.5" />
                        </div>
                        <div>
                          <label className="block text-[11px] font-medium text-stone-500 mb-1">日文标题（可选）</label>
                          <input value={editPromptTitleJa} onChange={e => setEditPromptTitleJa(e.target.value)} className="field-input text-xs py-1.5" />
                        </div>
                        <div className="col-span-2">
                          <label className="block text-[11px] font-medium text-stone-500 mb-1">适用场景说明（可选）</label>
                          <input value={editPromptDesc} onChange={e => setEditPromptDesc(e.target.value)} className="field-input text-xs py-1.5" />
                        </div>
                      </div>
                    )}

                    <div>
                      <label className="block text-xs font-medium text-stone-600 mb-1.5">中文提示词正文</label>
                      <textarea
                        rows={6}
                        value={editContent}
                        onChange={e => setEditContent(e.target.value)}
                        className="field-input text-xs leading-relaxed"
                      />
                    </div>

                    <div>
                      <label className="block text-xs font-medium text-stone-600 mb-1.5">
                        日文提示词正文（作品语言为「日本語」时优先使用）
                      </label>
                      <textarea
                        rows={6}
                        value={editContentJa}
                        onChange={e => setEditContentJa(e.target.value)}
                        placeholder="日本語ライトノベル向けのプロンプト指示（空欄時は上の内容をフォールバック使用）"
                        className="field-input text-xs leading-relaxed"
                      />
                    </div>

                    {baseline && <details className="text-xs"><summary className="cursor-pointer">{label('对照内置版本', '標準版と比較')} · 2026.12 · {baseline.content === editContent && (baseline.contentJa ?? '') === editContentJa ? '一致' : '有差异'}</summary>
                      <div className="mt-3 grid gap-4 md:grid-cols-2">{[baseline.content, baseline.contentJa].map((value, i) => <div key={i}>
                        <strong>{i ? '日本語' : '中文'} · 内置</strong><p className="my-2 whitespace-pre-wrap leading-relaxed">{value || '未设置'}</p>
                        <strong>编辑稿</strong><p className="my-2 whitespace-pre-wrap leading-relaxed">{(i ? editContentJa : editContent) || '未设置'}</p>
                      </div>)}</div>
                    </details>}
                    <div className="flex flex-wrap items-center gap-2 pt-1">
                      <button onClick={handleSavePrompt} className="btn-primary text-xs">
                        <Save size={13} /> 保存到{scopeKind === 'global' ? '全局' : '当前作品'}
                      </button>
                      <button
                        onClick={() => {
                          promptConfigStore.setActivePrompt(activeScope, section, selectedPrompt.id);
                          bump(`已启用「${selectedPrompt.title}」`);
                        }}
                        className="btn-ghost text-xs"
                      >
                        <Check size={13} /> 设为默认生效
                      </button>
                      {!isCustomPromptInScope && hasOverrideInScope && (
                        <button onClick={handleResetPrompt} className="btn-ghost text-xs text-amber-700">
                          <RotateCcw size={13} /> {selectedPrompt.builtIn ? '还原内置原文' : '撤销本作改写'}
                        </button>
                      )}
                    </div>
                  </div>
                ) : (
                  <div className="bg-white border border-stone-200 rounded-2xl p-8 text-center text-sm text-stone-400">
                    请从左侧选择一条提示词模板
                  </div>
                )}
              </div>
            </div>
          )}

          {section === 'styles' && (
            <div className="max-w-5xl mx-auto space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h3 className="text-base font-semibold text-stone-800 flex items-center gap-2">
                    <Sparkles size={16} className="text-rose-600" /> 日轻与小说文风预设库（单选）
                  </h3>
                  <p className="text-xs text-stone-500 mt-1">点击列表查看与修改中/日文指令，点击右侧按钮切换当前生效文风（支持对内置预设进行局部改写并还原）。</p>
                </div>
                <div className="flex gap-2">
                  {workspace.merged.activeStyleId && (
                    <button
                      onClick={() => {
                        promptConfigStore.setActiveStyle(activeScope, '');
                        bump('已切换为默认（不额外指定文风）');
                      }}
                      className="btn-ghost text-xs"
                    >
                      取消当前文风
                    </button>
                  )}
                  <button onClick={() => setShowNewStyle(v => !v)} className="btn-primary text-xs">
                    <Plus size={13} /> 新增自定义文风
                  </button>
                </div>
              </div>

              {showNewStyle && (
                <form onSubmit={handleAddStyle} className="bg-white border border-rose-200 rounded-2xl p-4 space-y-3">
                  <div className="grid grid-cols-3 gap-3">
                    <input value={newStyleName} onChange={e => setNewStyleName(e.target.value)} placeholder="文风名称（如：京都怪谈清冷体）" className="field-input text-xs" />
                    <input value={newStyleNameJa} onChange={e => setNewStyleNameJa(e.target.value)} placeholder="日文名称（可选）" className="field-input text-xs" />
                    <input value={newStyleTags} onChange={e => setNewStyleTags(e.target.value)} placeholder="标签（逗号分隔）" className="field-input text-xs" />
                  </div>
                  <input value={newStyleDesc} onChange={e => setNewStyleDesc(e.target.value)} placeholder="简短描述这种文风的特点与适用题材" className="field-input text-xs" />
                  <div className="grid grid-cols-2 gap-3">
                    <textarea rows={3} value={newStylePrompt} onChange={e => setNewStylePrompt(e.target.value)} placeholder="中文文风执行指令" className="field-input text-xs" />
                    <textarea rows={3} value={newStylePromptJa} onChange={e => setNewStylePromptJa(e.target.value)} placeholder="日文文风执行指令（可选）" className="field-input text-xs" />
                  </div>
                  <div className="flex gap-2">
                    <button type="submit" className="btn-primary text-xs">保存并应用</button>
                    <button type="button" onClick={() => setShowNewStyle(false)} className="btn-ghost text-xs">取消</button>
                  </div>
                </form>
              )}

              <div className="grid grid-cols-12 gap-5">
                <div className="col-span-5 space-y-2.5">
                  {workspace.merged.styles.map(style => {
                    const active = workspace.merged.activeStyleId === style.id;
                    const selected = selectedStyle?.id === style.id;
                    const overridden = Boolean(workspace.scopeData.styleOverrides[style.id]);
                    return (
                      <div
                        key={style.id}
                        onClick={() => setSelectedStyleId(style.id)}
                        className={`p-3.5 rounded-xl border cursor-pointer transition-all bg-white ${
                          selected ? 'border-rose-300 ring-1 ring-rose-200' : 'border-stone-200 hover:border-stone-300'
                        }`}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <p className="text-xs font-semibold text-stone-800 flex items-center gap-1.5 flex-wrap">
                              <span>{label(style.name, style.nameJa)}</span>
                              {active && <span className="text-[10px] px-1.5 py-0.5 rounded bg-rose-100 text-rose-700">使用中</span>}
                              {!style.builtIn && <span className="text-[10px] px-1.5 py-0.5 rounded bg-sky-100 text-sky-700">自定义</span>}
                              {overridden && <span className="text-[10px] px-1.5 py-0.5 rounded bg-amber-100 text-amber-800">已改写</span>}
                            </p>
                          </div>
                          <button
                            type="button"
                            onClick={e => {
                              e.stopPropagation();
                              promptConfigStore.setActiveStyle(activeScope, active ? '' : style.id);
                              bump(active ? '已取消文风限制' : `已应用文风：${style.name}`);
                            }}
                            className={`text-[11px] px-2 py-1 rounded-lg border shrink-0 ${
                              active
                                ? 'border-rose-200 bg-rose-50 text-rose-700'
                                : 'border-stone-200 bg-white text-stone-600 hover:bg-stone-50'
                            }`}
                          >
                            {active ? '使用中' : '选用'}
                          </button>
                        </div>
                        {style.description && <p className="text-[11px] text-stone-500 mt-1.5 leading-relaxed">{style.description}</p>}
                        {style.tags.length > 0 && (
                          <div className="flex flex-wrap gap-1 mt-2">
                            {style.tags.map(tag => (
                              <span key={tag} className="text-[10px] px-1.5 py-0.5 rounded bg-stone-100 text-stone-600">{tag}</span>
                            ))}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>

                <div className="col-span-7">
                  {selectedStyle ? (
                    <div className="bg-white border border-stone-200 rounded-2xl p-5 space-y-4">
                      <div className="flex items-start justify-between gap-3">
                        <div>
                          <h4 className="text-base font-semibold text-stone-900 flex items-center gap-2">
                            <Sparkles size={16} className="text-rose-600" />
                            {selectedStyle.name}
                            {hasStyleOverrideInScope && (
                              <span className="text-[10px] px-1.5 py-0.5 rounded bg-amber-100 text-amber-800 font-normal">已改写</span>
                            )}
                          </h4>
                          <p className="text-xs text-stone-400 mt-1">{selectedStyle.description || '编辑此文风的中/日双语执行指令'}</p>
                        </div>
                        {isCustomStyleInScope && (
                          <button
                            onClick={() => {
                              if (!window.confirm(`删除自定义文风「${selectedStyle.name}」？`)) return;
                              promptConfigStore.deleteCustomStyle(activeScope, selectedStyle.id);
                              bump('已删除自定义文风');
                            }}
                            className="text-xs text-stone-400 hover:text-rose-600 flex items-center gap-1 shrink-0"
                          >
                            <Trash2 size={13} /> 删除
                          </button>
                        )}
                      </div>

                      {isCustomStyleInScope && (
                        <div className="grid grid-cols-3 gap-3 bg-stone-50/80 p-3 rounded-xl border border-stone-100">
                          <div>
                            <label className="block text-[11px] font-medium text-stone-500 mb-1">文风名称</label>
                            <input value={editStyleName} onChange={e => setEditStyleName(e.target.value)} className="field-input text-xs py-1.5" />
                          </div>
                          <div>
                            <label className="block text-[11px] font-medium text-stone-500 mb-1">日文名称（可选）</label>
                            <input value={editStyleNameJa} onChange={e => setEditStyleNameJa(e.target.value)} className="field-input text-xs py-1.5" />
                          </div>
                          <div>
                            <label className="block text-[11px] font-medium text-stone-500 mb-1">标签（逗号分隔）</label>
                            <input value={editStyleTags} onChange={e => setEditStyleTags(e.target.value)} className="field-input text-xs py-1.5" />
                          </div>
                          <div className="col-span-3">
                            <label className="block text-[11px] font-medium text-stone-500 mb-1">适用题材与简介（可选）</label>
                            <input value={editStyleDesc} onChange={e => setEditStyleDesc(e.target.value)} className="field-input text-xs py-1.5" />
                          </div>
                        </div>
                      )}

                      <div>
                        <label className="block text-xs font-medium text-stone-600 mb-1.5">中文文风执行指令</label>
                        <textarea
                          rows={5}
                          value={editStylePrompt}
                          onChange={e => setEditStylePrompt(e.target.value)}
                          className="field-input text-xs leading-relaxed"
                        />
                      </div>

                      <div>
                        <label className="block text-xs font-medium text-stone-600 mb-1.5">
                          日文文风执行指令（作品语言为「日本語」时优先使用）
                        </label>
                        <textarea
                          rows={5}
                          value={editStylePromptJa}
                          onChange={e => setEditStylePromptJa(e.target.value)}
                          placeholder="日本語ライトノベル向けの文体指示（空欄時は上の内容をフォールバック使用）"
                          className="field-input text-xs leading-relaxed"
                        />
                      </div>

                      <div className="flex flex-wrap items-center gap-2 pt-1">
                        <button onClick={handleSaveStyle} className="btn-primary text-xs">
                          <Save size={13} /> 保存到{scopeKind === 'global' ? '全局' : '当前作品'}
                        </button>
                        <button
                          onClick={() => {
                            const active = workspace.merged.activeStyleId === selectedStyle.id;
                            promptConfigStore.setActiveStyle(activeScope, active ? '' : selectedStyle.id);
                            bump(active ? '已取消文风限制' : `已应用文风：${selectedStyle.name}`);
                          }}
                          className="btn-ghost text-xs"
                        >
                          <Check size={13} /> {workspace.merged.activeStyleId === selectedStyle.id ? '取消选用' : '应用此文风'}
                        </button>
                        {!isCustomStyleInScope && hasStyleOverrideInScope && (
                          <button onClick={handleResetStyle} className="btn-ghost text-xs text-amber-700">
                            <RotateCcw size={13} /> {selectedStyle.builtIn ? '还原内置原文' : '撤销本作改写'}
                          </button>
                        )}
                      </div>
                    </div>
                  ) : (
                    <div className="bg-white border border-stone-200 rounded-2xl p-8 text-center text-sm text-stone-400">
                      请从左侧选择一种文风预设
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}

          {section === 'skills' && (
            <div className="max-w-5xl mx-auto space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h3 className="text-base font-semibold text-stone-800 flex items-center gap-2">
                    <Layers size={16} className="text-rose-600" /> 写作 Skill 技能包（可多选叠加）
                  </h3>
                  <p className="text-xs text-stone-500 mt-1">点击列表查看与编辑具体规范，点击「启用/已启用」按钮叠加组合多个 Skill；所有内置 Skill 均支持非破坏性改写与还原。</p>
                </div>
                <div className="flex gap-2">
                  {workspace.merged.activeSkillIds.length > 0 && (
                    <button
                      onClick={() => {
                        promptConfigStore.setActiveSkills(activeScope, []);
                        bump('已清空当前启用的写作 Skill');
                      }}
                      className="btn-ghost text-xs"
                    >
                      清空已选 ({workspace.merged.activeSkillIds.length})
                    </button>
                  )}
                  <button onClick={() => setShowNewSkill(v => !v)} className="btn-primary text-xs">
                    <Plus size={13} /> 新增写作 Skill
                  </button>
                </div>
              </div>

              {showNewSkill && (
                <form onSubmit={handleAddSkill} className="bg-white border border-rose-200 rounded-2xl p-4 space-y-3">
                  <div className="grid grid-cols-3 gap-3">
                    <input value={newSkillName} onChange={e => setNewSkillName(e.target.value)} placeholder="Skill 名称（如：饭菜香气食物描写）" className="field-input text-xs" />
                    <input value={newSkillNameJa} onChange={e => setNewSkillNameJa(e.target.value)} placeholder="日文名称（可选）" className="field-input text-xs" />
                    <select value={newSkillCat} onChange={e => setNewSkillCat(e.target.value as WritingSkillCategory)} className="field-input text-xs">
                      {Object.entries(SKILL_CATEGORY_LABELS).map(([k, label]) => (
                        <option key={k} value={k}>{label}</option>
                      ))}
                    </select>
                  </div>
                  <input value={newSkillDesc} onChange={e => setNewSkillDesc(e.target.value)} placeholder="简述该 Skill 解决什么写作问题" className="field-input text-xs" />
                  <div className="grid grid-cols-2 gap-3">
                    <textarea rows={3} value={newSkillPrompt} onChange={e => setNewSkillPrompt(e.target.value)} placeholder="中文执行规范" className="field-input text-xs" />
                    <textarea rows={3} value={newSkillPromptJa} onChange={e => setNewSkillPromptJa(e.target.value)} placeholder="日文执行规范（可选）" className="field-input text-xs" />
                  </div>
                  <div className="flex gap-2">
                    <button type="submit" className="btn-primary text-xs">保存并启用</button>
                    <button type="button" onClick={() => setShowNewSkill(false)} className="btn-ghost text-xs">取消</button>
                  </div>
                </form>
              )}

              <div className="grid grid-cols-12 gap-5">
                <div className="col-span-5 space-y-2.5">
                  {workspace.merged.skills.map(skill => {
                    const enabled = workspace.merged.activeSkillIds.includes(skill.id);
                    const selected = selectedSkill?.id === skill.id;
                    const overridden = Boolean(workspace.scopeData.skillOverrides[skill.id]);
                    return (
                      <div
                        key={skill.id}
                        onClick={() => setSelectedSkillId(skill.id)}
                        className={`p-3.5 rounded-xl border cursor-pointer transition-all bg-white ${
                          selected ? 'border-rose-300 ring-1 ring-rose-200' : 'border-stone-200 hover:border-stone-300'
                        }`}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <p className="text-xs font-semibold text-stone-800 flex items-center gap-1.5 flex-wrap">
                              <span>{label(skill.name, skill.nameJa)}</span>
                              <span className="text-[10px] px-1.5 py-0.5 rounded bg-stone-100 text-stone-600 font-normal">
                                {SKILL_CATEGORY_LABELS[skill.category]}
                              </span>
                              {!skill.builtIn && <span className="text-[10px] px-1.5 py-0.5 rounded bg-sky-100 text-sky-700 font-normal">自定义</span>}
                              {overridden && <span className="text-[10px] px-1.5 py-0.5 rounded bg-amber-100 text-amber-800 font-normal">已改写</span>}
                            </p>
                          </div>
                          <button
                            type="button"
                            onClick={e => {
                              e.stopPropagation();
                              promptConfigStore.toggleSkill(activeScope, skill.id);
                              bump(enabled ? `已停用 Skill：${skill.name}` : `已启用 Skill：${skill.name}`);
                            }}
                            className={`text-[11px] px-2 py-1 rounded-lg border shrink-0 ${
                              enabled
                                ? 'border-rose-200 bg-rose-50 text-rose-700'
                                : 'border-stone-200 bg-white text-stone-600 hover:bg-stone-50'
                            }`}
                          >
                            {enabled ? '已启用' : '启用'}
                          </button>
                        </div>
                        {skill.description && <p className="text-[11px] text-stone-500 mt-1.5 leading-relaxed">{skill.description}</p>}
                      </div>
                    );
                  })}
                </div>

                <div className="col-span-7">
                  {selectedSkill ? (
                    <div className="bg-white border border-stone-200 rounded-2xl p-5 space-y-4">
                      <div className="flex items-start justify-between gap-3">
                        <div>
                          <h4 className="text-base font-semibold text-stone-900 flex items-center gap-2 flex-wrap">
                            <Layers size={16} className="text-rose-600" />
                            <span>{selectedSkill.name}</span>
                            <span className="text-[10px] px-1.5 py-0.5 rounded bg-stone-100 text-stone-600 font-normal">
                              {SKILL_CATEGORY_LABELS[selectedSkill.category]}
                            </span>
                            {hasSkillOverrideInScope && (
                              <span className="text-[10px] px-1.5 py-0.5 rounded bg-amber-100 text-amber-800 font-normal">已改写</span>
                            )}
                          </h4>
                          <p className="text-xs text-stone-400 mt-1">{selectedSkill.description || '编辑此写作 Skill 的中/日双语执行规范'}</p>
                        </div>
                        {isCustomSkillInScope && (
                          <button
                            onClick={() => {
                              if (!window.confirm(`删除自定义 Skill「${selectedSkill.name}」？`)) return;
                              promptConfigStore.deleteCustomSkill(activeScope, selectedSkill.id);
                              bump('已删除自定义 Skill');
                            }}
                            className="text-xs text-stone-400 hover:text-rose-600 flex items-center gap-1 shrink-0"
                          >
                            <Trash2 size={13} /> 删除
                          </button>
                        )}
                      </div>

                      {isCustomSkillInScope && (
                        <div className="grid grid-cols-3 gap-3 bg-stone-50/80 p-3 rounded-xl border border-stone-100">
                          <div>
                            <label className="block text-[11px] font-medium text-stone-500 mb-1">Skill 名称</label>
                            <input value={editSkillName} onChange={e => setEditSkillName(e.target.value)} className="field-input text-xs py-1.5" />
                          </div>
                          <div>
                            <label className="block text-[11px] font-medium text-stone-500 mb-1">日文名称（可选）</label>
                            <input value={editSkillNameJa} onChange={e => setEditSkillNameJa(e.target.value)} className="field-input text-xs py-1.5" />
                          </div>
                          <div>
                            <label className="block text-[11px] font-medium text-stone-500 mb-1">所属分类</label>
                            <select value={editSkillCat} onChange={e => setEditSkillCat(e.target.value as WritingSkillCategory)} className="field-input text-xs py-1.5">
                              {Object.entries(SKILL_CATEGORY_LABELS).map(([k, label]) => (
                                <option key={k} value={k}>{label}</option>
                              ))}
                            </select>
                          </div>
                          <div className="col-span-3">
                            <label className="block text-[11px] font-medium text-stone-500 mb-1">适用场景简介（可选）</label>
                            <input value={editSkillDesc} onChange={e => setEditSkillDesc(e.target.value)} className="field-input text-xs py-1.5" />
                          </div>
                        </div>
                      )}

                      <div>
                        <label className="block text-xs font-medium text-stone-600 mb-1.5">中文执行规范</label>
                        <textarea
                          rows={5}
                          value={editSkillPrompt}
                          onChange={e => setEditSkillPrompt(e.target.value)}
                          className="field-input text-xs leading-relaxed"
                        />
                      </div>

                      <div>
                        <label className="block text-xs font-medium text-stone-600 mb-1.5">
                          日文执行规范（作品语言为「日本語」时优先使用）
                        </label>
                        <textarea
                          rows={5}
                          value={editSkillPromptJa}
                          onChange={e => setEditSkillPromptJa(e.target.value)}
                          placeholder="日本語ライトノベル向けの執筆スキル指示（空欄時は上の内容をフォールバック使用）"
                          className="field-input text-xs leading-relaxed"
                        />
                      </div>

                      <div className="flex flex-wrap items-center gap-2 pt-1">
                        <button onClick={handleSaveSkill} className="btn-primary text-xs">
                          <Save size={13} /> 保存到{scopeKind === 'global' ? '全局' : '当前作品'}
                        </button>
                        <button
                          onClick={() => {
                            const enabled = workspace.merged.activeSkillIds.includes(selectedSkill.id);
                            promptConfigStore.toggleSkill(activeScope, selectedSkill.id);
                            bump(enabled ? `已停用 Skill：${selectedSkill.name}` : `已启用 Skill：${selectedSkill.name}`);
                          }}
                          className="btn-ghost text-xs"
                        >
                          <Check size={13} /> {workspace.merged.activeSkillIds.includes(selectedSkill.id) ? '停用此 Skill' : '启用此 Skill'}
                        </button>
                        {!isCustomSkillInScope && hasSkillOverrideInScope && (
                          <button onClick={handleResetSkill} className="btn-ghost text-xs text-amber-700">
                            <RotateCcw size={13} /> {selectedSkill.builtIn ? '还原内置原文' : '撤销本作改写'}
                          </button>
                        )}
                      </div>
                    </div>
                  ) : (
                    <div className="bg-white border border-stone-200 rounded-2xl p-8 text-center text-sm text-stone-400">
                      请从左侧选择一条写作 Skill
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
