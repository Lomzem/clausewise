import { expect } from 'bun:test';

export const medianTime = (run: () => unknown): number => {
  const times = [0, 0, 0].map(() => {
    const started = performance.now();
    run();
    return performance.now() - started;
  });
  return times.sort((a, b) => a - b)[1]!;
};

export const expectRatioBelow = (
  label: string,
  measured: () => unknown,
  baseline: () => unknown,
  limit: number
) => {
  const time = medianTime(measured);
  const base = medianTime(baseline);
  console.info(
    `${label}: ${time.toFixed(2)} ms against ${base.toFixed(2)} ms, ratio ${(time / base).toFixed(2)} (limit ${limit})`
  );
  expect(time / base).toBeLessThan(limit);
};

export const expectLinear = <Input>(
  label: string,
  input: (scale: number) => Input,
  run: (input: Input) => unknown
) => {
  const single = input(1);
  const double = input(2);
  expectRatioBelow(
    `${label}, twice the input against once`,
    () => run(double),
    () => run(single),
    3
  );
};
