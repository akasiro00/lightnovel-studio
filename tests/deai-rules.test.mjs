import assert from 'node:assert/strict';
import test from 'node:test';
import {
  analyzeAiFlavor,
  buildDeaiPrompt,
  buildTargetedDeaiPrompt,
  DEFAULT_DEAI_RULES,
  emptyDeaiRuleSet,
  extractWorldConstraintWords,
  getDeaiRuleText,
  mergeEffectiveDeaiConfig,
  parseBannedWordsInput,
} from '../src/utils/deai-rules.ts';

test('parseBannedWordsInput splits delimiters and deduplicates words', () => {
  const words = parseBannedWordsInput('一股暖流， 命运的齿轮, 眼神闪过一丝；宛如画卷\n一股暖流、  ');
  assert.deepEqual(words, ['一股暖流', '命运的齿轮', '眼神闪过一丝', '宛如画卷']);
});

test('extractWorldConstraintWords keeps concise banned terms and skips long prose', () => {
  const words = extractWorldConstraintWords('禁用：手机，互联网；本时代不存在任何现代电力设备与自动化机械体系\n咖啡');
  assert.deepEqual(words, ['手机', '互联网', '咖啡']);
});

test('mergeEffectiveDeaiConfig combines built-in, global, project rules and world constraints', () => {
  const globalSet = {
    disabledBuiltInIds: ['builtin-punctuation-clean'],
    customRules: [
      { id: 'c1', title: '全局规则', instruction: '禁用倒装', category: 'custom', enabled: true, builtIn: false },
    ],
    bannedWords: ['总而言之', '自定义A'],
  };
  const projectSet = {
    disabledBuiltInIds: [],
    customRules: [
      { id: 'c2', title: '本作规则', instruction: '对话少用语气词', category: 'dialogue', enabled: true, builtIn: false },
    ],
    bannedWords: ['魔法电话'],
  };

  const merged = mergeEffectiveDeaiConfig(globalSet, projectSet, 'zh', '手机, 电脑');
  const cleanRule = merged.rules.find(rule => rule.id === 'builtin-punctuation-clean');
  assert.equal(cleanRule?.enabled, false);
  assert.ok(merged.rules.some(rule => rule.id === 'c1'));
  assert.ok(merged.rules.some(rule => rule.id === 'c2'));
  assert.ok(merged.bannedWords.includes('自定义A'));
  assert.ok(merged.bannedWords.includes('魔法电话'));
  assert.ok(merged.bannedWords.includes('手机'));
  assert.ok(merged.bannedWords.includes('电脑'));
});

test('analyzeAiFlavor detects banned words, binary AI patterns, dashes, and escapes regex metacharacters safely', () => {
  const text = '他停下脚步，不是因为害怕，而是因为眼神中闪过一丝犹豫。[特]?+——他叹气——接着又顿住——然后离开。';
  const analysis = analyzeAiFlavor(text, ['眼神中闪过一丝', '[特]?+'], 'zh');
  assert.ok(analysis.bannedWordHits >= 2);
  assert.ok(analysis.patternHits >= 1);
  assert.ok(analysis.punctuationHits >= 1);
  assert.equal(analysis.totalHits, analysis.bannedWordHits + analysis.patternHits + analysis.punctuationHits);
});

test('analyzeAiFlavor supports Japanese anti-slop patterns', () => {
  const text = 'それは単なる偶然ではなく、運命の歯車が回り始めた瞬間だった。本当に大切なのは信じる心だ。';
  const analysis = analyzeAiFlavor(text, ['運命の歯車'], 'ja');
  assert.equal(analysis.bannedWordHits, 1);
  assert.equal(analysis.patternHits, 2);
  assert.equal(analysis.totalHits, 3);
});

test('buildDeaiPrompt renders zh and ja prompts with active rules, banned words, and hit summary', () => {
  const analysis = analyzeAiFlavor('他感到一股暖流涌上心头。', ['一股暖流涌上心头'], 'zh');
  const zhPrompt = buildDeaiPrompt({
    text: '他感到一股暖流涌上心头。',
    lang: 'zh',
    title: '夜雨物语',
    genre: '都市',
    rules: DEFAULT_DEAI_RULES,
    bannedWords: ['一股暖流涌上心头'],
    extraInstruction: '主角说话更冷淡',
    analysis,
  });
  assert.match(zhPrompt, /去 AI 味/);
  assert.match(zhPrompt, /一股暖流涌上心头/);
  assert.match(zhPrompt, /主角说话更冷淡/);

  const jaPrompt = buildDeaiPrompt({
    text: '運命の歯車が動き出した。',
    lang: 'ja',
    title: '星降る夜',
    genre: 'ファンタジー',
    rules: emptyDeaiRuleSet().customRules,
    bannedWords: ['運命の歯車'],
  });
  assert.match(jaPrompt, /脱AIルール|AIらしさ/);
  assert.match(jaPrompt, /運命の歯車/);
});

test('getDeaiRuleText and buildDeaiPrompt emit native Japanese rules when lang is ja', () => {
  const first = getDeaiRuleText(DEFAULT_DEAI_RULES[0], 'ja');
  assert.match(first.title, /二項対立/);
  assert.doesNotMatch(first.title, /拒绝机械二分对照/);

  const jaPrompt = buildDeaiPrompt({
    text: 'それはテスト本文だ。',
    lang: 'ja',
    title: '異世界日記',
    genre: 'ファンタジー',
    rules: DEFAULT_DEAI_RULES,
    bannedWords: [],
  });
  assert.match(jaPrompt, /二項対立/);
  assert.doesNotMatch(jaPrompt, /拒绝机械二分对照/);
  assert.match(jaPrompt, /絶対に使用禁止の語句・表現[\s\S]*なし/);
});

test('analyzeAiFlavor detects extended Japanese anti-slop patterns, ―― dashes, and …… overuse', () => {
  const text = [
    'つまり、これは彼にとって避けられない試練に他ならない。',
    'まるで時間が凍りついたのようだった――視線が交錯する――息が詰まる――静まり返る。',
    '……まだ終われない……本当に……どうして……何が起きた……',
  ].join('\n');
  const analysis = analyzeAiFlavor(text, ['に他ならない'], 'ja');
  assert.ok(analysis.bannedWordHits >= 1);
  assert.ok(analysis.patternHits >= 3);
  assert.ok(analysis.punctuationHits >= 2);
  assert.ok(analysis.findings.some(item => item.label.includes('ダッシュ（――）')));
  assert.ok(analysis.findings.some(item => item.label.includes('三点リーダー（……）')));
});

test('buildTargetedDeaiPrompt isolates target SEG blocks with read-only context and enforces fidelity', () => {
  const zhPrompt = buildTargetedDeaiPrompt({
    paragraphs: [
      {
        index: 2,
        text: '这不是一次意外，而是命运的齿轮。',
        prevContext: '艾琳推开铁门。',
        nextContext: '风从走廊尽头吹来。',
        issues: ['禁用词：命运的齿轮'],
      },
    ],
    lang: 'zh',
    title: '星屑学园',
    genre: '轻小说',
    rules: DEFAULT_DEAI_RULES,
    bannedWords: ['命运的齿轮'],
  });
  assert.match(zhPrompt, /\[SEG:2\]/);
  assert.match(zhPrompt, /前文语境（只读参考，严禁输出）：艾琳推开铁门。/);
  assert.match(zhPrompt, /禁用词：命运的齿轮/);

  const jaPrompt = buildTargetedDeaiPrompt({
    paragraphs: [
      {
        index: 0,
        text: 'それは偶然だった。雨も降っていた。扉も閉まっていた。',
        issues: ['連続語尾反復（〜た。×3）'],
      },
    ],
    lang: 'ja',
    title: '雨の図書館',
    genre: '日常ミステリー',
    rules: DEFAULT_DEAI_RULES,
    bannedWords: [],
  });
  assert.match(jaPrompt, /\[SEG:0\]/);
  assert.match(jaPrompt, /断定を勝手に推量/);
});
