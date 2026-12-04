import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { strToU8, zipSync } from 'fflate';
import { detectFormat } from './signature';
import { deflateBomb, MIMETYPE, rawZip, zip } from './test-files';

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

test('detects EPUB only by a stored mimetype entry at the start of the ZIP', () => {
  const chapter = { name: 'OEBPS/a.xhtml', data: '<html/>' };
  expect(detectFormat(zip([MIMETYPE, chapter]))).toBe('epub');
  expect(detectFormat(zip([{ ...MIMETYPE, stored: false }, chapter]))).toBe(
    undefined
  );
  expect(detectFormat(zip([chapter, MIMETYPE]))).toBeUndefined();
});

test('reads the mimetype without inflating any entry', () => {
  const size = 250 * 1024 * 1024;
  const bomb = rawZip([
    { name: 'mimetype', method: 8, data: deflateBomb(size), originalSize: size }
  ]);
  const start = performance.now();
  expect(detectFormat(bomb)).toBeUndefined();
  expect(performance.now() - start).toBeLessThan(100);
});

test('rejects a stored mimetype that only starts with the EPUB type', () => {
  const chapter = { name: 'OEBPS/a.xhtml', data: '<html/>' };
  const padded = { ...MIMETYPE, data: 'application/epub+zip with extra text' };
  expect(detectFormat(zip([padded, chapter]))).toBeUndefined();
});

test('rejects a stored mimetype whose size is not exactly the EPUB type', () => {
  const chapter = { name: 'OEBPS/a.xhtml', data: '<html/>' };
  const disguised = { ...MIMETYPE, data: 'application/epub+zipPK and more' };
  expect(detectFormat(zip([disguised, chapter]))).toBeUndefined();
});
