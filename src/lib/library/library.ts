import { Data, Effect } from 'effect';
import type { Doc } from '#lib/document.js';
import { parseAnchor, type Anchor } from '#lib/reader/anchor.js';
import type { DocKey } from './key';
import { parseDoc, parseEntry, type Entry } from './records';

export type { Entry } from './records';

export class LibraryUnavailable extends Data.TaggedError('LibraryUnavailable')<{
  readonly cause: unknown;
}> {}

export class LibraryRequestFailed extends Data.TaggedError(
  'LibraryRequestFailed'
)<{ readonly cause: unknown }> {}

export type LibraryError = LibraryUnavailable | LibraryRequestFailed;

export interface Saved {
  readonly entry: Entry;
  readonly doc: Doc;
  readonly place: Anchor | undefined;
}

export interface Removed {
  readonly saved: Saved | undefined;
  readonly aliases: readonly DocKey[];
}

const DATABASE = 'clausewise';
const ENTRIES = 'entries';
const DOCS = 'docs';
const PLACES = 'places';
const ALIASES = 'aliases';
const ALIAS_TARGET = 'key';
const STORES = [ENTRIES, DOCS, PLACES, ALIASES];
const STALE_CONNECTION = new Set(['InvalidStateError', 'UnknownError']);

export const byRecent = (entries: readonly Entry[]): Entry[] =>
  entries.toSorted((first, second) => second.opened - first.opened);

let connection: Promise<IDBDatabase> | undefined;
let ready: IDBDatabase | undefined;

const forget = (database: IDBDatabase) => {
  database.close();
  if (ready !== database) return;
  ready = undefined;
  connection = undefined;
};

const connect = () =>
  new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(DATABASE, 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore(ENTRIES, { keyPath: 'key' });
      request.result.createObjectStore(DOCS);
      request.result.createObjectStore(PLACES);
      request.result
        .createObjectStore(ALIASES, { keyPath: 'from' })
        .createIndex(ALIAS_TARGET, ALIAS_TARGET);
    };
    request.onsuccess = () => {
      const database = request.result;
      database.onversionchange = () => forget(database);
      database.onclose = () => forget(database);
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
  readonly aliases: IDBObjectStore;
};

const failed = (database: IDBDatabase, cause: unknown) => {
  if (cause instanceof DOMException && STALE_CONNECTION.has(cause.name))
    forget(database);
  return Effect.fail(new LibraryRequestFailed({ cause }));
};

const transaction = <A>(
  mode: IDBTransactionMode,
  work: (stores: Stores) => () => A
): Effect.Effect<A, LibraryError> =>
  Effect.flatMap(database, (opened) =>
    Effect.callback<A, LibraryRequestFailed>((resume) => {
      let run: IDBTransaction | undefined;
      try {
        const started = opened.transaction(STORES, mode);
        run = started;
        const result = work({
          entries: started.objectStore(ENTRIES),
          docs: started.objectStore(DOCS),
          places: started.objectStore(PLACES),
          aliases: started.objectStore(ALIASES)
        });
        started.oncomplete = () => resume(Effect.sync(result));
        started.onabort = () => resume(failed(opened, started.error));
      } catch (cause) {
        run?.abort();
        resume(failed(opened, cause));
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

const aliasTarget = (raw: unknown): DocKey | undefined =>
  typeof raw === 'object' &&
  raw !== null &&
  ALIAS_TARGET in raw &&
  typeof raw[ALIAS_TARGET] === 'string'
    ? (raw[ALIAS_TARGET] as DocKey)
    : undefined;

const followAlias = <A>(
  aliases: IDBObjectStore,
  key: DocKey,
  then: (target: DocKey) => () => A
) => {
  let read: (() => A) | undefined;
  const alias = aliases.get(key);
  alias.onsuccess = () => {
    read = then(aliasTarget(alias.result) ?? key);
  };
  return () => read?.();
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
    followAlias(stores.aliases, key, (target) =>
      readSaved(
        stores,
        target,
        (saved) => saved && touch(stores.entries, saved, now)
      )
    )
  );

export const keep = (
  key: DocKey,
  requested: DocKey,
  doc: Doc,
  now: number
): Effect.Effect<Saved, LibraryError> =>
  transaction('readwrite', (stores) => {
    if (requested !== key) stores.aliases.put({ from: requested, key });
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
      stores.places.delete(key);
      return fresh;
    });
    return () => kept() ?? fresh;
  }).pipe(Effect.tap(() => persist));

export const savePlace = (
  key: DocKey,
  place: Anchor
): Effect.Effect<void, LibraryError> =>
  transaction('readwrite', ({ entries, places }) => {
    const entry = entries.get(key);
    entry.onsuccess = () => {
      if (entry.result !== undefined) places.put(place, key);
    };
    return () => undefined;
  });

export const remove = (key: DocKey): Effect.Effect<Removed, LibraryError> =>
  transaction('readwrite', (stores) => {
    const saved = readSaved(stores, key, (found) => found);
    const aliases = stores.aliases.index(ALIAS_TARGET).getAllKeys(key);
    stores.entries.delete(key);
    stores.docs.delete(key);
    stores.places.delete(key);
    aliases.onsuccess = () => {
      for (const from of aliases.result) stores.aliases.delete(from);
    };
    return () => ({ saved: saved(), aliases: aliases.result as DocKey[] });
  });

export const restore = ({
  saved,
  aliases
}: Removed): Effect.Effect<void, LibraryError> =>
  transaction('readwrite', (stores) => {
    if (saved === undefined) return () => undefined;
    const { entry, doc, place } = saved;
    stores.entries.put(entry);
    stores.docs.put(doc, entry.key);
    if (place !== undefined) stores.places.put(place, entry.key);
    for (const from of aliases) stores.aliases.put({ from, key: entry.key });
    return () => undefined;
  });

export const run = <A>(
  effect: Effect.Effect<A, LibraryError>
): Promise<A | undefined> =>
  Effect.runPromise(effect.pipe(Effect.orElseSucceed(() => undefined)));
