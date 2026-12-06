import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import ts from 'typescript';

// 执行实际生成函数，只替换外部 AI 调用，避免发送凭据与计费。
async function loadGeneration(gen) {
  const source = await readFile(new URL('../src/generation.ts', import.meta.url), 'utf8');
  const js = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2020 } }).outputText;
  const key = 'generation-test-' + crypto.randomUUID();
  globalThis[key] = gen;
  const code = js.replace(/import \{ gen \} from ['"]\.\/llm['"];?/, `const gen = globalThis[${JSON.stringify(key)}];`)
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
