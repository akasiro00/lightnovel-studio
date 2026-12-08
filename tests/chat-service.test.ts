import { describe, expect, it } from 'vitest';
import { applyChatPatchToProject, buildChatSystemPrompt } from '../src/services/chat-service';
import { makeProject } from './database/fixtures';

describe('chat-service', () => {
  it('builds localized system prompts for each scope', () => {
    const project = makeProject(2);
    project.world.overview = '蒸汽与魔法共存的浮空城';
    project.world.constraints = '禁用手机';
    project.chapters[0].content = '雨夜的钟声敲响了十二下。';

    const zhPrompt = buildChatSystemPrompt(project, { kind: 'chapter', targetId: 'chapter-1' });
    expect(zhPrompt).toContain('第1章');
    expect(zhPrompt).toContain('禁用手机');
    expect(zhPrompt).toContain('雨夜的钟声敲响了十二下');

    const jaProject = { ...project, lang: 'ja' as const };
    const jaPrompt = buildChatSystemPrompt(jaProject, { kind: 'character', targetId: 'character-1' });
    expect(jaPrompt).toContain('編集者');
    expect(jaPrompt).toContain('洛晴');
  });

  it('applies Zod-validated incremental patches without erasing untouched fields or characters', () => {
    const base = makeProject(2);
    base.characters[0].speech = '冷静克制';
    base.characters[0].motivation = '寻找失踪的妹妹';

    const storyRes = applyChatPatchToProject(base, { kind: 'story_outline' }, {
      storyOutline: '全新双线叙事总纲',
    });
    expect(storyRes.nextProject.storyOutline).toBe('全新双线叙事总纲');
    expect(storyRes.nextProject.volumes[0].outlineStale).toBe(true);
    expect(storyRes.nextProject.theme).toBe(base.theme);
    expect(storyRes.diffs.map(d => d.label)).toEqual(['故事总纲']);

    const worldRes = applyChatPatchToProject(base, { kind: 'world' }, {
      magicSystem: '以星辰共鸣驱动的炼金术',
    });
    expect(worldRes.nextProject.world.magicSystem).toBe('以星辰共鸣驱动的炼金术');
    expect(worldRes.nextProject.world.overview).toBe(base.world.overview);

    const charRes = applyChatPatchToProject(base, { kind: 'character_update', characterId: 'character-1' }, {
      publicFace: '礼貌但疏离的学生会长',
    });
    expect(charRes.nextProject.characters[0].publicFace).toBe('礼貌但疏离的学生会长');
    expect(charRes.nextProject.characters[0].speech).toBe('冷静克制');
    expect(charRes.nextProject.characters[0].motivation).toBe('寻找失踪的妹妹');

    const createdRes = applyChatPatchToProject(base, { kind: 'character_create' }, {
      name: '苍真',
      role: '反派',
      motivation: '夺回旧日王座',
    });
    expect(createdRes.nextProject.characters).toHaveLength(2);
    expect(createdRes.nextProject.characters[1].name).toBe('苍真');

    const volRes = applyChatPatchToProject(base, { kind: 'volume_outline', volumeId: 'volume-1' }, {
      outline: '第一卷细化冲突版',
    });
    expect(volRes.nextProject.volumes[0].outline).toBe('第一卷细化冲突版');
    expect(volRes.nextProject.chapters[0].outlineStale).toBe(true);

    const chapRes = applyChatPatchToProject(base, { kind: 'chapter_outline', chapterId: 'chapter-1' }, {
      summary: '雨夜初遇后的首次对峙',
    });
    expect(chapRes.nextProject.chapters[0].summary).toBe('雨夜初遇后的首次对峙');

    expect(() => applyChatPatchToProject(base, { kind: 'world' }, {})).toThrow(/未能从讨论中提炼出/);
    expect(() => applyChatPatchToProject(base, { kind: 'character_create' }, { role: '配角' })).toThrow(/姓名/);
  });
});
