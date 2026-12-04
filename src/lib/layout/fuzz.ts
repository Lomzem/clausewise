import fc from 'fast-check';
import { lineText } from './render.ts';
import type { Line } from './types.ts';

export const fuzzSeed = 20261203;

const fragments = [
  'Dr.',
  'Mr.',
  'e.g.',
  'i.e.',
  'U.S.',
  'etc.',
  'J. R. R. Tolkien',
  '“quoted words,”',
  '"plain quote"',
  '‘single’',
  "don't",
  'won’t',
  "n't",
  '—',
  '--',
  '–',
  '-',
  '...',
  '…',
  '(aside)',
  '[note]',
  ',',
  ';',
  ':',
  '.',
  '?',
  '!',
  '?!',
  '3',
  '45,000',
  '10.5',
  '$3.50',
  '1990s',
  '5th',
  '3:30',
  'https://example.com/a?b=1&c=2',
  'www.example.org/path.',
  'Zoë',
  'Kraków',
  'naïve',
  '東京',
  'Ελλάδα',
  'emoji 🙂👍🏽',
  'which',
  'who',
  'that',
  'because',
  'so that',
  'even though',
  'however,',
  'and',
  'but',
  'the',
  'a',
  'man',
  'walked',
  'quickly',
  'never',
  'nothing',
  'Antidisestablishmentarianism',
  'well-known',
  "men's",
  'dogs’',
  '_italic_',
  '#tag',
  '@name',
  '100%'
];

const separator = fc.constantFrom('', ' ', ' ', ' ', '  ', '\n', '\t', ' \n ');

const fragment = fc.oneof(
  { weight: 6, arbitrary: fc.constantFrom(...fragments) },
  { weight: 2, arbitrary: fc.string({ unit: 'grapheme', maxLength: 12 }) },
  { weight: 1, arbitrary: fc.string({ unit: 'binary', maxLength: 6 }) },
  {
    weight: 1,
    arbitrary: fc
      .array(
        fc.constantFrom(
          'the',
          'old',
          'road',
          'went',
          'on',
          'and',
          'in',
          'of',
          'quietly'
        ),
        {
          minLength: 40,
          maxLength: 120
        }
      )
      .map((words) => words.join(' '))
  }
);

export const paragraphArbitrary = fc
  .array(fc.tuple(fragment, separator), { maxLength: 60 })
  .map((parts) => parts.map(([text, gap]) => text + gap).join(''));

export const maxCharsArbitrary = fc.integer({ min: 1, max: 120 });

export const indentWidthArbitrary = fc.integer({ min: 0, max: 4 });

export const normalize = (text: string): string =>
  text.trim().replace(/\s+/gu, ' ');

export const rebuild = (lines: readonly Line[]): string =>
  lines
    .flatMap((line) => line.tokens)
    .map((token) => token.text + (token.spaceAfter ? ' ' : ''))
    .join('');

const wordCount = (text: string): number =>
  text.split(' ').filter((chunk) => /[\p{L}\p{N}]/u.test(chunk)).length;

export const minLineChars = 12;

export const overlongLineWithManyWords = (
  lines: readonly Line[],
  maxChars: number,
  indentWidth = 2
): boolean =>
  lines.some((line) => {
    const text = lineText(line);
    const indent = line.depth * indentWidth;
    const limit = Math.max(maxChars, indent + Math.min(minLineChars, maxChars));
    return indent + text.length > limit && wordCount(text) > 1;
  });
