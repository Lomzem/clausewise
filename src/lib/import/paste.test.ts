import { expect, test } from 'bun:test';
import { pastedSource } from './paste';

test('a single web address becomes a link', () => {
  expect(pastedSource('  https://example.com/story?id=2#top\n')).toEqual({
    kind: 'link',
    url: 'https://example.com/story?id=2#top'
  });
  expect(pastedSource('http://example.com')).toEqual({
    kind: 'link',
    url: 'http://example.com'
  });
});

test('anything else with words becomes text', () => {
  for (const text of [
    'Read https://example.com/story today.',
    'https://example.com/a https://example.com/b',
    'example.com/story',
    'ftp://example.com/file',
    'mailto:someone@example.com',
    'When the rain stopped, the children ran.'
  ])
    expect(pastedSource(text)).toEqual({ kind: 'text', text });
});

test('an empty or blank clipboard gives nothing to read', () => {
  expect(pastedSource('')).toBeUndefined();
  expect(pastedSource(' \n\t ')).toBeUndefined();
});
