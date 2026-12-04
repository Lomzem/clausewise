import nlp from 'compromise/two';
import {
  indefinitePronouns,
  negations,
  possessiveDeterminers,
  timeAdverbs
} from './lexicon.ts';
import type { RawToken } from './tokenize.ts';
import type { Role } from './types.ts';

export type TaggedToken = RawToken & {
  readonly lower: string;
  readonly role: Role;
  readonly gerund: boolean;
};

const skip = (): void => undefined;
nlp.plugin({
  compute: {
    alias: skip,
    freeze: skip,
    id: skip,
    machine: skip,
    typeahead: skip
  }
});

const tagRoles: readonly (readonly [string, Role])[] = [
  ['Negative', 'negation'],
  ['Value', 'number'],
  ['Particle', 'adverb'],
  ['Pronoun', 'pronoun'],
  ['Possessive', 'determiner'],
  ['Determiner', 'determiner'],
  ['Preposition', 'preposition'],
  ['Conjunction', 'conjunction'],
  ['Verb', 'verb'],
  ['Adjective', 'adjective'],
  ['Adverb', 'adverb'],
  ['Noun', 'noun'],
  ['QuestionWord', 'pronoun']
];

type Term = {
  readonly start: number;
  readonly end: number;
  readonly tags: ReadonlySet<string>;
};

const termsOf = (normalized: string): Term[] => {
  const doc = nlp(normalized);
  doc.compute('offset');
  return doc.document.flat().map((term) => {
    const { offset } = term as typeof term & {
      readonly offset: { readonly start: number; readonly length: number };
    };
    return {
      start: offset.start,
      end: offset.start + Math.max(offset.length, 1),
      tags: term.tags ?? new Set<string>()
    };
  });
};

const roleFromTags = (tags: ReadonlySet<string>): Role =>
  tagRoles.find(([tag]) => tags.has(tag))?.[1] ?? 'other';

const lexicalRole = (lower: string): Role | undefined =>
  negations.has(lower)
    ? 'negation'
    : possessiveDeterminers.has(lower) && lower !== 'her'
      ? 'determiner'
      : indefinitePronouns.has(lower)
        ? 'pronoun'
        : timeAdverbs.has(lower)
          ? 'adverb'
          : undefined;

const possessiveHer = (
  tokens: readonly TaggedToken[],
  index: number
): boolean =>
  tokens[index]!.lower === 'her' &&
  (tokens[index + 1]?.role === 'noun' ||
    tokens[index + 1]?.role === 'adjective');

export const tagTokens = (
  normalized: string,
  tokens: readonly RawToken[]
): TaggedToken[] => {
  const terms = termsOf(normalized);
  let cursor = 0;
  const tagged = tokens.map((token): TaggedToken => {
    const lower = token.text.toLowerCase();
    if (token.kind === 'punctuation')
      return { ...token, lower, role: 'punctuation', gerund: false };
    if (token.kind === 'number')
      return { ...token, lower, role: 'number', gerund: false };
    while (terms[cursor] && terms[cursor]!.end <= token.start) cursor += 1;
    const term = terms[cursor];
    const tags =
      term && term.start <= token.start ? term.tags : new Set<string>();
    const role =
      lexicalRole(lower) ??
      (token.kind === 'url' ? 'noun' : roleFromTags(tags));
    return { ...token, lower, role, gerund: tags.has('Gerund') };
  });
  return tagged.map((token, index) =>
    possessiveHer(tagged, index) ? { ...token, role: 'determiner' } : token
  );
};
