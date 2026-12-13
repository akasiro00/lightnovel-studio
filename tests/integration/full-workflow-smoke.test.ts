import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ALL_DATA_TABLES, db } from '../../src/database/db';
import { ChatStore } from '../../src/database/chat-store';
import { backupService } from '../../src/services/backup-service';
import { candidateService } from '../../src/services/candidate-service';
import { applyChatPatchToProject } from '../../src/services/chat-service';
import { createDeaiConfigStore } from '../../src/services/deai-config-store';
import { projectService } from '../../src/services/project-service';
import { retrievalService } from '../../src/services/retrieval-service';
import { versionService } from '../../src/services/version-service';
import { newChapter, newCharacter, newProject, newVolume } from '../../src/storage';
import { analyzeAiFlavor } from '../../src/utils/deai-rules';

function memoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => { map.set(key, value); },
    removeItem: (key: string) => { map.delete(key); },
  };
}

beforeEach(async () => {
  await db.open();
  for (const table of ALL_DATA_TABLES) await db.table(table).clear();
});

afterEach(async () => {
  for (const project of await db.projects.toArray()) retrievalService.invalidateProject(project.id);
});

describe('Full novel creation smoke workflow', () => {
  it('runs planning -> candidate accept -> chapter draft -> de-AI polish -> chat patch -> backup roundtrip', async () => {
    // 1. 新建作品并保存基准
    const base = newProject();
    base.collaborationMode = 'smart';
    base.title = '蒸汽与星屑';
    base.summary = '在浮空城学园追寻失踪兄长的少女，揭开天穹背后的真相。';
    const vol1 = newVolume(1, 2);
    const ch1 = newChapter(1, vol1.id);
    const ch2 = newChapter(2, vol1.id);
    base.volumes = [vol1];
    base.chapters = [ch1, ch2];
    const savedBase = await projectService.saveAggregate(base);

    // 2. 模拟「创作引导」生成总纲 + 世界观 + 角色 + 卷纲 + 章纲快照并接受候选
    const hero = { ...newCharacter(), name: '艾琳', role: '女主' as const, speech: '语速偏快，偶尔口是心非' };
    const plannedSnapshot = {
      ...savedBase,
      storyOutline: '第一卷调查失踪案，最终引出天穹核心的真相。',
      world: {
        ...savedBase.world,
        overview: '悬浮在云海之上的学院都市，依赖星尘结晶供能。',
        era: '蒸汽炼金纪元',
        constraints: '手机, 互联网',
      },
      characters: [hero],
      volumes: [{ ...vol1, title: '第一卷：星屑学园', outline: '艾琳潜入钟楼档案室，发现兄长留下的星图。' }],
      chapters: [
        { ...ch1, title: '钟楼夜雨', summary: '艾琳冒雨潜入钟楼，撞见守夜人。' },
        { ...ch2, title: '星图密码', summary: '两人交易线索，星图指向禁区。' },
      ],
    };

    const planCandidate = await candidateService.create({
      projectId: savedBase.id,
      taskType: 'one_click_planning',
      targetType: 'outline',
      targetId: savedBase.id,
      baseProjectHash: savedBase.aggregateHash,
      payload: { kind: 'project_snapshot', project: plannedSnapshot },
    });
    await candidateService.accept(planCandidate.id);

    const afterPlan = (await projectService.loadView(savedBase.id))!;
    expect(afterPlan.storyOutline).toContain('天穹核心');
    expect(afterPlan.world.overview).toContain('星尘结晶');
    expect(afterPlan.characters).toHaveLength(1);
    expect(afterPlan.chapters[0].title).toBe('钟楼夜雨');

    // 3. 写入初稿正文（含明显 AI 味），通过候选接受并留存不可变版本
    const rawDraft = '夜雨落在青石板上。这不是一场普通的失踪，而是一股暖流涌上心头的宿命。值得注意的是，艾琳掏出手机看了一眼，这让她深刻体会到命运的齿轮正在转动。';
    const draftCandidate = await candidateService.create({
      projectId: afterPlan.id,
      taskType: 'chapter_draft',
      targetType: 'chapter',
      targetId: ch1.id,
      payload: { content: rawDraft, generatedText: rawDraft },
    });
    await candidateService.accept(draftCandidate.id);

    // 4. 去 AI 味体检（自动合并世界观禁用词 + 本作追加禁用词）→ 生成去味稿候选并接受
    const deaiStore = createDeaiConfigStore(memoryStorage());
    deaiStore.addBannedWords({ projectId: afterPlan.id }, '命运的齿轮');
    const effective = deaiStore.getEffective(afterPlan.id, afterPlan.lang, afterPlan.world.constraints);
    const beforeDeai = analyzeAiFlavor(rawDraft, effective.bannedWords, afterPlan.lang);
    expect(beforeDeai.totalHits).toBeGreaterThanOrEqual(4);

    const polishedDraft = '　　冷雨打湿了钟楼的铜铃。艾琳缩紧指节，把半张濡湿的星图按在胸口，抬头望向黑漆漆的塔顶。';
    const afterDeai = analyzeAiFlavor(polishedDraft, effective.bannedWords, afterPlan.lang);
    expect(afterDeai.totalHits).toBe(0);

    const deaiCandidate = await candidateService.create({
      projectId: afterPlan.id,
      taskType: 'deai_polish',
      targetType: 'chapter',
      targetId: ch1.id,
      payload: { content: polishedDraft, generatedText: polishedDraft },
    });
    await candidateService.accept(deaiCandidate.id);

    const versions = await versionService.listByChapter(ch1.id);
    expect(versions.length).toBeGreaterThanOrEqual(2);
    expect((await projectService.loadView(afterPlan.id))!.chapters[0].content).toBe(polishedDraft);

    // 5. 在创作讨论室记录对话，提炼角色修改补丁并通过快照候选应用
    const chatStore = new ChatStore(`smoke-chat-${crypto.randomUUID()}`);
    const chat = await chatStore.create(afterPlan.id, {
      title: '打磨艾琳角色弧线',
      scope: { kind: 'character', targetId: hero.id },
    });
    await chatStore.save({
      ...chat,
      messages: [
        { id: 'u1', role: 'user', content: '我想让艾琳不只是找哥哥，还要对学院制度有怀疑。', createdAt: Date.now() },
        { id: 'a1', role: 'assistant', content: '可以把她的 arc 改成从信任学院到发现秩序真相的幻灭与重构。', createdAt: Date.now() },
      ],
    });
    const latestProject = (await projectService.loadView(afterPlan.id))!;
    const patched = applyChatPatchToProject(
      latestProject,
      { kind: 'character_update', characterId: hero.id },
      { arc: '从笃信学园秩序到揭破天穹谎言并重建星航体系' },
    );
    expect(patched.nextProject.characters[0].speech).toBe('语速偏快，偶尔口是心非');

    const chatCandidate = await candidateService.create({
      projectId: latestProject.id,
      taskType: 'chat_apply_character_update',
      targetType: 'outline',
      targetId: hero.id,
      baseProjectHash: await projectService.getAggregateHash(latestProject.id),
      payload: { kind: 'project_snapshot', project: patched.nextProject },
    });
    await candidateService.accept(chatCandidate.id);

    const finalView = (await projectService.loadView(latestProject.id))!;
    expect(finalView.characters[0].arc).toContain('重建星航体系');
    expect(finalView.characters[0].speech).toBe('语速偏快，偶尔口是心非');

    // 6. 备份导出与回环解析校验
    const exported = await backupService.exportProject(finalView.id);
    const parsed = await backupService.parseBackup(JSON.stringify(exported));
    expect(parsed.preview.title).toBe('蒸汽与星屑');
    expect(parsed.preview.chapterCount).toBe(2);
    expect(parsed.preview.characterCount).toBe(1);
    expect(parsed.warnings).toEqual([]);
  });
});
