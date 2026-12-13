import { expect, it } from 'vitest';
import { strFromU8, unzipSync } from 'fflate';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { makeProject } from '../database/fixtures';
import { anchorFor, version } from '../memory/fixtures';
import { sha256Sync } from '../../src/database/hash';
import { parsePublicationMarkup } from '../../src/utils/publication-markup';
import { prepareBook, renderBook, epub, type PublicationOptions } from '../../src/services/publication';
import PublicationPreview from '../../src/components/PublicationPreview';

const options: PublicationOptions = { language: 'original', author: '', description: '', tags: '', toc: false, indent: false };
const body = '「｜星空《ほしぞら》」\r\n\r\n《《光&雨》》<script>🌙</script>\n｜未閉《み';
const plain = '「星空」\r\n\r\n光&雨<script>🌙</script>\n｜未閉《み';
const firstPage = (book: ReturnType<typeof prepareBook>) => strFromU8(unzipSync(epub(book))['EPUB/c1.xhtml']);

it('F03 同一分词用于横竖排，HTML 为字面量，错误对应 UTF-16 原文偏移与可读行列', () => {
  const parsed = parsePublicationMarkup(body);
  expect(parsed.plain).toBe(plain);
  expect(parsed.errors).toEqual([{ offset: body.indexOf('｜未'), line: 4, column: 1 }]);
  expect(parsePublicationMarkup('🌙《《未闭\n｜字《じ》').errors).toEqual([{ offset: 2, line: 1, column: 2 }]);
  for (const vertical of [false, true]) {
    const html = renderToStaticMarkup(createElement(PublicationPreview, { parsed, vertical }));
    expect(html).toContain(vertical ? 'vertical-rl' : 'horizontal-tb');
    expect(html).toContain('<ruby>星空<rt>ほしぞら</rt></ruby>');
    expect(html).toContain('text-emphasis');
    expect(html).toContain('&lt;script&gt;');
    expect(html).toContain('｜未閉《み');
  }
});

it.each(['｜字《', '《《点》', '｜《かな》', '｜字《》', '《《》》', '｜字《よ\nみ》'])('F03 错标保留 %s', text => {
  const parsed = parsePublicationMarkup(text);
  expect(parsed.plain).toBe(text);
  expect(parsed.errors[0].offset).toBe(0);
});

it('R09 默认 TXT、Markdown 和 EPUB 保持原标记，取消预览和导出不改变双语原稿、哈希及来源', async () => {
  const p = makeProject(3);
  const c = p.chapters[0];
  c.content = '中文《《原稿》》';
  p.chapters[1].content = ' ';
  const v = await version(c.content, p.id, c.id);
  const source = await anchorFor(v, c.content);
  const ja = { projectId: p.id, chapterId: c.id, revision: 1, content: body, contentHash: sha256Sync(body), partial: false, source };
  const before = sha256Sync(JSON.stringify({ p, v, ja }));
  const opts: PublicationOptions = { ...options, language: 'both', ids: [c.id, p.chapters[1].id] };
  const old = prepareBook(p, opts, [ja]);
  const expected = `星轨\n\n第一卷\n\n第1章\n\n【中文】\n${c.content}\n\n【日本語】\n${body}`;
  expect(renderBook(old, 'txt')).toBe(expected);
  expect(renderBook(old, 'md')).toBe('# 星轨\n\n## 第一卷\n\n### 第1章\n\n【中文】  \n中文《《原稿》》  \n  \n【日本語】  \n「｜星空《ほしぞら》」  \n  \n《《光&amp;雨》》&lt;script&gt;🌙&lt;/script&gt;  \n｜未閉《み');
  expect(firstPage(old)).toContain('「｜星空《ほしぞら》」');
  expect(old.warnings).toHaveLength(1);
  const text = prepareBook(p, { ...opts, markup: 'plain' }, [ja]);
  expect(renderBook(text, 'txt')).toBe(expected.replace(body, plain).replace('《《原稿》》', '原稿'));
  expect(renderBook(text, 'md')).not.toContain('ほしぞら');
  expect(firstPage(text)).toContain('「星空」');
  expect(text.warnings.join()).toMatch(/日本語.*4.*1/);
  const formatted = prepareBook(p, { ...opts, markup: 'typeset' }, [ja]);
  expect(formatted.chapters).toHaveLength(1);
  expect(sha256Sync(JSON.stringify({ p, v, ja }))).toBe(before);
  const page = firstPage(formatted);
  expect(page).toContain('<ruby>星空<rt>ほしぞら</rt></ruby>');
  expect(page).toContain('text-emphasis');
  expect(page).toContain('光&amp;雨');
  expect(page).toContain('&lt;script&gt;🌙&lt;/script&gt;');
  expect(page).toContain('<br/>');
  expect(page).toContain('｜未閉《み');
  expect(sha256Sync(JSON.stringify({ p, v, ja }))).toBe(before);
  expect(sha256Sync(v.content.slice(source.startOffset, source.endOffset))).toBe(source.quoteHash);
});
