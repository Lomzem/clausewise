import { splitSentences } from './sentences.ts';
import { tagTokens } from './tag.ts';
import { normalizeWhitespace, tokenize } from './tokenize.ts';
import type { LayoutOptions, Line, Token } from './types.ts';

export const layoutParagraph = (
  text: string,
  options: LayoutOptions
): readonly Line[] => {
  void options;
  const normalized = normalizeWhitespace(text);
  const tokens = tagTokens(normalized, tokenize(normalized));
  return splitSentences(tokens).map((sentence): Line => ({
    depth: 0,
    startsSentence: true,
    tokens: sentence.map((raw): Token => ({
      text: raw.text,
      role: raw.role,
      spaceAfter: raw.spaceAfter
    }))
  }));
};
