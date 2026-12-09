import { describe, expect, test } from 'bun:test';
import type { Doc } from '#lib/document.js';
import type { DocKey } from '#lib/library/key.js';
import type {
  AtomicSyncWrite,
  CloudApplyResult,
  CloudPullChanges,
  StoredSyncState
} from '#lib/library/library.js';
import type { Entry } from '#lib/library/records.js';
import type { Anchor } from '#lib/reader/anchor.js';
import { SyncSession, type LocalSyncStore } from './controller';
import { nextUploadStep, planMerge, reduceOutbox } from './engine';
import { encodeDocEnvelope, MAX_UNCOMPRESSED_DOC_BYTES } from './envelope';
import {
  syncMetaId,
  type CloudAlias,
  type CloudEntry,
  type CloudPlace,
  type CloudSnapshot,
  type LocalLibrarySnapshot,
  type OutboxOp,
  type SyncEntryMeta,
  type SyncTransport
} from './types';

const makeDoc = (title: string, body = 'Hello world.'): Doc => ({
  title,
  origin: { kind: 'text' },
  sections: [{ title: undefined, paragraphs: [body] }]
});

class InMemoryLocalStore implements LocalSyncStore {
  entries = new Map<DocKey, Entry>();
  docs = new Map<DocKey, Doc>();
  places = new Map<DocKey, Anchor>();
  aliases = new Map<DocKey, DocKey>();
  meta = new Map<string, SyncEntryMeta>();
  outbox = new Map<string, OutboxOp>();
  failNextAckOutbox = false;

  async readLocalSnapshot(): Promise<LocalLibrarySnapshot> {
    return {
      entries: [...this.entries.values()].toSorted(
        (a, b) => b.opened - a.opened
      ),
      docs: new Map(this.docs),
      places: new Map(this.places),
      aliases: new Map(this.aliases)
    };
  }

  async readSyncState(userId: string): Promise<StoredSyncState> {
    const metaMap = new Map<DocKey, SyncEntryMeta>();
    for (const item of this.meta.values()) {
      if (item.userId === userId) metaMap.set(item.key, item);
    }
    const ops = [...this.outbox.values()]
      .filter((op) => op.userId === userId)
      .toSorted((a, b) => a.seq - b.seq);
    return { meta: metaMap, outbox: ops };
  }

  async writeSyncRecords(write: AtomicSyncWrite): Promise<boolean> {
    for (const id of write.deleteMetaIds ?? []) this.meta.delete(id);
    for (const m of write.meta ?? []) this.meta.set(m.id, m);
    if (
      write.cancelOutboxKeys !== undefined &&
      write.cancelOutboxKeys.keys.length > 0
    ) {
      const cancelSet = new Set(write.cancelOutboxKeys.keys);
      for (const [opId, op] of [...this.outbox.entries()]) {
        if (op.userId !== write.cancelOutboxKeys.userId) continue;
        const { payload } = op;
        if (
          payload.kind === 'upsertEntry' ||
          payload.kind === 'upsertPlace' ||
          payload.kind === 'upsertAlias'
        ) {
          if (cancelSet.has(payload.key)) this.outbox.delete(opId);
        } else if (payload.kind === 'restoreEntries') {
          const remaining = payload.items.filter(
            (item) => !cancelSet.has(item.key)
          );
          if (remaining.length === 0) {
            this.outbox.delete(opId);
          } else if (remaining.length !== payload.items.length) {
            this.outbox.set(opId, {
              ...op,
              payload: { ...payload, items: remaining }
            });
          }
        }
      }
    }
    for (const op of write.outbox ?? []) this.outbox.set(op.opId, op);
    return true;
  }

  async ackOutbox(
    opIds: readonly string[],
    metaUpdates: readonly SyncEntryMeta[] = [],
    deleteMetaIds: readonly string[] = []
  ): Promise<boolean> {
    if (this.failNextAckOutbox) {
      this.failNextAckOutbox = false;
      return false;
    }
    for (const id of opIds) this.outbox.delete(id);
    for (const id of deleteMetaIds) this.meta.delete(id);
    for (const m of metaUpdates) this.meta.set(m.id, m);
    return true;
  }

  async applyCloudChanges(
    changes: CloudPullChanges
  ): Promise<CloudApplyResult> {
    const { guard } = changes;
    if (guard !== undefined) {
      const currentOutboxIds = [...this.outbox.values()]
        .filter((op) => op.userId === guard.userId)
        .map((op) => op.opId);
      const expectedSet = new Set(guard.knownOutboxOpIds);
      if (
        currentOutboxIds.length !== guard.knownOutboxOpIds.length ||
        currentOutboxIds.some((id) => !expectedSet.has(id))
      ) {
        return { status: 'stale' };
      }
      for (const rec of guard.records) {
        const curEntry = this.entries.get(rec.key);
        const expEntry = rec.entry;
        if (
          (curEntry === undefined) !== (expEntry === undefined) ||
          (curEntry !== undefined &&
            expEntry !== undefined &&
            (curEntry.id !== expEntry.id ||
              curEntry.title !== expEntry.title ||
              curEntry.added !== expEntry.added ||
              curEntry.opened !== expEntry.opened ||
              curEntry.read !== expEntry.read))
        ) {
          return { status: 'stale' };
        }
        const curPlace = this.places.get(rec.key);
        const expPlace = rec.place;
        if (
          (curPlace === undefined) !== (expPlace === undefined) ||
          (curPlace !== undefined &&
            expPlace !== undefined &&
            (curPlace.index !== expPlace.index ||
              curPlace.offset !== expPlace.offset))
        ) {
          return { status: 'stale' };
        }
      }
      for (const expectedAlias of guard.aliases) {
        if (this.aliases.get(expectedAlias.from) !== expectedAlias.key) {
          return { status: 'stale' };
        }
      }
    }

    let changed = false;
    for (const key of changes.removeKeys) {
      if (this.entries.delete(key)) changed = true;
      this.docs.delete(key);
      this.places.delete(key);
      for (const [from, target] of [...this.aliases.entries()]) {
        if (target === key) this.aliases.delete(from);
      }
    }
    const placesByKey = new Map(changes.places.map((p) => [p.key, p]));
    const handledPlaces = new Set<DocKey>();
    for (const { entry, doc } of changes.entries) {
      const existing = this.entries.get(entry.key);
      const place = placesByKey.get(entry.key);
      if (place !== undefined) handledPlaces.add(entry.key);
      const replacingDoc = doc !== undefined && existing !== undefined;
      const nextId = replacingDoc
        ? entry.id !== existing.id
          ? entry.id
          : crypto.randomUUID()
        : (existing?.id ?? entry.id);
      const { read: entryRead, ...entryWithoutRead } = entry;
      const nextRead =
        place !== undefined ? place.read : replacingDoc ? undefined : entryRead;
      this.aliases.delete(entry.key);
      this.entries.set(entry.key, {
        ...entryWithoutRead,
        id: nextId,
        ...(nextRead !== undefined ? { read: nextRead } : {})
      });
      if (doc !== undefined) this.docs.set(entry.key, doc);
      if (place !== undefined) {
        this.places.set(entry.key, place.anchor);
      } else if (replacingDoc) {
        this.places.delete(entry.key);
      }
      changed = true;
    }
    for (const { key, anchor, read } of changes.places) {
      if (handledPlaces.has(key)) continue;
      const existing = this.entries.get(key);
      if (existing === undefined) continue;
      this.places.set(key, anchor);
      this.entries.set(key, { ...existing, read });
      changed = true;
    }
    for (const from of changes.removeAliases) this.aliases.delete(from);
    for (const { from, key } of changes.aliases) {
      if (!this.entries.has(from)) this.aliases.set(from, key);
    }
    for (const m of changes.metaUpdates) this.meta.set(m.id, m);
    for (const op of changes.outboxOps ?? []) this.outbox.set(op.opId, op);
    return { status: 'applied', changed };
  }
}

class FakeCloudTransport implements SyncTransport {
  entries = new Map<string, CloudEntry>();
  places = new Map<string, CloudPlace>();
  aliases = new Map<string, CloudAlias>();
  r2Objects = new Map<string, Uint8Array>();
  readyDocs = new Set<string>();
  pendingDocs = new Map<string, { r2Key: string; gzipBytes: number }>();

  uploadPutCount = 0;
  downloadCount = 0;
  fetchSnapshotCalls = 0;
  upsertEntryCalls = 0;
  upsertPlaceCalls = 0;
  closed = false;
  failNextFinishUpload = false;
  failNextFetchSnapshot = false;
  failNextUpsertEntry = false;
  failNextDownloadBlob = false;
  holdNextFetchSnapshot: Promise<void> | undefined;
  onBeforeDownloadBlob: ((url: string) => Promise<void> | void) | undefined;
  onBeforeUpsertEntry:
    | ((
        args: Parameters<SyncTransport['upsertEntry']>[0]
      ) => Promise<void> | void)
    | undefined;
  onBeforeUpsertPlace:
    | ((
        args: Parameters<SyncTransport['upsertPlace']>[0]
      ) => Promise<void> | void)
    | undefined;
  private listeners = new Set<(snapshot: CloudSnapshot) => void>();
  private errorListeners = new Set<(error: unknown) => void>();

  snapshot(): CloudSnapshot {
    return {
      entries: [...this.entries.values()],
      places: [...this.places.values()],
      aliases: [...this.aliases.values()],
      readyDocs: [...this.readyDocs]
    };
  }

  emitSnapshot() {
    const snap = this.snapshot();
    for (const listener of this.listeners) listener(snap);
  }

  emitError(error: unknown) {
    for (const listener of this.errorListeners) listener(error);
  }

  async fetchSnapshot(): Promise<CloudSnapshot> {
    this.fetchSnapshotCalls += 1;
    if (this.failNextFetchSnapshot) {
      this.failNextFetchSnapshot = false;
      throw new Error('Simulated offline fetchSnapshot');
    }
    if (this.holdNextFetchSnapshot) {
      const wait = this.holdNextFetchSnapshot;
      this.holdNextFetchSnapshot = undefined;
      await wait;
    }
    return this.snapshot();
  }

  subscribeSnapshot(
    onSnapshot: (snapshot: CloudSnapshot) => void,
    onError?: (error: unknown) => void
  ): () => void {
    this.listeners.add(onSnapshot);
    if (onError !== undefined) this.errorListeners.add(onError);
    return () => {
      this.listeners.delete(onSnapshot);
      if (onError !== undefined) this.errorListeners.delete(onError);
    };
  }

  async prepareUpload(args: {
    readonly hash: string;
    readonly jsonBytes: number;
    readonly gzipBytes: number;
  }) {
    const r2Key = `deployments/test/users/u1/v1/${args.hash}.json.gz`;
    if (this.readyDocs.has(args.hash)) {
      return { status: 'present' as const, r2Key };
    }
    const existingBytes = this.r2Objects.get(r2Key);
    if (existingBytes && existingBytes.byteLength === args.gzipBytes) {
      this.readyDocs.add(args.hash);
      return { status: 'present' as const, r2Key };
    }
    this.pendingDocs.set(args.hash, { r2Key, gzipBytes: args.gzipBytes });
    return {
      status: 'upload' as const,
      r2Key,
      uploadUrl: `r2://${r2Key}`,
      leaseId: 'lease-1'
    };
  }

  async uploadBlob(uploadUrl: string, gzipped: Uint8Array) {
    this.uploadPutCount += 1;
    const r2Key = uploadUrl.replace('r2://', '');
    this.r2Objects.set(r2Key, new Uint8Array(gzipped));
  }

  async finishUpload(hash: string) {
    if (this.failNextFinishUpload) {
      this.failNextFinishUpload = false;
      throw new Error('Simulated crash after PUT before finishUpload');
    }
    const pending = this.pendingDocs.get(hash);
    if (!pending) throw new Error('missing pending doc');
    const bytes = this.r2Objects.get(pending.r2Key);
    if (!bytes || bytes.byteLength !== pending.gzipBytes) {
      throw new Error('incomplete upload');
    }
    this.readyDocs.add(hash);
    return { status: 'ready' as const, r2Key: pending.r2Key };
  }

  async getDownloadUrl(hash: string) {
    const r2Key = `deployments/test/users/u1/v1/${hash}.json.gz`;
    const bytes = this.r2Objects.get(r2Key);
    if (!bytes) throw new Error('missing blob');
    return {
      url: `r2://${r2Key}`,
      jsonBytes: bytes.byteLength,
      gzipBytes: bytes.byteLength
    };
  }

  async downloadBlob(url: string) {
    if (this.onBeforeDownloadBlob) await this.onBeforeDownloadBlob(url);
    if (this.failNextDownloadBlob) {
      this.failNextDownloadBlob = false;
      throw new Error('Simulated R2 download failure');
    }
    this.downloadCount += 1;
    const r2Key = url.replace('r2://', '');
    const bytes = this.r2Objects.get(r2Key);
    if (!bytes) throw new Error('missing blob');
    return new Uint8Array(bytes);
  }

  async upsertEntry(args: Parameters<SyncTransport['upsertEntry']>[0]) {
    this.upsertEntryCalls += 1;
    if (this.onBeforeUpsertEntry) await this.onBeforeUpsertEntry(args);
    if (this.failNextUpsertEntry) {
      this.failNextUpsertEntry = false;
      throw new Error('Simulated upsertEntry failure');
    }
    if (!this.readyDocs.has(args.docHash)) throw new Error('DOC_NOT_READY');
    const existing = this.entries.get(args.key);
    if (existing) {
      if (existing.lastOpId === args.opId) {
        return { status: 'applied' as const, entry: existing };
      }
      if (existing.deletedAt !== undefined) {
        if (!args.explicitRestore) {
          return { status: 'tombstoned' as const, entry: existing };
        }
        if (args.expectedRevision !== existing.revision) {
          return { status: 'conflict' as const, entry: existing };
        }
        const restored: CloudEntry = {
          key: args.key,
          generation: args.generation,
          docHash: args.docHash,
          title: args.title,
          kind: args.kind,
          added: Math.min(existing.added, args.added),
          opened: Math.max(existing.opened, args.opened),
          revision: existing.revision + 1,
          lastOpId: args.opId
        };
        this.entries.set(args.key, restored);
        return { status: 'applied' as const, entry: restored };
      }
      const merged: CloudEntry = {
        ...existing,
        added: Math.min(existing.added, args.added),
        opened: Math.max(existing.opened, args.opened),
        lastOpId: args.opId
      };
      this.entries.set(args.key, merged);
      return { status: 'applied' as const, entry: merged };
    }
    const created: CloudEntry = {
      key: args.key,
      generation: args.generation,
      docHash: args.docHash,
      title: args.title,
      kind: args.kind,
      added: args.added,
      opened: args.opened,
      revision: 1,
      lastOpId: args.opId
    };
    this.entries.set(args.key, created);
    return { status: 'applied' as const, entry: created };
  }

  async removeEntries(args: Parameters<SyncTransport['removeEntries']>[0]) {
    return args.items.map((item) => {
      const existing = this.entries.get(item.key);
      if (!existing) return { key: item.key, status: 'missing' as const };
      if (existing.lastOpId === item.opId) {
        return { key: item.key, status: 'applied' as const, entry: existing };
      }
      if (
        existing.deletedAt !== undefined ||
        existing.generation !== item.generation ||
        existing.revision !== item.expectedRevision
      ) {
        return { key: item.key, status: 'conflict' as const, entry: existing };
      }
      const deleted: CloudEntry = {
        ...existing,
        deletedAt: args.deletedAt,
        revision: existing.revision + 1,
        lastOpId: item.opId
      };
      this.entries.set(item.key, deleted);
      this.places.delete(item.key);
      return { key: item.key, status: 'applied' as const, entry: deleted };
    });
  }

  async restoreEntries(args: Parameters<SyncTransport['restoreEntries']>[0]) {
    return args.items.map((item) => {
      if (!this.readyDocs.has(item.docHash)) throw new Error('DOC_NOT_READY');
      const existing = this.entries.get(item.key);
      if (
        existing &&
        (existing.deletedAt === undefined ||
          existing.revision !== item.expectedRevision)
      ) {
        return { key: item.key, status: 'conflict' as const, entry: existing };
      }
      const restored: CloudEntry = {
        key: item.key,
        generation: item.newGeneration,
        docHash: item.docHash,
        title: item.title,
        kind: item.kind,
        added: existing ? Math.min(existing.added, item.added) : item.added,
        opened: existing ? Math.max(existing.opened, item.opened) : item.opened,
        revision: (existing?.revision ?? 0) + 1,
        lastOpId: item.opId
      };
      this.entries.set(item.key, restored);
      let restoredPlace: CloudPlace | undefined;
      if (item.place) {
        restoredPlace = {
          key: item.key,
          generation: restored.generation,
          docHash: item.docHash,
          anchor: item.place.anchor,
          read: item.place.read,
          revision: 1,
          lastOpId: item.opId,
          deviceId: item.place.deviceId,
          updatedAt: item.place.updatedAt
        };
        this.places.set(item.key, restoredPlace);
      }
      return {
        key: item.key,
        status: 'applied' as const,
        entry: restored,
        ...(restoredPlace ? { place: restoredPlace } : {})
      };
    });
  }

  async upsertPlace(args: Parameters<SyncTransport['upsertPlace']>[0]) {
    this.upsertPlaceCalls += 1;
    if (this.onBeforeUpsertPlace) await this.onBeforeUpsertPlace(args);
    const entry = this.entries.get(args.key);
    if (!entry || entry.deletedAt !== undefined) {
      return { status: 'tombstoned' as const, place: null };
    }
    const existing = this.places.get(args.key);
    if (entry.generation !== args.generation) {
      return {
        status: 'stale_generation' as const,
        place: existing ?? null
      };
    }
    if (existing && existing.lastOpId === args.opId) {
      return { status: 'applied' as const, place: existing };
    }
    if (existing && existing.generation === args.generation) {
      if (existing.revision !== args.expectedRevision) {
        return { status: 'conflict' as const, place: existing };
      }
      const next: CloudPlace = {
        ...args,
        revision: existing.revision + 1,
        lastOpId: args.opId
      };
      this.places.set(args.key, next);
      return { status: 'applied' as const, place: next };
    }
    if (args.expectedRevision !== 0) {
      return { status: 'conflict' as const, place: null };
    }
    const created: CloudPlace = {
      ...args,
      revision: 1,
      lastOpId: args.opId
    };
    this.places.set(args.key, created);
    return { status: 'applied' as const, place: created };
  }

  async upsertAlias(args: Parameters<SyncTransport['upsertAlias']>[0]) {
    if (args.from === args.key) return { status: 'rejected' as const };
    const target = this.entries.get(args.key);
    if (
      !target ||
      target.deletedAt !== undefined ||
      target.generation !== args.generation
    ) {
      return { status: 'tombstoned' as const };
    }
    const blocking = this.entries.get(args.from);
    if (blocking && blocking.deletedAt === undefined) {
      return { status: 'blocked_by_entry' as const };
    }
    const existing = this.aliases.get(args.from);
    const saved: CloudAlias = {
      from: args.from,
      key: args.key,
      generation: args.generation,
      revision: (existing?.revision ?? 0) + 1,
      lastOpId: args.opId
    };
    this.aliases.set(args.from, saved);
    return { status: 'applied' as const, alias: saved };
  }

  async close() {
    this.closed = true;
    this.listeners.clear();
  }
}

describe('pure sync engine', () => {
  test('reduceOutbox coalesces place updates, keeps earliest expectedRevision, and drops superseded ops', () => {
    const k1 = 'text:k1' as DocKey;
    const k2 = 'text:k2' as DocKey;
    const ops: OutboxOp[] = [
      {
        opId: 'p1',
        userId: 'u1',
        seq: 1,
        createdAt: 1,
        payload: {
          kind: 'upsertPlace',
          key: k1,
          generation: 'g1',
          docHash: 'a'.repeat(64),
          anchor: { index: 1, offset: 0 },
          read: 0.2,
          expectedRevision: 2,
          deviceId: 'd1',
          updatedAt: 10
        }
      },
      {
        opId: 'p2',
        userId: 'u1',
        seq: 2,
        createdAt: 2,
        payload: {
          kind: 'upsertPlace',
          key: k1,
          generation: 'g1',
          docHash: 'a'.repeat(64),
          anchor: { index: 3, offset: 4 },
          read: 0.6,
          expectedRevision: 3,
          deviceId: 'd1',
          updatedAt: 20
        }
      },
      {
        opId: 'p-dead',
        userId: 'u1',
        seq: 3,
        createdAt: 3,
        payload: {
          kind: 'upsertPlace',
          key: k2,
          generation: 'g2',
          docHash: 'b'.repeat(64),
          anchor: { index: 1, offset: 0 },
          read: 0.1,
          expectedRevision: 0,
          deviceId: 'd1',
          updatedAt: 30
        }
      },
      {
        opId: 'rem-k2',
        userId: 'u1',
        seq: 4,
        createdAt: 4,
        payload: {
          kind: 'removeEntries',
          items: [
            { key: k2, generation: 'g2', expectedRevision: 1, opId: 'rem-1' }
          ],
          deletedAt: 40
        }
      }
    ];

    const reduced = reduceOutbox(ops);
    expect(reduced.map((op) => op.opId)).toEqual(['p2', 'rem-k2']);
    expect(reduced[0]?.payload.kind).toBe('upsertPlace');
    if (reduced[0]?.payload.kind === 'upsertPlace') {
      expect(reduced[0].payload.expectedRevision).toBe(2);
      expect(reduced[0].payload.anchor).toEqual({ index: 3, offset: 4 });
    }
  });

  test('planMerge enforces tombstones beating stale devices and exact-key precedence over aliases', () => {
    const kDeleted = 'text:deleted' as DocKey;
    const kLive = 'text:live' as DocKey;
    const kExact = 'link:https://example.com/a' as DocKey;

    let counter = 0;
    const plan = planMerge(
      {
        entries: [
          {
            key: kDeleted,
            id: 'local-del',
            title: 'Stale deleted',
            kind: 'text',
            added: 1,
            opened: 999
          },
          {
            key: kExact,
            id: 'local-exact',
            title: 'Exact entry',
            kind: 'link',
            added: 5,
            opened: 10
          }
        ],
        docHashes: new Map([
          [kDeleted, '1'.repeat(64)],
          [kExact, '2'.repeat(64)]
        ]),
        places: new Map(),
        aliases: new Map([[kExact, kLive]])
      },
      {
        entries: [
          {
            key: kDeleted,
            generation: 'g-del',
            docHash: '1'.repeat(64),
            title: 'Stale deleted',
            kind: 'text',
            added: 1,
            opened: 50,
            revision: 2,
            lastOpId: 'op-del',
            deletedAt: 100
          },
          {
            key: kLive,
            generation: 'g-live',
            docHash: '3'.repeat(64),
            title: 'Cloud live',
            kind: 'text',
            added: 2,
            opened: 20,
            revision: 1,
            lastOpId: 'op-live'
          }
        ],
        places: [],
        aliases: [
          {
            from: kExact,
            key: kLive,
            generation: 'g-live',
            revision: 1,
            lastOpId: 'op-alias'
          }
        ],
        readyDocs: ['3'.repeat(64)]
      },
      new Map(),
      [],
      {
        userId: 'u1',
        deviceId: 'd1',
        newId: () => `id-${String(++counter)}`,
        now: 1000
      }
    );

    // Tombstone removes local copy even though local opened (999) > cloud opened (50)
    expect(plan.removeLocalKeys).toEqual([kDeleted]);
    expect(plan.entriesToPush.map((e) => e.key)).toEqual([kExact]);
    // Exact key at kExact blocks alias starting at kExact
    expect(plan.adoptAliases).toEqual([]);
    expect(plan.removeLocalAliases).toContain(kExact);
  });

  test('nextUploadStep handles present vs upload transitions', () => {
    expect(nextUploadStep({ status: 'present', r2Key: 'k' })).toEqual({
      state: 'done',
      r2Key: 'k'
    });
    expect(
      nextUploadStep({
        status: 'upload',
        r2Key: 'k',
        uploadUrl: 'https://r2.test/put',
        leaseId: 'l1'
      })
    ).toEqual({
      state: 'put_then_finish',
      r2Key: 'k',
      uploadUrl: 'https://r2.test/put',
      leaseId: 'l1'
    });
  });
});

describe('SyncSession end-to-end offline behavior', () => {
  test('sign-in merge uploads local-only once, pulls cloud-only into local cache, and preserves local Entry.id', async () => {
    const localKey = 'text:local-only' as DocKey;
    const cloudKey = 'text:cloud-only' as DocKey;
    const sharedKey = 'text:shared' as DocKey;

    const localDoc = makeDoc('Local Only', 'Local prose.');
    const cloudDoc = makeDoc('Cloud Only', 'Cloud prose.');
    const sharedDoc = makeDoc('Shared', 'Shared prose.');
    const cloudEnv = await encodeDocEnvelope(cloudDoc);
    const sharedEnv = await encodeDocEnvelope(sharedDoc);

    const store = new InMemoryLocalStore();
    store.entries.set(localKey, {
      key: localKey,
      id: 'local-id-1',
      title: 'Local Only',
      kind: 'text',
      added: 10,
      opened: 50,
      read: 0.3
    });
    store.docs.set(localKey, localDoc);
    store.places.set(localKey, { index: 0, offset: 3 });

    store.entries.set(sharedKey, {
      key: sharedKey,
      id: 'keep-my-open-reader-id',
      title: 'Shared',
      kind: 'text',
      added: 20,
      opened: 200
    });
    store.docs.set(sharedKey, sharedDoc);

    const transport = new FakeCloudTransport();
    const cloudR2Key = `deployments/test/users/u1/v1/${cloudEnv.hash}.json.gz`;
    transport.r2Objects.set(cloudR2Key, cloudEnv.gzipped);
    transport.readyDocs.add(cloudEnv.hash);
    transport.entries.set(cloudKey, {
      key: cloudKey,
      generation: 'cloud-gen-1',
      docHash: cloudEnv.hash,
      title: 'Cloud Only',
      kind: 'text',
      added: 5,
      opened: 80,
      revision: 1,
      lastOpId: 'op-c1'
    });
    transport.places.set(cloudKey, {
      key: cloudKey,
      generation: 'cloud-gen-1',
      docHash: cloudEnv.hash,
      anchor: { index: 0, offset: 4 },
      read: 0.6,
      revision: 1,
      lastOpId: 'op-cp1',
      deviceId: 'other',
      updatedAt: 80
    });

    const sharedR2Key = `deployments/test/users/u1/v1/${sharedEnv.hash}.json.gz`;
    transport.r2Objects.set(sharedR2Key, sharedEnv.gzipped);
    transport.readyDocs.add(sharedEnv.hash);
    transport.entries.set(sharedKey, {
      key: sharedKey,
      generation: 'cloud-shared-gen',
      docHash: sharedEnv.hash,
      title: 'Shared',
      kind: 'text',
      added: 15,
      opened: 100,
      revision: 1,
      lastOpId: 'op-s1'
    });

    const session = new SyncSession({
      userId: 'u1',
      deviceId: 'd1',
      transport,
      store
    });

    await session.start();

    // Local-only pushed + uploaded once
    expect(transport.uploadPutCount).toBe(1);
    expect(transport.entries.has(localKey)).toBe(true);
    expect(transport.places.get(localKey)?.anchor).toEqual({
      index: 0,
      offset: 3
    });

    // Cloud-only pulled and cached locally (1 download)
    expect(transport.downloadCount).toBe(1);
    expect(store.docs.get(cloudKey)).toEqual(cloudDoc);
    expect(store.places.get(cloudKey)).toEqual({ index: 0, offset: 4 });
    expect(store.entries.get(cloudKey)?.read).toBe(0.6);

    // Shared entry kept its local Entry.id and merged max(opened)=200, min(added)=15
    expect(store.entries.get(sharedKey)?.id).toBe('keep-my-open-reader-id');
    expect(transport.entries.get(sharedKey)?.opened).toBe(200);
    expect(transport.entries.get(sharedKey)?.added).toBe(15);

    // Repeating reconciliation makes ZERO extra uploads or downloads
    transport.emitSnapshot();
    await session.triggerFlush();
    expect(transport.uploadPutCount).toBe(1);
    expect(transport.downloadCount).toBe(1);

    await session.stop();
  });

  test('crash after R2 PUT before finishUpload reconciles on retry without a duplicate PUT', async () => {
    const key = 'text:crash-recovery' as DocKey;
    const doc = makeDoc('Crash Test');
    const store = new InMemoryLocalStore();
    store.entries.set(key, {
      key,
      id: 'local-1',
      title: 'Crash Test',
      kind: 'text',
      added: 10,
      opened: 10
    });
    store.docs.set(key, doc);

    const transport = new FakeCloudTransport();
    transport.failNextFinishUpload = true;

    const errors: unknown[] = [];
    const session = new SyncSession({
      userId: 'u1',
      deviceId: 'd1',
      transport,
      store,
      onError: (err) => errors.push(err)
    });

    await session.start();
    // PUT succeeded, then finishUpload threw before entry was linked
    expect(transport.uploadPutCount).toBe(1);
    expect(errors.length).toBe(1);
    expect(transport.entries.has(key)).toBe(false);

    // Retry reconciliation: prepareUpload detects the existing R2 object, marks ready, links entry with 0 extra PUTs
    transport.emitSnapshot();
    await session.triggerFlush();
    expect(transport.uploadPutCount).toBe(1);
    expect(transport.entries.has(key)).toBe(true);

    await session.stop();
  });

  test('stale place revision is rejected, intentional backward reading succeeds, and explicit restore mints new generation', async () => {
    const key = 'text:book' as DocKey;
    const doc = makeDoc('Book', 'Longer paragraph for reading progress.');
    const env = await encodeDocEnvelope(doc);
    const store = new InMemoryLocalStore();
    const transport = new FakeCloudTransport();

    const r2Key = `deployments/test/users/u1/v1/${env.hash}.json.gz`;
    transport.r2Objects.set(r2Key, env.gzipped);
    transport.readyDocs.add(env.hash);
    transport.entries.set(key, {
      key,
      generation: 'gen-1',
      docHash: env.hash,
      title: 'Book',
      kind: 'text',
      added: 1,
      opened: 1,
      revision: 1,
      lastOpId: 'op-1'
    });
    transport.places.set(key, {
      key,
      generation: 'gen-1',
      docHash: env.hash,
      anchor: { index: 0, offset: 20 },
      read: 0.8,
      revision: 2,
      lastOpId: 'op-other-device',
      deviceId: 'phone-b',
      updatedAt: 50
    });

    const session = new SyncSession({
      userId: 'u1',
      deviceId: 'phone-a',
      transport,
      store,
      placeThrottleMs: 10_000
    });
    await session.start();
    expect(store.places.get(key)).toEqual({ index: 0, offset: 20 });

    // Intentional backward reading from 80% back to 20% at revision 2 succeeds!
    session.noteRemotePlace(key, { index: 0, offset: 4 }, 0.2);
    await session.flushRemotePlace();
    expect(transport.places.get(key)?.anchor).toEqual({ index: 0, offset: 4 });
    expect(transport.places.get(key)?.read).toBe(0.2);
    expect(transport.places.get(key)?.revision).toBe(3);

    // Simulate another device advancing place to revision 4 while phone-a has stale expectedRevision=3
    transport.places.set(key, {
      key,
      generation: 'gen-1',
      docHash: env.hash,
      anchor: { index: 0, offset: 30 },
      read: 0.9,
      revision: 4,
      lastOpId: 'op-phone-b-4',
      deviceId: 'phone-b',
      updatedAt: 90
    });
    session.noteRemotePlace(key, { index: 0, offset: 8 }, 0.4);
    await session.flushRemotePlace();
    // Stale revision rejected -> cloud stays at revision 4 (offset 30) and local adopts it!
    expect(transport.places.get(key)?.anchor).toEqual({ index: 0, offset: 30 });
    expect(store.places.get(key)).toEqual({ index: 0, offset: 30 });

    // Explicit remove + Undo restore creates a NEW generation
    const removedEntry = store.entries.get(key)!;
    const removeWrite = session.buildRemoveSyncWrite()([
      {
        saved: {
          entry: removedEntry,
          doc,
          place: { index: 0, offset: 30 }
        },
        aliases: []
      }
    ]);
    expect(removeWrite).toBeDefined();
    await store.writeSyncRecords(removeWrite!);
    store.entries.delete(key);
    await session.triggerFlush();
    expect(transport.entries.get(key)?.deletedAt).toBeDefined();
    expect(transport.entries.get(key)?.revision).toBe(2);

    const restoreEnvelopes = await session.prepareRestoreEnvelopes([
      {
        saved: {
          entry: removedEntry,
          doc,
          place: { index: 0, offset: 30 }
        },
        aliases: []
      }
    ]);
    const restoreWrite = session.buildRestoreSyncWrite(restoreEnvelopes)([
      {
        saved: {
          entry: removedEntry,
          doc,
          place: { index: 0, offset: 30 }
        },
        aliases: []
      }
    ]);
    await store.writeSyncRecords(restoreWrite!);
    store.entries.set(key, removedEntry);
    await session.triggerFlush();
    const restoredCloud = transport.entries.get(key);
    expect(restoredCloud?.deletedAt).toBeUndefined();
    expect(restoredCloud?.generation).not.toBe('gen-1');
    expect(restoredCloud?.revision).toBe(3);

    await session.stop();
  });

  test('sign-out mid-flight discards late responses, closes transport, and keeps local library intact', async () => {
    const localKey = 'text:keep-me' as DocKey;
    const cloudKey = 'text:late-cloud' as DocKey;
    const doc = makeDoc('Keep Me');
    const cloudDoc = makeDoc('Late Cloud');
    const cloudEnv = await encodeDocEnvelope(cloudDoc);

    const store = new InMemoryLocalStore();
    store.entries.set(localKey, {
      key: localKey,
      id: 'id-local',
      title: 'Keep Me',
      kind: 'text',
      added: 1,
      opened: 1
    });
    store.docs.set(localKey, doc);

    const transport = new FakeCloudTransport();
    const cloudR2Key = `deployments/test/users/u1/v1/${cloudEnv.hash}.json.gz`;
    transport.r2Objects.set(cloudR2Key, cloudEnv.gzipped);
    transport.readyDocs.add(cloudEnv.hash);
    transport.entries.set(cloudKey, {
      key: cloudKey,
      generation: 'g-late',
      docHash: cloudEnv.hash,
      title: 'Late Cloud',
      kind: 'text',
      added: 1,
      opened: 2,
      revision: 1,
      lastOpId: 'op-late'
    });
    // Also tombstone localKey in cloud to prove late snapshot is NOT applied after sign-out!
    transport.entries.set(localKey, {
      key: localKey,
      generation: 'g-del',
      docHash: 'a'.repeat(64),
      title: 'Keep Me',
      kind: 'text',
      added: 1,
      opened: 1,
      revision: 2,
      lastOpId: 'op-del',
      deletedAt: 50
    });

    let releaseSnapshot: (() => void) | undefined;
    transport.holdNextFetchSnapshot = new Promise<void>((resolve) => {
      releaseSnapshot = resolve;
    });

    const session = new SyncSession({
      userId: 'u1',
      deviceId: 'd1',
      transport,
      store
    });

    const starting = session.start();
    // Wait a tick so fetchSnapshot is in-flight
    await new Promise((resolve) => setTimeout(resolve, 0));

    // Sign out mid-flight!
    await session.stop();
    expect(transport.closed).toBe(true);

    // Release the late snapshot response
    releaseSnapshot?.();
    await starting;

    // Local IndexedDB library is untouched and late cloud entries were discarded!
    expect(store.entries.has(localKey)).toBe(true);
    expect(store.entries.has(cloudKey)).toBe(false);
    expect(store.meta.get(syncMetaId('u1', cloudKey))).toBeUndefined();
  });

  test('deleting an item before its first upload (queued or in-flight) never leaves a live cloud entry or resurrects locally', async () => {
    const queuedKey = 'text:delete-before-upload-queued' as DocKey;
    const inFlightKey = 'text:delete-before-upload-inflight' as DocKey;
    const queuedDoc = makeDoc('Queued Delete');
    const inFlightDoc = makeDoc('InFlight Delete');

    const store = new InMemoryLocalStore();
    const transport = new FakeCloudTransport();
    const session = new SyncSession({
      userId: 'u1',
      deviceId: 'd1',
      transport,
      store
    });
    await session.start();

    // Case A: Keep locally, then delete BEFORE flush starts
    const queuedEnv = await session.prepareDocEnvelope(queuedKey, queuedDoc);
    const queuedEntry: Entry = {
      key: queuedKey,
      id: 'id-queued',
      title: 'Queued Delete',
      kind: 'text',
      added: 10,
      opened: 10
    };
    const keepQueuedWrite = session.buildKeepSyncWrite(
      queuedKey,
      queuedKey,
      queuedEnv,
      10
    )({ entry: queuedEntry, doc: queuedDoc, place: undefined });
    store.entries.set(queuedKey, queuedEntry);
    store.docs.set(queuedKey, queuedDoc);
    await store.writeSyncRecords(keepQueuedWrite!);

    const removeQueuedWrite = session.buildRemoveSyncWrite()([
      {
        saved: { entry: queuedEntry, doc: queuedDoc, place: undefined },
        aliases: []
      }
    ]);
    store.entries.delete(queuedKey);
    store.docs.delete(queuedKey);
    await store.writeSyncRecords(removeQueuedWrite!);

    await session.triggerFlush();
    transport.emitSnapshot();
    await session.triggerFlush();

    expect(transport.uploadPutCount).toBe(0);
    expect(transport.entries.has(queuedKey)).toBe(false);
    expect(store.entries.has(queuedKey)).toBe(false);
    expect(store.outbox.size).toBe(0);

    // Case B: Keep locally, start flush, pause while upsertEntry is on the wire, delete, then release
    const inFlightEnv = await session.prepareDocEnvelope(
      inFlightKey,
      inFlightDoc
    );
    const inFlightEntry: Entry = {
      key: inFlightKey,
      id: 'id-inflight',
      title: 'InFlight Delete',
      kind: 'text',
      added: 20,
      opened: 20
    };
    const keepInFlightWrite = session.buildKeepSyncWrite(
      inFlightKey,
      inFlightKey,
      inFlightEnv,
      20
    )({ entry: inFlightEntry, doc: inFlightDoc, place: undefined });
    store.entries.set(inFlightKey, inFlightEntry);
    store.docs.set(inFlightKey, inFlightDoc);
    await store.writeSyncRecords(keepInFlightWrite!);

    let releaseUpsert: (() => void) | undefined;
    let reachedUpsert: (() => void) | undefined;
    const upsertStarted = new Promise<void>((resolve) => {
      reachedUpsert = resolve;
    });
    transport.onBeforeUpsertEntry = async (args) => {
      if (args.key !== inFlightKey) return;
      transport.onBeforeUpsertEntry = undefined;
      reachedUpsert?.();
      await new Promise<void>((resolve) => {
        releaseUpsert = resolve;
      });
    };

    const flushing = session.triggerFlush();
    await upsertStarted;

    // Delete locally while upsertEntry is in-flight!
    const removeInFlightWrite = session.buildRemoveSyncWrite()([
      {
        saved: { entry: inFlightEntry, doc: inFlightDoc, place: undefined },
        aliases: []
      }
    ]);
    store.entries.delete(inFlightKey);
    store.docs.delete(inFlightKey);
    await store.writeSyncRecords(removeInFlightWrite!);

    releaseUpsert?.();
    await flushing;

    // Snapshot after completion must never resurrect the deleted entry
    transport.emitSnapshot();
    await session.triggerFlush();

    expect(store.entries.has(inFlightKey)).toBe(false);
    const cloudEntry = transport.entries.get(inFlightKey);
    expect(cloudEntry === undefined || cloudEntry.deletedAt !== undefined).toBe(
      true
    );
    expect(store.outbox.size).toBe(0);

    await session.stop();
  });

  test('overlapping place flushes use fresh revisions, coalesce queued positions, and preserve the latest anchor', async () => {
    const key = 'text:overlap-place' as DocKey;
    const doc = makeDoc('Overlap Place');
    const env = await encodeDocEnvelope(doc);

    const store = new InMemoryLocalStore();
    const transport = new FakeCloudTransport();
    const r2Key = `deployments/test/users/u1/v1/${env.hash}.json.gz`;
    transport.r2Objects.set(r2Key, env.gzipped);
    transport.readyDocs.add(env.hash);
    transport.entries.set(key, {
      key,
      generation: 'g1',
      docHash: env.hash,
      title: 'Overlap Place',
      kind: 'text',
      added: 1,
      opened: 1,
      revision: 1,
      lastOpId: 'op-e1'
    });
    transport.places.set(key, {
      key,
      generation: 'g1',
      docHash: env.hash,
      anchor: { index: 0, offset: 1 },
      read: 0.1,
      revision: 1,
      lastOpId: 'op-p1',
      deviceId: 'd1',
      updatedAt: 10
    });

    const session = new SyncSession({
      userId: 'u1',
      deviceId: 'd1',
      transport,
      store,
      placeThrottleMs: 10_000
    });
    await session.start();
    expect(store.places.get(key)).toEqual({ index: 0, offset: 1 });

    let releaseFirstPlace: (() => void) | undefined;
    let firstPlaceReached: (() => void) | undefined;
    const waitFirstPlace = new Promise<void>((resolve) => {
      firstPlaceReached = resolve;
    });
    transport.onBeforeUpsertPlace = async (args) => {
      if (args.anchor.offset !== 4) return;
      transport.onBeforeUpsertPlace = undefined;
      firstPlaceReached?.();
      await new Promise<void>((resolve) => {
        releaseFirstPlace = resolve;
      });
    };

    // First flush sends offset 4 (expectedRevision 1) and pauses in-flight
    store.places.set(key, { index: 0, offset: 4 });
    session.noteRemotePlace(key, { index: 0, offset: 4 }, 0.4);
    const firstFlush = session.flushRemotePlace();
    await waitFirstPlace;

    // While offset 4 is in-flight, user advances to 6 then 8 and flushes both
    store.places.set(key, { index: 0, offset: 6 });
    session.noteRemotePlace(key, { index: 0, offset: 6 }, 0.6);
    const secondFlush = session.flushRemotePlace();

    store.places.set(key, { index: 0, offset: 8 });
    session.noteRemotePlace(key, { index: 0, offset: 8 }, 0.8);
    const thirdFlush = session.flushRemotePlace();

    releaseFirstPlace?.();
    await Promise.all([firstFlush, secondFlush, thirdFlush]);

    // Latest position (8) won at revision 3, 6 was coalesced, and local place was not reverted to 4
    expect(transport.places.get(key)?.anchor).toEqual({ index: 0, offset: 8 });
    expect(transport.places.get(key)?.read).toBe(0.8);
    expect(transport.places.get(key)?.revision).toBe(3);
    expect(store.places.get(key)).toEqual({ index: 0, offset: 8 });
    expect(transport.upsertPlaceCalls).toBe(2);

    await session.stop();
  });

  test('cloud pull replans instead of overwriting local edits or deletes made during R2 downloads', async () => {
    const cloudNewKey = 'text:cloud-download' as DocKey;
    const scrolledKey = 'text:scrolled-during-download' as DocKey;
    const deletedKey = 'text:deleted-during-download' as DocKey;

    const cloudNewDoc = makeDoc('Cloud New', 'Downloaded prose.');
    const scrolledDoc = makeDoc('Scrolled', 'Scrolled prose.');
    const deletedDoc = makeDoc('Deleted', 'Deleted prose.');

    const cloudNewEnv = await encodeDocEnvelope(cloudNewDoc);
    const scrolledEnv = await encodeDocEnvelope(scrolledDoc);
    const deletedEnv = await encodeDocEnvelope(deletedDoc);

    const store = new InMemoryLocalStore();
    const transport = new FakeCloudTransport();

    for (const env of [cloudNewEnv, scrolledEnv, deletedEnv]) {
      transport.r2Objects.set(
        `deployments/test/users/u1/v1/${env.hash}.json.gz`,
        env.gzipped
      );
      transport.readyDocs.add(env.hash);
    }

    // Seed two already-synced entries first
    transport.entries.set(scrolledKey, {
      key: scrolledKey,
      generation: 'g-scroll',
      docHash: scrolledEnv.hash,
      title: 'Scrolled',
      kind: 'text',
      added: 1,
      opened: 10,
      revision: 1,
      lastOpId: 'op-sc1'
    });
    transport.places.set(scrolledKey, {
      key: scrolledKey,
      generation: 'g-scroll',
      docHash: scrolledEnv.hash,
      anchor: { index: 0, offset: 2 },
      read: 0.2,
      revision: 1,
      lastOpId: 'op-scp1',
      deviceId: 'other',
      updatedAt: 10
    });
    transport.entries.set(deletedKey, {
      key: deletedKey,
      generation: 'g-del',
      docHash: deletedEnv.hash,
      title: 'Deleted',
      kind: 'text',
      added: 1,
      opened: 10,
      revision: 1,
      lastOpId: 'op-d1'
    });

    const session = new SyncSession({
      userId: 'u1',
      deviceId: 'd1',
      transport,
      store,
      placeThrottleMs: 10_000
    });
    await session.start();
    expect(store.places.get(scrolledKey)).toEqual({ index: 0, offset: 2 });
    expect(store.entries.has(deletedKey)).toBe(true);

    // Now cloud adds cloudNewKey AND advances scrolledKey's place to rev 2 (offset 5)
    transport.entries.set(cloudNewKey, {
      key: cloudNewKey,
      generation: 'g-new',
      docHash: cloudNewEnv.hash,
      title: 'Cloud New',
      kind: 'text',
      added: 20,
      opened: 20,
      revision: 1,
      lastOpId: 'op-new1'
    });
    transport.places.set(scrolledKey, {
      key: scrolledKey,
      generation: 'g-scroll',
      docHash: scrolledEnv.hash,
      anchor: { index: 0, offset: 5 },
      read: 0.5,
      revision: 2,
      lastOpId: 'op-scp2',
      deviceId: 'other',
      updatedAt: 20
    });

    const downloadsBefore = transport.downloadCount;
    let releaseDownload: (() => void) | undefined;
    let downloadReached: (() => void) | undefined;
    const waitDownload = new Promise<void>((resolve) => {
      downloadReached = resolve;
    });
    transport.onBeforeDownloadBlob = async () => {
      transport.onBeforeDownloadBlob = undefined;
      downloadReached?.();
      await new Promise<void>((resolve) => {
        releaseDownload = resolve;
      });
    };

    transport.emitSnapshot();
    await waitDownload;

    // While cloudNewKey is downloading, user locally scrolls scrolledKey to offset 9 AND deletes deletedKey!
    const currentScrolled = store.entries.get(scrolledKey)!;
    store.places.set(scrolledKey, { index: 0, offset: 9 });
    store.entries.set(scrolledKey, { ...currentScrolled, read: 0.9 });
    session.noteRemotePlace(scrolledKey, { index: 0, offset: 9 }, 0.9);

    const currentDeleted = store.entries.get(deletedKey)!;
    const removeWrite = session.buildRemoveSyncWrite()([
      {
        saved: { entry: currentDeleted, doc: deletedDoc, place: undefined },
        aliases: []
      }
    ]);
    store.entries.delete(deletedKey);
    store.docs.delete(deletedKey);
    await store.writeSyncRecords(removeWrite!);

    releaseDownload?.();
    await session.triggerFlush();

    // New cloud doc arrived with only ONE download (replan reused downloaded blob)
    expect(store.docs.get(cloudNewKey)).toEqual(cloudNewDoc);
    expect(transport.downloadCount - downloadsBefore).toBe(1);
    // Local scroll to offset 9 was NOT overwritten by stale cloud pull
    expect(store.places.get(scrolledKey)).toEqual({ index: 0, offset: 9 });
    // Deleted item was NOT resurrected and was tombstoned in cloud
    expect(store.entries.has(deletedKey)).toBe(false);
    expect(transport.entries.get(deletedKey)?.deletedAt).toBeDefined();

    await session.stop();
  });

  test('failed initial merge retries cleanly on triggerFlush without requiring a new snapshot', async () => {
    const key = 'text:retry-initial-merge' as DocKey;
    const aliasFrom = 'link:https://example.com/initial-alias' as DocKey;
    const doc = makeDoc('Initial Merge Retry');

    const store = new InMemoryLocalStore();
    store.entries.set(key, {
      key,
      id: 'id-initial',
      title: 'Initial Merge Retry',
      kind: 'text',
      added: 5,
      opened: 25,
      read: 0.4
    });
    store.docs.set(key, doc);
    store.places.set(key, { index: 0, offset: 7 });
    store.aliases.set(aliasFrom, key);

    const transport = new FakeCloudTransport();
    transport.failNextUpsertEntry = true;

    const errors: unknown[] = [];
    const session = new SyncSession({
      userId: 'u1',
      deviceId: 'd1',
      transport,
      store,
      onError: (err) => errors.push(err)
    });

    await session.start();
    expect(errors.length).toBe(1);
    expect(transport.entries.has(key)).toBe(false);
    // Outbox persisted the merge ops so triggerFlush alone can retry!
    expect(store.outbox.size).toBeGreaterThan(0);

    await session.triggerFlush();
    expect(transport.entries.has(key)).toBe(true);
    expect(transport.places.get(key)?.anchor).toEqual({ index: 0, offset: 7 });
    expect(transport.aliases.get(aliasFrom)?.key).toBe(key);
    expect(store.outbox.size).toBe(0);
    expect(transport.uploadPutCount).toBe(1);

    await session.stop();

    // Also verify retry when fetchSnapshot itself fails during start()
    const key2 = 'text:retry-fetch-snapshot' as DocKey;
    const doc2 = makeDoc('Offline Start');
    const store2 = new InMemoryLocalStore();
    store2.entries.set(key2, {
      key: key2,
      id: 'id-offline-start',
      title: 'Offline Start',
      kind: 'text',
      added: 1,
      opened: 2
    });
    store2.docs.set(key2, doc2);

    const transport2 = new FakeCloudTransport();
    transport2.failNextFetchSnapshot = true;
    const errors2: unknown[] = [];
    const session2 = new SyncSession({
      userId: 'u1',
      deviceId: 'd1',
      transport: transport2,
      store: store2,
      onError: (err) => errors2.push(err)
    });

    await session2.start();
    expect(errors2.length).toBe(1);
    expect(transport2.entries.has(key2)).toBe(false);

    await session2.triggerFlush();
    expect(transport2.entries.has(key2)).toBe(true);
    expect(transport2.uploadPutCount).toBe(1);

    await session2.stop();
  });

  test('cloud document replacement updates cached envelope hash so subsequent snapshots make zero repeat downloads', async () => {
    const key = 'text:replaced-doc' as DocKey;
    const docV1 = makeDoc('Replaced Doc', 'Original version one.');
    const docV2 = makeDoc('Replaced Doc', 'Updated version two.');
    const envV1 = await encodeDocEnvelope(docV1);
    const envV2 = await encodeDocEnvelope(docV2);

    const store = new InMemoryLocalStore();
    store.entries.set(key, {
      key,
      id: 'id-v1',
      title: 'Replaced Doc',
      kind: 'text',
      added: 1,
      opened: 10
    });
    store.docs.set(key, docV1);

    const transport = new FakeCloudTransport();
    transport.r2Objects.set(
      `deployments/test/users/u1/v1/${envV1.hash}.json.gz`,
      envV1.gzipped
    );
    transport.readyDocs.add(envV1.hash);
    transport.entries.set(key, {
      key,
      generation: 'gen-v1',
      docHash: envV1.hash,
      title: 'Replaced Doc',
      kind: 'text',
      added: 1,
      opened: 10,
      revision: 1,
      lastOpId: 'op-v1'
    });

    const session = new SyncSession({
      userId: 'u1',
      deviceId: 'd1',
      transport,
      store
    });
    await session.start();
    expect(transport.downloadCount).toBe(0);

    // Another device replaces the document in cloud with V2
    transport.r2Objects.set(
      `deployments/test/users/u1/v1/${envV2.hash}.json.gz`,
      envV2.gzipped
    );
    transport.readyDocs.add(envV2.hash);
    transport.entries.set(key, {
      key,
      generation: 'gen-v2',
      docHash: envV2.hash,
      title: 'Replaced Doc',
      kind: 'text',
      added: 1,
      opened: 20,
      revision: 3,
      lastOpId: 'op-v2'
    });

    transport.emitSnapshot();
    await session.triggerFlush();
    expect(transport.downloadCount).toBe(1);
    expect(store.docs.get(key)).toEqual(docV2);

    // Subsequent unchanged snapshots must NOT re-download V2!
    transport.emitSnapshot();
    transport.emitSnapshot();
    await session.triggerFlush();
    expect(transport.downloadCount).toBe(1);
    expect(store.docs.get(key)).toEqual(docV2);

    await session.stop();
  });

  test('returning to the saved cloud anchor cancels the pending throttled update and sends nothing', async () => {
    const key = 'text:return-anchor' as DocKey;
    const doc = makeDoc('Return Anchor');
    const env = await encodeDocEnvelope(doc);

    const store = new InMemoryLocalStore();
    const transport = new FakeCloudTransport();
    transport.r2Objects.set(
      `deployments/test/users/u1/v1/${env.hash}.json.gz`,
      env.gzipped
    );
    transport.readyDocs.add(env.hash);
    transport.entries.set(key, {
      key,
      generation: 'g1',
      docHash: env.hash,
      title: 'Return Anchor',
      kind: 'text',
      added: 1,
      opened: 1,
      revision: 1,
      lastOpId: 'op-e1'
    });
    transport.places.set(key, {
      key,
      generation: 'g1',
      docHash: env.hash,
      anchor: { index: 0, offset: 1 },
      read: 0.1,
      revision: 1,
      lastOpId: 'op-p1',
      deviceId: 'd1',
      updatedAt: 10
    });

    const session = new SyncSession({
      userId: 'u1',
      deviceId: 'd1',
      transport,
      store,
      placeThrottleMs: 20
    });
    await session.start();
    expect(transport.upsertPlaceCalls).toBe(0);

    // Move 1 -> 4 -> 1 before throttle fires
    session.noteRemotePlace(key, { index: 0, offset: 4 }, 0.4);
    session.noteRemotePlace(key, { index: 0, offset: 1 }, 0.1);

    // Wait past throttle window and also flush explicitly
    await new Promise((resolve) => setTimeout(resolve, 60));
    await session.flushRemotePlace();

    expect(transport.upsertPlaceCalls).toBe(0);
    expect(transport.places.get(key)?.anchor).toEqual({ index: 0, offset: 1 });
    expect(transport.places.get(key)?.read).toBe(0.1);
    expect(transport.places.get(key)?.revision).toBe(1);

    await session.stop();
  });

  test('oversized local document is skipped during reconciliation without blocking other documents from syncing', async () => {
    const hugeKey = 'text:huge-local' as DocKey;
    const normalKey = 'text:normal-local' as DocKey;
    const hugeDoc: Doc = {
      title: 'Huge Local',
      origin: { kind: 'text' },
      sections: [
        {
          title: undefined,
          paragraphs: ['y'.repeat(MAX_UNCOMPRESSED_DOC_BYTES + 1024)]
        }
      ]
    };
    const normalDoc = makeDoc('Normal Local', 'Fits comfortably.');

    const store = new InMemoryLocalStore();
    store.entries.set(hugeKey, {
      key: hugeKey,
      id: 'id-huge',
      title: 'Huge Local',
      kind: 'text',
      added: 1,
      opened: 2
    });
    store.docs.set(hugeKey, hugeDoc);
    store.entries.set(normalKey, {
      key: normalKey,
      id: 'id-normal',
      title: 'Normal Local',
      kind: 'text',
      added: 3,
      opened: 4
    });
    store.docs.set(normalKey, normalDoc);

    const transport = new FakeCloudTransport();
    const errors: unknown[] = [];
    const session = new SyncSession({
      userId: 'u1',
      deviceId: 'd1',
      transport,
      store,
      onError: (err) => errors.push(err)
    });

    await session.start();

    expect(errors.length).toBe(1);
    // Huge doc stays locally without uploading, while normal doc syncs cleanly
    expect(store.entries.has(hugeKey)).toBe(true);
    expect(transport.entries.has(hugeKey)).toBe(false);
    expect(transport.entries.has(normalKey)).toBe(true);

    await session.stop();
  });

  test('retries an interrupted pull snapshot on triggerFlush after initial reconciliation', async () => {
    const store = new InMemoryLocalStore();
    const transport = new FakeCloudTransport();
    const errors: unknown[] = [];

    const session = new SyncSession({
      userId: 'u1',
      deviceId: 'd1',
      transport,
      store,
      onError: (err) => errors.push(err)
    });

    await session.start();
    expect(errors).toHaveLength(0);

    // After initial sync completes, another device adds a cloud document and R2 download fails once.
    const key = 'text:later-pull' as DocKey;
    const doc = makeDoc('Later Pull', 'Pulled after reconnect.');
    const env = await encodeDocEnvelope(doc);
    transport.r2Objects.set(
      `deployments/test/users/u1/v1/${env.hash}.json.gz`,
      env.gzipped
    );
    transport.readyDocs.add(env.hash);
    transport.entries.set(key, {
      key,
      generation: 'g-later',
      docHash: env.hash,
      title: 'Later Pull',
      kind: 'text',
      added: 10,
      opened: 20,
      revision: 1,
      lastOpId: 'op-later'
    });
    transport.failNextDownloadBlob = true;

    transport.emitSnapshot();
    // Wait for queued reconcileSnapshot to fail before calling triggerFlush.
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(errors).toHaveLength(1);
    expect(store.entries.has(key)).toBe(false);

    // Reconnect / visibilitychange triggers flush, which retries the interrupted snapshot pull.
    await session.triggerFlush();
    expect(store.entries.has(key)).toBe(true);
    expect(store.docs.get(key)).toEqual(doc);
    expect(transport.downloadCount).toBe(1);

    // Another triggerFlush does not re-download once the snapshot succeeded.
    await session.triggerFlush();
    expect(transport.downloadCount).toBe(1);

    await session.stop();
  });

  test('stops draining outbox when ackOutbox returns false instead of resending mutations in a loop', async () => {
    const key = 'text:ack-fail' as DocKey;
    const doc = makeDoc('Ack Fail', 'Single send.');
    const store = new InMemoryLocalStore();
    store.entries.set(key, {
      key,
      id: 'id-ack-1',
      title: 'Ack Fail',
      kind: 'text',
      added: 1,
      opened: 2
    });
    store.docs.set(key, doc);

    const transport = new FakeCloudTransport();
    const errors: unknown[] = [];
    const session = new SyncSession({
      userId: 'u1',
      deviceId: 'd1',
      transport,
      store,
      onError: (err) => errors.push(err)
    });

    store.failNextAckOutbox = true;
    await session.start();

    expect(transport.upsertEntryCalls).toBe(1);
    expect(errors).toHaveLength(1);
    expect(store.outbox.size).toBe(1);

    // Later flush succeeds and clears the outbox.
    await session.triggerFlush();
    expect(store.outbox.size).toBe(0);
    expect(transport.entries.has(key)).toBe(true);

    await session.stop();
  });

  test('does not carry local reading place or Entry.id across cloud document body replacement', async () => {
    const key = 'text:body-replace-place' as DocKey;
    const docV1 = makeDoc('Body V1', 'Old body text.');
    const docV2 = makeDoc('Body V2', 'Brand new replacement body.');
    const envV1 = await encodeDocEnvelope(docV1);
    const envV2 = await encodeDocEnvelope(docV2);

    // Direct planMerge verification
    let counter = 0;
    const plan = planMerge(
      {
        entries: [
          {
            key,
            id: 'old-local-id',
            title: 'Body V1',
            kind: 'text',
            added: 1,
            opened: 10,
            read: 0.5
          }
        ],
        docHashes: new Map([[key, envV1.hash]]),
        places: new Map([[key, { index: 0, offset: 5 }]]),
        aliases: new Map()
      },
      {
        entries: [
          {
            key,
            generation: 'gen-v2',
            docHash: envV2.hash,
            title: 'Body V2',
            kind: 'text',
            added: 1,
            opened: 20,
            revision: 2,
            lastOpId: 'op-v2'
          }
        ],
        places: [],
        aliases: [],
        readyDocs: [envV2.hash]
      },
      new Map(),
      [],
      {
        userId: 'u1',
        deviceId: 'd1',
        newId: () => `new-id-${String(++counter)}`,
        now: 100
      }
    );

    expect(plan.placesToPush).toEqual([]);
    expect(plan.adoptEntries).toHaveLength(1);
    expect(plan.adoptEntries[0]?.needsDocDownload).toBe(true);
    expect(plan.adoptEntries[0]?.entry.id).not.toBe('old-local-id');
    expect(plan.adoptEntries[0]?.entry.read).toBeUndefined();

    // End-to-end SyncSession verification
    const store = new InMemoryLocalStore();
    store.entries.set(key, {
      key,
      id: 'old-local-id',
      title: 'Body V1',
      kind: 'text',
      added: 1,
      opened: 10,
      read: 0.5
    });
    store.docs.set(key, docV1);
    store.places.set(key, { index: 0, offset: 5 });

    const transport = new FakeCloudTransport();
    transport.r2Objects.set(
      `deployments/test/users/u1/v1/${envV2.hash}.json.gz`,
      envV2.gzipped
    );
    transport.readyDocs.add(envV2.hash);
    transport.entries.set(key, {
      key,
      generation: 'gen-v2',
      docHash: envV2.hash,
      title: 'Body V2',
      kind: 'text',
      added: 1,
      opened: 20,
      revision: 2,
      lastOpId: 'op-v2'
    });

    const session = new SyncSession({
      userId: 'u1',
      deviceId: 'd1',
      transport,
      store
    });
    await session.start();

    expect(store.docs.get(key)).toEqual(docV2);
    expect(store.entries.get(key)?.id).not.toBe('old-local-id');
    expect(store.entries.get(key)?.read).toBeUndefined();
    expect(store.places.get(key)).toBeUndefined();
    expect(transport.places.has(key)).toBe(false);
    expect(transport.upsertPlaceCalls).toBe(0);

    await session.stop();
  });

  test('uploads more than four local documents cleanly and keeps docHash cache without repeat transfers', async () => {
    const store = new InMemoryLocalStore();
    for (let i = 0; i < 6; i += 1) {
      const key = `text:bulk-${String(i)}` as DocKey;
      store.entries.set(key, {
        key,
        id: `id-bulk-${String(i)}`,
        title: `Book ${String(i)}`,
        kind: 'text',
        added: i + 1,
        opened: i + 10
      });
      store.docs.set(key, makeDoc(`Book ${String(i)}`, `Content ${String(i)}`));
    }

    const transport = new FakeCloudTransport();
    const session = new SyncSession({
      userId: 'u1',
      deviceId: 'd1',
      transport,
      store
    });

    await session.start();
    expect(transport.uploadPutCount).toBe(6);
    expect(transport.entries.size).toBe(6);

    transport.emitSnapshot();
    await session.triggerFlush();
    expect(transport.uploadPutCount).toBe(6);
    expect(transport.downloadCount).toBe(0);

    await session.stop();
  });

  test('never emits synced after ackOutbox failure, missing doc upload, or subscription error until sync cleanly recovers', async () => {
    const key = 'text:status-guard' as DocKey;
    const doc = makeDoc('Status Guard', 'Must stay in error until clean.');
    const store = new InMemoryLocalStore();
    store.entries.set(key, {
      key,
      id: 'id-status-guard',
      title: 'Status Guard',
      kind: 'text',
      added: 1,
      opened: 2
    });
    store.docs.set(key, doc);

    const transport = new FakeCloudTransport();
    const statuses: string[] = [];
    const errors: unknown[] = [];
    const session = new SyncSession({
      userId: 'u1',
      deviceId: 'd1',
      transport,
      store,
      onStatusChange: (status) => statuses.push(status),
      onError: (err) => errors.push(err)
    });

    // 1. ackOutbox failure during initial start must end on 'error', NOT 'synced'
    store.failNextAckOutbox = true;
    await session.start();
    expect(errors).toHaveLength(1);
    expect(statuses.at(-1)).toBe('error');
    expect(statuses).not.toContain('synced');

    // Recovery flush drains outbox cleanly and reaches 'synced'
    await session.triggerFlush();
    expect(store.outbox.size).toBe(0);
    expect(statuses.at(-1)).toBe('synced');

    // 2. Subscription error keeps status on 'error' even across a no-op flushRemotePlace
    transport.emitError(new Error('WebSocket disconnected'));
    expect(statuses.at(-1)).toBe('error');
    session.noteRemotePlace(key, { index: 0, offset: 0 }, 0);
    await session.flushRemotePlace();
    // Outbox wrote a place update that flushed cleanly, or if same place was skipped,
    // verify explicit error on missing doc upload never emits 'synced'.
    await session.triggerFlush();
    expect(statuses.at(-1)).toBe('synced');

    // 3. Missing local doc during outbox upload reports 'error' and does not emit 'synced'
    const missingKey = 'text:missing-doc' as DocKey;
    const missingEnv = await encodeDocEnvelope(makeDoc('Missing'));
    await store.writeSyncRecords({
      outbox: [
        {
          opId: 'op-missing',
          userId: 'u1',
          seq: 99,
          createdAt: 100,
          payload: {
            kind: 'upsertEntry',
            key: missingKey,
            generation: 'g-miss',
            docHash: missingEnv.hash,
            title: 'Missing',
            entryKind: 'text',
            added: 100,
            opened: 100
          }
        }
      ]
    });
    const beforeMissing = statuses.length;
    await session.triggerFlush();
    const afterMissing = statuses.slice(beforeMissing);
    expect(afterMissing.at(-1)).toBe('error');
    expect(afterMissing).not.toContain('synced');

    await session.stop();
  });

  test('after subscribeSnapshot error, empty triggerFlush requires a real remote snapshot before emitting synced', async () => {
    const store = new InMemoryLocalStore();
    const transport = new FakeCloudTransport();
    const statuses: string[] = [];

    const session = new SyncSession({
      userId: 'u1',
      deviceId: 'd1',
      transport,
      store,
      onStatusChange: (status) => statuses.push(status)
    });

    await session.start();
    expect(statuses.at(-1)).toBe('synced');
    expect(transport.fetchSnapshotCalls).toBe(1);

    // Subscription error puts session into error state
    transport.emitError(new Error('WebSocket disconnected'));
    expect(statuses.at(-1)).toBe('error');

    // Empty triggerFlush while fetchSnapshot fails must stay 'error' (never 'synced' with zero reads)
    transport.failNextFetchSnapshot = true;
    const beforeFailedFlush = statuses.length;
    await session.triggerFlush();
    const afterFailedFlush = statuses.slice(beforeFailedFlush);
    expect(transport.fetchSnapshotCalls).toBe(2);
    expect(afterFailedFlush.at(-1)).toBe('error');
    expect(afterFailedFlush).not.toContain('synced');

    // When fetchSnapshot succeeds, empty triggerFlush performs a real read and recovers to 'synced'
    const beforeRecovery = statuses.length;
    await session.triggerFlush();
    const afterRecovery = statuses.slice(beforeRecovery);
    expect(transport.fetchSnapshotCalls).toBe(3);
    expect(afterRecovery.at(-1)).toBe('synced');

    await session.stop();
  });

  test('triggerFlush({ forceSnapshot: true }) stays error when fetchSnapshot rejects and recovers when it succeeds', async () => {
    const store = new InMemoryLocalStore();
    const transport = new FakeCloudTransport();
    const statuses: string[] = [];

    const session = new SyncSession({
      userId: 'u1',
      deviceId: 'd1',
      transport,
      store,
      onStatusChange: (status) => statuses.push(status)
    });

    await session.start();
    expect(statuses.at(-1)).toBe('synced');
    expect(transport.fetchSnapshotCalls).toBe(1);

    // Forced snapshot retry fails -> stays 'error', never emits 'synced'
    transport.failNextFetchSnapshot = true;
    const beforeFail = statuses.length;
    await session.triggerFlush({ forceSnapshot: true });
    const afterFail = statuses.slice(beforeFail);
    expect(transport.fetchSnapshotCalls).toBe(2);
    expect(afterFail.at(-1)).toBe('error');
    expect(afterFail).not.toContain('synced');

    // Subsequent forced snapshot retry succeeds -> recovers to 'synced'
    const beforeRecover = statuses.length;
    await session.triggerFlush({ forceSnapshot: true });
    const afterRecover = statuses.slice(beforeRecover);
    expect(transport.fetchSnapshotCalls).toBe(3);
    expect(afterRecover.at(-1)).toBe('synced');

    await session.stop();
  });

  test('flushRemotePlace does not clear pull error or emit synced while pendingSnapshot is unresolved', async () => {
    const keyA = 'text:place-a' as DocKey;
    const keyB = 'text:pull-b' as DocKey;
    const docA = makeDoc('Doc A', 'Already synced locally.');
    const docB = makeDoc(
      'Doc B',
      'Arrives from cloud and fails first download.'
    );
    const envB = await encodeDocEnvelope(docB);

    const store = new InMemoryLocalStore();
    store.entries.set(keyA, {
      key: keyA,
      id: 'id-place-a',
      title: 'Doc A',
      kind: 'text',
      added: 1,
      opened: 10
    });
    store.docs.set(keyA, docA);

    const transport = new FakeCloudTransport();
    const statuses: string[] = [];
    let pullErrorSeen: (() => void) | undefined;
    const waitPullError = new Promise<void>((resolve) => {
      pullErrorSeen = resolve;
    });
    const session = new SyncSession({
      userId: 'u1',
      deviceId: 'd1',
      transport,
      store,
      onStatusChange: (status) => statuses.push(status),
      onError: () => pullErrorSeen?.()
    });

    await session.start();
    expect(statuses.at(-1)).toBe('synced');

    // Push a second cloud entry whose blob download fails on first snapshot pull
    transport.r2Objects.set(
      `deployments/test/users/u1/v1/${envB.hash}.json.gz`,
      envB.gzipped
    );
    transport.readyDocs.add(envB.hash);
    transport.entries.set(keyB, {
      key: keyB,
      generation: 'gen-b',
      docHash: envB.hash,
      title: 'Doc B',
      kind: 'text',
      added: 2,
      opened: 20,
      revision: 1,
      lastOpId: 'op-b-1'
    });
    transport.failNextDownloadBlob = true;
    transport.emitSnapshot();
    await waitPullError;

    // A successful remote place flush must NOT clear the unresolved pull error
    const beforePlaceFlush = statuses.length;
    session.noteRemotePlace(keyA, { index: 0, offset: 5 }, 0.4);
    await session.flushRemotePlace();
    const afterPlaceFlush = statuses.slice(beforePlaceFlush);
    expect(transport.upsertPlaceCalls).toBe(1);
    expect(afterPlaceFlush.at(-1)).toBe('error');
    expect(afterPlaceFlush).not.toContain('synced');
    expect(store.entries.has(keyB)).toBe(false);

    // Reconciling the pending snapshot resolves the error and reaches 'synced'
    const beforeRecover = statuses.length;
    await session.triggerFlush();
    const afterRecover = statuses.slice(beforeRecover);
    expect(store.entries.has(keyB)).toBe(true);
    expect(afterRecover.at(-1)).toBe('synced');

    await session.stop();
  });
});
