import { describe, expect, it } from 'bun:test';
import fc from 'fast-check';
import {
  fuzzSeed,
  maxCharsArbitrary,
  normalize,
  overlongLineWithManyWords,
  paragraphArbitrary,
  rebuild
} from './fuzz.ts';
import { layoutParagraph } from './index.ts';

const chapter = await Bun.file(
  new URL('./corpus/chapter-scandal-in-bohemia.txt', import.meta.url)
).text();
const paragraphs = chapter
  .split(/\n\s*\n/u)
  .filter((paragraph) => paragraph.trim() !== '');

const paragraphsTotaling = (characters: number): string[] => {
  const chosen: string[] = [];
  let total = 0;
  while (total < characters) {
    for (const paragraph of paragraphs) {
      chosen.push(paragraph);
      total += paragraph.length;
      if (total >= characters) break;
    }
  }
  return chosen;
};

const fuzzRuns = 20_000;

describe('layout engine, comprehensive lane', () => {
  it('lays out a 100,000-character chapter in under 500 ms on first use', () => {
    const book = paragraphsTotaling(100_000);
    const started = performance.now();
    for (const paragraph of book) layoutParagraph(paragraph, { maxChars: 40 });
    const elapsed = performance.now() - started;
    console.info(
      `laid out ${book.join('').length} characters in ${book.length} paragraphs in ${elapsed.toFixed(0)} ms`
    );
    expect(elapsed).toBeLessThan(500);
  });

  it('keeps every character of the public-domain chapter', () => {
    for (const paragraph of paragraphs) {
      const lines = layoutParagraph(paragraph, { maxChars: 40 });
      expect(rebuild(lines)).toBe(normalize(paragraph));
      expect(overlongLineWithManyWords(lines, 40)).toBe(false);
    }
  });

  it(`holds the line rules over ${fuzzRuns} random paragraphs`, () => {
    console.info(`fuzz seed ${fuzzSeed}, ${fuzzRuns} runs`);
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
      { seed: fuzzSeed, numRuns: fuzzRuns }
    );
  }, 120_000);
});
