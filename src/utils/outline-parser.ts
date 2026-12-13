import type { Lang, WritingMode } from '../types';

export interface ParsedOutlineVolume {
  number: number;
  title: string;
  outline: string;
  targetChapterCount?: number;
  chapterRange?: [number, number];
}

export interface ParsedOutlineChapter {
  number: number;
  volumeNumber?: number;
  title: string;
  summary: string;
  targetWords?: number;
}

export interface DeterministicOutlineParse {
  suggestedTitle?: string;
  detectedMode: WritingMode;
  detectedLang: Lang;
  detectedTotalWords?: number;
  detectedChapterWords?: number;
  volumes: ParsedOutlineVolume[];
  chapters: ParsedOutlineChapter[];
  overviewExcerpt: string;
  planningNotes: string[];
  formatHints: string[];
}

interface TableBlock {
  startLine: number;
  endLine: number;
  headers: string[];
  rows: string[][];
  contextVolumeNumber?: number;
}

const CJK_NUM_DIGITS: Record<string, number> = {
  零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 兩: 2, 三: 3, 四: 4, 五: 5,
  六: 6, 七: 7, 八: 8, 九: 9,
};
const CJK_NUM_UNITS: Record<string, number> = { 十: 10, 百: 100, 千: 1000 };

export function parseFlexibleNumber(token: string): number | undefined {
  const cleaned = token.replace(/,/g, '').trim();
  if (!cleaned) return undefined;
  if (/^\d+$/.test(cleaned)) {
    const val = Number.parseInt(cleaned, 10);
    return Number.isSafeInteger(val) && val > 0 ? val : undefined;
  }
  let total = 0;
  let current = 0;
  let seen = false;
  for (const ch of cleaned) {
    if (ch in CJK_NUM_DIGITS) {
      current = CJK_NUM_DIGITS[ch];
      seen = true;
    } else if (ch in CJK_NUM_UNITS) {
      const unit = CJK_NUM_UNITS[ch];
      total += (current === 0 && !seen ? 1 : current) * unit;
      current = 0;
      seen = true;
    } else {
      return undefined;
    }
  }
  const result = total + current;
  return seen && result > 0 ? result : undefined;
}

function cleanCellText(raw: string): string {
  return raw
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/\*\*(.*?)\*\*/g, '$1')
    .replace(/__(.*?)__/g, '$1')
    .replace(/`([^`\n]+)`/g, '$1')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function stripMarkdownDecor(raw: string): string {
  return raw
    .replace(/\*\*(.*?)\*\*/g, '$1')
    .replace(/__(.*?)__/g, '$1')
    .replace(/`([^`\n]+)`/g, '$1')
    .trim();
}

function splitMarkdownRow(line: string): string[] {
  const trimmed = line.trim();
  const withoutEdges = trimmed.replace(/^\|/, '').replace(/\|$/, '');
  const cells: string[] = [];
  let buf = '';
  for (let i = 0; i < withoutEdges.length; i++) {
    const ch = withoutEdges[i];
    if (ch === '\\' && withoutEdges[i + 1] === '|') {
      buf += '|';
      i++;
      continue;
    }
    if (ch === '|') {
      cells.push(cleanCellText(buf));
      buf = '';
    } else {
      buf += ch;
    }
  }
  cells.push(cleanCellText(buf));
  return cells;
}

function isMarkdownDividerRow(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed.includes('|') || !trimmed.includes('-')) return false;
  const cells = splitMarkdownRow(trimmed);
  return cells.length >= 2 && cells.every(c => /^:?-{2,}:?$/.test(c.trim()));
}

function detectContextVolume(line: string): number | undefined {
  const trimmed = stripMarkdownDecor(line.replace(/^#{1,6}\s*/, ''));
  if (!trimmed || trimmed.length > 90) return undefined;
  const volMatch = trimmed.match(/第\s*([0-9一二三四五六七八九十百]+)\s*[卷巻部篇]/);
  if (volMatch) {
    // 跳过“第一部（1–3卷）”或“第一幕”这种非单卷标识
    if (/^\s*第[一二三四五六七八九十0-9]+部/.test(trimmed) && !/第\s*[0-9一二三四五六七八九十百]+\s*[卷巻篇]/.test(trimmed)) {
      return undefined;
    }
    return parseFlexibleNumber(volMatch[1]);
  }
  if (/首卷/.test(trimmed)) return 1;
  return undefined;
}

function extractMarkdownTables(lines: string[]): TableBlock[] {
  const tables: TableBlock[] = [];
  let currentVolumeNumber: number | undefined;
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim().startsWith('|') && !isMarkdownDividerRow(line)) {
      const vol = detectContextVolume(line);
      if (vol !== undefined) currentVolumeNumber = vol;
    }
    if (i + 1 < lines.length && line.includes('|') && isMarkdownDividerRow(lines[i + 1])) {
      const headers = splitMarkdownRow(line);
      if (headers.length >= 2) {
        const startLine = i;
        i += 2;
        const rows: string[][] = [];
        while (i < lines.length) {
          const rowLine = lines[i].trim();
          if (!rowLine || !rowLine.includes('|') || /^#{1,6}\s/.test(rowLine)) break;
          const cells = splitMarkdownRow(rowLine);
          if (cells.some(Boolean)) rows.push(cells);
          i++;
        }
        tables.push({
          startLine,
          endLine: i - 1,
          headers,
          rows,
          contextVolumeNumber: currentVolumeNumber,
        });
        continue;
      }
    }
    i++;
  }
  return tables;
}

function isVolumeTable(headers: string[]): boolean {
  const first = headers[0] ?? '';
  const hasVolumeCol = /(?:^|[\s·])(?:卷次|分卷|篇次|分部|卷数|卷名|分篇)/.test(first) || (first.includes('卷') && !first.includes('话'));
  const hasEpisodeCol = /话数|章数|章节|回数/.test(first);
  return hasVolumeCol && !hasEpisodeCol && headers.length >= 2;
}

function isChapterTable(headers: string[]): boolean {
  const joined = headers.join(' ');
  const first = headers[0] ?? '';
  const hasChapterKey = /话数|章数|回数|话次|章节|集数|^话$|^章$/.test(first)
    || headers.some(h => /话数|章数|章节编号/.test(h));
  const hasBodyCol = /(标题|章名|话名|剧情|内容|大纲|概要|钩子|看点|开发|事件)/.test(joined);
  return hasChapterKey && hasBodyCol;
}

function parseChapterRange(text: string): [number, number] | undefined {
  const m = text.match(/(\d+)\s*[–—\-~至到]\s*(\d+)\s*[话話章回]?/);
  if (!m) return undefined;
  const start = Number.parseInt(m[1], 10);
  const end = Number.parseInt(m[2], 10);
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || end < start) return undefined;
  return [start, end];
}

function parseWordCountValue(text: string): number | undefined {
  const wanMatch = text.match(/([0-9]+(?:\.[0-9]+)?)\s*万\s*字?/);
  if (wanMatch) {
    const val = Math.round(Number.parseFloat(wanMatch[1]) * 10000);
    return Number.isSafeInteger(val) && val > 0 ? val : undefined;
  }
  const plainMatch = text.match(/([0-9][0-9,]{1,8})\s*字?/);
  if (plainMatch) {
    const val = Number.parseInt(plainMatch[1].replace(/,/g, ''), 10);
    return Number.isSafeInteger(val) && val >= 200 ? val : undefined;
  }
  return undefined;
}

function parseVolumeTitleCell(cell: string, volNum: number): string {
  const lines = cell.split('\n').map(s => s.trim()).filter(Boolean);
  if (!lines.length) return `第${volNum}卷`;
  const firstClean = lines[0]
    .replace(new RegExp(`^第\\s*[0-9一二三四五六七八九十百]+\\s*[卷巻篇部]`), '')
    .replace(/^[（(]/, '')
    .replace(/[)）]$/, '')
    .trim();
  const rest = lines.slice(1).join(' · ').trim();
  if (rest && firstClean) return `${rest}（${firstClean}）`;
  return rest || firstClean || `第${volNum}卷`;
}

function parseVolumesFromTables(tables: TableBlock[]): {
  volumes: ParsedOutlineVolume[];
  extraNotes: string[];
  matchedTables: Set<TableBlock>;
} {
  const volumeMap = new Map<number, ParsedOutlineVolume>();
  const extraNotes: string[] = [];
  const matchedTables = new Set<TableBlock>();

  for (const table of tables) {
    if (!isVolumeTable(table.headers)) continue;
    matchedTables.add(table);
    for (const row of table.rows) {
      const firstCell = row[0] ?? '';
      if (!firstCell) continue;
      if (/^(?:外传|番外|DLC|特典|附录)/i.test(firstCell)) {
        const noteText = table.headers
          .map((h, idx) => (row[idx] ? `【${h}】${row[idx]}` : ''))
          .filter(Boolean)
          .join('\n');
        if (noteText) extraNotes.push(noteText);
        continue;
      }
      const numMatch = firstCell.match(/第\s*([0-9一二三四五六七八九十百]+)\s*[卷巻篇部]|^([0-9一二三四五六七八九十百]+)$/);
      const volNum = numMatch ? parseFlexibleNumber(numMatch[1] || numMatch[2]) : undefined;
      if (!volNum) continue;

      let chapterRange: [number, number] | undefined;
      let targetChapterCount: number | undefined;
      const sections: string[] = [];

      for (let c = 1; c < table.headers.length; c++) {
        const header = table.headers[c] || `栏目${c}`;
        const cell = row[c] ?? '';
        if (!cell || cell === '-') continue;
        if (!chapterRange && /话|章|区间|字数|篇幅|集/.test(header)) {
          const range = parseChapterRange(cell);
          if (range) {
            chapterRange = range;
            targetChapterCount = range[1] - range[0] + 1;
          }
        }
        sections.push(`【${header}】${cell}`);
      }

      volumeMap.set(volNum, {
        number: volNum,
        title: parseVolumeTitleCell(firstCell, volNum),
        outline: sections.join('\n\n'),
        ...(targetChapterCount ? { targetChapterCount } : {}),
        ...(chapterRange ? { chapterRange } : {}),
      });
    }
  }

  return {
    volumes: [...volumeMap.values()].sort((a, b) => a.number - b.number),
    extraNotes,
    matchedTables,
  };
}

function parseChaptersFromTables(tables: TableBlock[], volumes: ParsedOutlineVolume[]): {
  chapters: ParsedOutlineChapter[];
  matchedTables: Set<TableBlock>;
} {
  const chapterMap = new Map<number, ParsedOutlineChapter>();
  const matchedTables = new Set<TableBlock>();

  const findVolumeForChapter = (chapNum: number, contextVol?: number): number | undefined => {
    const ranged = volumes.find(v => v.chapterRange && chapNum >= v.chapterRange[0] && chapNum <= v.chapterRange[1]);
    if (ranged) return ranged.number;
    if (contextVol !== undefined) return contextVol;
    if (volumes.length === 1) return volumes[0].number;
    return undefined;
  };

  for (const table of tables) {
    if (!isChapterTable(table.headers)) continue;
    matchedTables.add(table);

    const numIdx = Math.max(0, table.headers.findIndex(h => /话数|章数|回数|话次|章节|^话$|^章$/.test(h)));
    const titleIdx = table.headers.findIndex(h => /标题|章名|话名/.test(h));
    const wordIdx = table.headers.findIndex(h => /字数|预计字数|篇幅/.test(h));

    for (const row of table.rows) {
      const numCell = row[numIdx] ?? '';
      const chapMatch = numCell.match(/(?:第\s*)?([0-9一二三四五六七八九十百]+)\s*[话話章回]?/);
      const chapNum = chapMatch ? parseFlexibleNumber(chapMatch[1]) : undefined;
      if (!chapNum) continue;

      const rawTitle = titleIdx >= 0 ? (row[titleIdx] ?? '') : '';
      const targetWords = wordIdx >= 0 ? parseWordCountValue(row[wordIdx] ?? '') : undefined;

      const parts: string[] = [];
      for (let c = 0; c < table.headers.length; c++) {
        if (c === numIdx || c === titleIdx || c === wordIdx) continue;
        const val = row[c] ?? '';
        if (!val || val === '-') continue;
        parts.push(`【${table.headers[c]}】${val}`);
      }

      chapterMap.set(chapNum, {
        number: chapNum,
        volumeNumber: findVolumeForChapter(chapNum, table.contextVolumeNumber),
        title: rawTitle || `第${chapNum}话`,
        summary: parts.join('\n'),
        ...(targetWords ? { targetWords } : {}),
      });
    }
  }

  return {
    chapters: [...chapterMap.values()].sort((a, b) => a.number - b.number),
    matchedTables,
  };
}

function parseFallbackVolumesAndChapters(
  lines: string[],
  skipVolumeFallback: boolean,
  skipChapterFallback: boolean,
): { volumes: ParsedOutlineVolume[]; chapters: ParsedOutlineChapter[] } {
  const volumeMap = new Map<number, ParsedOutlineVolume>();
  const chapterMap = new Map<number, ParsedOutlineChapter>();
  const volLineRe = /^(?:#{1,4}\s*|[-*•]\s*)?第\s*([0-9一二三四五六七八九十百]+)\s*[卷巻篇部](?:[：:\s·\-—]*(.*))?$/;
  const chapLineRe = /^(?:[-*•]\s*|#{1,4}\s*)?第\s*([0-9一二三四五六七八九十百]+)\s*[话話章回](?:[：:\s·\-—]*(.*))?$/;

  let currentVolNum: number | undefined;
  let currentChapNum: number | undefined;

  for (const rawLine of lines) {
    const trimmed = stripMarkdownDecor(rawLine.trim());
    if (!trimmed || trimmed.startsWith('|')) continue;

    const vMatch = trimmed.match(volLineRe);
    if (vMatch && !/第[一二三四五六七八九十0-9]+部/.test(trimmed)) {
      const num = parseFlexibleNumber(vMatch[1]);
      if (num) {
        currentVolNum = num;
        currentChapNum = undefined;
        if (!skipVolumeFallback) {
          const title = (vMatch[2] || '').trim() || `第${num}卷`;
          if (!volumeMap.has(num)) {
            volumeMap.set(num, { number: num, title, outline: '' });
          }
        }
        continue;
      }
    }

    const cMatch = trimmed.match(chapLineRe);
    if (cMatch) {
      const num = parseFlexibleNumber(cMatch[1]);
      if (num) {
        currentChapNum = num;
        if (!skipChapterFallback) {
          const rest = (cMatch[2] || '').trim();
          const sepMatch = rest.match(/^([^：:]+)[：:]\s*(.+)$/);
          const title = sepMatch ? sepMatch[1].trim() : rest || `第${num}章`;
          const summary = sepMatch ? sepMatch[2].trim() : '';
          if (!chapterMap.has(num)) {
            chapterMap.set(num, {
              number: num,
              volumeNumber: currentVolNum,
              title,
              summary,
            });
          }
        }
        continue;
      }
    }

    if (currentChapNum !== undefined && !skipChapterFallback) {
      const ch = chapterMap.get(currentChapNum);
      if (ch && !/^#{1,4}\s/.test(rawLine.trim())) {
        ch.summary = ch.summary ? `${ch.summary}\n${trimmed}` : trimmed;
      }
    } else if (currentVolNum !== undefined && !skipVolumeFallback) {
      const vol = volumeMap.get(currentVolNum);
      if (vol && !/^#{1,4}\s/.test(rawLine.trim())) {
        vol.outline = vol.outline ? `${vol.outline}\n${trimmed}` : trimmed;
      }
    }
  }

  return {
    volumes: [...volumeMap.values()].sort((a, b) => a.number - b.number),
    chapters: [...chapterMap.values()].sort((a, b) => a.number - b.number),
  };
}

function detectLanguage(rawText: string): Lang {
  const sample = rawText.slice(0, 5000);
  const kanaMatches = sample.match(/[\u3040-\u309f\u30a0-\u30ff]/g) ?? [];
  const zhPunctOrCommon = sample.match(/[的了是在有我和不这为以于与及或等第卷话章]/g) ?? [];
  if (kanaMatches.length > 80 && kanaMatches.length > zhPunctOrCommon.length * 1.4) {
    return 'ja';
  }
  return 'zh';
}

function detectWritingMode(rawText: string, chapters: ParsedOutlineChapter[]): WritingMode {
  const webSignals = (rawText.match(/Web|Kakuyomu|连载|第\s*[0-9一二三四五六七八九十百]+\s*[话話]|话数|篇纲|分话|话纲|单话|均话|每话/gi) ?? []).length;
  const bunkoSignals = (rawText.match(/文库版|文库本|单行本/gi) ?? []).length;
  const chapSignals = (rawText.match(/第\s*[0-9一二三四五六七八九十百]+\s*章/g) ?? []).length;
  if (bunkoSignals > 0 && webSignals === 0) return 'bunko';
  if (webSignals > bunkoSignals + chapSignals) return 'web';
  if (chapters.some(c => /^第\s*[0-9一二三四五六七八九十百]+\s*[话話]/.test(c.title))) return 'web';
  return bunkoSignals > 0 ? 'bunko' : 'web';
}

function detectTotalWords(rawText: string): number | undefined {
  const candidates: number[] = [];
  const wanRe = /(?:^|[^\u4e00-\u9fa5])(全系列|全书|累计|总计|全长|总字数|目标字数)[^\n]{0,32}?(?:约)?\s*([0-9]+(?:\.[0-9]+)?)\s*万\s*字?/g;
  let m: RegExpExecArray | null;
  while ((m = wanRe.exec(rawText)) !== null) {
    const prefix = rawText.slice(Math.max(0, m.index - 4), m.index + 2);
    if (/首卷|单卷|每卷|每幕/.test(prefix)) continue;
    const val = Math.round(Number.parseFloat(m[2]) * 10000);
    if (Number.isSafeInteger(val) && val >= 1000) candidates.push(val);
  }
  const plainRe = /(?:^|[^\u4e00-\u9fa5])(全系列|全书|累计|总计|总字数|目标字数)[^\n]{0,24}?(?:约)?\s*([0-9][0-9,]{3,8})\s*字/g;
  while ((m = plainRe.exec(rawText)) !== null) {
    const prefix = rawText.slice(Math.max(0, m.index - 4), m.index + 2);
    if (/首卷|单卷|每卷|每幕/.test(prefix)) continue;
    const val = Number.parseInt(m[2].replace(/,/g, ''), 10);
    if (Number.isSafeInteger(val) && val >= 1000) candidates.push(val);
  }
  if (!candidates.length) return undefined;
  return Math.max(...candidates);
}

function detectChapterWords(rawText: string, chapters: ParsedOutlineChapter[]): number | undefined {
  const explicitMatch = rawText.match(/(?:均话|每话|单话|每章|单章)[^\d\n]{0,12}(?:约)?\s*([0-9][0-9,]{2,6})\s*字/);
  if (explicitMatch) {
    const val = Number.parseInt(explicitMatch[1].replace(/,/g, ''), 10);
    if (Number.isSafeInteger(val) && val >= 300) return val;
  }
  const list = chapters.map(c => c.targetWords).filter((n): n is number => typeof n === 'number' && n >= 300).sort((a, b) => a - b);
  if (list.length) return list[Math.floor(list.length / 2)];
  return undefined;
}

function detectSuggestedTitle(rawText: string): string | undefined {
  const counts = new Map<string, number>();
  const re = /《([^《》\n]{2,40})》/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(rawText)) !== null) {
    const title = match[1].replace(/（[仮暂定].*）$/g, '').trim();
    if (!title) continue;
    const prefix = rawText.slice(Math.max(0, match.index - 12), match.index);
    // 跳过明显的外部对比参照作品
    if (/(?:对标|参考|类似|如同|像)/.test(prefix)) continue;
    const weight = /(?:首作|新作|书名|题名|《.*》)/.test(prefix) ? 2 : 1;
    counts.set(title, (counts.get(title) ?? 0) + weight);
  }
  if (counts.size > 0) {
    return [...counts.entries()].sort((a, b) => b[1] - a[1])[0][0];
  }
  const headingMatch = rawText.match(/^#\s+(.+)$/m);
  if (headingMatch) {
    const candidate = stripMarkdownDecor(headingMatch[1]);
    if (candidate.length >= 2 && candidate.length <= 40 && !/大纲|规划|企划|排期/.test(candidate)) {
      return candidate;
    }
  }
  return undefined;
}

function extractPlanningNotes(lines: string[], extraNotes: string[]): string[] {
  const notes = [...extraNotes];
  const noteKeywords = /排期|投稿|冲刺|预算|占比|留存|红线|参赛|截稿/;
  let inBulletSection = false;
  let buffer: string[] = [];

  const flush = () => {
    const text = buffer.join('\n').trim();
    if (text && noteKeywords.test(text)) notes.push(text);
    buffer = [];
  };

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) {
      if (inBulletSection) {
        flush();
        inBulletSection = false;
      }
      continue;
    }
    if (trimmed.startsWith('|')) {
      if (inBulletSection) {
        flush();
        inBulletSection = false;
      }
      continue;
    }
    if (/^#{2,4}\s/.test(trimmed) && noteKeywords.test(trimmed)) {
      flush();
      inBulletSection = true;
      buffer.push(stripMarkdownDecor(trimmed.replace(/^#{1,4}\s*/, '')));
    } else if (inBulletSection) {
      buffer.push(stripMarkdownDecor(trimmed));
    }
  }
  flush();
  return notes;
}

export function buildGlobalOverviewForAI(
  rawText: string,
  chapterTables: Set<TableBlock>,
  lines: string[],
  maxChars = 12000,
): string {
  if (rawText.length <= maxChars && chapterTables.size === 0) return rawText.trim();

  const skipRanges = [...chapterTables].map(t => ({ start: t.startLine, end: t.endLine, count: t.rows.length }));
  const out: string[] = [];
  let i = 0;
  while (i < lines.length) {
    const range = skipRanges.find(r => i === r.start);
    if (range) {
      out.push(lines[range.start]);
      out.push(`[此处共有 ${range.count} 行逐话/逐章表格明细，已由系统确定性提取器完整解析]`);
      i = range.end + 1;
      continue;
    }
    out.push(lines[i]);
    i++;
  }
  const merged = out.join('\n').trim();
  if (merged.length <= maxChars) return merged;
  const head = merged.slice(0, Math.floor(maxChars * 0.72));
  const tail = merged.slice(-Math.floor(maxChars * 0.25));
  return `${head}\n\n[...中段大纲已精简...]\n\n${tail}`;
}

export function parseOutlineText(rawText: string): DeterministicOutlineParse {
  const normalized = rawText.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const lines = normalized.split('\n');
  const tables = extractMarkdownTables(lines);

  const volResult = parseVolumesFromTables(tables);
  const chapResult = parseChaptersFromTables(tables, volResult.volumes);

  const fallback = parseFallbackVolumesAndChapters(
    lines,
    volResult.volumes.length > 0,
    chapResult.chapters.length > 0,
  );

  const volumes = volResult.volumes.length > 0 ? volResult.volumes : fallback.volumes;
  const chapters = chapResult.chapters.length > 0 ? chapResult.chapters : fallback.chapters;

  // 回补非表格路径下的卷归属
  if (volumes.length > 0 && chapters.length > 0) {
    for (const ch of chapters) {
      if (ch.volumeNumber === undefined) {
        const ranged = volumes.find(v => v.chapterRange && ch.number >= v.chapterRange[0] && ch.number <= v.chapterRange[1]);
        ch.volumeNumber = ranged?.number ?? volumes[0].number;
      }
    }
  }

  const formatHints: string[] = [];
  if (volResult.matchedTables.size > 0) formatHints.push('Markdown 卷纲表');
  if (chapResult.matchedTables.size > 0) formatHints.push('Markdown 逐话/章明细表');
  if (volResult.matchedTables.size === 0 && fallback.volumes.length > 0) formatHints.push('标题/分段分卷');
  if (chapResult.matchedTables.size === 0 && fallback.chapters.length > 0) formatHints.push('标题/列表逐章');
  if (!formatHints.length && normalized.trim()) formatHints.push('自由散文/企划文本');

  const detectedMode = detectWritingMode(normalized, chapters);
  const detectedLang = detectLanguage(normalized);
  const detectedTotalWords = detectTotalWords(normalized);
  const detectedChapterWords = detectChapterWords(normalized, chapters);
  const suggestedTitle = detectSuggestedTitle(normalized);
  const planningNotes = extractPlanningNotes(lines, volResult.extraNotes);
  const overviewExcerpt = buildGlobalOverviewForAI(normalized, chapResult.matchedTables, lines);

  return {
    ...(suggestedTitle ? { suggestedTitle } : {}),
    detectedMode,
    detectedLang,
    ...(detectedTotalWords ? { detectedTotalWords } : {}),
    ...(detectedChapterWords ? { detectedChapterWords } : {}),
    volumes,
    chapters,
    overviewExcerpt,
    planningNotes,
    formatHints,
  };
}
