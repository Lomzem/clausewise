import type { DocKey } from '#lib/library/key.js';
import { parseAnchor, type Anchor } from '#lib/reader/anchor.js';

export const READING_CHECKPOINT_KEY = 'clausewise:reading';

export interface ReadingCheckpoint {
  readonly key: DocKey;
  readonly id: string;
  readonly place: Anchor;
  readonly read: number | undefined;
}

const parseStored = (): Record<string, unknown> | undefined => {
  try {
    const raw = sessionStorage.getItem(READING_CHECKPOINT_KEY);
    if (raw === null) return undefined;
    const parsed: unknown = JSON.parse(raw);
    return typeof parsed === 'object' && parsed !== null
      ? (parsed as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
};

export const saveCheckpoint = (
  key: DocKey,
  id: string,
  place: Anchor,
  read?: number
): void => {
  try {
    sessionStorage.setItem(
      READING_CHECKPOINT_KEY,
      JSON.stringify({
        key,
        id,
        ...place,
        ...(read === undefined ? {} : { read })
      })
    );
  } catch {
    return;
  }
};

export const markCheckpointClosed = (key: DocKey, id: string): void => {
  const stored = parseStored();
  if (stored === undefined || stored.key !== key || stored.id !== id) return;
  try {
    sessionStorage.setItem(
      READING_CHECKPOINT_KEY,
      JSON.stringify({ ...stored, closed: true })
    );
  } catch {
    return;
  }
};

export const forgetCheckpoint = (): void => {
  try {
    sessionStorage.removeItem(READING_CHECKPOINT_KEY);
  } catch {
    return;
  }
};

export const forgetClosedCheckpoint = (key: DocKey, id: string): void => {
  const stored = parseStored();
  if (
    stored === undefined ||
    stored.closed !== true ||
    stored.key !== key ||
    stored.id !== id
  )
    return;
  forgetCheckpoint();
};

export const clearClosedCheckpoint = (): void => {
  const stored = parseStored();
  if (stored?.closed === true) forgetCheckpoint();
};

export const readCheckpoint = (): ReadingCheckpoint | undefined => {
  const stored = parseStored();
  if (stored === undefined || stored.closed === true) return undefined;
  const { key, id, read } = stored;
  const place = parseAnchor(stored);
  const validRead =
    typeof read === 'number' && Number.isFinite(read) && read >= 0 && read <= 1
      ? read
      : undefined;
  return typeof key === 'string' &&
    typeof id === 'string' &&
    place !== undefined
    ? { key: key as DocKey, id, place, read: validRead }
    : undefined;
};
