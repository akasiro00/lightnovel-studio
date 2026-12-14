import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { countWords } from '../../src/database/hash';
import { gen } from '../../src/llm';
import { newChapter, newProject, newVolume } from '../../src/storage';
import { buildNextEpisodeOutlinesPrompt, generateNextEpisodeOutlines, generateStoryOutline, generateVolumeOutline } from '../../src/generation';
import { bookProgress, bookScale, createManuscriptCounter, lengthDirective, parseLengthInput, rollingPaceProjection } from '../../src/utils/writing-mode';
import { requestIdeas } from '../../src/components/IdeaPicker';

vi.mock('../../src/llm', () => ({ gen: vi.fn() }));
const mockModel = vi.mocked(gen);
beforeEach(() => mockModel.mockReset());

function serial(words = 60000, lang: 'zh' | 'ja' = 'zh') {
  const arc = { ...newVolume(1, 5), outline: '雨中的列车' };
  const book = newProject();
  return { ...book, lang, writingMode: 'web' as const, targetLength: '80000', summary: '搭上最后一班车的人会忘记昨天。',
    storyOutline: '车票之谜', volumes: [arc], world: { ...book.world, overview: '水上城', constraints: '车站没有钟' },
    chapters: [{ ...newChapter(1, arc.id), summary: '捡到车票', content: '星'.repeat(words), wordCount: 13456 }] };
}

describe('R06 目标字数', () => {
  it.each(['', ' ', '-500', '299', '300.1', '1e3', '0x500', '9007199254740992'])('拒绝输入 %j', raw => {
    expect(parseLengthInput(raw)).toBeUndefined();
  });
  it.each([[300, '短篇'], [29999, '短篇'], [30000, '中篇'], [99999, '中篇'], [100000, '长篇'], [499999, '长篇'], [500000, '超长篇']] as const)('跨档 %i', (n, name) => {
    const book = { ...serial(0), targetLength: String(n) };
    expect(parseLengthInput(book.targetLength)).toBe(n);
    expect(bookScale(book).preset.name).toBe(name);
    expect(lengthDirective(book)).toContain(`${name}，全书约 ${n} 字`);
  });
  it('旧稿缺值可调整，发送时不能把非法值回退成旧稿', async () => {
    const book = { ...serial(0), targetLength: '' };
    expect(bookScale(book)).toMatchObject({ words: 100000, fallback: true });
    expect(book.targetLength).toBe('');
    await expect(requestIdeas({ ...book, targetLength: '299' }, 'summary')).rejects.toThrow(/字数/);
    expect(mockModel).not.toHaveBeenCalled();
  });
});

describe('R06 动态节奏', () => {
  it('只数本书当前非空白正文，区分草稿与完稿，改变目标即重算', () => {
    const book = serial(59998);
    const chapters = [...book.chapters, { ...newChapter(2), content: ' 月　🌙\n', status: 'complete' as const }];
    const draft = { ...book, chapters };
    expect(bookProgress(draft)).toMatchObject({ target: 80000, written: 60000, completed: 2, remaining: 20000, remainingUnits: 8, percent: 75, band: 'payoff', advice: expect.stringContaining('回收') });
    expect(bookProgress({ ...draft, targetLength: '160000' })).toMatchObject({ percent: 37.5, remainingUnits: 40, band: 'middle' });
    expect(bookProgress({ ...draft, lang: 'ja' })).toMatchObject({ remainingUnits: 7 });
    expect(chapters[0].wordCount).toBe(13456);
  });
  it.each([[19999, 'opening'], [20000, 'middle'], [59999, 'middle'], [60000, 'payoff'], [79999, 'payoff'], [80000, 'reached'], [81000, 'reached']] as const)('已写 %i 字', (written, band) => {
    const p = bookProgress(serial(written));
    expect(p.band).toBe(band);
    expect(p.remaining).toBe(Math.max(0, 80000 - written));
    expect(p.excess).toBe(Math.max(0, written - 80000));
    expect(p.reason).toBeTruthy();
    expect(p.advice).not.toContain('逾期');
  });
  it('500 章只重计改变的一章，状态切换不重数正文', () => {
    const measure = vi.fn(countWords);
    const count = createManuscriptCounter(measure);
    const chapters = Array.from({ length: 500 }, (_, i) => ({ ...newChapter(i + 1), content: '雨'.repeat(600) }));
    expect(count(chapters).written).toBe(300000);
    const updated = chapters.slice();
    updated[42] = { ...updated[42], content: '新　🌙' };
    expect(count(updated).written).toBe(299402);
    expect(count(updated.map((c, i) => i === 42 ? { ...c, status: 'complete' } : c)).completed).toBe(2);
    expect(measure).toHaveBeenCalledTimes(501);
  });
});

for (const lang of ['zh', 'ja'] as const) {
  it.each(['20000', '800000'])(`同一概念 ${lang} %s 发散、主线、篇纲、首批、续排实际发送一致`, async targetLength => {
    const book = { ...serial(0, lang), targetLength, chapters: [], subversionOps: ['误会不靠故意隐瞒制造'] };
    const arc = book.volumes[0];
    mockModel.mockResolvedValueOnce('["山","海","风"]').mockResolvedValueOnce('主线')
      .mockResolvedValueOnce('{"title":"篇名","outline":"旅途"}')
      .mockResolvedValueOnce('[{"number":1,"title":"首话","summary":"相遇"}]')
      .mockResolvedValueOnce('[{"number":2,"title":"续话","summary":"迟到"}]');
    await requestIdeas(book, 'summary');
    await generateStoryOutline(book);
    await generateVolumeOutline(book, arc);
    await generateNextEpisodeOutlines(book, arc, 1);
    const next = { ...book, chapters: serial(0).chapters.map(c => ({ ...c, volumeId: arc.id })) };
    await generateNextEpisodeOutlines(next, arc, 1);
    expect(mockModel).toHaveBeenCalledTimes(5);
    const prompts = mockModel.mock.calls.map(([prompt]) => prompt);
    expect(prompts[0]).toContain(book.summary);
    expect(prompts[0]).toMatch(/冲突规模.*阶段.*回收|対立の規模.*段階.*回収/);
    for (const prompt of prompts) {
      expect(prompt).toContain(lengthDirective(book));
      expect(prompt).toContain('误会不靠故意隐瞒制造');
      expect(prompt).toContain(lang === 'ja' ? '差別化方針' : '反套路方向');
      expect(prompt).toContain(lang === 'ja' ? '全体を完結させない' : '不得完结全书');
      expect(prompt).toContain(lang === 'ja' ? bookScale(book).preset.ja : bookScale(book).preset.name);
    }
  });
  it(`续排 ${lang} 只投影进度区间、约剩话数和规模，保留世界规则和前 12 项顺序`, () => {
    const book = serial(60001, lang);
    const arc = book.volumes[0];
    const threads = Array.from({ length: 13 }, (_, i) => ({ title: `线索[${12 - i}]`, description: '失物' }));
    const build = (p = book) => buildNextEpisodeOutlinesPrompt(p, arc, 12, threads).prompt;
    const prompt = build();
    expect(prompt).toContain(book.world.overview);
    expect(prompt).toContain(book.world.constraints);
    expect(prompt.match(/线索\[\d+\]/g)).toEqual(threads.slice(0, 12).map(t => t.title));
    expect(prompt).not.toMatch(/星星|13456|60001|19999/);
    expect(prompt).toContain(lang === 'ja' ? '残り約7話' : '约剩 8 话');
    const edit = (n: number) => ({ ...book, chapters: [{ ...book.chapters[0], content: '夜'.repeat(n), wordCount: n }] });
    expect(build(edit(60002))).toBe(prompt);
    expect(rollingPaceProjection(edit(60002))).toEqual(rollingPaceProjection(book));
    expect(build(edit(62500))).not.toBe(prompt);
    expect(build({ ...book, targetLength: '160000' })).not.toBe(prompt);
    const near = buildNextEpisodeOutlinesPrompt(edit(81000), arc, 12);
    expect(near.requested).toHaveLength(12);
    expect(near.prompt).toContain(lang === 'ja' ? '全体を完結させない' : '不得完结全书');
  });
}

it('接近目标只展示已确认线索和可选小批量，达到目标并列三种操作', async () => {
  const { default: BookProgress } = await import('../../src/components/BookProgress');
  const action = vi.fn();
  function display(project: ReturnType<typeof serial>) {
    return renderToStaticMarkup(createElement(BookProgress, { project, openThreads: [{ title: '遗落的钥匙' }],
      onChooseBatch: action, onContinue: action, onAdjustTarget: action, onPlanEnding: action }));
  }
  const book = serial();
  const html = display(book);
  for (const text of ['75%', '60,000', '完稿', '约剩 8 话', '遗落的钥匙', '3 话']) expect(html).toContain(text);
  const changed = display({ ...book, targetLength: '160000' });
  expect(changed).toContain('37.5%');
  expect(changed).not.toContain('遗落的钥匙');
  const reached = display(serial(81000));
  for (const text of ['超出 1,000 字', '继续连载', '调整目标', '规划收束']) expect(reached).toContain(text);
  expect(action).not.toHaveBeenCalled();
});

it('作者解锁后允许规划，仍不要求完结', async () => {
  const book = { ...serial(82000), webSerial: { finaleUnlocked: true, rollingCount: 7 } };
  mockModel.mockResolvedValueOnce('{"title":"重逢","outline":"旅途"}');
  await generateVolumeOutline(book, book.volumes[0]);
  expect(mockModel.mock.calls[0][0]).not.toContain('请在本篇收束全书');
  expect(lengthDirective(book)).toContain('允许规划结局');
  expect(bookProgress(book).suggestedBatch).toBeUndefined();
});
