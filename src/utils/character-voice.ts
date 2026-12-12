import type { Character, Lang, Scene, SpeechOccasion } from '../types';
import type { StoryTime } from '../v2-types';

export const occasions = {
  general: ['通用', '通常'], public: ['有旁人在场', '人前'], private: ['两人独处', '二人きり'],
} as const;
export const registers = {
  adaptive: ['视关系切换敬语', '相手に応じて敬語を使い分ける'],
  polite: ['以敬体为主', 'です・ます調が基本'], casual: ['以常体为主', 'くだけた話し方が基本'],
} as const;
export const frequencies = {
  off: ['不用口癖', '口癖なし'], rare: ['极少，最多一次', 'ごくまれに、一場面に一度まで'],
  occasional: ['偶尔，不连用', '時々、続けて使わない'],
} as const;

export function voicePrompt(person: Character, lang: Lang): string {
  const v = person.voice;
  if (!v?.enabled) return person.speech;
  const ja = lang === 'ja';
  const i = ja ? 1 : 0;
  const phrase = v.phrase.trim();
  const trigger = v.trigger.trim();
  return [
    v.pronoun.trim() && `${ja ? '一人称' : '自称'}「${v.pronoun.trim()}」`, registers[v.register][i], v.style.trim(),
    v.frequency === 'off' || !phrase ? frequencies.off[i]
      : `${ja ? '口癖' : '惯用语'}「${phrase}」${trigger ? `（${ja ? '場面' : '触发'}：${trigger}）` : ''}：${frequencies[v.frequency][i]}`,
  ].filter(Boolean).join('。');
}

export function resolveAddress(person: Character, targetId: string, time: StoryTime, occasion: SpeechOccasion = 'general') {
  const eligible = person.addressRules?.filter(rule => rule.targetId === targetId && rule.timelineId === time.timelineId && rule.from <= time.order)
    .sort((a, b) => b.from - a.from);
  const specific = eligible?.find(rule => rule.occasion === occasion);
  return (occasion !== 'general' && specific ? specific : eligible?.find(rule => !rule.occasion || rule.occasion === 'general'))?.address;
}

export function suggestAddress(person: Character, target: Character, characters: Character[]) {
  const name = target.name.trim();
  if (!name || person.id === target.id || characters.filter(c => c.name.trim() === name).length !== 1) return;
  const relations = person.relations.filter(r => r.name.trim() === name);
  if (relations.length !== 1) return;
  const relation = relations[0].type.trim();
  const suffix = /^(前辈|先輩|学长|学姐)$/.test(relation) ? '先輩'
    : /^(老师|教師|先生|导师)$/.test(relation) ? '先生'
    : /^(同班同学|同学|クラスメイト|同級生|同事|同僚)$/.test(relation) ? 'さん' : '';
  if (!suffix) return;
  const stem = name.split(/\s+/)[0];
  if (/(先輩|先生|さん|くん|ちゃん)$/.test(stem)) return;
  return { address: stem + suffix, relation };
}

export function sceneVoiceNotes(characters: Character[], scene: Scene | undefined, narratorId: string | undefined,
  speakerId: string | undefined, time: StoryTime, occasion: SpeechOccasion, lang: Lang): string {
  const present = new Set(scene?.participantEntityIds ?? []);
  if (!present.size && scene?.characters) {
    for (const name of scene.characters.split(/[、，,/＆&]+/).map(x => x.trim()).filter(Boolean)) {
      const matches = characters.filter(c => c.name.trim() === name);
      if (matches.length === 1) present.add(matches[0].id);
    }
  }
  if (narratorId) present.add(narratorId);
  if (speakerId) present.add(speakerId);
  const cast = characters.filter(c => present.has(c.id));
  const ja = lang === 'ja';
  const rows: string[] = [];
  for (const person of cast) {
    if (speakerId && person.id !== speakerId) continue;
    const voice = voicePrompt(person, lang);
    const names: string[] = [];
    for (const other of cast) {
      if (person.id === other.id) continue;
      const address = resolveAddress(person, other.id, time, occasion);
      if (address) names.push(`${other.name} → 「${address}」`);
    }
    if (voice || names.length) rows.push(`${person.name}：${[voice, names.length ? `${ja ? '呼び方' : '称呼'}：${names.join('、')}` : ''].filter(Boolean).join('｜')}`);
  }
  if (!rows.length && occasion === 'general') return '';
  const header = ja ? `【話し方・${occasions[occasion][1]}】相手別の呼び方を優先し、呼びかけは必要なときだけ。人物の登場を強制しない。`
    : `【人物口吻·${occasions[occasion][0]}】定向称呼优先，必要时才称呼对方。不要为展示口吻强行安排出场，日文口癖按语气自然转成中文。`;
  return [header, ...rows].join('\n');
}
