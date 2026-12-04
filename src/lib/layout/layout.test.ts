import { describe, expect, it } from 'bun:test';
import fc from 'fast-check';
import { defaultMaxChars, golden } from './corpus/golden.ts';
import {
  fuzzSeed,
  indentWidthArbitrary,
  maxCharsArbitrary,
  normalize,
  overlongLineWithManyWords,
  paragraphArbitrary,
  rebuild
} from './fuzz.ts';
import { layoutParagraph, layoutParagraphs, lineText } from './index.ts';

describe('layoutParagraph is lossless', () => {
  for (const entry of golden) {
    it(entry.id, () => {
      const lines = layoutParagraph(entry.text, {
        maxChars: entry.maxChars ?? defaultMaxChars
      });
      expect(rebuild(lines)).toBe(normalize(entry.text));
    });
  }

  it('keeps every character of random paragraphs and honors the line rules', () => {
    fc.assert(
      fc.property(
        paragraphArbitrary,
        maxCharsArbitrary,
        indentWidthArbitrary,
        (text, maxChars, indentWidth) => {
          const lines = layoutParagraph(text, { maxChars, indentWidth });
          expect(rebuild(lines)).toBe(normalize(text));
          expect(overlongLineWithManyWords(lines, maxChars, indentWidth)).toBe(
            false
          );
          for (const line of lines) {
            expect(line.tokens.length).toBeGreaterThan(0);
            if (line.startsSentence) expect(line.depth).toBe(0);
          }
        }
      ),
      { seed: fuzzSeed, numRuns: 300 }
    );
  });

  it('flags the first line of each sentence and no other line', () => {
    const lines = layoutParagraph(
      'He said no. The man who called went home. It rained.',
      { maxChars: 1000 }
    );
    expect(lines.map((line) => [lineText(line), line.startsSentence])).toEqual([
      ['He said no.', true],
      ['The man', true],
      ['who called', false],
      ['went home.', false],
      ['It rained.', true]
    ]);
  });

  it('flags wrap continuations and no clause starts', () => {
    const lines = layoutParagraph(
      'The man who called went over the lazy dog in the garden behind the old house.',
      { maxChars: 30 }
    );
    expect(lines.map((line) => [lineText(line), line.continues])).toEqual([
      ['The man', false],
      ['who called', false],
      ['went over the lazy dog', false],
      ['in the garden', true],
      ['behind the old house.', true]
    ]);
  });

  it('lays out a batch of paragraphs as it lays out each one alone', () => {
    const texts = golden.map((entry) => entry.text);
    expect(layoutParagraphs(texts, { maxChars: 40 })).toEqual(
      texts.map((text) => layoutParagraph(text, { maxChars: 40 }))
    );
  });

  it('wraps a 20,000-word paragraph one word per line', () => {
    const lines = layoutParagraph('x '.repeat(20_000), { maxChars: 1 });
    expect(lines).toHaveLength(20_000);
  });

  it('returns no lines for blank text', () => {
    expect(layoutParagraph(' \n\t ', { maxChars: 40 })).toEqual([]);
  });
});
