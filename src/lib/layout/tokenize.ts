import { abbreviations, numberAbbreviations } from './lexicon.ts';

export type TokenKind = 'word' | 'number' | 'url' | 'punctuation';

export type RawToken = {
  readonly text: string;
  readonly kind: TokenKind;
  readonly start: number;
  spaceAfter: boolean;
};

const patterns: readonly (readonly [TokenKind, RegExp])[] = [
  ['url', /(?:https?:\/\/|www\.)\S*[^\s.,;:!?)\]"'’”]/uy],
  ['word', /(?:\p{L}\.){2,}/uy],
  [
    'number',
    /[$€£¥]?\p{N}+(?:[.,:/]\p{N}+)*(?:%|st|nd|rd|th|s)?(?![\p{L}\p{N}])/uy
  ],
  ['word', /[\p{L}\p{M}\p{N}]+(?:['’-][\p{L}\p{M}\p{N}]+)*/uy],
  ['punctuation', /\.{3}|--+|\S/uy]
];

const negativeClitic = /^(.+)(n['’]t)$/iu;

export const normalizeWhitespace = (text: string): string =>
  text.trim().replace(/\s+/gu, ' ');

const matchAt = (text: string, at: number): readonly [TokenKind, string] => {
  for (const [kind, pattern] of patterns) {
    pattern.lastIndex = at;
    const match = pattern.exec(text);
    if (match) return [kind, match[0]];
  }
  throw new Error(`no token pattern matches at ${at}`);
};

const periodThenNumber = /\. ?\p{N}/uy;

const numberFollows = (text: string, at: number): boolean => {
  periodThenNumber.lastIndex = at;
  return periodThenNumber.test(text);
};

const isAbbreviation = (word: string, text: string, end: number): boolean =>
  abbreviations.has(word.toLowerCase()) ||
  (numberAbbreviations.has(word.toLowerCase()) && numberFollows(text, end)) ||
  (/^\p{Lu}$/u.test(word) && word !== 'I' && word !== 'A');

export const tokenize = (normalized: string): RawToken[] => {
  const tokens: RawToken[] = [];
  let at = 0;
  while (at < normalized.length) {
    if (normalized[at] === ' ') {
      const previous = tokens.at(-1);
      if (previous) previous.spaceAfter = true;
      at += 1;
      continue;
    }
    const [kind, matched] = matchAt(normalized, at);
    const text =
      kind === 'word' &&
      normalized[at + matched.length] === '.' &&
      isAbbreviation(matched, normalized, at + matched.length)
        ? `${matched}.`
        : matched;
    const clitic = kind === 'word' ? negativeClitic.exec(text) : null;
    if (clitic?.[1] && clitic[2]) {
      tokens.push({ text: clitic[1], kind, start: at, spaceAfter: false });
      tokens.push({
        text: clitic[2],
        kind,
        start: at + clitic[1].length,
        spaceAfter: false
      });
    } else {
      tokens.push({ text, kind, start: at, spaceAfter: false });
    }
    at += text.length;
  }
  return tokens;
};
