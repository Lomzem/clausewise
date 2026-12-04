import { expect, test } from 'bun:test';
import type { DocKey } from './key';
import { byRecent, type Entry } from './library';

const entry = (key: string, opened: number): Entry => ({
  key: key as DocKey,
  id: key,
  title: key,
  kind: 'text',
  added: 0,
  opened
});

test('the library lists the most recently opened document first', () => {
  const entries = [entry('a', 10), entry('b', 30), entry('c', 20)];
  expect(byRecent(entries).map(({ title }) => title)).toEqual(['b', 'c', 'a']);
});
