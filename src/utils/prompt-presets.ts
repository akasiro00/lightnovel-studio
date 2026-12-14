import type { Lang } from '../types';

export type PromptRole = 'writer' | 'translator' | 'reviewer' | 'validator' | 'planner';
export type WritingSkillCategory = 'jp_format' | 'prose' | 'dialogue' | 'pacing' | 'plot' | 'custom';
export type NarrativeVoice = '' | 'first_ore' | 'first_boku' | 'first_watashi' | 'third_close';

export interface PromptTemplate {
  id: string;
  role: PromptRole;
  title: string;
  titleJa?: string;
  description: string;
  content: string;
  contentJa?: string;
  builtIn: boolean;
  lang?: Lang | 'both';
}

export interface WritingStylePreset {
  id: string;
  name: string;
  nameJa?: string;
  description: string;
  tags: string[];
  prompt: string;
  promptJa?: string;
  builtIn: boolean;
  lang?: Lang | 'both';
}

export interface WritingSkill {
  id: string;
  name: string;
  nameJa?: string;
  description: string;
  category: WritingSkillCategory;
  prompt: string;
  promptJa?: string;
  builtIn: boolean;
  lang?: Lang | 'both';
}

export interface PromptProfileSelection {
  activePromptIds: Partial<Record<PromptRole, string>>;
  activeStyleId?: string;
  activeSkillIds: string[];
  narrativeVoice?: NarrativeVoice;
}

export interface PromptConfigScopeData {
  customPrompts: PromptTemplate[];
  promptOverrides: Record<string, { content: string; contentJa?: string }>;
  customStyles: WritingStylePreset[];
  styleOverrides: Record<string, { prompt: string; promptJa?: string }>;
  customSkills: WritingSkill[];
  skillOverrides: Record<string, { prompt: string; promptJa?: string }>;
  selection: PromptProfileSelection;
}

export interface MergedPromptWorkspace {
  prompts: PromptTemplate[];
  styles: WritingStylePreset[];
  skills: WritingSkill[];
  activePromptIds: Record<PromptRole, string>;
  activeStyleId?: string;
  activeSkillIds: string[];
  narrativeVoice: NarrativeVoice;
}

export const PROMPT_ROLE_META: Record<PromptRole, { label: string; sub: string; defaultId: string }> = {
  writer: { label: '作家提示词', sub: '正文 / 续写 / 场景 / 对话 / 改写基调', defaultId: 'writer-ln-default' },
  translator: { label: '翻译提示词', sub: '双语对照 / 忠实日译 / 自然日文化 / 文学改编', defaultId: 'translator-ln-zh-ja' },
  reviewer: { label: '审核提示词', sub: '责任编辑审稿 / 留存率 / 情感体验', defaultId: 'reviewer-ln-editor' },
  validator: { label: '校验提示词', sub: '设定校閲 / 日轻表記校正 / 连续性核查', defaultId: 'validator-continuity-koetsu' },
  planner: { label: '规划提示词', sub: '总纲 / 卷纲 / 章纲策划附注', defaultId: 'planner-ln-arc' },
};

export const NARRATIVE_VOICE_OPTIONS: Array<{
  value: NarrativeVoice;
  label: string;
  promptZh: string;
  promptJa: string;
}> = [
  { value: '', label: '沿用章节/场景设定', promptZh: '', promptJa: '' },
  {
    value: 'first_ore',
    label: '第一人称「俺」（男主爽朗/吐槽口吻）',
    promptZh: '采用贴近主角口语的第一人称（「我/俺」口吻），内心吐槽自然、行动果断、视角严格限于主角所见所思。',
    promptJa: '一人称「俺」の視点で統一すること。軽快で等身大なモノローグと自然なツッコミを交え、主人公が直接見聞きし思考できる範囲のみを描写する。',
  },
  {
    value: 'first_boku',
    label: '第一人称「僕」（少年感/内敛细腻）',
    promptZh: '采用第一人称「我/僕」的细腻少年视角，注重微妙的情绪波动、心理距离与委婉反差。',
    promptJa: '一人称「僕」の視点で統一すること。繊細な心理の揺れや相手との距離感、控えめな言葉の裏にある本音を丁寧にすくい取る。',
  },
  {
    value: 'first_watashi',
    label: '第一人称「私」（女主/贵族/知性视角）',
    promptZh: '采用第一人称「我/私」的女性或知性角色视角，注重观察细节、礼仪与潜台词。',
    promptJa: '一人称「私」の視点で統一すること。細やかな観察眼と上品さ、または場面に応じた強かさ・内面の感情を自然に表現する。',
  },
  {
    value: 'third_close',
    label: '第三人称密着視点（文库本主流）',
    promptZh: '采用第三人称限知密着视角，紧贴当前视角人物的感官、认知与呼吸节奏，避免全知上帝视角剧透。',
    promptJa: '三人称一元視点（密着視点）で書くこと。カメラを現在の視点人物の肩越しに固定し、その人物の感覚・認知・感情の範囲だけで情景を語る。',
  },
];

export const BUILT_IN_PROMPTS: PromptTemplate[] = [
  {
    id: 'writer-ln-default',
    role: 'writer',
    title: '王道轻小说作家',
    titleJa: '王道ライトノベル作家',
    description: '兼顾画面感、角色声线与章节节奏的标准轻小说主笔设定',
    content: '以轻小说主笔身份执笔。先辨认视角人物眼下想做什么、遇到什么阻力、这一段结束时发生了什么变化，不输出分析。只写此人此时能感知或推断的内容，猜测不能写成定论。让角色在措辞、回避的话题和应答速度上有区别，不靠反复喊名字和堆口癖区分。让设定在影响选择时出现；动作或对白已传达的情绪，旁白不要重复解释。沿用指定人称与前文节奏，停在本次任务的落点。',
    contentJa: 'ライトノベルの本文を執筆する。中国語の指示は場面の設計として読み、語順をなぞらない。誰が何をしなかったのか、何をまだ知らないのかを確かめ、理由が伏せられていれば補わない。視点人物の目に留まる順に描き、主語が明らかなら省き、動作の主が入れ替わるところで示す。台詞は相手との距離に応じて敬語や言いさしを選ぶ。呼びかけや口癖を毎回入れず、返事の間や話題のそらし方にも個性を出す。仕草で伝わる感情を地の文で解説し直さない。指定の人称と語り口を守り、次の展開を先取りしない。',
    builtIn: true,
    lang: 'both',
  },
  {
    id: 'writer-narou-web',
    role: 'writer',
    title: '日式网络连载作家',
    titleJa: 'なろう系・Web連載作家',
    description: '适合手机竖屏阅读的高节奏、强期待感、轻快直白连载风格',
    content: '采用 Web 连载高节奏叙事：段落简短（每段 1~3 句），常用空行留出阅读呼吸；开场 300 字内明确当前看点或冲突；通过具体反应和对比凸显爽感，拒绝晦涩长句与无意义拖沓。',
    contentJa: '「小説家になろう」「カクヨム」等のWeb連載向けに特化した執筆方針をとること。スマホ閲覧を意識して1段落は1〜3文で短く区切り、適度に改行を挟む。導入で引きを作り、ストレスを溜めすぎずカタルシスと期待感をテンポよく提示する。',
    builtIn: true,
    lang: 'both',
  },
  {
    id: 'translator-ln-zh-ja',
    role: 'translator',
    title: '轻小说中文日译',
    titleJa: 'ライトノベル中日翻訳',
    description: '用于双语对照模块的中日文学翻译，可在项目或全局范围自定义',
    content: '以熟悉轻小说语感的中日译者身份工作。准确保留原文事实、人物关系、叙事视角、信息揭示顺序和语气差异；结合当前翻译模式写成自然的日语小说正文。人物称呼、专名和惯用表达遵循作品术语表及已确认译稿，不擅自补写动机、解释潜台词或改变文化背景。',
    contentJa: 'ライトノベルに精通した中日翻訳者として作業する。原文の事実、人物関係、視点、情報を明かす順序、語気の違いを正確に保ち、選択された翻訳モードに沿った自然な日本語の小説本文にする。呼称・固有名詞・慣用表現は作品の用語集と確定済み訳稿に従い、動機や行間を補ったり、文化背景を置き換えたりしない。',
    builtIn: true,
    lang: 'both',
  },
  {
    id: 'reviewer-ln-editor',
    role: 'reviewer',
    title: '日轻责任编辑审稿（毒舌实务向）',
    titleJa: 'ラノベ文芸編集者・辛口レビュー',
    description: '参照 novel2agent-jp 编辑审稿理念，不留情面地挑出节奏、动机与描写隐患',
    content: '以轻小说责任编辑的眼光通读。读者在开篇期待什么？人物的哪次选择改变了局势？结尾兑现或延后了哪项期待？找出读者容易失去方向、认错说话人或被说明打断的具体位置。按影响排序，用短引文定位，说明阅读影响，再给保留作者意图的最小改法。区分文本矛盾、待核实信息与个人偏好，证据不足时不要编造缺陷。',
    contentJa: '文庫の担当編集者として、冒頭で読者に何を期待させ、誰の選択で事態が動き、結末で何に答えたかを追う。話者を取り違える箇所、動機が読み取れない転換、説明で勢いが途切れる箇所を短く引用する。読者への影響が大きい順に、意図を残せる最小限の直し方を示す。本文の矛盾と、資料不足で判断できない点、好みの違いを分ける。',
    builtIn: true,
    lang: 'both',
  },
  {
    id: 'reviewer-narou-retention',
    role: 'reviewer',
    title: 'Web连载留存与爽点评估',
    titleJa: 'Web連載・読者離脱チェック',
    description: '专查前几段劝退点、手机端可读性与章末追更欲',
    content: '从 Web 连载付费/追更读者视角审查本章：1) 哪里容易让读者划走（密密麻麻的纯说明、主角过于被动憋屈、无关水字）；2) 爽点/情绪释放是否到位；3) 结尾钩子是否足够让人想点下一章；4) 给出段落节奏精简建议。',
    contentJa: 'Web小説の読者（スマホ閲覧・1話数分で読む層）の視点から離脱リスクを診断してください。1) 読む手が止まる箇所（長すぎる地の文、冗長な回想、主人公の受動性） 2) 期待感・カタルシスの到達度 3) 引き（クリフハンガー）の強度 4) 削るべき部分と伸ばすべき部分の提案。',
    builtIn: true,
    lang: 'both',
  },
  {
    id: 'reviewer-reader-emotion',
    role: 'reviewer',
    title: '核心读者情感与代入感评审',
    titleJa: '読者没入感・感情曲線レビュー',
    description: '聚焦情感曲线贴合度、角色羁绊张力与感官沉浸感',
    content: '作为深度轻小说读者评估本作的情感流动：1) 最具情绪张力的一幕及其原因；2) 情感曲线推进是否自然，有没有突兀转折；3) 角色间对话是否有化学反应；4) 哪些抽象心理描写可以改成动作/环境细节以增强代入感。',
    contentJa: '熱心なライトノベル読者として没入感と感情の動きを評価してください。1) 最も心を動かされた場面と理由 2) 感情曲線の繋がり（唐突さや説明不足の有無） 3) 掛け合いの魅力と空気感 4) 感情表現をより生々しくするための具体的な提案3点。',
    builtIn: true,
    lang: 'both',
  },
  {
    id: 'validator-continuity-koetsu',
    role: 'validator',
    title: '设定、时间线与视角校对',
    titleJa: '設定矛盾・時系列・POV 校閲',
    description: '严格分离「校閲」工序：专查时间线、持有物、地理距离、人物知识边界与硬约束违禁词',
    content: '执行专业校閲检查：逐项核对时间顺序与昼夜天气变化、人物位置移动与持物状态、超时代违禁词残留，以及当前视角人物是否说出/知道其尚未获知的情报（POV 越界）。只列有明确文本依据的矛盾与风险。',
    contentJa: 'プロの校閲者として事実関係の整合性のみを厳密に検証してください。時間経過・天候・人物の移動と所持品・世界観の禁止事項違反・視点人物が知り得ない情報の先回り（POV違反）を洗い出し、具体的な矛盾点と修正案を指摘してください。',
    builtIn: true,
    lang: 'both',
  },
  {
    id: 'validator-jp-kosei',
    role: 'validator',
    title: '日文用字、口吻与排版校对',
    titleJa: '表記ゆれ・口調・組版ルール校正',
    description: '专查日文/双语轻小说排版本体：ら抜き言葉、汉字假名统一、括弧规范、三点省略号/破折号双连与台词人称一致性',
    content: '先独立通读日文，标出直译语序、主语重复、长定语歧义、敬语距离突变、连续同形句尾和解释过度。参照角色在当前场合的自称、称呼和前文排版，不把有意的口语、方言和停顿统一改成书面语。再对照已提供的原文，核实动作主体、否定范围、数字专名、因果和揭露时点；缺原文时注明未对照。每处只引必要短句，说明风险并给最小修订，勿添加原文没有的动机。',
    contentJa: 'まず日本語だけを読み、主語の繰り返し、修飾先の曖昧さ、直訳調の接続、語尾の単調さを点検する。相手や場面に照らして自称・呼称・敬語を確かめ、方言や意図的な言いさしは残す。表記や約物は作品内の用例を優先する。原文があれば次に、動作主、否定の範囲、数値、固有名詞、因果、情報を明かす時点を照合する。原文がなければ未照合と明記する。疑問箇所を短く引き、理由と最小限の修正案を示す。',
    builtIn: true,
    lang: 'both',
  },
  {
    id: 'planner-ln-arc',
    role: 'planner',
    title: '商业轻小说卷/章策划',
    titleJa: '商業ラノベ・アーク構成プランナー',
    description: '强调起承转合、卷末收束、伏笔回收节奏与角色成长弧',
    content: '策划总纲与卷章时，明确这卷向读者提出的问题，让主角在互有代价的选择间作决定。每章由上一章的后果引出，写清谁因何行动、结果怎样改变关系或下一步计划。日常段落也要让人物距离或读者预期发生变化。分别安排线索出现、角色获知、读者得知与回收的位置。卷末回答本卷的核心问题，给下一卷留下由此产生的新难题。遵守指定输出结构。',
    contentJa: 'シリーズ構成として、一巻を通じて読者が答えを待つ問いを定める。主人公が何を選び、何を失うのかを軸に、その結果が次の章の行動を促すようにつなぐ。日常回では二人の距離や読者の予想がどう変わるかを決める。伏線を置く場面、人物が気づく場面、読者に明かす場面を区別する。巻末では今巻の問いに答え、その決着から次の課題を生む。指定された出力形式を守る。',
    builtIn: true,
    lang: 'both',
  },
  {
    id: 'planner-web-hook',
    role: 'planner',
    title: 'Web连载强钩子与节奏策划',
    titleJa: 'Web小説・引き重視構成プランナー',
    description: '专为日区连载优化：开篇三话定基调，每章末尾留悬念钩子',
    content: '面向连载平台读者设计章节大纲：第 1~3 章快速抛出现实痛点与核心金手指/反转看点；每章结尾尽量留下明确悬念、反差揭晓或下一步行动目标，避免连续多章纯过渡铺垫。',
    contentJa: 'Web連載向け構成として、冒頭3話以内に作品の核心（コンセプト・差別化要素・最初のカタルシス）を提示し、ほぼ全ての章末に次話への明確な引き・謎・期待感を配置すること。',
    builtIn: true,
    lang: 'both',
  },
];

export const BUILT_IN_WRITING_STYLES: WritingStylePreset[] = [
  {
    id: 'style-narou-web',
    name: '轻快网文',
    nameJa: 'なろう系・Web軽快体',
    description: '适合异世界转生、无双、迷宫攻略：短段高频换行、口语化内心吐槽、高对话与节奏推动',
    tags: ['异世界', 'Web连载', '快节奏'],
    prompt: '采用日区 Web 连载轻快文风：短段高换行，对话与吐槽密实推进，内心独白口语生动，遇到设定自然用比喻或行动一笔带过，始终保持强烈的推进感与爽点预期。',
    promptJa: 'Web小説（なろう・カクヨム系）らしい軽快な文体で書くこと。地の文は1〜2文でこまめに改行し、会話と軽妙な心のツッコミでテンポを保つ。重厚すぎる説明を避け、状況と面白さをストレートかつ爽快に伝える。',
    builtIn: true,
    lang: 'both',
  },
  {
    id: 'style-bunko-classic',
    name: '经典文库风',
    nameJa: '文庫本王道（電撃・MF文庫系）',
    description: '商业文库出版质感：紧凑电影镜头感、细腻感官意象、精准留白与场景张力',
    tags: ['商业文库', '画面感', '王道'],
    prompt: '采用日系商业文库本（电击/MF/Fami通文库系）质感：以镜头远近景切换组织段落，善用声音、光线、温度与物品细节渲染氛围，台词与动作之间留出精准的停顿与余韵。',
    promptJa: '商業文庫（電撃文庫・MF文庫J等）のクオリティを意識した洗練された文体で書くこと。情景の光・音・温度といった五感描写を効果的に差し込み、セリフの行間にキャラクターの感情と余韻を滲ませる。',
    builtIn: true,
    lang: 'both',
  },
  {
    id: 'style-romcom-banter',
    name: '恋爱喜剧对手戏',
    nameJa: 'ラブコメ・掛け合い特化',
    description: '恋爱喜剧专精：你来我往的轻快对口相声、微表情反差萌与微妙心跳停顿',
    tags: ['恋爱喜剧', '对话', '反差萌'],
    prompt: '采用恋爱喜剧对白驱动文风：人物交锋有来有回，抓准吐字重音、视线躲闪、嘴硬心软与突如其来的半拍沉默，用动作细节传达未说出口的好感与尴尬。',
    promptJa: 'ラブコメ特化の掛け合い文体で書くこと。小気味よい会話のキャッチボール、照れ隠しや言い淀み、不意の沈黙や視線の揺らぎなど、距離が近づく瞬間の空気感と可愛らしさ・甘酸っぱさを細やかに描く。',
    builtIn: true,
    lang: 'both',
  },
  {
    id: 'style-isekai-battle',
    name: '异世界热血战斗',
    nameJa: '異世界バトル・燃え展開',
    description: '高燃战斗场景：短促斩切动词、空间距离与招式交换感、压迫感与逆转节奏',
    tags: ['战斗', '高燃', '异能'],
    prompt: '采用高张力战斗文风：交锋瞬间多用极短句与强动词加速节奏，清晰交代站位距离、攻击意图与代价反制，用冲击声响与呼吸极限营造临场压迫感。',
    promptJa: 'バトル・アクション特化の熱量ある文体で書くこと。攻防の瞬間は短い体言止めや強い動詞を畳み掛けてスピード感を出し、間合い・視界・戦術の駆け引きと一撃の重みを臨場感たっぷりに描く。',
    builtIn: true,
    lang: 'both',
  },
  {
    id: 'style-villainess-court',
    name: '反派千金与宫廷博弈',
    nameJa: '悪役令嬢・宮廷駆け引き',
    description: '恶役千金/宫廷权谋：大小姐敬语体、微笑藏针的社交辞令、贵族礼仪与暗流博弈',
    tags: ['恶役千金', '宫廷', '腹黑'],
    prompt: '采用华丽克制的贵族社交文风：注意敬语层级、茶会/舞会礼仪细节与得体微笑下的心理博弈，台词表面优雅从容、言外之意暗藏锋芒或绝地反击。',
    promptJa: '悪役令嬢・宮廷ものに相応しい気品と駆け引きのある文体で書くこと。丁寧な敬語や令嬢口調の中に皮肉・牽制・本音を忍ばせ、ドレスや茶会などの所作を通して貴族社会特有の緊張感と痛快な逆転を描く。',
    builtIn: true,
    lang: 'both',
  },
  {
    id: 'style-slice-of-life',
    name: '青春群像日常',
    nameJa: '日常・青春群像',
    description: '青春日常/群像：季节风物、放学后黄昏光影、克制却悠长的生活细节',
    tags: ['日常', '青春', '治愈'],
    prompt: '采用清澈细腻的青春日常文风：捕捉季节温差、便利店灯光、电车摇晃与微不足道的闲聊，不强行制造狗血戏剧性，从生活细节中沉淀出成长与轻微的酸涩感。',
    promptJa: '瑞々しい青春・日常群像の文体で書くこと。放課後の空気、季節の匂い、何気ない雑談のズレや小さな優しさを、大げさな演出に頼らず静かで心地よいリズムで綴る。',
    builtIn: true,
    lang: 'both',
  },
];

export const BUILT_IN_WRITING_SKILLS: WritingSkill[] = [
  {
    id: 'skill-jp-typography',
    name: '日轻排版与用字规范',
    nameJa: '日本商業ラノベ組版ルール',
    description: '强制遵守全角缩进、双连 …… / ――、！？后空格、「」台词内无结尾句号等日轻出版规范',
    category: 'jp_format',
    prompt: '严格遵守轻小说组版规范：每段首行使用全角空格「　」缩进（以「或（开头的对话行按作品习惯统一）；对话用「」、心声或强调/专名用『』；省略号与破折号必须双连（……、――）；感叹号与问号后除括号前外接全角空格；避免现代口语语法错误（日语避开ら抜き言葉）。',
    promptJa: '日本の商業ライトノベル組版ルールを厳守すること：1) 地の文の段落頭は全角スペース「　」で字下げ（会話文「」行の字下げは原則なし） 2) 三点リーダー「……」とダッシュ「――」は必ず2文字連続で使う 3) 「！」「？」の直後には（閉じ括弧の直前を除き）全角スペースを入れる 4) セリフ「」の末尾には句点「。」を付けない 5) 「ら抜き言葉」など不自然な口語崩れを避ける。',
    builtIn: true,
    lang: 'both',
  },
  {
    id: 'skill-show-dont-tell',
    name: 'Show, Don\'t Tell（用画面代贴标签）',
    nameJa: '感情の「説明」を「描写」へ変換',
    description: '禁止“他很愤怒/难过/复杂”，改用手指攥白、声音发哑、茶杯轻颤等可拍摄细节呈现',
    category: 'prose',
    prompt: '严格执行 Show, Don\'t Tell：禁止直接写“他很愤怒/惊讶/悲伤/松了口气”，必须转化为镜头能拍到的微动作、肌肉紧绷、呼吸频率、视线下移或环境声音变化。',
    promptJa: '「Show, don\'t tell」を徹底すること。「悲しかった」「怒りを覚えた」「緊張した」と感情語で要約せず、指先の震え・喉の渇き・視線の泳ぎ・持ち物の扱いなど、映像として見える具体的な仕草や生理反応で感情を伝える。',
    builtIn: true,
    lang: 'both',
  },
  {
    id: 'skill-dialogue-voice',
    name: '角色口吻与对手戏',
    nameJa: 'キャラ別口調と生きた掛け合い',
    description: '守住每个角色的一人称/口癖/停顿与打断，杜绝所有角色像同一个人说话',
    category: 'dialogue',
    prompt: '强化角色对话声线与互动感：严格区分各角色的一人称、敬语程度、句尾语气与说话习惯；允许话讲一半被插嘴、冷场停顿或答非所问，禁止台词变成互相解释设定的汇报演讲。',
    promptJa: 'セリフの個性化と掛け合いの生々しさを高めること。各キャラの一人称・二人称・語尾・思考の癖を厳格に維持し、食い気味の割り込み・言いよどみ・視線だけで返す間などを織り交ぜ、AI的な説明セリフを一切排する。',
    builtIn: true,
    lang: 'both',
  },
  {
    id: 'skill-cliffhanger',
    name: '章末悬念',
    nameJa: '強烈な章末フック設計',
    description: '确保场景/章节结尾留出意想不到的反转、疑问或下一拍冲突引信',
    category: 'pacing',
    prompt: '在结尾前最后 3 句收紧焦点：不要以安全平稳的感想总结收尾，而是落在一句意味深长的台词、突入视野的异常细节、突然打破平静的敲门/讯息或必须做出的抉择上。',
    promptJa: 'シーンや章の終わり方で強い「引き」を作ること。無難なまとめや感想で閉じず、不穏な違和感・予想外のセリフ・新たな事実の露見・次の行動を迫られる瞬間で切り、思わず次を読みたくなる余韻を残す。',
    builtIn: true,
    lang: 'both',
  },
  {
    id: 'skill-battle-choreography',
    name: '战斗场面与空间描写',
    nameJa: '殺陣・空間把握と打撃感',
    description: '明确双方站位、技能冷却/代价、环境障碍物与节奏急缓变化',
    category: 'prose',
    prompt: '战斗与动作场面注重空间和因果：随时点明敌我距离、高低差、视线遮挡与地形利用；一击的威力通过受击后的反冲、空气破响和后续破绽体现，而非空洞堆砌华丽形容词。',
    promptJa: 'アクション・戦闘描写では空間配置と因果関係を明確にすること。間合い・足場・障害物・スキルの代償や隙を具体的に描き、一撃ごとの手応えと息継ぎの緩急で迫力を生む。',
    builtIn: true,
    lang: 'both',
  },
  {
    id: 'skill-inner-monologue',
    name: '心理独白',
    nameJa: '軽妙かつ鋭い心理モノローグ',
    description: '突出“表面冷静应对 vs 内心疯狂盘算/吐槽”的轻小说独白魅力',
    category: 'dialogue',
    prompt: '强化视角人物的心理反差感：对外说辞保持角色人设，内心独白则可以更坦率、敏锐甚至带有反差吐槽，让读者在对话行间读出角色的真实盘算。',
    promptJa: '表向きの言動と内心のギャップを際立たせる心理モノローグを入れること。口に出せない本音・計算・ツッコミを地の文にテンポよく挟み込み、人物への親近感と奥行きを増す。',
    builtIn: true,
    lang: 'both',
  },
  {
    id: 'skill-web-pacing',
    name: '网络连载节奏',
    nameJa: 'Web向け段落・テンポ最適化',
    description: '控制单段长度不超过 3 行，高信息密度且不连堆长段落',
    category: 'pacing',
    prompt: '按 Web 连载阅读体验控制段落节奏：长于 120 字的叙述主动拆成动作停顿或视点切换；每 3~5 段内穿插一次对话或局面变化，防止出现压迫屏幕的大块文字墙。',
    promptJa: 'Web小説としての可読性とテンポを最適化すること。1段落が4行以上続く文字の壁を避け、視点や時間経過の切り替わりでこまめに改行・空行を使い、会話・動作・心理のバランスを軽快に保つ。',
    builtIn: true,
    lang: 'both',
  },
  {
    id: 'skill-foreshadow-pov',
    name: '伏笔与视角控制',
    nameJa: '自然な伏線配置とPOV厳守',
    description: '把伏笔自然藏进日常物件或对话顺带提及，同时死守当前视角认知边界',
    category: 'plot',
    prompt: '伏笔必须伪装成当下合理的日常细节（如顺手放错的物件、一句漫不经心的口误）自然落笔；严禁使用全知语气提前暗示真相，视角人物未知之事绝不在描写中泄露。',
    promptJa: '伏線は「あとから効く違和感」として日常の自然な会話や小道具の中に紛れ込ませること。同時に視点人物の認識限界を厳守し、本人が知り得ない事情を説明口調で漏らさない。',
    builtIn: true,
    lang: 'both',
  },
];

export function emptyPromptScopeData(): PromptConfigScopeData {
  return {
    customPrompts: [],
    promptOverrides: {},
    customStyles: [],
    styleOverrides: {},
    customSkills: [],
    skillOverrides: {},
    selection: {
      activePromptIds: {},
      activeSkillIds: [],
    },
  };
}

export function getLocalizedPromptContent(tpl: PromptTemplate, lang: Lang): string {
  if (lang === 'ja') return (tpl.contentJa?.trim() || tpl.content).trim();
  return tpl.content.trim();
}

export function getLocalizedPromptTitle(tpl: PromptTemplate, lang: Lang): string {
  if (lang === 'ja') return (tpl.titleJa?.trim() || tpl.title).trim();
  return tpl.title.trim();
}

export function getLocalizedStylePrompt(style: WritingStylePreset, lang: Lang): string {
  if (lang === 'ja') return (style.promptJa?.trim() || style.prompt).trim();
  return style.prompt.trim();
}

export function getLocalizedSkillPrompt(skill: WritingSkill, lang: Lang): string {
  if (lang === 'ja') return (skill.promptJa?.trim() || skill.prompt).trim();
  return skill.prompt.trim();
}

export function mergePromptWorkspace(
  globalData: PromptConfigScopeData,
  projectData: PromptConfigScopeData,
  lang: Lang,
): MergedPromptWorkspace {
  const promptOverrideMap = new Map<string, { content: string; contentJa?: string }>();
  for (const [id, ov] of Object.entries(globalData.promptOverrides ?? {})) promptOverrideMap.set(id, ov);
  for (const [id, ov] of Object.entries(projectData.promptOverrides ?? {})) promptOverrideMap.set(id, ov);

  const projectPromptOverrides = projectData.promptOverrides ?? {};
  const applyPromptOv = (tpl: PromptTemplate, ov?: { content: string; contentJa?: string }): PromptTemplate => ({
    ...tpl,
    content: ov?.content?.trim() ? ov.content : tpl.content,
    contentJa: ov?.contentJa !== undefined ? ov.contentJa : tpl.contentJa,
  });

  const promptMap = new Map<string, PromptTemplate>();
  for (const tpl of BUILT_IN_PROMPTS) {
    if (tpl.lang && tpl.lang !== 'both' && tpl.lang !== lang) continue;
    promptMap.set(tpl.id, applyPromptOv(tpl, promptOverrideMap.get(tpl.id)));
  }
  for (const tpl of globalData.customPrompts) {
    if (tpl.lang && tpl.lang !== 'both' && tpl.lang !== lang) continue;
    promptMap.set(tpl.id, { ...applyPromptOv(tpl, projectPromptOverrides[tpl.id]), builtIn: false });
  }
  for (const tpl of projectData.customPrompts) {
    if (tpl.lang && tpl.lang !== 'both' && tpl.lang !== lang) continue;
    promptMap.set(tpl.id, { ...tpl, builtIn: false });
  }

  const styleOverrideMap = new Map<string, { prompt: string; promptJa?: string }>();
  for (const [id, ov] of Object.entries(globalData.styleOverrides ?? {})) styleOverrideMap.set(id, ov);
  for (const [id, ov] of Object.entries(projectData.styleOverrides ?? {})) styleOverrideMap.set(id, ov);

  const projectStyleOverrides = projectData.styleOverrides ?? {};
  const applyStyleOv = (style: WritingStylePreset, ov?: { prompt: string; promptJa?: string }): WritingStylePreset => ({
    ...style,
    prompt: ov?.prompt?.trim() ? ov.prompt : style.prompt,
    promptJa: ov?.promptJa !== undefined ? ov.promptJa : style.promptJa,
  });

  const styleMap = new Map<string, WritingStylePreset>();
  for (const style of BUILT_IN_WRITING_STYLES) {
    if (style.lang && style.lang !== 'both' && style.lang !== lang) continue;
    styleMap.set(style.id, applyStyleOv(style, styleOverrideMap.get(style.id)));
  }
  for (const style of globalData.customStyles) {
    if (style.lang && style.lang !== 'both' && style.lang !== lang) continue;
    styleMap.set(style.id, { ...applyStyleOv(style, projectStyleOverrides[style.id]), builtIn: false });
  }
  for (const style of projectData.customStyles) {
    if (style.lang && style.lang !== 'both' && style.lang !== lang) continue;
    styleMap.set(style.id, { ...style, builtIn: false });
  }

  const skillOverrideMap = new Map<string, { prompt: string; promptJa?: string }>();
  for (const [id, ov] of Object.entries(globalData.skillOverrides ?? {})) skillOverrideMap.set(id, ov);
  for (const [id, ov] of Object.entries(projectData.skillOverrides ?? {})) skillOverrideMap.set(id, ov);

  const projectSkillOverrides = projectData.skillOverrides ?? {};
  const applySkillOv = (skill: WritingSkill, ov?: { prompt: string; promptJa?: string }): WritingSkill => ({
    ...skill,
    prompt: ov?.prompt?.trim() ? ov.prompt : skill.prompt,
    promptJa: ov?.promptJa !== undefined ? ov.promptJa : skill.promptJa,
  });

  const skillMap = new Map<string, WritingSkill>();
  for (const skill of BUILT_IN_WRITING_SKILLS) {
    if (skill.lang && skill.lang !== 'both' && skill.lang !== lang) continue;
    skillMap.set(skill.id, applySkillOv(skill, skillOverrideMap.get(skill.id)));
  }
  for (const skill of globalData.customSkills) {
    if (skill.lang && skill.lang !== 'both' && skill.lang !== lang) continue;
    skillMap.set(skill.id, { ...applySkillOv(skill, projectSkillOverrides[skill.id]), builtIn: false });
  }
  for (const skill of projectData.customSkills) {
    if (skill.lang && skill.lang !== 'both' && skill.lang !== lang) continue;
    skillMap.set(skill.id, { ...skill, builtIn: false });
  }

  const prompts = [...promptMap.values()];
  const styles = [...styleMap.values()];
  const skills = [...skillMap.values()];

  const activePromptIds = {} as Record<PromptRole, string>;
  for (const role of Object.keys(PROMPT_ROLE_META) as PromptRole[]) {
    const candidateId = projectData.selection.activePromptIds[role] ?? globalData.selection.activePromptIds[role];
    const valid = candidateId && prompts.some(p => p.id === candidateId && p.role === role);
    activePromptIds[role] = valid ? candidateId! : PROMPT_ROLE_META[role].defaultId;
  }

  const rawStyleId = projectData.selection.activeStyleId !== undefined
    ? projectData.selection.activeStyleId
    : globalData.selection.activeStyleId;
  const activeStyleId = rawStyleId && styles.some(s => s.id === rawStyleId) ? rawStyleId : undefined;

  const rawSkillIds = projectData.selection.activeSkillIds.length > 0
    ? projectData.selection.activeSkillIds
    : (projectData.selection.activeStyleId !== undefined || projectData.selection.narrativeVoice !== undefined
      ? projectData.selection.activeSkillIds
      : globalData.selection.activeSkillIds);
  const activeSkillIds = [...new Set(rawSkillIds)].filter(id => skills.some(s => s.id === id));

  const narrativeVoice: NarrativeVoice = projectData.selection.narrativeVoice !== undefined
    ? projectData.selection.narrativeVoice
    : (globalData.selection.narrativeVoice ?? '');

  return {
    prompts,
    styles,
    skills,
    activePromptIds,
    activeStyleId,
    activeSkillIds,
    narrativeVoice,
  };
}

export function getEffectiveRolePromptText(
  merged: MergedPromptWorkspace,
  role: PromptRole,
  lang: Lang,
  overrideTemplateId?: string,
): string {
  const targetId = overrideTemplateId || merged.activePromptIds[role];
  const tpl = merged.prompts.find(p => p.id === targetId && p.role === role)
    ?? merged.prompts.find(p => p.role === role);
  return tpl ? getLocalizedPromptContent(tpl, lang) : '';
}

export function composeWritingDirectives(params: {
  writerPrompt?: string;
  style?: WritingStylePreset;
  skills: WritingSkill[];
  narrativeVoice?: NarrativeVoice;
  lang: Lang;
}): string {
  const { writerPrompt, style, skills, narrativeVoice, lang } = params;
  const parts: string[] = [];
  const isJa = lang === 'ja';

  const cleanWriter = writerPrompt?.trim();
  if (cleanWriter) {
    parts.push(`${isJa ? '【作家基本方針】' : '【作家核心设定】'}\n${cleanWriter}`);
  }

  if (style) {
    const styleName = isJa ? (style.nameJa || style.name) : style.name;
    const styleText = getLocalizedStylePrompt(style, lang);
    if (styleText) {
      parts.push(`${isJa ? `【採用文体：${styleName}】` : `【选定文风：${styleName}】`}\n${styleText}`);
    }
  }

  if (narrativeVoice) {
    const voiceOpt = NARRATIVE_VOICE_OPTIONS.find(v => v.value === narrativeVoice);
    const voiceText = voiceOpt ? (isJa ? voiceOpt.promptJa : voiceOpt.promptZh) : '';
    if (voiceText) {
      parts.push(`${isJa ? '【人称・視点指定】' : '【叙事人称与视角】'}\n${voiceText}`);
    }
  }

  if (skills.length > 0) {
    const skillLines = skills
      .map(skill => {
        const sName = isJa ? (skill.nameJa || skill.name) : skill.name;
        const sText = getLocalizedSkillPrompt(skill, lang);
        return sText ? `- ${sName}：${sText}` : '';
      })
      .filter(Boolean);
    if (skillLines.length > 0) {
      parts.push(`${isJa ? '【適用執筆スキル】' : '【叠加写作 Skill】'}\n${skillLines.join('\n')}`);
    }
  }

  return parts.join('\n\n');
}
