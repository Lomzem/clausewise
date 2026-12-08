import { afterEach, beforeEach, expect, jest, test } from 'bun:test';
import {
  anchorSaver,
  parseAnchor,
  readPercent,
  shareOf,
  type Anchor
} from './anchor';

beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

type Saved = { readonly anchor: Anchor; readonly read: number };

const recorder = () => {
  const saved: Saved[] = [];
  return {
    saved,
    saver: anchorSaver((anchor, read) => {
      saved.push({ anchor, read });
      return Promise.resolve(true);
    }, 500)
  };
};

test('scrolling saves at most once per wait, with the latest anchor', () => {
  const { saved, saver } = recorder();
  saver.note({ index: 1, offset: 0 }, 0.1);
  jest.advanceTimersByTime(300);
  saver.note({ index: 2, offset: 40 }, 0.3);
  expect(saved).toEqual([]);
  jest.advanceTimersByTime(200);
  expect(saved).toEqual([{ anchor: { index: 2, offset: 40 }, read: 0.3 }]);
  saver.note({ index: 3, offset: 5 }, 0.5);
  jest.advanceTimersByTime(500);
  expect(saved).toEqual([
    { anchor: { index: 2, offset: 40 }, read: 0.3 },
    { anchor: { index: 3, offset: 5 }, read: 0.5 }
  ]);
});

test('a flush saves the pending anchor at once and only once', () => {
  const { saved, saver } = recorder();
  saver.note({ index: 4, offset: 9 }, 0.4);
  saver.flush();
  expect(saved).toEqual([{ anchor: { index: 4, offset: 9 }, read: 0.4 }]);
  jest.advanceTimersByTime(1_000);
  saver.flush();
  expect(saved).toEqual([{ anchor: { index: 4, offset: 9 }, read: 0.4 }]);
});

test('an unchanged anchor and read share are not saved again', () => {
  const { saved, saver } = recorder();
  saver.note({ index: 4, offset: 9 }, 0.4);
  saver.flush();
  saver.note({ index: 4, offset: 9 }, 0.4);
  saver.flush();
  expect(saved).toEqual([{ anchor: { index: 4, offset: 9 }, read: 0.4 }]);
});

test('a changed read share at the same anchor is saved again', () => {
  const { saved, saver } = recorder();
  saver.note({ index: 4, offset: 9 }, 0.96);
  saver.flush();
  saver.note({ index: 4, offset: 9 }, 1);
  saver.flush();
  expect(saved).toEqual([
    { anchor: { index: 4, offset: 9 }, read: 0.96 },
    { anchor: { index: 4, offset: 9 }, read: 1 }
  ]);
});

test('an anchor whose save failed is saved again', async () => {
  const saved: Saved[] = [];
  let commits = false;
  const saver = anchorSaver((anchor, read) => {
    saved.push({ anchor, read });
    return Promise.resolve(commits);
  }, 500);
  saver.note({ index: 4, offset: 9 }, 0.4);
  saver.flush();
  await Promise.resolve();
  commits = true;
  saver.note({ index: 4, offset: 9 }, 0.4);
  saver.flush();
  await Promise.resolve();
  saver.note({ index: 4, offset: 9 }, 0.4);
  saver.flush();
  expect(saved).toEqual([
    { anchor: { index: 4, offset: 9 }, read: 0.4 },
    { anchor: { index: 4, offset: 9 }, read: 0.4 }
  ]);
});

test('after a failed save, returning to the last stored anchor saves it again', async () => {
  const results = [true, false, true];
  const saved: Saved[] = [];
  const saver = anchorSaver((anchor, read) => {
    saved.push({ anchor, read });
    return Promise.resolve(results[saved.length - 1]!);
  }, 500);
  for (const [anchor, read] of [
    [{ index: 4, offset: 9 }, 0.4],
    [{ index: 7, offset: 2 }, 0.7],
    [{ index: 4, offset: 9 }, 0.4]
  ] as const) {
    saver.note(anchor, read);
    saver.flush();
    await Promise.resolve();
  }
  expect(saved).toEqual([
    { anchor: { index: 4, offset: 9 }, read: 0.4 },
    { anchor: { index: 7, offset: 2 }, read: 0.7 },
    { anchor: { index: 4, offset: 9 }, read: 0.4 }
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

test('readPercent floors, clamps to 0..100, and treats non-finite values as 0', () => {
  expect(readPercent(0)).toBe(0);
  expect(readPercent(0.29)).toBe(29);
  expect(readPercent(0.57)).toBe(57);
  expect(readPercent(0.58)).toBe(58);
  expect(readPercent(0.599)).toBe(59);
  expect(readPercent(1)).toBe(100);
  expect(readPercent(-0.25)).toBe(0);
  expect(readPercent(1.5)).toBe(100);
  expect(readPercent(Number.NaN)).toBe(0);
  expect(readPercent(Number.POSITIVE_INFINITY)).toBe(0);
  expect(readPercent(Number.NEGATIVE_INFINITY)).toBe(0);
});

test('flush returns a promise that settles only after an in-flight or newly started save finishes', async () => {
  let resolveSave: ((ok: boolean) => void) | undefined;
  const saver = anchorSaver(
    () =>
      new Promise<boolean>((resolve) => {
        resolveSave = resolve;
      }),
    500
  );

  expect(saver.flush()).toBeUndefined();

  saver.note({ index: 2, offset: 5 }, 0.3);
  const first = saver.flush();
  expect(first).toBeInstanceOf(Promise);

  // Calling flush again while the same save is still in flight returns the in-flight promise
  const second = saver.flush();
  expect(second).toBeInstanceOf(Promise);

  let settled = false;
  void second!.then(() => {
    settled = true;
  });
  await Promise.resolve();
  expect(settled).toBe(false);

  resolveSave!(true);
  await second;
  expect(settled).toBe(true);
  expect(saver.flush()).toBeUndefined();
});
