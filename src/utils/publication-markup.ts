export type PublicationToken = { kind: 'text' | 'emphasis'; text: string } | { kind: 'ruby'; text: string; reading: string };
export type PublicationMarkup = ReturnType<typeof parsePublicationMarkup>;

/** Only explicit, single-line full-width Ruby and emphasis. Offsets use source UTF-16 units. */
export function parsePublicationMarkup(source: string) {
  const tokens: PublicationToken[] = [];
  const errors: { offset: number; line: number; column: number }[] = [];
  const pattern = /｜([^｜《》\r\n]+)《([^｜《》\r\n]+)》|《《([^｜《》\r\n]+)》》|｜|《《|\r\n?|\n/gu;
  let start = 0, line = 1, column = 1, cursor = 0;
  for (const match of source.matchAll(pattern)) {
    const offset = match.index!;
    const [raw, base, reading, emphasis] = match;
    if (base || emphasis) {
      if (offset > start) tokens.push({ kind: 'text', text: source.slice(start, offset) });
      tokens.push(base ? { kind: 'ruby', text: base, reading } : { kind: 'emphasis', text: emphasis });
      start = offset + raw.length;
    } else if (raw === '｜' || raw === '《《') {
      column += Array.from(source.slice(cursor, offset)).length;
      cursor = offset;
      errors.push({ offset, line, column });
    } else {
      line++;
      column = 1;
      cursor = offset + raw.length;
    }
  }
  if (start < source.length) tokens.push({ kind: 'text', text: source.slice(start) });
  return { tokens, errors, plain: tokens.map(token => token.text).join('') };
}
