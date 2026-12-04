import { analyzeSentence } from './clauses.ts';
import { splitSentences } from './sentences.ts';
import { tagTokens, type TaggedToken } from './tag.ts';
import { normalizeWhitespace, tokenize } from './tokenize.ts';
import type { LayoutOptions, Line, Role, Token } from './types.ts';

const toToken = (token: TaggedToken, role: Role): Token => ({
  text: token.text,
  role,
  spaceAfter: token.spaceAfter
});

const layoutSentence = (sentence: readonly TaggedToken[]): Line[] => {
  const { lines, roles } = analyzeSentence(sentence);
  return lines.map(({ start, depth }, index) => ({
    depth,
    startsSentence: index === 0,
    tokens: sentence
      .slice(start, lines[index + 1]?.start ?? sentence.length)
      .map((token, offset) => toToken(token, roles[start + offset]!))
  }));
};

export const layoutParagraph = (
  text: string,
  options: LayoutOptions
): readonly Line[] => {
  void options;
  const normalized = normalizeWhitespace(text);
  const tokens = tagTokens(normalized, tokenize(normalized));
  return splitSentences(tokens).flatMap(layoutSentence);
};
