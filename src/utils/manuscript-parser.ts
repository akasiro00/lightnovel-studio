import type { Lang } from '../types';
import { countWords } from '../database/hash';

export interface ParsedChapterDraft {
  id: string;
  title: string;
  content: string;
  wordCount: number;
}

export interface ParsedVolumeDraft {
  id: string;
  title: string;
  chapters: ParsedChapterDraft[];
}

export interface ParsedManuscript {
  suggestedTitle: string;
  detectedLang: Lang;
  volumes: ParsedVolumeDraft[];
  totalChapters: number;
  totalWords: number;
  warnings: string[];
}

export interface ParseManuscriptOptions {
  fallbackTitle?: string;
  splitUntitledByLength?: boolean;
  targetChunkChars?: number;
}

const DIALOGUE_OR_PAREN_PREFIX = /^[「『“"‘'（(【\[—…]/;
const VOLUME_ZH_RE = /^第[零一二三四五六七八九十百千万两0-9]+[卷部篇册集](?:[\s:：\-—·．.].*)?$/;
const VOLUME_SPECIAL_RE = /^(?:外传|番外篇|前传|序卷|终卷)(?:[\s:：\-—·．.].*)?$/;
const VOLUME_JA_RE = /^第[零一二三四五六七八九十百千万0-9]+[巻部編](?:[\s:：\-—·．.].*)?$/;
const VOLUME_EN_RE = /^(?:Volume|Vol\.?)\s*\d+(?:[\s:：\-—·．.].*)?$/i;

const CHAPTER_ZH_RE = /^第[零一二三四五六七八九十百千万两0-9]+[章话話节節回幕](?:[\s:：\-—·．.].*)?$/;
const CHAPTER_SPECIAL_RE = /^(?:序章|楔子|引子|尾声|终章|終章|后记|後記|番外[零一二三四五六七八九十0-9]*|プロローグ|エピローグ|幕間|あとがき)(?:[\s:：\-—·．.].*)?$/;
const CHAPTER_EN_RE = /^(?:Chapter|Ch\.?)\s*\d+(?:[\s:：\-—·．.].*)?$/i;

const MD_H1_RE = /^#\s+(.+)$/;
const MD_H2_RE = /^##\s+(.+)$/;

const createDraftId = (prefix: string) => `${prefix}_${crypto.randomUUID()}`;

function normalizeLineEndings(raw: string): string {
  return raw.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
}

function stripMarkdownHeading(line: string): string {
  return line.replace(/^#{1,6}\s+/, '').trim();
}

function isHeadingCandidate(trimmed: string): boolean {
  if (!trimmed || trimmed.length > 60) return false;
  if (DIALOGUE_OR_PAREN_PREFIX.test(trimmed)) return false;
  return true;
}

function hasBothH1AndH2(lines: string[]): boolean {
  let hasH1 = false;
  let hasH2 = false;
  for (const line of lines) {
    const trimmed = line.trim();
    if (!isHeadingCandidate(trimmed)) continue;
    if (MD_H1_RE.test(trimmed)) hasH1 = true;
    else if (MD_H2_RE.test(trimmed)) hasH2 = true;
    if (hasH1 && hasH2) return true;
  }
  return false;
}

type HeadingMatch = { kind: 'volume' | 'chapter'; title: string };

function matchHeading(trimmed: string, mdSplitByVolume: boolean): HeadingMatch | undefined {
  if (!isHeadingCandidate(trimmed)) return undefined;

  if (mdSplitByVolume) {
    const h1 = trimmed.match(MD_H1_RE);
    if (h1) return { kind: 'volume', title: h1[1].trim() };
    const h2 = trimmed.match(MD_H2_RE);
    if (h2) return { kind: 'chapter', title: h2[1].trim() };
  } else {
    const h = trimmed.match(/^#{1,2}\s+(.+)$/);
    if (h) {
      const inner = h[1].trim();
      if (VOLUME_ZH_RE.test(inner) || VOLUME_SPECIAL_RE.test(inner) || VOLUME_JA_RE.test(inner) || VOLUME_EN_RE.test(inner)) {
        return { kind: 'volume', title: inner };
      }
      return { kind: 'chapter', title: inner };
    }
  }

  if (VOLUME_ZH_RE.test(trimmed) || VOLUME_SPECIAL_RE.test(trimmed) || VOLUME_JA_RE.test(trimmed) || VOLUME_EN_RE.test(trimmed)) {
    return { kind: 'volume', title: trimmed };
  }
  if (CHAPTER_ZH_RE.test(trimmed) || CHAPTER_SPECIAL_RE.test(trimmed) || CHAPTER_EN_RE.test(trimmed)) {
    return { kind: 'chapter', title: trimmed };
  }
  return undefined;
}

function splitTextByParagraphLength(text: string, targetChunkChars: number): string[] {
  const paragraphs = text.split(/\n{2,}/).map(p => p.trim()).filter(Boolean);
  const units = paragraphs.length > 1
    ? paragraphs
    : text.split('\n').map(p => p.trim()).filter(Boolean);
  if (!units.length) return [];
  const chunks: string[] = [];
  let current: string[] = [];
  let currentChars = 0;

  for (const unit of units) {
    const unitChars = countWords(unit);
    if (current.length > 0 && currentChars + unitChars > targetChunkChars) {
      chunks.push(current.join('\n\n'));
      current = [unit];
      currentChars = unitChars;
    } else {
      current.push(unit);
      currentChars += unitChars;
    }
  }
  if (current.length) chunks.push(current.join('\n\n'));
  return chunks;
}

export function detectManuscriptLang(text: string): Lang {
  const compact = text.replace(/\s+/g, '');
  if (compact.length < 20) return 'zh';
  let kanaCount = 0;
  for (const ch of compact) {
    const code = ch.codePointAt(0) ?? 0;
    if ((code >= 0x3040 && code <= 0x309f) || (code >= 0x30a0 && code <= 0x30ff)) {
      kanaCount += 1;
    }
  }
  return kanaCount / compact.length >= 0.08 ? 'ja' : 'zh';
}

export function recalculateManuscriptStats(draft: ParsedManuscript): ParsedManuscript {
  const volumes = draft.volumes
    .map(vol => ({
      ...vol,
      chapters: vol.chapters.map(ch => ({
        ...ch,
        wordCount: countWords(ch.content),
      })),
    }))
    .filter(vol => vol.chapters.length > 0);
  const totalChapters = volumes.reduce((sum, vol) => sum + vol.chapters.length, 0);
  const totalWords = volumes.reduce(
    (sum, vol) => sum + vol.chapters.reduce((s, ch) => s + ch.wordCount, 0),
    0,
  );
  return {
    ...draft,
    volumes,
    totalChapters,
    totalWords,
  };
}

function makeChapter(title: string, content: string): ParsedChapterDraft {
  const cleaned = content.trim();
  return {
    id: createDraftId('imp_ch'),
    title: title.trim() || '未命名章节',
    content: cleaned,
    wordCount: countWords(cleaned),
  };
}

function makeVolume(title: string, chapters: ParsedChapterDraft[] = []): ParsedVolumeDraft {
  return {
    id: createDraftId('imp_vol'),
    title: title.trim() || '第1卷',
    chapters,
  };
}

export function parseManuscriptText(rawText: string, options: ParseManuscriptOptions = {}): ParsedManuscript {
  const normalized = normalizeLineEndings(rawText).trim();
  if (!normalized) {
    throw new Error('导入文本为空，请先粘贴小说内容或选择有效文件。');
  }

  const detectedLang = detectManuscriptLang(normalized);
  const fallbackTitle = options.fallbackTitle?.trim() || (detectedLang === 'ja' ? 'インポート作品' : '导入作品');
  const lines = normalized.split('\n');
  const mdSplitByVolume = hasBothH1AndH2(lines);
  const warnings: string[] = [];

  const headingPositions: Array<{ lineIndex: number; match: HeadingMatch }> = [];
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    const match = matchHeading(trimmed, mdSplitByVolume);
    if (match) headingPositions.push({ lineIndex: i, match });
  }

  let suggestedTitle = fallbackTitle;
  const volumes: ParsedVolumeDraft[] = [];

  if (headingPositions.length === 0) {
    const firstVolumeTitle = detectedLang === 'ja' ? '第1巻' : '第1卷';
    if (options.splitUntitledByLength) {
      const targetChars = Math.max(500, options.targetChunkChars ?? 3000);
      const chunks = splitTextByParagraphLength(normalized, targetChars);
      const chapters = chunks.map((chunk, idx) =>
        makeChapter(detectedLang === 'ja' ? `第${idx + 1}話` : `第${idx + 1}章`, chunk),
      );
      volumes.push(makeVolume(firstVolumeTitle, chapters));
      warnings.push(`未检测到明确章节标题，已按约 ${targetChars} 字/章自动切分为 ${chapters.length} 章。`);
    } else {
      const chTitle = detectedLang === 'ja' ? '第1話' : '第1章';
      volumes.push(makeVolume(firstVolumeTitle, [makeChapter(chTitle, normalized)]));
      warnings.push('未检测到章节标题，已整体作为单章导入；如需拆分，可开启「无标题按字数自动切章」或使用下方拆分功能。');
    }
    return recalculateManuscriptStats({
      suggestedTitle,
      detectedLang,
      volumes,
      totalChapters: 0,
      totalWords: 0,
      warnings,
    });
  }

  const firstHeadingLine = headingPositions[0].lineIndex;
  const preambleLines = lines.slice(0, firstHeadingLine);
  const preambleText = preambleLines.join('\n').trim();
  const nonEmptyPreamble = preambleLines.map(l => l.trim()).filter(Boolean);
  let prologueChapter: ParsedChapterDraft | undefined;

  if (preambleText) {
    const preambleWords = countWords(preambleText);
    const looksLikeTitleOnly =
      nonEmptyPreamble.length <= 2
      && preambleWords <= 40
      && !/[。！？!?…]/.test(preambleText);
    if (looksLikeTitleOnly) {
      const rawTitle = stripMarkdownHeading(nonEmptyPreamble[0]).replace(/[《》「」『』【】]/g, '').trim();
      if (rawTitle) suggestedTitle = rawTitle;
    } else {
      const prologueTitle = detectedLang === 'ja' ? 'プロローグ' : '序章';
      prologueChapter = makeChapter(prologueTitle, preambleText);
      warnings.push(`首章标题前存在 ${preambleWords} 字正文内容，已自动保留为「${prologueTitle}」。`);
    }
  }

  let currentVolume: ParsedVolumeDraft | undefined;
  let pendingPrologue = prologueChapter;
  const ensureFirstVolume = () => {
    if (!currentVolume) {
      currentVolume = makeVolume(detectedLang === 'ja' ? '第1巻' : '第1卷');
      volumes.push(currentVolume);
      if (pendingPrologue) {
        currentVolume.chapters.push(pendingPrologue);
        pendingPrologue = undefined;
      }
    }
    return currentVolume;
  };

  for (let i = 0; i < headingPositions.length; i++) {
    const { lineIndex, match } = headingPositions[i];
    const nextLineIndex = i + 1 < headingPositions.length ? headingPositions[i + 1].lineIndex : lines.length;
    const body = lines.slice(lineIndex + 1, nextLineIndex).join('\n').trim();

    if (match.kind === 'volume') {
      currentVolume = makeVolume(match.title);
      volumes.push(currentVolume);
      if (pendingPrologue) {
        currentVolume.chapters.push(pendingPrologue);
        pendingPrologue = undefined;
      }
      if (body) {
        const introTitle = detectedLang === 'ja' ? '巻頭序文' : '卷序';
        currentVolume.chapters.push(makeChapter(introTitle, body));
      }
    } else {
      const targetVol = ensureFirstVolume();
      if (body) {
        targetVol.chapters.push(makeChapter(match.title, body));
      } else {
        targetVol.chapters.push(makeChapter(match.title, ''));
      }
    }
  }

  // 过滤空白占位章（如果正文全空且存在其他有内容章节，移除空章节并保留至少一章）
  const nonEmptyChapterCount = volumes.reduce(
    (sum, vol) => sum + vol.chapters.filter(ch => ch.content.length > 0).length,
    0,
  );
  if (nonEmptyChapterCount === 0) {
    throw new Error('识别到标题行但未发现有效正文内容，请检查导入文本。');
  }

  const cleanedVolumes = volumes
    .map(vol => ({
      ...vol,
      chapters: vol.chapters.filter(ch => ch.content.length > 0),
    }))
    .filter(vol => vol.chapters.length > 0);

  return recalculateManuscriptStats({
    suggestedTitle,
    detectedLang,
    volumes: cleanedVolumes,
    totalChapters: 0,
    totalWords: 0,
    warnings,
  });
}

function stripFileExtension(fileName: string): string {
  return fileName.replace(/\.(txt|md|markdown)$/i, '').trim();
}

export function parseManuscriptFiles(
  files: Array<{ name: string; content: string }>,
  options: ParseManuscriptOptions = {},
): ParsedManuscript {
  const validFiles = files
    .map(file => ({ name: file.name, content: normalizeLineEndings(file.content).trim() }))
    .filter(file => file.content.length > 0);

  if (!validFiles.length) {
    throw new Error('未读取到有效文件内容，请确认所选 .txt / .md 文件非空。');
  }

  const sorted = [...validFiles].sort((a, b) =>
    a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }),
  );

  if (sorted.length === 1) {
    const fileTitle = stripFileExtension(sorted[0].name);
    const parsed = parseManuscriptText(sorted[0].content, {
      ...options,
      fallbackTitle: options.fallbackTitle || fileTitle,
    });
    const defaultTitles = new Set(['导入作品', 'インポート作品']);
    if (defaultTitles.has(parsed.suggestedTitle) && fileTitle) {
      parsed.suggestedTitle = fileTitle;
    }
    return parsed;
  }

  const combinedText = sorted.map(f => f.content).join('\n\n');
  const detectedLang = detectManuscriptLang(combinedText);
  const warnings: string[] = [];
  const volumes: ParsedVolumeDraft[] = [];
  let defaultVol: ParsedVolumeDraft | undefined;

  const ensureDefaultVolume = () => {
    if (!defaultVol) {
      defaultVol = makeVolume(detectedLang === 'ja' ? '第1巻' : '第1卷');
      volumes.push(defaultVol);
    }
    return defaultVol;
  };

  for (const file of sorted) {
    const lines = file.content.split('\n');
    const mdSplit = hasBothH1AndH2(lines);
    let hasVolumeHeading = false;
    let chapterHeadingCount = 0;
    for (const line of lines) {
      const m = matchHeading(line.trim(), mdSplit);
      if (m?.kind === 'volume') hasVolumeHeading = true;
      if (m?.kind === 'chapter') chapterHeadingCount += 1;
    }

    if (hasVolumeHeading || chapterHeadingCount >= 2) {
      const parsed = parseManuscriptText(file.content, options);
      warnings.push(...parsed.warnings);
      for (const vol of parsed.volumes) {
        if (hasVolumeHeading) {
          volumes.push(vol);
        } else {
          ensureDefaultVolume().chapters.push(...vol.chapters);
        }
      }
    } else {
      const titleFromFile = stripFileExtension(file.name);
      const firstLine = lines[0]?.trim() ?? '';
      const firstMatch = matchHeading(firstLine, false);
      if (firstMatch?.kind === 'chapter' && lines.slice(1).join('\n').trim()) {
        ensureDefaultVolume().chapters.push(
          makeChapter(firstMatch.title, lines.slice(1).join('\n').trim()),
        );
      } else {
        ensureDefaultVolume().chapters.push(makeChapter(titleFromFile || '未命名章节', file.content));
      }
    }
  }

  const fallbackTitle = options.fallbackTitle?.trim()
    || (detectedLang === 'ja' ? 'インポート作品' : '导入作品');

  return recalculateManuscriptStats({
    suggestedTitle: fallbackTitle,
    detectedLang,
    volumes,
    totalChapters: 0,
    totalWords: 0,
    warnings: [...new Set(warnings)],
  });
}

export function renameParsedVolume(
  draft: ParsedManuscript,
  volumeId: string,
  title: string,
): ParsedManuscript {
  return {
    ...draft,
    volumes: draft.volumes.map(vol => vol.id === volumeId ? { ...vol, title } : vol),
  };
}

export function renameParsedChapter(
  draft: ParsedManuscript,
  volumeId: string,
  chapterId: string,
  title: string,
): ParsedManuscript {
  return {
    ...draft,
    volumes: draft.volumes.map(vol => vol.id === volumeId
      ? { ...vol, chapters: vol.chapters.map(ch => ch.id === chapterId ? { ...ch, title } : ch) }
      : vol),
  };
}

export function deleteParsedChapter(
  draft: ParsedManuscript,
  volumeId: string,
  chapterId: string,
): ParsedManuscript {
  if (draft.totalChapters <= 1) return draft;
  const nextVolumes = draft.volumes.map(vol => vol.id === volumeId
    ? { ...vol, chapters: vol.chapters.filter(ch => ch.id !== chapterId) }
    : vol);
  return recalculateManuscriptStats({ ...draft, volumes: nextVolumes });
}

export function mergeParsedChapterWithPrevious(
  draft: ParsedManuscript,
  volumeId: string,
  chapterId: string,
): ParsedManuscript {
  const flat: Array<{ volIndex: number; chIndex: number }> = [];
  draft.volumes.forEach((vol, volIndex) => {
    vol.chapters.forEach((_, chIndex) => {
      flat.push({ volIndex, chIndex });
    });
  });

  const targetPos = flat.findIndex(item => {
    const vol = draft.volumes[item.volIndex];
    return vol.id === volumeId && vol.chapters[item.chIndex].id === chapterId;
  });
  if (targetPos <= 0) return draft;

  const prevLoc = flat[targetPos - 1];
  const currLoc = flat[targetPos];
  const currChapter = draft.volumes[currLoc.volIndex].chapters[currLoc.chIndex];

  const nextVolumes = draft.volumes.map((vol, vIdx) => {
    const nextChapters = [...vol.chapters];
    if (vIdx === prevLoc.volIndex) {
      const prevChapter = nextChapters[prevLoc.chIndex];
      const mergedContent = [prevChapter.content, currChapter.title, currChapter.content]
        .filter(Boolean)
        .join('\n\n');
      nextChapters[prevLoc.chIndex] = {
        ...prevChapter,
        content: mergedContent,
        wordCount: countWords(mergedContent),
      };
    }
    if (vIdx === currLoc.volIndex) {
      nextChapters.splice(currLoc.chIndex, 1);
    }
    return { ...vol, chapters: nextChapters };
  });

  return recalculateManuscriptStats({ ...draft, volumes: nextVolumes });
}

export function splitParsedChapter(
  draft: ParsedManuscript,
  volumeId: string,
  chapterId: string,
  splitOffset: number,
  nextTitle?: string,
): ParsedManuscript {
  const vol = draft.volumes.find(v => v.id === volumeId);
  const ch = vol?.chapters.find(c => c.id === chapterId);
  if (!vol || !ch) return draft;
  if (!Number.isInteger(splitOffset) || splitOffset <= 0 || splitOffset >= ch.content.length) {
    return draft;
  }
  const firstContent = ch.content.slice(0, splitOffset).trim();
  const secondContent = ch.content.slice(splitOffset).trim();
  if (!firstContent || !secondContent) return draft;

  const fallbackNextTitle = nextTitle?.trim()
    || `${ch.title}（续）`;

  const nextVolumes = draft.volumes.map(item => {
    if (item.id !== volumeId) return item;
    const nextChapters: ParsedChapterDraft[] = [];
    for (const chapter of item.chapters) {
      if (chapter.id !== chapterId) {
        nextChapters.push(chapter);
        continue;
      }
      nextChapters.push({ ...chapter, content: firstContent, wordCount: countWords(firstContent) });
      nextChapters.push(makeChapter(fallbackNextTitle, secondContent));
    }
    return { ...item, chapters: nextChapters };
  });

  return recalculateManuscriptStats({ ...draft, volumes: nextVolumes });
}
