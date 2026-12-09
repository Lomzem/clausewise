import { afterEach, describe, expect, test } from 'bun:test';
import type { Doc } from '#lib/document.js';
import type { OutboxOp, SyncEntryMeta } from '#lib/sync/types.js';
import type { DocKey } from './key';
import {
  applyCloudChanges,
  byRecent,
  keep,
  list,
  readLocalSnapshot,
  readSyncState,
  remove,
  restore,
  run,
  savePlace,
  type Entry
} from './library';

const entry = (key: string, opened: number): Entry => ({
  key: key as DocKey,
  id: key,
  title: key,
  kind: 'text',
  added: 0,
  opened
});

const sampleDoc = (title = 'Sample'): Doc => ({
  title,
  origin: { kind: 'text' },
  sections: [{ title: undefined, paragraphs: ['Hello world.'] }]
});

type TxRecord = {
  readonly mode: IDBTransactionMode;
  readonly options: IDBTransactionOptions | undefined;
};

class FakeLibraryDB {
  readonly stores = new Map<string, Map<string, unknown>>();
  readonly keyPaths = new Map<string, string | undefined>();
  readonly transactions: TxRecord[] = [];
  version = 0;
  rejectOptions = false;
  blockNextOpen = false;
  lateClosed = false;
  releaseLateOpen: (() => void) | undefined;
  private activeDb: FakeDatabase | undefined;

  resetData() {
    this.stores.clear();
    this.keyPaths.clear();
    this.transactions.length = 0;
    this.version = 0;
    this.rejectOptions = false;
    this.blockNextOpen = false;
    this.lateClosed = false;
    this.releaseLateOpen = undefined;
    this.closeActive();
  }

  seedV1(data: {
    readonly entries?: readonly Entry[];
    readonly docs?: ReadonlyArray<readonly [DocKey, Doc]>;
    readonly places?: ReadonlyArray<
      readonly [DocKey, { readonly index: number; readonly offset: number }]
    >;
    readonly aliases?: ReadonlyArray<{
      readonly from: DocKey;
      readonly key: DocKey;
    }>;
  }) {
    this.version = 1;
    const entries = new Map<string, unknown>();
    for (const item of data.entries ?? []) entries.set(item.key, item);
    const docs = new Map<string, unknown>();
    for (const [k, d] of data.docs ?? []) docs.set(k, d);
    const places = new Map<string, unknown>();
    for (const [k, p] of data.places ?? []) places.set(k, p);
    const aliases = new Map<string, unknown>();
    for (const item of data.aliases ?? []) aliases.set(item.from, item);
    this.stores.set('entries', entries);
    this.keyPaths.set('entries', 'key');
    this.stores.set('docs', docs);
    this.keyPaths.set('docs', undefined);
    this.stores.set('places', places);
    this.keyPaths.set('places', undefined);
    this.stores.set('aliases', aliases);
    this.keyPaths.set('aliases', 'from');
  }

  closeActive() {
    const current = this.activeDb;
    this.activeDb = undefined;
    current?.onclose?.(new Event('close'));
  }

  install() {
    const factory = {
      open: (_name: string, requestedVersion = 1) => {
        const request: Record<string, unknown> = {
          result: undefined,
          error: null,
          onupgradeneeded: null,
          onsuccess: null,
          onerror: null,
          onblocked: null
        };
        queueMicrotask(() => {
          if (this.blockNextOpen) {
            this.blockNextOpen = false;
            this.releaseLateOpen = () => {
              const late = new FakeDatabase(this, () => {
                this.lateClosed = true;
              });
              request.result = late;
              const onsuccess = request.onsuccess as
                | ((event: Event) => void)
                | null;
              onsuccess?.(new Event('success'));
            };
            const onblocked = request.onblocked as
              | ((event: Event) => void)
              | null;
            onblocked?.(new Event('blocked'));
            return;
          }
          const db = new FakeDatabase(this);
          this.activeDb = db;
          request.result = db;
          if (this.version < requestedVersion) {
            this.version = requestedVersion;
            const onupgradeneeded = request.onupgradeneeded as
              | ((event: Event) => void)
              | null;
            onupgradeneeded?.(new Event('upgradeneeded'));
          }
          const onsuccess = request.onsuccess as
            | ((event: Event) => void)
            | null;
          onsuccess?.(new Event('success'));
        });
        return request as unknown as IDBOpenDBRequest;
      }
    };
    Object.defineProperty(globalThis, 'indexedDB', {
      configurable: true,
      writable: true,
      value: factory
    });
  }
}

class FakeDatabase {
  onversionchange: ((event: Event) => void) | null = null;
  onclose: ((event: Event) => void) | null = null;
  closed = false;

  constructor(
    private readonly backing: FakeLibraryDB,
    private readonly onCloseHook?: () => void
  ) {}

  get objectStoreNames() {
    const stores = this.backing.stores;
    return {
      contains: (name: string) => stores.has(name)
    };
  }

  createObjectStore(name: string, options?: IDBObjectStoreParameters) {
    if (this.backing.stores.has(name)) {
      throw new DOMException(
        `Store ${name} already exists.`,
        'ConstraintError'
      );
    }
    const map = new Map<string, unknown>();
    this.backing.stores.set(name, map);
    this.backing.keyPaths.set(
      name,
      typeof options?.keyPath === 'string' ? options.keyPath : undefined
    );
    return {
      createIndex: () => ({})
    };
  }

  close() {
    this.closed = true;
    this.onCloseHook?.();
  }

  transaction(
    _names: string | Iterable<string>,
    mode: IDBTransactionMode = 'readonly',
    options?: IDBTransactionOptions
  ) {
    if (options !== undefined && this.backing.rejectOptions) {
      throw new TypeError('Transaction options are not supported.');
    }
    this.backing.transactions.push({ mode, options });
    return new FakeTransaction(this.backing);
  }
}

class FakeTransaction {
  oncomplete: ((event: Event) => void) | null = null;
  onabort: ((event: Event) => void) | null = null;
  error: DOMException | null = null;
  private pending = 0;
  private aborted = false;
  private scheduledComplete = false;

  constructor(private readonly backing: FakeLibraryDB) {}

  private schedule(work: () => unknown) {
    const request: Record<string, unknown> = {
      result: undefined,
      error: null,
      onsuccess: null,
      onerror: null
    };
    this.pending += 1;
    queueMicrotask(() => {
      if (this.aborted) return;
      try {
        request.result = work();
        const onsuccess = request.onsuccess as ((event: Event) => void) | null;
        onsuccess?.(new Event('success'));
      } catch (error) {
        this.error =
          error instanceof DOMException
            ? error
            : new DOMException(String(error), 'UnknownError');
        this.abort();
        return;
      }
      this.pending -= 1;
      if (this.pending === 0 && !this.scheduledComplete) {
        this.scheduledComplete = true;
        queueMicrotask(() => {
          if (!this.aborted && this.pending === 0) {
            this.oncomplete?.(new Event('complete'));
          }
        });
      }
    });
    return request;
  }

  abort() {
    if (this.aborted) return;
    this.aborted = true;
    queueMicrotask(() => this.onabort?.(new Event('abort')));
  }

  objectStore(name: string) {
    const map = this.backing.stores.get(name)!;
    const keyPath = this.backing.keyPaths.get(name);
    const schedule = this.schedule.bind(this);
    return {
      get: (key: string) => schedule(() => map.get(key)),
      getKey: (key: string) => schedule(() => (map.has(key) ? key : undefined)),
      getAll: () => schedule(() => [...map.values()]),
      put: (value: unknown, key?: string) =>
        schedule(() => {
          const resolved =
            key ??
            (keyPath !== undefined
              ? String((value as Record<string, unknown>)[keyPath])
              : '');
          map.set(resolved, structuredClone(value));
          return resolved;
        }),
      delete: (key: string) =>
        schedule(() => {
          map.delete(key);
        }),
      index: (indexName: string) => ({
        getAllKeys: (target: string) =>
          schedule(() => {
            const matched: string[] = [];
            for (const [k, value] of map.entries()) {
              if (
                typeof value === 'object' &&
                value !== null &&
                (value as Record<string, unknown>)[indexName] === target
              ) {
                matched.push(k);
              }
            }
            return matched;
          }),
        getAll: (target: string) =>
          schedule(() => {
            const matched: unknown[] = [];
            for (const value of map.values()) {
              if (
                typeof value === 'object' &&
                value !== null &&
                (value as Record<string, unknown>)[indexName] === target
              ) {
                matched.push(structuredClone(value));
              }
            }
            return matched;
          })
      })
    };
  }
}

const originalIndexedDB = Object.getOwnPropertyDescriptor(
  globalThis,
  'indexedDB'
);
const originalNavigator = Object.getOwnPropertyDescriptor(
  globalThis,
  'navigator'
);

const setPersist = (persist: () => Promise<boolean>) => {
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: { storage: { persist } }
  });
};

const fake = new FakeLibraryDB();

afterEach(() => {
  fake.resetData();
  if (originalIndexedDB) {
    Object.defineProperty(globalThis, 'indexedDB', originalIndexedDB);
  } else {
    Reflect.deleteProperty(globalThis, 'indexedDB');
  }
  if (originalNavigator) {
    Object.defineProperty(globalThis, 'navigator', originalNavigator);
  } else {
    Reflect.deleteProperty(globalThis, 'navigator');
  }
});

test('the library lists the most recently opened document first', () => {
  const entries = [entry('a', 10), entry('b', 30), entry('c', 20)];
  expect(byRecent(entries).map(({ title }) => title)).toEqual(['b', 'c', 'a']);
});

describe('IndexedDB robustness', () => {
  test('keep refuses to overwrite an existing unreadable record and preserves its raw data', async () => {
    fake.install();
    const key = 'text:corrupt-1' as DocKey;
    // Initialize stores first
    const init = await run(list);
    expect(init.ok).toBe(true);

    const rawEntry = { key, id: 12345, broken: true };
    const rawDoc = { title: 'Future format', version: 99 };
    const rawPlace = { index: 4, offset: 12 };
    fake.stores.get('entries')!.set(key, rawEntry);
    fake.stores.get('docs')!.set(key, rawDoc);
    fake.stores.get('places')!.set(key, rawPlace);

    const outcome = await run(keep(key, key, sampleDoc('Replacement'), 100));
    expect(outcome.ok).toBe(false);
    expect(fake.stores.get('entries')!.get(key)).toEqual(rawEntry);
    expect(fake.stores.get('docs')!.get(key)).toEqual(rawDoc);
    expect(fake.stores.get('places')!.get(key)).toEqual(rawPlace);
  });

  test('keep also preserves a valid entry whose doc is corrupt without deleting its place', async () => {
    fake.install();
    const key = 'text:corrupt-doc' as DocKey;
    await run(list);

    const rawEntry = entry(key, 50);
    const rawDoc = { title: 'Broken', sections: 'not-an-array' };
    const rawPlace = { index: 2, offset: 7 };
    fake.stores.get('entries')!.set(key, rawEntry);
    fake.stores.get('docs')!.set(key, rawDoc);
    fake.stores.get('places')!.set(key, rawPlace);

    const outcome = await run(keep(key, key, sampleDoc('Replacement'), 100));
    expect(outcome.ok).toBe(false);
    expect(fake.stores.get('entries')!.get(key)).toEqual(rawEntry);
    expect(fake.stores.get('docs')!.get(key)).toEqual(rawDoc);
    expect(fake.stores.get('places')!.get(key)).toEqual(rawPlace);
  });

  test('a blocked database open fails instead of hanging, closes any late connection, and recovers on retry', async () => {
    fake.install();
    fake.blockNextOpen = true;

    const blocked = await run(list);
    expect(blocked.ok).toBe(false);
    if (!blocked.ok) {
      expect(blocked.error._tag).toBe('LibraryUnavailable');
    }

    fake.releaseLateOpen?.();
    expect(fake.lateClosed).toBe(true);

    const recovered = await run(list);
    expect(recovered.ok).toBe(true);
  });

  test('document writes and removals request strict durability and fall back when options are rejected', async () => {
    fake.install();
    const key = 'text:strict-1' as DocKey;

    const saved = await run(keep(key, key, sampleDoc('Strict'), 10));
    expect(saved.ok).toBe(true);
    expect(fake.transactions.at(-1)).toEqual({
      mode: 'readwrite',
      options: { durability: 'strict' }
    });

    if (!saved.ok) throw new Error('expected saved');
    const placed = await run(
      savePlace(key, saved.value.entry.id, { index: 0, offset: 3 }, 0.5)
    );
    expect(placed.ok).toBe(true);
    expect(fake.transactions.at(-1)).toEqual({
      mode: 'readwrite',
      options: undefined
    });

    const removed = await run(remove([{ key, id: saved.value.entry.id }]));
    expect(removed.ok).toBe(true);
    expect(fake.transactions.at(-1)).toEqual({
      mode: 'readwrite',
      options: { durability: 'strict' }
    });

    if (!removed.ok) throw new Error('expected removed');
    const restored = await run(restore(removed.value));
    expect(restored.ok).toBe(true);
    expect(fake.transactions.at(-1)).toEqual({
      mode: 'readwrite',
      options: { durability: 'strict' }
    });

    // Fallback when a browser rejects transaction options
    fake.rejectOptions = true;
    const key2 = 'text:fallback-2' as DocKey;
    const fallbackSaved = await run(
      keep(key2, key2, sampleDoc('Fallback'), 20)
    );
    expect(fallbackSaved.ok).toBe(true);
    expect(fake.transactions.at(-1)).toEqual({
      mode: 'readwrite',
      options: undefined
    });
  });

  test('storage.persist retries after false or rejection, stops once granted, and does not run on scroll writes', async () => {
    fake.install();
    let calls = 0;
    const outcomes: Array<() => Promise<boolean>> = [
      () => Promise.resolve(false),
      () => Promise.reject(new Error('transient')),
      () => Promise.resolve(true),
      () => Promise.resolve(true)
    ];
    setPersist(() => {
      const next = outcomes[calls] ?? (() => Promise.resolve(true));
      calls += 1;
      return next();
    });

    const k1 = 'text:p1' as DocKey;
    const k2 = 'text:p2' as DocKey;
    const k3 = 'text:p3' as DocKey;
    const k4 = 'text:p4' as DocKey;

    const first = await run(keep(k1, k1, sampleDoc('One'), 1));
    expect(first.ok).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(calls).toBe(1);

    // Scroll place saves must not trigger persist()
    if (!first.ok) throw new Error('expected first');
    await run(
      savePlace(k1, first.value.entry.id, { index: 0, offset: 1 }, 0.2)
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(calls).toBe(1);

    // Prior false -> retries on next keep()
    await run(keep(k2, k2, sampleDoc('Two'), 2));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(calls).toBe(2);

    // Prior rejection -> retries on next keep(), now returns true
    await run(keep(k3, k3, sampleDoc('Three'), 3));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(calls).toBe(3);

    // Already granted -> does not call persist() again
    await run(keep(k4, k4, sampleDoc('Four'), 4));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(calls).toBe(3);
  });

  test('v1 to v2 upgrade preserves all existing v1 records and adds sync stores', async () => {
    const key = 'text:v1-item' as DocKey;
    const aliasFrom = 'link:https://example.com/old' as DocKey;
    const v1Entry: Entry = {
      key,
      id: 'local-v1-id',
      title: 'Legacy note',
      kind: 'text',
      added: 10,
      opened: 25,
      read: 0.4
    };
    const v1Doc = sampleDoc('Legacy note');
    fake.seedV1({
      entries: [v1Entry],
      docs: [[key, v1Doc]],
      places: [[key, { index: 0, offset: 5 }]],
      aliases: [{ from: aliasFrom, key }]
    });
    fake.install();

    const snapshot = await run(readLocalSnapshot);
    expect(snapshot.ok).toBe(true);
    if (!snapshot.ok) return;
    expect(snapshot.value.entries).toEqual([v1Entry]);
    expect(snapshot.value.docs.get(key)).toEqual(v1Doc);
    expect(snapshot.value.places.get(key)).toEqual({ index: 0, offset: 5 });
    expect(snapshot.value.aliases.get(aliasFrom)).toBe(key);
    expect(fake.stores.has('syncMeta')).toBe(true);
    expect(fake.stores.has('outbox')).toBe(true);
    expect(fake.version).toBe(2);
  });

  test('keep writes outbox and syncMeta atomically, and applyCloudChanges preserves existing local Entry.id', async () => {
    fake.install();
    const key = 'text:atomic-1' as DocKey;
    const op: OutboxOp = {
      opId: 'op-1',
      userId: 'user-a',
      seq: 1,
      createdAt: 100,
      payload: {
        kind: 'upsertEntry',
        key,
        generation: 'gen-1',
        docHash: 'a'.repeat(64),
        title: 'Atomic',
        entryKind: 'text',
        added: 100,
        opened: 100
      }
    };
    const meta: SyncEntryMeta = {
      id: `user-a\u0000${key}`,
      userId: 'user-a',
      key,
      generation: 'gen-1',
      docHash: 'a'.repeat(64),
      entryRevision: 0,
      placeRevision: 0
    };

    const saved = await run(
      keep(key, key, sampleDoc('Atomic'), 100, () => ({
        outbox: [op],
        meta: [meta]
      }))
    );
    expect(saved.ok).toBe(true);
    if (!saved.ok) return;
    const originalLocalId = saved.value.entry.id;

    const syncState = await run(readSyncState('user-a'));
    expect(syncState.ok).toBe(true);
    if (!syncState.ok) return;
    expect(syncState.value.outbox).toEqual([op]);
    expect(syncState.value.meta.get(key)).toEqual(meta);

    const applied = await run(
      applyCloudChanges({
        entries: [
          {
            entry: {
              ...saved.value.entry,
              id: 'different-cloud-id',
              opened: 500
            }
          }
        ],
        places: [{ key, anchor: { index: 0, offset: 4 }, read: 0.5 }],
        removeKeys: [],
        aliases: [],
        removeAliases: [],
        metaUpdates: [{ ...meta, entryRevision: 1, placeRevision: 1 }]
      })
    );
    expect(applied).toEqual({
      ok: true,
      value: { status: 'applied', changed: true }
    });

    const listed = await run(list);
    expect(listed.ok).toBe(true);
    if (!listed.ok) return;
    expect(listed.value[0]?.id).toBe(originalLocalId);
    expect(listed.value[0]?.opened).toBe(500);
    expect(listed.value[0]?.read).toBe(0.5);

    const placeWriteStillWorks = await run(
      savePlace(key, originalLocalId, { index: 0, offset: 6 }, 0.75)
    );
    expect(placeWriteStillWorks).toEqual({ ok: true, value: true });
  });

  test('remove with cancelOutboxKeys atomically removes pending ops for deleted keys without affecting other keys', async () => {
    fake.install();
    const kDeleted = 'text:cancel-me' as DocKey;
    const kKept = 'text:keep-me' as DocKey;

    const savedDeleted = await run(
      keep(kDeleted, kDeleted, sampleDoc('Delete Me'), 10, () => ({
        outbox: [
          {
            opId: 'op-del-entry',
            userId: 'u1',
            seq: 1,
            createdAt: 10,
            payload: {
              kind: 'upsertEntry',
              key: kDeleted,
              generation: 'g-del',
              docHash: 'a'.repeat(64),
              title: 'Delete Me',
              entryKind: 'text',
              added: 10,
              opened: 10
            }
          },
          {
            opId: 'op-del-alias',
            userId: 'u1',
            seq: 2,
            createdAt: 10,
            payload: {
              kind: 'upsertAlias',
              from: 'link:https://example.com/del' as DocKey,
              key: kDeleted,
              generation: 'g-del'
            }
          }
        ],
        meta: [
          {
            id: `u1\u0000${kDeleted}`,
            userId: 'u1',
            key: kDeleted,
            generation: 'g-del',
            docHash: 'a'.repeat(64),
            entryRevision: 0,
            placeRevision: 0
          }
        ]
      }))
    );
    expect(savedDeleted.ok).toBe(true);
    if (!savedDeleted.ok) return;

    const savedKept = await run(
      keep(kKept, kKept, sampleDoc('Keep Me'), 20, () => ({
        outbox: [
          {
            opId: 'op-kept-entry',
            userId: 'u1',
            seq: 3,
            createdAt: 20,
            payload: {
              kind: 'upsertEntry',
              key: kKept,
              generation: 'g-kept',
              docHash: 'b'.repeat(64),
              title: 'Keep Me',
              entryKind: 'text',
              added: 20,
              opened: 20
            }
          }
        ],
        meta: [
          {
            id: `u1\u0000${kKept}`,
            userId: 'u1',
            key: kKept,
            generation: 'g-kept',
            docHash: 'b'.repeat(64),
            entryRevision: 0,
            placeRevision: 0
          }
        ]
      }))
    );
    expect(savedKept.ok).toBe(true);

    const removed = await run(
      remove([{ key: kDeleted, id: savedDeleted.value.entry.id }], () => ({
        cancelOutboxKeys: { userId: 'u1', keys: [kDeleted] },
        deleteMetaIds: [`u1\u0000${kDeleted}`]
      }))
    );
    expect(removed.ok).toBe(true);

    const syncState = await run(readSyncState('u1'));
    expect(syncState.ok).toBe(true);
    if (!syncState.ok) return;
    expect(syncState.value.outbox.map((op) => op.opId)).toEqual([
      'op-kept-entry'
    ]);
    expect(syncState.value.meta.has(kDeleted)).toBe(false);
    expect(syncState.value.meta.has(kKept)).toBe(true);
  });

  test('applyCloudChanges aborts with stale when local state changed since the plan guard snapshot', async () => {
    fake.install();
    const key = 'text:guarded-1' as DocKey;
    const saved = await run(keep(key, key, sampleDoc('Guarded'), 10));
    expect(saved.ok).toBe(true);
    if (!saved.ok) return;

    await run(
      savePlace(key, saved.value.entry.id, { index: 0, offset: 2 }, 0.2)
    );

    // Capture guard snapshot at offset 2, then mutate locally to offset 9 before cloud pull commits.
    await run(
      savePlace(key, saved.value.entry.id, { index: 0, offset: 9 }, 0.9)
    );

    const staleOutcome = await run(
      applyCloudChanges({
        entries: [],
        places: [{ key, anchor: { index: 0, offset: 4 }, read: 0.4 }],
        removeKeys: [],
        aliases: [],
        removeAliases: [],
        metaUpdates: [
          {
            id: `u1\u0000${key}`,
            userId: 'u1',
            key,
            generation: 'g1',
            docHash: 'c'.repeat(64),
            entryRevision: 1,
            placeRevision: 2
          }
        ],
        guard: {
          userId: 'u1',
          knownOutboxOpIds: [],
          records: [
            {
              key,
              entry: {
                id: saved.value.entry.id,
                title: saved.value.entry.title,
                added: saved.value.entry.added,
                opened: saved.value.entry.opened,
                read: 0.2
              },
              place: { index: 0, offset: 2 }
            }
          ],
          aliases: []
        }
      })
    );

    expect(staleOutcome).toEqual({ ok: true, value: { status: 'stale' } });

    const snap = await run(readLocalSnapshot);
    expect(snap.ok).toBe(true);
    if (!snap.ok) return;
    expect(snap.value.places.get(key)).toEqual({ index: 0, offset: 9 });
    expect(snap.value.entries[0]?.read).toBe(0.9);

    const syncState = await run(readSyncState('u1'));
    expect(syncState.ok).toBe(true);
    if (!syncState.ok) return;
    expect(syncState.value.meta.has(key)).toBe(false);
  });

  test('applyCloudChanges assigns a new Entry.id and clears stale place when replacing a document body', async () => {
    fake.install();
    const key = 'text:replace-body' as DocKey;
    const saved = await run(keep(key, key, sampleDoc('Version 1'), 100));
    expect(saved.ok).toBe(true);
    if (!saved.ok) return;

    const originalId = saved.value.entry.id;
    const placed = await run(
      savePlace(key, originalId, { index: 0, offset: 8 }, 0.6)
    );
    expect(placed).toEqual({ ok: true, value: true });

    const replacementDoc: Doc = {
      title: 'Version 2',
      origin: { kind: 'text' },
      sections: [{ title: undefined, paragraphs: ['Completely new text.'] }]
    };

    const replaced = await run(
      applyCloudChanges({
        entries: [
          {
            entry: {
              ...saved.value.entry,
              title: 'Version 2',
              opened: 200
            },
            doc: replacementDoc
          }
        ],
        places: [],
        removeKeys: [],
        aliases: [],
        removeAliases: [],
        metaUpdates: []
      })
    );
    expect(replaced).toEqual({
      ok: true,
      value: { status: 'applied', changed: true }
    });

    const snap = await run(readLocalSnapshot);
    expect(snap.ok).toBe(true);
    if (!snap.ok) return;
    const updatedEntry = snap.value.entries.find((e) => e.key === key);
    expect(updatedEntry).toBeDefined();
    expect(updatedEntry?.id).not.toBe(originalId);
    expect(updatedEntry?.read).toBeUndefined();
    expect(snap.value.places.get(key)).toBeUndefined();
    expect(snap.value.docs.get(key)).toEqual(replacementDoc);

    // An already-open reader holding the old Entry.id cannot write its old anchor into the replacement body.
    const staleWrite = await run(
      savePlace(key, originalId, { index: 0, offset: 9 }, 0.7)
    );
    expect(staleWrite).toEqual({ ok: true, value: false });
  });
});
