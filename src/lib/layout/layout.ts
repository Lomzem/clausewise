import { analyzeSentence } from './clauses.ts';
import { splitSentences } from './sentences.ts';
import { tagSentences, type TaggedToken } from './tag.ts';
import { normalizeWhitespace, tokenize } from './tokenize.ts';
import {
  lineWidth,
  type LayoutOptions,
  type Line,
  type Role,
  type Token
} from './types.ts';
import { wrapSpan } from './wrap.ts';

const toToken = (token: TaggedToken, role: Role): Token => ({
  text: token.text,
  role,
  spaceAfter: token.spaceAfter
});

const layoutSentence = (
  sentence: readonly TaggedToken[],
  options: LayoutOptions
): Line[] => {
  const { lines, roles } = analyzeSentence(sentence);
  return lines.flatMap(({ start: clauseStart, depth }, index) =>
    wrapSpan(
      sentence,
      roles,
      {
        depth,
        start: clauseStart,
        end: lines[index + 1]?.start ?? sentence.length
      },
      (depth) => lineWidth(options, depth)
    ).map(({ depth, start, end }) => ({
      depth,
      startsSentence: start === 0,
      continues: start !== clauseStart,
      tokens: sentence
        .slice(start, end)
        .map((token, offset) => toToken(token, roles[start + offset]!))
    }))
  );
};

export const layoutParagraphs = (
  texts: readonly string[],
  options: LayoutOptions
): readonly (readonly Line[])[] => {
  const paragraphs = texts.map((text) =>
    splitSentences(tokenize(normalizeWhitespace(text)))
  );
  const tagged = tagSentences(paragraphs.flat());
  let next = 0;
  return paragraphs.map((sentences) =>
    sentences.flatMap(() => layoutSentence(tagged[next++]!, options))
  );
};

export const layoutParagraph = (
  text: string,
  options: LayoutOptions
): readonly Line[] => layoutParagraphs([text], options)[0]!;
