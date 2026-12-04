import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { strToU8, zipSync } from 'fflate';
import { detectFormat } from './signature';

const fixture = (name: string) =>
  new Uint8Array(
    readFileSync(new URL(`../../../e2e/fixtures/${name}`, import.meta.url))
  );

test('detects the PDF fixture by its %PDF- header', () => {
  expect(detectFormat(fixture('constitution.pdf'))).toBe('pdf');
});

test('detects the Gutenberg EPUB by its mimetype entry', () => {
  expect(detectFormat(fixture('alice.epub'))).toBe('epub');
});

test('rejects a ZIP whose mimetype is not EPUB', () => {
  const zip = zipSync({
    mimetype: strToU8('application/vnd.oasis.opendocument.text')
  });
  expect(detectFormat(zip)).toBeUndefined();
});

test('reads UTF-8 text as plain text, whatever its name', () => {
  expect(detectFormat(strToU8('Café au lait.\n\nNext paragraph.'))).toBe('txt');
});

test('rejects bytes that are not valid UTF-8 or contain NUL', () => {
  expect(
    detectFormat(new Uint8Array([0xff, 0xfe, 0x41, 0x00]))
  ).toBeUndefined();
  expect(
    detectFormat(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d]))
  ).toBeUndefined();
});
