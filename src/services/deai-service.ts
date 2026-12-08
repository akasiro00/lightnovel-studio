import { gen, type StreamDeltaCallback } from '../llm';
import type { Chapter, Project } from '../types';
import {
  analyzeAiFlavor,
  buildDeaiPrompt,
  type DeaiAnalysis,
} from '../utils/deai-rules';
import { deaiConfigStore } from './deai-config-store';

export interface DeaiPolishOptions {
  project: Project;
  text: string;
  chapter?: Chapter;
  extraInstruction?: string;
  onDelta?: StreamDeltaCallback;
  signal?: AbortSignal;
}

export interface DeaiPolishResult {
  polished: string;
  before: DeaiAnalysis;
  after: DeaiAnalysis;
  effectiveBannedWords: string[];
  appliedRuleCount: number;
}

export async function deaiPolish(options: DeaiPolishOptions): Promise<DeaiPolishResult> {
  const source = options.text;
  if (!source.trim()) {
    throw new Error('请先提供需要去 AI 味的正文内容');
  }
  const { project, chapter, extraInstruction, onDelta, signal } = options;
  const effective = deaiConfigStore.getEffective(project.id, project.lang, project.world.constraints);
  const before = analyzeAiFlavor(source, effective.bannedWords, project.lang);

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
  const rawPolished = await gen(prompt, maxTokens, signal, onDelta);
  const polished = rawPolished.trim();
  const after = analyzeAiFlavor(polished, effective.bannedWords, project.lang);

  return {
    polished,
    before,
    after,
    effectiveBannedWords: effective.bannedWords,
    appliedRuleCount: effective.rules.filter(rule => rule.enabled).length,
  };
}
