import { Project, Volume } from './types';

const PROJECTS_KEY = 'ln_studio_projects';
const ACTIVE_KEY = 'ln_studio_active';

// 旧作品只有平铺章节：归入第一卷，概要仍作为章纲，正文和场景原样保留。
export function normalizeProject(project: Project): Project {
  const legacyVolume = () => ({ ...newVolume(1, project.targetChapterCount || project.chapters.length || 10), id: `${project.id}-volume-1` });
  const volumes = Array.isArray(project.volumes) ? [...project.volumes] : [legacyVolume()];
  const ids = new Set(volumes.map(v => v.id));
  const needsVolume = project.chapters.some(c => !ids.has(c.volumeId));
  if (needsVolume && !volumes.length) volumes.push(legacyVolume());
  return {
    ...project,
    lang: project.lang || 'zh',
    storyOutline: typeof project.storyOutline === 'string' ? project.storyOutline : '',
    volumes,
    chapters: project.chapters.map(c => ids.has(c.volumeId) ? c : { ...c, volumeId: volumes[0].id }),
  };
}

export const storage = {
  getAll(): Project[] {
    try {
      const projects = JSON.parse(localStorage.getItem(PROJECTS_KEY) || '[]');
      if (!Array.isArray(projects) || projects.some(p => !p || typeof p.id !== 'string'
        || typeof p.title !== 'string' || !Array.isArray(p.chapters) || !Array.isArray(p.characters)
        || !p.world || typeof p.world !== 'object')) {
        throw new Error('Invalid project data');
      }
      return projects.map(normalizeProject);
    } catch {
      // 读取失败不能当成空书架，否则下一次保存会覆盖仍可恢复的原始数据。
      throw new Error('无法读取作品数据，请保留浏览器中的原始数据并重试。');
    }
  },

  save(project: Project): Project {
    const all = this.getAll();
    const idx = all.findIndex(p => p.id === project.id);
    const saved = { ...project, updatedAt: new Date().toISOString() };
    if (idx >= 0) all[idx] = saved;
    else all.unshift(saved);
    localStorage.setItem(PROJECTS_KEY, JSON.stringify(all));
    return saved;
  },

  delete(id: string): void {
    const all = this.getAll().filter(p => p.id !== id);
    localStorage.setItem(PROJECTS_KEY, JSON.stringify(all));
    if (this.getActiveId() === id) localStorage.removeItem(ACTIVE_KEY);
  },

  getActiveId(): string | null {
    return localStorage.getItem(ACTIVE_KEY);
  },

  setActiveId(id: string | null): void {
    if (id) localStorage.setItem(ACTIVE_KEY, id);
    else localStorage.removeItem(ACTIVE_KEY);
  }
};

export function newProject(): Project {
  return {
    id: crypto.randomUUID(),
    title: '新建作品',
    collaborationMode: 'coauthor',
    genre: '轻小说',
    lang: 'zh' as import('./types').Lang,
    theme: '',
    summary: '',
    storyOutline: '',
    volumes: [],
    emotionCurve: '',
    targetLength: '100000',
    world: { overview: '', geography: '', organizations: '', magicSystem: '', constraints: '', era: '', notes: '' },
    characters: [],
    chapters: [],
    foreshadowing: '',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString()
  };
}

export function newCharacter(): import('./types').Character {
  return {
    id: crypto.randomUUID(),
    name: '新角色',
    role: '配角',
    age: '', gender: '', height: '', build: '', affiliation: '',
    hairStyle: '', hairColor: '', eyeColor: '', eyeShape: '', skin: '', outfit: '', accessories: '',
    personalityKeywords: '', publicFace: '', privateFace: '', strengths: '', weaknesses: '', speech: '',
    trauma: '', motivation: '', goal: '', arc: '',
    habits: '', likes: '', dislikes: '',
    relations: [], versions: [], notes: '',
    createdAt: new Date().toISOString()
  };
}

export function newVolume(number: number, targetChapterCount = 10): Volume {
  return { id: crypto.randomUUID(), number, title: `第${number}卷`, outline: '', targetChapterCount };
}

export function newChapter(number: number, volumeId = ''): import('./types').Chapter {
  return {
    id: crypto.randomUUID(),
    volumeId,
    number,
    title: `第${number}章`,
    summary: '', scenes: [], content: '', wordCount: 0,
    createdAt: new Date().toISOString()
  };
}

export function newScene(): import('./types').Scene {
  return {
    id: crypto.randomUUID(),
    title: '新场景',
    location: '', time: '', pov: '', characters: '',
    events: '', emotion: '', keyDialogue: '', foreshadowing: ''
  };
}
