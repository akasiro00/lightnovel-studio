import { describe, expect, it } from 'vitest';
import { newChapter, newProject, newVolume } from '../../src/storage';
import { bookScale, lengthDirective } from '../../src/utils/writing-mode';
import { deriveNextStep, workshopAction, isBackgroundView } from '../../src/utils/workshop-guide';
import { nextAction } from '../../src/services/book-health';
import { buildNextEpisodeOutlinesPrompt, buildWebStoryOutlinePrompt, buildWebVolumeOutlinePrompt } from '../../src/generation';

function serial(count = 5) {
  const arc = { ...newVolume(1, 5), outline: '进入遗迹' };
  return { ...newProject(), writingMode: 'web' as const, summary: '寻宝', storyOutline: '冒险', volumes: [arc],
    chapters: Array.from({ length: count }, (_, i) => ({ ...newChapter(i + 1, arc.id), summary: '发现线索', content: '正文' })) };
}

describe.each(['zh', 'ja'] as const)('写作台连载接力 %s', lang => {
  const fixture = (n = 5) => {
    const project = { ...serial(n), lang };
    const chapterId = project.chapters[4].id;
    project.chapters[4].status = 'complete';
    return { project, chapterId };
  };
  it('先打开紧邻下一话，空话的待审正文优先，跨作品不阻塞', () => {
    const input = fixture(10);
    const next = input.project.chapters[5];
    expect(deriveNextStep(input)).toMatchObject({ kind: 'open', chapter: { id: next.id } });
    next.content = '';
    const candidate = { projectId: input.project.id, targetId: next.id, taskType: 'chapter_draft' };
    expect(deriveNextStep({ ...input, pending: [candidate] }).kind).toBe('review');
    expect(deriveNextStep({ ...input, pending: [{ ...candidate, projectId: 'other' }] }).kind).toBe('open');
  });
  it('未保存、同篇待审、跳写、缺纲与编号异常不会直接续排', () => {
    const input = fixture();
    const { project } = input;
    const pending = [{ projectId: project.id, targetId: project.volumes[0].id, taskType: 'web_episode_outlines' }];
    expect(deriveNextStep({ ...input, pending, saveStatus: 'error' }).kind).toBe('retry');
    expect(deriveNextStep({ ...input, saveStatus: 'dirty' }).kind).toBe('wait');
    expect(deriveNextStep({ ...input, pending }).kind).toBe('review');
    expect(deriveNextStep({ ...input, pending: [{ ...pending[0], targetId: 'other' }] }).kind).toBe('roll');
    project.chapters[1].content = ' ';
    expect(deriveNextStep(input)).toMatchObject({ kind: 'open', chapter: { number: 2 } });
    project.chapters[1].summary = '';
    expect(deriveNextStep(input)).toMatchObject({ kind: 'repair', step: 'plot' });
    project.chapters[1].number = 4;
    expect(deriveNextStep(input).kind).toBe('invalid');
    expect(workshopAction(project).kind).toBe('repair');
  });
  it('历史正文可以提前规划，不修改完稿状态，空白和文库不接力', () => {
    const input = fixture();
    const chapter = input.project.chapters[4];
    delete chapter.status;
    expect(deriveNextStep(input)).toMatchObject({ kind: 'roll', early: true, start: 6, end: 10 });
    expect(chapter.status).toBeUndefined();
    expect(deriveNextStep({ ...input, project: { ...input.project, writingMode: 'bunko' } }).kind).toBe('none');
    chapter.status = 'complete';
    chapter.content = '　\n';
    expect(deriveNextStep(input).kind).toBe('none');
  });
  it.each([[5, 30, 20], [5, 1, 1], [499, 5, 1]])('已写 %i 话，配置 %i，本次 %i', (n, rollingCount, count) => {
    const { project } = fixture(n);
    const last = project.chapters[n - 1];
    last.status = 'complete';
    const book = { ...project, webSerial: { rollingCount } };
    expect(deriveNextStep({ project: book, chapterId: last.id })).toMatchObject({ kind: 'roll', start: n + 1, end: n + count, count, early: false });
    expect(book.webSerial.rollingCount).toBe(rollingCount);
  });
  it('满篇引导换篇，已有下一篇则跨篇续排，保持全书编号', () => {
    const { project } = fixture(500);
    const chapterId = project.chapters[499].id;
    expect(deriveNextStep({ project, chapterId })).toMatchObject({ kind: 'repair', step: 'volumes' });
    project.volumes.push({ ...newVolume(2), outline: '次の冒険' });
    expect(deriveNextStep({ project, chapterId })).toMatchObject({ kind: 'roll', start: 501, end: 505, volume: { number: 2 } });
  });
});

describe('篇幅与连载引导', () => {
  it('按自定义字数推断篇幅，按语言和单话目标换算', () => {
    const p = serial();
    expect(['20000', '30000', '100000', '500000'].map(targetLength => bookScale({ ...p, targetLength }).preset.name))
      .toEqual(['短篇', '中篇', '长篇', '超长篇']);
    expect(bookScale({ ...p, targetLength: '120000', lang: 'ja' }).units).toBe(40);
    expect(bookScale({ ...p, targetLength: '120000', webSerial: { episodeTargetLength: 4000 } }).units).toBe(30);
    expect(bookScale({ ...p, targetLength: '' }).words).toBe(100000);
  });
  it('篇幅节奏进入主线、篇纲及下一批，达到目标不自动完结', () => {
    const p = { ...serial(), targetLength: '12500', subversionOps: ['不靠隐瞒制造误会'] };
    for (const prompt of [buildWebStoryOutlinePrompt(p), buildWebVolumeOutlinePrompt(p, p.volumes[0]), buildNextEpisodeOutlinesPrompt(p, p.volumes[0], 5).prompt]) {
      expect(prompt).toContain('12500');
      expect(prompt).toContain('短篇');
      expect(prompt).toContain('不靠隐瞒制造误会');
      expect(prompt).toContain('单一');
    }
    expect(lengthDirective({ ...p, lang: 'ja' })).toContain('短編');
    expect(workshopAction(p)).toMatchObject({ kind: 'roll', start: 6, end: 10 });
  });
  it('写完一批后连续推荐续排，已有空话则先写正文', () => {
    expect(workshopAction(serial(0))).toMatchObject({ kind: 'roll', start: 1, end: 5 });
    const p = serial();
    expect(nextAction(p).view).toBe('workshop');
    expect(workshopAction(serial(10))).toMatchObject({ kind: 'roll', start: 11, end: 15 });
    p.chapters[3].content = '';
    expect(workshopAction(p)).toMatchObject({ kind: 'draft', chapter: { number: 4 } });
    p.chapters[3].summary = '';
    expect(workshopAction(p)).toMatchObject({ kind: 'repair', step: 'plot' });
  });
  it('健康、引导与写作台定位同篇候选，其他篇不阻断，临时数量不改变默认值', () => {
    const p = { ...serial(), webSerial: { rollingCount: 30 } };
    const candidate = { id: 'plan', projectId: p.id, targetId: p.volumes[0].id, taskType: 'web_episode_outlines' };
    const other = { ...candidate, targetId: 'other', id: 'other' };
    const pending = [other, candidate];
    expect(workshopAction(p, pending)).toMatchObject({ kind: 'review', candidateId: 'plan' });
    expect(nextAction(p, pending)).toMatchObject({ view: 'candidates', candidateId: 'plan' });
    expect(deriveNextStep({ project: p, chapterId: p.chapters[4].id, pending })).toMatchObject({ kind: 'review', candidateId: 'plan' });
    expect(workshopAction(p, [other], 2)).toMatchObject({ kind: 'roll', start: 6, end: 7 });
    expect(nextAction(p, [other])).toMatchObject({ volumeId: p.volumes[0].id });
    expect(p.webSerial.rollingCount).toBe(30);
    expect(nextAction(serial(500)).view).toBe('volumes');
  });
  it('最后一篇追加，优先复核，限制每篇上限；文库不续排', () => {
    const p = serial();
    const arc = { ...newVolume(2), outline: '新目的地' };
    expect(workshopAction({ ...p, volumes: [...p.volumes, arc], webSerial: { rollingCount: 3 } })).toMatchObject({ kind: 'roll', volume: arc, start: 6, end: 8 });
    expect(workshopAction({ ...p, writingMode: 'bunko' }).kind).toBe('done');
    p.volumes[0].outlineStale = true;
    expect(workshopAction(p)).toMatchObject({ kind: 'repair', step: 'volumes' });
    expect(workshopAction(serial(499))).toMatchObject({ kind: 'roll', count: 1 });
    expect(workshopAction(serial(500))).toMatchObject({ kind: 'repair', step: 'volumes' });
  });
  it('只允许资料笔记和作品导出在后台任务期间交互', () => {
    expect(isBackgroundView('reference')).toBe(true);
    expect(isBackgroundView('publish')).toBe(true);
    expect(isBackgroundView('write')).toBe(false);
    expect(isBackgroundView('settings')).toBe(false);
    expect(isBackgroundView('candidates')).toBe(false);
  });
});
