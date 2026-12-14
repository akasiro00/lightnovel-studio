import { describe, expect, it, vi } from 'vitest';
import { resizeWritingEditor } from '../../src/utils/writing-editor-layout';

function editorFixture({ contentHeight = 3600, compact = false } = {}) {
  let height = compact ? 420 : contentHeight + 24;
  let outerScroll = 0;
  let innerScroll = 0;
  const viewportHeight = 600;
  const otherContentHeight = 200;
  const maxOuterScroll = () => Math.max(0, height + otherContentHeight - viewportHeight);
  const scrollContainer = {
    get scrollTop() { return outerScroll; },
    set scrollTop(value: number) { outerScroll = Math.max(0, Math.min(value, maxOuterScroll())); },
  };
  const focus = vi.fn();
  const textarea = {
    style: { height: `${height}px` },
    selectionStart: 1800,
    selectionEnd: 1800,
    focus,
    get scrollTop() { return innerScroll; },
    set scrollTop(value: number) { innerScroll = Math.max(0, Math.min(value, contentHeight - height)); },
    get scrollHeight() { return contentHeight; },
  };
  Object.defineProperty(textarea.style, 'height', {
    get: () => `${height}px`,
    set: (value: string) => {
      height = value === 'auto' ? (compact ? 140 : 460) : Number.parseFloat(value);
      // Layout clamps scroll offsets when the textarea temporarily collapses.
      scrollContainer.scrollTop = outerScroll;
      textarea.scrollTop = innerScroll;
    },
  });
  return {
    textarea,
    scrollContainer,
    focus,
    resize: () => resizeWritingEditor(
      textarea as unknown as HTMLTextAreaElement,
      scrollContainer as HTMLElement,
      compact,
    ),
    setContentHeight: (next: number) => { contentHeight = next; },
  };
}

describe('writing editor layout', () => {
  it('keeps the manuscript viewport and caret while resizing after each keystroke', () => {
    const { textarea, scrollContainer, resize, focus } = editorFixture();
    scrollContainer.scrollTop = 1800;
    for (let i = 0; i < 3; i += 1) {
      resize();
      expect(scrollContainer.scrollTop).toBe(1800);
      expect(textarea.style.height).toBe('3624px');
      expect(textarea.selectionStart).toBe(1800);
      expect(textarea.selectionEnd).toBe(1800);
    }
    expect(focus).not.toHaveBeenCalled();
  });

  it('grows for added lines without jumping away from the current paragraph', () => {
    const fixture = editorFixture();
    fixture.scrollContainer.scrollTop = 1800;
    fixture.setContentHeight(4000);
    fixture.resize();
    expect(fixture.textarea.style.height).toBe('4024px');
    expect(fixture.scrollContainer.scrollTop).toBe(1800);
  });

  it('shrinks after deletion and lets the viewport clamp to the new document end', () => {
    const fixture = editorFixture();
    fixture.scrollContainer.scrollTop = 3000;
    fixture.setContentHeight(1000);
    fixture.resize();
    expect(fixture.textarea.style.height).toBe('1024px');
    expect(fixture.scrollContainer.scrollTop).toBe(624);
  });

  it('keeps compact AI preview mode bounded and retains the textarea scroll position', () => {
    const fixture = editorFixture({ compact: true });
    fixture.textarea.scrollTop = 900;
    fixture.resize();
    expect(fixture.textarea.style.height).toBe('420px');
    expect(fixture.textarea.scrollTop).toBe(900);
    expect(fixture.focus).not.toHaveBeenCalled();
  });

  it('can resize before the outer scroll container is attached', () => {
    const { textarea } = editorFixture();
    resizeWritingEditor(textarea as unknown as HTMLTextAreaElement, null, false);
    expect(textarea.style.height).toBe('3624px');
  });

  it.each([
    { compact: false, expected: '460px' },
    { compact: true, expected: '140px' },
  ])('keeps the minimum height for a short manuscript ($compact)', ({ compact, expected }) => {
    const fixture = editorFixture({ contentHeight: 50, compact });
    fixture.resize();
    expect(fixture.textarea.style.height).toBe(expected);
    expect(fixture.scrollContainer.scrollTop).toBe(0);
  });
});
