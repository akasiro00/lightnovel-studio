import assert from 'node:assert/strict';
import test from 'node:test';
import {
  cleanLightNovelProse,
  inspectLightNovelProse,
  mergeTargetedParagraphs,
  parseTargetedSegments,
  verifyProseFidelity,
} from '../src/utils/ln-prose-guard.ts';

test('cleanLightNovelProse strips markdown, pairs ellipsis/dashes without deleting them, and switches web/bunko indent', () => {
  const dirty = [
    '## 第一章',
    '**夜空**の下で…彼女は立ち止まった―静寂。',
    '「本当！？嘘でしょう。」',
    '　　これは重複境界テストの長い段落その一でございます。',
    '　　これは重複境界テストの長い段落その一でございます。',
    '---',
    '――次の瞬間。',
  ].join('\n');

  const web = cleanLightNovelProse(dirty, { lang: 'ja', profile: 'web' });
  assert.equal(web.changed, true);
  assert.doesNotMatch(web.cleaned, /\*\*|^##|^---/m);
  assert.match(web.cleaned, /……彼女/);
  assert.match(web.cleaned, /――静寂/);
  assert.match(web.cleaned, /「本当！？　嘘でしょう」/);
  assert.match(web.cleaned, /^――次の瞬間。$/m);
  assert.equal(web.cleaned.match(/これは重複境界テストの長い段落その一でございます/g)?.length, 1);
  assert.ok(!/^[　 ]/m.test(web.cleaned));

  const bunko = cleanLightNovelProse('彼女は走った。\n「待って！」\n――風が強い。', { lang: 'ja', profile: 'bunko' });
  assert.equal(bunko.cleaned, '　彼女は走った。\n「待って！」\n――風が強い。');
});

test('inspectLightNovelProse does not penalize light novel short beats or high dialogue ratio', () => {
  const authenticLn = [
    '「えっ、今から？」',
    '「当たり前だ」',
    '俺は鞄を掴んで廊下へ飛び出した。',
    '夕焼けが窓ガラスを赤く染めている。',
    '「待ってってば！」',
  ].join('\n');

  const result = inspectLightNovelProse(authenticLn, [], 'ja');
  assert.equal(result.triage, 'PASS');
  assert.deepEqual(result.redIndices, []);
  assert.deepEqual(result.yellowIndices, []);
  assert.ok(result.dialogueRatio >= 0.5);
});

test('inspectLightNovelProse catches Japanese ending repeats, style mix, kanji runs, and ignores dialogue polite form', () => {
  const text = [
    '「おはようございます、先輩！」',
    '彼はゆっくりと窓の外を見た。',
    '冷たい雨がアスファルトを叩いた。',
    '時計の針はすでに八時を回っていた。',
    '本当は誰も信じていなかった。',
    'しかし彼女は静かに微笑みました。',
    'そのまま荷物を持って教室を出ました。',
    '超絶難解漢字連続構成実験課題報告書提出。',
  ].join('\n');

  const result = inspectLightNovelProse(text, [], 'ja');
  assert.ok(result.jaEndingRepeatCount >= 1);
  assert.equal(result.jaStyleMixDetected, true);
  assert.ok(result.jaKanjiRunCount >= 1);
  assert.ok(result.redIndices.length >= 2);
  assert.ok(!result.redIndices.includes(0));
  assert.ok(result.yellowIndices.includes(7) || result.redIndices.includes(7));
});

test('inspectLightNovelProse classifies LOCAL_EDIT vs FULL_REWRITE accurately', () => {
  const mostlyGood = [
    '風鈴が軒先で揺れた。',
    '「暑いな」',
    '彼は冷えた麦茶を一口飲んだ。',
    'だが、このとき運命の歯車が静かに回り始めたのだ。',
    '氷がカランと鳴る。',
    '「そろそろ行くぞ」',
  ].join('\n');

  const localRes = inspectLightNovelProse(mostlyGood, ['運命の歯車'], 'ja');
  assert.equal(localRes.triage, 'LOCAL_EDIT');
  assert.deepEqual(localRes.redIndices, [3]);

  const badAll = [
    '一股暖流涌上心头。',
    '这不是普通的选择，而是命运的齿轮。',
  ].join('\n');
  const fullRes = inspectLightNovelProse(badAll, ['一股暖流涌上心头', '命运的齿轮'], 'zh');
  assert.equal(fullRes.triage, 'FULL_REWRITE');
});

test('verifyProseFidelity guards length ratio, numbers, canonical entity aliases, and Japanese modality shift', () => {
  const orig = '艾琳带着3枚星尘徽章踏入钟楼。守夜人卡恩在19层等她，一共走了200步。';
  const missingInfo = '少女拿着徽章走进钟楼，男人在楼上等她。';
  const report = verifyProseFidelity(orig, missingInfo, {
    lang: 'zh',
    mode: 'targeted',
    knownEntities: [
      { name: '艾琳', aliases: ['亚琳'] },
      { name: '卡恩', aliases: ['守夜人'] },
      { name: '未出场路人' },
    ],
  });
  assert.equal(report.passed, false);
  assert.ok(report.missingNumbers.includes('3'));
  assert.ok(report.missingEntities.includes('艾琳'));
  assert.ok(report.missingEntities.includes('卡恩'));
  assert.ok(!report.checkedEntities.includes('未出场路人'));

  const aliasKept = '亚琳带着3枚星尘徽章踏入钟楼。守夜人在19层等她，一共走了200步。';
  const okReport = verifyProseFidelity(orig, aliasKept, {
    lang: 'zh',
    mode: 'targeted',
    knownEntities: [
      { name: '艾琳', aliases: ['亚琳'] },
      { name: '卡恩', aliases: ['守夜人'] },
    ],
  });
  assert.equal(okReport.passed, true);

  const jaOrig = '犯人は彼だ。鍵は机の下にある。嘘はついていない。';
  const jaShifted = '犯人は彼かもしれない。鍵は机の下にあると思われる。嘘はついていないだろう。それは誤解のおそれがあると考えられる。';
  const jaReport = verifyProseFidelity(jaOrig, jaShifted, { lang: 'ja', mode: 'targeted' });
  assert.equal(jaReport.jaModalityShiftWarning, true);
  assert.equal(jaReport.passed, false);
});

test('parseTargetedSegments and mergeTargetedParagraphs preserve untouched lines byte-for-byte', () => {
  const lines = [
    '第一段绿段，必须一字不动。',
    '第二段红段，命运的齿轮转动了。',
    '第三段绿段，也是原样保留。',
    '第四段红段，一股暖流涌上心头。',
  ];
  const rawModelOutput = [
    '[SEG:1]',
    '第二段改写：铜钟发出沉闷的回响。',
    '[/SEG]',
    '[SEG:99]',
    '非法编号应被忽略。',
    '[/SEG]',
  ].join('\n');

  const parsed = parseTargetedSegments(rawModelOutput, [1, 3]);
  assert.equal(parsed.size, 1);
  assert.equal(parsed.get(1), '第二段改写：铜钟发出沉闷的回响。');

  const merged = mergeTargetedParagraphs(lines, parsed, [1, 3]);
  assert.equal(merged.replacedCount, 1);
  assert.deepEqual(merged.fallbackIndices, [3]);
  const mergedLines = merged.merged.split('\n');
  assert.equal(mergedLines[0], lines[0]);
  assert.equal(mergedLines[1], '第二段改写：铜钟发出沉闷的回响。');
  assert.equal(mergedLines[2], lines[2]);
  assert.equal(mergedLines[3], lines[3]);
});
