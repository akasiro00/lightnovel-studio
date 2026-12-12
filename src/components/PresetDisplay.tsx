import React, { createContext, useContext, useState } from 'react';
import type { NarrativeVoice } from '../utils/prompt-presets';

const modes = { zhJa: '中文优先', jaZh: '日本語優先', zh: '仅中文', ja: '日本語のみ' };
type Mode = keyof typeof modes;
const preferenceKey = 'ln-studio:preset-display';
const Preference = createContext<{ mode: Mode; change?: (mode: Mode) => void }>({ mode: 'zhJa' });

export function PresetDisplayProvider({ children }: { children: React.ReactNode }) {
  const [mode, setMode] = useState<Mode>(() => {
    try {
      const value = localStorage.getItem(preferenceKey);
      if (value && Object.prototype.hasOwnProperty.call(modes, value)) return value as Mode;
    } catch { /* Storage unavailable: keep the in-memory preference. */ }
    return 'zhJa';
  });
  const change = (next: Mode) => {
    setMode(next);
    try { localStorage.setItem(preferenceKey, next); } catch { /* This session still uses the chosen order. */ }
  };
  return <Preference.Provider value={{ mode, change }}>{children}</Preference.Provider>;
}

export function DisplayOrder() {
  const { mode, change } = useContext(Preference);
  return <label className="inline-flex items-center gap-1 text-xs text-stone-600">预设显示
    <select className="bg-transparent p-1" value={mode} onChange={e => change?.(e.target.value as Mode)}>
      {Object.entries(modes).map(([value, text]) => <option key={value} value={value}>{text}</option>)}
    </select>
  </label>;
}

const voices: Record<NarrativeVoice, [string, string]> = {
  '': ['沿用章节或场景', '章・場面に従う'],
  first_ore: ['第一人称 · 随性直接', '俺（おれ）'],
  first_boku: ['第一人称 · 柔和内敛', '僕（ぼく）'],
  first_watashi: ['第一人称 · 自然稳重', '私（わたし）'],
  third_close: ['第三人称限知', '三人称一元視点'],
};

export function usePresetDisplay() {
  const { mode } = useContext(Preference);
  const label = (zh: string, ja?: string) => {
    if (!ja?.trim()) return mode === 'zh' ? zh : `${zh}（未提供对照）`;
    if (mode === 'ja') return ja;
    if (mode === 'zh' || zh === ja) return zh;
    return mode === 'jaZh' ? `${ja} / ${zh}` : `${zh} / ${ja}`;
  };
  return { label, voiceLabel: (value: NarrativeVoice) => label(...voices[value]) };
}
