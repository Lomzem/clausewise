import { analyzeSentence } from './clauses.ts';
import { splitSentences } from './sentences.ts';
import { tagTokens, type TaggedToken } from './tag.ts';
import { normalizeWhitespace, tokenize } from './tokenize.ts';
import type { LayoutOptions, Line, Role, Token } from './types.ts';
import { wrapSpan } from './wrap.ts';

const toToken = (token: TaggedToken, role: Role): Token => ({
  text: token.text,
  role,
  spaceAfter: token.spaceAfter
});

const layoutSentence = (
  sentence: readonly TaggedToken[],
  maxChars: number
): Line[] => {
  const { lines, roles } = analyzeSentence(sentence);
  return lines
    .flatMap(({ start, depth }, index) =>
      wrapSpan(
        sentence,
        roles,
        { depth, start, end: lines[index + 1]?.start ?? sentence.length },
        maxChars
      )
    )
    .map(({ depth, start, end }) => ({
      depth,
      startsSentence: start === 0,
      tokens: sentence
        .slice(start, end)
        .map((token, offset) => toToken(token, roles[start + offset]!))
    }));
};

export const layoutParagraph = (
  text: string,
  { maxChars }: LayoutOptions
): readonly Line[] => {
  const normalized = normalizeWhitespace(text);
  const tokens = tagTokens(normalized, tokenize(normalized));
  return splitSentences(tokens).flatMap((sentence) =>
    layoutSentence(sentence, maxChars)
  );
};
