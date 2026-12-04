import { expect, test } from 'bun:test';
import { parseLink } from './link';

test('adds https to a bare host and keeps the path and query', () => {
  expect(parseLink('  example.com/post?id=2 ')?.href).toBe(
    'https://example.com/post?id=2'
  );
});

test('accepts http and https links', () => {
  expect(parseLink('http://blog.example.org/a')?.href).toBe(
    'http://blog.example.org/a'
  );
});

test.each(['ftp://example.com/file', 'javascript:alert(1)', 'not a link', ''])(
  'rejects %p',
  (input) => {
    expect(parseLink(input)).toBeUndefined();
  }
);
