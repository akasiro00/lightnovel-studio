import type { Lang } from '../types';
import { analyzeAiFlavor, type DeaiAnalysis } from './deai-rules.ts';

export type CleanProfile = 'keep' | 'web' | 'bunko';

export interface CleanProseOptions {
  lang: Lang;
  profile?: CleanProfile;
  fixDialoguePeriod?: boolean;
  fixExclamationSpace?: boolean;
  dedupeAdjacent?: boolean;
}

export interface CleanProseResult {
  cleaned: string;
  changed: boolean;
  actions: string[];
}

export type ParagraphRiskLevel = 'green' | 'yellow' | 'red';
export type ProseTriage = 'PASS' | 'LOCAL_EDIT' | 'FULL_REWRITE';

export interface ParagraphIssue {
  kind:
    | 'banned_word'
    | 'ai_pattern'
    | 'ja_ending_repeat'
    | 'ja_style_mix'
    | 'ja_kanji_run'
    | 'text_wall'
    | 'typography';
  severity: 'yellow' | 'red';
  label: string;
  detail?: string;
}

export interface ParagraphInspection {
  index: number;
  text: string;
  isDialogue: boolean;
  charCount: number;
  level: ParagraphRiskLevel;
  issues: ParagraphIssue[];
}

export interface ProseInspection {
  lang: Lang;
  triage: ProseTriage;
  totalParagraphs: number;
  dialogueRatio: number;
  avgNarrationLength: number;
  maxConsecutiveNarration: number;
  redIndices: number[];
  yellowIndices: number[];
  greenCount: number;
  jaEndingRepeatCount: number;
  jaStyleMixDetected: boolean;
  jaKanjiRunCount: number;
  textWallCount: number;
  paragraphs: ParagraphInspection[];
  analysis: DeaiAnalysis;
}

export interface KnownEntityRef {
  name: string;
  aliases?: string[];
}

export interface FidelityOptions {
  lang: Lang;
  mode?: 'targeted' | 'full';
  knownEntities?: KnownEntityRef[];
}

export interface FidelityReport {
  passed: boolean;
  lengthRatio: number;
  originalChars: number;
  revisedChars: number;
  numberRecall: number;
  missingNumbers: string[];
  entityRecall: number;
  checkedEntities: string[];
  missingEntities: string[];
  overlap4g: number;
  jaModalityShiftWarning: boolean;
  warnings: string[];
}

const DIALOGUE_OPEN_RE = /^[「『（(“]/;
const INDENT_EXCEPT_RE = /^[「『（(“]|^――|^……/;

function isDialogueParagraph(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed) return false;
  return DIALOGUE_OPEN_RE.test(trimmed);
}

function normalizeForDedupe(line: string): string {
  return line.replace(/[\s　「」『』（）()“”"'、，。,.！？!?:：;；――……\-]/g, '');
}

/**
 * 零 Token 确定性日轻组版清洗器。
 * 保持原文语义不变，仅修正 Markdown 残留、约物成对、段首缩进与边界重复段落。
 */
export function cleanLightNovelProse(text: string, options: CleanProseOptions): CleanProseResult {
  if (!text) return { cleaned: '', changed: false, actions: [] };

  const profile: CleanProfile = options.profile ?? 'keep';
  const fixDialoguePeriod = options.fixDialoguePeriod ?? options.lang === 'ja';
  const fixExclamationSpace = options.fixExclamationSpace ?? options.lang === 'ja';
  const dedupeAdjacent = options.dedupeAdjacent ?? true;
  const actions: string[] = [];

  let normalized = text.replace(/\r\n?/g, '\n');

  let markdownHits = 0;
  const rawLines = normalized.split('\n');
  const strippedLines: string[] = [];
  for (const rawLine of rawLines) {
    if (/^\s*```.*$/.test(rawLine) || /^\s*[-*_]{3,}\s*$/.test(rawLine)) {
      markdownHits += 1;
      continue;
    }
    let line = rawLine;
    const headingMatch = line.match(/^(\s*)#{1,6}\s+(.*)$/);
    if (headingMatch) {
      markdownHits += 1;
      line = `${headingMatch[1]}${headingMatch[2]}`;
    } else {
      const listMatch = line.match(/^\s*[-*]\s+(.*)$/);
      if (listMatch) {
        markdownHits += 1;
        line = listMatch[1];
      }
    }
    const boldRemoved = line.replace(/\*\*([^*\n]+)\*\*/g, '$1');
    if (boldRemoved !== line) {
      markdownHits += 1;
      line = boldRemoved;
    }
    strippedLines.push(line);
  }
  if (markdownHits > 0) actions.push(`清除 Markdown 残留 ${markdownHits} 处`);

  let typographyFixes = 0;
  const fixedLines = strippedLines.map(line => {
    let next = line;
    const dotFixed = next.replace(/\.{3,}/g, '……');
    if (dotFixed !== next) {
      typographyFixes += 1;
      next = dotFixed;
    }
    const ellipsisPaired = next.replace(/…+/g, match => (match.length % 2 === 1 ? `${match}…` : match));
    if (ellipsisPaired !== next) {
      typographyFixes += 1;
      next = ellipsisPaired;
    }
    const dashPaired = next.replace(/―+/g, match => (match.length % 2 === 1 ? `${match}―` : match));
    if (dashPaired !== next) {
      typographyFixes += 1;
      next = dashPaired;
    }
    if (fixDialoguePeriod) {
      const periodFixed = next
        .replace(/。+([」』])/g, '$1')
        .replace(/([！？])。([」』])/g, '$1$2');
      if (periodFixed !== next) {
        typographyFixes += 1;
        next = periodFixed;
      }
    }
    if (fixExclamationSpace) {
      const spaceFixed = next.replace(/([！？]+)([^！？\s　」』）)」’”"、，。,.])/g, '$1　$2');
      if (spaceFixed !== next) {
        typographyFixes += 1;
        next = spaceFixed;
      }
    }
    return next;
  });
  if (typographyFixes > 0) actions.push(`规范日轻标点约物 ${typographyFixes} 处`);

  let dedupedCount = 0;
  const afterDedupe: string[] = [];
  let prevComparable = '';
  for (const line of fixedLines) {
    const trimmed = line.trim();
    if (!trimmed) {
      afterDedupe.push('');
      continue;
    }
    const comparable = normalizeForDedupe(trimmed);
    if (dedupeAdjacent && comparable.length >= 16 && comparable === prevComparable) {
      dedupedCount += 1;
      continue;
    }
    prevComparable = comparable;
    afterDedupe.push(line);
  }
  if (dedupedCount > 0) actions.push(`移除边界重复段 ${dedupedCount} 段`);

  let indentFixes = 0;
  const indentedLines = afterDedupe.map(line => {
    const trimmed = line.trim();
    if (!trimmed) return '';
    if (profile === 'web') {
      const webLine = line.replace(/^[　 \t]+/, '');
      if (webLine !== line) indentFixes += 1;
      return webLine;
    }
    if (profile === 'bunko') {
      const bare = line.replace(/^[　 \t]+/, '');
      const target = INDENT_EXCEPT_RE.test(bare) ? bare : `　${bare}`;
      if (target !== line) indentFixes += 1;
      return target;
    }
    return line;
  });
  if (indentFixes > 0) {
    actions.push(
      profile === 'web'
        ? `统一 Web 无缩进格式 ${indentFixes} 段`
        : `统一文库全角缩进 ${indentFixes} 段`,
    );
  }

  let cleaned = indentedLines.join('\n').replace(/\n{3,}/g, '\n\n').replace(/^\n+|\n+$/g, '');
  if (text.endsWith('\n') && cleaned && !cleaned.endsWith('\n')) {
    cleaned = `${cleaned}\n`;
  }
  const changed = cleaned !== text;
  if (changed && actions.length === 0) {
    actions.push('规范换行与首尾空白');
  }
  return { cleaned, changed, actions };
}

function stripDialogueQuotes(line: string): string {
  return line
    .replace(/「[^」]*」/g, '')
    .replace(/『[^』]*』/g, '')
    .replace(/“[^”]*”/g, '');
}

const JA_ENDING_SUFFIXES = [
  'だった',
  'である',
  'でした',
  'ました',
  'ません',
  'だろう',
  'ない',
  'ます',
  'です',
  'た',
  'だ',
] as const;

const JA_POLITE_END_RE = /(?:でした|ました|ません|でしょう|ですか|ますか|です|ます)$/;
const JA_PLAIN_END_RE = /(?:だった|である|なかった|ない|た|だ|る)$/;

function detectJaSentenceEnding(sentence: string): string | undefined {
  const clean = sentence.trim().replace(/[」』）)」’”"、，\s]+$/g, '');
  if (!clean) return undefined;
  for (const suffix of JA_ENDING_SUFFIXES) {
    if (clean.endsWith(suffix)) return suffix;
  }
  return undefined;
}

function classifyJaNarrationSentenceStyle(sentence: string): 'plain' | 'polite' | undefined {
  const clean = sentence.trim().replace(/[」』）)」’”"、，\s]+$/g, '');
  if (!clean) return undefined;
  if (JA_POLITE_END_RE.test(clean)) return 'polite';
  if (JA_PLAIN_END_RE.test(clean)) return 'plain';
  return undefined;
}

function splitJaSentences(narrationOnly: string): string[] {
  return narrationOnly
    .split(/。+/)
    .map(part => part.trim())
    .filter(part => part.length > 0 && !/^[!?！？――……\s　]+$/.test(part));
}

/**
 * 日轻专属段落级体检引擎：
 * 绝不惩罚轻快短段分镜与高对话比例，聚焦禁用词、AI 套话、日语语尾单调/语体混杂与可读性红线。
 */
export function inspectLightNovelProse(
  text: string,
  bannedWords: string[],
  lang: Lang,
): ProseInspection {
  const normalized = text.replace(/\r\n?/g, '\n');
  const analysis = analyzeAiFlavor(normalized, bannedWords, lang);
  const lines = normalized ? normalized.split('\n') : [];

  const narrationStyleByLine = new Map<number, { plain: number; polite: number }>();
  let totalPlain = 0;
  let totalPolite = 0;

  if (lang === 'ja') {
    lines.forEach((line, idx) => {
      if (!line.trim() || isDialogueParagraph(line)) return;
      const narration = stripDialogueQuotes(line);
      const sentences = splitJaSentences(narration);
      let plain = 0;
      let polite = 0;
      for (const sentence of sentences) {
        const style = classifyJaNarrationSentenceStyle(sentence);
        if (style === 'plain') plain += 1;
        else if (style === 'polite') polite += 1;
      }
      totalPlain += plain;
      totalPolite += polite;
      if (plain > 0 || polite > 0) narrationStyleByLine.set(idx, { plain, polite });
    });
  }

  const minorityStyle: 'plain' | 'polite' | undefined = (() => {
    if (lang !== 'ja') return undefined;
    const total = totalPlain + totalPolite;
    if (totalPlain < 2 || totalPolite < 2 || total === 0) return undefined;
    if (Math.min(totalPlain, totalPolite) / total < 0.2) return undefined;
    return totalPlain <= totalPolite ? 'plain' : 'polite';
  })();

  const paragraphs: ParagraphInspection[] = [];
  const redIndices: number[] = [];
  const yellowIndices: number[] = [];
  let greenCount = 0;
  let dialogueCount = 0;
  let nonEmptyCount = 0;
  let narrationCharsTotal = 0;
  let narrationCount = 0;
  let consecutiveNarration = 0;
  let maxConsecutiveNarration = 0;
  let jaEndingRepeatCount = 0;
  let jaKanjiRunCount = 0;
  let textWallCount = 0;

  let streakEnding = '';
  let streakCount = 0;

  lines.forEach((line, index) => {
    const trimmed = line.trim();
    const charCount = line.replace(/\s/g, '').length;
    const isDialogue = isDialogueParagraph(line);

    if (!trimmed) {
      streakEnding = '';
      streakCount = 0;
      consecutiveNarration = 0;
      paragraphs.push({ index, text: line, isDialogue: false, charCount: 0, level: 'green', issues: [] });
      return;
    }

    nonEmptyCount += 1;
    if (isDialogue) {
      dialogueCount += 1;
      streakEnding = '';
      streakCount = 0;
      consecutiveNarration = 0;
    } else {
      narrationCount += 1;
      narrationCharsTotal += charCount;
      consecutiveNarration += 1;
      if (consecutiveNarration > maxConsecutiveNarration) {
        maxConsecutiveNarration = consecutiveNarration;
      }
    }

    const issues: ParagraphIssue[] = [];

    const paraAnalysis = analyzeAiFlavor(line, bannedWords, lang);
    for (const finding of paraAnalysis.findings) {
      if (finding.kind === 'banned_word') {
        issues.push({
          kind: 'banned_word',
          severity: 'red',
          label: finding.label,
          detail: finding.samples[0],
        });
      } else if (finding.kind === 'ai_pattern') {
        issues.push({
          kind: 'ai_pattern',
          severity: 'red',
          label: finding.label,
          detail: finding.samples[0],
        });
      }
    }

    if (
      /(^\s*[-*]\s+|\*\*[^*\n]+\*\*|^\s*#{1,6}\s+)/m.test(line)
      || /(?<!…)…(?!…)|\.{3,}|(?<!―)―(?!―)/.test(line)
      || (lang === 'ja' && /。[」』]/.test(line))
    ) {
      issues.push({
        kind: 'typography',
        severity: 'yellow',
        label: lang === 'ja' ? '組版・約物表記要調整' : '排版或标点格式瑕疵',
      });
    }

    if (!isDialogue && charCount > 260) {
      textWallCount += 1;
      issues.push({
        kind: 'text_wall',
        severity: 'yellow',
        label: lang === 'ja' ? `長文ブロック（${charCount}字）` : `超长文字墙（${charCount}字）`,
      });
    }

    if (lang === 'ja') {
      if (/[\u4e00-\u9fff]{7,}/.test(line)) {
        jaKanjiRunCount += 1;
        issues.push({
          kind: 'ja_kanji_run',
          severity: 'yellow',
          label: '漢字連続7字以上（可読性低下）',
        });
      }

      if (!isDialogue) {
        const narration = stripDialogueQuotes(line);
        const sentences = splitJaSentences(narration);
        let flaggedRepeatInLine = false;
        for (const sentence of sentences) {
          const ending = detectJaSentenceEnding(sentence);
          if (ending && ending === streakEnding) {
            streakCount += 1;
          } else {
            streakEnding = ending ?? '';
            streakCount = ending ? 1 : 0;
          }
          if (streakCount >= 3 && !flaggedRepeatInLine) {
            flaggedRepeatInLine = true;
            jaEndingRepeatCount += 1;
            issues.push({
              kind: 'ja_ending_repeat',
              severity: 'red',
              label: `連続語尾反復（〜${streakEnding}。×${streakCount}）`,
            });
          }
        }

        if (minorityStyle) {
          const styleCounts = narrationStyleByLine.get(index);
          if (styleCounts && styleCounts[minorityStyle] > 0) {
            issues.push({
              kind: 'ja_style_mix',
              severity: 'red',
              label: '常体（だ・である）と敬体（です・ます）の混在',
            });
          }
        }
      }
    }

    const redCount = issues.filter(item => item.severity === 'red').length;
    const yellowCount = issues.filter(item => item.severity === 'yellow').length;
    const level: ParagraphRiskLevel =
      redCount > 0 || yellowCount >= 2 ? 'red' : yellowCount === 1 ? 'yellow' : 'green';

    if (level === 'red') redIndices.push(index);
    else if (level === 'yellow') yellowIndices.push(index);
    else greenCount += 1;

    paragraphs.push({ index, text: line, isDialogue, charCount, level, issues });
  });

  const dialogueRatio = nonEmptyCount > 0 ? dialogueCount / nonEmptyCount : 0;
  const avgNarrationLength = narrationCount > 0 ? Math.round(narrationCharsTotal / narrationCount) : 0;

  let triage: ProseTriage;
  if (redIndices.length === 0 && yellowIndices.length === 0 && analysis.totalHits === 0) {
    triage = 'PASS';
  } else if (
    (redIndices.length > 0 && redIndices.length / Math.max(1, nonEmptyCount) <= 0.45)
    || (redIndices.length === 0 && yellowIndices.length > 0)
  ) {
    triage = 'LOCAL_EDIT';
  } else {
    triage = 'FULL_REWRITE';
  }

  return {
    lang,
    triage,
    totalParagraphs: nonEmptyCount,
    dialogueRatio,
    avgNarrationLength,
    maxConsecutiveNarration,
    redIndices,
    yellowIndices,
    greenCount,
    jaEndingRepeatCount,
    jaStyleMixDetected: minorityStyle !== undefined,
    jaKanjiRunCount,
    textWallCount,
    paragraphs,
    analysis,
  };
}

function buildChar4Grams(text: string): Set<string> {
  const compact = text.replace(/\s/g, '');
  const grams = new Set<string>();
  for (let i = 0; i <= compact.length - 4; i++) {
    grams.add(compact.slice(i, i + 4));
  }
  return grams;
}

function compute4GramOverlap(a: string, b: string): number {
  const gramsA = buildChar4Grams(a);
  const gramsB = buildChar4Grams(b);
  if (gramsA.size === 0 || gramsB.size === 0) return 1;
  let intersection = 0;
  for (const gram of gramsA) {
    if (gramsB.has(gram)) intersection += 1;
  }
  const union = gramsA.size + gramsB.size - intersection;
  return union > 0 ? intersection / union : 1;
}

const JA_MODALITY_RE = /かもしれない|と思われる|おそれがある|と考えられる|だろう/g;

/**
 * 原稿与正典实体保真守卫：
 * 直接对照作品角色与记忆中心正典实体，防止 AI 去味精修漏掉专名、数字或篡改日语断定强度。
 */
export function verifyProseFidelity(
  original: string,
  revised: string,
  options: FidelityOptions,
): FidelityReport {
  const originalChars = original.replace(/\s/g, '').length;
  const revisedChars = revised.replace(/\s/g, '').length;
  const lengthRatio = originalChars > 0 ? revisedChars / originalChars : 1;
  const warnings: string[] = [];

  if (originalChars >= 40) {
    if (lengthRatio < 0.8) {
      warnings.push(`篇幅明显缩水（留存 ${Math.round(lengthRatio * 100)}%），请核对是否误删细节或动作`);
    } else if (lengthRatio > 1.25) {
      warnings.push(`篇幅明显膨胀（${Math.round(lengthRatio * 100)}%），请核对是否加入冗余解释`);
    }
  }

  const origNumbers = [...new Set(original.match(/\d+(?:\.\d+)?%?/g) ?? [])];
  const missingNumbers = origNumbers.filter(num => !revised.includes(num));
  const numberRecall = origNumbers.length > 0
    ? (origNumbers.length - missingNumbers.length) / origNumbers.length
    : 1;
  if (missingNumbers.length > 0) {
    warnings.push(`缺失原稿数字：${missingNumbers.slice(0, 5).join('、')}`);
  }

  const checkedEntities: string[] = [];
  const missingEntities: string[] = [];
  const seenEntityNames = new Set<string>();
  for (const entity of options.knownEntities ?? []) {
    const primary = entity.name.trim();
    if (!primary || primary.length < 2 || seenEntityNames.has(primary)) continue;
    seenEntityNames.add(primary);
    const terms = [primary, ...(entity.aliases ?? []).map(a => a.trim()).filter(a => a.length >= 2)];
    if (!terms.some(term => original.includes(term))) continue;
    checkedEntities.push(primary);
    if (!terms.some(term => revised.includes(term))) {
      missingEntities.push(primary);
    }
  }
  const entityRecall = checkedEntities.length > 0
    ? (checkedEntities.length - missingEntities.length) / checkedEntities.length
    : 1;
  if (missingEntities.length > 0) {
    warnings.push(`缺失已出场角色/正典实体：${missingEntities.slice(0, 5).join('、')}`);
  }

  const overlap4g = originalChars >= 120 && revisedChars >= 120
    ? compute4GramOverlap(original, revised)
    : 1;
  if (options.mode === 'full' && originalChars >= 120 && revisedChars >= 120) {
    if (overlap4g > 0.88) {
      warnings.push('整章改写幅度较浅（4-gram 重合过高），部分套路句式可能未彻底重写');
    } else if (overlap4g < 0.06) {
      warnings.push('整章改写幅度极大，请重点对照原文核查事实与人设是否偏离');
    }
  }

  let jaModalityShiftWarning = false;
  if (options.lang === 'ja') {
    const origMod = (original.match(JA_MODALITY_RE) ?? []).length;
    const revMod = (revised.match(JA_MODALITY_RE) ?? []).length;
    if (revMod - origMod >= 3 && revMod >= Math.max(3, origMod * 2)) {
      jaModalityShiftWarning = true;
      warnings.push(`推量表現が急増（${origMod}→${revMod}箇所）：断定が曖昧に弱められていないか確認してください`);
    }
  }

  return {
    passed: warnings.length === 0,
    lengthRatio,
    originalChars,
    revisedChars,
    numberRecall,
    missingNumbers,
    entityRecall,
    checkedEntities,
    missingEntities,
    overlap4g,
    jaModalityShiftWarning,
    warnings,
  };
}

/**
 * 解析局部精修返回的多段 `[SEG:idx]...[/SEG]` 结果。
 */
export function parseTargetedSegments(raw: string, expectedIndices: number[]): Map<number, string> {
  const result = new Map<number, string>();
  const expectedSet = new Set(expectedIndices);
  const cleaned = raw
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .replace(/^```[^\n]*\n?/, '')
    .replace(/\n?```\s*$/, '')
    .trim();

  const headerRe = /\[SEG:(\d+)\]/g;
  const matches = [...cleaned.matchAll(headerRe)];
  for (let i = 0; i < matches.length; i++) {
    const idx = Number(matches[i][1]);
    if (!expectedSet.has(idx)) continue;
    const bodyStart = (matches[i].index ?? 0) + matches[i][0].length;
    const nextStart = i + 1 < matches.length ? (matches[i + 1].index ?? cleaned.length) : cleaned.length;
    let body = cleaned.slice(bodyStart, nextStart);
    const closePos = body.indexOf('[/SEG]');
    if (closePos >= 0) {
      body = body.slice(0, closePos);
    }
    const trimmedBody = body.replace(/^\r?\n+/, '').replace(/\r?\n+$/, '');
    if (trimmedBody.trim()) {
      result.set(idx, trimmedBody);
    }
  }
  return result;
}

/**
 * 物理级「绿段零触碰」合并：仅替换指定索引行，其余段落字节级原样保留。
 */
export function mergeTargetedParagraphs(
  originalLines: string[],
  replacements: Map<number, string>,
  expectedIndices: number[] = [...replacements.keys()],
): { merged: string; replacedCount: number; fallbackIndices: number[] } {
  const nextLines = [...originalLines];
  let replacedCount = 0;
  const fallbackIndices: number[] = [];

  for (const idx of expectedIndices) {
    if (idx < 0 || idx >= nextLines.length) continue;
    const replacement = replacements.get(idx);
    if (!replacement || !replacement.trim()) {
      fallbackIndices.push(idx);
      continue;
    }
    nextLines[idx] = replacement;
    replacedCount += 1;
  }

  return {
    merged: nextLines.join('\n'),
    replacedCount,
    fallbackIndices,
  };
}
