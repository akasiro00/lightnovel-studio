import { gen } from '../llm';
import {
  coerceText,
  contextBuilderPrompt,
  extractJSON,
  genWithContext,
  stripChapterHeading,
  unwrapArray,
  type StreamDeltaCallback,
  type WritingRequestOptions,
} from '../generation';
import type { Chapter, Project, Scene } from '../types';
import type { ContextPack } from '../v2-types';
import {
  bookProgress,
  getEffectiveChapterTargetLength,
  getRecommendedSectionCount,
  getWritingMode,
  isWebFinaleUnlocked,
  promptUnitLabels,
} from '../utils/writing-mode';

export const SECTION_SEPARATOR = '\n\n◇\n\n';

export interface SectionPlanItem {
  title: string;
  location: string;
  time: string;
  pov: string;
  characters: string;
  objective: string;
  conflict: string;
  turn: string;
  outcome: string;
  events: string;
  emotion: string;
  keyDialogue: string;
  foreshadowing: string;
  targetLength: number;
}

export interface DraftSectionOptions {
  instruction?: string;
  disclosure?: 'pov_only' | 'pov_plus_tagged' | 'omniscient';
  povEntityId?: string;
  prevChapterContent?: string;
  recentChapterSummaries?: string[];
  onDelta?: StreamDeltaCallback;
  promptDirectives?: string;
  timeOverride?: WritingRequestOptions;
}

export function stripSectionHeading(text: string): string {
  return stripChapterHeading(text);
}

/**
 * 为长篇正文与推理思考模式预留充足的输出 token 上限。
 */
export function computeProseMaxTokens(targetLength: number, isJa: boolean): number {
  return Math.min(32768, Math.max(6000, Math.ceil(targetLength * (isJa ? 3.2 : 3.0)) + 2048));
}

function buildProsePaceHint(project: Project): string {
  const isJa = project.lang === 'ja';
  const progress = bookProgress(project);
  const locked = getWritingMode(project) === 'web' && !isWebFinaleUnlocked(project);
  const lockHint = locked
    ? (isJa ? '（物語全体をここで完結させないこと）' : '（当前未解锁完结篇，不要在本话提前完结全书）')
    : '';
  return isJa
    ? `\n\n【本話のペース参考】${progress.reason}。${progress.advice}${lockHint}`
    : `\n\n【本话节奏参考】${progress.reason}。${progress.advice}${lockHint}`;
}

export function appendSectionContent(existingContent: string, sectionText: string): string {
  const cleanSection = sectionText.trim();
  const cleanExisting = existingContent.trimEnd();
  if (!cleanExisting.trim()) return cleanSection;
  if (!cleanSection) return cleanExisting;
  return `${cleanExisting}${SECTION_SEPARATOR}${cleanSection}`;
}

function uniqueCharacter(project: Project, name: string) {
  const matches = project.characters.filter(c => name && c.name.trim() === name);
  return matches.length === 1 ? matches[0] : undefined;
}

function matchCharacterIds(project: Project, rawNames: string): { participantEntityIds: string[] } {
  const names = rawNames
    .split(/[、，,/＆&]+/)
    .map(s => s.trim())
    .filter(Boolean);
  const participantEntityIds: string[] = [];
  for (const name of names) {
    const matched = uniqueCharacter(project, name);
    if (matched && !participantEntityIds.includes(matched.id)) {
      participantEntityIds.push(matched.id);
    }
  }
  return { participantEntityIds };
}

export function mergeChapterSections(
  project: Project,
  chapterId: string,
  plannedSections: SectionPlanItem[],
): Project {
  const targetChapter = project.chapters.find(c => c.id === chapterId);
  if (!targetChapter) throw new Error('目标章节不存在，无法合并拆节结果');
  const draftedScenes = (targetChapter.scenes || []).filter(scene => Boolean(scene.drafted));
  const newScenes: Scene[] = plannedSections.map(item => {
    const povName = item.pov.trim();
    const povChar = uniqueCharacter(project, povName);
    const { participantEntityIds } = matchCharacterIds(project, `${item.characters}、${item.pov}`);
    return {
      id: crypto.randomUUID(),
      title: item.title,
      location: item.location,
      time: item.time,
      pov: item.pov,
      characters: item.characters,
      events: item.events,
      emotion: item.emotion,
      keyDialogue: item.keyDialogue,
      foreshadowing: item.foreshadowing,
      objective: item.objective,
      conflict: item.conflict,
      turn: item.turn,
      outcome: item.outcome,
      ...(povChar ? { povEntityId: povChar.id } : {}),
      ...(participantEntityIds.length ? { participantEntityIds } : {}),
      targetLength: item.targetLength,
      drafted: false,
    };
  });

  return {
    ...project,
    chapters: project.chapters.map(chapter => (
      chapter.id === chapterId
        ? { ...chapter, scenes: [...draftedScenes, ...newScenes] }
        : chapter
    )),
  };
}

export function buildSectionPlanPrompt(
  project: Project,
  chapter: Chapter,
  options?: { sectionCount?: number; chapterTargetLength?: number },
): string {
  const isJa = project.lang === 'ja';
  const mode = getWritingMode(project);
  const units = promptUnitLabels(mode, project.lang);
  const volume = (project.volumes || []).find(v => v.id === chapter.volumeId);
  const effectiveTarget = Math.max(
    500,
    Math.round(options?.chapterTargetLength ?? getEffectiveChapterTargetLength(project)),
  );
  const draftedScenes = (chapter.scenes || []).filter(s => Boolean(s.drafted));
  const draftedTotal = draftedScenes.reduce((sum, s) => sum + (s.targetLength ?? 0), 0);
  const remainingTarget = Math.max(500, effectiveTarget - draftedTotal);
  const totalSectionTarget = Math.max(
    1,
    Math.min(12, Math.trunc(options?.sectionCount ?? getRecommendedSectionCount(effectiveTarget, project.lang))),
  );
  const neededCount = Math.max(1, totalSectionTarget - draftedScenes.length);
  const avgLength = Math.max(400, Math.round(remainingTarget / neededCount));

  const charList = project.characters
    .map(c => `${c.name}（${c.role}）：${c.personalityKeywords}；${c.motivation}`)
    .join('\n');

  const draftedInfo = draftedScenes.length
    ? draftedScenes.map((s, idx) => `${idx + 1}. 「${s.title}」（${s.targetLength ?? avgLength}字）：${s.events || s.outcome || '執筆済み'}`).join('\n')
    : (isJa ? '（なし）' : '（无）');

  if (isJa) {
    return `あなたはプロのライトノベル構成編集者です。以下の第${chapter.number}${units.chapter}を、長文崩壊を防ぐため ${neededCount} 個の独立した「${units.section}（シーン）」に分割してください。

【物語総綱／メインプロット】\n${project.storyOutline?.trim() || '（未設定）'}
【現在の${units.volume}綱】\n${volume?.outline?.trim() || '（未設定）'}
【第${chapter.number}${units.chapter}「${chapter.title}」のあらすじ】\n${chapter.summary?.trim() || '（未設定）'}
【主要人物】\n${charList || '（未設定）'}
【執筆済みの${units.section}（変更不可・これより続きのみ設計）】\n${draftedInfo}

【分割ルール】
1. これから新規に生成する ${neededCount} ${units.section} のみを出力すること（既執筆${units.section}は含めない）。
2. 各${units.section}の targetLength の合計が約 ${remainingTarget} 字（1${units.section}あたり約 ${avgLength} 字目安、全体で約 ${effectiveTarget} 字）になるよう配分すること。
3. 各${units.section}に必ず明確な目標（objective）・対立（conflict）・転換（turn）・到達点（outcome）を持たせ、次の${units.section}の内容を先取りしないこと。
4. JSON配列のみ出力（${neededCount}件）：
[{"title":"節タイトル","location":"場所","time":"時刻・時間帯","pov":"視点人物名","characters":"登場人物（、区切り）","objective":"この節の目的","conflict":"中心対立・障壁","turn":"転換点","outcome":"この節の到達状態（ここで止める）","events":"具体的な出来事","emotion":"感情の動き・山場","keyDialogue":"印象的な台詞案","foreshadowing":"伏線の設置または回収","targetLength":${avgLength}}]`;
  }

  return `你是专业轻小说结构编辑。为了防止 AI 一次性写太长导致后期注水或跑偏，请把第${chapter.number}${units.chapter}《${chapter.title}》拆分为 ${neededCount} 个依次推进的「${units.section}（场景）」。

【${mode === 'web' ? '连载主线' : '故事总纲'}】\n${project.storyOutline?.trim() || '（未设置）'}
【当前${units.volume}纲】\n${volume?.outline?.trim() || '（未设置）'}
【第${chapter.number}${units.chapter}《${chapter.title}》${units.chapter}纲】\n${chapter.summary?.trim() || '（未设置）'}
【主要角色】\n${charList || '（未设置）'}
【已写完并锁定的${units.section}（只需拆分接下来的未写部分）】\n${draftedInfo}

【拆节要求】
1. 只输出剩余尚未写作的 ${neededCount} 个${units.section}，不要重复上面已写完的${units.section}。
2. 这 ${neededCount} 个${units.section}的 targetLength 之和应接近 ${remainingTarget} 字（每${units.section}约 ${avgLength} 字，全${units.chapter}总目标约 ${effectiveTarget} 字）。
3. 每${units.section}必须有清晰的起止边界：目标（objective）、冲突（conflict）、转折（turn）与落点（outcome），各${units.section}事件衔接紧密且边界清晰。
4. 只输出严格合法的 JSON 数组（共 ${neededCount} 项）：
[{"title":"节标题","location":"地点","time":"时间","pov":"视角人物","characters":"出场人物（用、分隔）","objective":"本节目标","conflict":"阻碍/冲突","turn":"转折点","outcome":"本节结束状态（写到这里停下）","events":"具体发生事件","emotion":"情绪起伏/高潮","keyDialogue":"关键台词参考","foreshadowing":"埋下或回收的伏笔","targetLength":${avgLength}}]`;
}

export async function generateChapterSections(
  project: Project,
  chapter: Chapter,
  options?: { sectionCount?: number; chapterTargetLength?: number },
): Promise<SectionPlanItem[]> {
  if (!chapter.summary?.trim() && !(chapter.scenes?.length)) {
    throw new Error('请先生成或填写本章节大纲，再进行 AI 拆节');
  }
  const effectiveTarget = Math.max(
    500,
    Math.round(options?.chapterTargetLength ?? getEffectiveChapterTargetLength(project)),
  );
  const draftedScenes = (chapter.scenes || []).filter(s => Boolean(s.drafted));
  const totalSections = Math.max(
    1,
    Math.min(12, Math.trunc(options?.sectionCount ?? getRecommendedSectionCount(effectiveTarget, project.lang))),
  );
  const neededCount = Math.max(1, totalSections - draftedScenes.length);
  const fallbackLength = Math.max(500, Math.round(Math.max(500, effectiveTarget - draftedScenes.reduce((s, item) => s + (item.targetLength ?? 0), 0)) / neededCount));

  const prompt = buildSectionPlanPrompt(project, chapter, options);
  const raw = await gen(prompt, 8192, undefined, undefined, 'planning');
  const parsed = extractJSON(raw);
  const list = unwrapArray(parsed, ['sections', 'scenes', 'items', 'data']);
  if (!list || !list.length) {
    throw new Error('AI 拆节结果为空或格式不正确，请重试');
  }
  return list.map((entry, idx) => {
    const obj = (entry && typeof entry === 'object' ? entry : {}) as Record<string, unknown>;
    const rawTarget = Number(obj.targetLength);
    const targetLength = Number.isFinite(rawTarget) && rawTarget >= 300
      ? Math.min(50000, Math.round(rawTarget))
      : fallbackLength;
    return {
      title: coerceText(obj.title) || `第${draftedScenes.length + idx + 1}节`,
      location: coerceText(obj.location),
      time: coerceText(obj.time),
      pov: coerceText(obj.pov),
      characters: coerceText(obj.characters, '、'),
      objective: coerceText(obj.objective),
      conflict: coerceText(obj.conflict),
      turn: coerceText(obj.turn),
      outcome: coerceText(obj.outcome),
      events: coerceText(obj.events),
      emotion: coerceText(obj.emotion),
      keyDialogue: coerceText(obj.keyDialogue),
      foreshadowing: coerceText(obj.foreshadowing),
      targetLength,
    };
  });
}

function buildWebPacingBlock(isJa: boolean): string {
  if (isJa) {
    return `
【Web 連載リズム特別ルール（厳守）】
1. 冒頭の掴み：最初の3行以内に出来事や会話に入り、長い状況説明や前回のおさらいを置かない。
2. テンポ：スマートフォンでの読みやすさを意識し、段落を短めに保ち（1段落2〜3文目安）、会話と動きを多くする。
3. 推進力：必ず明確な状況進展・情報の開示・カタルシス（小見せ場）を含める。
4. 引き（クリフハンガー）：末尾は次の展開が気になる疑問・新事態・決定的な一言で切る。`;
  }
  return `
【Web 连载节奏特别要求（必须遵守）】
1. 黄金前三行：开头 3 行内必须进入具体动作、冲突或对话，禁止大段背景铺垫与前情回顾。
2. 手机阅读排版：段落短小精悍（每段 1～3 句），对话与即时感官动作密度高，少用大段闷写。
3. 推进与爽点：必须包含至少一个明确的剧情推进点、信息揭晓或情绪小高潮/爽点。
4. 话末悬念（引き）：结尾必须落在未解的疑问、突然出现的变数或极具张力的台词上。`;
}

export function buildSectionDraftPrompt(params: {
  project: Project;
  chapter: Chapter;
  sceneIndex: number;
  contextPreview: string;
  pack?: ContextPack;
  options?: DraftSectionOptions;
}): { prompt: string; maxTokens: number; targetLength: number } {
  const { project, chapter, sceneIndex, contextPreview, options } = params;
  const scenes = chapter.scenes || [];
  const currentScene = scenes[sceneIndex];
  if (!currentScene) throw new Error('目标节索引无效');

  const isJa = project.lang === 'ja';
  const mode = getWritingMode(project);
  const units = promptUnitLabels(mode, project.lang);
  const effectiveChapterTarget = getEffectiveChapterTargetLength(project);
  const defaultSectionTarget = Math.max(500, Math.round(effectiveChapterTarget / Math.max(1, scenes.length)));
  const targetLength = Math.max(300, Math.round(currentScene.targetLength ?? defaultSectionTarget));
  const minLength = Math.round(targetLength * 0.85);
  const maxLength = Math.round(targetLength * 1.25);
  const maxTokens = computeProseMaxTokens(targetLength, isJa);
  const isLastSection = sceneIndex === scenes.length - 1;

  const restricted = params.pack && (params.pack.request.disclosure !== 'omniscient' || params.pack.request.isFlashback);
  const roadmap = scenes.map((source, idx) => {
    if (restricted && idx !== sceneIndex) return '';
    const scene = idx === sceneIndex && params.pack ? {
      ...source, pov: params.pack.pov.name, foreshadowing: restricted ? '' : source.foreshadowing,
    } : source;
    if (idx < sceneIndex) {
      return isJa
        ? `${idx + 1}. 【執筆済み】「${scene.title}」：${scene.outcome || scene.events || '完了'}`
        : `${idx + 1}. 【已写】《${scene.title}》：${scene.outcome || scene.events || '已写完'}`;
    }
    if (idx === sceneIndex) {
      return isJa
        ? `${idx + 1}. 【今回の執筆対象：この節のみ執筆】「${scene.title}」\n   場所：${scene.location || '未定'}｜時間：${scene.time || '未定'}｜視点：${scene.pov || '未定'}｜人物：${scene.characters || '未定'}\n   目標：${scene.objective || '未定'}｜対立：${scene.conflict || '未定'}｜転換：${scene.turn || '未定'}｜到達点：${scene.outcome || '未定'}\n   出来事：${scene.events || '未定'}\n   感情：${scene.emotion || '未定'}｜台詞案：${scene.keyDialogue || 'なし'}｜伏線：${scene.foreshadowing || 'なし'}`
        : `${idx + 1}. 【当前目标：只写这一节】《${scene.title}》\n   地点：${scene.location || '未定'}｜时间：${scene.time || '未定'}｜视角：${scene.pov || '未定'}｜人物：${scene.characters || '未定'}\n   目标：${scene.objective || '未定'}｜冲突：${scene.conflict || '未定'}｜转折：${scene.turn || '未定'}｜本节落点：${scene.outcome || '未定'}\n   事件：${scene.events || '未定'}\n   情感：${scene.emotion || '未定'}｜关键台词：${scene.keyDialogue || '无'}｜伏笔：${scene.foreshadowing || '无'}`;
    }
    return isJa
      ? `${idx + 1}. 【後続節——以下の展開は絶対に先取りしないこと】「${scene.title}」：${scene.events || scene.objective || '後続予定'}`
      : `${idx + 1}. 【后续节——严格禁止提前写出以下情节】《${scene.title}》：${scene.events || scene.objective || '后续安排'}`;
  }).filter(Boolean).join('\n');

  const writtenInChapter = chapter.content.trim();
  let continuityBlock: string;
  if (params.pack) {
    continuityBlock = isJa
      ? '直前の本文があれば、最後の動作や台詞を受けて書き始める。立ち位置、傷、感情の余韻を保ち、未解決の約束を今回の目標に結びつける。視点人物の知らない真相は明かさない。'
      : '有前文时承接最后的动作或话轮，不要复述前情。延续站位、伤势与情绪余波，把未兑现的承诺与本节目标衔接；不得揭露视角人物未知的真相。';
  } else if (writtenInChapter) {
    continuityBlock = isJa
      ? `【本${units.chapter}の直前までの本文末尾（自然に直結させること）】\n${writtenInChapter.slice(-1500)}`
      : `【本${units.chapter}已写正文末尾（请从此处无缝衔接）】\n${writtenInChapter.slice(-1500)}`;
  } else if (options?.prevChapterContent?.trim()) {
    const recap = mode === 'web' && options.recentChapterSummaries?.length
      ? (isJa
        ? `\n直近のあらすじ（説明し直さず前提として把握）：\n${options.recentChapterSummaries.join('\n')}`
        : `\n最近剧情摘要（仅供参考背景，严禁在开头复述前情）：\n${options.recentChapterSummaries.join('\n')}`)
      : '';
    continuityBlock = isJa
      ? `【前${units.chapter}の末尾】\n${options.prevChapterContent.trim().slice(-600)}${recap}`
      : `【上一${units.chapter}结尾】\n${options.prevChapterContent.trim().slice(-600)}${recap}`;
  } else {
    continuityBlock = isJa ? `（第${chapter.number}${units.chapter}の冒頭${units.section}）` : `（本${units.chapter}第 1 ${units.section}开篇）`;
  }

  const endingRule = isLastSection
    ? (isJa
      ? `本${units.section}は第${chapter.number}${units.chapter}の最終${units.section}です。展開を急いで短く切り上げず、十分な描写で描き切ったうえで本${units.chapter}の締めくくりと、次${units.chapter}へ繋がる強い引き・伏線を残して終えてください。`
      : `本${units.section}是第${chapter.number}${units.chapter}的最后一${units.section}，请用饱满的细节写完本节全部铺垫，再自然收束本${units.chapter}并在结尾留下吸引读者追看下一${units.chapter}的悬念钩子。`)
    : (isJa
      ? `【重要】本${units.section}は全${scenes.length}${units.section}中の第${sceneIndex + 1}${units.section}です。但し展開を端折って短く切り上げず、本節の出来事を十分な尺（最低 ${minLength} 字以上）で丁寧に描き切ったうえで本${units.section}の到達点（outcome）に辿り着いたら筆を止め、${units.chapter}全体を完結させたり後続${units.section}の展開を先取りしたりしないでください。`
      : `【重要边界】本${units.section}只是第${chapter.number}${units.chapter}的第 ${sceneIndex + 1}/${scenes.length} ${units.section}！请先用足篇幅（至少写满 ${minLength} 字）把本节的过程与交锋写透，写到本${units.section}的「本节落点（outcome）」再收住，绝对不要提前收尾整${units.chapter}，也绝对不要抢写后续${units.section}的剧情！`);

  const extraDirectives = [
    mode === 'web' ? buildWebPacingBlock(isJa) : '',
    buildProsePaceHint(project),
    options?.promptDirectives?.trim()
      ? `\n\n${isJa ? '【執筆スタイル・スキル指示】' : '【写作风格与 Skill 指令】'}\n${options.promptDirectives.trim()}`
      : '',
    options?.instruction?.trim()
      ? `\n\n${isJa ? '【作者からの追加指示】' : '【作者附加指令】'}\n${options.instruction.trim()}`
      : '',
  ].join('');

  if (isJa) {
    const prompt = `あなたはプロのライトノベル作家です。指定された節の本文だけを執筆してください。

【作品】${project.title}（${project.genre}）
【世界観】${project.world.overview}
【禁止事項】${project.world.constraints || 'なし'}
${contextPreview}

第${chapter.number}${units.chapter}「${chapter.title}」のうち、指定された第 ${sceneIndex + 1}/${scenes.length} ${units.section} の本文のみを執筆してください。
【本${units.chapter}の${units.section}構成表】
${roadmap}

${continuityBlock}

【執筆ルール（厳守）】
1. 文字数（厳守）：目標は約 ${targetLength} 字、必ず最低 ${minLength} 字以上（${minLength}〜${maxLength} 字）書くこと。${minLength} 字未満は描写不足として不合格となる。あらすじ風の要約や早送りは禁止し、場面の空気・動作・間・複数往復の会話・心の揺れをリアルタイムのシーンとして丁寧に書き切ること。
2. ${endingRule}
3. 視点人物が思わず気に留める細部を選び、相手の反応で次の台詞や行動が変わるように書く。台詞の含みを地の文で解説しない。
4. 会話は「」で囲み、地の文の段落頭は全角一字下げる。${extraDirectives}

見出しや節タイトルは書かず、この節の本文のみを直接出力してください：`;
    return { prompt, maxTokens, targetLength };
  }

  const prompt = `你是专业轻小说作家。写深写透当前节的细节、感官、对话与人物互动。

【作品】${project.title}（${project.genre}）
【世界观】${project.world.overview}
【禁用词汇】${project.world.constraints || '无'}
${contextPreview}

请专注于写作第${chapter.number}${units.chapter}《${chapter.title}》的第 ${sceneIndex + 1}/${scenes.length} ${units.section}正文。
【本${units.chapter}分节路线图】
${roadmap}

${continuityBlock}

【硬性要求——必须严格遵守】
1. 字数硬性要求：本${units.section}目标约 ${targetLength} 字，必须写满至少 ${minLength} 字（${minLength}～${maxLength} 字），低于 ${minLength} 字视为篇幅严重不足不合格。严禁用概括句跳过过程，必须把环境氛围、细微动作神态、多轮对话交锋与心理停顿逐拍展开成实时演出。
2. ${endingRule}
3. 选取视角人物此刻会在意的细节。让对方的反应改变下一句台词或下一个动作，不在旁白里翻译潜台词。
4. 对话用「」，正文分段与缩进沿用前文。${extraDirectives}

不要输出章节标题或节标题，直接输出本节正文：`;

  return { prompt, maxTokens, targetLength };
}

export async function draftSection(
  project: Project,
  chapter: Chapter,
  sceneId: string,
  options?: DraftSectionOptions,
): Promise<string> {
  const scenes = chapter.scenes || [];
  const sceneIndex = scenes.findIndex(s => s.id === sceneId);
  if (sceneIndex < 0) throw new Error('指定的节不存在于当前章节');
  const scene = scenes[sceneIndex];
  const hasPov = Boolean(options?.povEntityId || scene.povEntityId || project.characters.some(c => c.name === scene.pov));
  const disclosure = options?.disclosure ?? (hasPov ? 'pov_plus_tagged' : 'omniscient');
  const context = await contextBuilderPrompt(
    project,
    chapter,
    'draft_scene',
    disclosure,
    scene.id,
    scene.participantEntityIds ?? [],
    options?.instruction || scene.events || `撰写第${sceneIndex + 1}节《${scene.title}》`,
    options?.povEntityId ?? scene.povEntityId,
    options?.timeOverride,
  );
  const { prompt, maxTokens } = buildSectionDraftPrompt({
    project,
    chapter,
    sceneIndex,
    contextPreview: context.promptPreview,
    pack: context.pack,
    options,
  });
  return stripSectionHeading(await genWithContext(context, prompt, maxTokens, options?.onDelta));
}

export function buildWebEpisodePrompt(params: {
  project: Project;
  chapter: Chapter;
  contextPreview: string;
  pack?: ContextPack;
  options?: DraftSectionOptions;
}): { prompt: string; maxTokens: number; targetLength: number } {
  const { project, chapter, contextPreview, options } = params;
  const isJa = project.lang === 'ja';
  const targetLength = getEffectiveChapterTargetLength({ ...project, writingMode: 'web' });
  const minLength = Math.round(targetLength * 0.85);
  const maxLength = Math.round(targetLength * 1.2);
  const maxTokens = computeProseMaxTokens(targetLength, isJa);

  const prevParts: string[] = [];
  if (options?.recentChapterSummaries?.length) {
    prevParts.push(
      isJa
        ? `【直近の展開メモ（説明し直さず前提として把握）】\n${options.recentChapterSummaries.join('\n')}`
        : `【最近几话脉络（仅供衔接参考，严禁在开头复述前情）】\n${options.recentChapterSummaries.join('\n')}`,
    );
  }
  if (options?.prevChapterContent?.trim()) {
    prevParts.push(
      isJa
        ? `【前話の末尾】\n${options.prevChapterContent.trim().slice(-600)}`
        : `【上一话结尾】\n${options.prevChapterContent.trim().slice(-600)}`,
    );
  }
  const prevContext = params.pack ? '' : prevParts.length
    ? prevParts.join('\n\n')
    : (isJa ? '（第1話・連載開始）' : '（第 1 话·连载开篇）');

  const extraDirectives = [
    buildWebPacingBlock(isJa),
    buildProsePaceHint(project),
    options?.promptDirectives?.trim()
      ? `\n\n${isJa ? '【執筆スタイル・スキル指示】' : '【写作风格与 Skill 指令】'}\n${options.promptDirectives.trim()}`
      : '',
    options?.instruction?.trim()
      ? `\n\n${isJa ? '【作者からの追加指示】' : '【作者附加指令】'}\n${options.instruction.trim()}`
      : '',
  ].join('');

  if (isJa) {
    const prompt = `あなたは Web 小説（なろう・カクヨム系）の人気作家です。第${chapter.number}話「${chapter.title}」の本文を1話分まるごと執筆してください。

【作品】${project.title}（${project.genre}）
【世界観】${project.world.overview}
【禁止事項】${project.world.constraints || 'なし'}
${contextPreview}
${prevContext}

【基本ルール】
1. 文字数（厳守）：目標は約 ${targetLength} 字（最低 ${minLength} 字以上、${minLength}〜${maxLength} 字を目安に要約せずリアルタイムで描写すること）。
2. 会話は「」で囲む。語りの距離と改行のリズムは前話に合わせ、冒頭で前話を要約し直さない。${extraDirectives}

話タイトルは書かず、第${chapter.number}話の本文のみを直接出力してください：`;
    return { prompt, maxTokens, targetLength };
  }

  const prompt = `你是人气 Web 连载轻小说作家。请一次性写出第${chapter.number}话《${chapter.title}》的完整正文。

【作品】${project.title}（${project.genre}）
【世界观】${project.world.overview}
【禁用词汇】${project.world.constraints || '无'}
${contextPreview}
${prevContext}

【基本规范】
1. 字数目标：约 ${targetLength} 字（必须写满至少 ${minLength} 字，建议控制在 ${minLength}～${maxLength} 字，充分展开细节与对话，不要概括跳过）。
2. 对话用「」，保持前文的叙述距离与段落节奏，从当下的动作切入，不复述上一话。${extraDirectives}

不要输出话标题或说明文字，直接输出本话正文：`;

  return { prompt, maxTokens, targetLength };
}

export async function draftWebEpisode(
  project: Project,
  chapter: Chapter,
  options?: DraftSectionOptions,
): Promise<string> {
  const firstScene = chapter.scenes?.[0];
  const hasPov = Boolean(options?.povEntityId || firstScene?.povEntityId || project.characters.some(c => c.name === firstScene?.pov));
  const disclosure = options?.disclosure ?? (hasPov ? 'pov_plus_tagged' : 'omniscient');
  const context = await contextBuilderPrompt(
    project,
    chapter,
    'draft_scene',
    disclosure,
    firstScene?.id,
    firstScene?.participantEntityIds ?? [],
    options?.instruction || chapter.summary || `撰写第${chapter.number}话正文`,
    options?.povEntityId ?? firstScene?.povEntityId,
    options?.timeOverride,
  );
  const { prompt, maxTokens } = buildWebEpisodePrompt({
    project,
    chapter,
    contextPreview: context.promptPreview,
    pack: context.pack,
    options,
  });
  return stripSectionHeading(await genWithContext(context, prompt, maxTokens, options?.onDelta));
}
