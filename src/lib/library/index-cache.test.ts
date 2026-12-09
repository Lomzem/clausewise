import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import {
  LIBRARY_INDEX_KEY,
  loadLibraryIndex,
  MAX_CACHED_ENTRIES,
  optimisticRemove,
  optimisticRestore,
  optimisticUpdateRead,
  optimisticUpsert,
  saveLibraryIndex
} from './index-cache';
import type { DocKey } from './key';
import type { Entry, Removed } from './library';

const makeEntry = (
  name: string,
  opened: number,
  read?: number,
  id: string = `id-${name}`
): Entry => ({
  key: `text:${name}` as DocKey,
  id,
  title: name,
  kind: 'text',
  added: 100,
  opened,
  ...(read !== undefined ? { read } : {})
});

const makeRemoved = (entry: Entry): Removed => ({
  saved: {
    entry,
    doc: {
      title: entry.title,
      origin: { kind: 'text' },
      sections: [{ title: undefined, paragraphs: ['Hello.'] }]
    },
    place: undefined
  },
  aliases: []
});

describe('library index cache', () => {
  const store = new Map<string, string>();
  const originalDescriptor = Object.getOwnPropertyDescriptor(
    globalThis,
    'localStorage'
  );

  beforeEach(() => {
    store.clear();
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: {
        getItem: (key: string) => store.get(key) ?? null,
        setItem: (key: string, value: string) => {
          store.set(key, value);
        },
        removeItem: (key: string) => {
          store.delete(key);
        }
      }
    });
  });

  afterEach(() => {
    if (originalDescriptor !== undefined) {
      Object.defineProperty(globalThis, 'localStorage', originalDescriptor);
    } else {
      Reflect.deleteProperty(globalThis, 'localStorage');
    }
  });

  test('saves, loads, validates, deduplicates, and sorts entries by most recently opened', () => {
    const older = makeEntry('older', 100, 0.25);
    const newer = makeEntry('newer', 300, 0.8);
    saveLibraryIndex([older, newer]);

    expect(loadLibraryIndex()).toEqual([newer, older]);

    store.set(
      LIBRARY_INDEX_KEY,
      JSON.stringify([
        older,
        { broken: true },
        older,
        newer,
        { ...makeEntry('bad-read', 400), read: 99 }
      ])
    );

    const loaded = loadLibraryIndex();
    expect(loaded.map((entry) => entry.key)).toEqual([
      'text:bad-read' as DocKey,
      'text:newer' as DocKey,
      'text:older' as DocKey
    ]);
    expect(loaded[0]?.read).toBeUndefined();
  });

  test('caps persisted and loaded entries at MAX_CACHED_ENTRIES and clears key when empty', () => {
    const many = Array.from({ length: MAX_CACHED_ENTRIES + 25 }, (_, index) =>
      makeEntry(`doc-${String(index)}`, index)
    );
    saveLibraryIndex(many);
    expect(loadLibraryIndex()).toHaveLength(MAX_CACHED_ENTRIES);

    saveLibraryIndex([]);
    expect(store.has(LIBRARY_INDEX_KEY)).toBe(false);
    expect(loadLibraryIndex()).toEqual([]);
  });

  test('fails safely when localStorage throws or holds invalid JSON', () => {
    store.set(LIBRARY_INDEX_KEY, '{not json');
    expect(loadLibraryIndex()).toEqual([]);

    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      get() {
        throw new DOMException('Blocked', 'SecurityError');
      }
    });
    expect(loadLibraryIndex()).toEqual([]);
    expect(() => saveLibraryIndex([makeEntry('a', 10)])).not.toThrow();
  });

  test('optimisticUpsert inserts or replaces entries using their real opened timestamp', () => {
    const first = makeEntry('first', 300, 0.1);
    const second = makeEntry('second', 200, 0.2);
    const reopenedSecond = { ...second, opened: 500 };
    expect(optimisticUpsert([first, second], reopenedSecond)).toEqual([
      reopenedSecond,
      first
    ]);

    const brandNew = makeEntry('third', 400, 0.5);
    const withNew = optimisticUpsert([reopenedSecond, first], brandNew);
    expect(withNew.map((entry) => entry.title)).toEqual([
      'second',
      'third',
      'first'
    ]);
    expect(withNew[1]?.opened).toBe(400);
  });

  test('optimisticUpdateRead updates read progress without fabricating opened or resurrecting deleted entries', () => {
    const first = makeEntry('first', 300, 0.1);
    const second = makeEntry('second', 200, 0.2);

    // Matching id updates read while preserving original opened timestamp and sort order
    const updated = optimisticUpdateRead([first, second], second, 0.75, false);
    expect(updated).toEqual([first, { ...second, opened: 200, read: 0.75 }]);

    // Missing id when list is loaded (deleted in another tab or replaced with newer id) is ignored
    const deleted = makeEntry('gone', 900, 0.5);
    expect(optimisticUpdateRead([first, second], deleted, 0.8, false)).toEqual([
      first,
      second
    ]);

    // Missing id when list is not yet loaded inserts with its real opened timestamp
    const inserted = optimisticUpdateRead([first], deleted, 0.8, true);
    expect(inserted).toEqual([{ ...deleted, opened: 900, read: 0.8 }, first]);
  });

  test('optimisticRemove filters by id so removing a stale copy keeps a newer replacement with the same key', () => {
    const newer = makeEntry('doc', 500, 0.2, 'id-new');
    const other = makeEntry('other', 400, 0.1, 'id-other');

    expect(optimisticRemove([newer, other], new Set(['id-stale']))).toEqual([
      newer,
      other
    ]);
    expect(optimisticRemove([newer, other], new Set(['id-new']))).toEqual([
      other
    ]);
  });

  test('optimisticRestore tracks addedIds so failed undo rollback preserves concurrent changes', () => {
    const kept = makeEntry('kept', 200, 0.4);
    const removedOld = makeEntry('old', 100);
    const removedNew = makeEntry('new', 300, 0.9);
    const conflicting = makeEntry('kept', 999, 0.1, 'id-kept-old');

    const { entries, addedIds } = optimisticRestore(
      [kept],
      [
        makeRemoved(removedOld),
        makeRemoved(removedNew),
        makeRemoved(conflicting)
      ]
    );
    expect(entries).toEqual([removedNew, kept, removedOld]);
    expect([...addedIds].toSorted()).toEqual(['id-new', 'id-old']);

    // Simulate a concurrent addition arriving while restore was in flight
    const concurrent = makeEntry('concurrent', 400);
    const withConcurrent = optimisticUpsert(entries, concurrent);

    // Rolling back only addedIds preserves both kept and concurrent entries
    const rolledBack = optimisticRemove(withConcurrent, addedIds);
    expect(rolledBack).toEqual([concurrent, kept]);
  });
});
