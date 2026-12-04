import { describe, expect, test } from 'bun:test';
import { paragraphsFromText } from './text';

describe('paragraphsFromText', () => {
  test('splits on blank lines and joins wrapped lines with spaces', () => {
    const text =
      'It was a dark\nand stormy night.\n\nThe rain fell\nin torrents.';
    expect(paragraphsFromText(text)).toEqual([
      'It was a dark and stormy night.',
      'The rain fell in torrents.'
    ]);
  });

  test('treats whitespace-only lines and CRLF breaks as paragraph breaks', () => {
    const text = 'First line\r\ncontinues.\r\n  \t\r\nSecond.\n\n\n\nThird.';
    expect(paragraphsFromText(text)).toEqual([
      'First line continues.',
      'Second.',
      'Third.'
    ]);
  });

  test('returns no paragraphs for blank input', () => {
    expect(paragraphsFromText(' \n\n \t ')).toEqual([]);
  });

  test('splits on single newlines when the text has no blank line', () => {
    const text = 'First paragraph.\r\nSecond paragraph.\n  Third paragraph.\n';
    expect(paragraphsFromText(text)).toEqual([
      'First paragraph.',
      'Second paragraph.',
      'Third paragraph.'
    ]);
  });

  test('keeps a hard-wrapped sentence whole when the text has no blank line', () => {
    const text =
      'The Delegates who convened at the Federal Convention on\n' +
      'May 25, 1787, quickly rejected the idea of revising the\n' +
      'Articles of Confederation and agreed to construct a new\n' +
      'framework for a national government.\nThey met in secret.';
    expect(paragraphsFromText(text)).toEqual([
      'The Delegates who convened at the Federal Convention on May 25, 1787, quickly rejected the idea of revising the Articles of Confederation and agreed to construct a new framework for a national government.',
      'They met in secret.'
    ]);
  });

  test('keeps short lines without end punctuation as their own paragraphs', () => {
    expect(
      paragraphsFromText('Shopping list\nMilk and eggs\nBread from the bakery')
    ).toEqual(['Shopping list', 'Milk and eggs', 'Bread from the bakery']);
  });

  test('joins 2.5 MB of wrapped lines without blank lines in linear time', () => {
    const line = 'word '.repeat(14).trim();
    const text = `${Array(36_000).fill(line).join('\n')}.`;
    const started = performance.now();
    const paragraphs = paragraphsFromText(text);
    const elapsed = performance.now() - started;
    expect(paragraphs).toHaveLength(1);
    expect(elapsed).toBeLessThan(1_000);
  });
});
