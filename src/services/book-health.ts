import type { Project, View } from '../types';
import type { PlotThread } from '../v2-types';
import { resolveAddress } from '../utils/character-voice';
import { orderChapters } from '../planning';

export function nextAction(project: Project): { view: View; text: string; chapterId?: string } {
  if (!project.summary.trim()) return { view: 'workshop', text: '填写一句话灵感' };
  if (!project.storyOutline.trim()) return { view: 'story', text: '完善故事总纲' };
  if (!project.volumes.length || project.volumes.some(v => !v.outline.trim() || v.outlineStale)) return { view: 'volumes', text: '补全或复核卷纲' };
  if (!project.chapters.length || project.chapters.some(c => !c.summary.trim() || c.outlineStale)) return { view: 'plot', text: '补全或复核章纲' };
  const next = orderChapters(project).find(c => !c.content.trim());
  if (next) return { view: 'write', chapterId: next.id, text: `续写第 ${next.number} 章 · ${next.title}` };
  if (project.volumes.some(v => v.targetChapterCount > project.chapters.filter(c => c.volumeId === v.id).length)) return { view: 'plot', text: '规划下一批章节' };
  if (project.chapters.some(c => c.status !== 'complete')) return { view: 'revise', text: '推敲已写正文' };
  return { view: 'publish', text: '预览并导出作品' };
}

export function handoff(project: Project, id: string) {
  const chapters = orderChapters(project);
  const index = chapters.findIndex(c => c.id === id);
  const previous = chapters[index - 1];
  const current = chapters[index];
  const scene = previous?.scenes.at(-1);
  return { ending: previous?.content.trimEnd().slice(-450) ?? '', previous,
    unclosed: [scene?.conflict, scene?.outcome].filter(Boolean).join(' → '),
    goal: current?.scenes[0]?.objective || current?.summary, hold: current?.scenes.slice(1).map(s => s.outcome || s.turn).filter(Boolean) ?? [] };
}

export const milestones = {
  planned: ['计划埋设', '仕込み予定'], planted: ['已埋设', '提示済み'], hinted: ['再次暗示', '再提示'],
  partial: ['部分揭露', '一部開示'], resolved: ['正式回收', '回収済み'], abandoned: ['废弃', '取り下げ'],
} as const;
export function phase(t: PlotThread) {
  return t.status === 'resolved' || t.status === 'abandoned' ? t.status : t.milestone ?? (t.status === 'developing' ? 'hinted' : 'planted');
}
export function threadReminder(t: PlotThread, chapter: number) {
  if (t.status === 'resolved' || t.status === 'abandoned') return '';
  if (t.milestone === 'planned') return '尚未埋设';
  const last = t.lastProgressChapter ?? (t.introducedAt.timelineId === 'main' ? t.introducedAt.order : undefined);
  if (last !== undefined && chapter - last >= 5) return `已 ${chapter - last} 章未推进`;
  return t.expectedPayoff ? `待回收：${t.expectedPayoff}` : '未设置回收目标';
}

export function checkVoices(project: Project) {
  const issues: { chapterId: string; line: number; quote: string; tip: string }[] = [];
  const names = new Map(project.characters.map(c => [c.name.trim(), c]));
  for (const c of project.chapters) {
    const time = { order: c.scenes[0]?.storyOrder ?? c.number, timelineId: c.scenes[0]?.timelineId ?? 'main' };
    const phrases = new Set<string>();
    c.content.split(/\r\n?|\n/).forEach((line, i) => {
      const match = /^\s*([^：「“:]{1,40}?)\s*(?:说道|说|道)?[：:]?\s*[「“]([^」”]+)[」”]/u.exec(line);
      if (!match) return;
      const person = names.get(match[1].trim());
      if (!person || project.characters.filter(a => a.name.trim() === person.name.trim()).length !== 1) return;
      const flag = (tip: string) => issues.push({ chapterId: c.id, line: i + 1, quote: line, tip });
      const voice = person.voice;
      const quote = match[2];
      if (voice?.enabled) {
        const pronoun = quote.match(/^(俺|僕|私|あたし|わたし|ぼく|おれ)(?=[はがもにをの、])/u)?.[1];
        if (pronoun && voice.pronoun && pronoun !== voice.pronoun) flag(`自称「${pronoun}」，设定为「${voice.pronoun}」`);
        if (voice.phrase && quote.includes(voice.phrase)) {
          if (voice.frequency === 'off' || (voice.frequency === 'rare' && phrases.has(person.id))) flag(`复核口癖「${voice.phrase}」的使用频率`);
          phrases.add(person.id);
        }
      }
      for (const target of new Set(person.addressRules?.map(rule => rule.targetId))) {
        const name = project.characters.find(other => other.id === target)?.name;
        const address = resolveAddress(person, target, time);
        if (address && name && quote.includes(name) && !quote.includes(address)) flag(`对${name}的通常称呼是「${address}」，请核对场合`);
      }
    });
  }
  return issues;
}
