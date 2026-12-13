import React from 'react';
import type { PublicationMarkup } from '../utils/publication-markup';

export default function PublicationPreview({ parsed, vertical }: { parsed: PublicationMarkup; vertical: boolean }) {
  return <div className="max-w-full overflow-auto whitespace-pre-wrap break-words font-serif leading-loose"
    style={{ writingMode: vertical ? 'vertical-rl' : 'horizontal-tb', height: vertical ? '60vh' : undefined }}>
    {parsed.tokens.map((token, i) => token.kind === 'ruby'
      ? <ruby key={i}>{token.text}<rt>{token.reading}</rt></ruby>
      : token.kind === 'emphasis' ? <span key={i} style={{ textEmphasis: 'filled dot' }}>{token.text}</span> : token.text)}
  </div>;
}
