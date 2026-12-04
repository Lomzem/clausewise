import { test } from 'bun:test';
import { inflateSync } from 'fflate';
import { expectLinear, expectRatioBelow } from '../../../scripts/speed';
import { detectFormat } from './signature';
import { deflateBomb, rawZip } from './test-files';
import { paragraphsFromText } from './text';

test('reads the mimetype of a zip bomb in a small part of the time inflating it takes', () => {
  const size = 25 * 1024 * 1024;
  const data = deflateBomb(size);
  const bomb = rawZip([
    { name: 'mimetype', method: 8, data, originalSize: size }
  ]);
  expectRatioBelow(
    'format check of a 25 MiB zip bomb against inflating it',
    () => detectFormat(bomb),
    () => inflateSync(data),
    0.1
  );
});

test('joins wrapped lines without blank lines in linear time', () => {
  const line = 'word '.repeat(14).trim();
  expectLinear(
    'join 36,000 wrapped lines',
    (scale) =>
      `${Array(36_000 * scale)
        .fill(line)
        .join('\n')}.`,
    paragraphsFromText
  );
});
