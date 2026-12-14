export function resizeWritingEditor(
  textarea: HTMLTextAreaElement,
  scrollContainer: HTMLElement | null,
  compact: boolean,
): void {
  const containerScrollTop = scrollContainer?.scrollTop ?? 0;
  const textareaScrollTop = textarea.scrollTop;
  // Measuring at auto height can clamp both scroll positions before the next paint.
  textarea.style.height = 'auto';
  textarea.style.height = compact
    ? `${Math.min(420, Math.max(140, textarea.scrollHeight))}px`
    : `${Math.max(460, textarea.scrollHeight + 24)}px`;
  textarea.scrollTop = textareaScrollTop;
  if (scrollContainer) scrollContainer.scrollTop = containerScrollTop;
}
