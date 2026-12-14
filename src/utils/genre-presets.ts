import type { Lang, Project } from '../types';
import type { NarrativeVoice } from './prompt-presets';

export type GenreCategory = 'jp_core' | 'jp_classic' | 'general';

export interface GenrePreset {
  id: string;
  value: string;
  aliases: string[];
  name: string;
  nameJa: string;
  category: GenreCategory;
  accentColor: string;
  summary: string;
  tags: string[];
  coreEngine: string;
  plotSlots: string[];
  pacingGuide: string;
  subversionOps: string[];
  recommendedStyleId?: string;
  recommendedSkillIds: string[];
  recommendedVoice?: NarrativeVoice;
  recommendedLang?: Lang;
  starterTheme?: string;
  starterEmotionCurve?: string;
  starterWorldConstraints?: string;
  plannerDirectiveZh: string;
  plannerDirectiveJa: string;
}

export const GENRE_CATEGORY_META: Record<GenreCategory, { label: string; description: string }> = {
  jp_core: {
    label: '日轻核心套路库',
    description: '含结构原型、节拍器与反套路算子的 7 大深度模板',
  },
  jp_classic: {
    label: '经典日轻细分',
    description: '兼顾主流 Web 连载与商业文库常见细分类目',
  },
  general: {
    label: '通用与网文题材',
    description: '涵盖通用轻小说与中文长篇网文常见分类',
  },
};

export const BUILT_IN_GENRE_PRESETS: GenrePreset[] = [
  // ─── 日轻核心套路库（7 大深度模板） ───────────────────────────
  {
    id: 'isekai-fantasy',
    value: '異世界転生',
    aliases: ['异世界奇幻', '异世界转生', '异世界'],
    name: '异世界奇幻 / 转生',
    nameJa: '異世界転生・ファンタジー',
    category: 'jp_core',
    accentColor: '#7c3aed',
    summary: '以欲望充足与阶梯舞台升级为引擎，在无限连载循环中嵌入反套路变量',
    tags: ['异世界', '阶梯升级', '外挂代价'],
    coreEngine: '欲望充足型 × 无限连载阶梯循环（新舞台→藏拙显威→结怨→突破→打脸→获利→倍增舞台）',
    plotSlots: [
      '异能/外挂武装或隐藏传承解锁现场',
      '未踏破迷宫或未知边境的独占攻略节点',
      '由边境村落→王都学园→国家/大陆博弈的势力阶梯与对手池',
    ],
    pacingGuide: '每卷阶梯式倍增舞台规模与等级上限；单次「显威—打脸—回报」循环内强制嵌入至少 1 个超预期变量。',
    subversionOps: [
      '代价反转：强力外挂伴随不可忽视的社交排斥、记忆磨损或生态反噬代价',
      '规则错位：反派并非单向垫脚石，而是同体系下与主角争夺有限资源的理性竞争对手',
      '知识受限：现代知识并非万能碾压，必须结合当地魔导/生态法则二次发明才可生效',
    ],
    recommendedStyleId: 'style-narou-web',
    recommendedSkillIds: ['skill-web-pacing', 'skill-cliffhanger', 'skill-inner-monologue'],
    recommendedVoice: 'first_ore',
    recommendedLang: 'ja',
    starterTheme: '在陌生法则的世界里重新定义自身价值与守护之物',
    starterEmotionCurve: '压抑试探 → 藏拙破局 → 阶段爽感爆发 → 新舞台危机与悬念',
    starterWorldConstraints: '现代智能手机、互联网、枪械火药（除非设定为魔导替代品）、现代职场黑话',
    plannerDirectiveZh: '按「新舞台→藏拙显威→冲突升级→突破逆转→势力回报→舞台倍增」组织长篇循环；每卷设定明确的阶段天花板，并在常规打脸循环中强制加入至少 1 处代价反转或规则错位，避免无脑碾压换皮。',
    plannerDirectiveJa: '「新舞台→実力隠しと片鱗→対立→突破・逆転→報酬獲得→次舞台への拡張」の成長ループで設計すること。各巻に段階的な上限を設け、単調な無双の焼き直しを防ぐため、1ループごとに必ず「代償の反転」や「敵側の合理的動機」を1つ組み込むこと。',
  },
  {
    id: 'villainess-engagement',
    value: '悪役令嬢',
    aliases: ['恶役令嬢', '恶役千金', '婚约破弃', '悪役令嬢・婚約破棄', '恶役令嬢与婚约破弃'],
    name: '恶役令嬢与婚约破弃',
    nameJa: '悪役令嬢・婚約破棄',
    category: 'jp_core',
    accentColor: '#be185d',
    summary: '以 Sage→Age 极速情绪落差驱动，用精准因果反噬完成优雅翻盘',
    tags: ['恶役千金', '婚约破弃', 'ざまぁ'],
    coreEngine: 'Sage（公众压抑/冤屈）→ Age（当众亮底/逆转）极速落差与「ざまぁ」靶向宣泄',
    plotSlots: [
      '学园夜会或王宫礼堂上的理不尽「婚约破弃」公开处刑现场',
      '主角隐忍退场保留筹码，或冷静摊牌反手晒出铁证的决断时刻',
      '加害方（前未婚夫与真女主/派系）因失去主角支撑而自食苦果的破灭链条',
    ],
    pacingGuide: '严格限制开局 Sage 压抑篇幅，尽早在前段完成破弃触发并切入因果倒转，受罚对象必须精准指向最初毁约加害方。',
    subversionOps: [
      '双向算计：主角提前洞悉毁约剧本并主动诱导对方当众退婚，只为脱身保命或另谋领地',
      '非恶意解除：婚约破弃背后另有更大宫廷政治危机，前未婚夫与主角被迫转为暗中秘密共谋',
      '真女主镜像：所谓「白莲花女主」同样拥有隐藏苦衷或跨世界记忆，打破单薄脸谱化对立',
    ],
    recommendedStyleId: 'style-villainess-court',
    recommendedSkillIds: ['skill-dialogue-voice', 'skill-inner-monologue', 'skill-cliffhanger'],
    recommendedVoice: 'first_watashi',
    recommendedLang: 'ja',
    starterTheme: '摆脱既定破灭宿命，以自身手腕与人脉重写贵族命运',
    starterEmotionCurve: '被污蔑孤立（Sage）→ 冷静切牌脱身 → 对方因果反噬（Age）→ 掌控新局',
    starterWorldConstraints: '现代网络用语、民主选举制度、无视贵族礼仪的粗鄙现代口癖',
    plannerDirectiveZh: '严格控制开篇受屈篇幅，确保婚约破弃现场既有社交礼仪张力又迅速引出主角反制底牌；同步埋下「加害方失去主角隐性擦屁股后的破灭账本」，让后期反噬与前期伏笔严密咬合。',
    plannerDirectiveJa: '冒頭の理不尽（Sage）を長引かせすぎず、夜会・式典での婚約破棄から迅速に主人公の切り札提示と因果逆転（Age）へ繋げること。加害側が主人公の陰の支えを失って自滅する伏線を序盤から仕込み、ざまぁの説得力を高めること。',
  },
  {
    id: 'banished-slowlife',
    value: '追放・スローライフ',
    aliases: ['追放与慢生活', '追放流', '慢生活', '退队流', '追放'],
    name: '追放与慢生活',
    nameJa: '追放・スローライフ',
    category: 'jp_core',
    accentColor: '#059669',
    summary: '主线脱枷慢生活产出正反馈 + 副线原队伍裂痕崩溃的双线程爽感',
    tags: ['追放逆转', '慢生活', '双线程'],
    coreEngine: '不公待遇蓄力与双重逆转爽感（追放侧）× 采集—制作—口碑正反馈循环（慢生活侧）',
    plotSlots: [
      'Part 1：被否定价值并剥夺微薄容身之所，却意外卸下隐形枷锁的离队/追放现场',
      'Part 2：谷底重整后释放被误解的真才实学，在边境小城/工坊结识真心伙伴',
      '逆转副线：原团队失去主角隐性维稳后接连受挫，逐渐察觉无可替代的空缺',
      '慢生活日常循环卡：稀缺素材采集 → 料理/魔导工坊产出 → 邻里与熟客惊叹 → 据点微升级',
    ],
    pacingGuide: '双线程交替推进：每 2–3 章完成一轮慢生活具体产出与人际升温，穿插一次原组织状态恶化视点。',
    subversionOps: [
      '拒不救场：原团队最终上门痛哭挽留时，主角基于明确边界感礼貌拒绝回流',
      '认知错位：主角真心以为自己只是普通杂务工/乡下厨师，外界却视其产出为国宝级奇迹',
      '非恶意误逐：追放背后另有原队长为保护主角免受高层清洗而演出的苦肉计',
    ],
    recommendedStyleId: 'style-narou-web',
    recommendedSkillIds: ['skill-web-pacing', 'skill-show-dont-tell', 'skill-dialogue-voice'],
    recommendedVoice: 'first_ore',
    recommendedLang: 'ja',
    starterTheme: '离开消耗自己的错误集体，在微小踏实的日常里找回生活与创造的尊严',
    starterEmotionCurve: '隐忍离队 → 解枷喘息 → 日常产出满足感 → 原队反差对照 → 拒绝回头',
    starterWorldConstraints: '流水线工业量产术语、现代外卖快递平台、破坏田园节奏的宏大无休止战争',
    plannerDirectiveZh: '规划必须包含双线程：主线遵循「失去微安稳→卸下枷锁→新天地素材/工坊/料理产出获得真心认可」；副线定期切回原组织，精准呈现其因缺少主角隐性辅助而逐步瓦解的过程。',
    plannerDirectiveJa: '本線（追放による枷の解放→新天地での素材採取・料理・工房などの生産ループと温かい人間関係）と、副線（元パーティ／組織が主人公の隠れた支えを失い綻びていく過程）の二層構造で章を織り交ぜること。',
  },
  {
    id: 'modern-dungeon-stream',
    value: 'ダンジョン攻略',
    aliases: ['现代地下城与直播', '现代地下城', '地下城直播', '副本流', '迷宫攻略'],
    name: '现代地下城与直播',
    nameJa: '現代ダンジョン・配信',
    category: 'jp_core',
    accentColor: '#2563eb',
    summary: '异质副本轮替探索 + 直播间弹幕反差震撼，用幕间拼出迷宫真相',
    tags: ['地下城', '直播弹幕', '副本轮替'],
    coreEngine: '异质副本轮替新鲜感 × 未踏破迷宫独占攻略 × 直播弹幕实时反差爽感',
    plotSlots: [
      '异质副本切分：生存逃杀、规则推理、大型讨伐等机制迥异的迷宫层',
      '强力隐藏武装/独门技巧解放与单人逆境攻略高光时刻',
      '直播弹幕与打赏互动块（观众初期质疑→操作逆转→弹幕刷屏→热搜破圈与现实风波）',
      '副本之间的 1 章「幕间」：复盘收益、现实势力接触并吐出 1 条主线真相碎片',
    ],
    pacingGuide: '按「副本 1（短节奏破局）→幕间（1 章）→副本 2（机制升级）→幕间→副本 3（高压连环）」推进，避免连续刷同质怪。',
    subversionOps: [
      '异质副本混搭：看似常规战斗攻略的副本中段突然切入规则推理/心理博弈杀局',
      '弹幕污染：直播间里某个总刷高额打赏或发精准提示的神秘 ID，实为迷宫管理者或敌对势力探子',
      '现实反哺：迷宫深层掉落物直接改写现代社会能源或医疗格局，引来跨国财团争夺直播权',
    ],
    recommendedStyleId: 'style-isekai-battle',
    recommendedSkillIds: ['skill-battle-choreography', 'skill-web-pacing', 'skill-cliffhanger'],
    recommendedVoice: 'first_ore',
    recommendedLang: 'ja',
    starterTheme: '在公开直播的聚光灯下，于生死迷宫缝隙中掘出被掩埋的现代灾变真相',
    starterEmotionCurve: '低调开播 → 险境智取 → 弹幕爆燃破圈 → 幕间暗流与下一层悬念',
    starterWorldConstraints: '脱离现代城市常识的中世纪纯架空称谓、完全无视直播延迟与公众舆论的孤立描写',
    plannerDirectiveZh: '按「异质副本→幕间线索回收→更高阶异质副本」推进卷章，主动轮换生存、推理与战斗机制；每次关键攻略或奇观出现后预留直播弹幕与现实舆论反馈槽位，防止变成单调打怪日志。',
    plannerDirectiveJa: '「異質ダンジョン攻略→幕間（1話で報酬整理と真相の断片を提示）→次階層・別ルール攻略」のサイクルを回すこと。単調な戦闘羅列を避け、生配信のコメント欄（コメ欄）の反応・スパチャ・SNS拡散による現実世界とのギャップを適宜差し込むこと。',
  },
  {
    id: 'modern-romcom',
    value: 'ラブコメ',
    aliases: ['现代恋爱喜剧', '恋爱喜剧', '校园恋爱', '恋爱'],
    name: '现代恋爱喜剧',
    nameJa: '現代ラブコメ',
    category: 'jp_core',
    accentColor: '#e11d5a',
    summary: '以信息差焦急感、双人互怼与嘴硬心软微动作构建高甜日常张力',
    tags: ['恋爱喜剧', '信息差', '日常高甜'],
    coreEngine: '关系张力 × 信息差焦急感（じれったい）× 嘴硬心软与喜剧反差',
    plotSlots: [
      '关系绑定槽位（选一主轴）：①握有彼此秘密或强弱把柄；②仅读者全知的双向隐瞒；③麻烦制造者强迫日常共处',
      '放学后、社团室、便利店或祭典雨夜等高密度双人密闭对话场景',
      '三阶段关系升温节点（防备试探 → 共享秘密共犯感 → 失言或突发事件破防）',
    ],
    pacingGuide: '控制外围设定体积，提高有效对话与互动微动作密度；每次心动推进后配合一次轻喜剧收尾或微妙距离拉近。',
    subversionOps: [
      '信息差提前破防：原本设定为「双方互相误会」的格局中，一方意外半知情并故意反向试探',
      '麻烦反转：女主看似不断闯祸把男主拖下水，实则是在用笨拙方式替男主挡掉更大麻烦',
      '毒舌底层温柔：表面嫌弃与吐槽越犀利，关键时刻行动上的偏袒与保护越不加掩饰',
    ],
    recommendedStyleId: 'style-romcom-banter',
    recommendedSkillIds: ['skill-dialogue-voice', 'skill-show-dont-tell', 'skill-inner-monologue'],
    recommendedVoice: 'first_boku',
    recommendedLang: 'ja',
    starterTheme: '在插科打诨与小心翼翼的试探之间，慢慢跨过名为「朋友」的最后一步',
    starterEmotionCurve: '欢喜冤家互怼 → 意外窥见真实一面 → 焦急试探与心跳停顿 → 关系质变',
    starterWorldConstraints: '毁灭世界的超自然战斗、生硬直白的爱情论文式表白、无视日本校园/日常礼仪',
    plannerDirectiveZh: '从「把柄绑定 / 读者全知信息差 / 麻烦强绑定」中选定核心关系引擎，设计 3 阶段升温节点；剧情重心放在双人有来有往的掛け合い对话、微妙停顿与具体日常事件，避免过早僵硬表白或空洞发糖。',
    plannerDirectiveJa: '「弱み・秘密の共有」「読者だけが知るすれ違い」「トラブルによる強制的共犯関係」のいずれかを軸に据え、3段階の距離感変化を設計すること。会話のキャッチボールと視線・間合いの変化で「じれったさ」と甘酸っぱさを積み上げること。',
  },
  {
    id: 'cozy-mystery',
    value: '日常ミステリー',
    aliases: ['日常推理', '校园推理', '轻推理', '推理'],
    name: '日常推理',
    nameJa: '日常ミステリー',
    category: 'jp_core',
    accentColor: '#1d4ed8',
    summary: '真相逆算先行的无血腥解谜：严格分离客观事实与主观推论',
    tags: ['日常推理', '线索账本', '温柔反转'],
    coreEngine: '非血腥日常异常引发的好奇心 × 公平线索推理 × 智识与人情双重「啊哈时刻」',
    plotSlots: [
      '真相逆算账本：先定谜题核心（Whodunit / Howdunit / Whydunit）与温情或反常识真相',
      '3–5 名日常嫌疑人：每人皆有合乎人设的隐瞒私情或小秘密作为说谎动机',
      '客观所见与主观推论严格隔离的场景（1 条真线索配 2 条红鲱鱼，借並列法藏入日常细节）',
    ],
    pacingGuide: '固定推理 5 拍：异常谜题 → 初版错误推理 → 推理动摇 → 核查记录与实物 → 揭晓真相；全部真线索须在 75–80% 篇幅前释放。',
    subversionOps: [
      '无恶意温情动机：看似蓄意破坏或恶意针对的怪事，真相却是为保护某人尊严或救助小生命',
      '日常记录盲区：借阅簿、值日表、电车时刻等最不起眼的常规记录缺口才是破局铁证',
      '伪侦探误导：真正隐瞒细节的人并非凶手，而只是怕被发现无关暗恋或摸鱼',
    ],
    recommendedStyleId: 'style-bunko-classic',
    recommendedSkillIds: ['skill-foreshadow-pov', 'skill-show-dont-tell', 'skill-dialogue-voice'],
    recommendedVoice: 'first_boku',
    recommendedLang: 'ja',
    starterTheme: '看似微不足道的日常违和背后，藏着某个人说不出口的温柔与苦衷',
    starterEmotionCurve: '轻松日常遇异常 → 假说碰撞与推翻 → 实物细节串联「啊哈」反转 → 温情余韵',
    starterWorldConstraints: '机械降神新线索、全知视角提前剧透「此人很可疑」、血腥猎奇犯罪现场',
    plannerDirectiveZh: '强制采用「真相逆算」设计：在总纲与章纲中先锁定真实谜底与动机，列出 3–5 名嫌疑人及各自无辜的说谎理由；按「异常→错误推论→动摇→实物核验→真相」5 拍推进，确保全部核心线索通过並列法在 75–80% 篇幅前自然出场且禁止提前贴「可疑」标签。',
    plannerDirectiveJa: '必ず「真相逆算」で構成すること。まず真相と温かい／意外な動機を確定し、3〜5名の容疑者それぞれに「無実だが嘘をつく理由」を設定する。真の手掛かり1に対しミスリード2の比率で並列法を用いて80%地点までにすべて提示し、地の文での露骨なネタバレ誘導を禁じる。',
  },
  {
    id: 'mockumentary-horror',
    value: 'モキュメンタリーホラー',
    aliases: ['伪纪录片恐怖', '伪纪录片', '怪谈', '新怪谈', 'モキュメンタリー'],
    name: '伪纪录片恐怖',
    nameJa: 'モキュメンタリーホラー',
    category: 'jp_core',
    accentColor: '#475569',
    summary: '多载体纪实档案拼贴与日常侵蚀：看似独立碎片收束向同一怪异内核',
    tags: ['伪纪录片', '多文档拼贴', '细思极恐'],
    coreEngine: '伪客观多视角纪实可信度 × 日常裂痕逐步侵蚀 × 终局「连自己也被卷入」的寒意',
    plotSlots: [
      '多载体文档拼贴：采访逐字稿（書き起こし）、录像记录、匿名论坛串、内部操作手册、往来邮件',
      '看似互相独立的短篇档案群（每个文本表面只记录平凡琐事或局部故障）',
      '时间线错位、缺失页码或异常名词重复，把所有碎片收束向单一怪异规则（如「替身」机制）',
    ],
    pacingGuide: '前期用极度平实客观的口吻建立真实感，中段仅通过微小的数字/人名/时间矛盾制造不适，终局由档案拼图自行揭示恐怖真相而非旁白说教。',
    subversionOps: [
      '记录者污染：表面保持中立的档案整理者/采访者本人，早已在不知不觉中沦为怪异规则的「替身」一环',
      '跨载体互证：十年前地方志的枯燥勘误表，恰好与当下匿名 BBS 楼主最后删掉的回复编号一致',
      '正常化恐怖：所有相关证人都对明显反常的规则习以为常，反衬唯一意识到不对劲的读者或新来者',
    ],
    recommendedStyleId: 'style-bunko-classic',
    recommendedSkillIds: ['skill-foreshadow-pov', 'skill-show-dont-tell', 'skill-cliffhanger'],
    recommendedVoice: 'third_close',
    recommendedLang: 'ja',
    starterTheme: '在看似客观中立的记录碎片背后，某种不可名状的规则正悄悄替换现实',
    starterEmotionCurve: '平实纪实导入 → 细微矛盾渗入 → 跨档案互证寒意 → 记录者被反噬收束',
    starterWorldConstraints: '跳脸式廉价惊吓描写、主角开挂一拳打爆鬼怪、旁白直白解释恐怖原理',
    plannerDirectiveZh: '用「多文档/多视角拼贴」规划章节结构（访谈逐字稿、BBS 串、内部守则、邮件记录等），克制直接恐怖形容，靠不同档案间冷冰冰的时间线矛盾与同一怪异规则的反复暗合完成终局收束。',
    plannerDirectiveJa: '取材書き起こし・映像記録・匿名掲示板ログ・内部マニュアル・メール等の断片ドキュメントを組み合わせる構成をとること。直接的な恐怖描写を抑え、一見無関係な記録同士の微細な矛盾や番号の一致を通じて、最後に単一の怪異（および記録者自身の汚染）へ収束させること。',
  },

  // ─── 经典日轻细分（9 个，完整兼容旧标签） ────────────────────
  {
    id: 'magic-academy',
    value: '魔法学園',
    aliases: ['魔法学园', '学园奇幻'],
    name: '魔法学园',
    nameJa: '魔法学園',
    category: 'jp_classic',
    accentColor: '#0891b2',
    summary: '阶级学园中的资质逆袭、对抗赛与学园地下秘闻交织',
    tags: ['学园', '阶级逆袭', '魔法对决'],
    coreEngine: '学园日常羁绊 × 排名战/对抗赛升级 × 隐藏身世与学园秘史',
    plotSlots: ['入学/测定异端评价', '学园祭或小队对抗演习', '校史深处被封印的魔导异变'],
    pacingGuide: '以学期事件与考核节点为卷纲周期，兼顾日常互动与阶段大考高潮。',
    subversionOps: [
      '「零魔力」实为对古代失落术式的完全免疫体制',
      '表面严苛守旧的风纪委员/学生会长暗中替主角遮掩异常数据',
    ],
    recommendedStyleId: 'style-bunko-classic',
    recommendedSkillIds: ['skill-dialogue-voice', 'skill-battle-choreography', 'skill-cliffhanger'],
    recommendedVoice: 'first_ore',
    recommendedLang: 'ja',
    plannerDirectiveZh: '围绕魔法学园的排名体系、小队日常与阶段考核组织剧情，让每一次演习决斗都推动人物关系与学园暗线。',
    plannerDirectiveJa: '魔法学園の序列・チーム戦・学園行事を軸に据え、バトルと日常の掛け合いの両輪で学園の裏に潜む謎へ迫ること。',
  },
  {
    id: 'sword-and-magic',
    value: '剣と魔法',
    aliases: ['剑与魔法', '王道奇幻'],
    name: '剑与魔法',
    nameJa: '剣と魔法',
    category: 'jp_classic',
    accentColor: '#4f46e5',
    summary: '公会委托、遗迹踏破与伙伴羁绊构筑的王道冒险史诗',
    tags: ['王道冒险', '公会', '小队羁绊'],
    coreEngine: '未知旅途探索欲 × 小队磨合与信赖 × 世界危机渐进揭示',
    plotSlots: ['小队组建与低阶委托磨合', '遗迹深处与宿敌初遇', '跨国旅途与古神/魔王真相'],
    pacingGuide: '每一卷推进一个地理区域或地域难题，保持公路片式的风土见闻与战斗张力。',
    subversionOps: [
      '传说的勇者队伍早已解散，当代冒险者要收拾的是前代英雄留下的制度烂摊子',
      '最危险的并非魔物，而是依赖魔物灾害维持垄断利益的人类公会体系',
    ],
    recommendedStyleId: 'style-bunko-classic',
    recommendedSkillIds: ['skill-battle-choreography', 'skill-show-dont-tell', 'skill-foreshadow-pov'],
    recommendedVoice: 'third_close',
    recommendedLang: 'ja',
    plannerDirectiveZh: '强调剑与魔法世界的地理风物、小队战术配合与旅途代价，每一站冒险都要留下世界观线索。',
    plannerDirectiveJa: 'ギルド依頼や旅の道中におけるパーティの連携・土地ごとの文化描写を大切にし、各地域の事件が大きな世界の謎と繋がるよう構成すること。',
  },
  {
    id: 'ability-battle',
    value: '能力バトル',
    aliases: ['异能战斗', '能力战斗', '智斗'],
    name: '异能战斗',
    nameJa: '能力バトル',
    category: 'jp_classic',
    accentColor: '#b45309',
    summary: '规则严密、代价对等的异能交锋与信息博弈智斗',
    tags: ['异能智斗', '能力代价', '心理博弈'],
    coreEngine: '能力规则解析与逆向破解 × 极限代价下的战术翻盘',
    plotSlots: ['能力规则与致命限制展示', '信息不对等的遭遇战试探', '利用环境与敌方规则漏洞的绝境反杀'],
    pacingGuide: '战斗前铺设明确规则边界，战斗中禁止临阵胡乱开新挂，高潮靠对已知规则的巧妙组合取胜。',
    subversionOps: [
      '看似最废的日常辅助能力，在理解底层物理/概念规则后拥有最强封杀权',
      '反派能力强悍但使用一次必须承受巨大个人记忆或情感剥夺',
    ],
    recommendedStyleId: 'style-isekai-battle',
    recommendedSkillIds: ['skill-battle-choreography', 'skill-cliffhanger', 'skill-foreshadow-pov'],
    recommendedVoice: 'third_close',
    recommendedLang: 'ja',
    plannerDirectiveZh: '所有异能必须具备清晰触发条件与代价限制；把每场战斗设计成「信息试探→规则误导→借力破局」的智斗拼图。',
    plannerDirectiveJa: '各異能の発動条件と代償を厳格に定め、単なる火力比べではなく「情報戦・条件の読み合い・ルールの逆用」で勝敗が決するバトルを設計すること。',
  },
  {
    id: 'vr-game',
    value: 'VRゲーム',
    aliases: ['VR游戏', 'VRMMO', '网游'],
    name: 'VRMMO / 游戏',
    nameJa: 'VRゲーム・VRMMO',
    category: 'jp_classic',
    accentColor: '#0284c7',
    summary: '数值构筑、隐藏机制开发与玩家社区热议交织的沉浸冒险',
    tags: ['VRMMO', '机制流', '玩家社区'],
    coreEngine: '冷门构筑（Build）开发乐趣 × 隐藏任务探索 × 论坛舆论反差',
    plotSlots: ['违背主流攻略的奇葩加点/冷门职业开局', '意外触发唯一性隐藏事件或活动首杀', '游戏论坛吃瓜讨论与现实生活微妙联动'],
    pacingGuide: '交替推进实机探索、系统收益结算与玩家社区反应，保持轻量明快节奏。',
    subversionOps: [
      '主角专挑公认最鸡肋的生活技能，却因游戏引擎物理交互漏洞打出逆天效果',
      'NPC 并非纯脚本工具人，其 AI 演化正在悄然记住玩家们的每一场闹剧',
    ],
    recommendedStyleId: 'style-narou-web',
    recommendedSkillIds: ['skill-web-pacing', 'skill-dialogue-voice', 'skill-inner-monologue'],
    recommendedVoice: 'first_ore',
    recommendedLang: 'ja',
    plannerDirectiveZh: '突出游戏系统的清晰逻辑、玩家间的组队吐槽与攻略论坛反响，把「用创意玩法打破常规」作为核心看点。',
    plannerDirectiveJa: 'ゲームシステム・ビルド構築の妙味と、掲示板やパーティ間の軽妙な掛け合いを織り交ぜ、「想定外の攻略法」による爽快感を軸に組み立てること。',
  },
  {
    id: 'cheat-musou',
    value: 'チート無双',
    aliases: ['开挂无双', '龙傲天', '无敌流'],
    name: '开挂无双',
    nameJa: 'チート無双',
    category: 'jp_classic',
    accentColor: '#6d28d9',
    summary: '规格外战力下的降维幽默、身份隐藏与周围人震惊反差',
    tags: ['规格外', '身份差', '爽快降维'],
    coreEngine: '主角低调常识感 × 外界惊天误解与震惊反差（勘違い）',
    plotSlots: ['主角自以为普通动作却引发周边天翻地覆', '反派自信挑衅却在半拍内被轻松化解', '多方势力对主角真实身份的脑补与过度敬畏'],
    pacingGuide: '保持高节奏推进与爽快收尾，通过配角视角补充震惊感，避免主角自己长篇炫耀。',
    subversionOps: [
      '主角满级后只想顺利退隐开店/考公，却总被徒弟和旧部误解为正在布局天下',
      '越是毁天灭地的力量，主角越只用来解决买菜、修屋顶等鸡毛蒜皮小事',
    ],
    recommendedStyleId: 'style-narou-web',
    recommendedSkillIds: ['skill-web-pacing', 'skill-inner-monologue', 'skill-dialogue-voice'],
    recommendedVoice: 'first_ore',
    recommendedLang: 'ja',
    plannerDirectiveZh: '用「主角平常心 vs 周围人震撼视角」营造反差喜剧感，尽量以配角反应和结果侧面凸显强大，切忌主角自吹自擂。',
    plannerDirectiveJa: '主人公自身の気負いのなさと周囲の衝撃・勘違いのギャップでカタルシスを生み出すこと。主人公に自慢させず、周囲の視点と結果の対比で規格外さを描くこと。',
  },
  {
    id: 'slice-of-life-jp',
    value: '日常系',
    aliases: ['日常', '治愈日常', '青春群像'],
    name: '日常 / 青春群像',
    nameJa: '日常系・青春',
    category: 'jp_classic',
    accentColor: '#16a34a',
    summary: '季节流转、放学后闲聊与微小成长交织的细腻生活切片',
    tags: ['日常', '青春', '治愈群像'],
    coreEngine: '人物间不可替代的日常空气感 × 随季节推进的悄然成长与留白',
    plotSlots: ['固定的据点舞台（部室、咖啡馆、商店街）', '围绕微小目标展开却跑偏的群像日常事件', '换季或毕业临近时浮现的微妙离愁与蜕变'],
    pacingGuide: '不必强行制造反派或生死危机，依靠对话节奏、环境意象与人物小变化支撑可读性。',
    subversionOps: [
      '看似永不结束的愉快放学后日常，暗线却在倒计时其中一人的转学或告别',
      '所有人都有各自微小却真实的生活烦恼，在帮彼此瞎折腾中意外得到治愈',
    ],
    recommendedStyleId: 'style-slice-of-life',
    recommendedSkillIds: ['skill-show-dont-tell', 'skill-dialogue-voice', 'skill-inner-monologue'],
    recommendedVoice: 'first_boku',
    recommendedLang: 'ja',
    plannerDirectiveZh: '聚焦人物日常相处中的小默契、季节氛围与细微心理变化，用生活质感取代刻意制造的狗血冲突。',
    plannerDirectiveJa: '大げさな事件に頼らず、季節の移ろいやいつもの居場所での何気ない掛け合いを通じて、登場人物たちの微かな成長と空気感を描くこと。',
  },
  {
    id: 'harem-ensemble',
    value: 'ハーレム',
    aliases: ['多女主', '后宫'],
    name: '多女主群像',
    nameJa: 'ハーレム',
    category: 'jp_classic',
    accentColor: '#db2777',
    summary: '各具独立弧光与差异声线的多位角色围绕核心羁绊竞合成长',
    tags: ['多女主', '修罗场', '独立弧光'],
    coreEngine: '独立魅力角色弧光 × 同场修罗场张力 × 危机并肩确立唯一羁绊',
    plotSlots: ['每位核心女主的专属主场卷与个人心结破局', '多人同场因立场或误会引发的轻喜剧修罗场', '共同面对危机时不同性格间的化学反应'],
    pacingGuide: '保证每位主要女性角色都有独立目标与非工具人成长线，防止后期角色同质化。',
    subversionOps: [
      '女主们私下达成奇异的同盟协议，共同管理粗神经男主',
      '每位女主青睐男主的原因截然不同，甚至彼此欣赏对方的闪光点',
    ],
    recommendedStyleId: 'style-romcom-banter',
    recommendedSkillIds: ['skill-dialogue-voice', 'skill-inner-monologue', 'skill-show-dont-tell'],
    recommendedVoice: 'first_ore',
    recommendedLang: 'ja',
    plannerDirectiveZh: '确保每位核心女性角色都拥有独立的动机、秘密与个人弧光，利用多方立场差制造戏剧张力与修罗场喜剧，严禁脸谱化倒贴。',
    plannerDirectiveJa: '各ヒロインに固有の目的・秘密・成長アークを与え、単なる記号化を防ぐこと。複数人が同席する場面での視線と立ち位置の駆け引きを丁寧に設計すること。',
  },
  {
    id: 'reincarnated-demon',
    value: '転生悪魔',
    aliases: ['转生恶魔', '魔王转生', '人外转生'],
    name: '转生恶魔 / 人外',
    nameJa: '転生悪魔・人外転生',
    category: 'jp_classic',
    accentColor: '#9333ea',
    summary: '以非人视角审视人类社会，在种族阵营与道德悖论中建立秩序',
    tags: ['人外视角', '魔王领', '阵营博弈'],
    coreEngine: '非人本能与人类残存理性的拉扯 × 魔界/异族势力经营与外交博弈',
    plotSlots: ['转生为下位恶魔或魔物后的生存法则重塑', '人类理性思维与魔族残酷规则碰撞的契约交易', '整合异族部下建立新秩序并直面人类勇者/教廷'],
    pacingGuide: '突出非人感官与价值观差异，势力扩张需有明确资源与契约代价支撑。',
    subversionOps: [
      '恶魔遵循绝对契约诚信，反衬人类贵族的背信弃义',
      '主角并非想毁灭世界，而是用现代项目管理把混沌魔界改造成高效组织',
    ],
    recommendedStyleId: 'style-bunko-classic',
    recommendedSkillIds: ['skill-foreshadow-pov', 'skill-inner-monologue', 'skill-cliffhanger'],
    recommendedVoice: 'first_ore',
    recommendedLang: 'ja',
    plannerDirectiveZh: '强化「非人种族的思考习惯与感官视角」，围绕契约规则、势力建设与跨种族偏见推进故事。',
    plannerDirectiveJa: '人外ならではの感覚や価値観のズレを際立たせ、契約・領域経営・人間社会との外交的な駆け引きを軸に物語を展開すること。',
  },
  {
    id: 'zamaa-retaliation',
    value: 'ざまぁ系',
    aliases: ['打脸逆转', '因果报应', '追悔莫及'],
    name: '因果逆转（ざまぁ系）',
    nameJa: 'ざまぁ系',
    category: 'jp_classic',
    accentColor: '#dc2626',
    summary: '靶向精准、因果自洽的「前倨后恭—彻底破灭」高爽感叙事',
    tags: ['ざまぁ', '因果反噬', '高爽感'],
    coreEngine: '不对称欺压的蓄势（Sage）→ 加害者亲手斩断生路 → 无可挽回的破灭清算（Age）',
    plotSlots: ['加害方傲慢剥夺主角贡献或权益的开局契约', '主角悄然抽身转移关键资源与人脉', '加害方在重要场合当众翻车且求救无门的终局清算'],
    pacingGuide: '蓄力果断不憋屈，清算必须由加害者自身愚蠢决策与事前埋好的规则反噬共同促成。',
    subversionOps: [
      '主角全程未动用阴谋陷害，仅仅是彻底停止免费擦屁股便令对方自爆',
      '清算之后不留拖泥带水的二次纠缠，主角干脆开启全新人生篇章',
    ],
    recommendedStyleId: 'style-narou-web',
    recommendedSkillIds: ['skill-web-pacing', 'skill-cliffhanger', 'skill-dialogue-voice'],
    recommendedVoice: 'first_watashi',
    recommendedLang: 'ja',
    plannerDirectiveZh: '保证「报应精准落在最初加害者身上」且因果严密：先明确主角原本承担了哪些隐性关键代价，抽离后自然触发对方的连锁崩溃。',
    plannerDirectiveJa: '主人公が陰で支えていた価値を明確にした上で撤退させ、加害側が自らの過信によって破滅する因果を綺麗に回収すること。',
  },

  // ─── 通用与网文题材（9 个，完整兼容旧标签） ──────────────────
  {
    id: 'general-lightnovel',
    value: '轻小说',
    aliases: ['通用轻小说', 'ライトノベル'],
    name: '轻小说（综合）',
    nameJa: 'ライトノベル',
    category: 'general',
    accentColor: '#e11d5a',
    summary: '兼顾角色魅力、鲜明对话节奏与强钩子分卷结构的标准轻小说框架',
    tags: ['轻小说', '角色驱动', '分卷结构'],
    coreEngine: '高辨识度角色关系化学反应 × 单元事件与全书暗线双推进',
    plotSlots: ['高概念开篇异常事件', '角色群立场交锋与羁绊加深', '卷末阶段高潮与下一卷引信'],
    pacingGuide: '每卷保持独立起承转合，同时服务全书主线；控制对话与场景切换明快流畅。',
    subversionOps: [
      '用日常轻松外壳包裹沉重真相，在卷末突然翻面',
      '反派的核心诉求与主角最初的愿望竟是同一件事的两种极端解法',
    ],
    recommendedStyleId: 'style-bunko-classic',
    recommendedSkillIds: ['skill-show-dont-tell', 'skill-dialogue-voice', 'skill-cliffhanger'],
    recommendedVoice: 'third_close',
    recommendedLang: 'zh',
    plannerDirectiveZh: '以角色成长与鲜明人际化学反应为核心，每卷设计清晰的独立主冲突与高潮，兼具可读性与文库画面感。',
    plannerDirectiveJa: 'キャラクターの魅力と掛け合いを核に、各巻の独立したクライマックスとシリーズ全体の縦軸をバランスよく組むこと。',
  },
  {
    id: 'general-xuanhuan',
    value: '玄幻',
    aliases: ['东方玄幻', '修仙'],
    name: '东方玄幻',
    nameJa: '東洋ファンタジー',
    category: 'general',
    accentColor: '#7c3aed',
    summary: '境界体系严明、宗门势力交错与逆境破境的东方幻想长卷',
    tags: ['玄幻', '境界体系', '逆境破局'],
    coreEngine: '等级跃迁与资源争夺 × 越阶破局与宗门因果',
    plotSlots: ['微末起势与核心传承/奇遇', '宗门大比或秘境试炼博弈', '大境界突破与更大势力版图展开'],
    pacingGuide: '地图与境界同步有序扩张，每阶段设定清晰的突破瓶颈与对应试炼。',
    subversionOps: [
      '所谓「天道恩泽」实为上位存在收割修士的养蛊周期',
      '境界越高代价越偏离人性，主角必须在力量与执念间做取舍',
    ],
    recommendedStyleId: 'style-isekai-battle',
    recommendedSkillIds: ['skill-battle-choreography', 'skill-cliffhanger', 'skill-web-pacing'],
    recommendedVoice: 'third_close',
    recommendedLang: 'zh',
    plannerDirectiveZh: '理清修行境界划分、资源稀缺性与势力恩怨链条，每一卷围绕核心秘境/大比/仇怨推进，保持破境与回报节奏。',
    plannerDirectiveJa: '修行階梯・資源争奪・宗門間の因縁を整理し、各巻で明確な突破目標とカタルシスを設計すること。',
  },
  {
    id: 'general-fantasy',
    value: '奇幻',
    aliases: ['西幻', '奇幻冒险', 'ファンタジー'],
    name: '西式奇幻',
    nameJa: 'ファンタジー',
    category: 'general',
    accentColor: '#6d28d9',
    summary: '架空大陆历史纵深、多族裔文明冲突与宿命远征',
    tags: ['奇幻', '世界观纵深', '远征'],
    coreEngine: '庞大世界规则与古老秘密揭示 × 跨阵营旅途与宿命抉择',
    plotSlots: ['平静边陲被古老异兆打破', '跨越城邦与异族领地的同盟组建', '神代历史真相揭晓与世界秩序重塑'],
    pacingGuide: '兼顾宏大历史感与主角小队微观情绪，避免开篇直接堆砌百科全书设定。',
    subversionOps: [
      '古老预言是胜者篡改过的政治宣传',
      '魔法并非无限能源，每一次大规模施法都在加速世界某种不可逆枯竭',
    ],
    recommendedStyleId: 'style-bunko-classic',
    recommendedSkillIds: ['skill-show-dont-tell', 'skill-foreshadow-pov', 'skill-battle-choreography'],
    recommendedVoice: 'third_close',
    recommendedLang: 'zh',
    plannerDirectiveZh: '将世界观历史秘密拆解进角色遭遇与地域风物中自然释放，以人物抉择撬动大陆局势。',
    plannerDirectiveJa: '世界の歴史と設定説明を一度に語らず、旅の遭遇と人物の選択を通じて自然に織り込むこと。',
  },
  {
    id: 'general-urban',
    value: '都市',
    aliases: ['现代都市', '都市异能', '現代'],
    name: '都市 / 现代',
    nameJa: '現代・都市',
    category: 'general',
    accentColor: '#065f46',
    summary: '立足真实都市肌理的职场、暗流、超常夹缝或人生逆袭故事',
    tags: ['都市', '现实质感', '暗流'],
    coreEngine: '现代都市人情利益博弈 × 日常表面下的异常或逆袭张力',
    plotSlots: ['立足具体职业/校园/街区的真实生活切片', '利益链条或超常事件切入打破日常', '现实规则限制下的破局与格局跃升'],
    pacingGuide: '善用现代生活细节与对话潜台词建立真实感，让冲突紧贴具体社会规则。',
    subversionOps: [
      '拥有超凡能力却依然要先面对房租、职场甩锅与舆论公关',
      '最棘手的反派全靠合法合规的流程将主角逼入死角',
    ],
    recommendedStyleId: 'style-slice-of-life',
    recommendedSkillIds: ['skill-dialogue-voice', 'skill-show-dont-tell', 'skill-web-pacing'],
    recommendedVoice: 'first_ore',
    recommendedLang: 'zh',
    plannerDirectiveZh: '强化都市生活细节、职业真实感与人际利益链条，切忌悬浮空洞；若有超常元素，需写出它与现代规则的摩擦。',
    plannerDirectiveJa: '現代都市のリアリティと人間関係のしがらみを軸に据え、非日常要素がある場合も現代社会との摩擦を具体的に描くこと。',
  },
  {
    id: 'general-romance',
    value: '言情',
    aliases: ['纯爱', '古言', '现言', '恋愛'],
    name: '言情 / 情感',
    nameJa: '恋愛・ロマンス',
    category: 'general',
    accentColor: '#e11d5a',
    summary: '情感拉扯、宿命羁绊与双向奔赴的心动叙事',
    tags: ['言情', '情感拉扯', '双向成长'],
    coreEngine: '心理防线与信任建立 × 立场阻碍下的情感拉扯与彼此救赎',
    plotSlots: ['带有偏见或立场隔阂的初遇契机', '共患难或日常相处中防线松动', '外部危机或过往秘密引发信任考验与破镜/定情'],
    pacingGuide: '情感转变必须有具体事件和微动作支撑，让每一次靠近与疏离都合乎人物性格逻辑。',
    subversionOps: [
      '看似强弱悬殊的关系中，弱势方才是掌控情绪主动权的人',
      '误会绝不靠强行不长嘴拖延，而是双方都在保护彼此的隐瞒导致错位',
    ],
    recommendedStyleId: 'style-romcom-banter',
    recommendedSkillIds: ['skill-show-dont-tell', 'skill-dialogue-voice', 'skill-inner-monologue'],
    recommendedVoice: 'first_watashi',
    recommendedLang: 'zh',
    plannerDirectiveZh: '围绕主角双方各自的情感创伤、防备机制与外部立场冲突设计推进节点，避免无由来的工业糖精或降智误会。',
    plannerDirectiveJa: '二人の心の傷や立場の違いを丁寧に描き、具体的な出来事と仕草の積み重ねで関係の変化を描くこと。',
  },
  {
    id: 'general-suspense',
    value: '悬疑',
    aliases: ['悬疑推理', '惊悚', 'ミステリー'],
    name: '悬疑 / 罪案',
    nameJa: 'サスペンス・ミステリー',
    category: 'general',
    accentColor: '#1d4ed8',
    summary: '多线谜团嵌套、信息差反转与逼近真相的窒息感',
    tags: ['悬疑', '伏线回收', '反转'],
    coreEngine: '核心悬念牵引 × 层层剥茧后的认知颠覆',
    plotSlots: ['高度异常的开篇谜面或时间差事件', '多方供词矛盾与线索交叉验证', '剥开表层假象后直击人性暗面或结构性阴谋'],
    pacingGuide: '每章推进一个具体疑问同时抛出新的疑点或排除一个假说；严谨控制 POV 认知边界。',
    subversionOps: [
      '以为在追查真凶的叙述者自身记忆存在关键缺失',
      '看似独立的几起小异常其实是为了掩盖另一桩更早期旧案',
    ],
    recommendedStyleId: 'style-bunko-classic',
    recommendedSkillIds: ['skill-foreshadow-pov', 'skill-cliffhanger', 'skill-show-dont-tell'],
    recommendedVoice: 'third_close',
    recommendedLang: 'zh',
    plannerDirectiveZh: '严格列出谜面、真线索与误导性红鲱鱼的投放章节，严守视角信息边界，确保每次反转均有前文可追溯依据。',
    plannerDirectiveJa: '謎・真の手掛かり・ミスリードの配置を章ごとに管理し、視点人物の知識境界を厳守して後出しジャンケンのない反転を組むこと。',
  },
  {
    id: 'general-scifi',
    value: '科幻',
    aliases: ['赛博朋克', '太空歌剧', 'SF'],
    name: '科幻 / SF',
    nameJa: 'SF・サイバーパンク',
    category: 'general',
    accentColor: '#0891b2',
    summary: '由单一核心技术假设推演出的社会异化、伦理困境与星海冒险',
    tags: ['科幻', '核心假设', '技术伦理'],
    coreEngine: '核心科幻点子（What-If）社会后果推演 × 极端环境下的生存与人性抉择',
    plotSlots: ['展示核心科技如何重塑普通人日常秩序', '技术漏洞或利益垄断引爆个体生存危机', '对人机边界、时间法则或文明存续的终局回应'],
    pacingGuide: '技术设定服务于戏剧冲突而非科普论文，重点写清科技改变下人的困境与选择。',
    subversionOps: [
      '完美解决社会问题的技术，其代价是被静默分摊到了边缘人群或记忆之中',
      'AI 或外星智能并非怀有恶意，只是以完全不同的尺度理解「善意」',
    ],
    recommendedStyleId: 'style-bunko-classic',
    recommendedSkillIds: ['skill-foreshadow-pov', 'skill-show-dont-tell', 'skill-cliffhanger'],
    recommendedVoice: 'third_close',
    recommendedLang: 'zh',
    plannerDirectiveZh: '先锚定 1–2 个核心科幻变量并推演它对衣食住行与阶级秩序的连锁影响，让剧情冲突自然从这一设定中生长出来。',
    plannerDirectiveJa: '中核となるSFガジェットや技術仮説を1〜2個に絞り、それが日常・社会構造・倫理に与える歪みからドラマを立ち上げること。',
  },
  {
    id: 'general-history',
    value: '历史',
    aliases: ['架空历史', '历史传奇', '歴史・時代'],
    name: '历史 / 权谋',
    nameJa: '歴史・時代劇',
    category: 'general',
    accentColor: '#92400e',
    summary: '时代制度制约、派系纵横与个人命运在历史洪流中的碰撞',
    tags: ['历史', '制度博弈', '时代质感'],
    coreEngine: '具体历史制度与物质条件约束 × 政略博弈与人物大义抉择',
    plotSlots: ['小人物或边缘宗室被卷入大时代转折', '受制于礼法、粮草、舆论与派系的合纵连横', '时代洪流下无法两全的抉择与历史余响'],
    pacingGuide: '尊重时代物质与礼法边界，避免现代价值观强行降维说教；用具体器物与政务博弈立住质感。',
    subversionOps: [
      '改革失败并非因为反对者全员蠢坏，而是触动了维系底层生计的旧日平衡',
      '历史书上一笔带过的胜负，背后是几位小人物阴差阳错的私心抉择',
    ],
    recommendedStyleId: 'style-villainess-court',
    recommendedSkillIds: ['skill-dialogue-voice', 'skill-foreshadow-pov', 'skill-show-dont-tell'],
    recommendedVoice: 'third_close',
    recommendedLang: 'zh',
    plannerDirectiveZh: '明确所处时代的交通、通信、财政与礼法上限，确保权谋博弈与战争推演建立在真实制约之上。',
    plannerDirectiveJa: '当時の通信・輸送・制度・礼法の制約を踏まえ、現代的なご都合主義を排した重厚な駆け引きを構成すること。',
  },
  {
    id: 'general-wuxia',
    value: '武侠',
    aliases: ['新武侠', '江湖'],
    name: '武侠 / 江湖',
    nameJa: '武侠・剣戟',
    category: 'general',
    accentColor: '#b45309',
    summary: '恩怨侠义、门派纠葛与一招定生死的江湖意气',
    tags: ['武侠', '江湖恩怨', '招式意境'],
    coreEngine: '侠义原则与江湖现实利益冲突 × 快意恩仇与门派旧案',
    plotSlots: ['客栈风波或旧案重提引出江湖暗流', '门派立场、师承恩义与正邪界限的拷问', '巅峰对决中的心境破境与退隐或担当'],
    pacingGuide: '重视人物风骨、过招空间感与留白余韵，切忌把武侠写成纯粹数值对轰。',
    subversionOps: [
      '苦苦追寻的绝世秘籍，最后发现真正威力不在招式而在放下执念',
      '名门正派掌门毕生守护的不是秘宝，而是一桩需要共同掩埋的耻辱真相',
    ],
    recommendedStyleId: 'style-isekai-battle',
    recommendedSkillIds: ['skill-battle-choreography', 'skill-dialogue-voice', 'skill-show-dont-tell'],
    recommendedVoice: 'third_close',
    recommendedLang: 'zh',
    plannerDirectiveZh: '注重江湖人情规矩、兵器招式的距离与气机交锋，让每次决斗背后都有「为何拔剑」的道义或恩怨重量。',
    plannerDirectiveJa: '義理・恩讐・門派の掟を背景に、一太刀ごとの間合いと覚悟が伝わる剣戟ドラマを構成すること。',
  },
];

function normalizeKey(value: string): string {
  return value.trim().toLowerCase();
}

export function findGenrePreset(genreOrId: string): GenrePreset | undefined {
  const target = normalizeKey(genreOrId);
  if (!target) return undefined;
  return BUILT_IN_GENRE_PRESETS.find(preset => (
    normalizeKey(preset.id) === target
    || normalizeKey(preset.value) === target
    || normalizeKey(preset.name) === target
    || normalizeKey(preset.nameJa) === target
    || preset.aliases.some(alias => normalizeKey(alias) === target)
  ));
}

export function getGenresByCategory(category?: GenreCategory): GenrePreset[] {
  if (!category) return BUILT_IN_GENRE_PRESETS;
  return BUILT_IN_GENRE_PRESETS.filter(preset => preset.category === category);
}

export function getGenreAccentColor(genre: string): string {
  return findGenrePreset(genre)?.accentColor ?? '#e11d5a';
}

export function getGenreDisplayLabel(genre: string, lang: Lang = 'zh'): string {
  const preset = findGenrePreset(genre);
  if (!preset) return genre;
  return lang === 'ja' ? preset.nameJa : preset.name;
}

export function buildGenrePlanningDirective(genre: string, lang: Lang): string {
  const preset = findGenrePreset(genre);
  if (!preset) return '';
  if (lang === 'ja') {
    return [
      `【ジャンル構造設計ガイド：${preset.nameJa}】`,
      `・核となる感情エンジン：${preset.coreEngine}`,
      `・必須プロットスロット：${preset.plotSlots.join(' / ')}`,
      `・ペース配分：${preset.pacingGuide}`,
      `・差別化・アンチお約束方針：${preset.plannerDirectiveJa}`,
    ].join('\n');
  }
  return [
    `【题材结构蓝图：${preset.name}（${preset.value}）】`,
    `- 核心情绪引擎：${preset.coreEngine}`,
    `- 结构化剧情槽位：${preset.plotSlots.join(' / ')}`,
    `- 节拍器控制：${preset.pacingGuide}`,
    `- 策划执行要点：${preset.plannerDirectiveZh}`,
  ].join('\n');
}

export function composeGenrePlannerDirective(
  basePlannerPrompt: string | undefined,
  genre: string,
  lang: Lang,
): string {
  const base = basePlannerPrompt?.trim() ?? '';
  const genrePart = buildGenrePlanningDirective(genre, lang);
  if (base && genrePart) return `${base}\n\n${genrePart}`;
  return base || genrePart;
}

export function buildGenreWorldGuidance(genre: string, lang: Lang): string {
  const preset = findGenrePreset(genre);
  if (!preset) return '';
  if (lang === 'ja') {
    const parts = [
      `ジャンル「${preset.nameJa}」に適合する舞台・勢力・ルールを優先設計すること。`,
      `中核要素：${preset.plotSlots.join('／')}`,
    ];
    if (preset.starterWorldConstraints) {
      parts.push(`禁止候補：${preset.starterWorldConstraints}`);
    }
    return parts.join('\n');
  }
  const parts = [
    `世界观请贴合「${preset.name}」题材需求构建舞台与冲突规则。`,
    `重点要素：${preset.plotSlots.join(' / ')}`,
  ];
  if (preset.starterWorldConstraints) {
    parts.push(`建议禁忌边界参考：${preset.starterWorldConstraints}`);
  }
  return parts.join('\n');
}

export const MAX_CUSTOM_SUBVERSION_OPS = 50;
export const MAX_SELECTED_SUBVERSION_OPS = 50;

function legacySubversionRows(summary: string): string[] {
  return [...summary.matchAll(/^反套路设定：(.+)$/gm)]
    .map(match => match[1].trim())
    .filter(Boolean);
}

export function getProjectSubversionOps(project: Project): string[] {
  return [...new Set([
    ...(project.subversionOps ?? []).map(value => value.trim()).filter(Boolean),
    ...legacySubversionRows(project.summary),
  ])];
}

function removeLegacySubversionRows(summary: string, operator: string): string {
  const parts = summary.split(/(\r\n|\n|\r)/);
  const target = `反套路设定：${operator}`;
  for (let index = parts.length - 1; index >= 0; index -= 2) {
    if (parts[index] !== target) continue;
    if (index === 0) parts.splice(index, Math.min(2, parts.length));
    else parts.splice(index - 1, 2);
  }
  return parts.join('');
}

export function toggleProjectSubversion(project: Project, rawOperator: string): Project {
  const operator = rawOperator.trim();
  if (!operator) return project;
  const selected = getProjectSubversionOps(project);
  if (selected.includes(operator)) {
    return {
      ...project,
      summary: removeLegacySubversionRows(project.summary, operator),
      subversionOps: selected.filter(value => value !== operator),
    };
  }
  if (selected.length >= MAX_SELECTED_SUBVERSION_OPS) return project;
  return { ...project, subversionOps: [...selected, operator] };
}

export function addCustomSubversionOp(project: Project, rawOperator: string): Project {
  const operator = rawOperator.trim();
  if (!operator || (project.customSubversionOps ?? []).includes(operator)
    || (project.customSubversionOps ?? []).length >= MAX_CUSTOM_SUBVERSION_OPS) return project;
  return { ...project, customSubversionOps: [...(project.customSubversionOps ?? []), operator] };
}

export function removeCustomSubversionOp(project: Project, operator: string): Project {
  const next = getProjectSubversionOps(project).includes(operator)
    ? toggleProjectSubversion(project, operator)
    : project;
  return {
    ...next,
    customSubversionOps: (next.customSubversionOps ?? []).filter(value => value !== operator),
  };
}

export function applyGenrePresetToProject(
  project: Project,
  preset: GenrePreset,
  options?: {
    fillEmptyFields?: boolean;
    appendSubversion?: string;
    syncLang?: boolean;
  },
): Project {
  const next: Project = {
    ...project,
    genre: preset.value,
    ...(options?.syncLang && preset.recommendedLang ? { lang: preset.recommendedLang } : {}),
  };

  if (options?.fillEmptyFields) {
    if (!next.theme.trim() && preset.starterTheme) {
      next.theme = preset.starterTheme;
    }
    if (!next.emotionCurve.trim() && preset.starterEmotionCurve) {
      next.emotionCurve = preset.starterEmotionCurve;
    }
    if (!next.world.constraints.trim() && preset.starterWorldConstraints) {
      next.world = { ...next.world, constraints: preset.starterWorldConstraints };
    }
  }

  const subversion = options?.appendSubversion?.trim();
  if (subversion) {
    const currentSummary = next.summary.trim();
    if (!currentSummary.includes(subversion)) {
      next.summary = currentSummary
        ? `${currentSummary}\n反套路设定：${subversion}`
        : `反套路设定：${subversion}`;
    }
  }

  return next;
}
