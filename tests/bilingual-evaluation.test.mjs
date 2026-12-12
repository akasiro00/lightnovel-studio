import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cases, compare } from '../scripts/bilingual-evaluation.mjs';

test('blind comparison accounts for shuffled sides, ties and critical errors', () => {
  assert.equal(new Set(cases.map(c => c.id)).size, 30);
  const rows = cases.map(({ id }, i) => ({ id, A: [3,3,3,3,3,3], B: [4,4,4,4,4,4], newSide: i % 2 ? 'A' : 'B', prefer: i % 2 ? 'A' : 'B', newCriticalError: false }));
  rows[0].prefer = 'tie';
  rows[10].newCriticalError = true;
  const [z,j,t] = compare(rows);
  assert.deepEqual([z.wins,z.ties,z.pass,j.pass,t.pass], [9,1,true,false,true]);
  assert.equal(t.delta['叙事节奏'], 0);
  assert.throws(() => compare(rows.slice(1)), /全部样本/);
});
