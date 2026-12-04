import { afterEach, beforeEach, expect, jest, test } from 'bun:test';
import { anchorSaver, parseAnchor, shareOf, type Anchor } from './anchor';

beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

const recorder = () => {
  const saved: Anchor[] = [];
  return {
    saved,
    saver: anchorSaver((anchor) => {
      saved.push(anchor);
      return Promise.resolve(true);
    }, 500)
  };
};

test('scrolling saves at most once per wait, with the latest anchor', () => {
  const { saved, saver } = recorder();
  saver.note({ index: 1, offset: 0 });
  jest.advanceTimersByTime(300);
  saver.note({ index: 2, offset: 40 });
  expect(saved).toEqual([]);
  jest.advanceTimersByTime(200);
  expect(saved).toEqual([{ index: 2, offset: 40 }]);
  saver.note({ index: 3, offset: 5 });
  jest.advanceTimersByTime(500);
  expect(saved).toEqual([
    { index: 2, offset: 40 },
    { index: 3, offset: 5 }
  ]);
});

test('a flush saves the pending anchor at once and only once', () => {
  const { saved, saver } = recorder();
  saver.note({ index: 4, offset: 9 });
  saver.flush();
  expect(saved).toEqual([{ index: 4, offset: 9 }]);
  jest.advanceTimersByTime(1_000);
  saver.flush();
  expect(saved).toEqual([{ index: 4, offset: 9 }]);
});

test('an unchanged anchor is not saved again', () => {
  const { saved, saver } = recorder();
  saver.note({ index: 4, offset: 9 });
  saver.flush();
  saver.note({ index: 4, offset: 9 });
  saver.flush();
  expect(saved).toEqual([{ index: 4, offset: 9 }]);
});

test('an anchor whose save failed is saved again', async () => {
  const saved: Anchor[] = [];
  let commits = false;
  const saver = anchorSaver((anchor) => {
    saved.push(anchor);
    return Promise.resolve(commits);
  }, 500);
  saver.note({ index: 4, offset: 9 });
  saver.flush();
  await Promise.resolve();
  commits = true;
  saver.note({ index: 4, offset: 9 });
  saver.flush();
  await Promise.resolve();
  saver.note({ index: 4, offset: 9 });
  saver.flush();
  expect(saved).toEqual([
    { index: 4, offset: 9 },
    { index: 4, offset: 9 }
  ]);
});

test('after a failed save, returning to the last stored anchor saves it again', async () => {
  const results = [true, false, true];
  const saved: Anchor[] = [];
  const saver = anchorSaver((anchor) => {
    saved.push(anchor);
    return Promise.resolve(results[saved.length - 1]!);
  }, 500);
  for (const anchor of [
    { index: 4, offset: 9 },
    { index: 7, offset: 2 },
    { index: 4, offset: 9 }
  ]) {
    saver.note(anchor);
    saver.flush();
    await Promise.resolve();
  }
  expect(saved).toEqual([
    { index: 4, offset: 9 },
    { index: 7, offset: 2 },
    { index: 4, offset: 9 }
  ]);
});

test('a stored anchor needs two whole, non-negative counts', () => {
  expect(parseAnchor({ index: 3, offset: 0, top: 9 })).toEqual({
    index: 3,
    offset: 0
  });
  for (const raw of [
    undefined,
    { index: 3 },
    { index: -1, offset: 0 },
    { index: 1.5, offset: 0 },
    { index: '3', offset: 0 }
  ])
    expect(parseAnchor(raw)).toBeUndefined();
});

test('the share read counts the characters before the anchor', () => {
  const doc = (...paragraphs: number[][]) => ({
    title: 'Doc',
    origin: { kind: 'text' } as const,
    sections: paragraphs.map((lengths) => ({
      title: '',
      paragraphs: lengths.map((length) => 'x'.repeat(length))
    }))
  });
  expect(shareOf(doc([1_000]))({ index: 0, offset: 500 })).toBe(0.5);
  expect(shareOf(doc([100], [300]))({ index: 1, offset: 150 })).toBe(0.625);
  expect(shareOf(doc([100]))({ index: 3, offset: 0 })).toBe(1);
  expect(shareOf(doc())({ index: 0, offset: 0 })).toBe(0);
  const spaced = {
    ...doc(),
    sections: [{ title: '', paragraphs: ['ab cd  ef\n', 'gh ij'] }]
  };
  expect(shareOf(spaced)({ index: 0, offset: 3 })).toBe(0.3);
  expect(shareOf(spaced)({ index: 1, offset: 2 })).toBe(0.8);
});
