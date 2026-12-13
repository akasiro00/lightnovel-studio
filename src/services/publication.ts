import { parsePublicationMarkup } from '../utils/publication-markup';
import { strToU8, zipSync } from 'fflate';
import { orderChapters } from '../planning';
import { sha256Sync } from '../database/hash';
import type { Project } from '../types';
import type { EditionRevision } from '../v2-types';

export interface PublicationOptions {
  markup?: 'raw' | 'plain' | 'typeset';
  language: 'original' | 'ja' | 'both'; ids?: string[]; title?: string;
  author: string; description: string; tags: string; toc: boolean; indent: boolean;
}
type Translation = Pick<EditionRevision, 'chapterId' | 'projectId' | 'revision' | 'content' | 'contentHash' | 'partial'>
  & { source: Pick<EditionRevision['source'], 'documentVersionId' | 'quote'> };

export function prepareBook(project: Project, options: PublicationOptions, editions: Translation[] = [], drafts = new Set<string>()) {
  const errors: string[] = [], warnings: string[] = [];
  const lang = options.language === 'ja' || project.lang === 'ja' ? 'ja' : 'zh-CN';
  const translated = project.lang === 'zh' && options.language !== 'original';
  const latest = new Map<string, Translation>();
  for (const row of editions) {
    if (row.projectId === project.id && row.revision > (latest.get(row.chapterId)?.revision ?? 0)) latest.set(row.chapterId, row);
  }
  const selected = options.ids && new Set(options.ids);
  const chapters = orderChapters(project).filter(c => !selected || selected.has(c.id)).flatMap(c => {
    const volume = project.volumes.find(v => v.id === c.volumeId);
    const heading = c.title.trim() || `第${c.number}${project.writingMode === 'web' ? '話' : '章'}`;
    if (!c.content.trim()) { warnings.push(`${heading}：空章，已略过`); return []; }
    let text = c.content;
    if (translated) {
      const row = latest.get(c.id);
      if (drafts.has(c.id)) errors.push(`${heading}：日文编辑未保存`);
      if (!row?.content.trim()) { errors.push(`${heading}：缺少日文修订`); return []; }
      if (sha256Sync(row.content) !== row.contentHash) errors.push(`${heading}：日文修订校验失败`);
      if (row.partial || row.source.quote !== c.content) warnings.push(`${heading}：${row.partial ? '仅局部对齐，请核对全文' : '原文已变更，请复核译稿'}`);
      text = row.content;
    }
    const convert = (source: string, japanese: boolean) => {
      if (!options.markup || options.markup === 'raw') return source;
      const parsed = parsePublicationMarkup(source);
      for (const { line, column } of parsed.errors) {
        warnings.push(`${heading} · ${japanese ? '日本語' : '中文'} 第 ${line} 行第 ${column} 列：标记不完整，已保留原文`);
      }
      return options.markup === 'plain' ? parsed.plain : source;
    };
    text = convert(text, translated || lang === 'ja');
    if (options.indent && (translated || lang === 'ja')) text = text.replace(/^(?=[^\s「『])/gmu, '　');
    if (translated && options.language === 'both') text = `【中文】\n${convert(c.content, false)}\n\n【日本語】\n${text}`;
    const parsed = options.markup === 'typeset' ? parsePublicationMarkup(text) : undefined;
    return [{ heading, text, parsed, volumeId: c.volumeId, volume: volume?.title.trim() || (volume ? `第${volume.number}卷` : '') }];
  });
  if (!chapters.length) errors.push('所选范围没有可导出的正文');
  const title = options.title?.trim() || project.title.trim() || '未命名作品';
  return { ...options, title, lang, chapters, errors, warnings };
}

type Book = ReturnType<typeof prepareBook>;
const xml = (s: string) => s.replace(/[^\u0009\u000a\u000d\u0020-\ud7ff\ue000-\ufffd\u{10000}-\u{10ffff}]/gu, '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const heading = (b: Book, i: number) => [b.chapters[i].volume, b.chapters[i].heading].filter(Boolean).join(' · ');
export function renderBook(b: Book, format: 'txt' | 'md') {
  const md = format === 'md';
  const escape = (s: string) => md ? xml(s).replace(/[\\`*_{}[\]()#+!|~]/g, '\\$&').replace(/\r?\n/g, '  \n') : s;
  const lines = [(md ? '# ' : '') + escape(b.title), ...[b.author, b.description, b.tags].filter(Boolean).map(escape)];
  if (b.toc) lines.push((md ? '## ' : '') + (b.lang === 'ja' ? '目次' : '目录'),
    b.chapters.map((_, i) => (md ? '- ' : '') + escape(heading(b, i))).join('\n'));
  b.chapters.forEach((c, i) => {
    if (c.volume && c.volumeId !== b.chapters[i - 1]?.volumeId) lines.push((md ? '## ' : '') + escape(c.volume));
    lines.push((md ? '### ' : '') + escape(c.heading), escape(c.text));
  });
  return lines.join('\n\n');
}

function epubBody(chapter: Book['chapters'][number]) {
  const body = chapter.parsed ? chapter.parsed.tokens.map(token => {
    const escaped = xml(token.text);
    if (token.kind === 'ruby') return `<ruby>${escaped}<rt>${xml(token.reading)}</rt></ruby>`;
    if (token.kind === 'emphasis') return `<span style="text-emphasis: filled dot">${escaped}</span>`;
    return escaped;
  }).join('') : xml(chapter.text);
  return body.split(/\r\n?|\n/).map(s => `<p style="white-space: pre-wrap; margin: 0">${s || '<br/>'}</p>`).join('');
}

export function epub(b: Book) {
  if (b.errors.length) throw new Error(b.errors.join('；'));
  const page = (title: string, body: string) => strToU8(`<?xml version="1.0" encoding="UTF-8"?><html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" xml:lang="${b.lang}"><head><title>${xml(title)}</title></head><body>${body}</body></html>`);
  const files: Record<string, Uint8Array> = {
    'META-INF/container.xml': strToU8('<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="EPUB/package.opf" media-type="application/oebps-package+xml"/></rootfiles></container>'),
  };
  const entries = b.chapters.map((c, i) => {
    const id = `c${i + 1}`;
    const title = heading(b, i);
    files[`EPUB/${id}.xhtml`] = page(title, `<h1>${xml(title)}</h1>` + epubBody(c));
    return id;
  });
  files['EPUB/nav.xhtml'] = page(b.title, `<h1>${xml(b.title)}</h1>` + [b.author, b.description, b.tags].filter(Boolean).map(s => `<p>${xml(s)}</p>`).join('')
    + `<nav epub:type="toc"><h2>${b.lang === 'ja' ? '目次' : '目录'}</h2><ol>${entries.map((id, i) => `<li><a href="${id}.xhtml">${xml(heading(b, i))}</a></li>`).join('')}</ol></nav>`);
  files['EPUB/package.opf'] = strToU8(`<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="uid">
    <metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="uid">urn:uuid:${crypto.randomUUID()}</dc:identifier>
    <dc:title>${xml(b.title)}</dc:title><dc:language>${b.lang}</dc:language>${b.language === 'both' ? '<dc:language>ja</dc:language>' : ''}
    ${b.author ? `<dc:creator>${xml(b.author)}</dc:creator>` : ''}${b.description ? `<dc:description>${xml(b.description)}</dc:description>` : ''}
    ${b.tags.split(/[,，、]/).map(t => t.trim()).filter(Boolean).map(t => `<dc:subject>${xml(t)}</dc:subject>`).join('')}
    <meta property="dcterms:modified">${new Date().toISOString().replace(/\.\d+Z$/, 'Z')}</meta></metadata>
    <manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    ${entries.map(id => `<item id="${id}" href="${id}.xhtml" media-type="application/xhtml+xml"/>`).join('')}</manifest>
    <spine>${b.toc ? '<itemref idref="nav"/>' : ''}${entries.map(id => `<itemref idref="${id}"/>`).join('')}</spine></package>`);
  return zipSync({ mimetype: [strToU8('application/epub+zip'), { level: 0 }], ...files });
}
