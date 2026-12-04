import { describe, expect, test } from 'bun:test';
import { textRuns } from './text-runs.ts';

const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
const boundaries = (text: string) =>
  new Set([...graphemes.segment(text)].map((part) => part.index));

const runStarts = (runs: readonly string[]) => {
  const starts: number[] = [];
  let at = 0;
  for (const run of runs) {
    starts.push(at);
    at += run.length;
  }
  return starts;
};

describe('textRuns', () => {
  const family = '👨‍👩‍👧‍👦';
  const cases = {
    'an emoji across the limit': `${'x'.repeat(1023)}😀${'y'.repeat(40)}`,
    'a joined emoji across the limit': `${'x'.repeat(1020)}${family}${'y'.repeat(40)}`,
    'combining marks across the limit': `${'x'.repeat(1023)}ẹ́${'y'.repeat(40)}`,
    'a space and its combining mark across the limit': `${'x'.repeat(1023)} \u0301${'y'.repeat(40)}`,
    'one grapheme longer than two runs': `abe${'\u0301'.repeat(3000)}cd`,
    words: 'word '.repeat(700),
    'short text': 'One clause.'
  };

  for (const [name, text] of Object.entries(cases)) {
    test(`keeps ${name} whole and in order`, () => {
      const runs = textRuns(text);
      expect(runs.join('')).toBe(text);
      const allowed = boundaries(text);
      for (const start of runStarts(runs))
        expect(allowed.has(start)).toBe(true);
      for (const run of runs) {
        const single = [...graphemes.segment(run)].length === 1;
        if (!single) expect(run.length).toBeLessThanOrEqual(1024);
      }
    });
  }

  test('ends runs at whitespace when the run has any', () => {
    const runs = textRuns('word '.repeat(700));
    expect(runs.length).toBeGreaterThan(1);
    for (const run of runs.slice(0, -1)) expect(run.endsWith(' ')).toBe(true);
  });
});
