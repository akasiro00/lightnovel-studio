import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { db } from '../../src/database/db';
import { parseManuscriptText } from '../../src/utils/manuscript-parser';
import {
  appendManuscriptToProject,
  importManuscriptAsNewProject,
} from '../../src/services/manuscript-import-service';

describe('manuscript-import-service', () => {
  beforeEach(async () => {
    await db.delete();
    await db.open();
  });

  it('imports parsed manuscript as a new project with immutable import snapshots', async () => {
    const parsed = parseManuscriptText(`
第1卷 启程
第1章 黎明
少年推开了木门，迎着晨风走向车站。
第2章 列车
银发少女坐在靠窗的位置，静静地望着窗外。

第2卷 迷雾
第3章 边界
他们来到了迷雾笼罩的古城遗址。
`);

    const result = await importManuscriptAsNewProject(parsed, {
      title: '迷雾车站',
      genre: '奇幻冒险',
      lang: 'zh',
      markLastChapterAsDraft: true,
    });

    expect(result.project.title).toBe('迷雾车站');
    expect(result.project.genre).toBe('奇幻冒险');
    expect(result.project.volumes).toHaveLength(2);
    expect(result.project.chapters).toHaveLength(3);
    expect(result.project.chapters[0].status).toBe('complete');
    expect(result.project.chapters[1].status).toBe('complete');
    expect(result.project.chapters[2].status).toBe('draft');
    expect(result.snapshotVersionIds).toHaveLength(3);

    for (let i = 0; i < result.project.chapters.length; i++) {
      const ch = result.project.chapters[i];
      expect(ch.currentVersionId).toBe(result.snapshotVersionIds[i]);
      const version = await db.documentVersions.get(ch.currentVersionId!);
      expect(version?.reason).toBe('import');
      expect(version?.revision).toBe(1);
      expect(version?.content).toBe(ch.content);
      expect(version?.projectId).toBe(result.projectId);
    }

    const storedRecord = await db.projects.get(result.projectId);
    expect(storedRecord?.statistics.chapterCount).toBe(3);
    expect(storedRecord?.statistics.completedChapterCount).toBe(2);
  });

  it('appends chapters to the last volume without altering existing chapters or versions', async () => {
    const initial = parseManuscriptText('第1卷 初章\n第1章 第一夜\n旧章节正文内容。');
    const created = await importManuscriptAsNewProject(initial, {
      title: '半途作品',
      lang: 'zh',
    });
    const firstChapterId = created.project.chapters[0].id;
    const firstVersionId = created.project.chapters[0].currentVersionId;

    const extra = parseManuscriptText('第2章 第二夜\n追加章节一。\n第3章 第三夜\n追加章节二。');
    const appended = await appendManuscriptToProject(created.project, extra, {
      mode: 'append_last_volume',
      markLastChapterAsDraft: true,
    });

    expect(appended.project.volumes).toHaveLength(1);
    expect(appended.project.volumes[0].targetChapterCount).toBe(3);
    expect(appended.project.chapters).toHaveLength(3);
    expect(appended.project.chapters[0].id).toBe(firstChapterId);
    expect(appended.project.chapters[0].currentVersionId).toBe(firstVersionId);
    expect(appended.importedChapterIds).toHaveLength(2);
    expect(appended.snapshotVersionIds).toHaveLength(2);
    expect(appended.project.chapters.map(c => c.number)).toEqual([1, 2, 3]);
    expect(appended.project.chapters[2].status).toBe('draft');
  });

  it('appends parsed manuscript as new volumes when mode is new_volumes', async () => {
    const initial = parseManuscriptText('第1卷 初卷\n第1章 起\n开局正文。');
    const created = await importManuscriptAsNewProject(initial, {
      title: '多卷作品',
      lang: 'zh',
    });

    const extra = parseManuscriptText('第2卷 续卷\n第2章 承\n第二卷第一章。');
    const appended = await appendManuscriptToProject(created.project, extra, {
      mode: 'new_volumes',
    });

    expect(appended.project.volumes).toHaveLength(2);
    expect(appended.project.volumes[1].number).toBe(2);
    expect(appended.project.volumes[1].title).toBe('第2卷 续卷');
    expect(appended.project.chapters).toHaveLength(2);
    expect(appended.project.chapters[1].volumeId).toBe(appended.project.volumes[1].id);
    expect(appended.project.chapters[1].number).toBe(2);
  });
});
