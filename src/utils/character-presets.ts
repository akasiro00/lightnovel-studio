import type { Character, CharacterTrait, CharacterVoice } from '../types';

export const traitLabels: Record<CharacterTrait, string> = {
  personalityKeywords: '性格', publicFace: '外在', privateFace: '内心', goal: '目标',
  weaknesses: '弱点', arc: '成长', habits: '习惯', speech: '口调',
};
export const traits = Object.keys(traitLabels) as CharacterTrait[];

export interface CharacterPreset {
  id: string;
  name: string;
  nameJa: string;
  sheet: Record<CharacterTrait, string>;
  voice: CharacterVoice;
  lines: [string, string][];
}

export const characterPresets: CharacterPreset[] = [
  {
    id: 'cool', name: '冷静内敛', nameJa: 'クーデレ',
    voice: { enabled: true, pronoun: '私', register: 'adaptive', style: '短句，关心时反而直接。熟人面前常省略称呼。', phrase: '……そう', trigger: '听完对方的话，想留点余地时', frequency: 'occasional' },
    sheet: {
      personalityKeywords: '冷静、细心、慢热', publicFace: '先做完手头的事，再开口问对方需不需要帮忙。',
      privateFace: '记得每个人的小习惯，却怕自己的关心显得多余。', goal: '找到一个不用假装坚强也能待下去的地方',
      weaknesses: '不愿开口求助', arc: '从默默替人分担，到能坦白说出自己的需要', habits: '紧张时反复理平袖口',
      speech: '自称「私」。同辈用姓＋さん，熟人面前常省略称呼。短句，偶尔用「……そう」接住话题，关心时反而直接。',
    },
    lines: [['伞，拿去吧。', '……傘、使って。'], ['你呢？怎么回去？', 'そっちは？　どうやって帰るの？'], ['我没说过我不在意。', '平気だなんて、言ってない。']],
  },
  {
    id: 'guarded', name: '嘴硬心软', nameJa: 'ツンデレ',
    voice: { enabled: true, pronoun: '私', register: 'casual', style: '先否认再改口，不反复结巴。', phrase: '別に', trigger: '被戳中心事时', frequency: 'rare' },
    sheet: {
      personalityKeywords: '好胜、敏感、重承诺', publicFace: '每次帮忙都找个顺手的借口。', privateFace: '怕坦白心意后连朋友都做不成。',
      goal: '堂堂正正站在喜欢的人身边', weaknesses: '越在乎越爱反驳', arc: '从找借口到敢于承认期待', habits: '说到要紧处就别开脸',
      speech: '自称「私」。同学用姓＋くん或さん。被戳中心事才偶尔说「別に」，随后改口，避免反复结巴。',
    },
    lines: [['正好有把备用伞。', 'ちょうど予備があるから。'], ['我又没说不跟你走。', '一緒に帰るのが嫌だとは言ってないでしょ。'], ['至少让我担心一下啊。', '心配くらいさせてよ。']],
  },
  {
    id: 'active', name: '元气行动派', nameJa: '元気な行動派',
    voice: { enabled: true, pronoun: 'あたし', register: 'casual', style: '语速轻快，认真时不插玩笑。', phrase: 'ね、どう？', trigger: '邀请对方一起行动时', frequency: 'occasional' },
    sheet: {
      personalityKeywords: '外向、果敢、好奇', publicFace: '总是第一个提议，也愿意先试错。', privateFace: '安静下来时容易怀疑自己被需要的理由。',
      goal: '带大家完成一件没人敢试的事', weaknesses: '有时忽略别人的犹豫', arc: '学会等同伴给出答案', habits: '想出办法时会轻拍掌心',
      speech: '自称「あたし」。熟人用昵称，初识用姓＋さん。轻快口语，提议时偶用「ね、どう？」；认真时不插玩笑。',
    },
    lines: [['跑到车站吧！', '駅まで走っちゃおうよ！'], ['等一下，给我三秒。', '待って、三秒だけちょうだい。'], ['这次你先说，我听。', '今度はそっちから話して。ちゃんと聞くから。']],
  },
  {
    id: 'frank', name: '天然直率', nameJa: '天然系',
    voice: { enabled: true, pronoun: '私', register: 'adaptive', style: '直说感受，不刻意卖萌。', phrase: 'どうして？', trigger: '没听懂对方的言外之意时', frequency: 'occasional' },
    sheet: {
      personalityKeywords: '坦率、专注、好奇', publicFace: '认真回答连玩笑里都没人留意的细节。', privateFace: '比起猜测，更希望别人能直说。',
      goal: '弄清伙伴突然疏远的缘由', weaknesses: '容易把客套当真', arc: '学会在追问之前先确认对方的心情', habits: '困惑时会重复最后一个词',
      speech: '自称「私」。习惯名字＋ちゃん或姓＋さん。好奇时用「どうして？」；直说感受，不刻意卖萌。',
    },
    lines: [['咦，你家不是反方向吗？', 'あれ、家って逆じゃなかった？'], ['我还想再待一会儿。不行吗？', 'もう少し一緒にいたいんだけど、だめ？'], ['你不说，我真的不明白。', '言ってくれないと、ほんとにわからないよ。']],
  },
  {
    id: 'sharp', name: '毒舌观察者', nameJa: '毒舌な観察者',
    voice: { enabled: true, pronoun: '私', register: 'adaptive', style: '讽刺时反而礼貌，真正担心时不用反问。', phrase: 'へえ', trigger: '听出对方话里的破绽时', frequency: 'rare' },
    sheet: {
      personalityKeywords: '机敏、克制、挑剔', publicFace: '用一句反问点破大家都在回避的问题。', privateFace: '不想让自己的同情变成居高临下的安慰。',
      goal: '帮同伴脱离不公平的约定', weaknesses: '说准了事实却伤人', arc: '明白话说得准和说得合时宜是两回事', habits: '反驳前会合上手里的书',
      speech: '自称「私」。习惯姓＋さん，讽刺时保留礼貌。偶尔用「へえ」开头，真正担心时不用反问。',
    },
    lines: [['原来你跟天气预报有仇啊。', '天気予報に何か恨みでもあるの？'], ['……还是别一个人回去。', '……一人で帰るのはやめて。'], ['这话你也会对自己说吗？', 'それ、自分にも言える？']],
  },
  {
    id: 'gentle', name: '温和协调者', nameJa: '穏やかな仲裁役',
    voice: { enabled: true, pronoun: '僕', register: 'adaptive', style: '先听完再回应，表明底线时简短清楚。', phrase: 'よかったら', trigger: '提出建议，给对方选择时', frequency: 'occasional' },
    sheet: {
      personalityKeywords: '耐心、温和、体贴', publicFace: '先让双方把话讲完，再提出折中办法。', privateFace: '很想有一次不必承担调停的任务。',
      goal: '为自己争取一次真正想要的机会', weaknesses: '很难拒绝请求', arc: '开始表达不同意见而不道歉', habits: '给同桌留出放东西的空位',
      speech: '自称「僕」。同龄人用姓＋さん，长辈用敬语。提议偶用「よかったら」，表明底线时句子清楚简短。',
    },
    lines: [['要不等雨小点再走？', '少し小降りになるまで待とうか。'], ['今天能陪我一会儿吗？', '今日はちょっと、付き合ってくれる？'], ['这次我不能答应。', '今回は引き受けられない。']],
  },
  {
    id: 'dry', name: '节能吐槽型', nameJa: '省エネ系ツッコミ役',
    voice: { enabled: true, pronoun: '俺', register: 'adaptive', style: '回答简短，吐槽尽量留在心里。', phrase: 'いや', trigger: '话说出口又想改口时', frequency: 'occasional' },
    sheet: {
      personalityKeywords: '务实、机灵、嫌麻烦', publicFace: '先估算麻烦程度，最后常常还是自己动手。', privateFace: '把认真藏在随口的玩笑里。',
      goal: '守住一段不必表演的日常', weaknesses: '总把想做的事说成顺便', arc: '从替别人收场到主动发起邀请', habits: '遇到难题会先看一眼时间',
      speech: '自称「俺」。熟人直呼姓，对前辈用先輩。吐槽尽量留在心里，偶用「いや」自我纠正，口头回答短。',
    },
    lines: [['到车站的话，顺路。', '駅までなら、ついでだし。'], ['不，我可没说讨厌。', 'いや、嫌とは言ってない。'], ['麻烦是麻烦，可我又没说不干。', '面倒だよ。やらないとは言ってないだろ。']],
  },
  {
    id: 'formal', name: '礼貌疏离型', nameJa: '丁寧で距離を置くタイプ',
    voice: { enabled: true, pronoun: '私', register: 'polite', style: '同龄人之间也保持距离，动摇时短暂漏掉敬语。', phrase: 'お気持ちだけ', trigger: '婉拒对方的好意时', frequency: 'rare' },
    sheet: {
      personalityKeywords: '礼貌、谨慎、独立', publicFace: '分寸周到，从不主动打听私事。', privateFace: '害怕被人情束缚，又羡慕亲密关系。',
      goal: '建立不靠互相亏欠维系的关系', weaknesses: '习惯把善意理解为交换', arc: '慢慢学会接受无条件的好意', habits: '开口前把随身物品摆整齐',
      speech: '自称「私」。对同龄人也用姓＋さん和です・ます体。婉拒偶用「お気持ちだけ」，动摇时会短暂漏掉敬语。',
    },
    lines: [['谢谢您的好意。', 'お気持ちだけ、いただきます。'], ['等一下……对不起，请留步。', '待って……すみません、少し待ってください。'], ['这件事请让我自己决定。', 'それは私に決めさせてください。']],
  },
  {
    id: 'senior', name: '可靠前辈', nameJa: '面倒見のいい先輩',
    voice: { enabled: true, pronoun: '私', register: 'adaptive', style: '习惯把指令说成邀请，没把握时反倒干脆。', phrase: 'ひとまず', trigger: '收拾局面，先提一个小目标时', frequency: 'occasional' },
    sheet: { personalityKeywords: '可靠、好强、护短', publicFace: '先给每个人分好活，自己留下收尾。', privateFace: '担心后辈不再需要自己。', goal: '交接一个即使自己离开也能运转的社团', weaknesses: '总抢在别人犯错前接手', arc: '学会把最后的决定交给后辈', habits: '随身带两支笔', speech: '自称「私」。对后辈用姓＋くん或さん，安排事情时用「ひとまず」起头。' },
    lines: [['先去避避雨吧。', 'ひとまず、雨宿りしよっか。'], ['这次能不能让我也搭一下你的伞？', '今日は私も、入れてもらっていい？'], ['我说过会帮忙，没说要替你做。', '手伝うとは言ったよ。代わるとは言ってない。']],
  },
  {
    id: 'junior', name: '认真后辈', nameJa: '生真面目な後輩',
    voice: { enabled: true, pronoun: '僕', register: 'polite', style: '习惯先报告结果，再小声补充个人愿望。', phrase: '念のため', trigger: '不放心，想再确认一次时', frequency: 'occasional' },
    sheet: { personalityKeywords: '严谨、执着、容易当真', publicFace: '提前十分钟到场，把注意事项抄在便签上。', privateFace: '想有一次能让前辈依赖自己。', goal: '独自筹办一场没有先例的活动', weaknesses: '害怕越俎代庖', arc: '从照章执行到提出自己的方案', habits: '把便签贴在手背上', speech: '自称「僕」。称呼前辈用姓＋先輩，复核事情时偶用「念のため」。' },
    lines: [['前辈，伞我带来了。', '先輩、傘、持ってきました。'], ['我再确认一下。您是说，就我们两个？', '念のため確認ですけど、二人きり、ですか？'], ['这一次，请听我说完。', '今回だけは、最後まで聞いてください。']],
  },
  {
    id: 'rival', name: '好胜的宿敌', nameJa: '負けず嫌いなライバル',
    voice: { enabled: true, pronoun: '俺', register: 'casual', style: '以具体差距代替夸奖，认输时不找借口。', phrase: '次は', trigger: '接受结果后约下次较量时', frequency: 'rare' },
    sheet: { personalityKeywords: '自律、好胜、坦荡', publicFace: '每场比赛都记下双方的最好成绩。', privateFace: '最怕对手忽然不再参赛。', goal: '在对方全力以赴的时候胜出', weaknesses: '把别人的退让当作轻视', arc: '学会在胜负之外维系友谊', habits: '等人时会反复系鞋带', speech: '自称「俺」。同辈直呼姓，挑战时偶用「次は」，不反复叫嚣。' },
    lines: [['今天算你快了半步。', '今日は半歩、そっちが速かったな。'], ['你明天还来吧？', '明日も来るよな？'], ['是我输了。下次我会赢。', '俺の負けだ。次は勝つ。']],
  },
  {
    id: 'dreamer', name: '中二幻想派', nameJa: '中二病の夢想家',
    voice: { enabled: true, pronoun: '僕', register: 'casual', style: '只在熟人间把琐事说成冒险，真遇到麻烦马上说人话。', phrase: '作戦変更', trigger: '计划被小意外打乱时', frequency: 'rare' },
    sheet: { personalityKeywords: '想象力强、敏感、爱演', publicFace: '给社团的每项活动起代号。', privateFace: '担心认真讲出的故事会被笑话。', goal: '让大家看完自己的第一部作品', weaknesses: '用夸张台词逃避真心话', arc: '不借角色的口也能坦白', habits: '在课本角落画地图', speech: '自称「僕」。熟人偶用代号，出意外才说「作戦変更」，紧急时恢复短句。' },
    lines: [['作战有变。去便利店避雨。', '作戦変更。コンビニに避難だ。'], ['你真的全看完了？', 'ほんとに、最後まで読んだの？'], ['别笑。我是认真的。', '笑うなよ。僕、本気なんだ。']],
  },
];

export function mergeCharacterSuggestion(person: Character, suggestion: Partial<Character>): Character {
  const next = { ...person };
  for (const field of Object.keys(person) as (keyof Character)[]) {
    if (field === 'id' || field === 'createdAt' || field === 'role' || person.lockedTraits?.some(key => key === field)) continue;
    const original = person[field];
    const value = suggestion[field];
    if (typeof original === 'string' && (!original.trim() || (field === 'name' && original === '新角色')) && typeof value === 'string' && value.trim()) {
      Object.assign(next, { [field]: value });
    }
  }
  return next;
}

export function applyCharacterPreset(person: Character, base: CharacterPreset, voice = base): Character {
  const next = mergeCharacterSuggestion(person, { ...base.sheet, speech: voice.sheet.speech });
  if (!person.voice && next.speech !== person.speech) next.voice = { ...voice.voice };
  if (traits.some(field => next[field] !== person[field])) {
    next.archetype = { id: base.id, voiceId: voice.id, revision: 1 };
  }
  return next;
}
