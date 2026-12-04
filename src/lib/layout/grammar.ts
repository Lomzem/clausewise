import { auxiliaries, dashes, openingQuotes } from './lexicon.ts';
import type { TaggedToken } from './tag.ts';

export type Tokens = readonly TaggedToken[];

export const isDash = (tokens: Tokens, index: number): boolean => {
  const token = tokens[index];
  if (!token || token.kind !== 'punctuation') return false;
  if (dashes.has(token.text) || /^-{2,}$/u.test(token.text)) return true;
  return (
    token.text === '–' &&
    token.spaceAfter &&
    tokens[index - 1]?.spaceAfter === true
  );
};

export const isOpeningPunctuation = (
  tokens: Tokens,
  index: number
): boolean => {
  const token = tokens[index];
  return (
    token !== undefined &&
    token.kind === 'punctuation' &&
    openingQuotes.has(token.text) &&
    !token.spaceAfter &&
    (index === 0 ||
      tokens[index - 1]!.spaceAfter ||
      isOpeningPunctuation(tokens, index - 1))
  );
};

const continuesVerbGroup = (token: TaggedToken | undefined): boolean =>
  token !== undefined &&
  (auxiliaries.has(token.lower) ||
    token.lower === 'to' ||
    token.role === 'adverb' ||
    token.role === 'negation' ||
    token.gerund);

export const startsVerbGroup = (tokens: Tokens, index: number): boolean =>
  tokens[index]?.role === 'verb' && !continuesVerbGroup(tokens[index - 1]);

const nounPhraseModifiers = new Set(['determiner', 'adjective', 'number']);
const nounPhraseHeads = new Set(['noun', 'pronoun']);

export const skipOpeningPunctuation = (
  tokens: Tokens,
  index: number
): number => {
  let at = index;
  while (isOpeningPunctuation(tokens, at)) at += 1;
  return at;
};

export const subjectEnd = (
  tokens: Tokens,
  index: number
): number | undefined => {
  let at = skipOpeningPunctuation(tokens, index);
  while (tokens[at] && nounPhraseModifiers.has(tokens[at]!.role)) at += 1;
  const headStart = at;
  while (tokens[at] && nounPhraseHeads.has(tokens[at]!.role)) at += 1;
  return at > headStart ? at : undefined;
};

export const relativePronouns: ReadonlySet<string> = new Set([
  'who',
  'whom',
  'whose',
  'which',
  'that'
]);

export const startsClause = (tokens: Tokens, index: number): boolean => {
  let at = subjectEnd(tokens, index);
  if (at === undefined) return false;
  while (tokens[at]?.role === 'adverb' || tokens[at]?.role === 'negation')
    at += 1;
  const next = tokens[at];
  return (
    next !== undefined &&
    (next.role === 'verb' || relativePronouns.has(next.lower))
  );
};
