export type Anchor = { readonly index: number; readonly offset: number };

const isCount = (value: unknown): value is number =>
  Number.isSafeInteger(value) && (value as number) >= 0;

export const parseAnchor = (raw: unknown): Anchor | undefined => {
  if (typeof raw !== 'object' || raw === null) return undefined;
  const { index, offset } = raw as Partial<Record<keyof Anchor, unknown>>;
  return isCount(index) && isCount(offset) ? { index, offset } : undefined;
};

export const anchorSaver = (save: (anchor: Anchor) => void, wait: number) => {
  let last: Anchor | undefined;
  let pending: Anchor | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const flush = () => {
    clearTimeout(timer);
    timer = undefined;
    const next = pending;
    pending = undefined;
    if (
      next === undefined ||
      (next.index === last?.index && next.offset === last.offset)
    )
      return;
    last = next;
    save(next);
  };

  const note = ({ index, offset }: Anchor) => {
    pending = { index, offset };
    timer ??= setTimeout(flush, wait);
  };

  return { note, flush };
};
