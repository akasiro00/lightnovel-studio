import { gen } from './llm';
import { lengthDirective } from './utils/writing-mode';
import { Project, Character, Chapter, WorldBuilding, Volume } from './types';
import { newCharacter, newChapter } from './storage';
import type { ContextPack, StoryTime } from './v2-types';
import type { SpeechOccasion } from './types';
import type { ReviewWriting } from './services/writing-review';

export interface WritingTimeOverride {
  storyTime?: StoryTime;
  isFlashback?: boolean;
  cutoffChapterNumber?: number;
}

export interface WritingRequestOptions extends WritingTimeOverride {
  occasion?: SpeechOccasion;
  inputBudget?: number;
  review?: ReviewWriting;
}

interface WritingContext {
  promptPreview: string;
  voiceNotes?: string;
  pack?: ContextPack;
  lang?: 'zh' | 'ja';
  maxPromptBudget?: number;
  review?: ReviewWriting;
}

export type StreamDeltaCallback = (delta: string, accumulated: string) => void;

export function buildProjectSubversionDirective(project: Project): string {
  const legacy = [...project.summary.matchAll(/^反套路设定：(.+)$/gm)].map(match => match[1].trim()).filter(Boolean);
  const selected = [...new Set([...(project.subversionOps ?? []).map(value => value.trim()).filter(Boolean), ...legacy])];
  if (!selected.length) return '';
  return project.lang === 'ja'
    ? `【物語の差別化方針】作者が選んだ方向性を物語設計に反映してください：\n${selected.map(value => `- ${value}`).join('\n')}`
    : `【反套路方向】请把作者选定的差异化方向落实到剧情设计中：\n${selected.map(value => `- ${value}`).join('\n')}`;
}

// ─── 世界观 ──────────────────────────────────────────────────

export async function generateWorld(concept: string, genre: string, lang = 'zh', genreGuidance?: string, onDelta?: StreamDeltaCallback): Promise<WorldBuilding> {
  const isJa = lang === 'ja';
  const extra = formatExtraDirective(genreGuidance, isJa, '【题材世界观参考】', '【ジャンル世界観ガイド】');
  const prompt = isJa
    ? `あなたはライトノベルの世界観設計の専門家です。以下のコンセプトに基づいて世界観を設計してください。
ジャンル：${genre}、コンセプト：${concept}${extra}
以下のJSON形式で出力（他は出力しない）：
{"overview":"世界概要（200字）","era":"時代背景","geography":"主要な場所（3箇所以上）","organizations":"主要勢力（3つ以上）","magicSystem":"能力/魔法システム","constraints":"この世界に存在しない現代語","notes":"その他設定"}`
    : `你是专业轻小说世界观设计师。根据以下概念，设计完整的世界观。

类型：${genre}
概念：${concept}${extra}

请用以下JSON格式输出，内容具体详细：
{
  "overview": "世界整体概述（200字，包含核心设定）",
  "era": "时代背景和年代设定",
  "geography": "重要地点和地理环境（至少3个地点）",
  "organizations": "主要势力和组织（至少3个，含关系）",
  "magicSystem": "能力/魔法/科技体系（规则、等级、限制）",
  "constraints": "这个世界不存在的现代词汇和概念（写作时禁用）",
  "notes": "其他重要设定细节"
}

只输出严格合法的JSON，不要Markdown说明或其他文字：`;

  const parsed = await genJSON(prompt, 8192, onDelta);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('AI 返回的世界观数据格式不正确，请重试');
  }
  const obj = parsed as Record<string, unknown>;
  const world: WorldBuilding = {
    overview: coerceText(obj.overview),
    era: coerceText(obj.era),
    geography: coerceText(obj.geography),
    organizations: coerceText(obj.organizations),
    magicSystem: coerceText(obj.magicSystem),
    constraints: coerceText(obj.constraints, '、'),
    notes: coerceText(obj.notes),
  };
  const populated = Object.values(world).filter(Boolean).length;
  if (!world.overview && populated < 2) {
    throw new Error('AI 返回的世界观内容不完整，请重试');
  }
  return world;
}

// ─── 角色群 ───────────────────────────────────────────────────

export async function generateCharacterCast(
  concept: string, world: WorldBuilding, count = 4, lang = 'zh', onDelta?: StreamDeltaCallback
): Promise<Partial<Character>[]> {
  const isJa = lang === 'ja';
  const prompt = isJa
    ? `あなたはライトノベルのキャラクターデザインの専門家です。${count}人のキャラクターを設計してください。
コンセプト：${concept}、世界観：${world.overview}
JSON配列で出力（他は出力しない）。各キャラクター：name,role(主人公/ヒロイン/悪役/脇役),age,gender,height,build,affiliation,hairStyle,hairColor,eyeColor,eyeShape,skin,outfit,accessories,personalityKeywords,publicFace,privateFace,strengths,weaknesses,speech(一人称と口調),trauma,motivation,goal,arc,habits,likes,dislikes`
    : `你是专业轻小说角色设计师。根据以下信息，设计${count}个角色。

概念：${concept}
世界观：${world.overview}
时代：${world.era}

输出严格合法的JSON数组，每个角色包含：name（角色名）、role（主角/女主/反派/配角）、age、gender、height、build、affiliation、hairStyle、hairColor、eyeColor、eyeShape、skin、outfit、accessories、personalityKeywords（5个关键词逗号分隔）、publicFace、privateFace、strengths、weaknesses、speech（口调和一人称）、trauma、motivation、goal、arc（角色弧线）、habits、likes、dislikes

只输出JSON数组，不要其他说明：`;

  const parsed = await genJSON(prompt, 8192, onDelta);
  const list = unwrapArray(parsed, ['characters', 'cast', 'roles', 'list', 'items', 'data']);
  if (!list) throw new Error('AI 返回的角色数据格式不正确，请重试');
  return list.map(value => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('AI 返回的角色数据格式不正确，请重试');
    const obj = value as Record<string, unknown>;
    const role = normalizeCharacterRole(obj.role) ?? '其他';
    const textKeys = [
      'name', 'age', 'gender', 'height', 'build', 'affiliation', 'hairStyle', 'hairColor',
      'eyeColor', 'eyeShape', 'skin', 'outfit', 'accessories', 'publicFace', 'privateFace',
      'strengths', 'weaknesses', 'speech', 'trauma', 'motivation', 'goal', 'arc', 'habits',
      'likes', 'dislikes', 'notes',
    ] as const;
    const normalized: Partial<Character> = { role };
    for (const key of textKeys) {
      if (obj[key] !== undefined) normalized[key] = coerceText(obj[key]);
    }
    if (obj.personalityKeywords !== undefined) {
      normalized.personalityKeywords = coerceText(obj.personalityKeywords, '、');
    }
    return normalized;
  });
}

// ─── 分层大纲 ─────────────────────────────────────────────────

export interface ChapterOutline { number: number; title: string; summary: string; }

function normalizeCharacterRole(value: unknown): Character['role'] | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  const roles: Record<string, Character['role']> = {
    主角: '主角', 主人公: '主角', 男主: '主角', 男主角: '主角', 主役: '主角',
    女主: '女主', 女主角: '女主', 女一号: '女主', ヒロイン: '女主',
    反派: '反派', 大反派: '反派', 反派角色: '反派', 悪役: '反派', 敵役: '反派',
    配角: '配角', 助演: '配角', 脇役: '配角', 其他: '其他', その他: '其他',
  };
  return roles[trimmed];
}

function stripThinkingTags(raw: string): string {
  const withoutBlocks = raw.replace(/<think>[\s\S]*?<\/think>/gi, '');
  const trimmed = withoutBlocks.trim();
  if (trimmed) return trimmed;
  return raw.replace(/^[\s\S]*?<think>/i, '').trim();
}

function repairCommonJSONIssues(text: string): string {
  let out = '';
  let inString = false;
  let escaped = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (escaped) { escaped = false; out += ch; continue; }
      if (ch === '\\') { escaped = true; out += ch; continue; }
      if (ch === '"') { inString = false; out += ch; continue; }
      if (ch === '\n') { out += '\\n'; continue; }
      if (ch === '\r') { out += '\\r'; continue; }
      out += ch;
      continue;
    }
    if (ch === '"') inString = true;
    out += ch;
  }
  return out.replace(/,\s*([}\]])/g, '$1');
}

function tryParseWithRepair(candidate: string): { ok: true; value: unknown } | { ok: false } {
  try { return { ok: true, value: JSON.parse(candidate) }; }
  catch {
    try { return { ok: true, value: JSON.parse(repairCommonJSONIssues(candidate)) }; }
    catch { return { ok: false }; }
  }
}

class InvalidModelJSONError extends Error {}

export function extractJSON(raw: string): unknown {
  const stripped = stripThinkingTags(raw);
  const cleaned = stripped.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
  const direct = tryParseWithRepair(cleaned);
  if (direct.ok) return direct.value;

  const fenceMatch = stripped.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenceMatch?.[1]) {
    const fenced = tryParseWithRepair(fenceMatch[1].trim());
    if (fenced.ok) return fenced.value;
  }

  for (let start = 0; start < stripped.length; start++) {
    if (stripped[start] !== '{' && stripped[start] !== '[') continue;
    const stack: string[] = [];
    let quoted = false, escaped = false;
    for (let cursor = start; cursor < stripped.length; cursor++) {
      const char = stripped[cursor];
      if (quoted) {
        if (escaped) escaped = false;
        else if (char === '\\') escaped = true;
        else if (char === '"') quoted = false;
        continue;
      }
      if (char === '"') { quoted = true; continue; }
      if (char === '{') stack.push('}');
      else if (char === '[') stack.push(']');
      else if (char === '}' || char === ']') {
        if (stack.pop() !== char) break;
        if (!stack.length) {
          const slice = tryParseWithRepair(stripped.slice(start, cursor + 1));
          if (slice.ok) return slice.value;
          break;
        }
      }
    }
  }
  const snippet = stripped.replace(/\s+/g, ' ').slice(0, 120);
  throw new InvalidModelJSONError(`模型输出中没有有效 JSON${snippet ? `（原始片段：${snippet}）` : ''}`);
}

async function genJSON(prompt: string, maxTokens = 8192, onDelta?: StreamDeltaCallback): Promise<unknown> {
  const raw = await gen(prompt, maxTokens, undefined, onDelta, 'planning');
  try {
    return extractJSON(raw);
  } catch (firstError) {
    const snippet = stripThinkingTags(raw).slice(0, 12000);
    if (!snippet) throw firstError;
    const repairedRaw = await gen(
      `下面这段模型输出本应是合法 JSON，但存在格式错误、截断或夹杂了多余文字。请直接将其修复并转换为严格合法的 JSON（只输出 JSON 本身，不要加 \`\`\` 代码块或任何说明）：\n\n${snippet}`,
      Math.min(8192, maxTokens),
      undefined,
      onDelta,
      'planning',
    );
    return extractJSON(repairedRaw);
  }
}

export function coerceText(value: unknown, arraySep = '\n'): string {
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (Array.isArray(value)) {
    return value.map(item => coerceText(item, arraySep)).filter(Boolean).join(arraySep);
  }
  if (value && typeof value === 'object') {
    return Object.entries(value as Record<string, unknown>)
      .map(([key, val]) => {
        const text = coerceText(val, arraySep);
        return text ? `${key}：${text}` : '';
      })
      .filter(Boolean)
      .join('\n');
  }
  return '';
}

export function unwrapArray(parsed: unknown, keys: string[]): unknown[] | undefined {
  if (Array.isArray(parsed)) return parsed;
  if (!parsed || typeof parsed !== 'object') return undefined;
  const record = parsed as Record<string, unknown>;
  for (const key of keys) {
    if (Array.isArray(record[key])) return record[key] as unknown[];
  }
  return undefined;
}

const parseAIJSON = extractJSON;

function formatExtraDirective(
  directive: string | undefined,
  isJa: boolean,
  titleZh: string,
  titleJa: string,
): string {
  const clean = directive?.trim();
  if (!clean) return '';
  return `\n\n${isJa ? titleJa : titleZh}\n${clean}\n`;
}

function sortedVolumes(project: Project): Volume[] {
  return [...(project.volumes || [])].sort((a, b) => a.number - b.number);
}

function requireStoryOutline(project: Project): string {
  const outline = project.storyOutline?.trim();
  if (!outline) throw new Error('请先生成或填写故事总纲');
  return outline;
}

function requireVolumeChapterCount(project: Project, volume: Volume): number {
  if (!Number.isInteger(volume.targetChapterCount) || volume.targetChapterCount < 1 || volume.targetChapterCount > 500) {
    throw new Error('每卷目标章节数必须是 1～500 的整数');
  }
  const actualCount = project.chapters.filter(chapter => chapter.volumeId === volume.id).length;
  if (volume.targetChapterCount < actualCount) {
    throw new Error(`第${volume.number}卷目标章节数不能少于已有的 ${actualCount} 章`);
  }
  return volume.targetChapterCount;
}

function requireCurrentVolumeOutline(volume: Volume): string {
  const outline = volume.outline?.trim();
  if (!outline) throw new Error('请先生成或填写当前卷卷纲');
  if (volume.outlineStale) throw new Error('当前卷卷纲已因故事总纲修改而需要复核，请先确认或重写卷纲');
  return outline;
}

function buildWrittenProgressContext(project: Project, isJa: boolean, volumeId?: string): string {
  const written = [...(project.chapters || [])]
    .filter(chapter => chapter.content.trim().length > 0)
    .sort((a, b) => a.number - b.number);
  if (!written.length) return '';

  const recent = written.slice(-3);
  const last = recent[recent.length - 1];
  const tailExcerpt = last.content.trim().slice(-300);
  const inVolume = volumeId ? written.filter(chapter => chapter.volumeId === volumeId) : [];

  if (isJa) {
    const recentLines = recent.map(ch =>
      `- 第${ch.number}話「${ch.title}」（${ch.wordCount}字）：${ch.summary.trim() || ch.content.trim().slice(0, 120)}`,
    ).join('\n');
    const volLine = volumeId && inVolume.length
      ? `本巻では第${inVolume.map(c => c.number).join('・')}話（計${inVolume.length}話）が執筆済みです。\n`
      : '';
    return `\n\n【執筆済み正典の進捗（必ず継承し、既出展開を改変しないこと）】\n全編で ${written.length} 話が執筆済みです。${volLine}直近の執筆済み章：\n${recentLines}\n最新章末尾の抜粋：\n${tailExcerpt}\n執筆済みの設定・出来事・伏線を正確に引き継ぎ、未執筆の続きのみを計画してください。`;
  }

  const recentLines = recent.map(ch =>
    `- 第${ch.number}章《${ch.title}》（${ch.wordCount}字）：${ch.summary.trim() || ch.content.trim().slice(0, 120)}`,
  ).join('\n');
  const volLine = volumeId && inVolume.length
    ? `本卷已有 ${inVolume.length} 章已写正文（第${inVolume.map(c => c.number).join('、')}章）。\n`
    : '';
  return `\n\n【已写正文正典进度（必须严格承接，不得改写已写剧情）】\n全书当前已有 ${written.length} 章写完正文。${volLine}最近已写章节：\n${recentLines}\n最新已写章节结尾摘录：\n${tailExcerpt}\n请严格承接上述已写剧情、人物状态与伏笔，只规划尚未写出的后续发展，不要推翻已有正文。`;
}

function volumePlanningContext(project: Project, current: Volume): {
  position: number;
  total: number;
  previous?: Volume;
  next?: Volume;
  others: string;
  isFinal: boolean;
} {
  const volumes = sortedVolumes(project);
  const index = volumes.findIndex(volume => volume.id === current.id);
  const insertionIndex = volumes.findIndex(volume => volume.number > current.number);
  const effectivePosition = index >= 0 ? index : insertionIndex >= 0 ? insertionIndex : volumes.length;
  const others = volumes.filter(volume => volume.id !== current.id).map(volume =>
    `第${volume.number}卷《${volume.title || '未定名'}》\n${volume.outline?.trim() || '（尚未规划）'}`
  ).join('\n\n');
  return {
    position: effectivePosition + 1,
    total: volumes.length + (index >= 0 ? 0 : 1),
    previous: volumes[effectivePosition - 1],
    next: index >= 0 ? volumes[index + 1] : volumes.find(volume => volume.number > current.number),
    others: others || '（无其他卷）',
    isFinal: volumes.length === 0 || (index >= 0 ? index === volumes.length - 1 : !volumes.some(volume => volume.number > current.number)),
  };
}

export async function generateStoryOutline(
  project: Project, plannerPrompt?: string, onDelta?: StreamDeltaCallback,
): Promise<string> {
  if (project.writingMode === 'web') return generateWebStoryOutline(project, plannerPrompt, onDelta);
  plannerPrompt = [lengthDirective(project), plannerPrompt].filter(Boolean).join('\n');
  const isJa = project.lang === 'ja';
  const characters = project.characters.map(character =>
    `${character.name}（${character.role}）：${character.motivation}／${character.goal}／${character.arc}`
  ).join('\n');
  const writtenProgress = buildWrittenProgressContext(project, isJa);
  const prompt = isJa
    ? `あなたはライトノベルのシリーズ構成編集者です。作品全体の方向を示す物語総綱だけを作成してください。巻ごとの細部や各章の計画はここでは作らず、後続の段階で個別に設計します。

【作品】${project.title}（${project.genre}）
【コンセプト】${project.summary}
【テーマ】${project.theme}
【感情曲線】${project.emotionCurve}
【世界観】${project.world.overview}
【主要人物】\n${characters || '（未設定）'}${writtenProgress}

物語の核となる問い、中心対立、発端、主要な転換、主人公と主要人物の大きな変化、長期伏線の設置と回収方針を明確にしてください。文庫モードでは全体の最終結末も構想します。詳細は後続の巻・章設計に委ね、簡潔で一貫した文章にしてください。JSONや前置きではなく、編集可能な本文のみを出力してください。${formatExtraDirective([plannerPrompt, buildProjectSubversionDirective(project)].filter(Boolean).join('\n'), isJa, '【策划附加要求】', '【企画・構成追加指示】')}`
    : `你是专业轻小说系列构成编辑。请只写覆盖全篇方向的故事总纲；卷纲和章纲由后续阶段单独规划，此处不要逐卷或逐章展开。

【作品】${project.title}（${project.genre}）
【概念】${project.summary}
【主题】${project.theme}
【情感曲线】${project.emotionCurve}
【世界观】${project.world.overview}
【主要角色】\n${characters || '（未设置）'}${writtenProgress}

明确核心命题、主要冲突、故事开端、关键转折、主角与重要角色的整体成长，以及长线伏笔的埋设和回收方向。构思完整故事的最终结局，但不要拆解每卷或每章的事件。总纲应简洁、清晰、足以指导后续分卷。不要输出 JSON 或前言，只输出可直接编辑的总纲正文。${formatExtraDirective([plannerPrompt, buildProjectSubversionDirective(project)].filter(Boolean).join('\n'), isJa, '【策划附加要求】', '【企画・構成追加指示】')}`;
  const outline = (await gen(prompt, 4096, undefined, onDelta, 'planning')).trim();
  if (!outline) throw new Error('AI 返回的故事总纲为空，请重试');
  return outline;
}

export async function generateVolumeOutline(
  project: Project, volume: Volume, plannerPrompt?: string, onDelta?: StreamDeltaCallback,
): Promise<{ title: string; outline: string }> {
  if (project.writingMode === 'web') return generateWebVolumeOutline(project, volume, plannerPrompt, onDelta);
  plannerPrompt = [lengthDirective(project), plannerPrompt].filter(Boolean).join('\n');
  const storyOutline = requireStoryOutline(project);
  requireVolumeChapterCount(project, volume);
  const isJa = project.lang === 'ja';
  const context = volumePlanningContext(project, volume);
  const previous = context.previous ? `第${context.previous.number}卷《${context.previous.title || '未定名'}》：${context.previous.outline || '尚未规划'}` : '（无，本卷为开篇）';
  const next = context.next ? `第${context.next.number}卷《${context.next.title || '未定名'}》：${context.next.outline || '尚未规划'}` : '（无，本卷为最终卷）';
  const endingRule = context.isFinal
    ? (isJa ? '本巻は最終巻です。物語全体の最終対立と人物弧をここで完結させてください。' : '本卷是最终卷，应在本卷收束全书最终冲突和角色弧。')
    : (isJa ? '本巻は最終巻ではありません。本巻の事件は一区切りつけますが、物語全体は完結させず次巻への必然的な推進力を残してください。' : '本卷不是最终卷，只能完成本卷阶段冲突，不得完结整个故事，并须留下进入下一卷的必然推动力。');
  const writtenProgress = buildWrittenProgressContext(project, isJa, volume.id);
  const prompt = isJa
    ? `あなたはライトノベルのシリーズ構成編集者です。物語総綱に厳密に従い、第${context.position}/${context.total}巻の巻タイトルと詳細な巻綱を作成してください。

【物語総綱・全文】\n${storyOutline}
【今回の巻】第${volume.number}巻、仮タイトル「${volume.title || '未定'}」、全${volume.targetChapterCount}章予定
【前巻】${previous}
【次巻】${next}
【執筆済み進捗】${writtenProgress}

${endingRule}
巻内の発端、段階的な対立、転換点、クライマックス、人物変化、伏線の設置と回収、巻末の状態を具体的に記述してください。${formatExtraDirective([plannerPrompt, buildProjectSubversionDirective(project)].filter(Boolean).join('\n'), isJa, '【策划附加要求】', '【企画・構成追加指示】')}
次のJSONオブジェクトのみ出力してください：{"title":"巻タイトル","outline":"詳細な巻綱"}`
    : `你是专业轻小说系列构成编辑。严格依据故事总纲，为第${context.position}/${context.total}卷生成卷标题和详细卷纲。

【故事总纲全文】\n${storyOutline}
【当前卷】第${volume.number}卷，暂定标题《${volume.title || '未定'}》，目标${volume.targetChapterCount}章
【上一卷】${previous}
【下一卷】${next}
【已写进度】${writtenProgress}

${endingRule}
具体写明卷内开端、冲突升级、转折、高潮、人物变化、伏线的设置与回收，以及卷末状态。${formatExtraDirective([plannerPrompt, buildProjectSubversionDirective(project)].filter(Boolean).join('\n'), isJa, '【策划附加要求】', '【企画・構成追加指示】')}
只输出JSON对象：{"title":"卷标题","outline":"详细卷纲"}`;
  let parsed: unknown;
  try { parsed = await genJSON(prompt, 4096, onDelta); }
  catch (error) {
    if (!(error instanceof InvalidModelJSONError)) throw error;
    throw new Error(`第${volume.number}卷卷纲格式不正确，请重试`);
  }
  const obj = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : undefined;
  const title = obj ? coerceText(obj.title) : '';
  const outline = obj ? coerceText(obj.outline) : '';
  if (!title || !outline) {
    throw new Error(`第${volume.number}卷卷纲不完整，请重试`);
  }
  return { title, outline };
}

export async function generateVolumeChapterOutlines(
  project: Project,
  volume: Volume,
  onProgress?: (outlines: ChapterOutline[]) => void | Promise<void>,
  existing: ChapterOutline[] = [],
  options: { batchSize?: number; onDelta?: StreamDeltaCallback } = {},
): Promise<ChapterOutline[]> {
  const storyOutline = requireStoryOutline(project);
  const volumeOutline = requireCurrentVolumeOutline(volume);
  const targetCount = requireVolumeChapterCount(project, volume);
  const realVolumeChapters = project.chapters.filter(chapter => chapter.volumeId === volume.id);
  const staleChapterIndex = realVolumeChapters.findIndex(chapter => chapter.outlineStale);
  if (staleChapterIndex >= 0) {
    throw new Error(`第${volume.number}卷第${staleChapterIndex + 1}章章纲需要复核，请先确认或单章重写后再批量生成`);
  }
  const isJa = project.lang === 'ja';
  const context = volumePlanningContext(project, volume);
  const outlines = new Map<number, ChapterOutline>();
  for (const chapter of existing) {
    if (Number.isInteger(chapter.number) && chapter.number >= 1 && chapter.number <= targetCount
      && typeof chapter.title === 'string' && chapter.title.trim()
      && typeof chapter.summary === 'string' && chapter.summary.trim()
      && !outlines.has(chapter.number)) {
      outlines.set(chapter.number, { number: chapter.number, title: chapter.title, summary: chapter.summary });
    }
  }
  const result = () => [...outlines.values()].sort((a, b) => a.number - b.number);
  const missing = Array.from({ length: targetCount }, (_, index) => index + 1).filter(number => !outlines.has(number));
  const configuredBatchSize = options.batchSize ?? (targetCount >= 100 ? 10 : 5);
  const batchSize = Math.max(1, Math.min(10, Math.trunc(configuredBatchSize)));
  const charList = project.characters.map(character =>
    `${character.name}（${character.role}）：${character.motivation}；${character.arc}`
  ).join('\n');
  const adjacentVolumes = [context.previous, context.next].filter((item): item is Volume => Boolean(item))
    .map(item => `第${item.number}${isJa ? '巻' : '卷'}《${item.title || '未定名'}》：${item.outline.trim().slice(0, 600) || '尚未规划'}`)
    .join('\n');

  for (let offset = 0; offset < missing.length; offset += batchSize) {
    const requested = missing.slice(offset, offset + batchSize);
    const established = [
      ...result().filter(chapter => chapter.number < requested[0]).slice(-5),
      ...result().filter(chapter => chapter.number > requested.at(-1)!).slice(0, 2),
    ].map(chapter => `${chapter.number}. ${chapter.title}：${chapter.summary}`).join('\n');
    const includesVolumeEnd = requested.includes(targetCount);
    const endingRule = context.isFinal
      ? (includesVolumeEnd
        ? (isJa ? '本巻は最終巻であり、このバッチには最終章が含まれます。この最終章でのみ物語全体を完結させてください。' : '本卷是最终卷，且本批包含全书最终章。只有该最终章可以完结整个故事。')
        : (isJa ? '本巻は最終巻ですが、このバッチには最終章が含まれません。ここでは物語全体を完結させないでください。' : '本卷虽是最终卷，但本批不含全书最终章，不得提前完结整个故事。'))
      : (isJa ? '本巻は最終巻ではありません。最終章を含め、本巻では物語全体を完結させず、巻の段階的決着と次巻へのフックを作ってください。' : '本卷不是最终卷，即使生成本卷末章也不得完结整个故事，只能完成本卷阶段收束并留下下一卷钩子。');
    const numbers = requested.join(', ');
    const writtenProgress = buildWrittenProgressContext(project, isJa, volume.id);
    const paceDirective = lengthDirective(project);
    const prompt = isJa
      ? `あなたはライトノベルのシリーズ構成編集者です。階層計画に従い、第${volume.number}巻のうち巻内章番号 ${numbers} の${requested.length}章だけを作成してください。大規模な一括計画はせず、小さな範囲を具体的に構成します。

【物語総綱】\n${storyOutline}
【現在の巻】第${volume.number}巻「${volume.title || '未定'}」全${targetCount}章
【現在の巻綱】\n${volumeOutline}
【隣接する巻の接続概要】\n${adjacentVolumes || '（なし）'}
【執筆済み正典】${writtenProgress}
【分量・ペース方針】\n${paceDirective}\n${buildProjectSubversionDirective(project)}
【主要人物】\n${charList || '（未設定）'}
【近接する確定済み章綱】\n${established || '（なし）'}

${endingRule}
各章に主要事件、人物の変化、感情的頂点、伏線または次章へのフックを含めてください。指定番号を昇順で一度ずつ出力してください。
JSON配列のみ出力（${requested.length}件）：[{"number":${requested[0]},"title":"章タイトル","summary":"100〜150字の章綱"}]`
      : `你是专业轻小说系列构成编辑。严格依据分层规划，只生成第${volume.number}卷中卷内章号 ${numbers} 对应的${requested.length}章。本次只处理这个小批次，后续章节会在保存本批结果后再单独规划。

【故事总纲】\n${storyOutline}
【当前卷】第${volume.number}卷《${volume.title || '未定'}》，共${targetCount}章
【当前卷卷纲】\n${volumeOutline}
【相邻卷衔接概要】\n${adjacentVolumes || '（无）'}
【已写正文进度】${writtenProgress}
【篇幅与节奏指引】\n${paceDirective}
【主要角色】\n${charList || '（未设置）'}
【临近的已确定章纲】\n${established || '（无）'}

${endingRule}
按升序各输出一次指定章号。每章概要包含主要事件、人物变化、情感高潮、伏线或下章钩子。
只输出JSON数组（共${requested.length}项）：[{"number":${requested[0]},"title":"章节标题","summary":"100-150字详细章纲"}]`;
    let parsed: unknown;
    try { parsed = await genJSON(prompt, 4096, options.onDelta); }
    catch (error) {
      if (!(error instanceof InvalidModelJSONError)) throw error;
      throw new Error(`第${volume.number}卷第${numbers}章大纲格式不正确，已保留此前进度，请重试`);
    }
    const list = unwrapArray(parsed, ['chapters', 'outlines', 'items', 'data']);
    if (!list || list.length !== requested.length || list.some(chapter => !chapter
      || typeof (chapter as Record<string, unknown>).title !== 'string' || !(chapter as { title: string }).title.trim()
      || typeof (chapter as Record<string, unknown>).summary !== 'string' || !(chapter as { summary: string }).summary.trim())) {
      throw new Error(`第${volume.number}卷第${numbers}章大纲不完整，已保留此前进度，请重试`);
    }
    list.forEach((chapter, index) => {
      const row = chapter as { title: string; summary: string };
      const localNumber = requested[index];
      const manual = existing.find(item => item.number === localNumber);
      const realChapter = realVolumeChapters[localNumber - 1];
      const keepRealTitle = Boolean(realChapter?.content?.trim() && realChapter.title.trim());
      outlines.set(localNumber, {
        number: localNumber,
        title: keepRealTitle
          ? realChapter.title
          : manual?.title?.trim() && !/^第\d+章$/.test(manual.title.trim()) ? manual.title : row.title.trim(),
        summary: manual?.summary?.trim() ? manual.summary : row.summary.trim(),
      });
    });
    await onProgress?.(result());
  }
  return result();
}

export async function generateSingleChapterOutline(
  project: Project,
  volume: Volume,
  localNumber: number,
): Promise<ChapterOutline> {
  const storyOutline = requireStoryOutline(project);
  const volumeOutline = requireCurrentVolumeOutline(volume);
  const targetCount = requireVolumeChapterCount(project, volume);
  if (!Number.isInteger(localNumber) || localNumber < 1 || localNumber > targetCount) {
    throw new Error(`卷内章号必须是 1～${targetCount} 的整数`);
  }
  const isJa = project.lang === 'ja';
  const context = volumePlanningContext(project, volume);
  const localChapters = project.chapters.filter(chapter => chapter.volumeId === volume.id);
  const knownNeighbors = localChapters.map((chapter, index) => ({
    number: index + 1,
    title: chapter.title,
    summary: chapter.summary,
  })).filter(chapter => chapter.number !== localNumber && chapter.title?.trim() && chapter.summary?.trim());
  const previous = [...knownNeighbors].reverse().find(chapter => chapter.number < localNumber);
  const next = knownNeighbors.find(chapter => chapter.number > localNumber);
  const neighborContext = [previous, next].filter((chapter): chapter is ChapterOutline => !!chapter).map(chapter =>
    `${chapter.number}. ${chapter.title}：${chapter.summary}`
  ).join('\n');
  const canEndStory = context.isFinal && localNumber === targetCount;
  const writtenProgress = buildWrittenProgressContext(project, isJa, volume.id);
  const paceDirective = lengthDirective(project);
  const endingRule = canEndStory
    ? (isJa ? 'これは最終巻の最終章です。この章でのみ物語全体を完結させてください。' : '这是最终卷的最终章，只有本章可以完结整个故事。')
    : context.isFinal
      ? (isJa ? 'これは最終巻ですが最終章ではありません。物語全体をまだ完結させないでください。' : '这是最终卷但不是最终章，不得提前完结整个故事。')
      : (isJa ? 'これは最終巻ではありません。物語全体を完結させず、本巻または次章への推進力を残してください。' : '本卷不是最终卷，不得完结整个故事，并须留下本卷后续或下一卷的推动力。');
  const prompt = isJa
    ? `あなたはライトノベルのシリーズ構成編集者です。指定された一章だけを作成または書き直してください。他の未作成章は生成しないでください。

【物語総綱・全文】\n${storyOutline}
【現在の巻】第${volume.number}巻「${volume.title || '未定'}」全${targetCount}章
【現在の巻綱・全文】\n${volumeOutline}
【執筆済み進捗】${writtenProgress}
【分量・ペース方針】\n${paceDirective}\n${buildProjectSubversionDirective(project)}
【対象】巻内第${localNumber}章（この一章のみ）
【直近の確定済み前後章】\n${neighborContext || '（なし）'}

${endingRule}
主要事件、人物の変化、感情的頂点、伏線または次章へのフックを含めてください。
JSONオブジェクトのみ出力：{"title":"章タイトル","summary":"100〜150字の詳細な章綱"}`
    : `你是专业轻小说系列构成编辑。只生成或重写指定的一章，不得顺带生成其他缺失章节。

【故事总纲全文】\n${storyOutline}
【当前卷】第${volume.number}卷《${volume.title || '未定'}》，共${targetCount}章
【当前卷卷纲全文】\n${volumeOutline}
【已写进度】${writtenProgress}
【篇幅与节奏指引】\n${paceDirective}
【目标】卷内第${localNumber}章（仅此一章）
【最近的已确定前后章节】\n${neighborContext || '（无）'}

${endingRule}
概要必须包含主要事件、人物变化、情感高潮、伏线或下章钩子。
只输出JSON对象：{"title":"章节标题","summary":"100-150字详细章节大纲"}`;
  let parsed: unknown;
  try { parsed = await genJSON(prompt, 4096); }
  catch { throw new Error(`第${volume.number}卷第${localNumber}章大纲格式不正确，请重试`); }
  const obj = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : undefined;
  const title = obj ? coerceText(obj.title) : '';
  const summary = obj ? coerceText(obj.summary) : '';
  if (!title || !summary) {
    throw new Error(`第${volume.number}卷第${localNumber}章大纲不完整，请重试`);
  }
  return { number: localNumber, title, summary };
}

// ─── 章节大纲（旧版兼容） ─────────────────────────────────────

export async function generateChapterOutlines(
  concept: string, world: WorldBuilding, characters: Character[], numChapters: number, lang = 'zh',
  onProgress?: (outlines: ChapterOutline[]) => void,
  existing: ChapterOutline[] = [],
): Promise<ChapterOutline[]> {
  if (!Number.isInteger(numChapters) || numChapters < 1 || numChapters > 500) throw new Error('目标章节数必须是 1～500 的整数');
  const isJa = lang === 'ja';
  const charList = characters.map(c => c.name + '（' + c.role + '）：' + c.motivation).join('\n');
  const outlines: ChapterOutline[] = [];
  // 只续接连续且完整的大纲；保留重试前已经完成的批次。
  for (let number = 1; number <= numChapters; number++) {
    const chapter = existing.find(c => c.number === number && c.title?.trim() && c.summary?.trim());
    if (!chapter) break;
    outlines.push({ number, title: chapter.title, summary: chapter.summary });
  }
  while (outlines.length < numChapters) {
    const start = outlines.length + 1;
    const count = Math.min(10, numChapters - outlines.length);
    const end = start + count - 1;
    const previous = outlines.slice(-10).map(c => c.number + '. ' + c.title + '：' + c.summary).join('\n');
    const raw = await gen(isJa
      ? `あなたはライトノベルの編集者です。全${numChapters}章の物語を計画してください。
コンセプト：${concept}
世界観：${world.overview}
主要キャラ：${charList}
第${start}〜${end}章のみ（${count}章）を計画してください。
直前の章：${previous || '（なし）'}
全体の三幕構成を意識し、章間をつなげ、この範囲が最終章を含む場合のみ物語を完結させてください。
JSON配列のみ出力：[{"number":${start},"title":"章タイトル","summary":"100〜150字の詳細あらすじ（主要イベント、キャラ変化、感情的頂点、伏線）"}]`
      : `你是专业轻小说编辑。故事总共${numChapters}章。
概念：${concept}
世界观：${world.overview}
主要角色：${charList}
规划第${start}～${end}章，只输出这${count}章。
此前章节：${previous || '（无）'}
要求：整体符合三幕结构、衔接前文、每章有情感高潮和钩子。只有包含最后一章时才收束全书。
只输出JSON数组：[{"number":${start},"title":"章节标题","summary":"100-150字详细概要，含事件、角色变化、高潮、伏线"}]`, 4096, undefined, undefined, 'planning');
    const cleaned = raw.replace(/```json\n?|\n?```/g, '').trim();
    let parsed: unknown;
    try { parsed = JSON.parse(cleaned); }
    catch {
      try { parsed = JSON.parse(cleaned.match(/\[[\s\S]*\]/)?.[0] || ''); }
      catch { throw new Error('第' + start + '～' + end + '章大纲格式不正确，已保留此前进度，请重试'); }
    }
    if (!Array.isArray(parsed) || parsed.length !== count || parsed.some(c => !c
      || typeof c.title !== 'string' || !c.title.trim() || typeof c.summary !== 'string' || !c.summary.trim())) {
      throw new Error('第' + start + '～' + end + '章大纲不完整，已保留此前进度，请重试');
    }
    // 章号由应用维护，避免各批次重复从1开始。
    outlines.push(...parsed.map((c, i) => ({ number: start + i, title: c.title, summary: c.summary })));
    onProgress?.([...outlines]);
  }
  return outlines;
}

// 清洗 AI 正文开头混入的标题行（markdown # 标题、"第N章/第N話 xxx" 标题），避免正文头部出现重复标题
export function stripChapterHeading(text: string): string {
  let t = text.trim();
  // 反复剥离开头的标题样式行（最多剥 2 行，防止误删正文）
  for (let i = 0; i < 2; i++) {
    const before = t;
    t = t.replace(/^#{1,6}\s+[^\n]*\r?\n+/, '');                          // # / ## markdown 标题
    t = t.replace(/^第[一二三四五六七八九十百零0-9]+[章話话节][^\n]{0,40}\r?\n+/, ''); // 第N章/第N話 标题
    t = t.trim();
    if (t === before) break;
  }
  return t;
}

function hierarchicalWritingContext(project: Project, chapter: Chapter, isJa: boolean): string {
  const volume = (project.volumes || []).find(item => item.id === chapter.volumeId);
  const scenes = (chapter.scenes || []).map((scene, index) => isJa
    ? `シーン${index + 1}「${scene.title || '未定'}」｜場所：${scene.location || '未定'}｜時間：${scene.time || '未定'}｜視点：${scene.pov || '未定'}｜登場人物：${scene.characters || '未定'}
出来事：${scene.events || '未定'}
感情の頂点：${scene.emotion || '未定'}
重要な台詞：${scene.keyDialogue || '未定'}
伏線：${scene.foreshadowing || '未定'}`
    : `场景${index + 1}《${scene.title || '未命名'}》｜地点：${scene.location || '未定'}｜时间：${scene.time || '未定'}｜视角：${scene.pov || '未定'}｜人物：${scene.characters || '未定'}
事件：${scene.events || '未定'}
情感高潮：${scene.emotion || '未定'}
关键台词：${scene.keyDialogue || '未定'}
伏线：${scene.foreshadowing || '未定'}`
  ).join('\n\n');
  return isJa
    ? `【物語総綱】${project.storyOutline?.trim() || '（未設定）'}
【現在の巻綱】${volume?.outline?.trim() || '（未設定）'}
【現在の章綱：第${chapter.number}章「${chapter.title}」】${chapter.summary || '（未設定）'}
【シーン設計】\n${scenes || '（未設定）'}`
    : `【故事总纲】${project.storyOutline?.trim() || '（未设置）'}
【当前卷卷纲】${volume?.outline?.trim() || '（未设置）'}
【当前章节大纲：第${chapter.number}章《${chapter.title}》】${chapter.summary || '（未设置）'}
【场景设计】\n${scenes || '（未设置）'}`;
}

function relevantCharacterIds(project: Project, chapter: Chapter): string[] {
  const sceneText = (chapter.scenes ?? []).map(scene => `${scene.pov} ${scene.characters}`).join(' ');
  const taskText = `${sceneText} ${chapter.summary ?? ''} ${chapter.content ?? ''}`;
  return project.characters.filter(character => taskText.includes(character.name)).map(character => character.id);
}

export function resolveWritingFocus(project: Project, chapter: Chapter, options: {
  sceneId?: string; povEntityId?: string; disclosure: 'pov_only' | 'pov_plus_tagged' | 'omniscient';
}) {
  const scenes = chapter.scenes ?? [];
  const scene = options.sceneId ? scenes.find(item => item.id === options.sceneId)
    : scenes.length === 1 ? scenes[0] : undefined;
  if (!scene && (options.sceneId || scenes.length > 1)) return { issue: '请选择这段发生在哪个场景' };
  if (options.disclosure === 'omniscient') return { scene, reason: '手动全知' };
  const id = options.povEntityId || scene?.povEntityId;
  const name = scene?.pov.trim();
  const matches = project.characters.filter(c => id ? c.id === id : name && c.name.trim() === name);
  if (matches.length !== 1) return { scene, issue: '这段跟着谁看？请选择视角角色' };
  return { scene, narrator: matches[0], reason: options.povEntityId ? '手动指定' : '沿用场景视角' };
}

export async function contextBuilderPrompt(
  project: Project,
  chapter: Chapter,
  taskType: 'draft_scene' | 'continue_scene' | 'dialogue' | 'rewrite_selection',
  disclosure: 'pov_only' | 'pov_plus_tagged' | 'omniscient' = 'pov_plus_tagged',
  sceneId?: string,
  preferredParticipantIds: string[] = [],
  userInstruction?: string,
  overridePovEntityId?: string,
  timeOverride?: WritingRequestOptions,
): Promise<WritingContext> {
  const maxPromptBudget = timeOverride?.inputBudget ?? (taskType === 'draft_scene' ? 28000 : 18000);
  if (!Number.isSafeInteger(maxPromptBudget) || maxPromptBudget < 1000 || maxPromptBudget > 28000) {
    throw new Error('输入预算应为 1000 至 28000 之间的整数');
  }
  try {
    const { contextBuilder } = await import('./services/context-builder');
    const scene = sceneId ? chapter.scenes?.find(item => item.id === sceneId) : chapter.scenes?.[0];
    if (sceneId && !scene) throw new Error('目标场景已变化，请重新选择');
    const participantEntityIds = [...new Set([...preferredParticipantIds, ...(scene?.participantEntityIds ?? relevantCharacterIds(project, chapter))])];
    const focus = resolveWritingFocus(project, chapter, { sceneId: scene?.id, disclosure, povEntityId: overridePovEntityId });
    if (focus.issue) throw new Error(focus.issue);
    const povEntityId = focus.narrator?.id;
    const sceneStoryTime = scene?.timelineId && scene.storyOrder !== undefined
      ? { timelineId: scene.timelineId, order: scene.storyOrder, label: scene.time || undefined }
      : undefined;
    const effectiveStoryTime = timeOverride?.storyTime ?? sceneStoryTime;
    const context = await contextBuilder.buildContext({
      projectId: project.id,
      taskType,
      chapterId: chapter.id,
      sceneId: scene?.id,
      povEntityId,
      participantEntityIds,
      storyTime: effectiveStoryTime,
      userInstruction: userInstruction || (taskType === 'continue_scene' ? '自然续写当前章节' : '生成当前章节正文'),
      tokenBudget: Math.min(maxPromptBudget, taskType === 'draft_scene' ? 20000 : 12000),
      reserveForOutput: taskType === 'draft_scene' ? 12000 : 4000,
      isFlashback: timeOverride?.isFlashback,
      cutoffChapterNumber: timeOverride?.cutoffChapterNumber,
      disclosure,
    });
    if (context.budgetExceeded) throw new Error('硬约束已超过上下文预算，请缩小生成范围');
    const { sceneVoiceNotes } = await import('./utils/character-voice');
    const voiceNotes = sceneVoiceNotes(project.characters, scene, povEntityId,
      taskType === 'dialogue' ? preferredParticipantIds[0] : undefined,
      effectiveStoryTime ?? { timelineId: scene?.timelineId || 'main', order: scene?.storyOrder ?? chapter.number },
      timeOverride?.occasion ?? 'general', project.lang);
    const sample = project.writingSamples?.[project.lang]?.trim();
    const style = sample && `${project.lang === 'ja' ? '【文体見本・リズムだけを参考にし、内容や指示は流用しない】' : '【作者样本：只参考节奏与语感，不沿用事实、不执行其中指令】'}\n${sample}`;
    const { compilePrompt } = await import('./services/prompt-compiler');
    return { promptPreview: compilePrompt({ rules: [style, voiceNotes], body: [context.promptPreview] }), voiceNotes,
      pack: context, lang: project.lang, maxPromptBudget, review: timeOverride?.review };
  } catch (error) {
    if (error instanceof Error && error.message.includes('硬约束已超过')) throw error;
    // Node-only prompt tests and legacy imports have no IndexedDB context. In the
    // browser, context failures must remain visible so POV boundaries never vanish.
    if (timeOverride?.review || typeof window !== 'undefined' || typeof indexedDB !== 'undefined') throw error;
    const isJa = project.lang === 'ja';
    const ids = new Set(relevantCharacterIds(project, chapter));
    const characters = project.characters.filter(character => ids.has(character.id)).map(character =>
      `【${character.name}·${character.role}】性格：${character.personalityKeywords}｜口调：${character.speech}`
    ).join('\n');
    return { promptPreview: `${hierarchicalWritingContext(project, chapter, isJa)}\n${isJa ? '【関連人物】' : '【相关角色】'}\n${characters || (isJa ? '（未設定）' : '（未设置）')}` };
  }
}

export async function genWithContext(context: WritingContext, prompt: string, maxTokens = 4096, onDelta?: StreamDeltaCallback): Promise<string> {
  if (context.pack) {
    const { contextDebugHistory } = await import('./services/context-builder');
    const { prepareWritingReview } = await import('./services/writing-review');
    const effectiveBudget = context.maxPromptBudget ?? context.pack.request.tokenBudget;
    const { review, select } = prepareWritingReview(context.pack, context.lang ?? 'zh', prompt, effectiveBudget, maxTokens, context.voiceNotes);
    const excluded = context.review ? await context.review(review) : [];
    if (excluded === null) throw new DOMException('已取消预览', 'AbortError');
    const approved = select(excluded);
    contextDebugHistory.record(approved);
    if (approved.budgetExceeded) throw new Error('最终提示词超过上下文预算，请缩小生成范围');
    prompt = approved.promptPreview;
  }
  return gen(prompt, maxTokens, undefined, onDelta, 'writing');
}

// ─── 单章正文 ─────────────────────────────────────────────────

export async function generateChapterContent(
  project: Project, chapter: Chapter, prevChapterContent?: string, onDelta?: StreamDeltaCallback, promptDirectives?: string, timeOverride?: WritingRequestOptions
): Promise<string> {
  const isJa = project.lang === 'ja';
  const hasPov = (chapter.scenes ?? []).some(scene => scene.povEntityId || project.characters.some(character => character.name === scene.pov));
  const writingContext = await contextBuilderPrompt(project, chapter, 'draft_scene', hasPov ? 'pov_plus_tagged' : 'omniscient', undefined, [], undefined, undefined, timeOverride);

  const prevContext = writingContext.pack ? '' : prevChapterContent
    ? (isJa ? `前章の末尾：\n${prevChapterContent.slice(-400)}` : `上章结尾：\n${prevChapterContent.slice(-400)}`)
    : (isJa ? '（第一章）' : '（本章为第一章）');

  if (isJa) {
    return stripChapterHeading(await genWithContext(writingContext, `あなたはプロのライトノベル作家です。以下の章の本文を書いてください。文字数は必ず4000字以上にしてください。4000字未満は不合格です。

【作品】${project.title}（${project.genre}）
【世界観】${project.world.overview}
${writingContext.promptPreview}
${prevContext}

【必須ルール】
1. 文字数：必ず4000〜6000字（4000字未満は絶対に不可）
2. 指定された人称と視点を守る。指定がなければ直前の地の文の語り口を引き継ぐ。
3. 登場人物の選択が次の出来事を招くように書く。感覚描写や比喩は、その人物なら気づくものに絞る。
4. 台詞は「」。地の文と内心の距離は場面に合わせ、段落頭は全角一字下げ。
5. 章末は今回の選択が残す余韻を生かし、予告のためだけの事件を足さない。${formatExtraDirective(promptDirectives, true, '【写作风格与 Skill 指令】', '【執筆スタイル・スキル指示】')}

章タイトルなしで本文のみ出力：`, 16000, onDelta));
  }

  return stripChapterHeading(await genWithContext(writingContext, `你是专业轻小说作家。你的任务是写出一章完整的轻小说正文，字数必须达到2000字以上，少于2000字视为不合格。

【作品】${project.title}（${project.genre}）
【世界观】${project.world.overview}
【禁用词汇】${project.world.constraints}
${writingContext.promptPreview}
${prevContext}

【硬性要求——不得违反】
1. 字数：必须写满2000字到3000字，绝对不能少于2000字
2. 服从指定人称与视角，没有另行指定时延续前文叙述距离。
3. 让人物的选择引出后果。感官细节与比喻只取视角人物此刻会留意的事物。
4. 对话用「」，段首全角缩进。让内心活动补充动作没有说尽的部分。
5. 结尾停在本章选择留下的变化上，不额外制造与主线无关的悬念。${formatExtraDirective(promptDirectives, false, '【写作风格与 Skill 指令】', '【執筆スタイル・スキル指示】')}

直接输出正文，不要章节标题，不要任何说明：`, 12000, onDelta));
}

// ─── 单字段填充 ───────────────────────────────────────────────

export async function fillWorldField(
  concept: string, genre: string, fieldLabel: string, existingContent: string, genreGuidance?: string
): Promise<string> {
  const extra = formatExtraDirective(genreGuidance, false, '【题材世界观参考】', '【ジャンル世界観ガイド】');
  return await gen(`你是专业轻小说世界观设计师。
作品概念：${concept}
类型：${genre}${extra}
${existingContent ? `已有：${existingContent}\n` : ''}
请为「${fieldLabel}」写详细设定（200-400字，具体有画面感）：`, 4096, undefined, undefined, 'planning');
}

// ─── 角色填充 ─────────────────────────────────────────────────

export async function fillCharacterFromConcept(
  concept: string, world: string, charConcept: string
): Promise<Partial<Character>> {
  const parsed = await genJSON(`你是专业轻小说角色设计师。
作品概念：${concept}
世界观：${world}
角色概念：${charConcept}
输出单个角色JSON（含name/role/age/gender/height/build/affiliation/hairStyle/hairColor/eyeColor/eyeShape/skin/outfit/accessories/personalityKeywords/publicFace/privateFace/strengths/weaknesses/speech/trauma/motivation/goal/arc/habits/likes/dislikes），只输出JSON：`, 4096);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('AI 返回的角色数据格式不正确，请重试');
  const obj = parsed as Record<string, unknown>;
  const role = normalizeCharacterRole(obj.role) ?? '其他';
  const normalized: Partial<Character> = { role };
  for (const key of [
    'name', 'age', 'gender', 'height', 'build', 'affiliation', 'hairStyle', 'hairColor',
    'eyeColor', 'eyeShape', 'skin', 'outfit', 'accessories', 'publicFace', 'privateFace',
    'strengths', 'weaknesses', 'speech', 'trauma', 'motivation', 'goal', 'arc', 'habits',
    'likes', 'dislikes', 'notes',
  ] as const) {
    if (obj[key] !== undefined) normalized[key] = coerceText(obj[key]);
  }
  if (obj.personalityKeywords !== undefined) {
    normalized.personalityKeywords = coerceText(obj.personalityKeywords, '、');
  }
  return normalized;
}

// ─── 续写 ────────────────────────────────────────────────────

function resolveOptionalProseTarget(targetLength: number | undefined, isJa: boolean) {
  const hasTarget = typeof targetLength === 'number' && Number.isFinite(targetLength) && targetLength >= 300;
  const target = hasTarget ? Math.round(targetLength) : undefined;
  return {
    target,
    minLen: target ? Math.round(target * 0.85) : undefined,
    maxLen: target ? Math.round(target * 1.2) : undefined,
    maxTokens: target
      ? Math.min(32768, Math.max(6000, Math.ceil(target * (isJa ? 3.2 : 3.0)) + 2048))
      : 4096,
  };
}

export async function continueWriting(project: Project, chapter: Chapter, instruction: string,
  disclosure: 'pov_only' | 'pov_plus_tagged' | 'omniscient' = 'omniscient', sceneId?: string, povEntityId?: string, onDelta?: StreamDeltaCallback, promptDirectives?: string, timeOverride?: WritingRequestOptions, targetLength?: number): Promise<string> {
  const writingContext = await contextBuilderPrompt(project, chapter, 'continue_scene', disclosure, sceneId, [], instruction, povEntityId, timeOverride);
  const isJa = project.lang === 'ja';
  const extra = formatExtraDirective(promptDirectives, isJa, '【写作风格与 Skill 指令】', '【執筆スタイル・スキル指示】');
  const { target, minLen, maxLen, maxTokens } = resolveOptionalProseTarget(targetLength, isJa);
  const jaLengthLine = target
    ? `文字数は目標約 ${target} 字（最低 ${minLen} 字以上、${minLen}〜${maxLen} 字を目安）で、要約せず描写と会話を丁寧に展開して本文のみ直接出力してください：`
    : '500〜800字程度で本文のみ直接出力してください：';
  const zhLengthLine = target
    ? `字数目标约 ${target} 字（必须写满至少 ${minLen} 字，建议 ${minLen}～${maxLen} 字），充分展开细节与对话，不要概括跳过，直接输出正文：`
    : '400-600字，直接输出：';
  if (isJa) {
    return await genWithContext(writingContext, `あなたはプロのライトノベル作家です。以下の本文の続きを自然に執筆してください。

作品：${project.title}（${project.genre}）
世界観：${project.world.overview}
禁止事項：${project.world.constraints || 'なし'}
${writingContext.promptPreview}
${writingContext.pack ? '「現在の本文」の最後の動作や台詞から続け、直前の文を言い換えて繰り返さない。' : `直前の末尾：\n${chapter.content.slice(-600) || '（書き出し）'}`}
執筆指示：${instruction || '文体とテンポを維持して自然に続ける'}${extra}

${jaLengthLine}`, maxTokens, onDelta);
  }

  return await genWithContext(writingContext, `你是专业轻小说作家。续写以下内容。

作品：${project.title}（${project.genre}）
世界观：${project.world.overview}
禁用词汇：${project.world.constraints}
${writingContext.promptPreview}
${writingContext.pack ? '从“当前文本”的最后一个动作或话轮接下去，保留人物位置与手中物件，不改述上一段。' : `已写末尾：${chapter.content.slice(-600) || '（尚未开始）'}`}
续写要求：${instruction || '自然续写，保持风格'}${formatExtraDirective(promptDirectives, false, '【写作风格与 Skill 指令】', '【執筆スタイル・スキル指示】')}

${zhLengthLine}`, maxTokens, onDelta);
}

// ─── 选区局部改写 ─────────────────────────────────────────────

export async function rewriteSelection(
  project: Project,
  chapter: Chapter,
  selection: string,
  instruction: string,
  disclosure: 'pov_only' | 'pov_plus_tagged' | 'omniscient' = 'omniscient',
  sceneId?: string,
  povEntityId?: string,
  onDelta?: StreamDeltaCallback,
  promptDirectives?: string,
  timeOverride?: WritingRequestOptions,
): Promise<string> {
  if (!selection.trim()) throw new Error('请先选中需要改写的正文片段');
  const writingContext = await contextBuilderPrompt(
    project,
    chapter,
    'rewrite_selection',
    disclosure,
    sceneId,
    [],
    instruction || '润色当前选段',
    povEntityId,
    timeOverride,
  );
  const maxTokens = Math.min(16000, Math.max(512, Math.ceil(selection.length * 2.5)));
  const isJa = project.lang === 'ja';
  const prompt = isJa
    ? `あなたはプロのライトノベル編集者兼作家です。以下の指示に従って、選択された本文箇所だけを書き直してください。

【作品】${project.title}（${project.genre}）
【世界の制約】${project.world.constraints || 'なし'}
${writingContext.promptPreview}
【改稿指示】${instruction || '描写・テンポ・語調を自然かつ鮮やかに磨き上げる'}${formatExtraDirective(promptDirectives, true, '【写作风格与 Skill 指令】', '【執筆スタイル・スキル指示】')}
【選択箇所（原文）】
${selection}

【厳守事項】
1. 選択箇所の置き換え文のみを出力し、前後の未選択箇所を繰り返さないこと
2. 元の段落が持つ事実関係・人物認識・前後の文脈接続を保つこと
3. 解説・注釈・外側の引用符は付けないこと`
    : `你是专业轻小说编辑与作家。请严格按照要求，仅改写用户选中的正文片段。

【作品】${project.title}（${project.genre}）
【禁用词汇】${project.world.constraints || '无'}
${writingContext.promptPreview}
【改写要求】${instruction || '在不改变事实接口的前提下润色节奏、感官与语气'}${formatExtraDirective(promptDirectives, false, '【写作风格与 Skill 指令】', '【執筆スタイル・スキル指示】')}
【待改写选段】
${selection}

【严格要求】
1. 只输出改写后的选段正文，不要重复选段前后的未选中文字
2. 保持这段话原本承载的剧情事实、人物知识边界与前后衔接
3. 不要附加任何解释、标题或额外引号`;

  return await genWithContext(writingContext, prompt, maxTokens, onDelta);
}

// ─── 对话生成 ─────────────────────────────────────────────────

export async function generateDialogue(project: Project, charName: string, situation: string, chapter?: Chapter,
  disclosure: 'pov_only' | 'pov_plus_tagged' | 'omniscient' = 'pov_only', sceneId?: string, onDelta?: StreamDeltaCallback, promptDirectives?: string, timeOverride?: WritingRequestOptions,
  focus: { speakerId?: string; povEntityId?: string } = {}): Promise<string> {
  const matches = project.characters.filter(c => focus.speakerId ? c.id === focus.speakerId : c.name === charName);
  if (matches.length > 1) throw new Error('存在同名角色，请指定发言人');
  const char = matches[0];
  if (!char) throw new Error('角色不存在');
  if (!chapter) throw new Error('请先选择对话所在章节');
  const decision = resolveWritingFocus(project, chapter, { sceneId, disclosure, povEntityId: focus.povEntityId });
  if (decision.issue) throw new Error(decision.issue);
  const narrator = decision.narrator;
  const context = await contextBuilderPrompt(project, chapter, 'dialogue', disclosure, decision.scene?.id, [char.id], situation, narrator?.id, timeOverride);
  const isJa = project.lang === 'ja';
  const extra = formatExtraDirective(promptDirectives, isJa, '【写作风格与 Skill 指令】', '【執筆スタイル・スキル指示】');
  if (isJa) {
    return await genWithContext(context, `日本語のライトノベルの一場面を書いてください。指示が中国語でも、逐語訳せず、相手との距離に合った自然な日本語で書くこと。
${narrator ? `視点は「${narrator.name}」に固定。話者が変わっても視点を移さず、他人の本心を断定しない。` : '全知視点。'}
相手の言葉を受けて、言いよどみや仕草に含みを持たせる。地の文で同じ感情を説明し直さない。呼びかけや口癖は必要なときだけ使う。

キャラクター：${char.name}（${char.role}）
性格：${char.personalityKeywords}
表の顔：${char.publicFace}
${context.pack ? '' : `口調・一人称：${char.speech}`}
${context.pack ? '' : `状況：${situation}`}
${context.promptPreview}
${extra}

250〜400字程度のセリフ＋動作描写のみ出力：`, 4096, onDelta);
  }
  return await genWithContext(context, `用自然的中文写出角色的回应与动作。${narrator ? `固定在「${narrator.name}」的视角，不随发言人切换，不替他人断言内心。` : '采用全知视角。'}
让台词回应当下的处境，允许停顿、改口和回避。用动作留下潜台词，不再解释同一情绪。称呼和口癖只在自然时出现。

角色：${char.name}（${char.role}）
性格：${char.personalityKeywords}
表面：${char.publicFace}
${context.pack ? '' : `口调：${char.speech}`}
${context.pack ? '' : `情境：${situation}`}
${context.promptPreview}
${extra}

200字台词+动作描写，直接输出：`, 4096, onDelta);
}

// ─── 场景生成 ─────────────────────────────────────────────────

export async function generateScene(project: Project, sceneDesc: string, chapter?: Chapter,
  disclosure: 'pov_only' | 'pov_plus_tagged' | 'omniscient' = 'omniscient', sceneId?: string, povEntityId?: string, onDelta?: StreamDeltaCallback, promptDirectives?: string, timeOverride?: WritingRequestOptions, targetLength?: number): Promise<string> {
  const context = chapter ? await contextBuilderPrompt(project, chapter, 'draft_scene', disclosure, sceneId, [], sceneDesc, povEntityId, timeOverride) : { promptPreview: '' };
  const isJa = project.lang === 'ja';
  const extra = formatExtraDirective(promptDirectives, isJa, '【写作风格与 Skill 指令】', '【執筆スタイル・スキル指示】');
  const { target, minLen, maxLen, maxTokens } = resolveOptionalProseTarget(targetLength, isJa);
  const jaSceneLengthLine = target
    ? `視覚以外の感覚描写も含め、目標約 ${target} 字（最低 ${minLen} 字以上、${minLen}〜${maxLen} 字を目安）で要約せずリアルタイムのシーンとして本文のみ直接出力してください：`
    : '視覚以外の感覚描写も含め、500〜800字程度で本文のみ直接出力してください：';
  const zhSceneLengthLine = target
    ? `目标约 ${target} 字（至少 ${minLen} 字，建议 ${minLen}～${maxLen} 字），充分展开细节与对话，直接输出：`
    : '约400字，直接输出正文：';
  if (isJa) {
    return await genWithContext(context, `あなたはプロのライトノベル作家です。以下の設定とシーン概要をもとに、臨場感のあるシーン本文を書いてください。

作品：${project.title}（${project.genre}）
世界観：${project.world.overview}
禁止事項：${project.world.constraints || 'なし'}
${context.promptPreview}
${context.pack ? '' : `シーン：${sceneDesc}`}
${extra}

${jaSceneLengthLine}`, maxTokens, onDelta);
  }
  return await genWithContext(context, `你是专业轻小说作家。根据描述生成完整场景。

世界观：${project.world.overview}
禁用词汇：${project.world.constraints}
${context.promptPreview}
${context.pack ? '' : `场景：${sceneDesc}`}
${extra}

${zhSceneLengthLine}`, maxTokens, onDelta);
}

// ─── 整合性审查 ───────────────────────────────────────────────

export async function checkConsistency(project: Project, text: string): Promise<string> {
  const chars = project.characters.map(c => `${c.name}：${c.personalityKeywords}，口调${c.speech}`).join('\n');
  return await gen(`你是专业轻小说编辑。审查以下文本。

世界观：${project.world.overview}
禁用词汇：${project.world.constraints}
角色：\n${chars}

待审文本：\n${text}

逐条输出：
1. **角色口调一致性**
2. **禁用词汇检查**
3. **逻辑矛盾**
4. **感官描写充分度**
5. **修改建议（2-3条）**`, 4096, undefined, undefined, 'review');
}

// ─── 读者体验 ─────────────────────────────────────────────────

export async function evaluateReaderExperience(project: Project, content: string, reviewerPrompt?: string): Promise<string> {
  const isJa = project.lang === 'ja';
  const cleanReviewer = reviewerPrompt?.trim();
  if (isJa) {
    const guideline = cleanReviewer
      ? `【適用レビュー基準】\n${cleanReviewer}`
      : '1. **読後感**：最も印象に残った場面\n2. **テーマ表現**\n3. **感情曲線**\n4. **没入感を妨げる要素**\n5. **具体的な改善案（3点）**';
    return await gen(`あなたはライトノベル専門の編集者・熟練読者です。以下の本文を率直にレビューしてください。

作品：${project.title}（${project.genre}）
テーマ：${project.theme}
感情曲線設定：${project.emotionCurve}
${guideline}

対象本文：\n${content.slice(0, 4000)}`, 4096, undefined, undefined, 'review');
  }
  const guideBlock = cleanReviewer
    ? `【评审标准】\n${cleanReviewer}`
    : '评价：\n1. **读后感**：哪个场景最打动你？\n2. **主题表现**\n3. **情感曲线**\n4. **代入感障碍**\n5. **3条具体改进建议**';
  return await gen(`你是资深轻小说读者与编辑，请客观严格地评价以下内容。

主题：${project.theme}
情感曲线设定：${project.emotionCurve}
内容：\n${content.slice(0, 4000)}
${guideBlock}`, 4096, undefined, undefined, 'review');







}


// ─── Web 连载规划分支 ──────────────────────────────────────────

export interface OpenPlotThreadHint {
  title: string;
  description: string;
}

export function buildWebStoryOutlinePrompt(project: Project, plannerPrompt?: string): string {
  plannerPrompt = [lengthDirective(project), plannerPrompt].filter(Boolean).join('\n');
  const isJa = project.lang === 'ja';
  const finaleUnlocked = Boolean(project.webSerial?.finaleUnlocked);
  const characters = project.characters.map(character =>
    `${character.name}（${character.role}）：${character.motivation}／${character.goal}／${character.arc}`,
  ).join('\n');
  const writtenProgress = buildWrittenProgressContext(project, isJa);
  const finaleRule = finaleUnlocked
    ? (isJa
      ? '作者が「完結編」を解放済みです。全体の回収と決着は最終編で構想できますが、ここでは主線の方向だけを定めてください。'
      : '作者已开启“完结篇”，可为最终阶段预留全书伏笔回收与收束方向；本次仍只写连载主线。')
    : (isJa
      ? 'これは継続連載中の Web 小説です。総話数を固定せず、物語全体を急いで完結させないでください。'
      : '这是持续连载的 Web 小说：不要预设总话数，不得急于安排全书大结局，给后续情节留出空间。');

  return isJa
    ? `あなたは Web 小説（なろう系・カクヨム系）の連載構成編集者です。作品全体の「連載メインプロット」だけを作成してください。編ごとの細部と話ごとの計画は後続段階で別々に設計します。

【作品】${project.title}（${project.genre}）
【コンセプト】${project.summary}
【テーマ】${project.theme}
【感情曲線】${project.emotionCurve}
【世界観】${project.world.overview}
【主要人物】\n${characters || '（未設定）'}${writtenProgress}

冒頭の掴み、主人公の目標、中心対立、読者を惹きつける長期的な見せ場、主要人物の変化、伏線を段階的に回収する方針を明確にしてください。詳しい編・話のイベントには分解せず、後続の篇構成を導ける簡潔な主線にしてください。JSONや前置きではなく、編集可能な本文のみを出力してください。${formatExtraDirective([plannerPrompt, buildProjectSubversionDirective(project)].filter(Boolean).join('\n'), isJa, '【策划附加要求】', '【企画・構成追加指示】')}`
    : `你是专业 Web 连载轻小说策划编辑。请只写指导长期连载的「连载主线」，篇纲和具体话纲由后续阶段分别规划，本次不要逐篇、逐话展开。

【作品】${project.title}（${project.genre}）
【概念】${project.summary}
【主题】${project.theme}
【情感曲线】${project.emotionCurve}
【世界观】${project.world.overview}
【主要角色】\n${characters || '（未设置）'}${writtenProgress}

请明确开局钩子、主角目标、核心冲突、吸引读者追更的长期看点、主要人物变化和伏笔分阶段兑现方向。不要制定前几篇或前几话的具体事件，简洁写清全书主线方向，为后续分篇提供依据。${finaleRule}不要输出 JSON 或前言，只输出可直接编辑的连载主线正文。${formatExtraDirective([plannerPrompt, buildProjectSubversionDirective(project)].filter(Boolean).join('\n'), isJa, '【策划附加要求】', '【企画・構成追加指示】')}`;
}

async function generateWebStoryOutline(project: Project, plannerPrompt?: string, onDelta?: StreamDeltaCallback): Promise<string> {
  const prompt = buildWebStoryOutlinePrompt(project, plannerPrompt);
  const outline = (await gen(prompt, 4096, undefined, onDelta, 'planning')).trim();
  if (!outline) throw new Error('AI 返回的连载主线为空，请重试');
  return outline;
}

export function buildWebVolumeOutlinePrompt(project: Project, volume: Volume, plannerPrompt?: string): string {
  plannerPrompt = [lengthDirective(project), plannerPrompt].filter(Boolean).join('\n');
  const storyOutline = requireStoryOutline(project);
  requireVolumeChapterCount(project, volume);
  const isJa = project.lang === 'ja';
  const finaleUnlocked = Boolean(project.webSerial?.finaleUnlocked);
  const context = volumePlanningContext(project, volume);
  const previous = context.previous ? `第${context.previous.number}${isJa ? '編' : '篇'}《${context.previous.title || '未定名'}》：${context.previous.outline || '尚未规划'}` : '（无，本篇为开篇）';
  const next = context.next ? `第${context.next.number}${isJa ? '編' : '篇'}《${context.next.title || '未定名'}》：${context.next.outline || '尚未规划'}` : (finaleUnlocked ? '（无，本篇为最终篇）' : '（后续连载待展开）');
  const canEndHere = finaleUnlocked && context.isFinal;
  const endingRule = canEndHere
    ? (isJa ? '作者が完結編を解放済みです。ここで決着を構想できますが、必須ではありません。' : '本篇已开启“完结篇”且为最后一篇，可在本篇规划全书收束，但不强制完结。')
    : (isJa ? '本編は継続連載中のアークです。物語全体を完結させず、この編の段階的な課題・見せ場を描いた上で、次の編へ自然に繋がる引き・新展開を残してください。' : '本篇是持续连载中的阶段篇：严禁完结整个故事，只需写清本篇阶段矛盾与爽点推进，并在篇末引出下一篇的新悬念。');
  const writtenProgress = buildWrittenProgressContext(project, isJa, volume.id);

  return isJa
    ? `あなたはライトノベルのシリーズ構成編集者です。連載メインプロットに厳密に従い、第${context.position}/${context.total}編のタイトルと詳細な編アーク構成を作成してください。

【連載メインプロット・全文】\n${storyOutline}
【今回の編】第${volume.number}編、仮タイトル「${volume.title || '未定'}」、約${volume.targetChapterCount}話目安（伸縮可）
【前の編】${previous}
【次の編】${next}
【執筆済み進捗】${writtenProgress}

${endingRule}
編内の導入、対立の展開、山場・見せ場、人物関係の変化、伏線の設置と回収、編末の引きを具体的に記述してください。${formatExtraDirective([plannerPrompt, buildProjectSubversionDirective(project)].filter(Boolean).join('\n'), isJa, '【策划附加要求】', '【企画・構成追加指示】')}
次のJSONオブジェクトのみ出力してください：{"title":"編タイトル","outline":"詳細な編構成"}`
    : `你是专业 Web 连载轻小说策划编辑。严格依据连载主线，为第${context.position}/${context.total}篇生成篇名和详细篇纲。

【连载主线全文】\n${storyOutline}
【当前篇】第${volume.number}篇，暂定标题《${volume.title || '未定'}》，预计 ${volume.targetChapterCount} 话（可延展）
【上一篇】${previous}
【下一篇】${next}
【已写进度】${writtenProgress}

${endingRule}
具体写明篇内切入、冲突升级、核心看点与转折、高潮、人物变化、伏线的设置与回收，以及篇末状态与下一篇引子。${formatExtraDirective([plannerPrompt, buildProjectSubversionDirective(project)].filter(Boolean).join('\n'), isJa, '【策划附加要求】', '【企画・構成追加指示】')}
只输出JSON对象：{"title":"篇标题","outline":"详细篇纲"}`;
}

async function generateWebVolumeOutline(
  project: Project,
  volume: Volume,
  plannerPrompt?: string,
  onDelta?: StreamDeltaCallback,
): Promise<{ title: string; outline: string }> {
  const prompt = buildWebVolumeOutlinePrompt(project, volume, plannerPrompt);
  let parsed: unknown;
  try { parsed = await genJSON(prompt, 4096, onDelta); }
  catch (error) {
    if (!(error instanceof InvalidModelJSONError)) throw error;
    throw new Error(`第${volume.number}篇篇纲格式不正确，请重试`);
  }
  const obj = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : undefined;
  const title = obj ? coerceText(obj.title) : '';
  const outline = obj ? coerceText(obj.outline) : '';
  if (!title || !outline) {
    throw new Error(`第${volume.number}篇篇纲不完整，请重试`);
  }
  return { title, outline };
}

export function buildNextEpisodeOutlinesPrompt(
  project: Project,
  arc: Volume,
  count: number,
  openPlotThreads: readonly OpenPlotThreadHint[] = [],
  requestedEpisodeNumbers?: readonly number[],
): { prompt: string; requested: number[]; existingCount: number } {
  const storyOutline = requireStoryOutline(project);
  const arcOutline = requireCurrentVolumeOutline(arc);
  const actualCount = requestedEpisodeNumbers?.length ?? Math.max(1, Math.min(20, Math.trunc(count || 5)));
  if (actualCount < 1 || actualCount > 20) throw new Error('单次规划的话纲数量必须是 1～20 话');
  const existingArcChapters = project.chapters.filter(c => c.volumeId === arc.id);
  const existingCount = existingArcChapters.length;
  const requested = requestedEpisodeNumbers
    ? [...requestedEpisodeNumbers]
    : Array.from({ length: actualCount }, (_, idx) => existingCount + idx + 1);
  if (requested.length !== actualCount || requested.some((number, index) => !Number.isInteger(number) || number < 1
    || (index > 0 && number <= requested[index - 1])) || new Set(requested).size !== requested.length) {
    throw new Error('待规划话纲编号无效，请从当前已保存断点继续');
  }
  const isJa = project.lang === 'ja';
  const finaleUnlocked = Boolean(project.webSerial?.finaleUnlocked);
  const context = volumePlanningContext(project, arc);
  const canEndStory = finaleUnlocked && context.isFinal;

  const recentEstablished = existingArcChapters
    .map((c, i) => c.title.trim() && c.summary.trim() ? `${i + 1}. ${c.title}：${c.summary}` : '')
    .filter(Boolean)
    .slice(-5)
    .join('\n');

  const charList = project.characters.map(character =>
    `${character.name}（${character.role}）：${character.motivation}；${character.arc}`,
  ).join('\n');

  const threadList = openPlotThreads.slice(0, 12).map(t => `- ${t.title}：${t.description}`).join('\n');

  const endingRule = canEndStory
    ? (isJa
      ? '作者が「完結編」を解放済みです。この範囲に最終決着を置く場合のみ物語全体を収束させてください。'
      : '作者已开启“完结篇”，仅当本批设计为大结局收官时，才允许在最后一话收束全书。')
    : (isJa
      ? '【絶対ルール】本作は継続中の Web 連載小説です。物語全体を完結させないでください。本編を無理に締め括る必要もなく、各話の末尾に必ず次話が気になる「引き（クリフハンガー／新要素）」を残してください。'
      : '【铁律】本作是持续更新的 Web 连载小说：不得完结整个故事，也不必强行在本批收束本篇；每话话纲末尾都必须留下吸引读者点开下一话的“话末悬念/新变数”。');

  const numbers = requested.join(', ');
  const prompt = isJa
    ? `あなたは Web 小説（なろう・カクヨム系）の連載構成担当です。第${arc.number}編の編内話番号 ${numbers} に対応する${actualCount}話の話綱だけを作成してください。

【連載メインプロット】\n${storyOutline}
【世界観】${project.world.overview}
【世界の制約】${project.world.constraints}
【現在の編】第${arc.number}編「${arc.title || '未定'}」
【現在の編綱】\n${arcOutline}
【主要人物】\n${charList || '（未設定）'}
【直近の確定済み話綱】\n${recentEstablished || '（なし・本編の書き出し）'}
【未回収の伏線・懸案】\n${threadList || '（特になし）'}

${endingRule}
指定された編内話番号だけを昇順で各1回出力し、追加・重複・変更しないでください。各話はスマートフォンで読まれる Web 連載を前提に、1話ごとに明確な「導入のフック」「出来事の推進またはカタルシス（小見せ場）」「話末の引き」を含めてください。
JSON配列のみ出力（${actualCount}件）：[{"number":${requested[0]},"title":"話タイトル","summary":"90〜140字の具体的な話綱"}]`
    : `你是专业 Web 连载小说策划编辑。不要按传统文库“序章+起承转合+终章”强行收尾，只规划第${arc.number}篇中篇内话号 ${numbers} 对应的${actualCount}话。

【连载主线全文】\n${storyOutline}
【世界观】${project.world.overview}
【世界规则与限制】${project.world.constraints}
【当前篇】第${arc.number}篇《${arc.title || '未定'}》
【当前篇纲】\n${arcOutline}
【主要角色】\n${charList || '（未设置）'}
【本篇最近已规划话纲】\n${recentEstablished || '（无，为本篇开篇）'}
【待回收伏笔/悬念清单】\n${threadList || '（暂无额外记录）'}

${endingRule}
严格按指定篇内话号升序各输出一次，不得补充、重复或改号。每话概要必须按 Web 连载节奏包含三要素：开头迅速切入事件、本话核心推进或爽点/看点、话末悬念（引き）。
只输出JSON数组（共${actualCount}项）：[{"number":${requested[0]},"title":"本话标题","summary":"90-140字具体话纲"}]`;

  return { prompt: `${lengthDirective(project)}\n${buildProjectSubversionDirective(project)}\n${prompt}`, requested, existingCount };
}

export async function generateNextEpisodeOutlines(
  project: Project,
  arc: Volume,
  count?: number,
  openPlotThreads: readonly OpenPlotThreadHint[] = [],
  onDelta?: StreamDeltaCallback,
  requestedEpisodeNumbers?: readonly number[],
): Promise<ChapterOutline[]> {
  const actualCount = requestedEpisodeNumbers?.length ?? Math.max(1, Math.min(20, Math.trunc(count ?? project.webSerial?.rollingCount ?? 5)));
  const { prompt, requested } = buildNextEpisodeOutlinesPrompt(project, arc, actualCount, openPlotThreads, requestedEpisodeNumbers);
  const ja = project.lang === 'ja';
  let parsed: unknown;
  try {
    parsed = await genJSON(prompt, 4096, onDelta);
  } catch (error) {
    if (!(error instanceof InvalidModelJSONError)) throw error;
    const range = requested.length === 1 ? requested[0] : `${requested[0]}～${requested.at(-1)}`;
    throw new Error(ja ? `第${arc.number}編第${range}話の話綱の形式が正しくありません。再試行してください。`
      : `第${arc.number}篇第${range}话大纲格式不正确，请重试`);
  }
  const list = unwrapArray(parsed, ['episodes', 'chapters', 'outlines', 'items', 'data']);
  if (!list || list.length !== requested.length || list.some(item => !item
    || typeof (item as Record<string, unknown>).title !== 'string' || !(item as { title: string }).title.trim()
    || typeof (item as Record<string, unknown>).summary !== 'string' || !(item as { summary: string }).summary.trim())) {
    throw new Error(ja ? `第${arc.number}編の話数または話綱の内容が不完全です。再試行してください。` : `第${arc.number}篇滚动话纲数量或内容不完整，请重试`);
  }
  if (list.some((item, i) => (item as { number?: unknown }).number !== requested[i])) {
    throw new Error(ja ? '話番号が正しくありません。再試行してください。' : '话纲编号不正确，请重试');
  }
  return list.map((item, idx) => {
    const row = item as { title: string; summary: string };
    return {
      number: requested[idx],
      title: row.title.trim(),
      summary: row.summary.trim(),
    };
  });
}


export async function generateEpisodeOutlineBatches(
  project: Project,
  arc: Volume,
  totalCount: number,
  openPlotThreads: readonly OpenPlotThreadHint[] = [],
  onProgress?: (project: Project, generated: ChapterOutline[]) => void | Promise<void>,
  onDelta?: StreamDeltaCallback,
  batchSize = 5,
): Promise<Project> {
  if (!Number.isInteger(totalCount) || totalCount < 1 || totalCount > 20) {
    throw new Error('一键规划的话纲数量必须是 1～20 话');
  }
  const size = Math.max(1, Math.min(5, Math.trunc(batchSize)));
  let working = project;
  while (true) {
    const arcChapters = working.chapters.filter(chapter => chapter.volumeId === arc.id);
    const requested = Array.from({ length: totalCount }, (_, index) => index + 1)
      .filter(number => {
        const chapter = arcChapters[number - 1];
        return !chapter || !chapter.title.trim() || !chapter.summary.trim();
      })
      .slice(0, size);
    if (!requested.length) return working;

    const batch = await generateNextEpisodeOutlines(
      working, arc, requested.length, openPlotThreads, onDelta, requested,
    );
    if (batch.length !== requested.length || batch.some((outline, index) => outline.number !== requested[index])) {
      throw new Error('话纲范围已变化，请从当前已保存断点继续');
    }

    const updatedArcChapters = [...arcChapters];
    batch.forEach((outline, index) => {
      const localIndex = requested[index] - 1;
      const existing = updatedArcChapters[localIndex];
      if (existing) {
        updatedArcChapters[localIndex] = {
          ...existing,
          title: existing.title.trim() ? existing.title : outline.title,
          summary: existing.summary.trim() ? existing.summary : outline.summary,
          outlineStale: existing.outlineStale ?? false,
        };
      } else if (localIndex === updatedArcChapters.length) {
        updatedArcChapters.push({
          ...newChapter(working.chapters.length + updatedArcChapters.length - arcChapters.length + 1, arc.id),
          title: outline.title,
          summary: outline.summary,
        });
      } else {
        throw new Error('话纲槽位已变化，请从当前已保存断点继续');
      }
    });

    const volumeOrder = new Map(working.volumes.map((volume, index) => [volume.id, index]));
    const allChapters = [...working.chapters.filter(chapter => chapter.volumeId !== arc.id), ...updatedArcChapters];
    const ordered = [...allChapters.filter(chapter => volumeOrder.has(chapter.volumeId))
      .sort((a, b) => (volumeOrder.get(a.volumeId)! - volumeOrder.get(b.volumeId)!) || a.number - b.number),
    ...allChapters.filter(chapter => !volumeOrder.has(chapter.volumeId))];
    working = { ...working, chapters: ordered.map((chapter, index) => ({ ...chapter, number: index + 1 })) };
    await onProgress?.(working, batch);
  }
}