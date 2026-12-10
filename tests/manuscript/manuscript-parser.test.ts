import { describe, expect, it } from 'vitest';
import {
  deleteParsedChapter,
  detectManuscriptLang,
  mergeParsedChapterWithPrevious,
  parseManuscriptFiles,
  parseManuscriptText,
  splitParsedChapter,
} from '../../src/utils/manuscript-parser';

describe('manuscript-parser', () => {
  it('parses Chinese multi-volume manuscript with preamble prologue and preserves all content', () => {
    const raw = `
在一切开始之前，少年站在雨夜的车站里，回想着三年前那场改变命运的火灾。
他握紧口袋里的怀表，决定独自走进迷雾之中。字数足够长所以这应当成为序章而不是书名。

第一卷 风起青萍
第一章 初遇白银
她站在月台尽头，银白色的长发在风中轻轻扬起。
第二章 地下遗迹
两人顺着石阶走入地下遗迹，空气中弥漫着古老魔导器的味道。

第2卷 暗流涌动
第3章 王都的钟声
钟声响起时，王都的大门缓缓打开。
`;
    const parsed = parseManuscriptText(raw);
    expect(parsed.detectedLang).toBe('zh');
    expect(parsed.volumes).toHaveLength(2);
    expect(parsed.volumes[0].title).toBe('第一卷 风起青萍');
    expect(parsed.volumes[0].chapters.map(c => c.title)).toEqual(['序章', '第一章 初遇白银', '第二章 地下遗迹']);
    expect(parsed.volumes[1].title).toBe('第2卷 暗流涌动');
    expect(parsed.volumes[1].chapters.map(c => c.title)).toEqual(['第3章 王都的钟声']);
    expect(parsed.totalChapters).toBe(4);
    expect(parsed.warnings.some(w => w.includes('序章'))).toBe(true);
  });

  it('extracts short title preamble as suggestedTitle', () => {
    const raw = `《星尘物语》

第1章 启程
晨光穿过窗户照在木桌上，少年背起了行囊。`;
    const parsed = parseManuscriptText(raw);
    expect(parsed.suggestedTitle).toBe('星尘物语');
    expect(parsed.totalChapters).toBe(1);
    expect(parsed.volumes[0].chapters[0].title).toBe('第1章 启程');
  });

  it('detects Japanese manuscripts and splits Japanese volume/chapter headings', () => {
    const raw = `第1巻 旅立ち
プロローグ
これは、まだ誰も知らない世界の始まりの物語である。雨が静かに降っていた。
第1話 銀髪の少女
駅のホームで俺は彼女と出会った。その瞳は夜空のように澄んでいた。
第2話 地下遺跡の秘密
俺たちは古い石段を降りていった。魔法陣が淡く光っている。`;
    expect(detectManuscriptLang(raw)).toBe('ja');
    const parsed = parseManuscriptText(raw);
    expect(parsed.detectedLang).toBe('ja');
    expect(parsed.volumes).toHaveLength(1);
    expect(parsed.volumes[0].title).toBe('第1巻 旅立ち');
    expect(parsed.volumes[0].chapters.map(c => c.title)).toEqual([
      'プロローグ',
      '第1話 銀髪の少女',
      '第2話 地下遺跡の秘密',
    ]);
  });

  it('supports both Markdown H1+H2 (volumes+chapters) and H1-only (chapters)', () => {
    const mdWithVolumes = `# 第一卷 觉醒
## 第1章 微光
正文第一段。
## 第2章 试炼
正文第二段。
# 第二卷 远行
## 第3章 渡海
正文第三段。`;
    const parsedVol = parseManuscriptText(mdWithVolumes);
    expect(parsedVol.volumes).toHaveLength(2);
    expect(parsedVol.volumes[0].title).toBe('第一卷 觉醒');
    expect(parsedVol.volumes[0].chapters).toHaveLength(2);
    expect(parsedVol.volumes[1].chapters).toHaveLength(1);

    const mdChaptersOnly = `# 第一章 开端
这是第一章。
# 第二章 转折
这是第二章。`;
    const parsedCh = parseManuscriptText(mdChaptersOnly);
    expect(parsedCh.volumes).toHaveLength(1);
    expect(parsedCh.volumes[0].chapters.map(c => c.title)).toEqual(['第一章 开端', '第二章 转折']);
  });

  it('does not split dialogue lines that resemble chapter headings', () => {
    const raw = `第一章 相遇
「第2章什么的现在还没有开始呢，你急什么？」她笑着把茶杯递了过来。
说完之后，房间里安静了一会儿。`;
    const parsed = parseManuscriptText(raw);
    expect(parsed.totalChapters).toBe(1);
    expect(parsed.volumes[0].chapters[0].content).toContain('「第2章什么的现在还没有开始呢');
  });

  it('handles untitled text in single-chapter and auto-split modes', () => {
    const p1 = '第一段内容，讲述少年在雨夜中行走的故事。'.repeat(10);
    const p2 = '第二段内容，描述他在酒馆中听到的传闻。'.repeat(10);
    const p3 = '第三段内容，终于遇到了神秘的旅人。'.repeat(10);
    const raw = `${p1}\n\n${p2}\n\n${p3}`;

    const single = parseManuscriptText(raw);
    expect(single.totalChapters).toBe(1);

    const split = parseManuscriptText(raw, { splitUntitledByLength: true, targetChunkChars: 300 });
    expect(split.totalChapters).toBeGreaterThanOrEqual(2);
    expect(split.totalWords).toBe(single.totalWords);
  });

  it('sorts multiple files naturally and expands multi-chapter files', () => {
    const parsed = parseManuscriptFiles([
      { name: 'ch10_决战.txt', content: '第十章正文内容。' },
      { name: 'ch2_迷雾.txt', content: '第二章正文内容。' },
      { name: 'ch1_开端.txt', content: '第一章正文内容。' },
    ]);
    expect(parsed.totalChapters).toBe(3);
    expect(parsed.volumes[0].chapters.map(c => c.title)).toEqual(['ch1_开端', 'ch2_迷雾', 'ch10_决战']);

    const expanded = parseManuscriptFiles([
      { name: 'part1.txt', content: '第1章 起\n开端正文。\n第2章 承\n承接正文。' },
      { name: 'part2.txt', content: '第3章 转\n转折正文。' },
    ]);
    expect(expanded.totalChapters).toBe(3);
    expect(expanded.volumes[0].chapters.map(c => c.title)).toEqual(['第1章 起', '第2章 承', '第3章 转']);
  });

  it('supports merge, split, and delete editing helpers while keeping word counts accurate', () => {
    const parsed = parseManuscriptText('第1章 甲\n第一段\n第2章 乙\n第二段');
    expect(parsed.totalChapters).toBe(2);

    const ch2 = parsed.volumes[0].chapters[1];
    const merged = mergeParsedChapterWithPrevious(parsed, parsed.volumes[0].id, ch2.id);
    expect(merged.totalChapters).toBe(1);
    expect(merged.volumes[0].chapters[0].content).toContain('第2章 乙');
    expect(merged.volumes[0].chapters[0].content).toContain('第二段');

    const ch1 = merged.volumes[0].chapters[0];
    const splitPos = ch1.content.indexOf('第2章 乙');
    const splitBack = splitParsedChapter(merged, merged.volumes[0].id, ch1.id, splitPos, '第2章 乙（拆分）');
    expect(splitBack.totalChapters).toBe(2);
    expect(splitBack.volumes[0].chapters[1].title).toBe('第2章 乙（拆分）');

    const afterDelete = deleteParsedChapter(splitBack, splitBack.volumes[0].id, splitBack.volumes[0].chapters[1].id);
    expect(afterDelete.totalChapters).toBe(1);
    // Cannot delete the last remaining chapter
    const stillOne = deleteParsedChapter(afterDelete, afterDelete.volumes[0].id, afterDelete.volumes[0].chapters[0].id);
    expect(stillOne.totalChapters).toBe(1);
  });
});
