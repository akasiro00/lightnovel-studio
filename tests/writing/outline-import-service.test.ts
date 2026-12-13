import { beforeEach, describe, expect, it } from 'vitest';
import { ALL_DATA_TABLES, db } from '../../src/database/db';
import { newChapter, newProject, newVolume } from '../../src/storage';
import { candidateService } from '../../src/services/candidate-service';
import {
  applyOutlineImportToProject,
  createEmptyProjectAndStageOutline,
  decomposeOutlineWithAI,
  type ExtractedOutlineData,
  type OutlineDiagnosisReport,
} from '../../src/services/outline-import-service';

const MOCK_RAW_OUTLINE = `
# 《午前二時の彼女》企划大纲
全系列累计 100.8 万字，每话均话 2800 字。

| **卷次** | **话数** | **主线推进** |
| --- | --- | --- |
| 第1卷 夏日展会反杀篇 | 1–40话 | 挽救废部并参加夏回反杀 |

| **话数** | **建议章节标题** | **预计字数** | **核心剧情** |
| --- | --- | --- | --- |
| 第1话 | 怨灵求婚之夜 | 3000字 | 悠真被通知废部危机 |
| 第2话 | 深夜电台与同桌 | 2800字 | 琉奈私下拦截悠真提出合作 |
`;

const SAMPLE_EXTRACTED: ExtractedOutlineData = {
  title: '午前二時の彼女',
  genre: '日常恋爱',
  lang: 'zh',
  writingMode: 'web',
  targetWords: 1008000,
  chapterTargetLength: 2800,
  summary: '普通高中生制作人与三位各藏顶级业界马甲的天才少女共同打造现象级纯爱恐怖游戏。',
  theme: '恐惧的背面是被理解的渴望',
  emotionCurve: '社团逆袭与双层掉马爽感交替上升',
  storyOutline: '第一部完成废部到独立获奖闭环。',
  foreshadowing: '第1话笔记本剪报对应第78话双向掉马。',
  world: {
    overview: '东京高校数字游戏研究会与独立游戏展生态',
    constraints: '网感文本不超过15%',
    notes: '51天连载冲刺排期',
  },
  characters: [
    {
      name: '白石悠真',
      role: '主角',
      publicFace: '存在感稀薄的代理部长',
      privateFace: 'ホラー板传说邪道攻略家 YUM4',
      notes: '别名/马甲：YUM4',
    },
    {
      name: '月城琉奈',
      role: '正宫女主',
      publicFace: '清冷优等生同桌',
      privateFace: '12万粉恐怖VTuber LUNA',
      notes: '别名/马甲：LUNA',
    },
  ],
  volumes: [
    { number: 1, title: '夏日展会反杀篇', outline: '挽救废部→四人组队→夏展反杀', targetChapterCount: 40, chapterRange: [1, 40] },
    { number: 2, title: '十万同接与文化祭', outline: '十万同接破圈与双向掉马', targetChapterCount: 40, chapterRange: [41, 80] },
  ],
  chapters: [
    { number: 1, volumeNumber: 1, title: '怨灵求婚之夜', summary: '悠真发邪道攻略爆火，次日面临废部', targetWords: 3000 },
    { number: 2, volumeNumber: 1, title: '深夜电台与同桌', summary: '广播室秘密约定配音合作', targetWords: 2800 },
  ],
  preservedNotes: ['51天冲刺排期'],
};

const SAMPLE_DIAGNOSIS: OutlineDiagnosisReport = {
  overallScore: 86,
  verdict: '双层暗推错位钩子极具商业爆发力，但需补强校园日常隐匿声线的可信度。',
  strengths: ['高概念邪道纯爱恐怖反差极强'],
  missingGaps: ['第2卷仅列卷纲，待展开分话细纲'],
  suggestions: [
    {
      id: 's1',
      severity: 'critical',
      dimension: 'logic',
      title: '补齐声线隐匿认知盲区',
      targetScope: '第2话',
      issue: '近距离录音却未认出头牌VTuber声线，易让读者质疑。',
      proposal: '增加耳机实时混响器滤镜与悠真专注声场细节的心理盲区设定。',
      patchField: 'chapterSummary',
      patchTargetNumber: 2,
      patchText: '补充说明：LUNA直播长期使用低频变声插件，现实轻声细语与麦前相差甚远。',
    },
    {
      id: 's2',
      severity: 'improvement',
      dimension: 'differentiation',
      title: '丰富对手动机层次',
      targetScope: '第1卷',
      issue: '商业大厂偏工具人化。',
      proposal: '赋予大厂总监曾经被市场淘汰而被迫迎合流量的过往。',
      patchField: 'volumeOutline',
      patchTargetNumber: 1,
      patchText: '大厂总监曾是独立游戏追梦者，因商业失败才转为保守派。',
    },
  ],
};

describe('outline-import-service 拆解、诊断与安全落库', () => {
  beforeEach(async () => {
    await db.open();
    for (const table of ALL_DATA_TABLES) {
      await db.table(table).clear();
    }
  });

  it('导入大纲严禁污染正文，且覆盖规划时绝对保留既有章节正文与版本绑定', () => {
    const existingVol = { ...newVolume(1, 40), title: '旧卷名', outline: '旧卷纲' };
    const writtenChap = {
      ...newChapter(1, existingVol.id),
      title: '旧第1话',
      summary: '旧第1话大纲',
      content: '这里是作者辛辛苦苦手写的第1话正文内容，绝对不能丢失。',
      wordCount: 25,
      status: 'complete' as const,
      currentVersionId: 'ver_keep_1',
    };
    const base = {
      ...newProject(),
      title: '新建作品',
      storyOutline: '',
      volumes: [existingVol],
      chapters: [writtenChap],
    };

    // 仅勾选第 1 条建议，第 2 条不勾选
    const next = applyOutlineImportToProject(base, SAMPLE_EXTRACTED, {
      mergeMode: 'overwrite_planning',
      acceptedSuggestionIds: ['s1'],
      diagnosis: SAMPLE_DIAGNOSIS,
    });

    expect(next.title).toBe('午前二時の彼女');
    expect(next.writingMode).toBe('web');
    expect(next.targetLength).toBe('1008000');
    expect(next.webSerial?.episodeTargetLength).toBe(2800);

    // 角色 role 自动归一化为 schema 合法值
    expect(next.characters).toHaveLength(2);
    expect(next.characters[1].role).toBe('女主');

    // 第 1 话正文、字数、状态、版本指针绝对保留，同时追加了勾选的第 1 条优化建议
    const ch1 = next.chapters.find(c => c.number === 1)!;
    expect(ch1.id).toBe(writtenChap.id);
    expect(ch1.content).toBe(writtenChap.content);
    expect(ch1.wordCount).toBe(25);
    expect(ch1.status).toBe('complete');
    expect(ch1.currentVersionId).toBe('ver_keep_1');
    expect(ch1.title).toBe('怨灵求婚之夜');

    // 第 2 话为大纲新建：正文必须为空，且已落入被勾选的 s1 优化文本
    const ch2 = next.chapters.find(c => c.number === 2)!;
    expect(ch2.content).toBe('');
    expect(ch2.wordCount).toBe(0);
    expect(ch2.status).toBe('planned');
    expect(ch2.summary).toContain('【编辑优化采纳 · 补齐声线隐匿认知盲区】');
    expect(ch2.summary).toContain('低频变声插件');

    // 未勾选的第 2 条建议不得写入第 1 卷
    const vol1 = next.volumes.find(v => v.number === 1)!;
    expect(vol1.outline).not.toContain('保守派');
  });

  it('生成的规划快照能通过 CandidateService 严格校验并完成 IndexedDB 候选落库与接受', async () => {
    const staged = await createEmptyProjectAndStageOutline(SAMPLE_EXTRACTED, {
      acceptedSuggestionIds: ['s1', 's2'],
      diagnosis: SAMPLE_DIAGNOSIS,
    });

    const candidate = await candidateService.get(staged.candidateId);
    expect(candidate?.taskType).toBe('outline_import');
    expect(candidate?.status).toBe('pending');

    await candidateService.accept(staged.candidateId);

    const savedProject = await db.projects.get(staged.projectId);
    const savedVolumes = await db.volumes.where('projectId').equals(staged.projectId).toArray();
    const savedChapters = await db.chapters.where('projectId').equals(staged.projectId).toArray();

    expect(savedProject?.title).toBe('午前二時の彼女');
    expect(savedVolumes).toHaveLength(2);
    expect(savedChapters).toHaveLength(2);
    expect(savedChapters.every(c => c.content === '' && c.status === 'planned')).toBe(true);
  });

  it('AI 拆解复用表格预解析成果并在诊断异常时降级保留拆解结果', async () => {
    const result = await decomposeOutlineWithAI(MOCK_RAW_OUTLINE, {
      includeDiagnosis: true,
      generate: async (_prompt, _maxTokens, _signal, taskType) => {
        if (taskType === 'review') {
          throw new Error('审校模型暂不可用');
        }
        return JSON.stringify({
          title: '午前二時の彼女',
          genre: '校园恋爱喜剧',
          summary: '双马甲游戏社团轻喜剧。',
          theme: '被理解的渴望',
          storyOutline: '第一部逆袭夺冠。',
          characters: [
            { name: '白石悠真', aliases: ['YUM4'], role: '主角' },
          ],
        });
      },
    });

    expect(result.extracted.volumes).toHaveLength(1);
    expect(result.extracted.chapters).toHaveLength(2);
    expect(result.extracted.characters[0].notes).toContain('YUM4');
    expect(result.diagnosis).toBeUndefined();
    expect(result.warnings.some(w => w.includes('编辑部诊断未能完成'))).toBe(true);
  });
});
