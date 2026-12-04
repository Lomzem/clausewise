import { expect, test } from 'bun:test';
import { sourceFromHash } from './handoff';

test('#url= starts a link import with the decoded URL', () => {
  const hash = `#url=${encodeURIComponent('https://example.com/a?b=1&c=2#top')}`;
  expect(sourceFromHash(hash)).toEqual({
    kind: 'link',
    url: 'https://example.com/a?b=1&c=2#top'
  });
});

test('#text= imports the decoded text as a paste', () => {
  const text = 'One = two + three.\n\nSecond paragraph & more.';
  expect(sourceFromHash(`#text=${encodeURIComponent(text)}`)).toEqual({
    kind: 'text',
    text
  });
});

test('keeps malformed percent escapes as typed', () => {
  expect(sourceFromHash('#text=100%')).toEqual({ kind: 'text', text: '100%' });
});

test.each(['', '#', '#section-2', '#other=value'])('ignores %p', (hash) => {
  expect(sourceFromHash(hash)).toBeUndefined();
});
