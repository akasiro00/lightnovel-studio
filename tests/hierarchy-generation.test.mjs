import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import ts from 'typescript';

// Run the real prompt/validation code while replacing the external AI call.
async function loadGeneration(gen) {
  const source = await readFile(new URL('../src/generation.ts', import.meta.url), 'utf8');
  const mode = await readFile(new URL('../src/utils/writing-mode.ts', import.meta.url), 'utf8');
  const modeJs = ts.transpileModule(mode, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2020 } }).outputText;
  const js = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2020 },
  }).outputText;
  const key = 'hierarchy-generation-test-' + crypto.randomUUID();
  globalThis[key] = gen;
  const code = js.replace(/import \{ gen \} from ['"]\.\/llm['"];?/, `const gen = globalThis[${JSON.stringify(key)}];`)
    .replace('./utils/writing-mode', 'data:text/javascript;base64,' + Buffer.from(modeJs).toString('base64'))
    .replace(/import .* from ['"]\.\/storage['"];?/, '');
  const module = await import('data:text/javascript;base64,' + Buffer.from(code).toString('base64'));
  delete globalThis[key];
  return module;
}

const world = {
  overview: '玻璃海上的浮城', geography: '', organizations: '', magicSystem: '',
  constraints: '互联网', era: '', notes: '',
};

function project(overrides = {}) {
  const volumes = [
    { id: 'v1', number: 1, title: '启航', outline: '第一卷完整计划 UNIQUE_V1', targetChapterCount: 23 },
    { id: 'v2', number: 2, title: '沉城', outline: '第二卷完整计划 UNIQUE_V2', targetChapterCount: 3 },
    { id: 'v3', number: 3, title: '归潮', outline: '第三卷完整计划 UNIQUE_V3', targetChapterCount: 2 },
  ];
  return {
    id: 'p', title: '潮汐书', genre: '奇幻', lang: 'zh', theme: '选择', summary: '少女寻找失落之城',
    storyOutline: '故事总纲全文 UNIQUE_MASTER，包括最终结局。', volumes,
    emotionCurve: '希望到绝望再到和解', targetLength: '', world, characters: [], chapters: [],
    foreshadowing: '', createdAt: '', updatedAt: '', ...overrides,
  };
}

test('master and volume generation carry the complete hierarchy and validate structured output', async () => {
  const prompts = [];
  const generation = await loadGeneration(async prompt => {
    prompts.push(prompt);
    if (prompt.includes('只写覆盖全篇方向的故事总纲')) return '  一份覆盖冲突、人物成长与最终结局的总纲  ';
    return '```json\n{"title":"沉城重写","outline":"本卷从潜入到败退，并把危机交给下一卷。"}\n```';
  });
  const input = project();
  assert.equal(await generation.generateStoryOutline(input), '一份覆盖冲突、人物成长与最终结局的总纲');
  const volumeResult = await generation.generateVolumeOutline(input, input.volumes[1]);
  assert.deepEqual(volumeResult, { title: '沉城重写', outline: '本卷从潜入到败退，并把危机交给下一卷。' });
  assert.match(prompts[0], /核心冲突/);
  assert.match(prompts[0], /整体成长/);
  assert.match(prompts[0], /最终结局/);
  assert.match(prompts[0], /卷纲和章纲由后续阶段单独规划/);
  assert.doesNotMatch(prompts[0], /每卷的叙事意图/);
  assert.match(prompts[1], /故事总纲全文 UNIQUE_MASTER/);
  assert.match(prompts[1], /第2\/3卷/);
  assert.match(prompts[1], /第一卷完整计划 UNIQUE_V1/);
  assert.match(prompts[1], /第三卷完整计划 UNIQUE_V3/);
  assert.match(prompts[1], /本卷不是最终卷/);

  const invalid = await loadGeneration(async () => '{"title":"","outline":"ok"}');
  await assert.rejects(invalid.generateVolumeOutline(input, input.volumes[1]), /不完整/);
});

test('volume chapter generation batches only missing local slots and preserves manual gaps', async () => {
  const prompts = [], progress = [];
  const generation = await loadGeneration(async prompt => {
    prompts.push(prompt);
    const match = prompt.match(/卷内章号 ([0-9, ]+) 对应/);
    assert.ok(match, 'prompt contains the exact requested local chapter slots');
    const numbers = match[1].split(',').map(value => Number(value.trim()));
    assert.ok(numbers.length <= 5);
    return JSON.stringify(numbers.map(number => ({
      number: 999,
      title: 'AI ' + number,
      summary: 'Generated summary ' + number,
    })));
  });
  const input = project();
  const existing = [
    { number: 2, title: 'Manual two', summary: 'Keep two exactly' },
    { number: 17, title: 'Manual seventeen', summary: 'Keep seventeen exactly' },
    { number: 5, title: '', summary: 'invalid blank title' },
    { number: 6, title: 'Manual title only', summary: '' },
  ];
  const result = await generation.generateVolumeChapterOutlines(
    input, input.volumes[0], chapters => progress.push(chapters.length), existing,
  );
  assert.equal(prompts.length, 5);
  assert.deepEqual(progress, [7, 12, 17, 22, 23]);
  assert.deepEqual(result.map(chapter => chapter.number), Array.from({ length: 23 }, (_, index) => index + 1));
  assert.deepEqual(result[1], existing[0]);
  assert.deepEqual(result[16], existing[1]);
  assert.equal(result[4].title, 'AI 5');
  assert.equal(result[4].summary, 'invalid blank title');
  assert.equal(result[5].title, 'Manual title only');
  assert.equal(result[5].summary, 'Generated summary 6');
  assert.ok(prompts.every(prompt => !/卷内章号 [^\n]*\b2\b/.test(prompt)));
  assert.match(prompts[0], /故事总纲全文 UNIQUE_MASTER/);
  assert.match(prompts[0], /第一卷完整计划 UNIQUE_V1/);
  assert.match(prompts[0], /第二卷完整计划 UNIQUE_V2/);
  assert.match(prompts[4], /本卷不是最终卷/);
  assert.match(prompts[4], /不得完结整个故事/);
  assert.match(prompts[4], /23/);
});

test('hierarchy prerequisites, chapter counts, and generated chapter fields are enforced', async () => {
  let calls = 0;
  const generation = await loadGeneration(async () => { calls++; return '[]'; });
  const input = project();
  await assert.rejects(
    generation.generateVolumeChapterOutlines({ ...input, storyOutline: '' }, input.volumes[0]),
    /故事总纲/,
  );
  await assert.rejects(
    generation.generateVolumeChapterOutlines(input, { ...input.volumes[0], outline: '' }),
    /当前卷卷纲/,
  );
  for (const count of [0, 501, 1.5, NaN]) {
    await assert.rejects(
      generation.generateVolumeChapterOutlines(input, { ...input.volumes[0], targetChapterCount: count }),
      /1～500/,
    );
  }
  assert.equal(calls, 0);

  const incomplete = await loadGeneration(async () => '[{"title":"chapter","summary":""}]');
  const oneChapter = { ...input.volumes[0], targetChapterCount: 1 };
  await assert.rejects(incomplete.generateVolumeChapterOutlines(input, oneChapter), /不完整/);
});

test('volume targets cannot end before preserved chapters and stale parents block lower generation', async () => {
  let calls = 0;
  const generation = await loadGeneration(async () => {
    calls++;
    return '{"title":"new","outline":"new outline","summary":"new summary"}';
  });
  const input = project();
  const current = input.volumes[1];
  const tooManyChapters = {
    ...input,
    chapters: Array.from({ length: 4 }, (_, index) => ({
      id: 'c' + index, volumeId: current.id, number: index + 1,
      title: 'Chapter ' + (index + 1), summary: 'Summary ' + (index + 1), scenes: [], content: '',
    })),
  };
  await assert.rejects(generation.generateVolumeOutline(tooManyChapters, current), /不能少于已有的 4 章/);
  await assert.rejects(generation.generateVolumeChapterOutlines(tooManyChapters, current), /不能少于已有的 4 章/);
  await assert.rejects(generation.generateSingleChapterOutline(tooManyChapters, current, 1), /不能少于已有的 4 章/);
  assert.equal(calls, 0);

  const staleVolume = { ...current, outlineStale: true };
  await assert.rejects(generation.generateVolumeChapterOutlines(input, staleVolume), /卷纲.*需要复核/);
  await assert.rejects(generation.generateSingleChapterOutline(input, staleVolume, 1), /卷纲.*需要复核/);
  assert.equal(calls, 0);
});

test('batch generation rejects stale chapter slots while a single rewrite may resolve one', async () => {
  let calls = 0;
  const generation = await loadGeneration(async () => {
    calls++;
    return '{"title":"复核后的标题","summary":"与当前故事总纲和卷纲一致的新章纲。"}';
  });
  const input = project({
    chapters: [{
      id: 'stale', volumeId: 'v2', number: 24, title: '旧标题', summary: '旧章纲',
      outlineStale: true, scenes: [], content: '',
    }],
  });
  const current = input.volumes[1];
  await assert.rejects(generation.generateVolumeChapterOutlines(input, current), /第2卷第1章章纲需要复核/);
  assert.equal(calls, 0);
  assert.deepEqual(await generation.generateSingleChapterOutline(input, current, 1), {
    number: 1, title: '复核后的标题', summary: '与当前故事总纲和卷纲一致的新章纲。',
  });
  assert.equal(calls, 1);
});

test('single chapter generation rewrites exactly one local slot with neighbor and ending context', async () => {
  const prompts = [];
  const generation = await loadGeneration(async prompt => {
    prompts.push(prompt);
    return '{"title":"重写章","summary":"只重写选中的章节，并承接前后事件。"}';
  });
  const input = project({
    chapters: [
      { volumeId: 'v3', title: '前章', summary: '前章线索', scenes: [], content: '' },
      { volumeId: 'v3', title: '旧章', summary: '旧概要', scenes: [], content: '' },
    ],
  });
  const finalVolume = input.volumes[2];
  assert.deepEqual(await generation.generateSingleChapterOutline(input, finalVolume, 2), {
    number: 2, title: '重写章', summary: '只重写选中的章节，并承接前后事件。',
  });
  assert.equal(prompts.length, 1);
  assert.match(prompts[0], /卷内第2章（仅此一章）/);
  assert.match(prompts[0], /前章线索/);
  assert.doesNotMatch(prompts[0], /旧概要/);
  assert.match(prompts[0], /最终卷的最终章/);
  assert.match(prompts[0], /只有本章可以完结整个故事/);

  await assert.rejects(generation.generateSingleChapterOutline(input, finalVolume, 0), /卷内章号/);
  assert.equal(prompts.length, 1);
});

test('chapter prose and continuation receive master, volume, chapter, and scene plans without breaking legacy data', async () => {
  const prompts = [];
  const generation = await loadGeneration(async prompt => { prompts.push(prompt); return '正文'; });
  const input = project();
  const chapter = {
    id: 'c', volumeId: 'v2', number: 24, title: '入城', summary: '本章大纲 UNIQUE_CHAPTER',
    scenes: [{
      id: 's', title: '钟楼', location: '塔顶', time: '夜', pov: '少女', characters: '少女',
      events: '场景事件 UNIQUE_SCENE', emotion: '恐惧', keyDialogue: '别回头', foreshadowing: '潮声',
    }],
    content: '已经写好的末尾', wordCount: 0, createdAt: '',
  };
  await generation.generateChapterContent(input, chapter);
  await generation.continueWriting(input, chapter, '继续');
  for (const prompt of prompts) {
    assert.match(prompt, /故事总纲全文 UNIQUE_MASTER/);
    assert.match(prompt, /第二卷完整计划 UNIQUE_V2/);
    assert.match(prompt, /本章大纲 UNIQUE_CHAPTER/);
    assert.match(prompt, /场景事件 UNIQUE_SCENE/);
  }

  const legacyProject = { ...input, storyOutline: undefined, volumes: undefined };
  const legacyChapter = { ...chapter, volumeId: undefined, scenes: undefined };
  await generation.generateChapterContent(legacyProject, legacyChapter);
  await generation.continueWriting(legacyProject, legacyChapter, '继续');
  assert.doesNotMatch(prompts[2], /undefined/);
  assert.doesNotMatch(prompts[3], /undefined/);
});
