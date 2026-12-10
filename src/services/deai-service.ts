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
