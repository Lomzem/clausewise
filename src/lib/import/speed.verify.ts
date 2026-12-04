import { expect, test } from 'bun:test';
import { inflateSync } from 'fflate';
import { expectLinear, expectRatioBelow } from '../../../scripts/speed';
import { detectFormat } from './signature';
import { deflateBomb, rawZip } from './test-files';
import { paragraphsFromText } from './text';

test('reads the mimetype of a zip bomb in a small part of the time inflating it takes', () => {
  const size = 8 * 1024 * 1024;
  const data = deflateBomb(size);
  const bomb = rawZip([
    { name: 'mimetype', method: 8, data, originalSize: size }
  ]);
  expect(detectFormat(bomb)).toBeUndefined();
  expectRatioBelow(
    'format check of an 8 MiB zip bomb against inflating it',
    () => detectFormat(bomb),
    () => inflateSync(data),
    0.1
  );
}, 60_000);

test('joins wrapped lines without blank lines into one paragraph in linear time', () => {
  const line = 'word '.repeat(14).trim();
  const wrappedLines = (scale: number) =>
    `${Array(18_000 * scale)
      .fill(line)
      .join('\n')}.`;
  expect(paragraphsFromText(wrappedLines(1))).toHaveLength(1);
  expectLinear('join 18,000 wrapped lines', wrappedLines, paragraphsFromText);
}, 60_000);
