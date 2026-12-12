import React from 'react';
import type { Character, CharacterVoice } from '../types';
import { frequencies, registers, voicePrompt } from '../utils/character-voice';
import { usePresetDisplay } from './PresetDisplay';

const blank: CharacterVoice = {
  enabled: false, pronoun: '', register: 'adaptive', style: '', phrase: '', trigger: '', frequency: 'occasional',
};

export default function CharacterVoiceEditor({ person, onChange }: {
  person: Character; onChange: (patch: Partial<Character>) => void;
}) {
  const { label } = usePresetDisplay();
  const voice = person.voice ?? blank;
  const edit = (patch: Partial<CharacterVoice>) => onChange({ voice: { ...voice, ...patch } });
  return <section className="mb-6 text-xs text-stone-600">
    <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
      <h3 className="font-medium">{label('角色声线', '話し方')}</h3>
      <div role="group" aria-label="口调来源" className="inline-flex rounded-md bg-stone-100 p-1">
        {([false, true] as const).map(enabled => <button type="button" key={String(enabled)} aria-pressed={enabled === voice.enabled}
          onClick={() => edit({ enabled })} className={`rounded px-2 py-1 ${enabled === voice.enabled ? 'bg-white text-rose-700 shadow-sm' : ''}`}>
          {enabled ? label('分项设定', '個別設定') : label('原口调', '自由記述')}
        </button>)}
      </div>
    </div>
    {!voice.enabled ? <label className="block">口调 / 一人称
      <textarea className="field-input mt-1" rows={2} value={person.speech} placeholder="一人称「僕」，说话温和，很少主动打断别人。"
        onChange={e => onChange({ speech: e.target.value })} />
    </label> : <>
      <div className="grid gap-3" style={{ gridTemplateColumns: 'repeat(auto-fit,minmax(min(100%,200px),1fr))' }}>
        <label>{label('自称', '一人称')}
          <input list="voice-pronouns" className="field-input mt-1" value={voice.pronoun} placeholder="私 / 僕 / 俺" onChange={e => edit({ pronoun: e.target.value })} />
          <datalist id="voice-pronouns">
            {([['自然稳重', '私'], ['柔和内敛', '僕'], ['随性直接', '俺'], ['轻快随意', 'あたし']] as const).map(([desc, value]) =>
              <option key={value} value={value}>{label(desc, value)}</option>)}
          </datalist>
        </label>
        <label>{label('敬语', '敬語')}<select className="field-input mt-1" value={voice.register}
          onChange={e => edit({ register: e.target.value as CharacterVoice['register'] })}>
          {Object.entries(registers).map(([key, pair]) => <option key={key} value={key}>{label(pair[0], pair[1])}</option>)}
        </select></label>
        <label>{label('口癖', '口癖')}<input className="field-input mt-1" value={voice.phrase} placeholder="例：別に" onChange={e => edit({ phrase: e.target.value })} /></label>
        <label>{label('出现频率', '頻度')}<select value={voice.frequency} className="field-input mt-1" onChange={e => edit({ frequency: e.target.value as CharacterVoice['frequency'] })}>
          {Object.entries(frequencies).map(([key, pair]) => <option key={key} value={key}>{label(pair[0], pair[1])}</option>)}
        </select></label>
        <label>{label('触发条件', '使う場面')}<input className="field-input mt-1" value={voice.trigger} disabled={voice.frequency === 'off'}
          placeholder="例：被戳中心事时" onChange={e => edit({ trigger: e.target.value })} /></label>
        <label>{label('说话特点', '話し方の特徴')}<input className="field-input mt-1" value={voice.style} onChange={e => edit({ style: e.target.value })} /></label>
      </div>
      <p className="mt-3 break-words border-l-2 border-rose-300 pl-3 leading-relaxed">当前口吻 · {voicePrompt(person, 'zh')}</p>
      {person.speech && <details className="mt-2"><summary className="cursor-pointer">原口调（未启用）</summary><p className="mt-1 whitespace-pre-wrap break-words">{person.speech}</p></details>}
    </>}
  </section>;
}
