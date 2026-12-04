import { splitSentences } from './sentences.ts';
import { normalizeWhitespace, tokenize } from './tokenize.ts';
import type { LayoutOptions, Line, Token } from './types.ts';

export const layoutParagraph = (
  text: string,
  options: LayoutOptions
): readonly Line[] => {
  void options;
  const tokens = tokenize(normalizeWhitespace(text));
  return splitSentences(tokens).map((sentence): Line => ({
    depth: 0,
    startsSentence: true,
    tokens: sentence.map((raw): Token => ({
      text: raw.text,
      role:
        raw.kind === 'punctuation'
          ? 'punctuation'
          : raw.kind === 'number'
            ? 'number'
            : 'other',
      spaceAfter: raw.spaceAfter
    }))
  }));
};
