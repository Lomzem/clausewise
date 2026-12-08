import { analyzeSentence } from './clauses.ts';
import { assignCues, markAsides } from './cues.ts';
import { splitSentences } from './sentences.ts';
import { tagSentences, type TaggedToken } from './tag.ts';
import { normalizeWhitespace, tokenize } from './tokenize.ts';
import {
  lineWidth,
  type Cue,
  type LayoutOptions,
  type Line,
  type Role,
  type Token
} from './types.ts';
import { wrapSpan } from './wrap.ts';

const toToken = (token: TaggedToken, role: Role, cue: Cue | undefined): Token =>
  cue === undefined
    ? { text: token.text, role, spaceAfter: token.spaceAfter }
    : { text: token.text, role, cue, spaceAfter: token.spaceAfter };

const layoutSentence = (
  sentence: readonly TaggedToken[],
  options: LayoutOptions,
  asides: Uint8Array
): Line[] => {
  const { lines, roles } = analyzeSentence(sentence);
  const cues = assignCues(sentence, roles, asides);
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
        .map((token, offset) =>
          toToken(token, roles[start + offset]!, cues[start + offset])
        )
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
  return paragraphs.map((sentences) => {
    const paragraphTagged = tagged.slice(next, next + sentences.length);
    next += sentences.length;
    const paragraphAsides = markAsides(
      paragraphTagged.length === 1
        ? paragraphTagged[0]!
        : paragraphTagged.flat()
    );
    let offset = 0;
    return paragraphTagged.flatMap((sentence) => {
      const sentenceAsides = paragraphAsides.subarray(
        offset,
        offset + sentence.length
      );
      offset += sentence.length;
      return layoutSentence(sentence, options, sentenceAsides);
    });
  });
};

export const layoutParagraph = (
  text: string,
  options: LayoutOptions
): readonly Line[] => layoutParagraphs([text], options)[0]!;
