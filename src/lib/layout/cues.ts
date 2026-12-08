import type { TaggedToken } from './tag.ts';
import type { Cue, Role } from './types.ts';

const MAX_INLINE_QUOTE_WORDS = 8;

const connectorWords: ReadonlySet<string> = new Set([
  'and',
  'but',
  'or',
  'so',
  'yet',
  'because',
  'although',
  'though',
  'while',
  'whereas',
  'unless',
  'until',
  'if',
  'when',
  'whenever',
  'where',
  'wherever',
  'whether',
  'since',
  'after',
  'before',
  'as',
  'than',
  'either'
]);

const transitions: ReadonlySet<string> = new Set([
  'however',
  'therefore',
  'moreover',
  'nevertheless',
  'nonetheless',
  'consequently',
  'furthermore',
  'thus',
  'hence',
  'otherwise'
]);

const multiLetterWord = /\p{L}{2}/u;
const hasLowerLetter = /\p{Ll}/u;
const hasDigit = /\d/;

const dialogueEndPunctuation: ReadonlySet<string> = new Set([
  ',',
  '.',
  '?',
  '!'
]);

const opensBeforeQuote: ReadonlySet<string> = new Set([
  '(',
  '[',
  '{',
  '-',
  '–',
  '—'
]);

export const markAsides = (tokens: readonly TaggedToken[]): Uint8Array => {
  const diff = new Int32Array(tokens.length + 1);
  const stack: number[] = [];
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index]!;
    if (token.kind !== 'punctuation') continue;
    if (token.text === '(') stack.push(index);
    else if (token.text === ')' && stack.length > 0) {
      const start = stack.pop()!;
      diff[start] = diff[start]! + 1;
      diff[index + 1] = diff[index + 1]! - 1;
    }
  }
  const mask = new Uint8Array(tokens.length);
  let depth = 0;
  for (let index = 0; index < tokens.length; index += 1) {
    depth += diff[index]!;
    if (depth > 0) mask[index] = 1;
  }
  return mask;
};

const quoteCloser = (open: string): string | undefined =>
  open === '“' ? '”' : open === '«' ? '»' : open === '"' ? '"' : undefined;

const markInlineQuotes = (
  sentence: readonly TaggedToken[],
  asides: Uint8Array
): Uint8Array => {
  const mask = new Uint8Array(sentence.length);
  let openIndex = -1;
  let expectedCloser: string | undefined;
  let words = 0;

  for (let index = 0; index < sentence.length; index += 1) {
    if (asides[index] === 1) continue;
    const token = sentence[index]!;
    if (token.kind !== 'punctuation') {
      if (openIndex !== -1) words += 1;
      continue;
    }
    if (openIndex !== -1 && token.text === expectedCloser) {
      const beforeClose = sentence[index - 1];
      const endsLikeDialogue =
        beforeClose !== undefined &&
        beforeClose.kind === 'punctuation' &&
        dialogueEndPunctuation.has(beforeClose.text);
      if (!endsLikeDialogue && words >= 1 && words <= MAX_INLINE_QUOTE_WORDS)
        for (let at = openIndex; at <= index; at += 1) mask[at] = 1;
      openIndex = -1;
      expectedCloser = undefined;
      words = 0;
      continue;
    }
    if (openIndex === -1) {
      const closer = quoteCloser(token.text);
      if (closer !== undefined) {
        const prev = sentence[index - 1];
        const canOpen =
          token.text !== '"' ||
          (!token.spaceAfter &&
            (prev === undefined ||
              prev.spaceAfter ||
              (prev.kind === 'punctuation' &&
                opensBeforeQuote.has(prev.text))));
        if (canOpen) {
          openIndex = index;
          expectedCloser = closer;
          words = 0;
        }
      }
    }
  }
  return mask;
};

const isAllCapsSentence = (sentence: readonly TaggedToken[]): boolean => {
  let multiLetterWords = 0;
  for (const token of sentence) {
    if (token.kind !== 'word' || !multiLetterWord.test(token.text)) continue;
    multiLetterWords += 1;
    if (hasLowerLetter.test(token.text)) return false;
  }
  return multiLetterWords >= 3;
};

export const assignCues = (
  sentence: readonly TaggedToken[],
  roles: readonly Role[],
  asides: Uint8Array = markAsides(sentence)
): readonly (Cue | undefined)[] => {
  const quotes = markInlineQuotes(sentence, asides);
  const allCaps = isAllCapsSentence(sentence);
  return sentence.map((token, index): Cue | undefined => {
    const role = roles[index]!;
    if (role === 'negation') return 'negation';
    if (asides[index] === 1) return 'aside';
    if (quotes[index] === 1) return 'quote';
    if (
      (role === 'conjunction' && connectorWords.has(token.lower)) ||
      transitions.has(token.lower)
    )
      return 'connector';
    if (role === 'number')
      return hasDigit.test(token.text) ? 'number' : undefined;
    if (!allCaps && token.acronym && role !== 'punctuation') return 'acronym';
    if (!allCaps && token.proper && role === 'noun') return 'name';
    if (role === 'punctuation') return 'punctuation';
    return undefined;
  });
};
