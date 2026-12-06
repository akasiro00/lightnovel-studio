import type { DerivedParagraph } from '../v2-types';

export function splitParagraphs(content: string): DerivedParagraph[] {
  const paragraphs: DerivedParagraph[] = [];
  let start = 0;
  let index = 0;
  for (let cursor = 0; cursor <= content.length; cursor += 1) {
    if (cursor !== content.length && content[cursor] !== '\n') continue;
    const end = cursor > start && content[cursor - 1] === '\r' ? cursor - 1 : cursor;
    paragraphs.push({ index, start, end, text: content.slice(start, end) });
    index += 1;
    start = cursor + 1;
  }
  return paragraphs;
}
