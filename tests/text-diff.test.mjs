import assert from 'node:assert/strict';
import test from 'node:test';
import {
  applySelectionReplacement,
  computeCompactDiff,
  computeParagraphDiff,
} from '../src/utils/text-diff.ts';

test('computeCompactDiff extracts middle edits, edge edits, and identical strings', () => {
  assert.deepEqual(computeCompactDiff('abcdef', 'abcXYZdef', 2), {
    prefix: 'bc',
    removed: '',
    added: 'XYZ',
    suffix: 'de',
  });
  assert.deepEqual(computeCompactDiff('hello world', 'hi world', 10), {
    prefix: 'h',
    removed: 'ello',
    added: 'i',
    suffix: ' world',
  });
  assert.deepEqual(computeCompactDiff('same', 'same'), {
    prefix: 'same',
    removed: '',
    added: '',
    suffix: '',
  });
});

test('computeParagraphDiff handles multi-paragraph changes and large fallback', () => {
  const diff = computeParagraphDiff('第一段\n旧第二段\n第三段', '第一段\n新第二段\n插入段\n第三段');
  assert.deepEqual(diff, [
    { kind: 'equal', text: '第一段' },
    { kind: 'removed', text: '旧第二段' },
    { kind: 'added', text: '新第二段' },
    { kind: 'added', text: '插入段' },
    { kind: 'equal', text: '第三段' },
  ]);

  const leftLarge = ['相同开头', ...Array.from({ length: 205 }, (_, i) => `old-${i}`), '相同结尾'].join('\n');
  const rightLarge = ['相同开头', ...Array.from({ length: 205 }, (_, i) => `new-${i}`), '相同结尾'].join('\n');
  const fallback = computeParagraphDiff(leftLarge, rightLarge);
  assert.equal(fallback[0]?.kind, 'equal');
  assert.equal(fallback[0]?.text, '相同开头');
  assert.equal(fallback[fallback.length - 1]?.kind, 'equal');
  assert.equal(fallback[fallback.length - 1]?.text, '相同结尾');
  assert.equal(fallback.filter(item => item.kind === 'removed').length, 205);
  assert.equal(fallback.filter(item => item.kind === 'added').length, 205);
});

test('applySelectionReplacement validates bounds, matching slice, and non-empty replacement', () => {
  const base = '前文。\n需要改写的句子。\n后文。';
  const start = base.indexOf('需要改写的句子。');
  const end = start + '需要改写的句子。'.length;
  assert.equal(
    applySelectionReplacement(base, start, end, '需要改写的句子。', '润色后的句子。'),
    '前文。\n润色后的句子。\n后文。',
  );
  assert.equal(applySelectionReplacement('abc', 0, 1, 'a', 'X'), 'Xbc');
  assert.equal(applySelectionReplacement('abc', 2, 3, 'c', 'Z'), 'abZ');

  assert.throws(() => applySelectionReplacement('abc', 1, 1, '', 'X'));
  assert.throws(() => applySelectionReplacement('abc', -1, 2, 'ab', 'X'));
  assert.throws(() => applySelectionReplacement('abc', 0, 4, 'abc', 'X'));
  assert.throws(() => applySelectionReplacement('abc', 0, 2, 'zz', 'X'), /变化/);
  assert.throws(() => applySelectionReplacement('   ', 0, 3, '   ', 'X'), /选中/);
  assert.throws(() => applySelectionReplacement('abc', 0, 2, 'ab', '   '), /空/);
});
