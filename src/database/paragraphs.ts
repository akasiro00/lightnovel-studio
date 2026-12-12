import type { DerivedParagraph } from '../v2-types';

// Memory anchors number non-empty runs, but offsets always refer to the unmodified UTF-16 source.
export function splitParagraphs(content: string): DerivedParagraph[] {
  const paragraphs: DerivedParagraph[] = [];
  for (const match of content.matchAll(/[^\r\n]+/g)) {
    const start = match.index ?? 0;
    const text = match[0];
    paragraphs.push({ index: paragraphs.length, start, end: start + text.length, text });
  }
  return paragraphs;
}
