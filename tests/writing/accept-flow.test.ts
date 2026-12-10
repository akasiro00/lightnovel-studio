import { beforeEach, describe, expect, it } from 'vitest';
import { ALL_DATA_TABLES, db } from '../../src/database/db';
import { createChapterContentCandidate } from '../../src/services/ai-candidate-helpers';
import { candidateService } from '../../src/services/candidate-service';
import { projectService } from '../../src/services/project-service';
import { appendSectionContent } from '../../src/services/section-writer';
import { versionService } from '../../src/services/version-service';
import { createProjectStore, type ProjectStore } from '../../src/store/project-store';
import type { ProjectSession } from '../../src/store/ProjectStoreContext';
import { newChapter, newProject, newScene, newVolume } from '../../src/storage';

function createSessionBackedStore(): { store: ProjectStore; session: ProjectSession } {
  let activeId: string | null = null;
  const checkpointContent = new Map<string, string>();
  const store = createProjectStore(
    {
      getAll: async () => {
        const summaries = await projectService.listSummaries();
        const loaded = await Promise.all(summaries.map(s => projectService.loadView(s.id)));
        return loaded.filter((p): p is NonNullable<typeof p> => Boolean(p));
      },
      getById: id => projectService.loadView(id),
      listSummaries: () => projectService.listSummaries(),
      save: async project => {
        const saved = await projectService.saveAggregate(project);
        const checkpointIds = new Map<string, string>();
        for (const chapter of project.chapters) {
          if (checkpointContent.get(chapter.id) !== chapter.content) {
            const versionId = await versionService.createAutoCheckpointIfNeeded(project.id, chapter.id);
            if (versionId) checkpointIds.set(chapter.id, versionId);
            checkpointContent.set(chapter.id, chapter.content);
          }
        }
        return checkpointIds.size
          ? {
              ...saved,
              chapters: saved.chapters.map(c => (
                checkpointIds.has(c.id) ? { ...c, currentVersionId: checkpointIds.get(c.id) } : c
              )),
            }
          : saved;
      },
      delete: id => projectService.softDelete(id),
      getActiveId: () => activeId,
      setActiveId: id => { activeId = id; },
    },
    (project, chapterId, reason, note) => versionService.createSnapshot(project, chapterId, reason, note),
  );

  const session: ProjectSession = {
    saveNow: store.saveNow,
    reload: store.reload,
    getCurrent: store.getCurrent,
    onError: error => { throw error; },
    runExclusive: async action => action(),
  };

  return { store, session };
}

beforeEach(async () => {
  await db.open();
  for (const table of ALL_DATA_TABLES) {
    await db.table(table).clear();
  }
});

describe('WritingPanel AI accept full roundtrip flow', () => {
  it('writes generated Japanese prose into blank chapter and exposes it after reload', async () => {
    const { store, session } = createSessionBackedStore();
    const project = newProject();
    project.title = '夜明けのプラットフォーム';
    project.lang = 'ja';
    const vol1 = newVolume(1, 1);
    const ch1 = newChapter(1, vol1.id);
    project.volumes = [vol1];
    project.chapters = [ch1];
    await projectService.saveAggregate(project);
    await store.load(project.id);

    const generated = '　窓の向こうで、バイクのエンジン音が遠ざかっていった。\n\n　机に置いたスマートフォンは、さっきから一度も震えていない。';
    const candidateId = await createChapterContentCandidate(
      session,
      project.id,
      ch1.id,
      'continue',
      generated,
      generated,
    );

    await session.runExclusive(async () => {
      await session.saveNow();
      await candidateService.accept(candidateId);
      await session.reload();
    });

    const reloaded = store.getCurrent();
    const chapter = reloaded?.chapters.find(c => c.id === ch1.id);
    expect(chapter).toBeDefined();
    expect(chapter?.content).toBe(generated);
    expect(chapter?.wordCount).toBeGreaterThan(0);
    expect(chapter?.status).toBe('draft');
    expect(chapter?.currentVersionId).toBeTruthy();

    const persistedCandidate = await candidateService.get(candidateId);
    expect(persistedCandidate?.status).toBe('accepted');
  });

  it('appends section prose with separator, marks target scene drafted, and persists deai rewrite', async () => {
    const { store, session } = createSessionBackedStore();
    const project = newProject();
    const vol1 = newVolume(1, 1);
    const sec1 = { ...newScene(), title: '第一节 集合', drafted: false };
    const sec2 = { ...newScene(), title: '第二节 交锋', drafted: false };
    const ch1 = newChapter(1, vol1.id);
    ch1.content = '　原有开头正文。';
    ch1.wordCount = 7;
    ch1.scenes = [sec1, sec2];
    project.volumes = [vol1];
    project.chapters = [ch1];
    await projectService.saveAggregate(project);
    await store.load(project.id);

    const newSectionText = '　新增第一部分正文内容。';
    const combined = appendSectionContent(ch1.content, newSectionText);
    const sectionCandidateId = await createChapterContentCandidate(
      session,
      project.id,
      ch1.id,
      'section_draft',
      combined,
      newSectionText,
      sec1.id,
    );

    await session.runExclusive(async () => {
      await session.saveNow();
      await candidateService.accept(sectionCandidateId);
      await session.reload();
    });

    const afterSection = store.getCurrent()!.chapters.find(c => c.id === ch1.id)!;
    expect(afterSection.content).toBe(combined);
    expect(afterSection.scenes.find(s => s.id === sec1.id)?.drafted).toBe(true);
    expect(afterSection.scenes.find(s => s.id === sec2.id)?.drafted).toBe(false);

    const polished = '　原有开头正文。\n\n◇\n\n　打磨去 AI 味后的第一部分正文。';
    const deaiCandidateId = await createChapterContentCandidate(
      session,
      project.id,
      ch1.id,
      'deai_polish',
      polished,
      '　打磨去 AI 味后的第一部分正文。',
      sec1.id,
    );

    await session.runExclusive(async () => {
      await session.saveNow();
      await candidateService.accept(deaiCandidateId);
      await session.reload();
    });

    const afterDeai = store.getCurrent()!.chapters.find(c => c.id === ch1.id)!;
    expect(afterDeai.content).toBe(polished);

    const versions = await versionService.listByChapter(ch1.id);
    expect(versions.some(v => v.reason === 'before_ai_rewrite')).toBe(true);
    expect(versions.some(v => v.reason === 'accepted_ai_draft' && v.content === polished)).toBe(true);
  });

  it('rejects stale candidate without overwriting manual edits', async () => {
    const { store, session } = createSessionBackedStore();
    const project = newProject();
    const vol1 = newVolume(1, 1);
    const ch1 = newChapter(1, vol1.id);
    ch1.content = '　初始内容。';
    ch1.wordCount = 5;
    project.volumes = [vol1];
    project.chapters = [ch1];
    await projectService.saveAggregate(project);
    await store.load(project.id);

    const candidateId = await createChapterContentCandidate(
      session,
      project.id,
      ch1.id,
      'continue',
      '　初始内容。\n\n　AI 续写内容。',
      '　AI 续写内容。',
    );

    // 模拟用户在接受前手动修改正文
    const current = store.getCurrent()!;
    store.update({
      ...current,
      chapters: current.chapters.map(c => (
        c.id === ch1.id ? { ...c, content: '　作者手动改写后的正文。', wordCount: 11 } : c
      )),
    });

    await expect(
      session.runExclusive(async () => {
        await session.saveNow();
        await candidateService.accept(candidateId);
        await session.reload();
      }),
    ).rejects.toThrow(/stale|发生变化|过期/);

    const latest = store.getCurrent()!.chapters.find(c => c.id === ch1.id)!;
    expect(latest.content).toBe('　作者手动改写后的正文。');
    expect((await candidateService.get(candidateId))?.status).toBe('stale');
  });
});
