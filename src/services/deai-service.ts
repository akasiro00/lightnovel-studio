import { gen, type StreamDeltaCallback } from '../llm';
import type { Chapter, Project } from '../types';
import {
  analyzeAiFlavor,
  buildDeaiPrompt,
  buildTargetedDeaiPrompt,
  type DeaiAnalysis,
} from '../utils/deai-rules';
import {
  inspectLightNovelProse,
  mergeTargetedParagraphs,
  parseTargetedSegments,
  verifyProseFidelity,
  type FidelityReport,
  type KnownEntityRef,
  type ProseInspection,
} from '../utils/ln-prose-guard';
import { deaiConfigStore } from './deai-config-store';

export type DeaiPolishMode = 'targeted' | 'full';
export type SceneRewriteFocus = 'action' | 'dialogue' | 'sensory';

export function buildSceneRewriteInstruction(focus: SceneRewriteFocus, lang: 'zh' | 'ja', extra?: string): string {
  const ja = lang === 'ja';
  const base = ja
    ? '【シーン化リライト】選択範囲だけを書き直す。登場人物・出来事の結果・視点・時系列を固定し、原文にない新事実・新アイテム・新キャラを勝手に追加しないこと。抽象的な感情の要約を具体的な描写へ置き換える。'
    : '【场景化重写】只改写选中片段，严格固定出场人物、事件结果、叙事视角与时间顺序，不得捏造原文未出现的新事实、新道具或新角色。把抽象情绪概括转化为具体可感的实时演出。';
  const focusRule: Record<SceneRewriteFocus, string> = ja
    ? {
      action: '【重点：動作と間】身体の動き、視線の移動、手に取る物、沈黙の間合いで感情と対立を見せる。',
      dialogue: '【重点：会話と含意】短いやり取りのズレ、言い淀み、言葉の裏の意図で緊迫感を出す。',
      sensory: '【重点：五感描写】光・音・温度・匂い・手触りなど視点人物が実際に知覚できる細部で空気を描く。',
    }
    : {
      action: '【侧重：动作与停顿】用肢体动作、视线偏移、手部小动作与停顿节奏展现情绪与交锋。',
      dialogue: '【侧重：对话与潜台词】用短句交锋、欲言又止与答非所问体现人物张力，不直接说破心理。',
      sensory: '【侧重：感官细节】用光线、声音、温度、气味与触感等视角人物真实感知到的细节渲染氛围。',
    };
  return [base, focusRule[focus], extra?.trim() || ''].filter(Boolean).join('\n');
}

export function detectAddedFactRisks(before: string, after: string, knownNames: string[], lang: 'zh' | 'ja'): string[] {
  const risks: string[] = [];
  const ja = lang === 'ja';
  for (const rawName of knownNames) {
    const name = rawName.trim();
    if (name.length >= 2 && !before.includes(name) && after.includes(name)) {
      risks.push(ja ? `原文にない登録キャラ「${name}」が新たに出現` : `改写后新增了原文未提及的已有角色「${name}」`);
    }
  }
  const numPattern = /\d+(?:\.\d+)?(?:年|月|日|時|点|分|秒|歳|岁|回|次|人|枚|本|件|円|元|万|千|%|km|m)?/g;
  const beforeNums = new Set(before.match(numPattern) ?? []);
  const addedNums = [...new Set(after.match(numPattern) ?? [])].filter(token => !beforeNums.has(token));
  if (addedNums.length > 0) {
    risks.push(
      ja
        ? `原文にない数値・時刻表現が追加されました：${addedNums.slice(0, 5).join('、')}`
        : `改写后新增了原文未出现的具体数字或时间：${addedNums.slice(0, 5).join('、')}`,
    );
  }
  const quoteTermPattern = /[『《]([^』》]{2,16})[』》]/g;
  const extractQuoted = (src: string) => {
    const set = new Set<string>();
    for (const match of src.matchAll(quoteTermPattern)) {
      if (match[1]) set.add(match[1]);
    }
    return set;
  };
  const beforeQuoted = extractQuoted(before);
  const addedQuoted = [...extractQuoted(after)].filter(term => !beforeQuoted.has(term));
  if (addedQuoted.length > 0) {
    risks.push(
      ja
        ? `原文にない固有名・強調語が追加されました：${addedQuoted.slice(0, 4).join('、')}`
        : `改写后新增了原文未出现的专名或强调项：${addedQuoted.slice(0, 4).join('、')}`,
    );
  }
  return risks;
}

export interface DeaiPolishOptions {
  project: Project;
  text: string;
  chapter?: Chapter;
  extraInstruction?: string;
  mode?: DeaiPolishMode;
  targetParagraphIndices?: number[];
  knownEntities?: KnownEntityRef[];
  onDelta?: StreamDeltaCallback;
  signal?: AbortSignal;
}

export interface DeaiPolishResult {
  mode: DeaiPolishMode;
  polished: string;
  before: DeaiAnalysis;
  after: DeaiAnalysis;
  beforeInspection: ProseInspection;
  afterInspection: ProseInspection;
  fidelity: FidelityReport;
  touchedParagraphCount: number;
  totalParagraphCount: number;
  fallbackParagraphIndices: number[];
  effectiveBannedWords: string[];
  appliedRuleCount: number;
}

function mergeKnownEntities(project: Project, extraEntities?: KnownEntityRef[]): KnownEntityRef[] {
  const byName = new Map<string, Set<string>>();
  const add = (name: string, aliases?: string[]) => {
    const clean = name.trim();
    if (!clean) return;
    let set = byName.get(clean);
    if (!set) {
      set = new Set<string>();
      byName.set(clean, set);
    }
    for (const alias of aliases ?? []) {
      const a = alias.trim();
      if (a && a !== clean) set.add(a);
    }
  };
  for (const ch of project.characters) add(ch.name);
  for (const ent of extraEntities ?? []) add(ent.name, ent.aliases);
  return [...byName.entries()].map(([name, aliasSet]) => ({
    name,
    aliases: [...aliasSet],
  }));
}

function nearestNonEmptyLine(lines: string[], startIndex: number, step: -1 | 1): string | undefined {
  for (let i = startIndex + step; i >= 0 && i < lines.length; i += step) {
    if (lines[i].trim()) return lines[i];
  }
  return undefined;
}

export async function deaiPolish(options: DeaiPolishOptions): Promise<DeaiPolishResult> {
  const source = options.text;
  if (!source.trim()) {
    throw new Error('请先提供需要去 AI 味的正文内容');
  }
  const { project, chapter, extraInstruction, onDelta, signal } = options;
  const effective = deaiConfigStore.getEffective(project.id, project.lang, project.world.constraints);
  const appliedRuleCount = effective.rules.filter(rule => rule.enabled).length;
  const knownEntities = mergeKnownEntities(project, options.knownEntities);

  const beforeInspection = inspectLightNovelProse(source, effective.bannedWords, project.lang);
  const before = beforeInspection.analysis;
  const requestedMode: DeaiPolishMode = options.mode ?? 'full';

  const normalizedLines = source.replace(/\r\n?/g, '\n').split('\n');
  const candidateTargets = options.targetParagraphIndices?.length
    ? [...new Set(options.targetParagraphIndices)].filter(
      idx => Number.isInteger(idx) && idx >= 0 && idx < normalizedLines.length && normalizedLines[idx].trim().length > 0,
    ).sort((a, b) => a - b)
    : (beforeInspection.redIndices.length ? beforeInspection.redIndices : beforeInspection.yellowIndices);

  if (requestedMode === 'targeted' && candidateTargets.length > 0) {
    const replacements = new Map<number, string>();
    const batchSize = 8;
    let streamAccumulated = '';

    for (let offset = 0; offset < candidateTargets.length; offset += batchSize) {
      const batchIndices = candidateTargets.slice(offset, offset + batchSize);
      const paragraphs = batchIndices.map(idx => ({
        index: idx,
        text: normalizedLines[idx],
        prevContext: nearestNonEmptyLine(normalizedLines, idx, -1),
        nextContext: nearestNonEmptyLine(normalizedLines, idx, 1),
        issues: beforeInspection.paragraphs[idx]?.issues.map(item => item.label) ?? [],
      }));

      const batchPrompt = buildTargetedDeaiPrompt({
        paragraphs,
        lang: project.lang,
        title: project.title,
        genre: project.genre,
        rules: effective.rules,
        bannedWords: effective.bannedWords,
        extraInstruction,
      });
      const batchChars = paragraphs.reduce((sum, p) => sum + p.text.length, 0);
      const maxTokens = Math.min(12288, Math.max(1024, Math.ceil(batchChars * 2.5)));
      const prefix = streamAccumulated ? `${streamAccumulated}\n` : '';
      const rawBatch = await gen(batchPrompt, maxTokens, signal, (delta, acc) => {
        onDelta?.(delta, `${prefix}${acc}`);
      }, 'deai');
      streamAccumulated = `${prefix}${rawBatch.trim()}`;

      const parsedBatch = parseTargetedSegments(rawBatch, batchIndices);
      for (const [idx, text] of parsedBatch.entries()) {
        replacements.set(idx, text);
      }
    }

    const mergedResult = mergeTargetedParagraphs(normalizedLines, replacements, candidateTargets);
    const polished = mergedResult.merged;
    const afterInspection = inspectLightNovelProse(polished, effective.bannedWords, project.lang);
    const after = afterInspection.analysis;
    const fidelity = verifyProseFidelity(source, polished, {
      lang: project.lang,
      mode: 'targeted',
      knownEntities,
    });

    return {
      mode: 'targeted',
      polished,
      before,
      after,
      beforeInspection,
      afterInspection,
      fidelity,
      touchedParagraphCount: mergedResult.replacedCount,
      totalParagraphCount: beforeInspection.totalParagraphs,
      fallbackParagraphIndices: mergedResult.fallbackIndices,
      effectiveBannedWords: effective.bannedWords,
      appliedRuleCount,
    };
  }

  const contextPreview = chapter
    ? (project.lang === 'ja'
      ? `現在の章：第${chapter.number}話 ${chapter.title}${chapter.summary ? `\nあらすじ：${chapter.summary}` : ''}`
      : `当前章节：第${chapter.number}章 ${chapter.title}${chapter.summary ? `\n章纲：${chapter.summary}` : ''}`)
    : undefined;

  const prompt = buildDeaiPrompt({
    text: source,
    lang: project.lang,
    title: project.title,
    genre: project.genre,
    rules: effective.rules,
    bannedWords: effective.bannedWords,
    extraInstruction,
    analysis: before,
    contextPreview,
  });

  const maxTokens = Math.min(16384, Math.max(1024, Math.ceil(source.length * 2.2)));
  const rawPolished = await gen(prompt, maxTokens, signal, onDelta, 'deai');
  const polished = rawPolished.trim();
  const afterInspection = inspectLightNovelProse(polished, effective.bannedWords, project.lang);
  const after = analyzeAiFlavor(polished, effective.bannedWords, project.lang);
  const fidelity = verifyProseFidelity(source, polished, {
    lang: project.lang,
    mode: 'full',
    knownEntities,
  });

  return {
    mode: 'full',
    polished,
    before,
    after,
    beforeInspection,
    afterInspection,
    fidelity,
    touchedParagraphCount: afterInspection.totalParagraphs,
    totalParagraphCount: beforeInspection.totalParagraphs,
    fallbackParagraphIndices: [],
    effectiveBannedWords: effective.bannedWords,
    appliedRuleCount,
  };
}
