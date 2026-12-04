import { Data, Effect } from 'effect';
import type { Doc, Origin } from '#lib/document.js';
import { parseAnchor, type Anchor } from '#lib/reader/anchor.js';
import type { DocKey } from './key';

export class LibraryUnavailable extends Data.TaggedError('LibraryUnavailable')<{
  readonly cause: unknown;
}> {}

export class LibraryRequestFailed extends Data.TaggedError(
  'LibraryRequestFailed'
)<{ readonly cause: unknown }> {}

export type LibraryError = LibraryUnavailable | LibraryRequestFailed;

export interface Entry {
  readonly key: DocKey;
  readonly title: string;
  readonly kind: Origin['kind'];
  readonly added: number;
  readonly opened: number;
}

export interface Saved {
  readonly entry: Entry;
  readonly doc: Doc;
  readonly place: Anchor | undefined;
}

const DATABASE = 'clausewise';
const ENTRIES = 'entries';
const DOCS = 'docs';
const PLACES = 'places';
const KINDS = [
  'text',
  'link',
  'file'
] as const satisfies readonly Origin['kind'][];

const parseEntry = (raw: unknown): Entry | undefined => {
  if (typeof raw !== 'object' || raw === null) return undefined;
  const { key, title, kind, added, opened } = raw as Partial<
    Record<keyof Entry, unknown>
  >;
  const known = KINDS.find((option) => option === kind);
  return typeof key === 'string' &&
    typeof title === 'string' &&
    known !== undefined &&
    typeof added === 'number' &&
    typeof opened === 'number'
    ? {
        key: key as DocKey,
        title,
        kind: known,
        added,
        opened
      }
    : undefined;
};

const parseDoc = (raw: unknown): Doc | undefined =>
  typeof raw === 'object' &&
  raw !== null &&
  'title' in raw &&
  typeof raw.title === 'string' &&
  'sections' in raw &&
  Array.isArray(raw.sections)
    ? (raw as Doc)
    : undefined;

export const byRecent = (entries: readonly Entry[]): Entry[] =>
  entries.toSorted((first, second) => second.opened - first.opened);

let connection: Promise<IDBDatabase> | undefined;
let ready: IDBDatabase | undefined;

const connect = () =>
  new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(DATABASE, 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore(ENTRIES, { keyPath: 'key' });
      request.result.createObjectStore(DOCS);
      request.result.createObjectStore(PLACES);
    };
    request.onsuccess = () => {
      const database = request.result;
      database.onversionchange = () => {
        database.close();
        connection = undefined;
        ready = undefined;
      };
      ready = database;
      resolve(database);
    };
    request.onerror = () => reject(request.error);
  });

const database = Effect.suspend(() =>
  ready === undefined
    ? Effect.tryPromise({
        try: () =>
          (connection ??= connect().catch((error: unknown) => {
            connection = undefined;
            throw error;
          })),
        catch: (cause) => new LibraryUnavailable({ cause })
      })
    : Effect.succeed(ready)
);

type Stores = {
  readonly entries: IDBObjectStore;
  readonly docs: IDBObjectStore;
  readonly places: IDBObjectStore;
};

const transaction = <A>(
  mode: IDBTransactionMode,
  work: (stores: Stores) => () => A
): Effect.Effect<A, LibraryError> =>
  Effect.flatMap(database, (opened) =>
    Effect.callback<A, LibraryRequestFailed>((resume) => {
      try {
        const run = opened.transaction([ENTRIES, DOCS, PLACES], mode);
        const result = work({
          entries: run.objectStore(ENTRIES),
          docs: run.objectStore(DOCS),
          places: run.objectStore(PLACES)
        });
        run.oncomplete = () => resume(Effect.sync(result));
        run.onabort = () =>
          resume(Effect.fail(new LibraryRequestFailed({ cause: run.error })));
      } catch (cause) {
        resume(Effect.fail(new LibraryRequestFailed({ cause })));
      }
    })
  );

const readSaved = <A>(
  { entries, docs, places }: Stores,
  key: DocKey,
  then: (saved: Saved | undefined) => A
) => {
  let outcome: { readonly value: A } | undefined;
  const entry = entries.get(key);
  const doc = docs.get(key);
  const place = places.get(key);
  place.onsuccess = () => {
    const [parsedEntry, parsedDoc] = [
      parseEntry(entry.result),
      parseDoc(doc.result)
    ];
    outcome = {
      value: then(
        parsedEntry &&
          parsedDoc && {
            entry: parsedEntry,
            doc: parsedDoc,
            place: parseAnchor(place.result)
          }
      )
    };
  };
  return () => outcome?.value;
};

const touch = (entries: IDBObjectStore, saved: Saved, now: number): Saved => {
  const entry = { ...saved.entry, opened: now };
  entries.put(entry);
  return { ...saved, entry };
};

let persistRequested = false;

const persist = Effect.sync(() => {
  if (persistRequested) return;
  persistRequested = true;
  navigator.storage?.persist?.().catch(() => false);
});

export const list: Effect.Effect<Entry[], LibraryError> = transaction(
  'readonly',
  ({ entries }) => {
    const all = entries.getAll();
    return () =>
      byRecent(all.result.flatMap((raw: unknown) => parseEntry(raw) ?? []));
  }
);

export const open = (
  key: DocKey,
  now: number
): Effect.Effect<Saved | undefined, LibraryError> =>
  transaction('readwrite', (stores) =>
    readSaved(
      stores,
      key,
      (saved) => saved && touch(stores.entries, saved, now)
    )
  );

export const keep = (
  key: DocKey,
  doc: Doc,
  now: number
): Effect.Effect<Saved, LibraryError> =>
  transaction('readwrite', (stores) => {
    const fresh: Saved = {
      entry: {
        key,
        title: doc.title,
        kind: doc.origin.kind,
        added: now,
        opened: now
      },
      doc,
      place: undefined
    };
    const kept = readSaved(stores, key, (saved) => {
      if (saved !== undefined) return touch(stores.entries, saved, now);
      stores.entries.put(fresh.entry);
      stores.docs.put(doc, key);
      return fresh;
    });
    return () => kept() ?? fresh;
  }).pipe(Effect.tap(() => persist));

export const savePlace = (
  key: DocKey,
  place: Anchor
): Effect.Effect<void, LibraryError> =>
  transaction('readwrite', ({ places }) => {
    places.put(place, key);
    return () => undefined;
  });

export const remove = (
  key: DocKey
): Effect.Effect<Saved | undefined, LibraryError> =>
  transaction('readwrite', (stores) => {
    const removed = readSaved(stores, key, (saved) => saved);
    stores.entries.delete(key);
    stores.docs.delete(key);
    stores.places.delete(key);
    return removed;
  });

export const restore = ({
  entry,
  doc,
  place
}: Saved): Effect.Effect<void, LibraryError> =>
  transaction('readwrite', ({ entries, docs, places }) => {
    entries.put(entry);
    docs.put(doc, entry.key);
    if (place !== undefined) places.put(place, entry.key);
    return () => undefined;
  });

export const run = <A>(
  effect: Effect.Effect<A, LibraryError>
): Promise<A | undefined> =>
  Effect.runPromise(effect.pipe(Effect.orElseSucceed(() => undefined)));
