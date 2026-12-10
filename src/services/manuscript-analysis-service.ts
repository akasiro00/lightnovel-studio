import { z } from 'zod';
import type { Character, Lang, Project, WorldBuilding } from '../types';
import { newCharacter } from '../storage';
import { clearGenerationResults, consumeGenerationResults, genWithMeta } from '../llm';
import { extractJSON } from '../generation';
import { findGenrePreset } from '../utils/genre-presets';
import { candidateService } from './candidate-service';
import { projectService } from './project-service';
import { versionService } from './version-service';
import { memoryService } from './memory-service';
import { taskRunner } from './task-runner';
import { db } from '../database/db';
import { extractChaptersMemoryBatch } from './memory-extract-workflow';

export type ReverseAnalysisMergeMode = 'merge_missing' | 'overwrite_analyzed';

export interface ReverseAnalysisProgress {
  phase: 'batch_extract' | 'synthesize_story' | 'synthesize_world' | 'synthesize_characters' | 'done';
  completedBatches: number;
  totalBatches: number;
  completedChapters: number;
  totalChapters: number;
  message: string;
}

export interface ReverseAnalysisOptions {
  mergeMode?: ReverseAnalysisMergeMode;
  maxCharacters?: number;
  maxCharsPerBatch?: number;
  maxChaptersPerBatch?: number;
  reanalyzeSummarizedChapters?: boolean;
  signal?: AbortSignal;
  onBeforeCheckpoint?: () => Promise<void>;
  onProgress?: (progress: ReverseAnalysisProgress) => void;
  onCandidateCheckpoint?: (candidateId: string, workingProject: Project) => void;
}

export interface ReverseAnalysisResult {
  candidateId: string;
  workingProject: Project;
  analyzedChapterCount: number;
  extractedCharacterCount: number;
  warnings: string[];
}

export class ReverseAnalysisError extends Error {
  readonly partialCandidateId?: string;

  constructor(message: string, partialCandidateId?: string) {
    super(message);
    this.name = 'ReverseAnalysisError';
    this.partialCandidateId = partialCandidateId;
  }
}

export interface ChapterAnalysisSample {
  chapterId: string;
  chapterNumber: number;
  volumeId: string;
  volumeNumber: number;
  title: string;
  sampledContent: string;
  truncated: boolean;
}

export interface ChapterBatch {
  index: number;
  chapters: ChapterAnalysisSample[];
  totalChars: number;
}

interface ExtractedCharacterClue {
  name: string;
  aliases: string[];
  role?: string;
  traits?: string;
  appearance?: string;
  speech?: string;
  motivation?: string;
  relations: Array<{ name: string; type: string; feeling: string }>;
}

interface ChapterExtractionItem {
  chapterNumber: number;
  summary: string;
  characters: ExtractedCharacterClue[];
  worldClues: string[];
  foreshadowing: string[];
}

export interface SynthesizedAnalysisPayload {
  titleSuggestion?: string;
  genre?: string;
  summary?: string;
  theme?: string;
  emotionCurve?: string;
  storyOutline?: string;
  foreshadowing?: string;
  volumeOutlines: Array<{ volumeNumber: number; title?: string; outline: string }>;
  chapterSummaries: Array<{ chapterId?: string; chapterNumber: number; summary: string }>;
  world?: Partial<WorldBuilding>;
  characters: Array<Partial<Character> & { name: string }>;
}

const SINGLE_CHAPTER_MAX_CHARS = 8000;

function sampleChapterContent(content: string): { text: string; truncated: boolean } {
  const trimmed = content.trim();
  if (trimmed.length <= SINGLE_CHAPTER_MAX_CHARS) {
    return { text: trimmed, truncated: false };
  }
  const head = trimmed.slice(0, 3500);
  const midStart = Math.max(3500, Math.floor(trimmed.length / 2) - 1000);
  const middle = trimmed.slice(midStart, midStart + 2000);
  const tail = trimmed.slice(-2500);
  return {
    text: `${head}\n\n[...中段略...]\n\n${middle}\n\n[...后段略...]\n\n${tail}`,
    truncated: true,
  };
}

export function buildChapterAnalysisBatches(
  project: Project,
  maxCharsPerBatch = 6000,
  maxChaptersPerBatch = 3,
): { batches: ChapterBatch[]; warnings: string[] } {
  const volumeMap = new Map(project.volumes.map(v => [v.id, v]));
  const written = [...project.chapters]
    .filter(c => c.content.trim().length > 0)
    .sort((a, b) => a.number - b.number);

  const warnings: string[] = [];
  const samples: ChapterAnalysisSample[] = written.map(ch => {
    const sampled = sampleChapterContent(ch.content);
    if (sampled.truncated) {
      warnings.push(`第${ch.number}章《${ch.title}》篇幅较长，已采样首中尾段落进行分析。`);
    }
    const vol = volumeMap.get(ch.volumeId);
    return {
      chapterId: ch.id,
      chapterNumber: ch.number,
      volumeId: ch.volumeId,
      volumeNumber: vol?.number ?? 1,
      title: ch.title,
      sampledContent: sampled.text,
      truncated: sampled.truncated,
    };
  });

  const batches: ChapterBatch[] = [];
  let current: ChapterAnalysisSample[] = [];
  let currentChars = 0;
  const charCap = Math.max(1500, maxCharsPerBatch);
  const countCap = Math.max(1, maxChaptersPerBatch);

  for (const sample of samples) {
    const len = sample.sampledContent.length;
    if (
      current.length > 0
      && (current.length >= countCap || currentChars + len > charCap)
    ) {
      batches.push({ index: batches.length, chapters: current, totalChars: currentChars });
      current = [sample];
      currentChars = len;
    } else {
      current.push(sample);
      currentChars += len;
    }
  }
  if (current.length > 0) {
    batches.push({ index: batches.length, chapters: current, totalChars: currentChars });
  }
  return { batches, warnings };
}

function coerceString(value: unknown, arraySep = '\n'): string {
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (Array.isArray(value)) {
    return value.map(item => coerceString(item, arraySep)).filter(Boolean).join(arraySep);
  }
  if (value && typeof value === 'object') {
    return Object.entries(value as Record<string, unknown>)
      .map(([k, v]) => {
        const text = coerceString(v, arraySep);
        return text ? `${k}：${text}` : '';
      })
      .filter(Boolean)
      .join('\n');
  }
  return '';
}

function coerceStringArray(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.map(item => coerceString(item, ' ')).filter(Boolean);
  }
  if (typeof value === 'string' && value.trim()) {
    return value.split(/[、,，\n]+/).map(s => s.trim()).filter(Boolean);
  }
  return [];
}

function normalizeRole(value: unknown): Character['role'] {
  if (typeof value !== 'string') return '配角';
  const trimmed = value.trim();
  const map: Record<string, Character['role']> = {
    主角: '主角', 主人公: '主角', 男主: '主角', 男主角: '主角', 主役: '主角',
    女主: '女主', 女主角: '女主', 女一号: '女主', ヒロイン: '女主',
    反派: '反派', 大反派: '反派', 反派角色: '反派', 悪役: '反派', 敵役: '反派',
    配角: '配角', 助演: '配角', 脇役: '配角', 其他: '其他', その他: '其他',
  };
  return map[trimmed] ?? '配角';
}

const flexString = z.unknown().transform(v => coerceString(v));
const flexArray = z.unknown().transform(v => coerceStringArray(v));

const batchExtractionSchema = z.object({
  chapters: z.array(z.object({
    chapterNumber: z.coerce.number().int().positive(),
    summary: flexString.refine(s => s.length > 0, '章节概要不能为空'),
    characters: z.array(z.object({
      name: flexString.refine(s => s.length > 0),
      aliases: flexArray.default([]),
      role: flexString.optional(),
      traits: flexString.optional(),
      appearance: flexString.optional(),
      speech: flexString.optional(),
      motivation: flexString.optional(),
      relations: z.array(z.object({
        name: flexString,
        type: flexString,
        feeling: flexString.optional().default(''),
      })).default([]),
    })).default([]),
    worldClues: flexArray.default([]),
    foreshadowing: flexArray.default([]),
  })).min(1),
});

const storySynthesisSchema = z.object({
  titleSuggestion: flexString.optional(),
  genre: flexString.optional(),
  summary: flexString.refine(s => s.length > 0, '作品概念不能为空'),
  theme: flexString.optional().default(''),
  emotionCurve: flexString.optional().default(''),
  storyOutline: flexString.refine(s => s.length > 0, '故事总纲不能为空'),
  foreshadowing: flexString.optional().default(''),
  volumeOutlines: z.array(z.object({
    volumeNumber: z.coerce.number().int().positive(),
    title: flexString.optional(),
    outline: flexString.refine(s => s.length > 0),
  })).default([]),
});

const worldSynthesisSchema = z.object({
  overview: flexString.refine(s => s.length > 0, '世界概况不能为空'),
  era: flexString.optional().default(''),
  geography: flexString.optional().default(''),
  organizations: flexString.optional().default(''),
  magicSystem: flexString.optional().default(''),
  constraints: flexString.optional().default(''),
  notes: flexString.optional().default(''),
});

const characterSynthesisSchema = z.object({
  characters: z.array(z.object({
    name: flexString.refine(s => s.length > 0),
    role: flexString.optional(),
    age: flexString.optional().default(''),
    gender: flexString.optional().default(''),
    height: flexString.optional().default(''),
    build: flexString.optional().default(''),
    affiliation: flexString.optional().default(''),
    hairStyle: flexString.optional().default(''),
    hairColor: flexString.optional().default(''),
    eyeColor: flexString.optional().default(''),
    eyeShape: flexString.optional().default(''),
    skin: flexString.optional().default(''),
    outfit: flexString.optional().default(''),
    accessories: flexString.optional().default(''),
    personalityKeywords: z.unknown().transform(v => coerceString(v, '、')).default(''),
    publicFace: flexString.optional().default(''),
    privateFace: flexString.optional().default(''),
    strengths: flexString.optional().default(''),
    weaknesses: flexString.optional().default(''),
    speech: flexString.optional().default(''),
    trauma: flexString.optional().default(''),
    motivation: flexString.optional().default(''),
    goal: flexString.optional().default(''),
    arc: flexString.optional().default(''),
    habits: flexString.optional().default(''),
    likes: flexString.optional().default(''),
    dislikes: flexString.optional().default(''),
    notes: flexString.optional().default(''),
    relations: z.array(z.object({
      name: flexString,
      type: flexString,
      feeling: flexString.optional().default(''),
    })).default([]),
  })).default([]),
});

async function callStructuredJSON<T>(
  prompt: string,
  schema: z.ZodType<T>,
  maxTokens: number,
  signal: AbortSignal | undefined,
  lang: Lang,
): Promise<T> {
  const meta = await genWithMeta(prompt, maxTokens, signal, undefined, 'analysis');
  try {
    return schema.parse(extractJSON(meta.text));
  } catch (error) {
    if (signal?.aborted) throw error;
    const detail = error instanceof Error ? error.message : String(error);
    const repairPrompt = lang === 'ja'
      ? `以下の出力を修正し、要求された厳密な JSON のみを出力してください（説明不要）。\nエラー：${detail}\n元の出力：\n${meta.text.slice(0, 12000)}`
      : `请修复下面这段输出，使其严格符合要求的 JSON 结构（只输出纯 JSON，不要说明文字）。\n校验错误：${detail}\n原始输出：\n${meta.text.slice(0, 12000)}`;
    const repaired = await genWithMeta(repairPrompt, maxTokens, signal, undefined, 'analysis');
    return schema.parse(extractJSON(repaired.text));
  }
}

function isDefaultTitle(title: string): boolean {
  const clean = title.trim();
  return !clean || clean === '新建作品' || clean === '导入作品' || clean === 'インポート作品';
}

function isDefaultGenre(genre: string): boolean {
  const clean = genre.trim();
  return !clean || clean === '轻小说';
}

function pickField(existing: string, incoming: string | undefined, mode: ReverseAnalysisMergeMode): string {
  const next = incoming?.trim() ?? '';
  if (!next) return existing;
  if (mode === 'overwrite_analyzed') return next;
  return existing.trim() ? existing : next;
}

function mergeSingleCharacter(
  existing: Character,
  incoming: Partial<Character>,
  mode: ReverseAnalysisMergeMode,
): Character {
  const merged: Character = { ...existing };
  const scalarKeys = [
    'age', 'gender', 'height', 'build', 'affiliation', 'hairStyle', 'hairColor',
    'eyeColor', 'eyeShape', 'skin', 'outfit', 'accessories', 'personalityKeywords',
    'publicFace', 'privateFace', 'strengths', 'weaknesses', 'speech', 'trauma',
    'motivation', 'goal', 'arc', 'habits', 'likes', 'dislikes', 'notes',
  ] as const;

  for (const key of scalarKeys) {
    merged[key] = pickField(existing[key], incoming[key], mode);
  }
  if (incoming.role && (mode === 'overwrite_analyzed' || existing.role === '配角' || existing.role === '其他')) {
    merged.role = incoming.role;
  }

  const existingRelations = [...existing.relations];
  const seen = new Set(existingRelations.map(r => `${r.name}::${r.type}`));
  for (const rel of incoming.relations ?? []) {
    if (!rel.name.trim()) continue;
    const key = `${rel.name}::${rel.type}`;
    if (!seen.has(key)) {
      seen.add(key);
      existingRelations.push(rel);
    }
  }
  merged.relations = existingRelations;
  return merged;
}

export function mergeReverseAnalysisIntoProject(
  baseProject: Project,
  synthesized: SynthesizedAnalysisPayload,
  mergeMode: ReverseAnalysisMergeMode = 'merge_missing',
): Project {
  const resolvedGenre = (() => {
    const raw = synthesized.genre?.trim();
    if (!raw) return baseProject.genre;
    const preset = findGenrePreset(raw);
    const normalized = preset?.value ?? raw;
    if (mergeMode === 'overwrite_analyzed') return normalized;
    return isDefaultGenre(baseProject.genre) ? normalized : baseProject.genre;
  })();

  const resolvedTitle = synthesized.titleSuggestion?.trim() && isDefaultTitle(baseProject.title)
    ? synthesized.titleSuggestion.trim()
    : baseProject.title;

  const worldKeys: Array<keyof WorldBuilding> = [
    'overview', 'era', 'geography', 'organizations', 'magicSystem', 'constraints', 'notes',
  ];
  const nextWorld: WorldBuilding = { ...baseProject.world };
  if (synthesized.world) {
    for (const key of worldKeys) {
      nextWorld[key] = pickField(baseProject.world[key], synthesized.world[key], mergeMode);
    }
  }

  const volByNumber = new Map(synthesized.volumeOutlines.map(v => [v.volumeNumber, v]));
  const nextVolumes = baseProject.volumes.map(vol => {
    const item = volByNumber.get(vol.number);
    if (!item) return vol;
    const isGenericVolTitle = !vol.title.trim() || /^第\d+[卷巻]$/.test(vol.title.trim());
    return {
      ...vol,
      title: item.title?.trim() && (mergeMode === 'overwrite_analyzed' || isGenericVolTitle)
        ? item.title.trim()
        : vol.title,
      outline: pickField(vol.outline, item.outline, mergeMode),
      outlineStale: false,
    };
  });

  const summaryById = new Map(
    synthesized.chapterSummaries.filter(c => c.chapterId).map(c => [c.chapterId!, c.summary]),
  );
  const summaryByNumber = new Map(
    synthesized.chapterSummaries.map(c => [c.chapterNumber, c.summary]),
  );
  const nextChapters = baseProject.chapters.map(ch => {
    const extractedSummary = summaryById.get(ch.id) ?? summaryByNumber.get(ch.number);
    if (!extractedSummary?.trim()) return ch;
    return {
      ...ch,
      summary: pickField(ch.summary, extractedSummary, mergeMode),
      outlineStale: false,
    };
  });

  // 合并角色：仅做匹配补全与追加，不删除已有角色以防破坏引用完整性
  const nextCharacters: Character[] = baseProject.characters.map(c => ({ ...c, relations: [...c.relations] }));
  const charIndexByName = new Map<string, number>();
  nextCharacters.forEach((c, idx) => {
    charIndexByName.set(c.name.trim().toLowerCase(), idx);
  });

  for (const incoming of synthesized.characters) {
    const key = incoming.name.trim().toLowerCase();
    if (!key) continue;
    const matchedIdx = charIndexByName.get(key);
    if (matchedIdx !== undefined) {
      nextCharacters[matchedIdx] = mergeSingleCharacter(nextCharacters[matchedIdx], incoming, mergeMode);
    } else {
      const created: Character = {
        ...newCharacter(),
        ...incoming,
        role: incoming.role ? normalizeRole(incoming.role) : '配角',
        relations: incoming.relations ?? [],
      };
      charIndexByName.set(key, nextCharacters.length);
      nextCharacters.push(created);
    }
  }

  return {
    ...baseProject,
    title: resolvedTitle,
    genre: resolvedGenre,
    summary: pickField(baseProject.summary, synthesized.summary, mergeMode),
    theme: pickField(baseProject.theme, synthesized.theme, mergeMode),
    emotionCurve: pickField(baseProject.emotionCurve, synthesized.emotionCurve, mergeMode),
    storyOutline: pickField(baseProject.storyOutline, synthesized.storyOutline, mergeMode),
    foreshadowing: pickField(baseProject.foreshadowing, synthesized.foreshadowing, mergeMode),
    world: nextWorld,
    volumes: nextVolumes,
    chapters: nextChapters,
    characters: nextCharacters,
  };
}

function buildBatchExtractPrompt(batch: ChapterBatch, lang: Lang): string {
  const chaptersBlock = batch.chapters.map(c =>
    `【第${c.chapterNumber}章｜${c.title}】\n${c.sampledContent}`,
  ).join('\n\n---\n\n');

  if (lang === 'ja') {
    return `あなたはライトノベルの編集者です。以下の執筆済み章を読み、各章の構造化情報（あらすじ、登場人物の描写・口調・動機・関係、世界観の手掛かり、伏線）を抽出してください。

${chaptersBlock}

厳密な JSON のみを出力してください（前置き・Markdown不要）：
{
  "chapters": [
    {
      "chapterNumber": ${batch.chapters[0].chapterNumber},
      "summary": "100〜180字の章あらすじ（主要出来事・人物変化・引き）",
      "characters": [
        {
          "name": "人物名",
          "aliases": ["別名や呼び方"],
          "role": "主人公|ヒロイン|悪役|脇役|その他",
          "traits": "性格キーワード",
          "appearance": "外見・服装の特徴",
          "speech": "一人称と口調・セリフ特徴",
          "motivation": "この章での目的・動機",
          "relations": [{"name":"相手名","type":"関係種別","feeling":"感情・態度"}]
        }
      ],
      "worldClues": ["この章で判明した地名・組織・能力・制約などの世界観設定"],
      "foreshadowing": ["この章の伏線や未回収の謎"]
    }
  ]
}`;
  }

  return `你是专业轻小说责编与作品策划编辑。请精读以下已写章节正文，逐章反推出结构化线索（章纲、出场角色特征与关系、世界观线索、伏笔）。

${chaptersBlock}

只输出严格合法的 JSON（不要前言或 Markdown 说明）：
{
  "chapters": [
    {
      "chapterNumber": ${batch.chapters[0].chapterNumber},
      "summary": "100-180字本章详细章纲（包含关键事件、人物心态变化与章末悬念）",
      "characters": [
        {
          "name": "角色名",
          "aliases": ["别名或称呼"],
          "role": "主角|女主|反派|配角|其他",
          "traits": "性格关键词",
          "appearance": "外貌、发色瞳色与衣着特征",
          "speech": "人称自称与口癖/说话风格",
          "motivation": "当前章表现出的动机与目标",
          "relations": [{"name":"对方角色名","type":"关系类型","feeling":"情感态度"}]
        }
      ],
      "worldClues": ["本章涉及的地点、势力、能力规则或世界禁忌线索"],
      "foreshadowing": ["本章埋下或推进的伏笔与未解悬念"]
    }
  ]
}`;
}

function buildStorySynthesisPrompt(
  project: Project,
  chapterSummaries: Array<{ chapterNumber: number; title: string; summary: string; volumeNumber: number }>,
  foreshadowingClues: string[],
  characterNames: string[],
): string {
  const isJa = project.lang === 'ja';
  const volumesText = project.volumes.map(v => `第${v.number}巻/卷：${v.title}（${v.targetChapterCount}章）`).join('\n');
  const summariesText = chapterSummaries
    .map(c => `[第${c.volumeNumber}卷] 第${c.chapterNumber}章《${c.title}》：${c.summary}`)
    .join('\n');
  const cluesText = foreshadowingClues.slice(0, 40).join('\n- ');

  if (isJa) {
    return `あなたはライトノベルのシリーズ構成編集者です。以下の執筆済み各章のあらすじを統合し、作品全体の設定（コンセプト、ジャンル、テーマ、感情曲線、現在の進捗を踏まえた物語総綱、各巻の巻綱、伏線一覧）を整理してください。

【現在のタイトル】${project.title}
【巻構成】\n${volumesText}
【登場人物一覧】${characterNames.join('、') || '（未整理）'}
【執筆済み各章のあらすじ】\n${summariesText}
【抽出された伏線メモ】\n- ${cluesText || 'なし'}

物語総綱（storyOutline）には必ず次の3部構成を含めてください：
1. 既出ストーリーの流れ（第${chapterSummaries[chapterSummaries.length - 1]?.chapterNumber ?? 1}話まで）
2. 現在の中心的対立と未回収の謎
3. 今後の展開方針と続きの執筆ポイント

厳密な JSON のみを出力してください：
{
  "titleSuggestion": "既存タイトルが不自然な場合のみ提案",
  "genre": "作品ジャンル（例：異世界転生、学園ラブコメ、現代異能など）",
  "summary": "100〜200字の作品コンセプト紹介",
  "theme": "作品のコアテーマ",
  "emotionCurve": "全体を通じた感情・緊張感の曲線",
  "storyOutline": "上記の3部構成を含む詳細な物語総綱",
  "foreshadowing": "箇条書きの伏線トラッカー（埋設章と回収予定）",
  "volumeOutlines": [{"volumeNumber": 1, "title": "巻タイトル", "outline": "150〜300字の巻綱"}]
}`;
  }

  return `你是专业轻小说系列构成编辑。请综合以下已写章节的逐章摘要与伏笔线索，反向归并整部作品的顶层设计（作品概念、题材、主题、情感曲线、承前启后的故事总纲、分卷卷纲、伏线总表）。

【当前书名】${project.title}
【分卷结构】\n${volumesText}
【主要出场角色】${characterNames.join('、') || '（待梳理）'}
【已写章节摘要汇总】\n${summariesText}
【提取的伏笔线索】\n- ${cluesText || '暂无'}

注意：故事总纲（storyOutline）必须包含清晰的三段式结构：
1. 已写剧情脉络（截至第${chapterSummaries[chapterSummaries.length - 1]?.chapterNumber ?? 1}章）
2. 当前核心冲突与未收束悬念
3. 后续发展方向与续写切入点

只输出严格合法的 JSON：
{
  "titleSuggestion": "仅当原书名为默认占位名时给出建议书名，否则留空",
  "genre": "题材分类（如：异世界奇幻、校园恋爱喜剧、都市异能、悬疑推理等）",
  "summary": "100-200字作品核心概念简介",
  "theme": "作品核心主题",
  "emotionCurve": "全书情绪起伏与节奏曲线",
  "storyOutline": "包含上述三段式结构的详细故事总纲",
  "foreshadowing": "分行整理伏线总表（格式如：伏线1：第X章埋下→待回收……）",
  "volumeOutlines": [{"volumeNumber": 1, "title": "卷标题", "outline": "150-300字本卷详细卷纲"}]
}`;
}

function buildWorldSynthesisPrompt(
  project: Project,
  conceptSummary: string,
  worldClues: string[],
): string {
  const clues = worldClues.slice(0, 60).join('\n- ');
  if (project.lang === 'ja') {
    return `あなたはライトノベルの世界観設定編集者です。作品コンセプトと各章から抽出された世界観の手掛かりを統合し、矛盾のない世界観設定を作成してください。

【コンセプト】${conceptSummary}
【抽出された世界観の手掛かり】\n- ${clues || '（本文描写のみから推定）'}

厳密な JSON のみを出力してください：
{"overview":"世界全体の概要","era":"時代背景・年代","geography":"主要な舞台・地理","organizations":"主要勢力・組織","magicSystem":"能力・魔法・技術体系（判明した範囲）","constraints":"この世界に存在しない現代語・禁則事項","notes":"その他の設定メモ"}`;
  }
  return `你是专业轻小说世界观架构师。请根据作品概念与从正文提取出的全部世界观线索，整理一份条理清晰、自洽的世界观设定。

【作品概念】${conceptSummary}
【正文提取的世界观线索】\n- ${clues || '（请依据已有剧情合理归纳）'}

只输出严格合法的 JSON：
{"overview":"世界整体概述（核心规则与氛围）","era":"时代背景与年代","geography":"重要地点与地理环境","organizations":"主要势力与组织关系","magicSystem":"能力/魔法/战力或科技体系","constraints":"世界观禁用词汇或不可违背的设定约束","notes":"其他关键设定补充"}`;
}

function buildCharactersSynthesisPrompt(
  project: Project,
  conceptSummary: string,
  aggregatedClues: Array<{ name: string; aliases: string[]; appearances: number; notes: string[] }>,
  maxCharacters: number,
): string {
  const cluesJson = JSON.stringify(aggregatedClues.slice(0, 30), null, 2);
  if (project.lang === 'ja') {
    return `あなたはライトノベルのキャラクター編集者です。本文から抽出された登場人物メモを名寄せ（同一人物の別名統合）し、主要キャラクター最大 ${maxCharacters} 名の設定カードを作成してください。

【作品概要】${conceptSummary}
【登場人物の抽出メモ】\n${cluesJson}

厳密な JSON のみを出力してください：
{"characters":[{"name":"代表名","role":"主人公|ヒロイン|悪役|脇役|その他","age":"","gender":"","height":"","build":"","affiliation":"","hairStyle":"","hairColor":"","eyeColor":"","eyeShape":"","skin":"","outfit":"","accessories":"","personalityKeywords":"5つ以内のキーワード（、区切り）","publicFace":"","privateFace":"","strengths":"","weaknesses":"","speech":"一人称と口調","trauma":"","motivation":"","goal":"","arc":"","habits":"","likes":"","dislikes":"","notes":"別名・補足メモ","relations":[{"name":"相手名","type":"関係","feeling":"感情"}]}]}`;
  }
  return `你是专业轻小说角色设计师。请对正文中提取出的角色线索进行去重合并（同一人物的不同称呼/别名归并为一个角色），输出最多 ${maxCharacters} 个核心角色的完整档案（只写正文已有依据或合理显性推断，未提及的外貌细节可留空）。

【作品概念】${conceptSummary}
【提取的角色线索汇总】\n${cluesJson}

只输出严格合法的 JSON：
{"characters":[{"name":"角色主名","role":"主角|女主|反派|配角|其他","age":"","gender":"","height":"","build":"","affiliation":"","hairStyle":"","hairColor":"","eyeColor":"","eyeShape":"","skin":"","outfit":"","accessories":"","personalityKeywords":"性格关键词（顿号分隔）","publicFace":"","privateFace":"","strengths":"","weaknesses":"","speech":"一人称自称与说话口吻","trauma":"","motivation":"","goal":"","arc":"","habits":"","likes":"","dislikes":"","notes":"别名及补充备注","relations":[{"name":"对方名字","type":"关系类型","feeling":"情感态度"}]}]}`;
}

export async function analyzeProjectManuscript(
  project: Project,
  options: ReverseAnalysisOptions = {},
): Promise<ReverseAnalysisResult> {
  const mergeMode: ReverseAnalysisMergeMode = options.mergeMode ?? 'merge_missing';
  const maxCharacters = Math.max(1, Math.min(24, options.maxCharacters ?? 12));
  const writtenChapters = [...project.chapters]
    .filter(c => c.content.trim().length > 0)
    .sort((a, b) => a.number - b.number);

  if (!writtenChapters.length) {
    throw new Error('当前作品尚无已写正文章节，无法进行反向分析。');
  }

  clearGenerationResults();
  const warnings: string[] = [];
  let candidateId: string | undefined;
  let workingProject: Project = structuredClone(project);

  const persistCheckpoint = async (snapshot: Project) => {
    await options.onBeforeCheckpoint?.();
    const telemetry = consumeGenerationResults();
    if (candidateId) {
      await candidateService.updateProjectSnapshot(candidateId, snapshot, telemetry);
    } else {
      const baseProjectHash = await projectService.getAggregateHash(snapshot.id);
      if (!baseProjectHash) {
        throw new Error('作品尚未保存，不能生成反向分析候选。');
      }
      const created = await candidateService.create({
        projectId: snapshot.id,
        taskType: 'manuscript_reverse_analysis',
        targetType: 'outline',
        targetId: snapshot.id,
        baseProjectHash,
        payload: { kind: 'project_snapshot', project: snapshot },
        ...telemetry,
      });
      candidateId = created.id;
    }
    options.onCandidateCheckpoint?.(candidateId, snapshot);
  };

  const reanalyzeAll = Boolean(options.reanalyzeSummarizedChapters);
  const chaptersNeedingMap = reanalyzeAll
    ? writtenChapters
    : writtenChapters.filter(c => !c.summary.trim());

  const projectForMap: Project = {
    ...project,
    chapters: chaptersNeedingMap,
  };
  const { batches, warnings: batchWarnings } = buildChapterAnalysisBatches(
    projectForMap,
    options.maxCharsPerBatch ?? 6000,
    options.maxChaptersPerBatch ?? 3,
  );
  warnings.push(...batchWarnings);

  const extractedByNumber = new Map<number, ChapterExtractionItem>();
  for (const ch of writtenChapters) {
    if (!reanalyzeAll && ch.summary.trim()) {
      extractedByNumber.set(ch.number, {
        chapterNumber: ch.number,
        summary: ch.summary.trim(),
        characters: [],
        worldClues: [],
        foreshadowing: [],
      });
    }
  }

  let completedChapters = writtenChapters.length - chaptersNeedingMap.length;
  const totalChapters = writtenChapters.length;

  try {
    for (let i = 0; i < batches.length; i++) {
      if (options.signal?.aborted) {
        throw new DOMException('分析已停止', 'AbortError');
      }
      const batch = batches[i];
      const rangeLabel = batch.chapters.length === 1
        ? `第${batch.chapters[0].chapterNumber}章`
        : `第${batch.chapters[0].chapterNumber}～${batch.chapters[batch.chapters.length - 1].chapterNumber}章`;
      options.onProgress?.({
        phase: 'batch_extract',
        completedBatches: i,
        totalBatches: batches.length,
        completedChapters,
        totalChapters,
        message: `正在逐章提取线索（${rangeLabel}，第 ${i + 1}/${batches.length} 批）…`,
      });

      const prompt = buildBatchExtractPrompt(batch, project.lang);
      const parsed = await callStructuredJSON(prompt, batchExtractionSchema, 4096, options.signal, project.lang);

      for (const sample of batch.chapters) {
        const matched = parsed.chapters.find(item => item.chapterNumber === sample.chapterNumber)
          ?? parsed.chapters[batch.chapters.indexOf(sample)];
        if (!matched) continue;
        extractedByNumber.set(sample.chapterNumber, {
          chapterNumber: sample.chapterNumber,
          summary: matched.summary,
          characters: matched.characters.map(c => ({
            name: c.name,
            aliases: c.aliases,
            role: c.role,
            traits: c.traits,
            appearance: c.appearance,
            speech: c.speech,
            motivation: c.motivation,
            relations: c.relations.map(r => ({
              name: r.name,
              type: r.type,
              feeling: r.feeling ?? '',
            })),
          })),
          worldClues: matched.worldClues,
          foreshadowing: matched.foreshadowing,
        });
      }

      completedChapters += batch.chapters.length;
      const partialSummaries = [...extractedByNumber.values()].map(item => ({
        chapterId: writtenChapters.find(c => c.number === item.chapterNumber)?.id,
        chapterNumber: item.chapterNumber,
        summary: item.summary,
      }));
      workingProject = mergeReverseAnalysisIntoProject(workingProject, {
        volumeOutlines: [],
        chapterSummaries: partialSummaries,
        characters: [],
      }, mergeMode);
      await persistCheckpoint(workingProject);
    }

    // 阶段 2：全书归并综合
    const volumeMap = new Map(project.volumes.map(v => [v.id, v]));
    const summaryRows = writtenChapters.map(ch => ({
      chapterNumber: ch.number,
      title: ch.title,
      summary: extractedByNumber.get(ch.number)?.summary || ch.summary.trim() || ch.content.trim().slice(0, 150),
      volumeNumber: volumeMap.get(ch.volumeId)?.number ?? 1,
    }));

    const worldClues: string[] = [];
    const foreshadowingClues: string[] = [];
    const charAggregate = new Map<string, { name: string; aliases: Set<string>; appearances: number; notes: string[] }>();

    for (const item of extractedByNumber.values()) {
      worldClues.push(...item.worldClues);
      foreshadowingClues.push(...item.foreshadowing.map(f => `第${item.chapterNumber}章：${f}`));
      for (const ch of item.characters) {
        const key = ch.name.trim().toLowerCase();
        if (!key) continue;
        const bucket = charAggregate.get(key) ?? {
          name: ch.name.trim(),
          aliases: new Set<string>(),
          appearances: 0,
          notes: [],
        };
        bucket.appearances += 1;
        ch.aliases.forEach(a => bucket.aliases.add(a));
        const parts = [
          ch.role ? `定位=${ch.role}` : '',
          ch.traits ? `性格=${ch.traits}` : '',
          ch.appearance ? `外貌=${ch.appearance}` : '',
          ch.speech ? `口调=${ch.speech}` : '',
          ch.motivation ? `动机=${ch.motivation}` : '',
          ch.relations.length ? `关系=${ch.relations.map(r => `${r.name}(${r.type}:${r.feeling})`).join('、')}` : '',
        ].filter(Boolean);
        if (parts.length) bucket.notes.push(`第${item.chapterNumber}章：${parts.join('；')}`);
        charAggregate.set(key, bucket);
      }
    }

    const sortedCharClues = [...charAggregate.values()]
      .sort((a, b) => b.appearances - a.appearances)
      .map(item => ({
        name: item.name,
        aliases: [...item.aliases],
        appearances: item.appearances,
        notes: item.notes,
      }));

    options.onProgress?.({
      phase: 'synthesize_story',
      completedBatches: batches.length,
      totalBatches: batches.length,
      completedChapters: totalChapters,
      totalChapters,
      message: '正在归并故事总纲、分卷卷纲与伏笔总表…',
    });

    const storySynth = await callStructuredJSON(
      buildStorySynthesisPrompt(
        project,
        summaryRows,
        foreshadowingClues,
        sortedCharClues.map(c => c.name),
      ),
      storySynthesisSchema,
      8192,
      options.signal,
      project.lang,
    );

    options.onProgress?.({
      phase: 'synthesize_world',
      completedBatches: batches.length,
      totalBatches: batches.length,
      completedChapters: totalChapters,
      totalChapters,
      message: '正在整理世界观设定…',
    });

    const worldSynth = await callStructuredJSON(
      buildWorldSynthesisPrompt(project, storySynth.summary, worldClues),
      worldSynthesisSchema,
      4096,
      options.signal,
      project.lang,
    );

    let extractedCharacters: Array<Partial<Character> & { name: string }> = [];
    if (sortedCharClues.length > 0 || project.characters.length === 0) {
      options.onProgress?.({
        phase: 'synthesize_characters',
        completedBatches: batches.length,
        totalBatches: batches.length,
        completedChapters: totalChapters,
        totalChapters,
        message: '正在去重合并角色档案…',
      });

      const charInput = sortedCharClues.length > 0
        ? sortedCharClues
        : summaryRows.slice(0, 5).map(s => ({
            name: '待识别角色',
            aliases: [],
            appearances: 1,
            notes: [`第${s.chapterNumber}章概要：${s.summary}`],
          }));

      const charSynth = await callStructuredJSON(
        buildCharactersSynthesisPrompt(project, storySynth.summary, charInput, maxCharacters),
        characterSynthesisSchema,
        8192,
        options.signal,
        project.lang,
      );
      extractedCharacters = charSynth.characters
        .filter(c => c.name.trim() && c.name.trim() !== '待识别角色')
        .slice(0, maxCharacters)
        .map(c => ({
          ...c,
          role: normalizeRole(c.role),
          relations: c.relations.filter(r => r.name.trim()).map(r => ({
            name: r.name.trim(),
            type: r.type.trim() || '关联',
            feeling: r.feeling?.trim() ?? '',
          })),
        }));
    }

    const finalPayload: SynthesizedAnalysisPayload = {
      titleSuggestion: storySynth.titleSuggestion,
      genre: storySynth.genre,
      summary: storySynth.summary,
      theme: storySynth.theme,
      emotionCurve: storySynth.emotionCurve,
      storyOutline: storySynth.storyOutline,
      foreshadowing: storySynth.foreshadowing || foreshadowingClues.join('\n'),
      volumeOutlines: storySynth.volumeOutlines,
      chapterSummaries: summaryRows.map(r => ({
        chapterId: writtenChapters.find(c => c.number === r.chapterNumber)?.id,
        chapterNumber: r.chapterNumber,
        summary: r.summary,
      })),
      world: worldSynth,
      characters: extractedCharacters,
    };

    workingProject = mergeReverseAnalysisIntoProject(project, finalPayload, mergeMode);
    await persistCheckpoint(workingProject);

    options.onProgress?.({
      phase: 'done',
      completedBatches: batches.length,
      totalBatches: batches.length,
      completedChapters: totalChapters,
      totalChapters,
      message: '反向分析已完成，候选结果已保存！',
    });

    return {
      candidateId: candidateId!,
      workingProject,
      analyzedChapterCount: totalChapters,
      extractedCharacterCount: extractedCharacters.length,
      warnings,
    };
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new ReverseAnalysisError(detail, candidateId);
  }
}

export interface BatchMemoryExtractResult {
  processedChapters: number;
  createdCandidateIds: string[];
  totalProposals: number;
  warnings: string[];
}

export async function extractMemoryProposalsForChapters(
  projectId: string,
  chapterIds: string[],
  options: {
    signal?: AbortSignal;
    onProgress?: (current: number, total: number, chapterTitle: string) => void;
  } = {},
): Promise<BatchMemoryExtractResult> {
  const result = await extractChaptersMemoryBatch(projectId, chapterIds, {
    mode: 'full',
    skipSynced: false,
    signal: options.signal,
    onProgress: options.onProgress
      ? progress => options.onProgress!(progress.current, progress.total, progress.chapterTitle)
      : undefined,
  });
  return {
    processedChapters: result.processedChapters,
    createdCandidateIds: result.createdCandidateIds,
    totalProposals: result.totalProposals,
    warnings: result.warnings,
  };
}
