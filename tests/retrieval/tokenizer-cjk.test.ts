import { describe, expect, it } from 'vitest';
import { makeTokenizer } from '../../src/services/retrieval-service';

describe('CJK tokenizer', () => {
  it('adds Chinese bigrams for short-query and unknown-word recall', () => {
    const tokens = makeTokenizer('zh')('星辉列车驶入雾港');
    expect(tokens).toContain('星辉');
    expect(tokens).toContain('雾港');
  });

  it('segments Japanese words while retaining shared CJK bigrams', () => {
    const tokens = makeTokenizer('ja')('魔法学院で約束した');
    expect(tokens.some(token => token.includes('魔法'))).toBe(true);
    expect(tokens).toContain('学院');
  });
});

