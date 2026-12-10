import type { Lang, WebSerialConfig, WritingMode } from '../types';

export type { WebSerialConfig, WritingMode };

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
