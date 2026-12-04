import { describe, expect, it } from 'bun:test';
import { defaultMaxChars, golden } from './corpus/golden.ts';
import { layoutParagraph, renderLines } from './index.ts';

const render = (text: string, maxChars: number | undefined): string =>
  renderLines(layoutParagraph(text, { maxChars: maxChars ?? defaultMaxChars }));

const matchedAtLeast = 73;

describe('golden layouts', () => {
  for (const entry of golden.filter((candidate) => candidate.tier === 'must')) {
    it(entry.id, () => {
      expect(render(entry.text, entry.maxChars)).toBe(entry.expected);
    });
  }

  it('reports the exact-match rate', () => {
    const matched = golden.filter(
      (entry) => render(entry.text, entry.maxChars) === entry.expected
    );
    console.info(
      `golden exact match: ${matched.length}/${golden.length} (${Math.round(
        (100 * matched.length) / golden.length
      )}%)`
    );
    expect(matched.length).toBeGreaterThanOrEqual(matchedAtLeast);
  });
});
