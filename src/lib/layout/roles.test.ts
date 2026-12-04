import { describe, expect, it } from 'bun:test';
import { parseTagged, roleGold } from './corpus/roles.ts';
import { layoutParagraph, type Role } from './index.ts';

const rolesOf = (text: string): readonly (readonly [string, Role])[] =>
  layoutParagraph(text, { maxChars: 1000 })
    .flatMap((line) => line.tokens)
    .map((token) => [token.text, token.role] as const);

const roleOf = (text: string, word: string): Role | undefined =>
  rolesOf(text).find(([token]) => token === word)?.[1];

describe('roles', () => {
  it.each([
    ['I do not know.', 'not'],
    ['We never left.', 'never'],
    ['No one came.', 'No'],
    ["They don't care.", "n't"],
    ['They won’t care.', 'n’t'],
    ['Nothing happened.', 'Nothing'],
    ['None of them came.', 'None'],
    ['Neither of us went.', 'Neither'],
    ['He did not run, nor did she.', 'nor']
  ])('marks negation in %p', (text, word) => {
    expect(roleOf(text, word)).toBe('negation');
  });

  it.each([
    ['It cost $3.50 today.', '$3.50'],
    ['A crowd of 45,000 came.', '45,000'],
    ['It took 10.5 minutes.', '10.5'],
    ['In 1990 we moved.', '1990'],
    ['Twenty dogs barked.', 'Twenty'],
    ['She finished 3rd.', '3rd']
  ])('marks numbers in %p', (text, word) => {
    expect(roleOf(text, word)).toBe('number');
  });

  it('marks every punctuation mark as punctuation', () => {
    const marks = rolesOf('“Wait,” he said; (then) — silence… done?!').filter(
      ([text]) => !/\p{L}/u.test(text)
    );
    expect(marks.map(([text]) => text)).toEqual([
      '“',
      ',',
      '”',
      ';',
      '(',
      ')',
      '—',
      '…',
      '?',
      '!'
    ]);
    expect(marks.every(([, role]) => role === 'punctuation')).toBe(true);
  });

  it('marks a subordinator as a conjunction only when it opens a clause', () => {
    expect(roleOf('We have lived here since 1990.', 'since')).toBe(
      'preposition'
    );
    expect(roleOf('Since you asked, I will tell you.', 'Since')).toBe(
      'conjunction'
    );
    expect(roleOf('We stayed home because of the rain.', 'because')).toBe(
      'preposition'
    );
  });

  it.each<readonly [string, Role]>([
    ['The book that I borrowed was excellent.', 'pronoun'],
    ['She said that the train was late.', 'conjunction'],
    ['I want that blue coat.', 'determiner'],
    ['That is what I meant.', 'pronoun']
  ])('reads "that" in %p as %p', (text, role) => {
    expect(roleOf(text, 'that') ?? roleOf(text, 'That')).toBe(role);
  });

  it('agrees with the hand-tagged role set on at least 95% of tokens', () => {
    const pairs = roleGold.flatMap((entry) => {
      const expected = parseTagged(entry.tagged);
      const received = rolesOf(entry.text);
      expect(received.map(([text]) => text)).toEqual(
        expected.map(({ text }) => text)
      );
      return expected.map(({ role }, index) => role === received[index]?.[1]);
    });
    const accuracy = pairs.filter(Boolean).length / pairs.length;
    expect(accuracy).toBeGreaterThanOrEqual(0.95);
  });
});
