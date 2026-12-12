import React, { useState } from 'react';
import { Check, Lock, Unlock } from 'lucide-react';
import { usePresetDisplay } from './PresetDisplay';
import type { Character, CharacterTrait } from '../types';
import { applyCharacterPreset, characterPresets, traitLabels, traits } from '../utils/character-presets';
import { voicePrompt } from '../utils/character-voice';

export default function CharacterPresetPicker({ person, onApply }: { person: Character; onApply: (patch: Partial<Character>) => void }) {
  const [baseId, setBaseId] = useState(person.archetype?.id);
  const [voiceId, setVoiceId] = useState(person.archetype?.voiceId ?? '');
  const [mood, setMood] = useState(0);
  const [query, setQuery] = useState('');
  const base = characterPresets.find(item => item.id === baseId) ?? characterPresets[0];
  const voice = characterPresets.find(item => item.id === voiceId) ?? base;
  const preview = applyCharacterPreset(person, base, voice);
  const changes = traits.filter(key => preview[key] !== person[key]);
  const locked = Array.isArray(person.lockedTraits) ? person.lockedTraits : [];
  const toggle = (key: CharacterTrait) => onApply({ lockedTraits: locked.includes(key) ? locked.filter(k => k !== key) : [...locked, key] });
  const { label } = usePresetDisplay();
  const options = characterPresets.map(item => <option key={item.id} value={item.id}>{label(item.name, item.nameJa)}</option>);
  const matches = characterPresets.filter(item => [item.name, item.nameJa, item.sheet.personalityKeywords, item.voice.phrase, item.voice.pronoun,
    ...({ guarded: ['傲娇'], cool: ['冷淡', '三无'], active: ['元气'], frank: ['天然呆'], dreamer: ['中二病'] }[item.id] ?? [])]
    .some(value => value.includes(query.trim())));
  const [zh, ja] = voice.lines[mood];
  const nextVoice = voicePrompt({ ...person, voice: voice.voice }, 'zh');

  return <details className="mb-5 border-b border-stone-200 pb-3" open={!person.archetype && !person.speech}>
    <summary className="cursor-pointer text-sm font-medium text-stone-700">人设库 / キャラクター設定 <span className="text-xs text-stone-500">· 本地试演</span></summary>
    <input type="search" aria-label="搜索人设" placeholder="搜索人设、口癖或自称" className="field-input mt-3 text-xs" value={query} onChange={e => setQuery(e.target.value)}/>
    {query.trim() && <div className="mt-2 flex flex-wrap gap-2 text-xs">{matches.length ? matches.map(item => <button key={item.id} onClick={() => { setBaseId(item.id); setQuery(''); }} className="btn-ghost"><Check size={12}/>{label(item.name, item.nameJa)}</button>) : '没有匹配的人设'}</div>}
    <div className="grid gap-3 my-3" style={{ gridTemplateColumns: 'repeat(auto-fit,minmax(min(100%,200px),1fr))' }}>
      <label className="text-xs text-stone-600">性格原型 / 性格
        <select value={base.id} onChange={e => setBaseId(e.target.value)} className="field-input mt-1">{options}</select>
      </label>
      <label className="text-xs text-stone-600">说话方式 / 口調
        <select value={voiceId} onChange={e => setVoiceId(e.target.value)} className="field-input mt-1">
          <option value="">{label('跟随原型', 'おまかせ')}</option>{options}
        </select>
      </label>
    </div>
    <div className="flex flex-wrap gap-1 mb-2">
      {[label('日常', '日常'), label('紧张', '緊張'), label('冲突', '対立')].map((label, i) => <button key={label} type="button" aria-pressed={i === mood} onClick={() => setMood(i)}
        className={`text-xs px-2 py-1 rounded ${i === mood ? 'bg-rose-50 text-rose-700' : 'text-stone-600'}`}>{label}</button>)}
    </div>
    <blockquote className="border-l-2 border-rose-300 pl-3 mb-3"><p lang="ja" className="text-sm">「{ja}」</p><p className="text-xs text-stone-500 mt-1">{zh}</p></blockquote>
    {!locked.includes('speech') && <div className="mb-3 text-xs leading-relaxed text-stone-600">
      <p>{label('试选口吻', '口調の候補')} · {nextVoice}</p>
      {(person.voice || person.speech.trim()) && <>
        <p className="mt-1">{label('当前口吻', '現在の口調')} · {voicePrompt(person, 'zh') || '留空'}</p>
        <button type="button" className="btn-ghost mt-1 text-xs" disabled={person.voice?.enabled && nextVoice === voicePrompt(person, 'zh')}
          onClick={() => onApply({ voice: { ...voice.voice }, ...(person.archetype ? { archetype: { ...person.archetype, voiceId: voice.id } } : {}) })}>
          <Check size={13} />{person.voice ? '替换分项声线，保留原口调' : '启用试选声线，保留原口调'}
        </button>
      </>}
    </div>}
    <dl className="text-xs leading-relaxed text-stone-600">
      {traits.map(key => {
        const isLocked = locked.includes(key);
        const Icon = isLocked ? Lock : Unlock;
        const action = `${isLocked ? '解锁' : '锁定'}${traitLabels[key]}`;
        return <div key={key} className="flex gap-2 items-start py-1">
          <dt className="shrink-0"><button type="button" title={action} aria-label={action} aria-pressed={isLocked} onClick={() => toggle(key)}
            className={`flex items-center gap-1 ${isLocked ? 'text-rose-700' : 'text-stone-500'}`}><Icon size={12} />{traitLabels[key]}</button></dt>
          <dd>{changes.includes(key) ? preview[key] : <span className="text-stone-500">{isLocked ? '已锁定' : '保留原值'} · {person[key] || '留空'}</span>}</dd>
        </div>;
      })}
    </dl>
    <details className="my-2 text-xs"><summary className="cursor-pointer">{label('原型差异', '設定の比較')} · v1</summary>
      {traits.filter(k => k !== 'speech' && person[k] !== base.sheet[k]).map(k => <div key={k} className="border-b py-2">
        <strong>{traitLabels[k]}</strong> · {person[k] || '留空'} → {base.sheet[k]}
        <button type="button" disabled={locked.includes(k)} onClick={() => onApply({ [k]: base.sheet[k] })} className="btn-ghost ml-2"><Check size={12}/>{locked.includes(k) ? '已锁定' : '采用此项'}</button>
      </div>)}
    </details>
    <button type="button" disabled={!changes.length} className="btn-primary mt-3 text-xs disabled:opacity-50" onClick={() => onApply(preview)}>
      <Check size={14} />{changes.length ? `填入 ${changes.length} 项空白设定` : '没有待填的空白项'}
    </button>
  </details>;
}
