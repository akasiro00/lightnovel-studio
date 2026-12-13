import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import ts from 'typescript';

// 执行实际生成函数，只替换外部 AI 调用，避免发送凭据与计费。
async function loadGeneration(gen) {
  const source = await readFile(new URL('../src/generation.ts', import.meta.url), 'utf8');
  const mode = await readFile(new URL('../src/utils/writing-mode.ts', import.meta.url), 'utf8');
  const modeJs = ts.transpileModule(mode, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2020 } }).outputText;
  const js = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2020 } }).outputText;
  const key = 'generation-test-' + crypto.randomUUID();
  globalThis[key] = gen;
  const code = js.replace(/import \{ gen \} from ['"]\.\/llm['"];?/, `const gen = globalThis[${JSON.stringify(key)}];`)
    .replace('./utils/writing-mode', 'data:text/javascript;base64,' + Buffer.from(modeJs).toString('base64'))
    .replace(/import .* from ['"]\.\/storage['"];?/, '');
  const module = await import('data:text/javascript;base64,' + Buffer.from(code).toString('base64'));
  delete globalThis[key];
  return module;
}
const world = { overview: 'world' };
const batch = count => JSON.stringify(Array.from({ length: count }, (_, i) => ({ number: i + 1, title: 'Chapter ' + i, summary: 'Complete summary' })));

test('500 chapters are generated in bounded batches with continuous numbering and checkpoints', async () => {
  const prompts = [], progress = [];
  const { generateChapterOutlines } = await loadGeneration(async prompt => { prompts.push(prompt); return batch(10); });
  const outlines = await generateChapterOutlines('concept', world, [], 500, 'ja', chapters => progress.push(chapters.length));
  assert.equal(prompts.length, 50);
  assert.deepEqual(progress, Array.from({ length: 50 }, (_, i) => (i + 1) * 10));
  assert.equal(outlines.length, 500);
  assert.deepEqual(outlines.map(c => c.number), Array.from({ length: 500 }, (_, i) => i + 1));
  assert.match(prompts[49], /第491〜500章のみ/);
  assert.match(prompts[1], /Complete summary/);
});

test('failed batch preserves its checkpoint and retry only generates remaining chapters', async () => {
  let calls = 0, saved = [];
  const { generateChapterOutlines } = await loadGeneration(async () => { if (++calls === 2) throw new Error('HTTP 524'); return batch(10); });
  await assert.rejects(generateChapterOutlines('concept', world, [], 23, 'zh', chapters => { saved = chapters; }), /524/);
  assert.equal(saved.length, 10);
  const remaining = [];
  const retry = await loadGeneration(async prompt => { remaining.push(prompt); return batch(remaining.length === 1 ? 10 : 3); });
  const result = await retry.generateChapterOutlines('concept', world, [], 23, 'zh', undefined, saved);
  assert.equal(remaining.length, 2);
  assert.match(remaining[0], /第11～20章/);
  assert.equal(result.length, 23);
});

test('invalid chapter counts and incomplete AI arrays never create blank outlines', async () => {
  let calls = 0;
  const { generateChapterOutlines } = await loadGeneration(async () => { calls++; return '[]'; });
  for (const count of [0, -1, 501, 2.5, NaN]) await assert.rejects(generateChapterOutlines('concept', world, [], count), /整数/);
  assert.equal(calls, 0);
  await assert.rejects(generateChapterOutlines('concept', world, [], 3), /不完整/);
});

test('rewriteSelection validates non-empty selection, supports zh/ja prompts, and forwards onDelta', async () => {
  const seen = [];
  const deltas = [];
  const { rewriteSelection } = await loadGeneration(async (prompt, _maxTokens, _signal, onDelta) => {
    seen.push(prompt);
    onDelta?.('新', '新');
    onDelta?.('句子', '新句子');
    return '新句子';
  });

  const baseProject = {
    title: '测试物语',
    genre: '奇幻',
    lang: 'zh',
    storyOutline: '总纲',
    world: { overview: '剑与魔法', constraints: '禁用手机' },
    characters: [],
    volumes: [{ id: 'v1', number: 1, title: '第一卷', outline: '卷纲', targetChapterCount: 1 }],
    chapters: [],
  };
  const chapter = {
    id: 'c1',
    volumeId: 'v1',
    number: 1,
    title: '序章',
    summary: '初遇',
    content: '原句子',
    wordCount: 3,
    scenes: [],
    createdAt: '',
  };

  await assert.rejects(rewriteSelection(baseProject, chapter, '   ', '润色'), /选中/);

  const zhOut = await rewriteSelection(baseProject, chapter, '原句子', '更有画面感', 'omniscient', undefined, undefined, (d, acc) => {
    deltas.push([d, acc]);
  });
  assert.equal(zhOut, '新句子');
  assert.deepEqual(deltas, [['新', '新'], ['句子', '新句子']]);
  assert.match(seen[0], /更有画面感/);
  assert.match(seen[0], /原句子/);

  await rewriteSelection({ ...baseProject, lang: 'ja' }, chapter, '元の文', '描写を濃く');
  assert.match(seen[1], /改稿指示/);
  assert.match(seen[1], /元の文/);
});

test('extractJSON strips <think> blocks, repairs trailing commas and unescaped newlines inside strings', async () => {
  const { extractJSON } = await loadGeneration(async () => '');

  const withThinkAndComma = `<think>分析一下世界观设定...\n先输出推理过程。</think>
这里附上设计结果：
\`\`\`json
{
  "overview": "第一行描述
第二行描述",
  "era": "蒸汽时代",
}
\`\`\`
以上。`;
  const parsed = extractJSON(withThinkAndComma);
  assert.equal(parsed.overview, '第一行描述\n第二行描述');
  assert.equal(parsed.era, '蒸汽时代');

  const unclosedThink = `<think>模型思考中，意外把 JSON 写在了未闭合标签里
{"title":"第一卷","outline":"冲突升级"}`;
  assert.deepEqual(extractJSON(unclosedThink), { title: '第一卷', outline: '冲突升级' });

  assert.throws(() => extractJSON('<think>只有思考</think>这里没有大括号'), /原始片段/);
});

test('generateWorld repairs malformed JSON once and coerces array/missing fields cleanly', async () => {
  let calls = 0;
  const { generateWorld } = await loadGeneration(async prompt => {
    calls++;
    if (calls === 1) return '抱歉，先给你看一段非 JSON 介绍：这是一个浮空城世界。';
    assert.match(prompt, /修复并转换为严格合法的 JSON/);
    return JSON.stringify({
      overview: '漂浮在云海之上的炼金都市群。',
      geography: ['浮空王都', '下层矿坑', '迷雾航道'],
      constraints: ['手机', '电脑'],
    });
  });

  const world = await generateWorld('浮空城冒险', '奇幻', 'zh');
  assert.equal(calls, 2);
  assert.equal(world.overview, '漂浮在云海之上的炼金都市群。');
  assert.equal(world.geography, '浮空王都\n下层矿坑\n迷雾航道');
  assert.equal(world.constraints, '手机、电脑');
  assert.equal(world.notes, '');
});

test('generateCharacterCast unwraps wrapper objects, normalizes arrays, and falls back unknown roles', async () => {
  const { generateCharacterCast } = await loadGeneration(async () => JSON.stringify({
    characters: [
      {
        name: '艾琳',
        role: '女主角',
        personalityKeywords: ['冷静', '傲娇', '毒舌'],
        motivation: '寻回哥哥',
      },
      {
        name: '卡恩',
        role: '导师',
        personalityKeywords: '沉稳、神秘',
      },
    ],
  }));

  const cast = await generateCharacterCast('浮空城', { overview: '云海', era: '蒸汽' }, 2, 'zh');
  assert.equal(cast.length, 2);
  assert.equal(cast[0].role, '女主');
  assert.equal(cast[0].personalityKeywords, '冷静、傲娇、毒舌');
  assert.equal(cast[1].role, '其他');
});

test('continueWriting, generateScene, generateDialogue and evaluateReaderExperience support Japanese and prompt directives', async () => {
  const prompts = [];
  const { continueWriting, generateScene, generateDialogue, evaluateReaderExperience } = await loadGeneration(async prompt => {
    prompts.push(prompt);
    return '生成されたテストテキスト';
  });

  const project = {
    id: 'p-ja',
    title: '星影の騎士',
    genre: '異世界転生',
    lang: 'ja',
    theme: '絆と選択',
    emotionCurve: '静→動→余韻',
    summary: '',
    storyOutline: '魔王討伐の裏にある真実を追う',
    volumes: [{ id: 'v1', number: 1, title: '旅立ち', outline: '王都を出る', targetChapterCount: 5 }],
    world: { overview: '剣と魔法の帝国', constraints: 'スマホ禁止', era: '', geography: '', organizations: '', magicSystem: '', notes: '' },
    characters: [{
      id: 'c1', name: 'レン', role: '主角', personalityKeywords: '冷静・皮肉屋',
      publicFace: '無愛想', privateFace: '仲間想い', speech: '一人称は「俺」、ぶっきらぼう',
      motivation: '妹を救う', goal: '真実の解明',
    }],
    chapters: [{ id: 'ch1', volumeId: 'v1', number: 1, title: '雨の夜', summary: '旅立ちの夜', scenes: [], content: '雨が降っていた。', wordCount: 8, createdAt: '' }],
    foreshadowing: '',
    createdAt: '',
    updatedAt: '',
  };

  await continueWriting(project, project.chapters[0], '会話中心で', 'omniscient', undefined, undefined, undefined, '【採用文体：なろう系】');
  await generateScene(project, '酒場での情報収集', project.chapters[0], 'omniscient', undefined, undefined, undefined, '【適用執筆スキル】組版厳守');
  await generateDialogue(project, 'レン', '相棒を庇う', project.chapters[0], 'pov_only', undefined, undefined, '【人称・視点指定】俺', undefined, { povEntityId: 'c1' });
  await evaluateReaderExperience(project, 'テスト本文', '辛口編集者としてフックを評価');

  assert.equal(prompts.length, 4);
  assert.match(prompts[0], /あなたはプロのライトノベル作家です/);
  assert.match(prompts[0], /【執筆スタイル・スキル指示】[\s\S]*【採用文体：なろう系】/);
  assert.match(prompts[1], /臨場感のあるシーン本文/);
  assert.match(prompts[1], /組版厳守/);
  assert.match(prompts[2], /キャラクター：レン/);
  assert.match(prompts[2], /【人称・視点指定】俺/);
  assert.match(prompts[3], /【適用レビュー基準】[\s\S]*辛口編集者としてフックを評価/);
});

test('generateWorld injects optional genreGuidance when provided and remains backward compatible', async () => {
  const prompts = [];
  const { generateWorld } = await loadGeneration(async prompt => {
    prompts.push(prompt);
    return JSON.stringify({
      overview: '现代迷宫与直播共存的都市',
      era: '近未来现代',
      geography: '新宿零号迷宫',
      organizations: '探索者协会',
      magicSystem: '迷宫契约技能',
      constraints: '中世纪称谓',
      notes: '直播延迟 3 秒',
    });
  });

  await generateWorld('主播探险地下城', 'ダンジョン攻略', 'zh', '重点要素：异质副本轮替 / 直播弹幕交互');
  await generateWorld('普通奇幻冒险', '奇幻', 'ja');

  assert.equal(prompts.length, 2);
  assert.match(prompts[0], /【题材世界观参考】[\s\S]*直播弹幕交互/);
  assert.doesNotMatch(prompts[1], /【ジャンル世界観ガイド】/);
});

test('continueWriting and generateScene expand maxTokens and prompt targets when targetLength is provided', async () => {
  const calls = [];
  const { continueWriting, generateScene } = await loadGeneration(async (prompt, maxTokens) => {
    calls.push({ prompt, maxTokens });
    return '生成正文';
  });

  const project = {
    id: 'p-len',
    title: '长篇测试',
    genre: '现代恋爱',
    lang: 'zh',
    world: { overview: '日常学园', constraints: '' },
    characters: [],
    volumes: [{ id: 'v1', number: 1, title: '第一卷', outline: '卷纲', targetChapterCount: 1 }],
    chapters: [{ id: 'c1', volumeId: 'v1', number: 1, title: '开端', summary: '概要', scenes: [], content: '既有开头。', wordCount: 5, createdAt: '' }],
  };

  await continueWriting(project, project.chapters[0], '顺着写下去', 'omniscient', undefined, undefined, undefined, undefined, undefined, 2400);
  await generateScene(project, '车站夜谈', project.chapters[0], 'omniscient', undefined, undefined, undefined, undefined, undefined, 2400);
  await continueWriting(project, project.chapters[0], '短续写');

  assert.equal(calls.length, 3);
  assert.ok(calls[0].maxTokens >= 8000);
  assert.match(calls[0].prompt, /2400/);
  assert.match(calls[0].prompt, /2040/);
  assert.ok(calls[1].maxTokens >= 8000);
  assert.match(calls[1].prompt, /2400/);
  assert.match(calls[1].prompt, /2040/);
  assert.equal(calls[2].maxTokens, 4096);
  assert.match(calls[2].prompt, /400-600字/);
});
