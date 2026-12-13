import { describe, it, expect, beforeEach } from 'vitest';
import { db } from '../../src/database/db';
import { contextBuilder } from '../../src/services/context-builder';
import { buildRollingInput, selectRollingThreadsWithReasons } from '../../src/services/episode-append';
import { prepareWritingReview } from '../../src/services/writing-review';
import { checkTextVoices } from '../../src/services/book-health';
import { buildSceneRewriteInstruction, detectAddedFactRisks } from '../../src/services/deai-service';
import { deriveNextStep, workshopAction } from '../../src/utils/workshop-guide';
import { newProject, newVolume, newChapter } from '../../src/storage';
import { projectRepository } from '../../src/database/project-repository';
import type { PlotThread } from '../../src/v2-types';

function makeWebProject() {
  const project = newProject();
  project.writingMode = 'web';
  project.title = '星辉连载';
  project.summary = '少年与银发少女寻找失落星核的故事。';
  project.storyOutline = '主线：寻找星核并揭开旧帝国秘密。';
  project.characters = [
    {
      id: 'char-hero',
      name: '林修',
      role: '主角',
      appearance: '',
      personality: '',
      motivation: '寻找妹妹',
      arc: '',
      speech: '',
      voice: { enabled: true, pronoun: '俺', register: 'casual', style: '', phrase: '真是麻烦', trigger: '', frequency: 'rare' },
      addressRules: [{ targetId: 'char-heroine', timelineId: 'main', from: 1, address: '艾琳小姐', occasion: 'general' }],
      relations: [],
    },
    {
      id: 'char-heroine',
      name: '艾琳',
      role: '女主',
      appearance: '',
      personality: '',
      motivation: '守护星核',
      arc: '',
      speech: '',
      relations: [],
    },
  ];
  const v1 = newVolume(1, 5);
  v1.title = '第一篇';
  v1.outline = '林修与艾琳在雨夜古塔追查星核碎片。';
  const chapters = Array.from({ length: 5 }, (_, idx) => {
    const ch = newChapter(idx + 1, v1.id);
    ch.title = `第${idx + 1}话`;
    ch.summary = idx === 4 ? '林修与艾琳发现古塔密室中的星核线索。' : `日常推进第${idx + 1}话。`;
    ch.content = `第${idx + 1}话正文内容。`;
    ch.wordCount = ch.content.length;
    ch.status = 'complete';
    return ch;
  });
  project.volumes = [v1];
  project.chapters = chapters;
  return project;
}

describe('M5 & M6 enhancements (E01-E04, F02)', () => {
  beforeEach(async () => {
    await db.delete();
    await db.open();
  });

  it('E02: selects 25th high-relevance plot thread out of 30 and returns auditable reasons & budget', () => {
    const project = makeWebProject();
    const threads: PlotThread[] = Array.from({ length: 30 }, (_, idx) => {
      const num = idx + 1;
      const isTarget = num === 25;
      return {
        id: `thread-${String(num).padStart(2, '0')}`,
        projectId: project.id,
        type: 'foreshadowing',
        title: isTarget ? '星核碎片' : `普通伏笔${num}`,
        description: isTarget ? '与林修和艾琳在古塔密室发现的星核直接相关。' : `无关背景线索 ${num}`,
        status: 'open',
        introducedAt: { timelineId: 'main', order: 1 },
        lastProgressChapter: isTarget ? 5 : 1,
        sourceIds: ['src-1'],
        createdAt: idx + 1,
        updatedAt: idx + 1,
      };
    });

    const selected = selectRollingThreadsWithReasons(project, threads);
    expect(selected.selected).toHaveLength(12);
    expect(selected.excludedCount).toBe(18);
    expect(selected.selected[0].id).toBe('thread-25');
    expect(selected.selected[0].reason).toContain('命中当前篇纲或近5话目标');

    const rolling = buildRollingInput(project, project.volumes[0].id, 5, threads);
    expect(rolling.threads[0].title).toBe('星核碎片');
    expect(rolling.selectionSummary.included[0].title).toContain('星核碎片');
    expect(rolling.selectionSummary.excludedCount).toBe(18);
    expect(rolling.selectionSummary.budgetBySection?.总输入估算).toBeGreaterThan(0);
  });

  it('E01 & E02: ContextBuilder borrows unused section budget and ranks high-relevance threads first', async () => {
    const project = makeWebProject();
    await projectRepository.saveAggregate(project);
    const now = Date.now();
    const threads: PlotThread[] = Array.from({ length: 30 }, (_, idx) => {
      const num = idx + 1;
      const isTarget = num === 25;
      return {
        id: `ctx-thread-${String(num).padStart(2, '0')}`,
        projectId: project.id,
        type: 'foreshadowing',
        title: isTarget ? '古塔星核' : `旧线索${num}`,
        description: isTarget ? '林修和艾琳追查的古塔星核核心秘密。' : `常规背景设定记录说明文本段落内容${num}，用于占据预算空间。`,
        status: 'open',
        introducedAt: { timelineId: 'main', order: 1 },
        lastProgressChapter: isTarget ? 5 : 1,
        sourceIds: [],
        createdAt: now + idx,
        updatedAt: now + idx,
      };
    });
    await db.plotThreads.bulkPut(threads);

    // Tight budget where thread-only 8% cap would hold very few threads, but unused sections lend surplus
    const pack = await contextBuilder.buildContext({
      projectId: project.id,
      chapterId: project.chapters[4].id,
      taskType: 'draft_scene',
      disclosure: 'omniscient',
      participantEntityIds: [],
      userInstruction: '林修在古塔星核前与艾琳对话',
      tokenBudget: 1800,
      reserveForOutput: 400,
    });

    expect(pack.threads.length).toBeGreaterThan(5);
    expect(pack.threads[0].id).toBe('thread:ctx-thread-25');

    const { review } = prepareWritingReview(pack, 'zh', pack.promptPreview, 1800, 400);
    const preview = review.preview([]);
    expect(preview.bySection.threads).toBeGreaterThan(0);
  });

  it('E03: classifies locked pronoun/address violations as hard, excuses flashback/disguise to strong, and phrase to soft', () => {
    const project = makeWebProject();
    const text = [
      '林修：「僕は艾琳を探している。真是麻烦。」',
      '回忆中，两人站在雨夜里。',
      '林修：「僕は艾琳を呼んだ。」',
      '林修：「俺は大丈夫だ。真是麻烦。」',
      '未知人物：「僕は誰だ。」',
    ].join('\n');

    const issues = checkTextVoices(project, text, { chapterId: project.chapters[0].id, storyTime: { timelineId: 'main', order: 2 } });
    expect(issues.some(i => i.line === 1 && i.severity === 'hard' && i.ruleKind === 'pronoun')).toBe(true);
    expect(issues.some(i => i.line === 1 && i.severity === 'hard' && i.ruleKind === 'address')).toBe(true);
    expect(issues.some(i => i.line === 3 && i.severity === 'strong' && i.ruleKind === 'disguise_or_flashback')).toBe(true);
    expect(issues.some(i => i.line === 4 && i.severity === 'soft' && i.ruleKind === 'phrase')).toBe(true);
    expect(issues.some(i => i.line === 5)).toBe(false);
  });

  it('E04: builds scene rewrite instructions and detects added fact risks', () => {
    const instruction = buildSceneRewriteInstruction('action', 'zh', '保持克制');
    expect(instruction).toContain('场景化重写');
    expect(instruction).toContain('动作与停顿');
    expect(instruction).toContain('保持克制');

    const risks = detectAddedFactRisks(
      '两人吵了一架，她很难过。',
      '两人吵了一架，艾琳在3点钟掏出《血月短剑》，眼眶发红。',
      ['林修', '艾琳'],
      'zh',
    );
    expect(risks.some(r => r.includes('艾琳'))).toBe(true);
    expect(risks.some(r => r.includes('3点'))).toBe(true);
    expect(risks.some(r => r.includes('血月短剑'))).toBe(true);
  });

  it('F02: editor collaboration mode prioritizes manual writing instead of AI rolling or drafting', () => {
    const project = makeWebProject();
    project.collaborationMode = 'editor';

    const step = deriveNextStep({ project, chapterId: project.chapters[4].id, saveStatus: 'saved', pending: [] });
    expect(step.kind).toBe('manual');

    const actionAtEnd = workshopAction(project, []);
    expect(actionAtEnd.kind).toBe('repair');

    project.chapters[4].content = '';
    const actionDraft = workshopAction(project, []);
    expect(actionDraft.kind).toBe('draft');
    if (actionDraft.kind === 'draft') {
      expect('manualOnly' in actionDraft && actionDraft.manualOnly).toBe(true);
    }
  });
});
