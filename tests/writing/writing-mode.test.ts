import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { db } from '../../src/database/db';
import { backupService } from '../../src/services/backup-service';
import { projectService } from '../../src/services/project-service';
import type { Project } from '../../src/types';
import {
  getDefaultChapterTargetLength,
  getEffectiveChapterTargetLength,
  getRecommendedSectionCount,
  getWebRollingCount,
  getWritingMode,
  isWebFinaleUnlocked,
  promptUnitLabels,
  unitLabels,
} from '../../src/utils/writing-mode';

async function resetDb() {
  db.close();
  await db.delete();
  await db.open();
}

function makeProject(overrides: Partial<Project> = {}): Project {
  const now = new Date().toISOString();
  return {
    id: 'proj-mode-1',
    title: '异界漫游录',
    genre: '轻小说',
    lang: 'zh',
    theme: '探索',
    summary: '主角在云海遗迹探险',
    storyOutline: '总纲',
    volumes: [{ id: 'vol-1', number: 1, title: '第一卷', outline: '开端', targetChapterCount: 5 }],
    emotionCurve: '',
    targetLength: '100000',
    world: { overview: '浮空岛', geography: '', organizations: '', magicSystem: '', constraints: '', era: '', notes: '' },
    characters: [],
    chapters: [
      {
        id: 'chap-1',
        volumeId: 'vol-1',
        number: 1,
        title: '启程',
        summary: '出发',
        scenes: [
          {
            id: 'scene-1',
            title: '港口整备',
            location: '南港',
            time: '清晨',
            pov: '林夜',
            characters: '林夜',
            events: '购买补给',
            emotion: '期待',
            keyDialogue: '',
            foreshadowing: '',
            targetLength: 2200,
            drafted: true,
          },
          {
            id: 'scene-2',
            title: '登船风波',
            location: '甲板',
            time: '正午',
            pov: '林夜',
            characters: '林夜',
            events: '遭遇检查',
            emotion: '紧张',
            keyDialogue: '',
            foreshadowing: '',
            targetLength: 3800,
            drafted: false,
          },
        ],
        content: '第一段。',
        wordCount: 4,
        createdAt: now,
      },
    ],
    foreshadowing: '',
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

describe('writing-mode helpers and schema round-trip', () => {
  beforeEach(resetDb);

  it('provides expected defaults for bunko and web modes in zh/ja and respects custom target length', () => {
    expect(getWritingMode({})).toBe('bunko');
    expect(getDefaultChapterTargetLength('bunko', 'ja')).toBe(10000);
    expect(getDefaultChapterTargetLength('bunko', 'zh')).toBe(6000);
    expect(getDefaultChapterTargetLength('web', 'ja')).toBe(3000);
    expect(getDefaultChapterTargetLength('web', 'zh')).toBe(2500);

    expect(getEffectiveChapterTargetLength({ lang: 'ja', writingMode: 'bunko' })).toBe(10000);
    expect(getEffectiveChapterTargetLength({ lang: 'zh', writingMode: 'bunko' })).toBe(6000);
    expect(getEffectiveChapterTargetLength({ lang: 'ja', writingMode: 'bunko', chapterTargetLength: 12000 })).toBe(12000);
    expect(getEffectiveChapterTargetLength({ lang: 'zh', writingMode: 'web', webSerial: { episodeTargetLength: 4200 } })).toBe(4200);

    expect(getRecommendedSectionCount(10000, 'ja')).toBe(4);
    expect(getRecommendedSectionCount(6000, 'zh')).toBe(3);
    expect(getRecommendedSectionCount(1500, 'zh')).toBe(2);
    expect(getRecommendedSectionCount(30000, 'zh')).toBe(8);

    expect(getWebRollingCount({})).toBe(5);
    expect(getWebRollingCount({ webSerial: { rollingCount: 8 } })).toBe(8);
    expect(isWebFinaleUnlocked({})).toBe(false);
    expect(isWebFinaleUnlocked({ webSerial: { finaleUnlocked: true } })).toBe(true);

    expect(unitLabels('bunko').volume).toBe('卷');
    expect(unitLabels('bunko').chapter).toBe('章');
    expect(unitLabels('web').volume).toBe('篇');
    expect(unitLabels('web').chapter).toBe('话');
    expect(promptUnitLabels('web', 'ja')).toEqual({ volume: '編', chapter: '話', section: '節' });
  });

  it('persists and round-trips writingMode, webSerial, chapterTargetLength, and scene section fields through backup/import', async () => {
    const webProject = makeProject({
      lang: 'ja',
      writingMode: 'web',
      chapterTargetLength: 10000,
      webSerial: { episodeTargetLength: 3200, rollingCount: 7, finaleUnlocked: true },
    });

    await projectService.saveAggregate(webProject);
    const loaded = await projectService.loadView(webProject.id);
    expect(loaded?.writingMode).toBe('web');
    expect(loaded?.chapterTargetLength).toBe(10000);
    expect(loaded?.webSerial).toEqual({ episodeTargetLength: 3200, rollingCount: 7, finaleUnlocked: true });
    expect(loaded?.chapters[0].scenes[0].targetLength).toBe(2200);
    expect(loaded?.chapters[0].scenes[0].drafted).toBe(true);
    expect(loaded?.chapters[0].scenes[1].drafted).toBe(false);

    const exported = await backupService.exportProject(webProject.id);
    const parsed = await backupService.parseBackup(JSON.stringify(exported));
    const imported = await backupService.importBackup(parsed.backup, { mode: 'new' });
    const roundTripped = await projectService.loadView(imported.projectId);
    expect(roundTripped?.writingMode).toBe('web');
    expect(roundTripped?.webSerial).toEqual({ episodeTargetLength: 3200, rollingCount: 7, finaleUnlocked: true });
    expect(roundTripped?.chapters[0].scenes.map(s => s.targetLength)).toEqual([2200, 3800]);
    expect(roundTripped?.chapters[0].scenes.map(s => s.drafted)).toEqual([true, false]);
  });

  it('remains backward compatible when legacy projects omit writingMode and scene section metadata', async () => {
    const legacy = makeProject();
    legacy.chapters[0].scenes = [
      {
        id: 'legacy-scene',
        title: '旧场景',
        location: '',
        time: '',
        pov: '',
        characters: '',
        events: '旧事件',
        emotion: '',
        keyDialogue: '',
        foreshadowing: '',
      },
    ];
    await projectService.saveAggregate(legacy);
    const loaded = await projectService.loadView(legacy.id);
    expect(loaded).toBeDefined();
    expect(getWritingMode(loaded)).toBe('bunko');
    expect(loaded?.chapters[0].scenes[0].targetLength).toBeUndefined();
    expect(loaded?.chapters[0].scenes[0].drafted).toBeUndefined();
  });
});
