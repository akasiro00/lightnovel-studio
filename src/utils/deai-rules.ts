import type { Lang } from '../types';

export type DeaiRuleCategory = 'structure' | 'preaching' | 'emotion' | 'dialogue' | 'punctuation' | 'custom';

export interface DeaiRule {
  id: string;
  title: string;
  instruction: string;
  titleJa?: string;
  instructionJa?: string;
  category: DeaiRuleCategory;
  enabled: boolean;
  builtIn: boolean;
  lang?: Lang | 'both';
}

export interface DeaiRuleSet {
  disabledBuiltInIds: string[];
  customRules: DeaiRule[];
  bannedWords: string[];
}

export interface DeaiFinding {
  kind: 'banned_word' | 'ai_pattern' | 'punctuation';
  label: string;
  matched: string;
  count: number;
  samples: string[];
}

export interface DeaiAnalysis {
  totalHits: number;
  bannedWordHits: number;
  patternHits: number;
  punctuationHits: number;
  findings: DeaiFinding[];
}

export const DEFAULT_DEAI_RULES: DeaiRule[] = [
  {
    id: 'builtin-no-binary-contrast',
    title: '拒绝机械二分对照',
    instruction: '打散“不是……而是……”“与其说……不如说……”“不在于……而在于……”“単なる〜ではなく”等教科书式二元对照句型，用具体事实或直接叙述替代。',
    titleJa: '機械的な二項対立構文を排する',
    instructionJa: '「〜ではなく〜だ」「単なる〜ではなく」「〜というより〜」「本質は〜にある」といった教科書的な対比構文を崩し、具体的な行動や事実の直叙に置き換えること。',
    category: 'structure',
    enabled: true,
    builtIn: true,
    lang: 'both',
  },
  {
    id: 'builtin-no-preaching-tail',
    title: '拒绝上帝视角说教与哲理拔高',
    instruction: '删掉段落结尾的抽象总结、人生感悟与鸡汤升华（如“这让他深刻体会到……”“命运的齿轮开始转动”“更重要的是……”），相信读者理解力，把故事留在具体动作或细节里自然收束。',
    titleJa: '神視点の説教・抽象的まとめを削る',
    instructionJa: '段落末尾の「こうして彼は〜を悟った」「本当に大切なのは〜」「運命の歯車が回り始める」などの説明的な総括や教訓めいた結びを削り、具体的な仕草や余韻で自然に終えること。',
    category: 'preaching',
    enabled: true,
    builtIn: true,
    lang: 'both',
  },
  {
    id: 'builtin-show-dont-tell',
    title: '拒绝情绪标签化（Show, don\'t tell）',
    instruction: '不要直接下判断“他感到无比愤怒/悲伤/复杂情绪”，改用手指收紧、呼吸变化、眼神躲闪、环境物件等可感知的物理细节和生理反应呈现情绪。',
    titleJa: '感情のラベル貼りを避け、描写で示す',
    instructionJa: '「怒りを感じた」「悲しかった」「複雑な感情が込み上げた」と感情語を直接置かず、指先の力み、視線の逸らし方、呼吸の乱れ、周囲の物音など身体反応と情景で伝えること。',
    category: 'emotion',
    enabled: true,
    builtIn: true,
    lang: 'both',
  },
  {
    id: 'builtin-burstiness-no-tricolon',
    title: '拒绝三段式排比与同构段落',
    instruction: '打破连续对称的排比和“总起—展开—拔高”同构段落，有意识地交错极短句、残句与顺畅长句，恢复人类作者的节奏与呼吸感。',
    titleJa: '均質な三段並列と単調な文末反復を崩す',
    instructionJa: '同じ長さの文や「〜だった。〜だった。」といった語尾の連続、機械的な三連フレーズを避け、体言止め・極短文・息の長い一文を織り交ぜてラノベらしい緩急をつけること。',
    category: 'structure',
    enabled: true,
    builtIn: true,
    lang: 'both',
  },
  {
    id: 'builtin-no-novel-cliche',
    title: '拒绝网文/AI 陈词滥调',
    instruction: '剥离“一股暖流涌上心头”“夜幕降临月光如水”“空气仿佛凝固”“嘴角勾起一抹弧度”“刹那间意识到”等空洞套话，改写为符合当下场景与人物视角的具体观察。',
    titleJa: 'AI常套句・手垢のついた表現を書き換える',
    instructionJa: '「胸が熱くなる」「言葉にならない感情」「まるで時間が止まったかのように」「思わず息を呑んだ」「脳裏をよぎった」などの安易なテンプレ表現を、その場限りの固有の観察へ書き換えること。',
    category: 'emotion',
    enabled: true,
    builtIn: true,
    lang: 'both',
  },
  {
    id: 'builtin-natural-dialogue',
    title: '对话去机器人化',
    instruction: '对话必须符合角色口调与处境，允许停顿、答非所问、欲言又止、打断与语气词，禁止人物像 AI 汇报一样条理分明地长篇说教。',
    titleJa: 'セリフの口調と間を自然にする',
    instructionJa: '登場人物の年齢・関係性・性格に沿った自然な口語体を使い、言い淀み・聞き返し・噛み合わない間・言葉の省略を許容して、報告書のような説明セリフを排除すること。',
    category: 'dialogue',
    enabled: true,
    builtIn: true,
    lang: 'both',
  },
  {
    id: 'builtin-punctuation-clean',
    title: '标点与排版净化',
    instruction: '严格克制破折号（——）与解释性冒号（：）的高频堆砌；正文中绝不使用 Markdown 加粗、分点列表或小标题。',
    titleJa: '記号とレイアウトの過剰使用を抑える',
    instructionJa: 'ダッシュ（――）や三点リーダー（……）の連発、地の文での説明用コロン（：）を控え、Markdownの太字・箇条書き・見出しを本文に絶対混ぜないこと。',
    category: 'punctuation',
    enabled: true,
    builtIn: true,
    lang: 'both',
  },
  {
    id: 'builtin-keep-canon',
    title: '严守原意与人物认知边界',
    instruction: '只重塑语言质感与节奏，绝不增删核心剧情事实、不改变事件因果、不剧透超出当前视角人物认知的隐藏信息。',
    titleJa: 'プロット事実と視点人物の知識境界を厳守する',
    instructionJa: '文体とテンポのみを磨き直し、物語の出来事・因果関係・時系列を改変せず、現在の視点人物が知り得ない情報を先回りして書かないこと。',
    category: 'custom',
    enabled: true,
    builtIn: true,
    lang: 'both',
  },
];

export function getDeaiRuleText(rule: DeaiRule, lang: Lang): { title: string; instruction: string } {
  if (lang === 'ja') {
    return {
      title: rule.titleJa ?? rule.title,
      instruction: rule.instructionJa ?? rule.instruction,
    };
  }
  return {
    title: rule.title,
    instruction: rule.instruction,
  };
}

export const DEFAULT_BANNED_WORDS_ZH = [
  '值得注意的是',
  '不难看出',
  '毫无疑问',
  '总而言之',
  '归根结底',
  '换句话说',
  '某种意义上',
  '无声地诉说着',
  '命运的齿轮',
  '一股暖流涌上心头',
  '空气仿佛凝固了',
  '嘴角勾起一抹',
  '眼神中闪过一丝',
  '仿佛一幅画卷',
];

export const DEFAULT_BANNED_WORDS_JA = [
  '運命の歯車',
  '言葉にならない感情',
  '胸が熱くなる',
  'まるで時間が止まったかのように',
  '言い換えれば',
  '注目すべきは',
  '紛れもなく',
  'といっても過言ではない',
  'に他ならない',
  'という名の',
  '複雑な感情',
  '静寂が支配する',
  '空気を張り詰めさせた',
  '鼓動が早鐘のように',
  '思わず息を呑んだ',
  '目を見開いた',
  '脳裏をよぎった',
  '心の奥底で',
];

interface PatternSpec {
  label: string;
  lang: Lang | 'both';
  regex: RegExp;
}

const AI_PATTERN_SPECS: PatternSpec[] = [
  { label: '机械二分句式（不是…而是…）', lang: 'zh', regex: /不是[^。！？\n]{1,32}而是/g },
  { label: '机械二分句式（与其说…不如说…）', lang: 'zh', regex: /与其说[^。！？\n]{1,32}不如说/g },
  { label: '机械二分句式（不在于…而在于…）', lang: 'zh', regex: /不在于[^。！？\n]{1,32}而在于/g },
  { label: '机械递进句式（不仅…而且/更是…）', lang: 'zh', regex: /不仅[^。！？\n]{1,32}(?:而且|更是)/g },
  { label: '上帝视角拔高/说教', lang: 'zh', regex: /(?:这让|这一刻|此刻)[^。！？\n]{0,20}(?:深刻体会到|明白了一个道理|意识到真正的)/g },
  { label: '机械对照句式（単なる…ではなく）', lang: 'ja', regex: /単なる[^。\n]{1,24}ではなく/g },
  { label: '说教总结句式（本当に大切なのは）', lang: 'ja', regex: /本当に大切なのは[^。\n]{1,24}/g },
  { label: '説明的言い換え（つまり／要するに／言い換えれば）', lang: 'ja', regex: /(?:つまり|要するに|言い換えれば)[、，][^。\n]{2,24}/g },
  { label: '過度な比喩（まるで〜のよう）', lang: 'ja', regex: /まるで[^。\n]{2,18}(?:のよう|みたい)/g },
  { label: '抽象的な哲理まとめ', lang: 'ja', regex: /(?:それこそが[^。\n]{2,20}|こうして[^。\n]{2,20}幕が(?:上がった|開いた))/g },
  { label: '説明調の断定語尾（〜に他ならない／過言ではない）', lang: 'ja', regex: /(?:に他ならない|といっても過言ではない)/g },
];

export function emptyDeaiRuleSet(): DeaiRuleSet {
  return { disabledBuiltInIds: [], customRules: [], bannedWords: [] };
}

export function parseBannedWordsInput(raw: string): string[] {
  const seen = new Set<string>();
  const words: string[] = [];
  for (const part of raw.split(/[\n,，、;；]+/)) {
    const word = part.trim();
    if (!word || seen.has(word)) continue;
    seen.add(word);
    words.push(word);
  }
  return words;
}

export function extractWorldConstraintWords(constraints: string): string[] {
  const seen = new Set<string>();
  const words: string[] = [];
  for (const part of constraints.split(/[\n,，、;；/]+/)) {
    const trimmed = part.trim().replace(/^禁用[:：]?\s*/, '');
    if (!trimmed || trimmed.length > 20 || /[。！？]/.test(trimmed) || seen.has(trimmed)) continue;
    seen.add(trimmed);
    words.push(trimmed);
  }
  return words;
}

export function mergeEffectiveDeaiConfig(
  globalSet: DeaiRuleSet,
  projectSet: DeaiRuleSet,
  lang: Lang,
  worldConstraints = '',
): { rules: DeaiRule[]; bannedWords: string[] } {
  const disabled = new Set([
    ...globalSet.disabledBuiltInIds,
    ...projectSet.disabledBuiltInIds,
  ]);
  const rules: DeaiRule[] = [];
  for (const rule of DEFAULT_DEAI_RULES) {
    if (rule.lang && rule.lang !== 'both' && rule.lang !== lang) continue;
    rules.push({ ...rule, enabled: !disabled.has(rule.id) });
  }
  const customMap = new Map<string, DeaiRule>();
  for (const rule of globalSet.customRules) {
    if (!rule.lang || rule.lang === 'both' || rule.lang === lang) {
      customMap.set(rule.id, { ...rule, builtIn: false });
    }
  }
  for (const rule of projectSet.customRules) {
    if (!rule.lang || rule.lang === 'both' || rule.lang === lang) {
      customMap.set(rule.id, { ...rule, builtIn: false });
    }
  }
  rules.push(...customMap.values());

  const defaultWords = lang === 'ja' ? DEFAULT_BANNED_WORDS_JA : DEFAULT_BANNED_WORDS_ZH;
  const wordSet = new Set<string>([
    ...defaultWords,
    ...globalSet.bannedWords,
    ...projectSet.bannedWords,
    ...extractWorldConstraintWords(worldConstraints),
  ]);
  return { rules, bannedWords: [...wordSet] };
}

function collectSample(text: string, index: number, length: number): string {
  const start = Math.max(0, index - 8);
  const end = Math.min(text.length, index + length + 10);
  return text.slice(start, end).replace(/\s+/g, ' ').trim();
}

function findLiteralMatches(text: string, needle: string): number[] {
  if (!needle) return [];
  const positions: number[] = [];
  let from = 0;
  while (from <= text.length - needle.length) {
    const idx = text.indexOf(needle, from);
    if (idx === -1) break;
    positions.push(idx);
    from = idx + Math.max(1, needle.length);
  }
  return positions;
}

export function analyzeAiFlavor(text: string, bannedWords: string[], lang: Lang): DeaiAnalysis {
  const findings: DeaiFinding[] = [];
  let bannedWordHits = 0;
  let patternHits = 0;
  let punctuationHits = 0;

  if (!text.trim()) {
    return { totalHits: 0, bannedWordHits: 0, patternHits: 0, punctuationHits: 0, findings: [] };
  }

  for (const word of bannedWords) {
    const trimmed = word.trim();
    if (!trimmed) continue;
    const positions = findLiteralMatches(text, trimmed);
    if (!positions.length) continue;
    bannedWordHits += positions.length;
    findings.push({
      kind: 'banned_word',
      label: `禁用词：${trimmed}`,
      matched: trimmed,
      count: positions.length,
      samples: positions.slice(0, 3).map(pos => collectSample(text, pos, trimmed.length)),
    });
  }

  for (const spec of AI_PATTERN_SPECS) {
    if (spec.lang !== 'both' && spec.lang !== lang) continue;
    const matches = [...text.matchAll(new RegExp(spec.regex.source, 'g'))];
    if (!matches.length) continue;
    patternHits += matches.length;
    findings.push({
      kind: 'ai_pattern',
      label: spec.label,
      matched: matches[0][0],
      count: matches.length,
      samples: matches.slice(0, 3).map(match => collectSample(text, match.index ?? 0, match[0].length)),
    });
  }

  const dashMatches = [...text.matchAll(/(?:——|――)/g)];
  const thresholdDash = Math.max(3, Math.ceil(text.length / 260));
  if (dashMatches.length >= thresholdDash) {
    const excess = dashMatches.length - thresholdDash + 1;
    punctuationHits += excess;
    findings.push({
      kind: 'punctuation',
      label: lang === 'ja' ? `ダッシュ（――）の多用（計 ${dashMatches.length} 箇所）` : `破折号高频（共 ${dashMatches.length} 处）`,
      matched: dashMatches[0][0],
      count: excess,
      samples: dashMatches.slice(0, 3).map(match => collectSample(text, match.index ?? 0, 2)),
    });
  }

  if (lang === 'ja') {
    const ellipsisMatches = [...text.matchAll(/(?:……|…{2,}|\.{3,})/g)];
    const thresholdEllipsis = Math.max(4, Math.ceil(text.length / 220));
    if (ellipsisMatches.length >= thresholdEllipsis) {
      const excess = ellipsisMatches.length - thresholdEllipsis + 1;
      punctuationHits += excess;
      findings.push({
        kind: 'punctuation',
        label: `三点リーダー（……）の多用（計 ${ellipsisMatches.length} 箇所）`,
        matched: ellipsisMatches[0][0],
        count: excess,
        samples: ellipsisMatches.slice(0, 3).map(match => collectSample(text, match.index ?? 0, match[0].length)),
      });
    }
  }

  const colonMatches = [...text.matchAll(/[^\n「」『』“”]{2,18}：(?![「『“\n])/g)];
  if (colonMatches.length >= 3) {
    punctuationHits += colonMatches.length;
    findings.push({
      kind: 'punctuation',
      label: '叙述中冒号解释过密',
      matched: colonMatches[0][0],
      count: colonMatches.length,
      samples: colonMatches.slice(0, 3).map(match => collectSample(text, match.index ?? 0, match[0].length)),
    });
  }

  const markdownMatches = [...text.matchAll(/(^\s*[-*]\s+|\*\*[^*\n]+\*\*)/gm)];
  if (markdownMatches.length > 0) {
    punctuationHits += markdownMatches.length;
    findings.push({
      kind: 'punctuation',
      label: '存在 Markdown 列表或加粗残留',
      matched: markdownMatches[0][0].trim(),
      count: markdownMatches.length,
      samples: markdownMatches.slice(0, 3).map(match => match[0].trim()),
    });
  }

  return {
    totalHits: bannedWordHits + patternHits + punctuationHits,
    bannedWordHits,
    patternHits,
    punctuationHits,
    findings,
  };
}

export function buildDeaiPrompt(params: {
  text: string;
  lang: Lang;
  title: string;
  genre: string;
  rules: DeaiRule[];
  bannedWords: string[];
  extraInstruction?: string;
  analysis?: DeaiAnalysis;
  contextPreview?: string;
}): string {
  const activeRules = params.rules.filter(rule => rule.enabled);
  const rulesText = activeRules.length
    ? activeRules.map((rule, idx) => {
      const text = getDeaiRuleText(rule, params.lang);
      return `${idx + 1}. 【${text.title}】${text.instruction}`;
    }).join('\n')
    : params.lang === 'ja'
      ? '自然な日本語ライトノベルの文体を保ち、AI特有の定型表現を排すること。'
      : '保持真人小说自然质感，去除机器套话。';
  const bannedText = params.bannedWords.length
    ? params.bannedWords.join('、')
    : (params.lang === 'ja' ? 'なし' : '无');
  const hitSummary = params.analysis?.findings.length
    ? params.analysis.findings.map(item => (params.lang === 'ja'
      ? `- ${item.label}（${item.count}箇所、例：${item.samples[0] || item.matched}）`
      : `- ${item.label}（${item.count} 处，如：${item.samples[0] || item.matched}）`)).join('\n')
    : '';

  if (params.lang === 'ja') {
    return `あなたは熟練の日本のライトノベル編集者兼作家です。以下の本文を「AIらしさ・機械的な定型文・説明調（スロップ）」を徹底的に取り除いた、人間味と呼吸感のある自然な小説本文へ磨き直してください。

【作品】${params.title}（${params.genre}）
【適用する脱AIルール】
${rulesText}

【絶対に使用禁止の語句・表現（以下の語句は別の具体的な描写や自然な言い回しへ必ず置き換えること）】
${bannedText}
${params.contextPreview ? `【参照コンテキスト】\n${params.contextPreview}\n` : ''}
${hitSummary ? `\n【今回検出された要修正箇所】\n${hitSummary}\n` : ''}${params.extraInstruction?.trim() ? `【作者からの追加指示】${params.extraInstruction.trim()}\n` : ''}
【出力ルール】
1. 物語の事実関係・時系列・人物の知識境界・前後の文脈接続は絶対に変えないこと
2. 改稿後の小説本文のみを直接出力し、解説・挨拶・見出し・前後の引用符は一切付けないこと
3. 語尾の単調さを避ける際も、断定を推量（「かもしれない」「と思われる」等）へ弱めたり、重みの異なる文を強引に結合して元の意味・立場を歪めないこと

【原文】
${params.text}`;
  }

  return `你是一位经验丰富的中文轻小说主编与人类作家。请对下面的小说正文做「去 AI 味」精修：剥离机械句式、翻译腔、套路描写与说教总结，恢复真人作家的细节质感、节奏呼吸感与克制留白。

【作品】${params.title}（${params.genre}）
【必须执行的去 AI 味规则】
${rulesText}

【严格禁用词与套话（正文中绝不能原样出现，出现时必须拆解改写为具体动作、感官或口语表达）】
${bannedText}
${params.contextPreview ? `【参考上下文】\n${params.contextPreview}\n` : ''}
${hitSummary ? `\n【本次本地体检命中的待清洗项（请重点替换）】\n${hitSummary}\n` : ''}${params.extraInstruction?.trim() ? `【作者额外要求】${params.extraInstruction.trim()}\n` : ''}
【输出红线】
1. 只重塑文风、句式与表达质感，严禁改动剧情事实、时间顺序、因果逻辑与角色认知边界
2. 直接输出精修后的纯净正文，不要输出修改说明、总结、标题或多余引号

【待去 AI 味原文】
${params.text}`;
}

export interface TargetedParagraphInput {
  index: number;
  text: string;
  prevContext?: string;
  nextContext?: string;
  issues: string[];
}

export function buildTargetedDeaiPrompt(params: {
  paragraphs: TargetedParagraphInput[];
  lang: Lang;
  title: string;
  genre: string;
  rules: DeaiRule[];
  bannedWords: string[];
  extraInstruction?: string;
}): string {
  const activeRules = params.rules.filter(rule => rule.enabled);
  const rulesText = activeRules.length
    ? activeRules.map((rule, idx) => {
      const text = getDeaiRuleText(rule, params.lang);
      return `${idx + 1}. 【${text.title}】${text.instruction}`;
    }).join('\n')
    : params.lang === 'ja'
      ? '自然な日本語ライトノベルの文体を保つこと。'
      : '保持地道轻小说质感，去除机器套话。';
  const bannedText = params.bannedWords.length
    ? params.bannedWords.join('、')
    : (params.lang === 'ja' ? 'なし' : '无');

  const blocks = params.paragraphs.map(item => {
    const issueLabel = item.issues.length ? item.issues.join(' / ') : (params.lang === 'ja' ? '表現の磨き直し' : '文风与节奏润色');
    if (params.lang === 'ja') {
      return [
        `--- 対象段落 #${item.index}（検出問題：${issueLabel}） ---`,
        item.prevContext ? `直前段落（参照のみ・出力不可）：${item.prevContext}` : '',
        `[SEG:${item.index}]`,
        item.text,
        `[/SEG]`,
        item.nextContext ? `直後段落（参照のみ・出力不可）：${item.nextContext}` : '',
      ].filter(Boolean).join('\n');
    }
    return [
      `--- 目标段落 #${item.index}（命中问题：${issueLabel}） ---`,
      item.prevContext ? `前文语境（只读参考，严禁输出）：${item.prevContext}` : '',
      `[SEG:${item.index}]`,
      item.text,
      `[/SEG]`,
      item.nextContext ? `后文语境（只读参考，严禁输出）：${item.nextContext}` : '',
    ].filter(Boolean).join('\n');
  }).join('\n\n');

  if (params.lang === 'ja') {
    return `あなたは熟練の日本のライトノベル編集者兼作家です。指定された [SEG:番号] の対象段落だけを「脱AI・自然なラノベ文体」へピンポイントで書き直してください。周囲の緑段落（参照文）は絶対に出力に含めないでください。

【作品】${params.title}（${params.genre}）
【適用ルール】
${rulesText}

【使用禁止語句】
${bannedText}
${params.extraInstruction?.trim() ? `\n【作者からの追加指示】${params.extraInstruction.trim()}\n` : ''}
【厳守事項】
1. 必ず各対象と同じ番号の [SEG:番号] ... [/SEG] 形式で書き直し後のみを出力すること
2. 物語の事実・数値・固有名詞・キャラクターの口調と人称を保ち、断定を勝手に推量（「かもしれない」等）へ弱めないこと
3. 直前・直後の参照段落を混ぜたり、解説や感想を出力しないこと

${blocks}`;
  }

  return `你是一位经验丰富的日系轻小说主编与作家。请仅对以下标记为 [SEG:编号] 的问题段落做局部「去 AI 味」改写，严禁改动或输出前后只读参考语境。

【作品】${params.title}（${params.genre}）
【必须执行的精修规则】
${rulesText}

【严格禁用词与套话】
${bannedText}
${params.extraInstruction?.trim() ? `\n【作者额外要求】${params.extraInstruction.trim()}\n` : ''}
【输出格式与红线】
1. 必须严格按对应编号的 [SEG:编号]\\n改写后段落\\n[/SEG] 格式逐条输出，不要遗漏任何编号
2. 严守原意、已出场角色名、角色口调、关键数字与前后衔接，不新增设定也不删改事实
3. 不要输出前后参考段落，也不要附加任何解释或 Markdown 标记

${blocks}`;
}
