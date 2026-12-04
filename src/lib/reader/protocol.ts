import type { LayoutOptions, Line } from '#lib/layout/lines.js';

export type LayoutRequest = {
  readonly texts: readonly string[];
  readonly options: LayoutOptions;
};

export type LayoutResponse = readonly (readonly Line[] | null)[];
