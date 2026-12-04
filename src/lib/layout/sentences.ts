import {
  abbreviations,
  closingPunctuation,
  nonTerminalAbbreviations,
  openingQuotes,
  sentenceEnders
} from './lexicon.ts';
import type { RawToken } from './tokenize.ts';

const endsSentenceWord = (token: RawToken): boolean =>
  token.kind === 'word' &&
  token.text.endsWith('.') &&
  !nonTerminalAbbreviations.has(token.text.toLowerCase()) &&
  !/^\p{L}\.$/u.test(token.text);

const abbreviationBeforeNumber = (
  tokens: readonly RawToken[],
  at: number
): boolean =>
  tokens[at]!.kind === 'word' &&
  abbreviations.has(tokens[at]!.text.slice(0, -1).toLowerCase()) &&
  tokens[at + 1]?.kind === 'number';

const periodBeforeWord = (tokens: readonly RawToken[], at: number): boolean =>
  tokens[at]!.text.endsWith('.') &&
  !tokens[at]!.spaceAfter &&
  tokens[at + 1] !== undefined &&
  tokens[at + 1]!.kind !== 'punctuation';

const startsLikeSentence = (
  tokens: readonly RawToken[],
  at: number
): boolean => {
  let index = at;
  while (tokens[index] && openingQuotes.has(tokens[index]!.text)) index += 1;
  const first = tokens[index]?.text ?? '';
  return /^[\p{Lu}\p{N}]/u.test(first) || index >= tokens.length;
};

const ambiguousEnd = (tokens: readonly RawToken[], end: number): boolean =>
  tokens[end]!.kind === 'word' ||
  tokens[end]!.text !== '.' ||
  closingPunctuation.has(tokens[end + 1]?.text ?? '');

export const splitSentences = <T extends RawToken>(
  tokens: readonly T[]
): T[][] => {
  const sentences: T[][] = [];
  let start = 0;
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index]!;
    const ends =
      (token.kind === 'punctuation' && sentenceEnders.has(token.text)) ||
      endsSentenceWord(token);
    if (
      !ends ||
      periodBeforeWord(tokens, index) ||
      abbreviationBeforeNumber(tokens, index)
    )
      continue;
    let last = index;
    while (
      tokens[last + 1] &&
      !tokens[last]!.spaceAfter &&
      closingPunctuation.has(tokens[last + 1]!.text)
    ) {
      last += 1;
    }
    if (
      last + 1 < tokens.length &&
      ambiguousEnd(tokens, index) &&
      !startsLikeSentence(tokens, last + 1)
    ) {
      index = last;
      continue;
    }
    sentences.push(tokens.slice(start, last + 1));
    start = last + 1;
    index = last;
  }
  if (start < tokens.length) sentences.push(tokens.slice(start));
  return sentences;
};
