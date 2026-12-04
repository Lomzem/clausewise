import type { Doc } from '#lib/document.js';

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
      committed = ok ? next : undefined;
    });
  };

  const note = ({ index, offset }: Anchor) => {
    pending = { index, offset };
    timer ??= setTimeout(flush, wait);
  };

  return { note, flush };
};

export const shareOf = ({ sections }: Doc) => {
  const before = [0];
  for (const { paragraphs } of sections)
    for (const paragraph of paragraphs)
      before.push(before.at(-1)! + paragraph.replace(/\s/g, '').length);
  const total = before.at(-1)!;
  return ({ index, offset }: Anchor): number => {
    if (total === 0) return 0;
    const start = before[Math.min(index, before.length - 1)]!;
    const end = before[Math.min(index + 1, before.length - 1)]!;
    return Math.min(1, (start + Math.min(offset, end - start)) / total);
  };
};
