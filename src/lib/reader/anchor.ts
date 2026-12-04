export type Anchor = { readonly index: number; readonly offset: number };

const isCount = (value: unknown): value is number =>
  Number.isSafeInteger(value) && (value as number) >= 0;

export const parseAnchor = (raw: unknown): Anchor | undefined => {
  if (typeof raw !== 'object' || raw === null) return undefined;
  const { index, offset } = raw as Partial<Record<keyof Anchor, unknown>>;
  return isCount(index) && isCount(offset) ? { index, offset } : undefined;
};

const same = (first: Anchor, second: Anchor | undefined) =>
  first.index === second?.index && first.offset === second.offset;

export const anchorSaver = (
  save: (anchor: Anchor) => Promise<boolean>,
  wait: number
) => {
  let committed: Anchor | undefined;
  let saving: Anchor | undefined;
  let pending: Anchor | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const flush = () => {
    clearTimeout(timer);
    timer = undefined;
    const next = pending;
    pending = undefined;
    if (next === undefined || same(next, saving ?? committed)) return;
    saving = next;
    void save(next).then((ok) => {
      if (saving === next) saving = undefined;
      if (ok) committed = next;
    });
  };

  const note = ({ index, offset }: Anchor) => {
    pending = { index, offset };
    timer ??= setTimeout(flush, wait);
  };

  return { note, flush };
};
