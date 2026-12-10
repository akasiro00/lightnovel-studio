import { beforeEach, describe, expect, it, vi } from 'vitest';
import { newProject } from '../src/storage';

const mockGen = vi.fn();

vi.mock('../src/llm', () => ({
  gen: (...args: unknown[]) => mockGen(...args),
}));

import { deaiPolish } from '../src/services/deai-service';

describe('deaiPolish targeted and full modes', () => {
  beforeEach(() => {
    mockGen.mockReset();
  });

  it('rewrites only targeted red paragraphs and leaves green paragraphs untouched', async () => {
    const project = {
      ...newProject(),
      title: '时钟塔之夜',
      genre: '日常ミステリー',
      characters: [{ ...newProject(), name: '艾琳', role: '女主' as const } as never],
    };
    const text = [
      '「准备好了吗？」',
      '艾琳点点头，一股暖流涌上心头。',
      '台阶尽头只剩 3 盏煤气灯亮着。',
    ].join('\n');

    mockGen.mockResolvedValueOnce('[SEG:1]\n艾琳把围巾拉高半寸，点点头。\n[/SEG]');

    const res = await deaiPolish({
      project,
      text,
      mode: 'targeted',
      knownEntities: [{ name: '艾琳', aliases: ['亚琳'] }],
    });

    expect(mockGen).toHaveBeenCalledTimes(1);
    expect(res.mode).toBe('targeted');
    expect(res.touchedParagraphCount).toBe(1);
    expect(res.totalParagraphCount).toBe(3);
    expect(res.fallbackParagraphIndices).toEqual([]);

    const outLines = res.polished.split('\n');
    expect(outLines[0]).toBe('「准备好了吗？」');
    expect(outLines[1]).toBe('艾琳把围巾拉高半寸，点点头。');
    expect(outLines[2]).toBe('台阶尽头只剩 3 盏煤气灯亮着。');

    expect(res.before.bannedWordHits).toBe(1);
    expect(res.after.bannedWordHits).toBe(0);
    expect(res.fidelity.passed).toBe(true);
    expect(res.fidelity.entityRecall).toBe(1);
    expect(res.fidelity.numberRecall).toBe(1);
  });

  it('supports full chapter mode and flags missing canonical entities in fidelity report', async () => {
    const project = {
      ...newProject(),
      lang: 'ja' as const,
      title: '星降る放課後',
      genre: '日常ミステリー',
    };
    const text = 'レンは7本の鍵を机に並べた。運命の歯車が静かに動き出す。';
    mockGen.mockResolvedValueOnce('男は机を見つめた。鍵はそこに置かれていた。');

    const res = await deaiPolish({
      project,
      text,
      mode: 'full',
      knownEntities: [{ name: 'レン' }],
    });

    expect(res.mode).toBe('full');
    expect(res.fidelity.passed).toBe(false);
    expect(res.fidelity.missingEntities).toContain('レン');
    expect(res.fidelity.missingNumbers).toContain('7');
  });
});
