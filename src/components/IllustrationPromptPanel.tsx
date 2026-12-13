import React, { useMemo, useState } from 'react';
import { Check, Copy, Image } from 'lucide-react';
import type { Chapter, Project, Scene } from '../types';
import { buildIllustrationPrompt } from '../services/illustration-prompt';

interface Props {
  project: Project;
  chapter?: Chapter;
  scene?: Scene;
}

export default function IllustrationPromptPanel({ project, chapter, scene }: Props) {
  const [open, setOpen] = useState(false);
  const [selectedCharIds, setSelectedCharIds] = useState<string[]>([]);
  const [fields, setFields] = useState({
    hair: true,
    eyes: true,
    outfit: true,
    accessories: true,
    build: false,
  });
  const [includeSceneLocation, setIncludeSceneLocation] = useState(true);
  const [includeSceneMood, setIncludeSceneMood] = useState(true);
  const [customFocus, setCustomFocus] = useState('');
  const [editedPrompt, setEditedPrompt] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const selectedCharacters = useMemo(
    () => project.characters.filter(c => selectedCharIds.includes(c.id)),
    [project.characters, selectedCharIds],
  );

  const preview = useMemo(
    () => buildIllustrationPrompt({
      lang: project.lang,
      selectedCharacters,
      includeAppearanceFields: fields,
      scene,
      chapter,
      includeSceneLocation,
      includeSceneMood,
      customFocus,
    }),
    [project.lang, selectedCharacters, fields, scene, chapter, includeSceneLocation, includeSceneMood, customFocus],
  );

  const displayPrompt = editedPrompt ?? preview.prompt;

  const toggleChar = (id: string) => {
    setEditedPrompt(null);
    setSelectedCharIds(prev => prev.includes(id) ? prev.filter(item => item !== id) : [...prev, id]);
  };

  const copyPrompt = async () => {
    if (!displayPrompt.trim()) return;
    try {
      await navigator.clipboard.writeText(displayPrompt);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      setCopied(false);
    }
  };

  return (
    <details
      open={open}
      onToggle={e => setOpen((e.currentTarget as HTMLDetailsElement).open)}
      className="rounded-xl border border-paper-300 bg-paper-50 p-3 text-[11px] text-stone-700"
    >
      <summary className="flex cursor-pointer items-center gap-1.5 font-medium text-stone-800 select-none">
        <Image size={13} className="text-aiiro-600" />
        <span>{project.lang === 'ja' ? '挿絵プロンプト（テキストのみ）' : '文字插画提示词（不调用生图接口）'}</span>
      </summary>
      <div className="mt-2.5 space-y-2.5">
        <div>
          <span className="block text-stone-500 mb-1">1. 勾选画面出场角色（仅读取已勾选外貌）</span>
          <div className="flex flex-wrap gap-1.5">
            {project.characters.map(c => (
              <label key={c.id} className="inline-flex items-center gap-1 rounded border border-paper-300 bg-white px-2 py-0.5 cursor-pointer">
                <input type="checkbox" checked={selectedCharIds.includes(c.id)} onChange={() => toggleChar(c.id)} />
                <span>{c.name}</span>
              </label>
            ))}
            {project.characters.length === 0 && <span className="text-stone-400">暂无角色</span>}
          </div>
        </div>

        <div className="flex flex-wrap gap-2 text-stone-600">
          {([
            ['hair', '发型发色'],
            ['eyes', '眼瞳'],
            ['outfit', '服装'],
            ['accessories', '配饰'],
            ['build', '体型肤质'],
          ] as const).map(([key, textLabel]) => (
            <label key={key} className="inline-flex items-center gap-1 cursor-pointer">
              <input
                type="checkbox"
                checked={fields[key]}
                onChange={e => {
                  setEditedPrompt(null);
                  setFields(prev => ({ ...prev, [key]: e.target.checked }));
                }}
              />
              <span>{textLabel}</span>
            </label>
          ))}
        </div>

        {scene && (
          <div className="flex flex-wrap gap-3 text-stone-600">
            <label className="inline-flex items-center gap-1 cursor-pointer">
              <input
                type="checkbox"
                checked={includeSceneLocation}
                onChange={e => { setEditedPrompt(null); setIncludeSceneLocation(e.target.checked); }}
              />
              <span>场景时间与地点</span>
            </label>
            <label className="inline-flex items-center gap-1 cursor-pointer">
              <input
                type="checkbox"
                checked={includeSceneMood}
                onChange={e => { setEditedPrompt(null); setIncludeSceneMood(e.target.checked); }}
              />
              <span>场景氛围情绪</span>
            </label>
          </div>
        )}

        <input
          type="text"
          value={customFocus}
          onChange={e => { setEditedPrompt(null); setCustomFocus(e.target.value); }}
          placeholder="可选：补充构图/镜头/光影要求（如逆光半身特写）"
          className="field-input py-1 px-2 text-[11px]"
        />

        <p className="text-[10px] text-stone-500">{preview.excludedNote}</p>

        <textarea
          rows={5}
          value={displayPrompt}
          onChange={e => setEditedPrompt(e.target.value)}
          placeholder="勾选上方角色外貌或场景后自动生成可编辑提示词……"
          className="field-input resize-y font-mono text-[11px] leading-relaxed"
        />

        <div className="flex items-center justify-between gap-2">
          {editedPrompt !== null ? (
            <button type="button" className="text-stone-500 hover:underline" onClick={() => setEditedPrompt(null)}>
              重置为自动拼装
            </button>
          ) : <span className="text-[10px] text-stone-400">来源：{preview.includedSources.join(' / ') || '无'}</span>}
          <button
            type="button"
            disabled={!displayPrompt.trim()}
            onClick={() => void copyPrompt()}
            className="btn-ghost px-2 py-1 text-[11px]"
          >
            {copied ? <Check size={11} className="text-celadon-600" /> : <Copy size={11} />}
            {copied ? '已复制' : '复制提示词'}
          </button>
        </div>
      </div>
    </details>
  );
}
