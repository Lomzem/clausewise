import { describe, expect, it } from 'bun:test';
import fc from 'fast-check';
import { defaultMaxChars, golden } from './corpus/golden.ts';
import {
  fuzzSeed,
  maxCharsArbitrary,
  normalize,
  overlongLineWithManyWords,
  paragraphArbitrary,
  rebuild
} from './fuzz.ts';
import { layoutParagraph } from './index.ts';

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
      fc.property(paragraphArbitrary, maxCharsArbitrary, (text, maxChars) => {
        const lines = layoutParagraph(text, { maxChars });
        expect(rebuild(lines)).toBe(normalize(text));
        expect(overlongLineWithManyWords(lines, maxChars)).toBe(false);
        for (const line of lines) {
          expect(line.tokens.length).toBeGreaterThan(0);
          if (line.startsSentence) expect(line.depth).toBe(0);
        }
      }),
      { seed: fuzzSeed, numRuns: 300 }
    );
  });

  it('returns no lines for blank text', () => {
    expect(layoutParagraph(' \n\t ', { maxChars: 40 })).toEqual([]);
  });
});
