import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const source = readFileSync(new URL('../docs/bilingual-blind-evaluation.md', import.meta.url), 'utf8');
export const cases = [...source.matchAll(/^\| ([ZJT]\d\d) \| (.+?) \| (.+?) \|\s*$/gm)]
  .map(([, id, input, check]) => ({ id, input, check }));
export const dimensions = ['语序与自然度', '主语与指代', '敬语与距离', '人物身份与声线', '叙事节奏', '事实与因果'];

export function compare(rows) {
  const scores = new Map(rows.map(row => [row.id, row]));
  if (scores.size !== rows.length || rows.length !== cases.length) throw new Error('必须提交全部样本且不重复');
  const valid = values => Array.isArray(values) && values.length === dimensions.length && values.every(n => Number.isInteger(n) && n >= 1 && n <= 5);
  return ['Z', 'J', 'T'].map(group => {
    const items = cases.filter(c => c.id.startsWith(group)).map(c => {
      const r = scores.get(c.id);
      if (!r || !valid(r.A) || !valid(r.B) || !['A', 'B'].includes(r.newSide) || !['A', 'B', 'tie'].includes(r.prefer)
        || typeof r.newCriticalError !== 'boolean') throw new Error(`无效或缺失评分：${c.id}`);
      return r;
    });
    const wins = items.filter(r => r.prefer === r.newSide).length;
    const ties = items.filter(r => r.prefer === 'tie').length;
    const blocked = items.filter(r => r.newCriticalError).map(r => r.id);
    const delta = Object.fromEntries(dimensions.map((d, i) => [d, items.reduce((acc, r) => acc + (r.newSide === 'A' ? 1 : -1) * (r.A[i] - r.B[i]), 0) / items.length]));
    return { group, wins, ties, losses: items.length - wins - ties, blocked, delta, pass: wins >= 7 && blocked.length === 0 };
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const file = process.argv[2];
  const result = file ? compare(JSON.parse(readFileSync(file, 'utf8'))) : cases.map(({ id, input }) => ({ id, input }));
  console.log(JSON.stringify(result, null, 2));
  if (file && result.some(r => !r.pass)) process.exitCode = 1;
}
