import React, { useEffect, useState } from 'react';
import { Plus, X } from 'lucide-react';
import type { Project } from '../types';
import { usePresetDisplay } from './PresetDisplay';
import {
  applyGenrePresetToProject,
  findGenrePreset,
  getProjectSubversionOps,
  toggleProjectSubversion,
  addCustomSubversionOp,
  removeCustomSubversionOp,
  MAX_CUSTOM_SUBVERSION_OPS,
  MAX_SELECTED_SUBVERSION_OPS,
  GENRE_CATEGORY_META,
  getGenresByCategory,
  type GenreCategory,
  type GenrePreset,
} from '../utils/genre-presets';

interface Props {
  project: Project;
  onChange: (project: Project) => void;
  onSyncPromptPreset?: (preset: GenrePreset) => void;
  disabled?: boolean;
  onNavigate?: (view: string) => void;
}

const CATEGORIES: GenreCategory[] = ['jp_core', 'jp_classic', 'general'];

export default function GenrePresetPicker({
  project,
  onChange,
  onSyncPromptPreset,
  disabled = false,
  onNavigate,
}: Props) {
  const matchedPreset = findGenrePreset(project.genre);
  const { label } = usePresetDisplay();
  const [activeCategory, setActiveCategory] = useState<GenreCategory>(
    matchedPreset?.category ?? 'jp_core',
  );
  const [feedback, setFeedback] = useState('');
  const [customOperatorInput, setCustomOperatorInput] = useState('');
  const selectedOperators = getProjectSubversionOps(project);
  const customOperators = [...new Set([...(project.customSubversionOps ?? []), ...selectedOperators.filter(operator => !matchedPreset?.subversionOps.includes(operator))])];

  useEffect(() => {
    if (matchedPreset) {
      setActiveCategory(matchedPreset.category);
    }
  }, [matchedPreset?.id]);

  const categoryPresets = getGenresByCategory(activeCategory);

  const selectPreset = (preset: GenrePreset) => {
    if (disabled) return;
    setFeedback('');
    onChange(applyGenrePresetToProject(project, preset));
  };

  const handleToggleSubversion = (operator: string) => {
    if (disabled) return;
    const wasSelected = selectedOperators.includes(operator);
    if (!wasSelected && selectedOperators.length >= MAX_SELECTED_SUBVERSION_OPS) {
      setFeedback(`最多启用 ${MAX_SELECTED_SUBVERSION_OPS} 个方向，请先取消其他方向。`);
      return;
    }
    onChange(toggleProjectSubversion(project, operator));
    setFeedback(wasSelected ? '已取消该反套路方向。' : '已启用该反套路方向，会用于 AI 创意与大纲规划。');
  };

  const handleAddCustomOperator = () => {
    if (disabled) return;
    const operator = customOperatorInput.trim();
    if (!operator) return;
    if (project.customSubversionOps?.includes(operator)) {
      setFeedback('本作已保存该自定义方向。');
      return;
    }
    if ((project.customSubversionOps?.length ?? 0) >= MAX_CUSTOM_SUBVERSION_OPS) {
      setFeedback(`每部作品最多保存 ${MAX_CUSTOM_SUBVERSION_OPS} 个自定义方向。`);
      return;
    }
    if (selectedOperators.length >= MAX_SELECTED_SUBVERSION_OPS) {
      setFeedback(`最多启用 ${MAX_SELECTED_SUBVERSION_OPS} 个方向，请先取消其他方向。`);
      return;
    }
    const next = addCustomSubversionOp(project, operator);
    onChange(toggleProjectSubversion(next, operator));
    setCustomOperatorInput('');
    setFeedback('已添加并启用自定义反套路方向。');
  };

  const handleFillStarter = (preset: GenrePreset) => {
    if (disabled) return;
    const next = applyGenrePresetToProject(project, preset, { fillEmptyFields: true });
    const filledNames: string[] = [];
    if (next.theme !== project.theme) filledNames.push('主题');
    if (next.emotionCurve !== project.emotionCurve) filledNames.push('情感曲线');
    if (next.world.constraints !== project.world.constraints) filledNames.push('世界限制');

    if (filledNames.length === 0) {
      setFeedback('主题、情感曲线与世界限制均已有内容，未覆盖原有设定。');
      return;
    }
    onChange(next);
    setFeedback(`已自动补全空白字段：${filledNames.join('、')}。`);
  };

  return (
    <div className="mb-5">
      <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
        <span className="text-sm font-medium text-stone-700">题材分类库</span>
        <div className="flex items-center gap-2 text-xs">
          <label htmlFor="custom-genre-input" className="text-stone-500">
            自定义题材
          </label>
          <input
            id="custom-genre-input"
            type="text"
            disabled={disabled}
            value={project.genre}
            onChange={e => {
              setFeedback('');
              onChange({ ...project, genre: e.target.value });
            }}
            placeholder="或直接输入任意题材标签…"
            className="field-input py-1 px-2.5 text-xs w-44"
          />
        </div>
      </div>

      {/* 分类切换 */}
      <div className="flex flex-wrap gap-1.5 mb-2.5" role="tablist" aria-label="题材分类">
        {CATEGORIES.map(cat => {
          const count = getGenresByCategory(cat).length;
          const active = activeCategory === cat;
          return (
            <button
              key={cat}
              type="button"
              role="tab"
              aria-selected={active}
              disabled={disabled}
              onClick={() => setActiveCategory(cat)}
              className={`text-xs px-3 py-1.5 rounded-lg border transition-colors ${
                active
                  ? 'border-ink-900 bg-ink-900 text-paper-50 font-medium'
                  : 'border-paper-300 bg-paper-50 text-stone-600 hover:bg-paper-200'
              }`}
            >
              {GENRE_CATEGORY_META[cat].label}
              <span className="ml-1 opacity-70">({count})</span>
            </button>
          );
        })}
      </div>

      <p className="text-xs text-stone-400 mb-3">
        {GENRE_CATEGORY_META[activeCategory].description}
      </p>

      {/* 题材网格 */}
      <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5 mb-3">
        {categoryPresets.map(preset => {
          const selected = matchedPreset?.id === preset.id;
          return (
            <button
              key={preset.id}
              type="button"
              disabled={disabled}
              onClick={() => selectPreset(preset)}
              className={`text-left rounded-xl border p-3 transition-all ${
                selected
                  ? 'border-rose-500 bg-rose-50/70 ring-1 ring-rose-500/20'
                  : 'border-paper-300 bg-paper-50 hover:border-paper-400 hover:bg-paper-100'
              }`}
            >
              <div className="flex items-center gap-2 mb-1">
                <span
                  aria-hidden="true"
                  className="w-2.5 h-2.5 rounded-full flex-shrink-0"
                  style={{ backgroundColor: preset.accentColor }}
                />
                <span className={`text-xs font-semibold break-words ${selected ? 'text-rose-800' : 'text-stone-800'}`}>
                  {label(preset.name, preset.nameJa)}
                </span>
              </div>
              <p className="text-[11px] text-stone-500 leading-relaxed line-clamp-2">
                {preset.summary}
              </p>
            </button>
          );
        })}
      </div>

      {/* 选中题材的结构蓝图与快捷操作 */}
      {matchedPreset && (
        <div className="rounded-xl border border-paper-300 bg-paper-100/70 p-4 space-y-3">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <div className="flex items-center gap-2">
                <span
                  aria-hidden="true"
                  className="w-2.5 h-2.5 rounded-full"
                  style={{ backgroundColor: matchedPreset.accentColor }}
                />
                <h3 className="text-xs font-semibold text-stone-800">
                  {label(matchedPreset.name, matchedPreset.nameJa)} · 叙事蓝图
                </h3>
                {matchedPreset.tags.map(tag => (
                  <span key={tag} className="text-[10px] px-1.5 py-0.5 rounded bg-paper-200 text-stone-600">
                    {tag}
                  </span>
                ))}
              </div>
              <p className="text-xs text-stone-600 mt-1.5">
                <span className="font-medium text-stone-700">情绪引擎：</span>
                {matchedPreset.coreEngine}
              </p>
            </div>
          </div>

          <div className="grid sm:grid-cols-2 gap-3 text-xs">
            <div className="rounded-lg border border-paper-200 bg-paper-50 p-3">
              <p className="font-medium text-stone-700 mb-1">核心剧情槽位</p>
              <ul className="space-y-1 text-stone-600 list-disc pl-4">
                {matchedPreset.plotSlots.map(slot => (
                  <li key={slot}>{slot}</li>
                ))}
              </ul>
            </div>
            <div className="rounded-lg border border-paper-200 bg-paper-50 p-3">
              <p className="font-medium text-stone-700 mb-1">节拍器控制</p>
              <p className="text-stone-600 leading-relaxed">{matchedPreset.pacingGuide}</p>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-paper-200">
            <div className="flex flex-wrap gap-2">
              {(matchedPreset.starterTheme || matchedPreset.starterEmotionCurve || matchedPreset.starterWorldConstraints) && (
                <button
                  type="button"
                  disabled={disabled}
                  onClick={() => handleFillStarter(matchedPreset)}
                  className="btn-ghost text-xs py-1 px-2.5"
                >
                  仅补齐尚未填写的题材建议
                </button>
              )}
              {onSyncPromptPreset && (
                <button
                  type="button"
                  disabled={disabled}
                  onClick={() => {
                    onSyncPromptPreset(matchedPreset);
                    setFeedback('已同步推荐写作文风、Skill 与叙事人称至本作配置。');
                  }}
                  className="btn-ghost text-xs py-1 px-2.5 text-rose-700"
                >
                  同步推荐文风与 Skill
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      <section className="mt-3 rounded-xl border border-paper-300 bg-paper-50 p-4 space-y-3">
        <div>
          <h3 className="text-xs font-semibold text-stone-800">反套路方向</h3>
          <p className="mt-1 text-[11px] leading-relaxed text-stone-500">点选启用，再次点击即可取消。启用的方向会用于 AI 创意、总纲、卷纲和连载话纲，不会写入作品概念。</p>
        </div>
        {matchedPreset?.subversionOps.length ? (
          <div className="space-y-1.5">
            <p className="text-[11px] font-medium text-stone-600">{label(matchedPreset.name, matchedPreset.nameJa)} · 内置方向</p>
            {matchedPreset.subversionOps.map(operator => {
              const selected = selectedOperators.includes(operator);
              return (
                <button key={operator} type="button" disabled={disabled} aria-pressed={selected}
                  onClick={() => handleToggleSubversion(operator)}
                  className={`w-full text-left text-[11px] px-2.5 py-1.5 rounded-lg border ${selected ? 'border-celadon-300 bg-celadon-50 text-celadon-800' : 'border-paper-300 bg-white text-stone-600 hover:border-paper-400'}`}>
                  {selected ? '✓ 已启用 · ' : '+ 启用 · '}{operator}
                </button>
              );
            })}
          </div>
        ) : null}
        {customOperators.length ? (
          <div className="space-y-1.5">
            <p className="text-[11px] font-medium text-stone-600">自定义或其他已保存方向</p>
            {customOperators.map(operator => {
              const selected = selectedOperators.includes(operator);
              const isCustom = project.customSubversionOps?.includes(operator) ?? false;
              return (
                <div key={operator} className="flex items-center gap-1.5">
                  <button type="button" disabled={disabled} aria-pressed={selected}
                    onClick={() => handleToggleSubversion(operator)}
                    className={`flex-1 text-left text-[11px] px-2.5 py-1.5 rounded-lg border ${selected ? 'border-celadon-300 bg-celadon-50 text-celadon-800' : 'border-paper-300 bg-white text-stone-600 hover:border-paper-400'}`}>
                    {selected ? '✓ 已启用 · ' : '+ 启用 · '}{operator}
                  </button>
                  {isCustom && (
                    <button type="button" disabled={disabled} title="删除自定义方向" aria-label={`删除自定义反套路方向：${operator}`}
                      onClick={() => onChange(removeCustomSubversionOp(project, operator))}
                      className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-stone-400 hover:bg-rose-50 hover:text-rose-700">
                      <X size={14} />
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        ) : null}
        {!matchedPreset?.subversionOps.length && !customOperators.length && (
          <p className="text-[11px] text-stone-500">当前题材没有内置方向，可以添加自己的创作要求。</p>
        )}
        <form className="flex flex-wrap gap-2" onSubmit={event => { event.preventDefault(); handleAddCustomOperator(); }}>
          <label className="sr-only" htmlFor="custom-subversion-input">自定义反套路方向</label>
          <input id="custom-subversion-input" type="text" maxLength={300} disabled={disabled}
            value={customOperatorInput} onChange={event => setCustomOperatorInput(event.target.value)}
            placeholder="例如：误会通过信息差解决，不靠故意隐瞒" className="field-input min-w-56 flex-1 py-1.5 text-xs" />
          <button type="submit" disabled={disabled || !customOperatorInput.trim() || (project.customSubversionOps?.length ?? 0) >= MAX_CUSTOM_SUBVERSION_OPS || selectedOperators.length >= MAX_SELECTED_SUBVERSION_OPS} className="btn-ghost text-xs py-1.5 px-2.5">
            <Plus size={13} />添加并启用
          </button>
        </form>
        {feedback && <p role="status" className="text-[11px] text-celadon-700">{feedback}</p>}
      </section>

      <section className="mt-3 rounded-xl border border-paper-200 bg-paper-50/70 p-3">
        <p className="text-[11px] leading-relaxed text-stone-600">题材建议只会补进空白字段：主题和全书情感曲线写入「故事总纲」，禁用概念写入「世界观」的「禁用词汇」。已有内容不会被覆盖。</p>
        <div className="mt-2 flex flex-wrap gap-2">
          {onNavigate && <button type="button" className="btn-ghost text-[11px] py-1 px-2" onClick={() => onNavigate('story')}>编辑主题与情感曲线</button>}
          {onNavigate && <button type="button" className="btn-ghost text-[11px] py-1 px-2" onClick={() => onNavigate('world')}>编辑世界限制</button>}
        </div>
      </section>
    </div>
  );
}
