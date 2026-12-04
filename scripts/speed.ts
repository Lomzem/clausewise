import { expect } from 'bun:test';

const ROUNDS = 5;

const elapsed = (run: () => unknown): number => {
  const started = performance.now();
  run();
  return performance.now() - started;
};

const median = (times: readonly number[]): number =>
  times.toSorted((a, b) => a - b)[Math.floor(times.length / 2)]!;

const interleavedMedians = (
  measured: () => unknown,
  baseline: () => unknown
) => {
  const base: number[] = [];
  const time: number[] = [];
  for (let round = 0; round < ROUNDS; round += 1) {
    base.push(elapsed(baseline));
    time.push(elapsed(measured));
  }
  return { time: median(time), base: median(base) };
};

const measureRatio = (
  label: string,
  measured: () => unknown,
  baseline: () => unknown,
  limit: number
): number => {
  baseline();
  measured();
  let ratio = Infinity;
  for (const attempt of [1, 2]) {
    const { time, base } = interleavedMedians(measured, baseline);
    ratio = time / base;
    console.info(
      `${label}: ${time.toFixed(2)} ms against ${base.toFixed(2)} ms, ratio ${ratio.toFixed(2)} (limit ${limit}, attempt ${attempt})`
    );
    if (ratio < limit) break;
  }
  return ratio;
};

export const expectRatioBelow = (
  label: string,
  measured: () => unknown,
  baseline: () => unknown,
  limit: number
) => {
  expect(measureRatio(label, measured, baseline, limit)).toBeLessThan(limit);
};

export const expectLinear = <Input>(
  label: string,
  input: (scale: number) => Input,
  run: (input: Input) => unknown
) => {
  const single = input(1);
  const quadruple = input(4);
  expectRatioBelow(
    `${label}, four times the input against once`,
    () => run(quadruple),
    () => run(single),
    8
  );
};
