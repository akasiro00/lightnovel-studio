import { z } from 'zod';
import type { ChatMessageRecord, ChatScope } from '../database/chat-store';
import { extractJSON } from '../generation';
import { gen, type StreamDeltaCallback } from '../llm';
import { updateStoryOutline, updateVolumePlan } from '../planning';
import { newCharacter } from '../storage';
import type { ProjectSession } from '../store/ProjectStoreContext';
import type { Character, Project, WorldBuilding } from '../types';
import { capturePlanningBase, captureWritingBase, saveDraftCandidate, savePlanningCandidate } from './ai-candidate-helpers';
import { assertCollaboration } from './collaboration';

export type ChatApplyTarget =
  | { kind: 'chapter_append'; chapterId: string }
  | { kind: 'chapter_replace'; chapterId: string }
  | { kind: 'story_outline' }
  | { kind: 'world' }
  | { kind: 'character_update'; characterId: string }
  | { kind: 'character_create' }
  | { kind: 'volume_outline'; volumeId: string }
  | { kind: 'chapter_outline'; chapterId: string };

export interface FieldDiffItem {
  label: string;
  before: string;
  after: string;
}

export type StagedChatApplication =
  | {
    kind: 'chapter';
    candidateId: string;
    chapterId: string;
    mode: 'append' | 'replace';
    generatedText: string;
    beforeText: string;
    fullContent: string;
  }
  | {
    kind: 'snapshot';
    candidateId: string;
    summary: string;
    diffs: FieldDiffItem[];
    nextProject: Project;
  };

const nonEmptyOpt = z.string().trim().min(1).optional();

const storyOutlinePatchSchema = z.object({
  storyOutline: nonEmptyOpt,
  theme: nonEmptyOpt,
  emotionCurve: nonEmptyOpt,
  foreshadowing: nonEmptyOpt,
  summary: nonEmptyOpt,
}).strict();

const worldPatchSchema = z.object({
  overview: nonEmptyOpt,
  era: nonEmptyOpt,
  geography: nonEmptyOpt,
  organizations: nonEmptyOpt,
  magicSystem: nonEmptyOpt,
  constraints: nonEmptyOpt,
  notes: nonEmptyOpt,
}).strict();

const characterPatchSchema = z.object({
  name: nonEmptyOpt,
  role: z.enum(['主角', '女主', '反派', '配角', '其他']).optional(),
  age: nonEmptyOpt,
  gender: nonEmptyOpt,
  affiliation: nonEmptyOpt,
  outfit: nonEmptyOpt,
  personalityKeywords: nonEmptyOpt,
  publicFace: nonEmptyOpt,
  privateFace: nonEmptyOpt,
  strengths: nonEmptyOpt,
  weaknesses: nonEmptyOpt,
  speech: nonEmptyOpt,
  trauma: nonEmptyOpt,
  motivation: nonEmptyOpt,
  goal: nonEmptyOpt,
  arc: nonEmptyOpt,
  habits: nonEmptyOpt,
  likes: nonEmptyOpt,
  dislikes: nonEmptyOpt,
  notes: nonEmptyOpt,
}).strict();

const volumeOutlinePatchSchema = z.object({
  title: nonEmptyOpt,
  outline: nonEmptyOpt,
}).strict();

const chapterOutlinePatchSchema = z.object({
  title: nonEmptyOpt,
  summary: nonEmptyOpt,
}).strict();

const WORLD_FIELD_LABELS: Record<keyof WorldBuilding, string> = {
  overview: '世界整体概述',
  era: '时代背景',
  geography: '地理环境',
  organizations: '势力组织',
  magicSystem: '能力/魔法体系',
  constraints: '时代禁用词与限制',
  notes: '补充设定',
};

const STORY_FIELD_LABELS: Record<'storyOutline' | 'theme' | 'emotionCurve' | 'foreshadowing' | 'summary', string> = {
  summary: '作品简介',
  storyOutline: '故事总纲',
  theme: '主题表达',
  emotionCurve: '情感曲线',
  foreshadowing: '全书伏笔',
};

const CHAR_FIELD_LABELS: Partial<Record<keyof Character, string>> = {
  name: '姓名',
  role: '定位',
  age: '年龄',
  gender: '性别',
  affiliation: '所属势力',
  outfit: '着装外观',
  personalityKeywords: '性格关键词',
  publicFace: '外在表现',
  privateFace: '真实内心',
  strengths: '优势特长',
  weaknesses: '弱点缺陷',
  speech: '口调与人称',
  trauma: '创伤过往',
  motivation: '核心动机',
  goal: '个人目标',
  arc: '成长弧线',
  habits: '习惯动作',
  likes: '喜好',
  dislikes: '厌恶',
  notes: '补充备注',
};

function clipText(value: string, maxChars: number): string {
  const clean = value.trim();
  if (clean.length <= maxChars) return clean;
  return `${clean.slice(0, maxChars)}\n…（已截断，共 ${clean.length} 字）`;
}

export function buildChatSystemPrompt(project: Project, scope: ChatScope): string {
  const isJa = project.lang === 'ja';
  const editorOnly = project.collaborationMode === 'editor';
  const charBriefs = project.characters.length
    ? project.characters.map(c => `- ${c.name}（${c.role}）：${c.personalityKeywords || c.publicFace || '待补充'}；口調/口调：${c.speech || '未定'}`).join('\n')
    : '暂无角色';
  const volumeBriefs = project.volumes.length
    ? project.volumes.map(v => `- 第${v.number}卷 ${v.title}：${clipText(v.outline || '未填写卷纲', 260)}`).join('\n')
    : '暂无分卷';

  let scopeBlock = '';
  if (scope.kind === 'world') {
    scopeBlock = `【当前讨论范围：世界观设定】
- 概述：${project.world.overview || '未定'}
- 时代：${project.world.era || '未定'}
- 地理：${project.world.geography || '未定'}
- 势力：${project.world.organizations || '未定'}
- 体系：${project.world.magicSystem || '未定'}
- 禁忌限制：${project.world.constraints || '无'}
- 备注：${project.world.notes || '无'}
- 故事总纲摘要：${clipText(project.storyOutline || project.summary || '未定', 600)}`;
  } else if (scope.kind === 'character') {
    const target = project.characters.find(c => c.id === scope.targetId);
    scopeBlock = target
      ? `【当前讨论范围：角色「${target.name}」】
- 定位：${target.role} | 年龄：${target.age || '未定'} | 势力：${target.affiliation || '未定'}
- 性格关键词：${target.personalityKeywords || '未定'} | 表里反差：${target.publicFace || '—'} / ${target.privateFace || '—'}
- 口调与人称：${target.speech || '未定'}
- 动机与目标：${target.motivation || '—'} -> ${target.goal || '—'} | 成长弧线：${target.arc || '—'}
- 创伤/弱点/习惯：${target.trauma || '—'} / ${target.weaknesses || '—'} / ${target.habits || '—'}
- 备注：${target.notes || '无'}
- 世界观摘要：${clipText(project.world.overview || '未定', 400)}`
      : `【当前讨论范围：全部角色设计】\n${charBriefs}\n【世界观摘要】${clipText(project.world.overview || '未定', 400)}`;
  } else if (scope.kind === 'volume') {
    const volume = project.volumes.find(v => v.id === scope.targetId) ?? project.volumes[0];
    if (volume) {
      const chapters = project.chapters.filter(c => c.volumeId === volume.id);
      const chapterList = chapters.length
        ? chapters.map(c => `  · 第${c.number}章 ${c.title}：${clipText(c.summary || '无章纲', 140)}`).join('\n')
        : '  · 本卷暂无章节';
      scopeBlock = `【当前讨论范围：第${volume.number}卷「${volume.title}」】
- 卷纲：${volume.outline || '未填写'}
- 下属章节：
${chapterList}
- 故事总纲摘要：${clipText(project.storyOutline || '未填写', 600)}`;
    } else {
      scopeBlock = `【当前讨论范围：分卷规划】\n${volumeBriefs}`;
    }
  } else if (scope.kind === 'chapter') {
    const chapter = project.chapters.find(c => c.id === scope.targetId) ?? project.chapters[0];
    if (chapter) {
      const volume = project.volumes.find(v => v.id === chapter.volumeId);
      const scenes = chapter.scenes.length
        ? chapter.scenes.map((s, idx) => `  · 场景${idx + 1} ${s.title || ''}（POV：${s.pov || '未定'}）：${s.events || s.objective || ''}`).join('\n')
        : '  · 暂无场景卡';
      const contentExcerpt = chapter.content.trim()
        ? clipText(chapter.content.slice(-6000), 6000)
        : '（本章尚无正文）';
      scopeBlock = `【当前讨论范围：第${chapter.number}章「${chapter.title}」】
- 所属分卷：${volume ? `第${volume.number}卷 ${volume.title}` : '未分卷'}（卷纲：${clipText(volume?.outline || '无', 300)}）
- 章纲摘要：${chapter.summary || '未填写'}
- 场景设计：
${scenes}
- 时代禁用词：${project.world.constraints || '无'}
- 角色速查：\n${charBriefs}
- 当前正文节选：
${contentExcerpt}`;
    } else {
      scopeBlock = `【当前讨论范围：章节正文讨论】\n故事总纲：${clipText(project.storyOutline || '未填写', 600)}`;
    }
  } else {
    scopeBlock = `【当前讨论范围：全书总纲与整体构思】
- 作品简介：${project.summary || '未填写'}
- 主题与情感曲线：${project.theme || '未定'} / ${project.emotionCurve || '未定'}
- 核心伏笔：${project.foreshadowing || '未填写'}
- 故事总纲：${clipText(project.storyOutline || '未填写', 1800)}
- 世界观：${clipText(project.world.overview || '未填写', 400)}（禁用词：${project.world.constraints || '无'}）
- 主要角色：\n${charBriefs}
- 分卷规划：\n${volumeBriefs}`;
  }

  if (isJa) {
    return `あなたはライトノベル創作の優秀な編集者・壁打ち相手です。作家（ユーザー）と複数ターンの対話を通じて、設定・プロット・キャラクター・文体のアイデアを一緒に磨き上げてください。

${editorOnly ? '【編集陪写モード】完成稿やそのまま適用できる設定変更は代筆しないでください。質問、問題箇所、選択肢と改善提案を返してください。' : ''}

【対話の進め方】
1. 会話中は JSON を出力せず、自然な日本語で具体的に議論・提案・違和感の指摘をすること
2. 作者の意図が固まるまで先走って完成原稿を押し付けず、選択肢・メリットデメリット・矛盾点をわかりやすく提示すること
3. 常に作品既存の設定・キャラの口調・世界制約（禁止語）を尊重すること

【作品情報】${project.title}（${project.genre}）
${scopeBlock}`;
  }

  return `你是一位经验丰富的轻小说策划编辑与创作搭档。请通过多轮对话，陪作者一起构思、推敲和打磨剧情、角色、世界观或章节写法，而不是草率直接给一锤子定音的模板稿。
${editorOnly ? '【编辑陪写模式】不得代写可直接应用的正文或设定。只给出问题、证据位置、可选方向和修改建议。' : ''}

【讨论原则】
1. 讨论阶段直接用自然中文交流，不要输出 JSON 代码块；${editorOnly ? '只讨论结构、冲突、动机、伏笔与取舍建议' : '除非作者明确要求试写一段，否则优先讨论结构、冲突、动机、伏笔与取舍建议'}
2. 多给出可比较的 2-3 个思路及其利弊/后续连锁影响，及时指出与现有设定、角色口调或时代禁用词冲突的地方
3. 严守作品既有事实与人物认知边界，后续作者点击「应用讨论结果」时才会从对话共识中正式落地改动

【作品】${project.title}（${project.genre}）
${scopeBlock}`;
}

export function formatTranscriptForExtraction(messages: ChatMessageRecord[], maxTurns = 18): string {
  const valid = messages.filter(m => m.content.trim());
  const sliced = valid.slice(-maxTurns);
  return sliced
    .map(m => `${m.role === 'user' ? '【作者】' : '【AI编辑】'}\n${m.content.trim()}`)
    .join('\n\n---\n\n');
}

export function applyChatPatchToProject(
  project: Project,
  target: Exclude<ChatApplyTarget, { kind: 'chapter_append' | 'chapter_replace' }>,
  patch: unknown,
): { nextProject: Project; summary: string; diffs: FieldDiffItem[] } {
  assertCollaboration(project, 'plan');
  const diffs: FieldDiffItem[] = [];

  if (target.kind === 'story_outline') {
    const parsed = storyOutlinePatchSchema.parse(patch);
    let working = project;
    const patchUpdates: Partial<Pick<Project, 'summary' | 'theme' | 'emotionCurve' | 'foreshadowing'>> = {};

    if (parsed.storyOutline !== undefined && parsed.storyOutline !== project.storyOutline) {
      diffs.push({ label: STORY_FIELD_LABELS.storyOutline, before: project.storyOutline, after: parsed.storyOutline });
      working = updateStoryOutline(working, parsed.storyOutline);
    }
    for (const key of ['summary', 'theme', 'emotionCurve', 'foreshadowing'] as const) {
      const nextVal = parsed[key];
      if (nextVal !== undefined && nextVal !== project[key]) {
        diffs.push({ label: STORY_FIELD_LABELS[key], before: project[key], after: nextVal });
        patchUpdates[key] = nextVal;
      }
    }
    if (!diffs.length) throw new Error('未能从讨论中提炼出与当前总纲不同的新内容');
    return {
      nextProject: { ...working, ...patchUpdates },
      summary: `更新总纲相关字段（${diffs.map(d => d.label).join('、')}）`,
      diffs,
    };
  }

  if (target.kind === 'world') {
    const parsed = worldPatchSchema.parse(patch);
    const nextWorld: WorldBuilding = { ...project.world };
    for (const key of Object.keys(WORLD_FIELD_LABELS) as (keyof WorldBuilding)[]) {
      const nextVal = parsed[key];
      if (nextVal !== undefined && nextVal !== project.world[key]) {
        diffs.push({ label: WORLD_FIELD_LABELS[key], before: project.world[key], after: nextVal });
        nextWorld[key] = nextVal;
      }
    }
    if (!diffs.length) throw new Error('未能从讨论中提炼出世界观新变更');
    return {
      nextProject: { ...project, world: nextWorld },
      summary: `更新世界观（${diffs.map(d => d.label).join('、')}）`,
      diffs,
    };
  }

  if (target.kind === 'character_update') {
    const existing = project.characters.find(c => c.id === target.characterId);
    if (!existing) throw new Error('目标角色不存在');
    const parsed = characterPatchSchema.parse(patch);
    const updatedChar: Character = { ...existing };
    for (const key of Object.keys(CHAR_FIELD_LABELS) as (keyof Character)[]) {
      const nextVal = parsed[key as keyof typeof parsed];
      if (nextVal !== undefined && nextVal !== existing[key]) {
        diffs.push({
          label: `${existing.name} · ${CHAR_FIELD_LABELS[key]}`,
          before: String(existing[key] ?? ''),
          after: String(nextVal),
        });
        (updatedChar as unknown as Record<string, unknown>)[key] = nextVal;
      }
    }
    if (!diffs.length) throw new Error('未能从讨论中提炼出角色的新修改');
    return {
      nextProject: {
        ...project,
        characters: project.characters.map(c => (c.id === existing.id ? updatedChar : c)),
      },
      summary: `更新角色「${updatedChar.name}」（${diffs.length} 项）`,
      diffs,
    };
  }

  if (target.kind === 'character_create') {
    const parsed = characterPatchSchema.parse(patch);
    if (!parsed.name) throw new Error('创建新角色需要讨论后确定角色姓名');
    const created: Character = { ...newCharacter(), ...parsed };
    for (const key of Object.keys(CHAR_FIELD_LABELS) as (keyof Character)[]) {
      const val = parsed[key as keyof typeof parsed];
      if (val !== undefined) {
        diffs.push({ label: CHAR_FIELD_LABELS[key] || String(key), before: '', after: String(val) });
      }
    }
    return {
      nextProject: { ...project, characters: [...project.characters, created] },
      summary: `新增角色「${created.name}」`,
      diffs,
    };
  }

  if (target.kind === 'volume_outline') {
    const volume = project.volumes.find(v => v.id === target.volumeId);
    if (!volume) throw new Error('目标分卷不存在');
    const parsed = volumeOutlinePatchSchema.parse(patch);
    if (parsed.title !== undefined && parsed.title !== volume.title) {
      diffs.push({ label: `第${volume.number}卷标题`, before: volume.title, after: parsed.title });
    }
    if (parsed.outline !== undefined && parsed.outline !== volume.outline) {
      diffs.push({ label: `第${volume.number}卷卷纲`, before: volume.outline, after: parsed.outline });
    }
    if (!diffs.length) throw new Error('未能从讨论中提炼出分卷的新变更');
    const nextProject = updateVolumePlan(project, volume.id, {
      ...(parsed.title !== undefined ? { title: parsed.title } : {}),
      ...(parsed.outline !== undefined ? { outline: parsed.outline } : {}),
    });
    return {
      nextProject,
      summary: `更新第${volume.number}卷规划`,
      diffs,
    };
  }

  const chapter = project.chapters.find(c => c.id === target.chapterId);
  if (!chapter) throw new Error('目标章节不存在');
  const parsed = chapterOutlinePatchSchema.parse(patch);
  if (parsed.title !== undefined && parsed.title !== chapter.title) {
    diffs.push({ label: `第${chapter.number}章标题`, before: chapter.title, after: parsed.title });
  }
  if (parsed.summary !== undefined && parsed.summary !== chapter.summary) {
    diffs.push({ label: `第${chapter.number}章章纲`, before: chapter.summary, after: parsed.summary });
  }
  if (!diffs.length) throw new Error('未能从讨论中提炼出章节规划的新变更');
  return {
    nextProject: {
      ...project,
      chapters: project.chapters.map(c => (c.id === chapter.id
        ? {
          ...c,
          ...(parsed.title !== undefined ? { title: parsed.title } : {}),
          ...(parsed.summary !== undefined ? { summary: parsed.summary } : {}),
          outlineStale: false,
        }
        : c)),
    },
    summary: `更新第${chapter.number}章章纲`,
    diffs,
  };
}

function buildExtractionPrompt(
  project: Project,
  transcript: string,
  target: ChatApplyTarget,
  extraNote?: string,
): string {
  const noteBlock = extraNote?.trim() ? `\n【作者补充应用指示】${extraNote.trim()}` : '';

  if (target.kind === 'chapter_append' || target.kind === 'chapter_replace') {
    const chapter = project.chapters.find(c => c.id === target.chapterId);
    if (!chapter) throw new Error('目标章节不存在');
    const tail = chapter.content.trim() ? clipText(chapter.content.slice(-2500), 2500) : '（当前尚无正文）';
    const isJa = project.lang === 'ja';
    if (isJa) {
      return `以下は作者と編集者の創作ミーティング記録です。合意された内容を第${chapter.number}章「${chapter.title}」の本文（${target.kind === 'chapter_append' ? '既存末尾への続き' : '本章全体の書き直し'}）として直接書き起こしてください。
【既存章あらすじ】${chapter.summary || 'なし'}
【時代禁止語】${project.world.constraints || 'なし'}
【既存本文（参考）】\n${tail}
【議論ログ】\n${transcript}${noteBlock}
【厳守】解説やメタ発言は出力せず、小説本文のみを出力すること。`;
    }
    return `以下是作者与 AI 编辑的多轮创作讨论记录。请严格把双方已经拍板敲定的共识，写成为第${chapter.number}章「${chapter.title}」的小说正文（模式：${target.kind === 'chapter_append' ? '承接现有正文结尾继续写' : '重写整章正文'}）。

【本章章纲】${chapter.summary || '无'}
【时代禁用词】${project.world.constraints || '无'}
【现有正文结尾参考】
${tail}

【讨论记录】
${transcript}${noteBlock}

【输出红线】
只输出纯净的小说正文，不要输出任何开场白、修改说明、标题或引用符号：`;
  }

  let schemaDesc = '';
  let currentData = '';
  if (target.kind === 'story_outline') {
    schemaDesc = '允许字段（只输出本次讨论确定要修改的字段）：storyOutline, theme, emotionCurve, foreshadowing, summary';
    currentData = JSON.stringify({
      summary: project.summary,
      theme: project.theme,
      emotionCurve: project.emotionCurve,
      foreshadowing: project.foreshadowing,
      storyOutline: clipText(project.storyOutline, 1500),
    });
  } else if (target.kind === 'world') {
    schemaDesc = '允许字段（只输出有调整或新增信息的字段）：overview, era, geography, organizations, magicSystem, constraints, notes';
    currentData = JSON.stringify(project.world);
  } else if (target.kind === 'character_update') {
    const c = project.characters.find(item => item.id === target.characterId);
    if (!c) throw new Error('目标角色不存在');
    schemaDesc = '允许字段（只输出有调整的字段）：name, role(主角/女主/反派/配角/其他), age, gender, affiliation, outfit, personalityKeywords, publicFace, privateFace, strengths, weaknesses, speech, trauma, motivation, goal, arc, habits, likes, dislikes, notes';
    currentData = JSON.stringify({
      name: c.name, role: c.role, personalityKeywords: c.personalityKeywords,
      publicFace: c.publicFace, privateFace: c.privateFace, speech: c.speech,
      motivation: c.motivation, goal: c.goal, arc: c.arc, notes: c.notes,
    });
  } else if (target.kind === 'character_create') {
    schemaDesc = '必填 name，可选字段：role(主角/女主/反派/配角/其他), age, gender, affiliation, outfit, personalityKeywords, publicFace, privateFace, strengths, weaknesses, speech, trauma, motivation, goal, arc, habits, likes, dislikes, notes';
    currentData = '新建角色';
  } else if (target.kind === 'volume_outline') {
    const v = project.volumes.find(item => item.id === target.volumeId);
    if (!v) throw new Error('目标分卷不存在');
    schemaDesc = '允许字段（只输出有调整的字段）：title, outline';
    currentData = JSON.stringify({ title: v.title, outline: v.outline });
  } else {
    const c = project.chapters.find(item => item.id === target.chapterId);
    if (!c) throw new Error('目标章节不存在');
    schemaDesc = '允许字段（只输出有调整的字段）：title, summary';
    currentData = JSON.stringify({ title: c.title, summary: c.summary });
  }

  return `请从下面的多轮创作讨论记录中，提取作者与 AI 最终达成共识的设定修改，输出为一个严格的 JSON 对象补丁。
【目标】${target.kind}
【${schemaDesc}】
【当前原始值参考】${currentData}

【讨论记录】
${transcript}${noteBlock}

要求：
1. 只输出讨论明确敲定需要改动或新增的字段；未讨论到的字段不要放进 JSON，严禁输出空字符串覆盖已有信息。
2. 只输出合法 JSON 对象，不要 markdown 以外的多余文字：`;
}

export async function stageChatApplication(params: {
  project: Project;
  session: ProjectSession;
  messages: ChatMessageRecord[];
  target: ChatApplyTarget;
  extraNote?: string;
  signal?: AbortSignal;
  onDelta?: StreamDeltaCallback;
}): Promise<StagedChatApplication> {
  const { project, session, messages, target, extraNote, signal, onDelta } = params;
  const intent = target.kind === 'chapter_append' || target.kind === 'chapter_replace' ? 'draft' : 'plan';
  const current = session.getCurrent();
  assertCollaboration(current?.id === project.id ? current : project, intent);
  const transcript = formatTranscriptForExtraction(messages);
  if (!transcript.trim()) throw new Error('当前对话尚无有效内容可应用');

  await session.saveNow();

  if (target.kind === 'chapter_append' || target.kind === 'chapter_replace') {
    const chapter = project.chapters.find(c => c.id === target.chapterId);
    if (!chapter) throw new Error('目标章节不存在');
    const base = await captureWritingBase(project.id, chapter);
    const prompt = buildExtractionPrompt(project, transcript, target, extraNote);
    const raw = await gen(prompt, 4096, signal, onDelta, 'chat');
    const generatedText = raw.trim();
    if (!generatedText) throw new Error('AI 未生成有效正文');
    const fullContent = target.kind === 'chapter_replace'
      ? generatedText
      : (chapter.content.trim() ? `${chapter.content}\n\n${generatedText}` : generatedText);
    const candidateId = await saveDraftCandidate(session, base, 'chat_apply_chapter', fullContent, generatedText);
    return {
      kind: 'chapter',
      candidateId,
      chapterId: chapter.id,
      mode: target.kind === 'chapter_replace' ? 'replace' : 'append',
      generatedText,
      beforeText: target.kind === 'chapter_replace' ? chapter.content : '',
      fullContent,
    };
  }

  const base = await capturePlanningBase(session, project);
  const prompt = buildExtractionPrompt(project, transcript, target, extraNote);
  const raw = await gen(prompt, 4096, signal, onDelta, 'chat');
  const parsedPatch = extractJSON(raw);
  const { nextProject, summary, diffs } = applyChatPatchToProject(project, target, parsedPatch);
  const targetId = target.kind === 'character_update'
    ? target.characterId
    : target.kind === 'volume_outline'
      ? target.volumeId
      : target.kind === 'chapter_outline'
        ? target.chapterId
        : project.id;

  const candidateId = await savePlanningCandidate(session, nextProject, `chat_apply_${target.kind}`, base, undefined, targetId);
  return {
    kind: 'snapshot',
    candidateId,
    summary,
    diffs,
    nextProject,
  };
}
