import { describe, expect, it } from 'bun:test';
import fc from 'fast-check';
import {
  fuzzSeed,
  indentWidthArbitrary,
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

type SpeedRun = {
  readonly characters: number;
  readonly paragraphs: number;
  readonly milliseconds: number;
};

const coldRun = (): SpeedRun => {
  const run = Bun.spawnSync([
    process.execPath,
    new URL('../../../scripts/layout-speed.ts', import.meta.url).pathname
  ]);
  if (!run.success) throw new Error(run.stderr.toString());
  return JSON.parse(run.stdout.toString()) as SpeedRun;
};

const fuzzRuns = 20_000;

describe('layout engine, comprehensive lane', () => {
  it('lays out a 100,000-character chapter in under 500 ms on first use', () => {
    const runs = [coldRun(), coldRun(), coldRun()];
    const times = runs.map((run) => run.milliseconds).sort((a, b) => a - b);
    const median = times[1]!;
    console.info(
      `laid out ${runs[0]!.characters} characters in ${runs[0]!.paragraphs} paragraphs, ` +
        `3 fresh processes: median ${median.toFixed(0)} ms ` +
        `(${times.map((time) => time.toFixed(0)).join(', ')})`
    );
    expect(median).toBeLessThan(500);
  }, 30_000);

  it('wraps one 100,000-character paragraph in linear time', () => {
    const text = 'x '.repeat(50_000);
    for (const maxChars of [1, 40]) {
      const started = performance.now();
      const lines = layoutParagraph(text, { maxChars });
      const elapsed = performance.now() - started;
      console.info(
        `one ${text.length}-character paragraph at maxChars ${maxChars}: ${lines.length} lines in ${elapsed.toFixed(0)} ms`
      );
      expect(rebuild(lines)).toBe(normalize(text));
      expect(overlongLineWithManyWords(lines, maxChars)).toBe(false);
      expect(elapsed).toBeLessThan(500);
    }
  });

  it('lays out one 100,000-character list in linear time', () => {
    const text = 'a cat, '.repeat(14_286);
    const started = performance.now();
    const lines = layoutParagraph(text, { maxChars: 40 });
    const elapsed = performance.now() - started;
    console.info(
      `one ${text.length}-character list: ${lines.length} lines in ${elapsed.toFixed(0)} ms`
    );
    expect(rebuild(lines)).toBe(normalize(text));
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
      { seed: fuzzSeed, numRuns: fuzzRuns }
    );
  }, 120_000);
});
