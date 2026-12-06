import type { Character, Project } from '../../src/types';

export function makeCharacter(id = 'character-1'): Character {
  return {
    id,
    name: '洛晴', role: '女主', age: '17', gender: '女', height: '', build: '', affiliation: '',
    hairStyle: '', hairColor: '', eyeColor: '', eyeShape: '', skin: '', outfit: '', accessories: '',
    personalityKeywords: '', publicFace: '', privateFace: '', strengths: '', weaknesses: '', speech: '',
    trauma: '', motivation: '', goal: '', arc: '', habits: '', likes: '', dislikes: '',
    relations: [], versions: [], notes: '', createdAt: '2026-01-01T00:00:00.000Z',
  };
}

export function makeProject(chapterCount = 2): Project {
  return {
    id: 'project-1',
    title: '星轨',
    genre: '轻小说',
    lang: 'zh',
    theme: '选择',
    summary: '测试作品',
    storyOutline: '起承转合',
    volumes: [{
      id: 'volume-1', number: 1, title: '第一卷', outline: '卷纲', outlineStale: false,
      targetChapterCount: chapterCount,
    }],
    emotionCurve: '上升',
    targetLength: '300000',
    targetChapterCount: chapterCount,
    world: {
      overview: '', geography: '', organizations: '', magicSystem: '', constraints: '', era: '', notes: '',
    },
    characters: [makeCharacter()],
    chapters: Array.from({ length: chapterCount }, (_, index) => ({
      id: `chapter-${index + 1}`,
      volumeId: 'volume-1',
      outlineStale: false,
      number: index + 1,
      title: `第${index + 1}章`,
      summary: `章纲${index + 1}`,
      scenes: [{
        id: `scene-${index + 1}`,
        title: '相遇', location: '车站', time: '黄昏', pov: '洛晴', characters: '洛晴',
        events: '相遇', emotion: '紧张', keyDialogue: '', foreshadowing: '',
      }],
      content: `正文${index + 1}`,
      wordCount: 3,
      status: 'draft',
      createdAt: '2026-01-01T00:00:00.000Z',
    })),
    foreshadowing: '星图',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-02T00:00:00.000Z',
  };
}
