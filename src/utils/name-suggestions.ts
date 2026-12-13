import type { Lang } from '../types';

export type NameStyle = 'modern' | 'fantasy' | 'classic';
export type NameGender = 'any' | 'female' | 'male';

export interface NameSuggestionOptions {
  lang: Lang;
  style?: NameStyle;
  gender?: NameGender;
  existingNames?: readonly string[];
  existingAliases?: readonly string[];
  count?: number;
  seed?: number;
}

export interface NameSuggestion {
  name: string;
  reading?: string;
  note: string;
}

const ZH_POOLS: Record<NameStyle, { surnames: string[]; female: string[]; male: string[]; neutral: string[] }> = {
  modern: {
    surnames: ['林', '苏', '陆', '沈', '顾', '白', '江', '叶', '陈', '许', '程', '夏', '秦', '周', '唐', '温'],
    female: ['清歌', '晚晴', '知夏', '星遥', '念安', '语桐', '微澜', '舒窈', '初晴', '若溪', '栖月', '轻舟'],
    male: ['修远', '景行', '明澈', '知许', '砚白', '星河', '清晏', '临川', '归尘', '闻舟', '晏辞', '照野'],
    neutral: ['予安', '听澜', '望舒', '云深', '青禾', '疏影', '见微', '时晏'],
  },
  fantasy: {
    surnames: ['星野', '苍', '夜', '绯', '银', '霜', '洛', '伊', '赛', '艾', '琉', '岚'],
    female: ['莉雅', '菲尔', '雪露', '露米娜', '希尔薇', '莉丝', '诺拉', '芙蕾雅', '蒂法', '米拉'],
    male: ['维恩', '雷欧', '赛斯', '修尔', '克劳德', '阿兰', '莱因', '洛克', '亚瑟', '卡修'],
    neutral: ['诺亚', '零', '汐', '苍羽', '星尘', '岚音', '朔夜', '烬'],
  },
  classic: {
    surnames: ['谢', '裴', '萧', '慕容', '南宫', '燕', '楚', '柳', '沈', '秦', '顾', '晏'],
    female: ['昭华', '明月', '清秋', '挽霜', '青鸾', '云舒', '长宁', '如雪', '画屏', '疏桐'],
    male: ['无忌', '长风', '玉衡', '景明', '清昼', '玄策', '青衫', '惊鸿', '扶苏', '凌云'],
    neutral: ['无尘', '归云', '听雪', '知微', '孤鸿', '明烛', '青冥', '霜降'],
  },
};

const JA_POOLS: Record<NameStyle, { surnames: [string, string][]; female: [string, string][]; male: [string, string][]; neutral: [string, string][] }> = {
  modern: {
    surnames: [['白石', 'しらいし'], ['橘', 'たちばな'], ['桐生', 'きりゅう'], ['佐倉', 'さくら'], ['神崎', 'かんざき'], ['月見', 'つきみ'], ['天宮', 'あまみや'], ['氷室', 'ひむろ'], ['早乙女', 'さおとめ'], ['九条', 'くじょう']],
    female: [['詩織', 'しおり'], ['凛', 'りん'], ['紬', 'つむぎ'], ['美月', 'みづき'], ['琴音', 'ことね'], ['雪乃', 'ゆきの'], ['陽菜', 'ひな'], ['葵', 'あおい']],
    male: [['蓮', 'れん'], ['湊', 'みなと'], ['悠真', 'ゆうま'], ['颯太', 'そうた'], ['暁', 'あかつき'], ['律', 'りつ'], ['陸', 'りく'], ['晴翔', 'はると']],
    neutral: [['蒼', 'あおい'], ['凪', 'なぎ'], ['千尋', 'ちひろ'], ['光', 'ひかる'], ['空', 'そら'], ['楓', 'かえで']],
  },
  fantasy: {
    surnames: [['ヴァイス', 'ヴァイス'], ['ノワール', 'ノワール'], ['アーク', 'アーク'], ['クロノ', 'クロノ'], ['ルミナ', 'ルミナ'], ['フェール', 'フェール']],
    female: [['エリーゼ', 'エリーゼ'], ['フィーナ', 'フィーナ'], ['セレス', 'セレス'], ['リリア', 'リリア'], ['アリア', 'アリア'], ['ミレイユ', 'ミレイユ']],
    male: [['レオン', 'レオン'], ['シオン', 'シオン'], ['カイル', 'カイル'], ['アルト', 'アルト'], ['ゼクス', 'ゼクス'], ['ルーク', 'ルーク']],
    neutral: [['ノア', 'ノア'], ['レン', 'レン'], ['レイ', 'レイ'], ['ソラ', 'ソラ']],
  },
  classic: {
    surnames: [['藤原', 'ふじわら'], ['源', 'みなもと'], ['久遠', 'くおん'], ['八雲', 'やくも'], ['御影', 'みかげ'], ['宵待', 'よいまち']],
    female: [['かぐや', 'かぐや'], ['紫苑', 'しおん'], ['雪姫', 'ゆきひめ'], ['蛍', 'ほたる'], ['桜子', 'さくらこ'], ['撫子', 'なでしこ']],
    male: [['雅', 'みやび'], ['京介', 'きょうすけ'], ['宗一郎', 'そういちろう'], ['龍之介', 'りゅうのすけ'], ['景虎', 'かげとら'], ['千景', 'ちかげ']],
    neutral: [['千歳', 'ちとせ'], ['雅', 'みやび'], ['朱雀', 'すざく'], ['白露', 'しらつゆ']],
  },
};

function normalizeToken(value: string): string {
  return value.trim().replace(/\s+/g, '').toLowerCase();
}

function buildBlockedSet(existingNames: readonly string[] = [], existingAliases: readonly string[] = []): Set<string> {
  const blocked = new Set<string>();
  for (const raw of [...existingNames, ...existingAliases]) {
    const clean = normalizeToken(raw);
    if (!clean) continue;
    blocked.add(clean);
    for (const part of raw.split(/[（()）\/／、，,\s·・]+/)) {
      const piece = normalizeToken(part);
      if (piece.length >= 2) blocked.add(piece);
    }
  }
  return blocked;
}

function isConflicting(candidate: string, blocked: Set<string>): boolean {
  const clean = normalizeToken(candidate);
  if (!clean) return true;
  if (blocked.has(clean)) return true;
  for (const existing of blocked) {
    if (existing.length >= 2 && (clean.includes(existing) || existing.includes(clean))) {
      return true;
    }
  }
  return false;
}

export function suggestOfflineNames(options: NameSuggestionOptions): NameSuggestion[] {
  const style: NameStyle = options.style ?? 'modern';
  const gender: NameGender = options.gender ?? 'any';
  const count = Math.max(1, Math.min(20, options.count ?? 8));
  const seed = Math.abs(Math.floor(options.seed ?? 0));
  const blocked = buildBlockedSet(options.existingNames, options.existingAliases);
  const results: NameSuggestion[] = [];
  const seen = new Set<string>();

  if (options.lang === 'ja') {
    const pool = JA_POOLS[style];
    const givenList = gender === 'female'
      ? [...pool.female, ...pool.neutral]
      : gender === 'male'
        ? [...pool.male, ...pool.neutral]
        : [...pool.female, ...pool.male, ...pool.neutral];
    const total = pool.surnames.length * givenList.length;
    const stride = total > 1 ? 7 : 1;
    for (let i = 0; i < total && results.length < count; i += 1) {
      const idx = (seed * 5 + i * stride) % total;
      const surname = pool.surnames[Math.floor(idx / givenList.length) % pool.surnames.length];
      const given = givenList[idx % givenList.length];
      const sep = style === 'fantasy' ? '・' : ' ';
      const full = style === 'fantasy' ? `${given[0]}${sep}${surname[0]}` : `${surname[0]}${sep}${given[0]}`;
      if (seen.has(full) || isConflicting(full, blocked)) continue;
      seen.add(full);
      results.push({
        name: full,
        reading: style === 'fantasy' ? undefined : `${surname[1]} ${given[1]}`,
        note: style === 'fantasy' ? '異世界・ファンタジー風' : style === 'classic' ? '和風・時代風' : '現代ライトノベル風',
      });
    }
    return results;
  }

  const pool = ZH_POOLS[style];
  const givenList = gender === 'female'
    ? [...pool.female, ...pool.neutral]
    : gender === 'male'
      ? [...pool.male, ...pool.neutral]
      : [...pool.female, ...pool.male, ...pool.neutral];
  const total = pool.surnames.length * givenList.length;
  const stride = total > 1 ? 11 : 1;
  for (let i = 0; i < total && results.length < count; i += 1) {
    const idx = (seed * 7 + i * stride) % total;
    const surname = pool.surnames[Math.floor(idx / givenList.length) % pool.surnames.length];
    const given = givenList[idx % givenList.length];
    const sep = style === 'fantasy' ? '·' : '';
    const full = `${surname}${sep}${given}`;
    if (seen.has(full) || isConflicting(full, blocked)) continue;
    seen.add(full);
    results.push({
      name: full,
      note: style === 'fantasy' ? '奇幻异世界风' : style === 'classic' ? '古典武侠/仙侠风' : '现代轻小说风',
    });
  }
  return results;
}
