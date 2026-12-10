import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../src/llm', () => ({
  gen: vi.fn(),
  genWithMeta: vi.fn(),
  clearGenerationResults: vi.fn(),
  consumeGenerationResults: vi.fn(() => ({ modelInfo: { provider: 'custom', model: 'mock-model' }, usage: { inputTokens: 100, outputTokens: 50 } })),
}));

import { gen, genWithMeta } from '../../src/llm';
import { db } from '../../src/database/db';
import { candidateService } from '../../src/services/candidate-service';
import { parseManuscriptText } from '../../src/utils/manuscript-parser';
import { importManuscriptAsNewProject } from '../../src/services/manuscript-import-service';
import {
  ReverseAnalysisError,
  analyzeProjectManuscript,
  buildChapterAnalysisBatches,
  mergeReverseAnalysisIntoProject,
} from '../../src/services/manuscript-analysis-service';
import { generateVolumeChapterOutlines, generateVolumeOutline } from '../../src/generation';
import { newCharacter } from '../../src/storage';

const metaResult = (obj: unknown) => ({
  text: JSON.stringify(obj),
  model: 'mock-model',
  provider: 'custom' as const,
  durationMs: 10,
});

describe('manuscript-analysis-service', () => {
  beforeEach(async () => {
    await db.delete();
    await db.open();
    vi.mocked(gen).mockReset();
    vi.mocked(genWithMeta).mockReset();
  });

  it('batches chapters cleanly and samples overly long single chapters with warnings', async () => {
    const longBody = '长篇正文内容段落。'.repeat(1200);
    const parsed = parseManuscriptText(`
第1章 短章一
这是第一章的简短正文。
第2章 短章二
这是第二章的简短正文。
第3章 超长章
${longBody}
`);
    const { project } = await importManuscriptAsNewProject(parsed, { title: '分批测试', lang: 'zh' });
    const { batches, warnings } = buildChapterAnalysisBatches(project, 6000, 2);

    expect(batches).toHaveLength(2);
    expect(batches[0].chapters.map(c => c.chapterNumber)).toEqual([1, 2]);
    expect(batches[1].chapters.map(c => c.chapterNumber)).toEqual([3]);
    expect(batches[1].chapters[0].truncated).toBe(true);
    expect(warnings.some(w => w.includes('第3章'))).toBe(true);
  });

  it('merges reverse analysis respecting merge_missing and overwrite_analyzed while preserving chapters and existing character ids', async () => {
    const parsed = parseManuscriptText('第1章 初遇\n不可改写的原稿正文。');
    const { project } = await importManuscriptAsNewProject(parsed, { title: '新建作品', lang: 'zh' });
    const existingHero = { ...newCharacter(), id: 'char-hero', name: '林夜', role: '主角' as const, motivation: '手写动机' };
    const withManual = {
      ...project,
      storyOutline: '手写总纲',
      characters: [existingHero],
    };

    const synth = {
      titleSuggestion: '星夜巡礼',
      genre: '异世界奇幻',
      summary: '少年在星夜列车上的冒险。',
      theme: '羁绊与选择',
      storyOutline: 'AI 生成的新总纲',
      foreshadowing: '怀表之谜',
      volumeOutlines: [{ volumeNumber: 1, title: '第一卷 星夜启程', outline: '第一卷卷纲' }],
      chapterSummaries: [{ chapterNumber: 1, summary: '林夜在车站遇到银发少女。' }],
      world: { overview: '魔导列车贯穿的幻想世界', era: '魔导蒸汽纪元' },
      characters: [
        { name: '林夜', role: '主角' as const, motivation: 'AI 动机', speech: '我（冷静简短）' },
        { name: '艾莉丝', role: '女主' as const, hairColor: '银白', motivation: '寻找失落记忆' },
      ],
    };

    const mergedMissing = mergeReverseAnalysisIntoProject(withManual, synth, 'merge_missing');
    expect(mergedMissing.storyOutline).toBe('手写总纲');
    expect(mergedMissing.summary).toBe('少年在星夜列车上的冒险。');
    expect(mergedMissing.characters).toHaveLength(2);
    expect(mergedMissing.characters[0].id).toBe('char-hero');
    expect(mergedMissing.characters[0].motivation).toBe('手写动机');
    expect(mergedMissing.characters[0].speech).toBe('我（冷静简短）');
    expect(mergedMissing.chapters[0].content).toBe('不可改写的原稿正文。');
    expect(mergedMissing.chapters[0].summary).toBe('林夜在车站遇到银发少女。');

    const overwritten = mergeReverseAnalysisIntoProject(withManual, synth, 'overwrite_analyzed');
    expect(overwritten.storyOutline).toBe('AI 生成的新总纲');
    expect(overwritten.characters[0].id).toBe('char-hero');
    expect(overwritten.characters[0].motivation).toBe('AI 动机');
    expect(overwritten.chapters[0].content).toBe('不可改写的原稿正文。');
  });

  it('runs end-to-end Map-Reduce analysis, persists AICandidate, and applies cleanly via candidateService.accept', async () => {
    const parsed = parseManuscriptText(`
第1卷 迷雾启程
第1章 雨夜月台
少年林夜在雨夜月台遇见了银发少女艾莉丝，她手里拿着一枚刻有星纹的怀表。
第2章 禁忌列车
两人登上只有魔导士才能看见的夜间列车，列车长警告他们不要进入第七车厢。
`);
    const { project } = await importManuscriptAsNewProject(parsed, { title: '新建作品', lang: 'zh' });
    const originalVersionId = project.chapters[0].currentVersionId;

    vi.mocked(genWithMeta)
      // Phase 1: Batch extract
      .mockResolvedValueOnce(metaResult({
        chapters: [
          {
            chapterNumber: 1,
            summary: '林夜在雨夜月台邂逅持星纹怀表的银发少女艾莉丝。',
            characters: [{ name: '林夜', role: '主角', traits: '冷静', speech: '我' }],
            worldClues: ['存在只有特定人能看见的魔导设施'],
            foreshadowing: ['星纹怀表的来历'],
          },
          {
            chapterNumber: 2,
            summary: '两人登上夜间魔导列车，获知第七车厢为禁区。',
            characters: [{ name: '艾莉丝', role: '女主', appearance: '银发', relations: [{ name: '林夜', type: '同伴', feeling: '试探信任' }] }],
            worldClues: ['魔导士乘坐夜间列车穿行边界'],
            foreshadowing: ['第七车厢隐藏着什么'],
          },
        ],
      }))
      // Phase 2a: Story synthesis
      .mockResolvedValueOnce(metaResult({
        titleSuggestion: '夜间魔导列车',
        genre: '异世界奇幻',
        summary: '少年与银发少女登上禁忌夜间列车，解开星纹怀表秘密的故事。',
        theme: '真相与约定',
        emotionCurve: '悬疑铺垫 → 结伴前行',
        storyOutline: '1. 已写剧情脉络（截至第2章）...\n2. 当前冲突...\n3. 后续发展...',
        foreshadowing: '伏线1：星纹怀表\n伏线2：第七车厢禁区',
        volumeOutlines: [{ volumeNumber: 1, title: '迷雾启程', outline: '登上列车并发现第七车厢秘密。' }],
      }))
      // Phase 2b: World synthesis
      .mockResolvedValueOnce(metaResult({
        overview: '存在魔导暗面列车的近现代奇幻世界',
        era: '魔导近现代',
        geography: '雨夜车站、夜间列车',
        organizations: '列车乘务团',
        magicSystem: '星纹魔导器驱动体系',
        constraints: '普通人无法看见魔导列车',
        notes: '',
      }))
      // Phase 2c: Characters synthesis
      .mockResolvedValueOnce(metaResult({
        characters: [
          { name: '林夜', role: '主角', personalityKeywords: '冷静、敏锐', motivation: '追寻真相' },
          { name: '艾莉丝', role: '女主', hairColor: '银白', motivation: '归还怀表' },
        ],
      }));

    const result = await analyzeProjectManuscript(project, {
      mergeMode: 'merge_missing',
      maxChaptersPerBatch: 5,
    });

    expect(result.analyzedChapterCount).toBe(2);
    expect(result.extractedCharacterCount).toBe(2);
    expect(result.candidateId).toBeTruthy();

    const accepted = await candidateService.accept(result.candidateId);
    expect(accepted.status).toBe('accepted');

    const storedProject = await db.projects.get(project.id);
    expect(storedProject?.title).toBe('夜间魔导列车');
    expect(storedProject?.planning.storyOutline).toContain('已写剧情脉络');
    expect(storedProject?.world.magicSystem).toContain('星纹魔导器');

    const storedChapters = await db.chapters.where('projectId').equals(project.id).toArray();
    expect(storedChapters.find(c => c.viewNumber === 1)?.currentVersionId).toBe(originalVersionId);
    expect(storedChapters.find(c => c.viewNumber === 1)?.summary).toContain('林夜');
  });

  it('preserves partial candidate when interrupted mid-analysis', async () => {
    const parsed = parseManuscriptText('第1章 一\n内容一。\n第2章 二\n内容二。');
    const { project } = await importManuscriptAsNewProject(parsed, { title: '中断测试', lang: 'zh' });

    vi.mocked(genWithMeta)
      .mockResolvedValueOnce(metaResult({
        chapters: [{ chapterNumber: 1, summary: '第一章已完成摘要。', characters: [], worldClues: [], foreshadowing: [] }],
      }))
      .mockRejectedValueOnce(new DOMException('生成已停止', 'AbortError'));

    let captured: unknown;
    try {
      await analyzeProjectManuscript(project, { maxChaptersPerBatch: 1 });
    } catch (err) {
      captured = err;
    }
    expect(captured).toBeInstanceOf(ReverseAnalysisError);
    const partialId = (captured as ReverseAnalysisError).partialCandidateId;
    expect(partialId).toBeTruthy();

    const candidate = await candidateService.get(partialId!);
    expect(candidate?.status).toBe('pending');
    const snap = (candidate?.payload as { project: typeof project }).project;
    expect(snap.chapters[0].summary).toBe('第一章已完成摘要。');
  });

  it('injects written progress context into outline generators only when written chapters exist', async () => {
    const parsed = parseManuscriptText('第1卷 第一卷\n第1章 第一夜\n少年握紧剑柄走向城门。');
    const { project } = await importManuscriptAsNewProject(parsed, { title: '续写衔接', lang: 'zh' });
    const withOutlines = {
      ...project,
      storyOutline: '总纲内容',
      volumes: [{ ...project.volumes[0], outline: '第一卷卷纲', targetChapterCount: 3 }],
    };

    vi.mocked(gen).mockResolvedValue(JSON.stringify({ title: '第二卷', outline: '后续卷纲' }));
    await generateVolumeOutline(withOutlines, withOutlines.volumes[0]);
    const volPrompt = vi.mocked(gen).mock.calls[0][0];
    expect(volPrompt).toContain('已写正文正典进度');
    expect(volPrompt).toContain('少年握紧剑柄走向城门');

    vi.mocked(gen).mockReset();
    vi.mocked(gen).mockResolvedValue(JSON.stringify([
      { number: 2, title: '第二夜', summary: '承接第一夜进入王城。' },
      { number: 3, title: '第三夜', summary: '调查城内异变。' },
    ]));
    await generateVolumeChapterOutlines(withOutlines, withOutlines.volumes[0], undefined, [
      { number: 1, title: '第一夜', summary: '开局探索。' },
    ]);
    const chPrompt = vi.mocked(gen).mock.calls[0][0];
    expect(chPrompt).toContain('已写正文正典进度');

    // When no chapters have written content, prompt stays clean without written progress block
    vi.mocked(gen).mockReset();
    const blankProject = {
      ...withOutlines,
      chapters: withOutlines.chapters.map(c => ({ ...c, content: '', wordCount: 0 })),
    };
    vi.mocked(gen).mockResolvedValue(JSON.stringify({ title: '第一卷', outline: '卷纲' }));
    await generateVolumeOutline(blankProject, blankProject.volumes[0]);
    expect(vi.mocked(gen).mock.calls[0][0]).not.toContain('已写正文正典进度');
  });
});
