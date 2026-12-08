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
  readonly saved: Saved;
  readonly aliases: readonly DocKey[];
}

export interface Listed {
  readonly key: DocKey;
  readonly id: string;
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
    let settled = false;
    const settle = (then: () => void) => {
      if (settled) return false;
      settled = true;
      then();
      return true;
    };
    request.onupgradeneeded = () => {
      request.result.createObjectStore(ENTRIES, { keyPath: 'key' });
      request.result.createObjectStore(DOCS);
      request.result.createObjectStore(PLACES);
      request.result
        .createObjectStore(ALIASES, { keyPath: 'from' })
        .createIndex(ALIAS_TARGET, ALIAS_TARGET);
    };
    request.onblocked = () => {
      settle(() =>
        reject(
          new DOMException('Library database open was blocked.', 'AbortError')
        )
      );
    };
    request.onsuccess = () => {
      const database = request.result;
      if (
        !settle(() => {
          database.onversionchange = () => forget(database);
          database.onclose = () => forget(database);
          ready = database;
          resolve(database);
        })
      )
        database.close();
    };
    request.onerror = () => {
      settle(() => reject(request.error));
    };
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

const isStale = (cause: unknown) =>
  cause instanceof DOMException && STALE_CONNECTION.has(cause.name);

const failed = (database: IDBDatabase, cause: unknown) => {
  if (isStale(cause)) forget(database);
  return Effect.fail(new LibraryRequestFailed({ cause }));
};

const lostConnection = (error: LibraryError) =>
  error._tag === 'LibraryRequestFailed' && isStale(error.cause);

const startTransaction = (
  opened: IDBDatabase,
  mode: IDBTransactionMode,
  strict: boolean
) => {
  if (!strict) return opened.transaction(STORES, mode);
  try {
    return opened.transaction(STORES, mode, { durability: 'strict' });
  } catch (cause) {
    if (isStale(cause)) throw cause;
    return opened.transaction(STORES, mode);
  }
};

const transaction = <A>(
  mode: IDBTransactionMode,
  work: (stores: Stores) => () => A,
  options?: { readonly strict?: boolean }
): Effect.Effect<A, LibraryError> => {
  const strict = options?.strict === true;
  const once = Effect.flatMap(database, (opened) =>
    Effect.callback<A, LibraryRequestFailed>((resume) => {
      let run: IDBTransaction | undefined;
      try {
        const started = startTransaction(opened, mode, strict);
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
  return Effect.catchIf(once, lostConnection, () => once);
};

type StoredRecord =
  | { readonly state: 'missing' }
  | { readonly state: 'valid'; readonly saved: Saved }
  | { readonly state: 'corrupt' };

const readRecord = <A>(
  { entries, docs, places }: Stores,
  key: DocKey,
  then: (record: StoredRecord) => A
) => {
  let outcome: { readonly value: A } | undefined;
  const entry = entries.get(key);
  const doc = docs.get(key);
  const place = places.get(key);
  place.onsuccess = () => {
    if (entry.result === undefined && doc.result === undefined) {
      outcome = { value: then({ state: 'missing' }) };
      return;
    }
    const [parsedEntry, parsedDoc] = [
      parseEntry(entry.result),
      parseDoc(doc.result)
    ];
    outcome = {
      value: then(
        parsedEntry && parsedDoc
          ? {
              state: 'valid',
              saved: {
                entry: parsedEntry,
                doc: parsedDoc,
                place: parseAnchor(place.result)
              }
            }
          : { state: 'corrupt' }
      )
    };
  };
  return () => outcome?.value;
};

const readSaved = <A>(
  stores: Stores,
  key: DocKey,
  then: (saved: Saved | undefined) => A
) =>
  readRecord(stores, key, (record) =>
    then(record.state === 'valid' ? record.saved : undefined)
  );

const aliasTarget = (raw: unknown): DocKey | undefined =>
  typeof raw === 'object' &&
  raw !== null &&
  ALIAS_TARGET in raw &&
  typeof raw[ALIAS_TARGET] === 'string'
    ? (raw[ALIAS_TARGET] as DocKey)
    : undefined;

const savedKey = <A>(
  { entries, aliases }: Stores,
  key: DocKey,
  then: (target: DocKey) => () => A
) => {
  let read: (() => A) | undefined;
  const exact = entries.getKey(key);
  exact.onsuccess = () => {
    if (exact.result !== undefined) {
      read = then(key);
      return;
    }
    const alias = aliases.get(key);
    alias.onsuccess = () => {
      read = then(aliasTarget(alias.result) ?? key);
    };
  };
  return () => read?.();
};

const putAlias = (
  { entries, aliases }: Stores,
  from: DocKey,
  key: DocKey,
  replace: boolean
) => {
  const alias = aliases.getKey(from);
  const entry = entries.getKey(from);
  entry.onsuccess = () => {
    if (entry.result === undefined && (replace || alias.result === undefined))
      aliases.put({ from, key });
  };
};

const touch = (entries: IDBObjectStore, saved: Saved, now: number): Saved => {
  const entry = { ...saved.entry, opened: now };
  entries.put(entry);
  return { ...saved, entry };
};

let persisted = false;
let persisting: Promise<void> | undefined;

const persist = Effect.sync(() => {
  if (persisted || persisting !== undefined) return;
  const request = navigator.storage?.persist;
  if (typeof request !== 'function') return;
  try {
    persisting = Promise.resolve(request.call(navigator.storage))
      .then(
        (granted) => {
          if (granted) persisted = true;
        },
        () => {}
      )
      .finally(() => {
        persisting = undefined;
      });
  } catch {
    persisting = undefined;
  }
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
    savedKey(stores, key, (target) =>
      readSaved(
        stores,
        target,
        (saved) => saved && touch(stores.entries, saved, now)
      )
    )
  );

const touchLater = (saved: Saved, now: number) =>
  transaction('readwrite', ({ entries }) => {
    const current = entries.get(saved.entry.key);
    current.onsuccess = () => {
      if (parseEntry(current.result)?.id === saved.entry.id)
        entries.put({ ...(current.result as object), opened: now });
    };
    return () => undefined;
  });

export const openSaved = (
  key: DocKey,
  now: number
): Effect.Effect<Saved | undefined, LibraryError> =>
  transaction('readonly', (stores) =>
    readSaved(stores, key, (saved) => saved)
  ).pipe(
    Effect.tap((saved) =>
      saved === undefined ? Effect.void : Effect.ignore(touchLater(saved, now))
    )
  );

export const keep = (
  key: DocKey,
  requested: DocKey,
  doc: Doc,
  now: number
): Effect.Effect<Saved, LibraryError> =>
  transaction(
    'readwrite',
    (stores) => {
      const fresh: Saved = {
        entry: {
          key,
          id: crypto.randomUUID(),
          title: doc.title,
          kind: doc.origin.kind,
          added: now,
          opened: now
        },
        doc,
        place: undefined
      };
      const kept = readRecord(stores, key, (record): Saved | undefined => {
        if (record.state === 'corrupt') return undefined;
        stores.aliases.delete(key);
        if (requested !== key) putAlias(stores, requested, key, true);
        if (record.state === 'valid')
          return touch(stores.entries, record.saved, now);
        stores.entries.put(fresh.entry);
        stores.docs.put(doc, key);
        stores.places.delete(key);
        return fresh;
      });
      return () => kept();
    },
    { strict: true }
  ).pipe(
    Effect.flatMap((saved) =>
      saved === undefined
        ? Effect.fail(
            new LibraryRequestFailed({
              cause: new Error('Existing library record is unreadable.')
            })
          )
        : Effect.succeed(saved)
    ),
    Effect.tap(() => persist)
  );

export const alias = (
  from: DocKey,
  key: DocKey,
  id: string
): Effect.Effect<void, LibraryError> =>
  transaction('readwrite', (stores) => {
    const entry = stores.entries.get(key);
    entry.onsuccess = () => {
      if (parseEntry(entry.result)?.id === id)
        putAlias(stores, from, key, true);
    };
    return () => undefined;
  });

export const savePlace = (
  key: DocKey,
  id: string,
  place: Anchor,
  read: number
): Effect.Effect<boolean, LibraryError> =>
  transaction('readwrite', ({ entries, places }) => {
    let written = false;
    const entry = entries.get(key);
    entry.onsuccess = () => {
      const saved = parseEntry(entry.result);
      if (saved?.id !== id) return;
      places.put(place, key);
      entries.put({ ...saved, read });
      written = true;
    };
    return () => written;
  });

export const remove = (
  listed: readonly Listed[]
): Effect.Effect<Removed[], LibraryError> =>
  transaction(
    'readwrite',
    (stores) => {
      const removed: Removed[] = [];
      for (const { key, id } of listed) {
        const entry = stores.entries.get(key);
        entry.onsuccess = () => {
          if (parseEntry(entry.result)?.id !== id) return;
          const saved = readSaved(stores, key, (found) => found);
          const aliases = stores.aliases.index(ALIAS_TARGET).getAllKeys(key);
          stores.entries.delete(key);
          stores.docs.delete(key);
          stores.places.delete(key);
          aliases.onsuccess = () => {
            for (const from of aliases.result) stores.aliases.delete(from);
            const found = saved();
            if (found !== undefined)
              removed.push({
                saved: found,
                aliases: aliases.result as DocKey[]
              });
          };
        };
      }
      return () => removed;
    },
    { strict: true }
  );

export const restore = (
  removed: readonly Removed[]
): Effect.Effect<number, LibraryError> =>
  transaction(
    'readwrite',
    (stores) => {
      let restored = 0;
      for (const { saved, aliases } of removed) {
        const { entry, doc, place } = saved;
        const existingEntry = stores.entries.getKey(entry.key);
        const existingDoc = stores.docs.getKey(entry.key);
        existingDoc.onsuccess = () => {
          if (
            existingEntry.result !== undefined ||
            existingDoc.result !== undefined
          )
            return;
          stores.aliases.delete(entry.key);
          stores.entries.put(entry);
          stores.docs.put(doc, entry.key);
          if (place !== undefined) stores.places.put(place, entry.key);
          restored += 1;
        };
        for (const from of aliases) putAlias(stores, from, entry.key, false);
      }
      return () => restored;
    },
    { strict: true }
  );

export type Outcome<A> =
  | { readonly ok: true; readonly value: A }
  | { readonly ok: false; readonly error: LibraryError };

export const run = <A>(
  effect: Effect.Effect<A, LibraryError>
): Promise<Outcome<A>> =>
  Effect.runPromise(
    Effect.match(effect, {
      onSuccess: (value) => ({ ok: true, value }) as const,
      onFailure: (error) => ({ ok: false, error }) as const
    })
  );
