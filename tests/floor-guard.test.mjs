import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { scanDiff } from '../scripts/floor-guard.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('clean changes pass with zero findings', () => {
  const findings = scanDiff({
    added: [
      { file: 'src/services/example.ts', line: 12, text: 'export const ok = (x: number) => x + 1;' },
      { file: 'tests/example.test.ts', line: 5, text: 'expect(ok(1)).toBe(2);' },
    ],
    removed: [],
    deleted: [],
  });
  assert.deepEqual(findings, []);
});

test('detects silenced checkers, stubs, skipped tests, and secrets without printing values', () => {
  const secretToken = 'sk-' + 'AbCdEf1234567890GhIjKlMn';
  const findings = scanDiff({
    added: [
      { file: 'src/app.ts', line: 3, text: '// ' + '@ts-' + 'ignore' },
      { file: 'src/app.ts', line: 8, text: 'try { run(); } ' + 'catch (e) {' + '}' },
      { file: 'src/app.ts', line: 12, text: '// ' + 'TO' + 'DO: fix later' },
      { file: 'src/app.ts', line: 15, text: `const k = "${secretToken}";` },
      { file: 'tests/sample.test.ts', line: 7, text: 'it' + '.sk' + 'ip("skipped", () => {});' },
    ],
    removed: [],
    deleted: [],
  });
  assert.deepEqual(
    findings.map((f) => [f.rule, f.where]),
    [
      ['silenced-checker', 'src/app.ts:3'],
      ['unfinished-work', 'src/app.ts:8'],
      ['unfinished-work', 'src/app.ts:12'],
      ['possible-secret', 'src/app.ts:15'],
      ['test-made-easier', 'tests/sample.test.ts:7'],
    ],
  );
  assert.equal(JSON.stringify(findings).includes(secretToken), false);
});

test('detects deleted test files and net-removed assertions while allowing assertion rewrites', () => {
  const deletedAndRemoved = scanDiff({
    added: [],
    removed: [
      { file: 'tests/a.test.ts', oldPath: 'tests/a.test.ts', line: 10, text: 'expect(result).toBe(true);' },
    ],
    deleted: ['tests/b.test.ts'],
  });
  assert.deepEqual(
    deletedAndRemoved.map((f) => f.rule),
    ['test-deleted', 'assertion-removed'],
  );

  const rewritten = scanDiff({
    added: [{ file: 'tests/a.test.ts', line: 10, text: 'assert.equal(result, true);' }],
    removed: [{ file: 'tests/a.test.ts', oldPath: 'tests/a.test.ts', line: 10, text: 'expect(result).toBe(true);' }],
    deleted: [],
  });
  assert.deepEqual(rewritten, []);
});

test('detects weakened CONSTRAINTS.md thresholds and new exception rows', () => {
  const findings = scanDiff({
    added: [
      { file: 'CONSTRAINTS.md', line: 22, text: '| Total automated tests | >= 90 | must not fall |' },
      { file: 'CONSTRAINTS.md', line: 28, text: '| W1 | rule | src/x.ts | temp | @dev | 2026-12-31 |' },
    ],
    removed: [
      { file: 'CONSTRAINTS.md', oldPath: 'CONSTRAINTS.md', line: 22, text: '| Total automated tests | >= 120 | must not fall |' },
    ],
    deleted: [],
  });
  assert.deepEqual(
    findings.map((f) => f.rule),
    ['new-exception', 'threshold-loosened'],
  );
});

test('CLI exits with code 2 when base ref cannot be resolved', () => {
  const result = spawnSync('node', ['scripts/floor-guard.mjs', '--base', 'nonexistent_ref_check_exit2'], {
    cwd: ROOT,
    encoding: 'utf8',
  });
  assert.equal(result.status, 2);
});
