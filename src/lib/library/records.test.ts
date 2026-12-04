import { expect, test } from 'bun:test';
import type { Doc } from '#lib/document.js';
import { parseDoc } from './records';

const doc: Doc = {
  title: 'Notes',
  origin: { kind: 'file', name: 'notes.txt', format: 'txt' },
  sections: [{ title: undefined, paragraphs: ['One.', 'Two.'] }]
};

test('a stored document with a known origin and text sections is read back', () => {
  expect(parseDoc(doc)).toEqual(doc);
  expect(
    parseDoc({ ...doc, origin: { kind: 'link', url: 'https://a.example/' } })
  ).toBeDefined();
  expect(parseDoc({ ...doc, origin: { kind: 'text' } })).toBeDefined();
});

test('a stored document without a valid origin or sections is rejected', () => {
  for (const raw of [
    { title: doc.title, sections: doc.sections },
    { ...doc, origin: { kind: 'link' } },
    { ...doc, origin: { kind: 'file', name: 'a.txt', format: 'doc' } },
    { ...doc, origin: { kind: 'paper' } },
    { ...doc, sections: [{ title: 3, paragraphs: [] }] },
    { ...doc, sections: [{ title: undefined, paragraphs: [4] }] },
    { ...doc, sections: [null] }
  ])
    expect(parseDoc(raw)).toBeUndefined();
});
