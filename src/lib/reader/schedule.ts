export type Viewport = {
  readonly start: number;
  readonly top: number;
  readonly end: number;
};

export type Batch = {
  readonly indices: readonly number[];
  readonly near: boolean;
};

export const NEAR_BUDGET = 4_000;
export const FAR_BUDGET = 12_000;

function* priorityOrder(count: number, { start, top, end }: Viewport) {
  for (let index = top; index < end; index += 1) yield index;
  for (let index = top - 1; index >= start; index -= 1) yield index;
  for (let index = end; index < count; index += 1) yield index;
  for (let index = start - 1; index >= 0; index -= 1) yield index;
}

export const nextBatch = (
  lengths: readonly number[],
  viewport: Viewport,
  isDone: (index: number) => boolean
): Batch | undefined => {
  const isNear = (index: number) =>
    index >= viewport.start && index < viewport.end;
  const indices: number[] = [];
  let near = false;
  let chars = 0;
  for (const index of priorityOrder(lengths.length, viewport)) {
    if (isDone(index)) continue;
    if (indices.length === 0) near = isNear(index);
    else if (isNear(index) !== near) break;
    indices.push(index);
    chars += lengths[index]!;
    if (chars >= (near ? NEAR_BUDGET : FAR_BUDGET)) break;
  }
  return indices.length === 0 ? undefined : { indices, near };
};
