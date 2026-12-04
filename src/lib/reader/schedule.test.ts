import { expect, test } from 'bun:test';
import { FAR_BUDGET, NEAR_BUDGET, nextBatch, type Viewport } from './schedule';

const drain = (lengths: readonly number[], viewport: Viewport) => {
  const done = new Set<number>();
  const batches: { indices: readonly number[]; near: boolean }[] = [];
  for (;;) {
    const batch = nextBatch(lengths, viewport, (index) => done.has(index));
    if (batch === undefined) return batches;
    batches.push(batch);
    for (const index of batch.indices) done.add(index);
  }
};

test('lays out from the top of the viewport down, then up, then below, then above', () => {
  const lengths = Array.from({ length: 10 }, () => 100);
  const batches = drain(lengths, { start: 3, top: 4, end: 6 });
  expect(batches).toEqual([
    { indices: [4, 5, 3], near: true },
    { indices: [6, 7, 8, 9, 2, 1, 0], near: false }
  ]);
});

test('a batch never mixes near and far paragraphs and stops at its budget', () => {
  const lengths = [NEAR_BUDGET, 1, 1, FAR_BUDGET, 1];
  const batches = drain(lengths, { start: 0, top: 0, end: 3 });
  expect(batches).toEqual([
    { indices: [0], near: true },
    { indices: [1, 2], near: true },
    { indices: [3], near: false },
    { indices: [4], near: false }
  ]);
});

test('skips paragraphs already done and returns nothing when all are done', () => {
  const lengths = [10, 10, 10];
  const viewport = { start: 0, top: 1, end: 2 };
  expect(nextBatch(lengths, viewport, (index) => index !== 2)).toEqual({
    indices: [2],
    near: false
  });
  expect(nextBatch(lengths, viewport, () => true)).toBeUndefined();
});
