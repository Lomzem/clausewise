import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { Effect, Result } from 'effect';
import { JSDOM } from 'jsdom';
import type { Source } from '#lib/document.js';
import { importSource } from './index';
import {
  chapter,
  CONTAINER,
  deflateBomb,
  MIMETYPE,
  packageDocument,
  rawZip,
  zip
} from './test-files';

const { window } = new JSDOM('');
Object.assign(globalThis, { DOMParser: window.DOMParser, Node: window.Node });

const failure = async (source: Source) => {
  const result = await Effect.runPromise(Effect.result(importSource(source)));
  if (Result.isSuccess(result)) throw new Error('expected the import to fail');
  return { tag: result.failure._tag, message: result.failure.message };
};

const file = (bytes: Uint8Array<ArrayBuffer>, name: string): Source => ({
  kind: 'file',
  file: new File([bytes], name)
});

describe('EPUB', () => {
  test('opens the Gutenberg fixture with chapters in spine order', async () => {
    const bytes = readFileSync(
      new URL('../../../e2e/fixtures/alice.epub', import.meta.url)
    );
    const doc = await Effect.runPromise(
      importSource(file(new Uint8Array(bytes), 'alice.epub'))
    );
    expect(doc.title).toBe("Alice's Adventures in Wonderland");
    expect(
      doc.sections
        .map((section) => section.title)
        .filter((title) => title?.startsWith('CHAPTER'))
        .slice(0, 2)
    ).toEqual([
      'CHAPTER I. Down the Rabbit-Hole',
      'CHAPTER II. The Pool of Tears'
    ]);
  });

  test('stops with TooLarge once real inflated bytes pass 200 MB, whatever the header declares', async () => {
    const bomb = rawZip([
      {
        name: 'mimetype',
        method: 0,
        data: new TextEncoder().encode('application/epub+zip'),
        originalSize: 20
      },
      {
        name: 'OEBPS/bomb.xhtml',
        method: 8,
        data: deflateBomb(250 * 1024 * 1024),
        originalSize: 10
      }
    ]);
    const start = performance.now();
    expect(await failure(file(bomb, 'bomb.epub'))).toEqual({
      tag: 'TooLarge',
      message: 'This EPUB is too large to open.'
    });
    console.log(
      `zip bomb rejected in ${(performance.now() - start).toFixed(0)} ms`
    );
  });

  test('fails with MalformedEpub when a manifest href has a broken percent escape', async () => {
    const epub = zip([
      MIMETYPE,
      CONTAINER,
      packageDocument('Broken', [{ id: 'one', href: 'one%E0%A4%A.xhtml' }]),
      chapter('OEBPS/one.xhtml', 'One', 'Text.')
    ]);
    expect(await failure(file(epub, 'broken.epub'))).toEqual({
      tag: 'MalformedEpub',
      message: "This EPUB is damaged and can't be opened."
    });
  });
});
