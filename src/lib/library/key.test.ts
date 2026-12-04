import { expect, test } from 'bun:test';
import type { Doc } from '#lib/document.js';
import { docKey, earlierKeys, sourceKey, type DocKey } from './key';

const file = (name: string, text: string) =>
  sourceKey({ kind: 'file', file: new File([text], name) });

test('the same file content gets the same key under any name', async () => {
  expect(await file('a.txt', 'Call me Ishmael.')).toBe(
    await file('copy of a.txt', 'Call me Ishmael.')
  );
  expect(await file('a.txt', 'Call me Ishmael.')).not.toBe(
    await file('a.txt', 'Call me Ishmael!')
  );
});

test('pasted text is keyed by its content, apart from files', async () => {
  const text = (value: string) => sourceKey({ kind: 'text', text: value });
  expect(await text('Call me Ishmael.')).not.toBe(await text('Call me.'));
  expect(await text('\n  Call me Ishmael.\n\n')).toBe(
    await text('Call me Ishmael.')
  );
  expect(await text('Call me Ishmael.')).not.toBe(
    await file('a.txt', 'Call me Ishmael.')
  );
});

test('a link is keyed by its page, without the fragment', async () => {
  const link = (url: string) => sourceKey({ kind: 'link', url });
  expect(await link('example.com/story#part-2')).toBe(
    await link('https://example.com/story')
  );
  expect(await link('https://example.com/story')).not.toBe(
    await link('https://example.com/other')
  );
  expect(await link('not a link')).toBeUndefined();
});

test('a link document is saved under its final URL after redirects', async () => {
  const requested = (await sourceKey({
    kind: 'link',
    url: 'https://example.com/short'
  }))!;
  const doc: Doc = {
    title: 'Story',
    origin: { kind: 'link', url: 'https://example.com/story#top' },
    sections: []
  };
  expect(docKey(doc, requested)).toBe(
    (await sourceKey({ kind: 'link', url: 'https://example.com/story' }))!
  );
  const text = (await sourceKey({ kind: 'text', text: 'Hi.' }))!;
  expect(docKey({ ...doc, origin: { kind: 'text' } }, text)).toBe(text);
});

test('a text saved before keys ignored outer whitespace is found under its earlier key', async () => {
  const pasted = '\n  Call me Ishmael.\n';
  const digest = new Uint8Array(
    await crypto.subtle.digest('SHA-256', new TextEncoder().encode(pasted))
  ).toHex();
  expect(await earlierKeys({ kind: 'text', text: pasted })).toEqual([
    `text:${digest}` as DocKey
  ]);
  expect(await earlierKeys({ kind: 'text', text: 'Call me Ishmael.' })).toEqual(
    []
  );
});
