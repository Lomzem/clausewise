import type { Doc } from '#lib/document.js';

export type Anchor = { readonly index: number; readonly offset: number };

const isCount = (value: unknown): value is number =>
  Number.isSafeInteger(value) && (value as number) >= 0;

export const parseAnchor = (raw: unknown): Anchor | undefined => {
  if (typeof raw !== 'object' || raw === null) return undefined;
  const { index, offset } = raw as Partial<Record<keyof Anchor, unknown>>;
  return isCount(index) && isCount(offset) ? { index, offset } : undefined;
};

type Recorded = { readonly anchor: Anchor; readonly read: number };

const same = (first: Recorded, second: Recorded | undefined) =>
  first.anchor.index === second?.anchor.index &&
  first.anchor.offset === second.anchor.offset &&
  first.read === second.read;

export const anchorSaver = (
  save: (anchor: Anchor, read: number) => Promise<boolean>,
  wait: number
) => {
  let committed: Recorded | undefined;
  let saving: Recorded | undefined;
  let pending: Recorded | undefined;
  let active: Promise<void> | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const flush = (): Promise<void> | undefined => {
    clearTimeout(timer);
    timer = undefined;
    const next = pending;
    pending = undefined;
    if (next === undefined || same(next, saving ?? committed)) return active;
    saving = next;
    const current = save(next.anchor, next.read).then(
      (ok) => {
        if (saving === next) saving = undefined;
        committed = ok ? next : undefined;
      },
      () => {
        if (saving === next) saving = undefined;
        committed = undefined;
      }
    );
    const tracked = current.finally(() => {
      if (active === tracked) active = undefined;
    });
    active = tracked;
    return tracked;
  };

  const note = ({ index, offset }: Anchor, read: number) => {
    pending = { anchor: { index, offset }, read };
    timer ??= setTimeout(flush, wait);
  };

  return { note, flush };
};

export const readPercent = (read: number): number =>
  Number.isFinite(read)
    ? Math.min(100, Math.max(0, Math.floor(read * 100 + 1e-9)))
    : 0;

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
