import { Data, Effect } from 'effect';
import type { Doc } from '#lib/document.js';
import { parseAnchor, type Anchor } from '#lib/reader/anchor.js';
import type {
  LocalLibrarySnapshot,
  OutboxOp,
  SyncEntryMeta
} from '#lib/sync/types.js';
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
const DATABASE_VERSION = 2;
const ENTRIES = 'entries';
const DOCS = 'docs';
const PLACES = 'places';
const ALIASES = 'aliases';
const SYNC_META = 'syncMeta';
const OUTBOX = 'outbox';
const ALIAS_TARGET = 'key';
const USER_INDEX = 'userId';
const STORES = [ENTRIES, DOCS, PLACES, ALIASES];
const ALL_STORES = [ENTRIES, DOCS, PLACES, ALIASES, SYNC_META, OUTBOX];
const SYNC_STORES = [SYNC_META, OUTBOX];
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

const hasStore = (database: IDBDatabase, name: string) => {
  const names = database.objectStoreNames;
  return typeof names?.contains === 'function' && names.contains(name);
};

const connect = () =>
  new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(DATABASE, DATABASE_VERSION);
    let settled = false;
    const settle = (then: () => void) => {
      if (settled) return false;
      settled = true;
      then();
      return true;
    };
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!hasStore(db, ENTRIES))
        db.createObjectStore(ENTRIES, { keyPath: 'key' });
      if (!hasStore(db, DOCS)) db.createObjectStore(DOCS);
      if (!hasStore(db, PLACES)) db.createObjectStore(PLACES);
      if (!hasStore(db, ALIASES)) {
        db.createObjectStore(ALIASES, { keyPath: 'from' }).createIndex(
          ALIAS_TARGET,
          ALIAS_TARGET
        );
      }
      if (!hasStore(db, SYNC_META)) {
        db.createObjectStore(SYNC_META, { keyPath: 'id' }).createIndex(
          USER_INDEX,
          USER_INDEX
        );
      }
      if (!hasStore(db, OUTBOX)) {
        db.createObjectStore(OUTBOX, { keyPath: 'opId' }).createIndex(
          USER_INDEX,
          USER_INDEX
        );
      }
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

export type SyncStores = {
  readonly syncMeta: IDBObjectStore;
  readonly outbox: IDBObjectStore;
};

export interface AtomicSyncWrite {
  readonly outbox?: readonly OutboxOp[];
  readonly meta?: readonly SyncEntryMeta[];
  readonly deleteMetaIds?: readonly string[];
  readonly cancelOutboxKeys?: {
    readonly userId: string;
    readonly keys: readonly DocKey[];
  };
}

const applyAtomicSyncWrite = (
  stores: SyncStores | undefined,
  write: AtomicSyncWrite | undefined
) => {
  if (stores === undefined || write === undefined) return;
  for (const id of write.deleteMetaIds ?? []) stores.syncMeta.delete(id);
  for (const meta of write.meta ?? []) stores.syncMeta.put(meta);
  const cancel = write.cancelOutboxKeys;
  if (cancel !== undefined && cancel.keys.length > 0) {
    const cancelSet = new Set<DocKey>(cancel.keys);
    const existingReq = stores.outbox.index(USER_INDEX).getAll(cancel.userId);
    existingReq.onsuccess = () => {
      for (const op of existingReq.result as OutboxOp[]) {
        const { payload } = op;
        if (
          payload.kind === 'upsertEntry' ||
          payload.kind === 'upsertPlace' ||
          payload.kind === 'upsertAlias'
        ) {
          if (cancelSet.has(payload.key)) stores.outbox.delete(op.opId);
        } else if (payload.kind === 'restoreEntries') {
          const remaining = payload.items.filter(
            (item) => !cancelSet.has(item.key)
          );
          if (remaining.length === 0) {
            stores.outbox.delete(op.opId);
          } else if (remaining.length !== payload.items.length) {
            stores.outbox.put({
              ...op,
              payload: { ...payload, items: remaining }
            });
          }
        }
      }
      for (const op of write.outbox ?? []) stores.outbox.put(op);
    };
    return;
  }
  for (const op of write.outbox ?? []) stores.outbox.put(op);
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
  storeNames: readonly string[],
  mode: IDBTransactionMode,
  strict: boolean
) => {
  if (!strict) return opened.transaction(storeNames, mode);
  try {
    return opened.transaction(storeNames, mode, { durability: 'strict' });
  } catch (cause) {
    if (isStale(cause)) throw cause;
    return opened.transaction(storeNames, mode);
  }
};

const transaction = <A>(
  mode: IDBTransactionMode,
  work: (stores: Stores, sync?: SyncStores) => () => A,
  options?: { readonly strict?: boolean; readonly withSync?: boolean }
): Effect.Effect<A, LibraryError> => {
  const strict = options?.strict === true;
  const withSync = options?.withSync === true;
  const storeNames = withSync ? ALL_STORES : STORES;
  const once = Effect.flatMap(database, (opened) =>
    Effect.callback<A, LibraryRequestFailed>((resume) => {
      let run: IDBTransaction | undefined;
      try {
        const started = startTransaction(opened, storeNames, mode, strict);
        run = started;
        const syncStores = withSync
          ? {
              syncMeta: started.objectStore(SYNC_META),
              outbox: started.objectStore(OUTBOX)
            }
          : undefined;
        const result = work(
          {
            entries: started.objectStore(ENTRIES),
            docs: started.objectStore(DOCS),
            places: started.objectStore(PLACES),
            aliases: started.objectStore(ALIASES)
          },
          syncStores
        );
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

const syncTransaction = <A>(
  mode: IDBTransactionMode,
  work: (stores: SyncStores) => () => A,
  options?: { readonly strict?: boolean }
): Effect.Effect<A, LibraryError> => {
  const strict = options?.strict === true;
  const once = Effect.flatMap(database, (opened) =>
    Effect.callback<A, LibraryRequestFailed>((resume) => {
      let run: IDBTransaction | undefined;
      try {
        const started = startTransaction(opened, SYNC_STORES, mode, strict);
        run = started;
        const result = work({
          syncMeta: started.objectStore(SYNC_META),
          outbox: started.objectStore(OUTBOX)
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
  now: number,
  buildSyncWrite?: (saved: Saved) => AtomicSyncWrite | undefined
): Effect.Effect<Saved, LibraryError> =>
  transaction(
    'readwrite',
    (stores, syncStores) => {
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
        if (record.state === 'valid') {
          const updated = touch(stores.entries, record.saved, now);
          applyAtomicSyncWrite(syncStores, buildSyncWrite?.(updated));
          return updated;
        }
        stores.entries.put(fresh.entry);
        stores.docs.put(doc, key);
        stores.places.delete(key);
        applyAtomicSyncWrite(syncStores, buildSyncWrite?.(fresh));
        return fresh;
      });
      return () => kept();
    },
    { strict: true, withSync: buildSyncWrite !== undefined }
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
  id: string,
  buildSyncWrite?: () => AtomicSyncWrite | undefined
): Effect.Effect<void, LibraryError> =>
  transaction(
    'readwrite',
    (stores, syncStores) => {
      const entry = stores.entries.get(key);
      entry.onsuccess = () => {
        if (parseEntry(entry.result)?.id === id) {
          putAlias(stores, from, key, true);
          applyAtomicSyncWrite(syncStores, buildSyncWrite?.());
        }
      };
      return () => undefined;
    },
    { withSync: buildSyncWrite !== undefined }
  );

export const savePlace = (
  key: DocKey,
  id: string,
  place: Anchor,
  read: number,
  buildSyncWrite?: () => AtomicSyncWrite | undefined
): Effect.Effect<boolean, LibraryError> =>
  transaction(
    'readwrite',
    ({ entries, places }, syncStores) => {
      let written = false;
      const entry = entries.get(key);
      entry.onsuccess = () => {
        const saved = parseEntry(entry.result);
        if (saved?.id !== id) return;
        places.put(place, key);
        entries.put({ ...saved, read });
        applyAtomicSyncWrite(syncStores, buildSyncWrite?.());
        written = true;
      };
      return () => written;
    },
    { withSync: buildSyncWrite !== undefined }
  );

export const remove = (
  listed: readonly Listed[],
  buildSyncWrite?: (removed: readonly Removed[]) => AtomicSyncWrite | undefined
): Effect.Effect<Removed[], LibraryError> =>
  transaction(
    'readwrite',
    (stores, syncStores) => {
      const removed: Removed[] = [];
      let remaining = listed.length;
      const maybeSync = () => {
        remaining -= 1;
        if (remaining === 0 && removed.length > 0) {
          applyAtomicSyncWrite(syncStores, buildSyncWrite?.(removed));
        }
      };
      for (const { key, id } of listed) {
        const entry = stores.entries.get(key);
        entry.onsuccess = () => {
          if (parseEntry(entry.result)?.id !== id) {
            maybeSync();
            return;
          }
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
            maybeSync();
          };
        };
      }
      return () => removed;
    },
    { strict: true, withSync: buildSyncWrite !== undefined }
  );

export const restore = (
  removed: readonly Removed[],
  buildSyncWrite?: (restored: readonly Removed[]) => AtomicSyncWrite | undefined
): Effect.Effect<number, LibraryError> =>
  transaction(
    'readwrite',
    (stores, syncStores) => {
      let restored = 0;
      const restoredItems: Removed[] = [];
      let remaining = removed.length;
      const maybeSync = () => {
        remaining -= 1;
        if (remaining === 0 && restoredItems.length > 0) {
          applyAtomicSyncWrite(syncStores, buildSyncWrite?.(restoredItems));
        }
      };
      for (const item of removed) {
        const { saved, aliases } = item;
        const { entry, doc, place } = saved;
        const existingEntry = stores.entries.getKey(entry.key);
        const existingDoc = stores.docs.getKey(entry.key);
        existingDoc.onsuccess = () => {
          if (
            existingEntry.result !== undefined ||
            existingDoc.result !== undefined
          ) {
            maybeSync();
            return;
          }
          stores.aliases.delete(entry.key);
          stores.entries.put(entry);
          stores.docs.put(doc, entry.key);
          if (place !== undefined) stores.places.put(place, entry.key);
          restored += 1;
          restoredItems.push(item);
          maybeSync();
        };
        for (const from of aliases) putAlias(stores, from, entry.key, false);
      }
      return () => restored;
    },
    { strict: true, withSync: buildSyncWrite !== undefined }
  );

export const readLocalSnapshot: Effect.Effect<
  LocalLibrarySnapshot,
  LibraryError
> = transaction('readonly', ({ entries, docs, places, aliases }) => {
  const allEntries = entries.getAll();
  const allAliasRows = aliases.getAll();
  const docMap = new Map<DocKey, Doc>();
  const placeMap = new Map<DocKey, Anchor>();
  const parsedEntries: Entry[] = [];

  allEntries.onsuccess = () => {
    for (const raw of allEntries.result) {
      const entry = parseEntry(raw);
      if (entry === undefined) continue;
      parsedEntries.push(entry);
      const docReq = docs.get(entry.key);
      docReq.onsuccess = () => {
        const parsed = parseDoc(docReq.result);
        if (parsed !== undefined) docMap.set(entry.key, parsed);
      };
      const placeReq = places.get(entry.key);
      placeReq.onsuccess = () => {
        const parsed = parseAnchor(placeReq.result);
        if (parsed !== undefined) placeMap.set(entry.key, parsed);
      };
    }
  };

  return () => {
    const aliasMap = new Map<DocKey, DocKey>();
    for (const raw of allAliasRows.result) {
      if (
        typeof raw === 'object' &&
        raw !== null &&
        'from' in raw &&
        'key' in raw &&
        typeof raw.from === 'string' &&
        typeof raw.key === 'string'
      ) {
        aliasMap.set(raw.from as DocKey, raw.key as DocKey);
      }
    }
    return {
      entries: byRecent(parsedEntries),
      docs: docMap,
      places: placeMap,
      aliases: aliasMap
    };
  };
});

export interface StoredSyncState {
  readonly meta: ReadonlyMap<DocKey, SyncEntryMeta>;
  readonly outbox: readonly OutboxOp[];
}

export const readSyncState = (
  userId: string
): Effect.Effect<StoredSyncState, LibraryError> =>
  syncTransaction('readonly', ({ syncMeta, outbox }) => {
    const metaReq = syncMeta.index(USER_INDEX).getAll(userId);
    const outboxReq = outbox.index(USER_INDEX).getAll(userId);
    return () => {
      const meta = new Map<DocKey, SyncEntryMeta>();
      for (const raw of metaReq.result as SyncEntryMeta[]) {
        if (raw && typeof raw.key === 'string') meta.set(raw.key, raw);
      }
      const ops = (outboxReq.result as OutboxOp[]).toSorted(
        (a, b) => a.seq - b.seq
      );
      return { meta, outbox: ops };
    };
  });

export const writeSyncRecords = (
  write: AtomicSyncWrite
): Effect.Effect<void, LibraryError> =>
  syncTransaction(
    'readwrite',
    (stores) => {
      applyAtomicSyncWrite(stores, write);
      return () => undefined;
    },
    { strict: true }
  );

export const ackOutbox = (
  opIds: readonly string[],
  metaUpdates: readonly SyncEntryMeta[] = [],
  deleteMetaIds: readonly string[] = []
): Effect.Effect<void, LibraryError> =>
  syncTransaction(
    'readwrite',
    ({ syncMeta, outbox }) => {
      for (const opId of opIds) outbox.delete(opId);
      for (const id of deleteMetaIds) syncMeta.delete(id);
      for (const meta of metaUpdates) syncMeta.put(meta);
      return () => undefined;
    },
    { strict: true }
  );

export interface ExpectedLocalEntry {
  readonly id: string;
  readonly title: string;
  readonly added: number;
  readonly opened: number;
  readonly read?: number;
}

export interface ExpectedLocalRecord {
  readonly key: DocKey;
  readonly entry: ExpectedLocalEntry | undefined;
  readonly place: Anchor | undefined;
}

export interface CloudPullGuard {
  readonly userId: string;
  readonly knownOutboxOpIds: readonly string[];
  readonly records: readonly ExpectedLocalRecord[];
  readonly aliases: readonly {
    readonly from: DocKey;
    readonly key: DocKey | undefined;
  }[];
}

export type CloudApplyResult =
  | { readonly status: 'applied'; readonly changed: boolean }
  | { readonly status: 'stale' };

export interface CloudPullChanges {
  readonly entries: readonly {
    readonly entry: Entry;
    readonly doc?: Doc;
  }[];
  readonly places: readonly {
    readonly key: DocKey;
    readonly anchor: Anchor;
    readonly read: number;
  }[];
  readonly removeKeys: readonly DocKey[];
  readonly aliases: readonly { readonly from: DocKey; readonly key: DocKey }[];
  readonly removeAliases: readonly DocKey[];
  readonly metaUpdates: readonly SyncEntryMeta[];
  readonly outboxOps?: readonly OutboxOp[];
  readonly guard?: CloudPullGuard;
}

const sameLocalEntry = (
  actual: Entry | undefined,
  expected: ExpectedLocalEntry | undefined
): boolean => {
  if (actual === undefined && expected === undefined) return true;
  if (actual === undefined || expected === undefined) return false;
  return (
    actual.id === expected.id &&
    actual.title === expected.title &&
    actual.added === expected.added &&
    actual.opened === expected.opened &&
    actual.read === expected.read
  );
};

const sameLocalPlace = (
  actual: Anchor | undefined,
  expected: Anchor | undefined
): boolean => {
  if (actual === undefined && expected === undefined) return true;
  if (actual === undefined || expected === undefined) return false;
  return actual.index === expected.index && actual.offset === expected.offset;
};

const sameOutboxIds = (
  actualOps: readonly OutboxOp[],
  expectedIds: readonly string[]
): boolean => {
  if (actualOps.length !== expectedIds.length) return false;
  const expected = new Set(expectedIds);
  for (const op of actualOps) {
    if (!expected.has(op.opId)) return false;
  }
  return true;
};

export const applyCloudChanges = (
  changes: CloudPullChanges
): Effect.Effect<CloudApplyResult, LibraryError> =>
  transaction(
    'readwrite',
    (stores, syncStores) => {
      let changed = false;
      let stale = false;

      const commitWrites = () => {
        for (const key of changes.removeKeys) {
          const existing = stores.entries.getKey(key);
          const aliases = stores.aliases.index(ALIAS_TARGET).getAllKeys(key);
          existing.onsuccess = () => {
            if (existing.result !== undefined) changed = true;
            stores.entries.delete(key);
            stores.docs.delete(key);
            stores.places.delete(key);
          };
          aliases.onsuccess = () => {
            for (const from of aliases.result) stores.aliases.delete(from);
          };
        }

        const placesByKey = new Map(
          changes.places.map((item) => [item.key, item])
        );
        const handledPlaces = new Set<DocKey>();

        for (const { entry, doc } of changes.entries) {
          const place = placesByKey.get(entry.key);
          if (place !== undefined) handledPlaces.add(entry.key);
          const existingReq = stores.entries.get(entry.key);
          existingReq.onsuccess = () => {
            const existing = parseEntry(existingReq.result);
            const replacingDoc = doc !== undefined && existing !== undefined;
            const nextId = replacingDoc
              ? entry.id !== existing.id
                ? entry.id
                : crypto.randomUUID()
              : (existing?.id ?? entry.id);
            const { read: entryRead, ...entryWithoutRead } = entry;
            const nextRead =
              place !== undefined
                ? place.read
                : replacingDoc
                  ? undefined
                  : entryRead;
            stores.aliases.delete(entry.key);
            stores.entries.put({
              ...entryWithoutRead,
              id: nextId,
              ...(nextRead !== undefined ? { read: nextRead } : {})
            });
            if (doc !== undefined) stores.docs.put(doc, entry.key);
            if (place !== undefined) {
              stores.places.put(place.anchor, entry.key);
            } else if (replacingDoc) {
              stores.places.delete(entry.key);
            }
            changed = true;
          };
        }

        for (const { key, anchor, read } of changes.places) {
          if (handledPlaces.has(key)) continue;
          const existingReq = stores.entries.get(key);
          existingReq.onsuccess = () => {
            const existing = parseEntry(existingReq.result);
            if (existing === undefined) return;
            stores.places.put(anchor, key);
            stores.entries.put({ ...existing, read });
            changed = true;
          };
        }

        for (const from of changes.removeAliases) {
          stores.aliases.delete(from);
        }

        for (const { from, key } of changes.aliases) {
          putAlias(stores, from, key, true);
        }

        for (const meta of changes.metaUpdates) {
          syncStores?.syncMeta.put(meta);
        }

        for (const op of changes.outboxOps ?? []) {
          syncStores?.outbox.put(op);
        }
      };

      const { guard } = changes;
      if (guard === undefined) {
        commitWrites();
        return () => ({ status: 'applied' as const, changed });
      }

      let pendingReads = 1 + guard.records.length * 2 + guard.aliases.length;
      const checkDone = () => {
        pendingReads -= 1;
        if (pendingReads === 0 && !stale) commitWrites();
      };

      const outboxReq = syncStores!.outbox
        .index(USER_INDEX)
        .getAll(guard.userId);
      outboxReq.onsuccess = () => {
        if (
          !sameOutboxIds(outboxReq.result as OutboxOp[], guard.knownOutboxOpIds)
        ) {
          stale = true;
        }
        checkDone();
      };

      for (const expected of guard.records) {
        const entryReq = stores.entries.get(expected.key);
        entryReq.onsuccess = () => {
          if (!sameLocalEntry(parseEntry(entryReq.result), expected.entry)) {
            stale = true;
          }
          checkDone();
        };
        const placeReq = stores.places.get(expected.key);
        placeReq.onsuccess = () => {
          if (!sameLocalPlace(parseAnchor(placeReq.result), expected.place)) {
            stale = true;
          }
          checkDone();
        };
      }

      for (const expectedAlias of guard.aliases) {
        const aliasReq = stores.aliases.get(expectedAlias.from);
        aliasReq.onsuccess = () => {
          if (aliasTarget(aliasReq.result) !== expectedAlias.key) {
            stale = true;
          }
          checkDone();
        };
      }

      return () =>
        stale
          ? ({ status: 'stale' } as const)
          : ({ status: 'applied', changed } as const);
    },
    { strict: true, withSync: true }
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
