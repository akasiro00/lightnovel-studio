import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { db } from '../../src/database/db';
import { candidateService } from '../../src/services/candidate-service';
import { projectService } from '../../src/services/project-service';
import {
  SECTION_SEPARATOR,
  appendSectionContent,
  buildSectionDraftPrompt,
  computeProseMaxTokens,
  mergeChapterSections,
  type SectionPlanItem,
} from '../../src/services/section-writer';
import type { Project } from '../../src/types';

async function resetDb() {
  db.close();
  await db.delete();
  await db.open();
}

function makeSectionProject(): Project {
  const now = new Date().toISOString();
  return {
    id: 'proj-sec-1',
    title: '星海残响',
    genre: '奇幻',
    lang: 'zh',
    theme: '',
    summary: '在沉没古都寻找钥匙',
    storyOutline: '总纲内容',
    volumes: [{ id: 'vol-1', number: 1, title: '初遇', outline: '第一卷纲', targetChapterCount: 2 }],
    emotionCurve: '',
    targetLength: '100000',
    chapterTargetLength: 6000,
    world: { overview: '魔导都市', geography: '', organizations: '', magicSystem: '', constraints: '禁止出现手机', era: '', notes: '' },
    characters: [
      {
        id: 'char-linye',
        name: '林夜',
        role: '主角',
        age: '17', gender: '男', height: '', build: '', affiliation: '',
        hairStyle: '', hairColor: '', eyeColor: '', eyeShape: '', skin: '', outfit: '', accessories: '',
        personalityKeywords: '冷静', publicFace: '', privateFace: '', strengths: '', weaknesses: '', speech: '',
        trauma: '', motivation: '', goal: '', arc: '', habits: '', likes: '', dislikes: '',
        relations: [], versions: [], notes: '', createdAt: now,
      },
      {
        id: 'char-elena',
        name: '艾琳',
        role: '女主',
        age: '16', gender: '女', height: '', build: '', affiliation: '',
        hairStyle: '', hairColor: '', eyeColor: '', eyeShape: '', skin: '', outfit: '', accessories: '',
        personalityKeywords: '机敏', publicFace: '', privateFace: '', strengths: '', weaknesses: '', speech: '',
        trauma: '', motivation: '', goal: '', arc: '', habits: '', likes: '', dislikes: '',
        relations: [], versions: [], notes: '', createdAt: now,
      },
    ],
    chapters: [
      {
        id: 'chap-1',
        volumeId: 'vol-1',
        number: 1,
        title: '地下钟楼',
        summary: '林夜与艾琳潜入钟楼并发现密室',
        scenes: [
          {
            id: 'sec-1',
            title: '潜入入口',
            location: '钟楼侧门',
            time: '深夜',
            pov: '林夜',
            characters: '林夜、艾琳',
            events: '撬开锁链进入大厅',
            emotion: '紧张试探',
            keyDialogue: '「别踩松动的砖。」',
            foreshadowing: '',
            objective: '进入钟楼',
            conflict: '门锁锈死',
            turn: '艾琳发现暗槽',
            outcome: '两人站定在一楼阴影中',
            targetLength: 1800,
            drafted: true,
          },
          {
            id: 'sec-2',
            title: '石像谜题',
            location: '二层回廊',
            time: '子夜',
            pov: '林夜',
            characters: '林夜、艾琳',
            events: '解开双子石像机关',
            emotion: '压迫渐增',
            keyDialogue: '',
            foreshadowing: '石像底座的星纹',
            objective: '打开通往三层的石门',
            conflict: '机关触发毒雾警告',
            turn: '逆向旋转左像',
            outcome: '石门开启，露出血色楼梯',
            targetLength: 2100,
            drafted: false,
          },
          {
            id: 'sec-3',
            title: '钟室对峙',
            location: '顶层钟室',
            time: '凌晨',
            pov: '林夜',
            characters: '林夜、艾琳',
            events: '遭遇神秘黑袍人并夺取钥匙',
            emotion: '高潮爆发',
            keyDialogue: '',
            foreshadowing: '',
            objective: '夺回铜钥匙',
            conflict: '黑袍人阻拦',
            turn: '钟声敲响震退敌人',
            outcome: '拿到钥匙撤离并留下追踪伏笔',
            targetLength: 2100,
            drafted: false,
          },
        ],
        content: '　　锈蚀的铁链悄无声息地滑落。',
        wordCount: 16,
        createdAt: now,
      },
    ],
    foreshadowing: '',
    createdAt: now,
    updatedAt: now,
  };
}

describe('section-writer service and atomic candidate acceptance', () => {
  beforeEach(resetDb);

  it('appends sections with the diamond separator and preserves drafted sections during merge', () => {
    expect(appendSectionContent('', '  第一节正文  ')).toBe('第一节正文');
    expect(appendSectionContent('第一节正文', '第二节正文')).toBe(`第一节正文${SECTION_SEPARATOR}第二节正文`);

    const project = makeSectionProject();
    const newPlan: SectionPlanItem[] = [
      {
        title: '机关密道',
        location: '回廊',
        time: '子夜',
        pov: '艾琳',
        characters: '林夜、艾琳',
        objective: '躲避机关',
        conflict: '地板塌陷',
        turn: '钩爪拉住',
        outcome: '抵达钟室前',
        events: '穿越陷坑',
        emotion: '惊险',
        keyDialogue: '',
        foreshadowing: '',
        targetLength: 4200,
      },
    ];

    const merged = mergeChapterSections(project, 'chap-1', newPlan);
    const scenes = merged.chapters[0].scenes;
    expect(scenes).toHaveLength(2);
    expect(scenes[0].id).toBe('sec-1');
    expect(scenes[0].drafted).toBe(true);
    expect(scenes[1].drafted).toBe(false);
    expect(scenes[1].title).toBe('机关密道');
    expect(scenes[1].povEntityId).toBe('char-elena');
    expect(scenes[1].participantEntityIds).toEqual(['char-linye', 'char-elena']);
  });

  it('forbids spoiling later sections and adjusts chapter-ending instructions by section index', () => {
    const project = makeSectionProject();
    const chapter = project.chapters[0];

    const mid = buildSectionDraftPrompt({
      project,
      chapter,
      sceneIndex: 1,
      contextPreview: '【当前上下文】',
    });
    expect(mid.targetLength).toBe(2100);
    expect(mid.prompt).toContain('【已写】《潜入入口》');
    expect(mid.prompt).toContain('【当前目标：只写这一节】《石像谜题》');
    expect(mid.prompt).toContain('【后续节——严格禁止提前写出以下情节】《钟室对峙》');
    expect(mid.prompt).toContain('绝对不要提前收尾整章');
    expect(mid.prompt).toContain('锈蚀的铁链悄无声息地滑落');

    const last = buildSectionDraftPrompt({
      project,
      chapter,
      sceneIndex: 2,
      contextPreview: '【当前上下文】',
    });
    expect(last.prompt).toContain('最后一节');
    expect(last.prompt).toContain('悬念钩子');
  });

  it('atomically marks section scene as drafted on candidate accept and preserves false on reject or cross-project id', async () => {
    const project = makeSectionProject();
    await projectService.saveAggregate(project);

    const chapRow = (await db.chapters.get('chap-1'))!;
    const rejectedContent = appendSectionContent(chapRow.content, '被拒绝的第二节正文。');
    const rejectCandidate = await candidateService.create({
      projectId: project.id,
      taskType: 'section_draft',
      targetType: 'chapter',
      targetId: 'chap-1',
      baseVersionId: chapRow.currentVersionId,
      baseContentHash: chapRow.contentHash,
      payload: { content: rejectedContent, generatedText: '被拒绝的第二节正文。', sectionSceneId: 'sec-2' },
    });
    await candidateService.reject(rejectCandidate.id);
    expect((await db.scenes.get('sec-2'))?.drafted).toBe(false);
    expect((await db.chapters.get('chap-1'))?.content).toBe(chapRow.content);

    const acceptedContent = appendSectionContent(chapRow.content, '　　艾琳转动了左边的石像底座。');
    const acceptCandidate = await candidateService.create({
      projectId: project.id,
      taskType: 'section_draft',
      targetType: 'chapter',
      targetId: 'chap-1',
      baseVersionId: chapRow.currentVersionId,
      baseContentHash: chapRow.contentHash,
      payload: { content: acceptedContent, generatedText: '艾琳转动了左边的石像底座。', sectionSceneId: 'sec-2' },
    });
    await candidateService.accept(acceptCandidate.id);

    const updatedChapter = await db.chapters.get('chap-1');
    expect(updatedChapter?.content).toBe(acceptedContent);
    expect((await db.scenes.get('sec-2'))?.drafted).toBe(true);
    expect((await db.scenes.get('sec-3'))?.drafted).toBe(false);

    // 跨作品 sceneId 隔离校验：另一个作品的正文候选不得修改当前作品场景状态
    const otherProject: Project = {
      ...makeSectionProject(),
      id: 'proj-sec-2',
      volumes: [{ id: 'vol-other', number: 1, title: '另一卷', outline: '大纲', targetChapterCount: 1 }],
      characters: [],
      chapters: [
        {
          id: 'chap-other',
          volumeId: 'vol-other',
          number: 1,
          title: '其他章',
          summary: '概要',
          scenes: [],
          content: '旧正文',
          wordCount: 3,
          createdAt: new Date().toISOString(),
        },
      ],
    };
    await projectService.saveAggregate(otherProject);
    const otherChap = (await db.chapters.get('chap-other'))!;
    const crossCandidate = await candidateService.create({
      projectId: otherProject.id,
      taskType: 'section_draft',
      targetType: 'chapter',
      targetId: 'chap-other',
      baseVersionId: otherChap.currentVersionId,
      baseContentHash: otherChap.contentHash,
      payload: { content: '新正文', sectionSceneId: 'sec-3' },
    });
    await candidateService.accept(crossCandidate.id);
    expect((await db.scenes.get('sec-3'))?.drafted).toBe(false);
  });

  it('allocates generous maxTokens and strict 85% floor instructions for zh and ja 2400-char sections', () => {
    expect(computeProseMaxTokens(2400, true)).toBeGreaterThanOrEqual(8000);
    expect(computeProseMaxTokens(2400, false)).toBeGreaterThanOrEqual(8000);

    const zhProject = makeSectionProject();
    zhProject.chapters[0].scenes[1].targetLength = 2400;
    const zhBuilt = buildSectionDraftPrompt({
      project: zhProject,
      chapter: zhProject.chapters[0],
      sceneIndex: 1,
      contextPreview: '【上下文】',
    });
    expect(zhBuilt.targetLength).toBe(2400);
    expect(zhBuilt.maxTokens).toBeGreaterThanOrEqual(8000);
    expect(zhBuilt.prompt).toContain('2040');
    expect(zhBuilt.prompt).toContain('严禁用概括句跳过过程');

    const jaProject = makeSectionProject();
    jaProject.lang = 'ja';
    jaProject.chapters[0].scenes[1].targetLength = 2400;
    const jaBuilt = buildSectionDraftPrompt({
      project: jaProject,
      chapter: jaProject.chapters[0],
      sceneIndex: 1,
      contextPreview: '【コンテキスト】',
    });
    expect(jaBuilt.targetLength).toBe(2400);
    expect(jaBuilt.maxTokens).toBeGreaterThanOrEqual(8000);
    expect(jaBuilt.prompt).toContain('2040');
    expect(jaBuilt.prompt).toContain('あらすじ風の要約や早送りは禁止');
  });
});
