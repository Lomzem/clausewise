import type { LayoutOptions } from '#lib/layout/lines.js';

export const SAMPLE =
  'It was the best of times, it was the worst of times; and we had everything before us, though Holmes said nothing.';

const FILL = 0.88;

export type Metrics = {
  readonly columnPx: number;
  readonly samplePx: number;
  readonly indentPx: number;
};

export const fitOptions = ({
  columnPx,
  samplePx,
  indentPx
}: Metrics): LayoutOptions => {
  const charPx = samplePx / SAMPLE.length;
  return {
    maxChars: Math.max(1, Math.floor((columnPx / charPx) * FILL)),
    indentWidth: Math.max(1, Math.round(indentPx / charPx))
  };
};
