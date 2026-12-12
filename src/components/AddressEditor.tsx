import React, { useState } from 'react';
import { Plus, X } from 'lucide-react';
import type { Character, AddressRule, SpeechOccasion } from '../types';
import { occasions, suggestAddress } from '../utils/character-voice';
import { usePresetDisplay } from './PresetDisplay';

export default function AddressEditor({ person, characters, onChange }: {
  person: Character; characters: Character[]; onChange: (rules: AddressRule[]) => void;
}) {
  const { label } = usePresetDisplay();
  const others = characters.filter(other => other.id !== person.id);
  const [targetId, setTargetId] = useState('');
  const [timeline, setTimeline] = useState('main');
  const [from, setFrom] = useState('1');
  const [address, setAddress] = useState('');
  const [occasion, setOccasion] = useState<SpeechOccasion>('general');
  const target = targetId ? others.find(other => other.id === targetId) : others[0];
  const rules = person.addressRules ?? [];
  if (!others.length && !rules.length) return null;
  const suggestion = target && suggestAddress(person, target, characters);
  const occasionLabel = (key: SpeechOccasion) => label(occasions[key][0], occasions[key][1]);
  const order = Number(from);
  const timelineId = timeline.trim();
  const index = rules.findIndex(rule => rule.targetId === target?.id && rule.timelineId === timelineId && rule.from === order && (rule.occasion ?? 'general') === occasion);
  const valid = Boolean(target && timelineId && address.trim() && from.trim() && Number.isSafeInteger(order));
  const save = () => {
    if (!valid || !target) return;
    const next = { targetId: target.id, timelineId, from: order, address: address.trim(), occasion };
    onChange(index < 0 ? [...rules, next] : rules.map((rule, i) => i === index ? next : rule));
    setAddress('');
  };
  return <section className="mb-6 text-xs text-stone-600">
    <h3 className="font-medium mb-2">{person.name} 对他人的称呼 / 呼び方</h3>
    {rules.map((rule, i) => <div key={`${rule.targetId}:${rule.timelineId}:${rule.from}:${rule.occasion ?? 'general'}`} className="flex items-center gap-2 py-1">
      <button type="button" className="text-left hover:underline" onClick={() => {
        setTargetId(rule.targetId); setTimeline(rule.timelineId); setFrom(String(rule.from)); setAddress(rule.address); setOccasion(rule.occasion ?? 'general');
      }}>{others.find(other => other.id === rule.targetId)?.name ?? '角色已移除'} → {rule.address} · {occasionLabel(rule.occasion ?? 'general')} · {rule.timelineId} : {rule.from} 起</button>
      <button type="button" title="移除称呼" aria-label={`移除称呼 ${rule.address}`} onClick={() => onChange(rules.filter((_, n) => n !== i))}><X size={14} /></button>
    </div>)}
    {others.length > 0 && <>
      <div className="grid gap-2 mt-2" style={{ gridTemplateColumns: 'repeat(auto-fit,minmax(min(100%,126px),1fr))' }}>
        <label>对象<select className="field-input mt-1" value={target?.id ?? ''} onChange={e => { setTargetId(e.target.value); setAddress(''); }}>
          {!target && <option value="" disabled>重新选择对象</option>}
          {others.map((other, i) => <option key={other.id} value={other.id}>{i + 1}. {other.name}</option>)}
        </select></label>
        <label>{label('场合', '場面')}<select className="field-input mt-1" value={occasion} onChange={e => { setOccasion(e.target.value as SpeechOccasion); setAddress(''); }}>
          {(Object.keys(occasions) as SpeechOccasion[]).map(key => <option value={key} key={key}>{occasionLabel(key)}</option>)}
        </select></label>
        <label>称呼<input className="field-input mt-1" value={address} placeholder="佐藤くん" onChange={e => setAddress(e.target.value)} /></label>
        <label>时间线<input className="field-input mt-1" value={timeline} onChange={e => setTimeline(e.target.value)} /></label>
        <label>从故事时间开始<input className="field-input mt-1" type="number" value={from} onChange={e => setFrom(e.target.value)} /></label>
      </div>
      {suggestion && index < 0 && <button type="button" onClick={() => setAddress(suggestion.address)} className="mt-2 text-left text-rose-700 hover:underline">
        {label('关系建议', '呼び方の候補')} · {suggestion.relation} → {suggestion.address}
      </button>}
      {index >= 0 && <p className="mt-2 text-stone-500">此时已设：{rules[index].address}</p>}
      <div className="flex gap-2 items-center flex-wrap mt-2">
        {[['礼貌', 'さん'], ['同辈', 'くん'], ['亲昵', 'ちゃん'], ['前辈', '先輩'], ['直呼', '']].map(([zh, suffix]) =>
          <button type="button" key={zh} disabled={!target} className="hover:text-rose-700 underline underline-offset-2" onClick={() => {
            if (!target) return;
            const parts = target.name.trim().split(/\s+/);
            setAddress((!suffix || suffix === 'ちゃん' ? parts.at(-1) : parts[0]) + suffix);
          }}>{label(zh, suffix || '呼び捨て')}</button>)}
        <button className="btn-ghost ml-auto" type="button" disabled={!valid} onClick={save}><Plus size={14} />{index < 0 ? '添加称呼' : '更新称呼'}</button>
      </div>
    </>}
  </section>;
}
