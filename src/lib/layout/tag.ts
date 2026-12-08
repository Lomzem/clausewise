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
  readonly proper: boolean;
  readonly acronym: boolean;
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

type InputTerm = {
  text: string;
  readonly pre: string;
  post: string;
  readonly tags: Set<string>;
};

type TaggedTerm = { readonly text: string; readonly tags?: Set<string> };

const hooksRunByTokenize: ReadonlySet<string> = new Set([
  'alias',
  'normal',
  'machine',
  'contractions'
]);
const taggerHooks = nlp.hooks().filter((hook) => !hooksRunByTokenize.has(hook));

type TokenizeMethods = {
  readonly one: {
    readonly tokenize: {
      readonly splitTerms: (text: string, model: object) => string[];
    };
  };
};
const { splitTerms } = (nlp.methods() as TokenizeMethods).one.tokenize;
const model = nlp.model();
const trailingDash = /[-–—]$/u;
const negativeClitic = /^n['’]t$/iu;
const leadingUpper = /^\p{Lu}/u;
const twoUpperLetters = /\p{Lu}.*\p{Lu}/u;
const acronymPattern = /^[A-Z]{2,}[0-9]*s?$/u;

const wordTerms = (word: string, pre: string, post: string): InputTerm[] => {
  const parts = /[-–—]/u.test(word) ? splitTerms(word, model) : [word];
  return parts.map((part, index) => {
    const text = part.replace(trailingDash, '');
    return {
      text,
      pre: index === 0 ? pre : '',
      post: index === parts.length - 1 ? post : part.slice(text.length),
      tags: new Set()
    };
  });
};

type SentenceTerms = {
  readonly terms: InputTerm[];
  readonly termsPerWord: number[];
};

const termsOf = (sentence: readonly RawToken[]): SentenceTerms => {
  const terms: InputTerm[] = [];
  const termsPerWord: number[] = [];
  let pre = '';
  sentence.forEach((token, index) => {
    const space = token.spaceAfter ? ' ' : '';
    const previous = terms.at(-1);
    if (
      previous &&
      negativeClitic.test(token.text) &&
      sentence[index - 1]?.spaceAfter === false
    ) {
      previous.text += token.text;
      previous.post = space;
      termsPerWord.push(0);
      return;
    }
    if (token.kind !== 'punctuation') {
      const added = wordTerms(token.text, pre, space);
      terms.push(...added);
      termsPerWord.push(added.length);
      pre = '';
      return;
    }
    const spaceBefore = sentence[index - 1]?.spaceAfter ?? true;
    const opensNextWord =
      !token.spaceAfter && index + 1 < sentence.length && spaceBefore;
    if (previous && pre === '' && !opensNextWord)
      previous.post += token.text + space;
    else pre += token.text + space;
  });
  return { terms, termsPerWord };
};

const wordTags = (
  tagged: readonly TaggedTerm[],
  termsPerWord: readonly number[]
): ReadonlySet<string>[] => {
  const written = tagged.filter((term) => term.text !== '');
  let next = 0;
  return termsPerWord.map((count) => {
    const tags =
      written[count === 0 ? next - 1 : next]?.tags ?? new Set<string>();
    next += count;
    return tags;
  });
};

const tagsBySentence = (
  sentences: readonly (readonly RawToken[])[]
): ReadonlySet<string>[][] => {
  const inputs = sentences.map(termsOf);
  const doc = nlp.tokenize(
    inputs.map(({ terms }) => ({ terms })) as unknown as string
  );
  doc.compute(taggerHooks);
  return (doc.document as TaggedTerm[][]).map((terms, index) =>
    wordTags(terms, inputs[index]?.termsPerWord ?? [])
  );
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

const tagSentence = (
  sentence: readonly RawToken[],
  termTags: readonly ReadonlySet<string>[]
): TaggedToken[] => {
  let term = 0;
  const tagged = sentence.map((token): TaggedToken => {
    const lower = token.text.toLowerCase();
    if (token.kind === 'punctuation')
      return {
        ...token,
        lower,
        role: 'punctuation',
        gerund: false,
        proper: false,
        acronym: false
      };
    const tags = termTags[term] ?? new Set<string>();
    term += 1;
    if (token.kind === 'number')
      return {
        ...token,
        lower,
        role: 'number',
        gerund: false,
        proper: false,
        acronym: false
      };
    const role =
      lexicalRole(lower) ??
      (token.kind === 'url' ? 'noun' : roleFromTags(tags));
    return {
      ...token,
      lower,
      role,
      gerund: tags.has('Gerund'),
      proper: tags.has('ProperNoun') && leadingUpper.test(token.text),
      acronym:
        (tags.has('Acronym') && twoUpperLetters.test(token.text)) ||
        acronymPattern.test(token.text)
    };
  });
  return tagged.map((token, index) =>
    possessiveHer(tagged, index) ? { ...token, role: 'determiner' } : token
  );
};

export const tagSentences = (
  sentences: readonly (readonly RawToken[])[]
): TaggedToken[][] => {
  const tags = tagsBySentence(sentences);
  return sentences.map((sentence, index) =>
    tagSentence(sentence, tags[index] ?? [])
  );
};
