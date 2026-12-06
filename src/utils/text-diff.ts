export interface CompactDiffResult {
  prefix: string;
  removed: string;
  added: string;
  suffix: string;
}

export interface ParagraphDiffEntry {
  kind: 'equal' | 'removed' | 'added';
  text: string;
}

export function computeCompactDiff(left: string, right: string, contextChars = 120): CompactDiffResult {
  let start = 0;
  while (start < left.length && start < right.length && left[start] === right[start]) start++;
  let end = 0;
  while (
    end < left.length - start
    && end < right.length - start
    && left[left.length - 1 - end] === right[right.length - 1 - end]
  ) {
    end++;
  }
  return {
    prefix: left.slice(Math.max(0, start - contextChars), start),
    removed: left.slice(start, left.length - end),
    added: right.slice(start, right.length - end),
    suffix: left.slice(left.length - end, Math.min(left.length, left.length - end + contextChars)),
  };
}

export function computeParagraphDiff(before: string, after: string): ParagraphDiffEntry[] {
  const beforeLines = before === '' ? [] : before.split(/\r?\n/);
  const afterLines = after === '' ? [] : after.split(/\r?\n/);
  const m = beforeLines.length;
  const n = afterLines.length;
  if (m === 0 && n === 0) return [];

  let prefix = 0;
  while (prefix < m && prefix < n && beforeLines[prefix] === afterLines[prefix]) prefix++;

  let suffix = 0;
  while (
    suffix < m - prefix
    && suffix < n - prefix
    && beforeLines[m - 1 - suffix] === afterLines[n - 1 - suffix]
  ) {
    suffix++;
  }

  const out: ParagraphDiffEntry[] = [];
  for (let i = 0; i < prefix; i++) out.push({ kind: 'equal', text: beforeLines[i] });

  const midBefore = beforeLines.slice(prefix, m - suffix);
  const midAfter = afterLines.slice(prefix, n - suffix);
  const bLen = midBefore.length;
  const aLen = midAfter.length;

  if (bLen * aLen > 40000) {
    for (const line of midBefore) out.push({ kind: 'removed', text: line });
    for (const line of midAfter) out.push({ kind: 'added', text: line });
  } else if (bLen > 0 || aLen > 0) {
    const stride = aLen + 1;
    const dp = new Int32Array((bLen + 1) * stride);
    for (let i = bLen - 1; i >= 0; i--) {
      for (let j = aLen - 1; j >= 0; j--) {
        dp[i * stride + j] = midBefore[i] === midAfter[j]
          ? dp[(i + 1) * stride + (j + 1)] + 1
          : Math.max(dp[(i + 1) * stride + j], dp[i * stride + (j + 1)]);
      }
    }
    let i = 0;
    let j = 0;
    while (i < bLen && j < aLen) {
      if (midBefore[i] === midAfter[j]) {
        out.push({ kind: 'equal', text: midBefore[i] });
        i++;
        j++;
      } else if (dp[(i + 1) * stride + j] >= dp[i * stride + (j + 1)]) {
        out.push({ kind: 'removed', text: midBefore[i++] });
      } else {
        out.push({ kind: 'added', text: midAfter[j++] });
      }
    }
    while (i < bLen) out.push({ kind: 'removed', text: midBefore[i++] });
    while (j < aLen) out.push({ kind: 'added', text: midAfter[j++] });
  }

  for (let i = m - suffix; i < m; i++) out.push({ kind: 'equal', text: beforeLines[i] });
  return out;
}

export function applySelectionReplacement(
  content: string,
  start: number,
  end: number,
  expectedSelection: string,
  replacement: string,
): string {
  if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end <= start || end > content.length) {
    throw new Error('选区位置无效，请重新选择需要改写的文本。');
  }
  if (!expectedSelection.trim()) {
    throw new Error('请先选中需要改写的正文片段。');
  }
  if (content.slice(start, end) !== expectedSelection) {
    throw new Error('选区对应的正文已发生变化，请重新选中后再改写。');
  }
  if (typeof replacement !== 'string' || !replacement.trim()) {
    throw new Error('改写结果为空，已保留原文。');
  }
  return content.slice(0, start) + replacement + content.slice(end);
}
