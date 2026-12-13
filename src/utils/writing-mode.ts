import type { Lang, Project, WebSerialConfig, WritingMode } from '../types';

export type { WebSerialConfig, WritingMode };

export const BOOK_LENGTHS = [
  { name: '短篇', ja: '短編', range: '300 至不足 3 万字', min: 300, words: 20000,
    pace: '聚焦单一冲突，尽早切入，少设支线，伏笔尽快兑现。', paceJa: '一つの対立に絞り、早く本題に入り、伏線は短い間隔で回収する。' },
  { name: '中篇', ja: '中編', range: '3 万至不足 10 万', min: 30000, words: 60000,
    pace: '围绕一条主线和关键关系安排中段转折，控制支线数量。', paceJa: '主軸と重要な関係に絞り、中盤で転換し、脇筋は控える。' },
  { name: '长篇', ja: '長編', range: '10 万至不足 50 万', min: 100000, words: 200000,
    pace: '分阶段升级冲突与人物成长，交替兑现短线和长线伏笔。', paceJa: '対立と成長を段階的に進め、短期と長期の伏線を交互に回収する。' },
  { name: '超长篇', ja: '超長編', range: '50 万字及以上', min: 500000, words: 800000,
    pace: '用多个相互衔接的篇章承载长线谜题，每阶段有独立目标与回报，逐步扩展世界。', paceJa: '複数の編に長期の謎を通し、各編に目標と達成感を設け、世界を徐々に広げる。' },
] as const;

export function parseLengthInput(raw: string, max = Number.MAX_SAFE_INTEGER): number | undefined {
  const value = Number(raw);
  return /^\d+$/.test(raw.trim()) && Number.isSafeInteger(value) && value >= 300 && value <= max ? value : undefined;
}

export function bookScale(project: Project) {
  const raw = project.targetLength?.trim() ?? '';
  const target = parseLengthInput(raw);
  const words = target ?? 100000;
  const preset = BOOK_LENGTHS.filter(item => words >= item.min).pop()!;
  const perUnit = getEffectiveChapterTargetLength(project);
  const units = Math.max(1, Math.round(words / perUnit));
  return { preset, words, perUnit, units, fallback: !raw, invalid: !!raw && target === undefined };
}

// 每个计数器只对应一个作品。只保留当前正文，完稿状态变化无需重新计数。
export function createManuscriptCounter(measure: (content: string) => number) {
  let cache = new Map<string, { content: string; words: number }>();
  return (chapters: Project['chapters']) => {
    const next = new Map<string, { content: string; words: number }>();
    let written = 0;
    let completed = 0;
    for (const { id, content = '', status } of chapters) {
      const prev = cache.get(id);
      const entry = prev?.content === content ? prev : { content, words: measure(content) };
      next.set(id, entry);
      written += entry.words;
      if (status === 'complete') completed += entry.words;
    }
    cache = next;
    return { written, completed };
  };
}

// 规划工具可独立加载，计数口径与 database/hash.countWords 一致。
function manuscriptTotals(project: Project) {
  return createManuscriptCounter(content => Array.from(content.replace(/\s/gu, '')).length)(project.chapters ?? []);
}

const paceBands = {
  opening: ['不足 25%', '25%未満', '建议建立核心冲突和人物关系。', '中心となる対立と人物関係を築く。'],
  middle: ['25% 至不足 75%', '25%以上75%未満', '建议推进转折，逐步回收早期伏笔。', '転機に向けて進め、初期の伏線を少しずつ回収する。'],
  payoff: ['75% 至不足 100%', '75%以上100%未満', '建议优先回收已确认的关键线索，减少新增主线。', '確定済みの重要な伏線の回収を優先し、新たな主軸は控える。'],
  reached: ['已达到目标', '目標に到達', '可继续连载、调整目标或规划收束。', '連載の継続、目標の変更、終盤の構想を選べる。'],
};

function paceFor(scale: ReturnType<typeof bookScale>, written: number) {
  const { words, perUnit } = scale;
  const band = written < words / 4 ? 'opening' : written < words * 0.75 ? 'middle' : written < words ? 'payoff' : 'reached';
  const remainingUnits = Math.ceil(Math.max(0, words - written) / perUnit);
  return { words, perUnit, band, remainingUnits } as const;
}

export function rollingPaceProjection(project: Project) {
  const scale = bookScale(project);
  if (scale.invalid) throw new Error('全书目标字数须为不小于 300 的整数');
  return paceFor(scale, manuscriptTotals(project).written);
}

export function bookProgress(project: Project, totals = manuscriptTotals(project)) {
  const { written, completed } = totals;
  const { words: target, remainingUnits, band } = paceFor(bookScale(project), written);
  const ja = project.lang === 'ja';
  const batch = Math.min(20, getWebRollingCount(project));
  const suggestedBatch = band === 'payoff' && getWritingMode(project) === 'web' && batch > 1
    ? Math.min(remainingUnits, Math.ceil(batch / 2)) : undefined;
  return {
    target, written, completed, remainingUnits, band, suggestedBatch,
    remaining: Math.max(0, target - written), excess: Math.max(0, written - target), percent: written / target * 100,
    reason: (ja ? '本文の分量：' : '正文进度：') + paceBands[band][ja ? 1 : 0],
    advice: paceBands[band][ja ? 3 : 2],
  };
}

export function lengthDirective(project: Project): string {
  const { preset, units } = bookScale(project);
  const { words, perUnit, band, remainingUnits } = rollingPaceProjection(project);
  const mode = getWritingMode(project);
  const unit = promptUnitLabels(mode, project.lang).chapter;
  const web = mode === 'web';
  const locked = web && !isWebFinaleUnlocked(project);
  const pace = paceBands[band];
  if (project.lang === 'ja') {
    return `【分量】${preset.ja}・全体約${words}字（1${unit}約${perUnit}字、約${units}${unit}相当）。${preset.paceJa}`
      + `本文の分量：${pace[1]}、残り約${remainingUnits}${unit}。${pace[3]}分量から物語の段階を断定せず、作者指定の構成と件数を優先する。`
      + (web ? `総話数や完結を指定するものではない。${locked ? '全体を完結させない。' : '結末の構想は可能だが必須ではない。'}` : '具体的な巻・章構成を優先する。');
  }
  return `【篇幅】${preset.name}，全书约 ${words} 字（每${unit}约 ${perUnit} 字，约合 ${units} ${unit}）。${preset.pace}`
    + `正文进度：${pace[0]}，约剩 ${remainingUnits} ${unit}。${pace[2]}不凭比例断言剧情阶段，作者指定的结构和批量优先。`
    + (web ? `仅作连载节奏参考，不限定总话数，不代表完结。${locked ? '不得完结全书。' : '允许规划结局，无须强行完结。'}` : '以具体分卷和章节安排为准。');
}

export interface UnitLabels {
  volume: string;
  chapter: string;
  volumeOutline: string;
  chapterOutline: string;
  section: string;
  volumeTitle: string;
  chapterTitle: string;
  storyTitle: string;
}

export interface PromptUnitLabels {
  volume: string;
  chapter: string;
  section: string;
}

export function getWritingMode(project?: { writingMode?: WritingMode } | null): WritingMode {
  return project?.writingMode === 'web' ? 'web' : 'bunko';
}

export function getDefaultChapterTargetLength(mode: WritingMode, lang: Lang): number {
  if (mode === 'web') return lang === 'ja' ? 3000 : 2500;
  return lang === 'ja' ? 10000 : 6000;
}

export function getEffectiveChapterTargetLength(project: {
  lang: Lang;
  writingMode?: WritingMode;
  chapterTargetLength?: number;
  webSerial?: WebSerialConfig;
}): number {
  const mode = getWritingMode(project);
  if (mode === 'web') {
    const raw = project.webSerial?.episodeTargetLength;
    return typeof raw === 'number' && Number.isFinite(raw) && raw >= 300
      ? Math.round(raw)
      : getDefaultChapterTargetLength('web', project.lang);
  }
  const raw = project.chapterTargetLength;
  return typeof raw === 'number' && Number.isFinite(raw) && raw >= 300
    ? Math.round(raw)
    : getDefaultChapterTargetLength('bunko', project.lang);
}

export function getRecommendedSectionCount(targetLength: number, lang: Lang): number {
  const ideal = lang === 'ja' ? 2500 : 1800;
  return Math.max(2, Math.min(8, Math.round(targetLength / ideal)));
}

export function getWebRollingCount(project?: { webSerial?: WebSerialConfig } | null): number {
  const raw = project?.webSerial?.rollingCount;
  return typeof raw === 'number' && Number.isInteger(raw) && raw >= 1 && raw <= 30 ? raw : 5;
}

export function isWebFinaleUnlocked(project?: { webSerial?: WebSerialConfig } | null): boolean {
  return Boolean(project?.webSerial?.finaleUnlocked);
}

export function unitLabels(mode: WritingMode): UnitLabels {
  if (mode === 'web') {
    return {
      volume: '篇',
      chapter: '话',
      volumeOutline: '篇纲',
      chapterOutline: '话纲',
      section: '节',
      volumeTitle: '分篇与篇纲',
      chapterTitle: '分话与话纲',
      storyTitle: '连载主线',
    };
  }
  return {
    volume: '卷',
    chapter: '章',
    volumeOutline: '卷纲',
    chapterOutline: '章纲',
    section: '节',
    volumeTitle: '分卷与卷纲',
    chapterTitle: '章节与章纲',
    storyTitle: '故事总纲',
  };
}

export function promptUnitLabels(mode: WritingMode, lang: Lang): PromptUnitLabels {
  if (lang === 'ja') {
    return mode === 'web'
      ? { volume: '編', chapter: '話', section: '節' }
      : { volume: '巻', chapter: '章', section: '節' };
  }
  return mode === 'web'
    ? { volume: '篇', chapter: '话', section: '节' }
    : { volume: '卷', chapter: '章', section: '节' };
}
