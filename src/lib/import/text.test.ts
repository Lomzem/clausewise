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
});
