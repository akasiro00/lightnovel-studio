import { describe, expect, it } from 'vitest';
import {
  resolveCenterEditorBarState,
  resolveDefaultAiMode,
} from '../../src/utils/writing-editor-actions';

const baseInput = {
  chapterContent: '',
  aiResult: '',
  aiLoading: false,
  hasAiCandidate: false,
  deaiBaseText: '',
  deaiResult: '',
  deaiLoading: false,
  hasDeaiCandidate: false,
  isCurrentChapterResult: true,
  hasSelection: false,
};

describe('resolveCenterEditorBarState', () => {
  it('hides action bar when chapter has no prose and no active AI/deai state', () => {
    const state = resolveCenterEditorBarState(baseInput);
    expect(state.mode).toBe('hidden');
    expect(state.showBar).toBe(false);
    expect(state.showDeaiButton).toBe(false);
    expect(state.showAcceptButton).toBe(false);
    expect(state.showRewriteButton).toBe(false);
  });

  it('shows prose mode with deai action once chapter has saved prose', () => {
    const state = resolveCenterEditorBarState({
      ...baseInput,
      chapterContent: '　夜风拂过校舍走廊。',
    });
    expect(state.mode).toBe('prose');
    expect(state.showBar).toBe(true);
    expect(state.showDeaiButton).toBe(true);
    expect(state.showRewriteButton).toBe(false);
    expect(state.showAcceptButton).toBe(false);
  });

  it('shows AI mode with deai, rewrite, accept, copy and discard actions when AI candidate is ready even on blank chapter', () => {
    const loading = resolveCenterEditorBarState({
      ...baseInput,
      aiLoading: true,
      aiResult: '　第一句流式正文……',
    });
    expect(loading.mode).toBe('ai');
    expect(loading.showBar).toBe(true);
    expect(loading.showAcceptButton).toBe(false);
    expect(loading.showDeaiButton).toBe(false);
    expect(loading.showRewriteButton).toBe(false);

    const ready = resolveCenterEditorBarState({
      ...baseInput,
      aiLoading: false,
      aiResult: '　完整的待接受正文。',
      hasAiCandidate: true,
    });
    expect(ready.mode).toBe('ai');
    expect(ready.showBar).toBe(true);
    expect(ready.showDeaiButton).toBe(true);
    expect(ready.showRewriteButton).toBe(true);
    expect(ready.showAcceptButton).toBe(true);
    expect(ready.showCopyButton).toBe(true);
    expect(ready.showDiscardButton).toBe(true);
  });

  it('switches to deai mode with accept-deai, rewrite and fallback-original buttons', () => {
    const state = resolveCenterEditorBarState({
      ...baseInput,
      aiResult: '原生成稿',
      hasAiCandidate: true,
      deaiBaseText: '原生成稿',
      deaiResult: '去 AI 味后稿件',
      hasDeaiCandidate: true,
    });
    expect(state.mode).toBe('deai');
    expect(state.showBar).toBe(true);
    expect(state.showAcceptButton).toBe(true);
    expect(state.showAcceptOriginalButton).toBe(true);
    expect(state.showRewriteButton).toBe(true);
    expect(state.showCopyButton).toBe(true);
    expect(state.showDiscardButton).toBe(true);
  });

  it('exposes aiError without showing accept or deai actions on blank chapter', () => {
    const state = resolveCenterEditorBarState({
      ...baseInput,
      aiResult: '错误：请求超时',
    });
    expect(state.mode).toBe('hidden');
    expect(state.showBar).toBe(false);
    expect(state.aiError).toBe('错误：请求超时');
  });

  it('ignores AI/deai state belonging to another chapter', () => {
    const state = resolveCenterEditorBarState({
      ...baseInput,
      chapterContent: '',
      aiResult: '上一章生成结果',
      hasAiCandidate: true,
      isCurrentChapterResult: false,
    });
    expect(state.mode).toBe('hidden');
    expect(state.showBar).toBe(false);
    expect(state.showAcceptButton).toBe(false);
  });
});

describe('resolveDefaultAiMode', () => {
  it('defaults to section when chapter has planned scenes or in bunko mode, and continue only for web without scenes', () => {
    expect(resolveDefaultAiMode({ scenes: [{ id: 's1' }] }, 'bunko')).toBe('section');
    expect(resolveDefaultAiMode({ scenes: [{ id: 's1' }] }, 'web')).toBe('section');
    expect(resolveDefaultAiMode({ scenes: [] }, 'bunko')).toBe('section');
    expect(resolveDefaultAiMode({ scenes: [] }, 'web')).toBe('continue');
    expect(resolveDefaultAiMode(null, 'web')).toBe('continue');
  });
});
