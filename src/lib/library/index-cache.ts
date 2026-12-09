import type { Removed } from './library';
import { parseEntry, type Entry } from './records';

export const LIBRARY_INDEX_KEY = 'clausewise:library-index';
export const MAX_CACHED_ENTRIES = 500;

const sortRecent = (entries: readonly Entry[]): Entry[] =>
  entries.toSorted((first, second) => second.opened - first.opened);

export const loadLibraryIndex = (): readonly Entry[] => {
  try {
    const raw = localStorage.getItem(LIBRARY_INDEX_KEY);
    if (raw === null) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const seen = new Set<string>();
    const valid: Entry[] = [];
    for (const item of parsed) {
      const entry = parseEntry(item);
      if (entry === undefined || seen.has(entry.key)) continue;
      seen.add(entry.key);
      valid.push(entry);
      if (valid.length >= MAX_CACHED_ENTRIES) break;
    }
    return sortRecent(valid);
  } catch {
    return [];
  }
};

export const saveLibraryIndex = (entries: readonly Entry[]): void => {
  try {
    if (entries.length === 0) {
      localStorage.removeItem(LIBRARY_INDEX_KEY);
      return;
    }
    localStorage.setItem(
      LIBRARY_INDEX_KEY,
      JSON.stringify(entries.slice(0, MAX_CACHED_ENTRIES))
    );
  } catch {
    return;
  }
};

export const optimisticUpsert = (
  listed: readonly Entry[],
  entry: Entry
): readonly Entry[] =>
  sortRecent([
    entry,
    ...listed.filter(
      (other) => other.key !== entry.key && other.id !== entry.id
    )
  ]);

export const optimisticUpdateRead = (
  listed: readonly Entry[],
  saved: Entry,
  read: number | undefined,
  insertIfMissing: boolean
): readonly Entry[] => {
  const existing = listed.find((other) => other.id === saved.id);
  if (existing === undefined && !insertIfMissing) return listed;
  const base = existing ?? saved;
  const nextRead = read ?? base.read;
  const updated: Entry = {
    ...base,
    ...(nextRead !== undefined ? { read: nextRead } : {})
  };
  return sortRecent([
    updated,
    ...listed.filter(
      (other) => other.id !== updated.id && other.key !== updated.key
    )
  ]);
};

export const optimisticRemove = (
  listed: readonly Entry[],
  ids: ReadonlySet<string>
): readonly Entry[] => listed.filter((other) => !ids.has(other.id));

export const optimisticRestore = (
  listed: readonly Entry[],
  removed: readonly Removed[]
): {
  readonly entries: readonly Entry[];
  readonly addedIds: ReadonlySet<string>;
} => {
  const existingKeys = new Set(listed.map((entry) => entry.key));
  const restored: Entry[] = [];
  const addedIds = new Set<string>();
  for (const item of removed) {
    if (existingKeys.has(item.saved.entry.key)) continue;
    existingKeys.add(item.saved.entry.key);
    restored.push(item.saved.entry);
    addedIds.add(item.saved.entry.id);
  }
  return {
    entries: sortRecent([...listed, ...restored]),
    addedIds
  };
};
