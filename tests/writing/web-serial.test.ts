import { describe, expect, it } from 'vitest';
import {
  buildNextEpisodeOutlinesPrompt,
  buildWebStoryOutlinePrompt,
  buildWebVolumeOutlinePrompt,
} from '../../src/generation';
import { buildWebEpisodePrompt } from '../../src/services/section-writer';
import type { Project } from '../../src/types';

function makeWebProject(overrides: Partial<Project> = {}): Project {
  const now = new Date().toISOString();
  return {
    id: 'proj-web-1',
    title: '被流放的炼金术师用便利店称霸异世界',
    genre: '异世界转生',
    lang: 'zh',
    writingMode: 'web',
    webSerial: {
      episodeTargetLength: 2600,
      rollingCount: 5,
      finaleUnlocked: false,
    },
    theme: '日常经营与逆袭',
    summary: '主角在魔境边缘开了一家通宵便利店',
    storyOutline: '依靠便利店货物逐步改变魔境格局的长期连载主线',
    volumes: [
      {
        id: 'arc-1',
        number: 1,
        title: '魔境第一家便利店',
        outline: '从零招揽魔族与落难骑士，站稳脚跟',
        targetChapterCount: 10,
      },
    ],
    emotionCurve: '',
    targetLength: '500000',
    world: {
      overview: '边境魔境小镇',
      geography: '',
      organizations: '',
      magicSystem: '',
      constraints: '禁止出现核武器',
      era: '',
      notes: '',
    },
    characters: [],
    chapters: [
      {
        id: 'ep-1',
        volumeId: 'arc-1',
        number: 1,
        title: '半夜响起的门铃',
        summary: '落难女骑士半夜闯入便利店喝下热可可，成为首位常客',
        scenes: [],
        content: '　　风雪夜里，门铃清脆地响了一声。',
        wordCount: 18,
        createdAt: now,
      },
    ],
    foreshadowing: '',
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

describe('web serial planning and episode drafting prompts', () => {
  it('generates rolling episode prompts without premature ending until finaleUnlocked is enabled', () => {
    const project = makeWebProject();
    const arc = project.volumes[0];

    const lockedResult = buildNextEpisodeOutlinesPrompt(
      project,
      arc,
      5,
      [{ title: '骑士团追兵', description: '女骑士隐藏了背后被通缉的原因' }],
    );
    expect(lockedResult.requested).toEqual([2, 3, 4, 5, 6]);
    expect(lockedResult.prompt).toContain('不得完结整个故事');
    expect(lockedResult.prompt).toContain('话末悬念');
    expect(lockedResult.prompt).toContain('骑士团追兵');
    expect(lockedResult.prompt).not.toContain('已开启“完结篇”');

    const unlockedProject = makeWebProject({
      webSerial: { episodeTargetLength: 2600, rollingCount: 5, finaleUnlocked: true },
    });
    const unlockedResult = buildNextEpisodeOutlinesPrompt(unlockedProject, unlockedProject.volumes[0], 3);
    expect(unlockedResult.requested).toEqual([2, 3, 4]);
    expect(unlockedResult.prompt).toContain('已开启“完结篇”');

    const storyPromptLocked = buildWebStoryOutlinePrompt(project);
    expect(storyPromptLocked).toContain('不要预设总话数');
    const arcPromptLocked = buildWebVolumeOutlinePrompt(project, arc);
    expect(arcPromptLocked).toContain('严禁完结整个故事');
    const arcPromptUnlocked = buildWebVolumeOutlinePrompt(unlockedProject, unlockedProject.volumes[0]);
    expect(arcPromptUnlocked).toContain('已开启“完结篇”');
  });

  it('builds Japanese and Chinese web episode prompts with hook, cliffhanger, and custom word target', () => {
    const zhProject = makeWebProject({
      webSerial: { episodeTargetLength: 2800, rollingCount: 5, finaleUnlocked: false },
    });
    const zhEp = buildWebEpisodePrompt({
      project: zhProject,
      chapter: {
        ...zhProject.chapters[0],
        id: 'ep-2',
        number: 2,
        title: '第二天的麻烦客人',
      },
      contextPreview: '【实体与设定】',
      options: {
        prevChapterContent: zhProject.chapters[0].content,
        recentChapterSummaries: ['第1话《半夜响起的门铃》：女骑士登场'],
      },
    });
    expect(zhEp.targetLength).toBe(2800);
    expect(zhEp.prompt).toContain('约 2800 字');
    expect(zhEp.prompt).toContain('黄金前三行');
    expect(zhEp.prompt).toContain('话末悬念');
    expect(zhEp.prompt).toContain('女骑士登场');

    const jaProject = makeWebProject({
      lang: 'ja',
      webSerial: { episodeTargetLength: 3100, rollingCount: 5, finaleUnlocked: false },
    });
    const jaEp = buildWebEpisodePrompt({
      project: jaProject,
      chapter: jaProject.chapters[0],
      contextPreview: '【コンテキスト】',
    });
    expect(jaEp.targetLength).toBe(3100);
    expect(jaEp.prompt).toContain('約 3100 字');
    expect(jaEp.prompt).toContain('最初の3行以内');
    expect(jaEp.prompt).toContain('引き（クリフハンガー');
  });
});
