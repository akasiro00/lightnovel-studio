import type { Lang } from '../types';

export interface StyleProfile {
  lang: Lang;
  charCount: number;
  paragraphCount: number;
  sentenceCount: number;
  avgSentenceLength: number;
  shortSentenceRatio: number;
  longSentenceRatio: number;
  dialogueRatio: number;
  perspectiveHint: 'first_person' | 'third_person' | 'mixed_or_unclear';
  pacingLabel: string;
  abstractTraits: string[];
  createdAt: number;
}

const STORAGE_PREFIX = 'ln_style_profile_v1:';

function safeStorage(): Storage | undefined {
  try { return typeof localStorage === 'undefined' ? undefined : localStorage; }
  catch { return undefined; }
}

/**
 * 纯本地统计抽象风格特征：
 * - 不发起网络请求；
 * - 输出中绝不夹带任何样文原文片段，仅保留可复核的抽象统计指标与节奏标签。
 */
export function analyzeStyleSample(sampleText: string, lang: Lang, authorized: boolean): StyleProfile {
  if (!authorized) {
    throw new Error('请先勾选样文分析授权确认后再执行分析。');
  }
  const normalized = sampleText.replace(/\r\n?/g, '\n').trim();
  if (!normalized) {
    throw new Error('请先粘贴作者提供的测试样文。');
  }

  const paragraphs = normalized.split(/\n+/).map(p => p.trim()).filter(Boolean);
  const nonSpaceChars = normalized.replace(/\s+/g, '');
  const charCount = nonSpaceChars.length;

  const sentences = normalized
    .split(/[。！？!?…\n]+/)
    .map(s => s.replace(/\s+/g, '').trim())
    .filter(Boolean);
  const sentenceCount = Math.max(1, sentences.length);
  const lengths = sentences.map(s => s.length);
  const avgSentenceLength = Math.round((lengths.reduce((a, b) => a + b, 0) / sentenceCount) * 10) / 10;
  const shortCount = lengths.filter(len => len <= 15).length;
  const longCount = lengths.filter(len => len >= 40).length;
  const shortSentenceRatio = Math.round((shortCount / sentenceCount) * 100);
  const longSentenceRatio = Math.round((longCount / sentenceCount) * 100);

  const dialogueMatches = normalized.match(/[「“『][^」”』]*[」”』]/g) ?? [];
  const dialogueChars = dialogueMatches.reduce((sum, seg) => sum + seg.replace(/\s+/g, '').length, 0);
  const dialogueRatio = charCount > 0 ? Math.min(100, Math.round((dialogueChars / charCount) * 100)) : 0;

  const narration = normalized.replace(/[「“『][^」”』]*[」”』]/g, '');
  const firstPersonHits = (narration.match(lang === 'ja' ? /(?:俺|僕|私|わたし|ぼく|おれ)(?=[はがもにをの])/g : /(?:^|[^a-zA-Z])我/g) ?? []).length;
  const thirdPersonHits = (narration.match(lang === 'ja' ? /(?:彼|彼女)(?=[はがもにをの])/g : /(?:他|她)/g) ?? []).length;
  const perspectiveHint: StyleProfile['perspectiveHint'] = firstPersonHits >= 2 && firstPersonHits > thirdPersonHits * 1.5
    ? 'first_person'
    : thirdPersonHits >= 2 && thirdPersonHits > firstPersonHits * 1.5
      ? 'third_person'
      : 'mixed_or_unclear';

  const pacingLabel = avgSentenceLength <= 18
    ? (lang === 'ja' ? 'テンポ重視・短文主体' : '明快短句节奏')
    : avgSentenceLength >= 32
      ? (lang === 'ja' ? '情景重視・長文主体' : '舒展长句描写')
      : (lang === 'ja' ? '短長バランス型' : '长短句均衡');

  const abstractTraits: string[] = [
    lang === 'ja'
      ? `平均文長 ${avgSentenceLength} 字（短文 ${shortSentenceRatio}%・長文 ${longSentenceRatio}%）`
      : `平均句长 ${avgSentenceLength} 字（短句占比 ${shortSentenceRatio}%，长句占比 ${longSentenceRatio}%）`,
    lang === 'ja'
      ? `会話比率 ${dialogueRatio}%（段落数 ${paragraphs.length}）`
      : `对话占比约 ${dialogueRatio}%（共 ${paragraphs.length} 段）`,
    lang === 'ja'
      ? `語り視点傾向：${perspectiveHint === 'first_person' ? '一人称寄り' : perspectiveHint === 'third_person' ? '三人称寄り' : '混在または判定保留'}`
      : `叙述视角倾向：${perspectiveHint === 'first_person' ? '偏第一人称' : perspectiveHint === 'third_person' ? '偏第三人称' : '混合或无法确定'}`,
  ];

  return {
    lang,
    charCount,
    paragraphCount: paragraphs.length,
    sentenceCount,
    avgSentenceLength,
    shortSentenceRatio,
    longSentenceRatio,
    dialogueRatio,
    perspectiveHint,
    pacingLabel,
    abstractTraits,
    createdAt: Date.now(),
  };
}

export function loadStyleProfile(projectId: string): StyleProfile | null {
  const storage = safeStorage();
  if (!storage) return null;
  try {
    const raw = storage.getItem(STORAGE_PREFIX + projectId);
    return raw ? JSON.parse(raw) as StyleProfile : null;
  } catch {
    return null;
  }
}

export function saveStyleProfile(projectId: string, profile: StyleProfile): void {
  const storage = safeStorage();
  if (!storage) return;
  storage.setItem(STORAGE_PREFIX + projectId, JSON.stringify(profile));
}

export function clearStyleProfile(projectId: string): void {
  const storage = safeStorage();
  if (!storage) return;
  storage.removeItem(STORAGE_PREFIX + projectId);
}
