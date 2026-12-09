import type { Doc } from '#lib/document.js';
import type { DocKey } from '#lib/library/key.js';
import type {
  AtomicSyncWrite,
  CloudApplyResult,
  CloudPullChanges,
  CloudPullGuard,
  ExpectedLocalRecord,
  Removed,
  Saved,
  StoredSyncState
} from '#lib/library/library.js';
import type { Anchor } from '#lib/reader/anchor.js';
import { nextUploadStep, planMerge, reduceOutbox } from './engine';
import {
  decodeDocEnvelopeWithMeta,
  encodeDocEnvelope,
  type DecodedDocEnvelope,
  type EncodedDocEnvelope
} from './envelope';
import {
  syncMetaId,
  type CloudEntry,
  type CloudPlace,
  type CloudSnapshot,
  type LocalLibrarySnapshot,
  type OutboxOp,
  type SyncEntryMeta,
  type SyncTransport
} from './types';

export const REMOTE_PLACE_THROTTLE_MS = 20_000;
const MAX_REPLAN_ATTEMPTS = 5;
const MAX_ENCODED_BYTES_CACHE = 4;

export interface LocalSyncStore {
  readonly readLocalSnapshot: () => Promise<LocalLibrarySnapshot | undefined>;
  readonly readSyncState: (
    userId: string
  ) => Promise<StoredSyncState | undefined>;
  readonly writeSyncRecords: (write: AtomicSyncWrite) => Promise<boolean>;
  readonly ackOutbox: (
    opIds: readonly string[],
    metaUpdates?: readonly SyncEntryMeta[],
    deleteMetaIds?: readonly string[]
  ) => Promise<boolean>;
  readonly applyCloudChanges: (
    changes: CloudPullChanges
  ) => Promise<CloudApplyResult | undefined>;
}

export interface SyncSessionOptions {
  readonly userId: string;
  readonly deviceId: string;
  readonly transport: SyncTransport;
  readonly store: LocalSyncStore;
  readonly onLibraryChanged?: () => void;
  readonly onError?: (error: unknown) => void;
  readonly placeThrottleMs?: number;
  readonly now?: () => number;
  readonly newId?: () => string;
}

type PlaceValue = { readonly anchor: Anchor; readonly read: number };

const sameAnchor = (
  a: PlaceValue | undefined,
  b: PlaceValue | undefined
): boolean =>
  a !== undefined &&
  b !== undefined &&
  a.anchor.index === b.anchor.index &&
  a.anchor.offset === b.anchor.offset &&
  a.read === b.read;

const generationToken = (key: DocKey, generation: string): string =>
  `${key}\u0000${generation}`;

export class SyncSession {
  readonly userId: string;
  private readonly deviceId: string;
  private readonly transport: SyncTransport;
  private readonly store: LocalSyncStore;
  private readonly onLibraryChanged?: () => void;
  private readonly onError?: (error: unknown) => void;
  private readonly placeThrottleMs: number;
  private readonly now: () => number;
  private readonly newId: () => string;

  private disposed = false;
  private seq = 0;
  private metaCache = new Map<DocKey, SyncEntryMeta>();
  private readyDocs = new Set<string>();
  private docHashByKey = new Map<DocKey, string>();
  private encodedBytesCache = new Map<string, EncodedDocEnvelope>();
  private oversizedEntryIds = new Set<string>();
  private inFlightCreates = new Map<DocKey, string>();
  private cancelledGenerations = new Set<string>();
  private hasReconciled = false;
  private latestSnapshot: CloudSnapshot | undefined;
  private pendingSnapshot: CloudSnapshot | undefined;
  private unsubscribe: (() => void) | undefined;
  private queueChain: Promise<void> = Promise.resolve();

  private pendingPlaces = new Map<DocKey, PlaceValue>();
  private queuedPlaces = new Map<DocKey, PlaceValue>();
  private inFlightPlaceByKey = new Map<DocKey, PlaceValue>();
  private placeTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(options: SyncSessionOptions) {
    this.userId = options.userId;
    this.deviceId = options.deviceId;
    this.transport = options.transport;
    this.store = options.store;
    this.onLibraryChanged = options.onLibraryChanged;
    this.onError = options.onError;
    this.placeThrottleMs = options.placeThrottleMs ?? REMOTE_PLACE_THROTTLE_MS;
    this.now = options.now ?? (() => Date.now());
    this.newId = options.newId ?? (() => crypto.randomUUID());
  }

  private nextSeq(): number {
    this.seq += 1;
    return this.seq;
  }

  private clearPlaceTimerIfEmpty(): void {
    if (this.pendingPlaces.size === 0 && this.placeTimer !== undefined) {
      clearTimeout(this.placeTimer);
      this.placeTimer = undefined;
    }
  }

  private clearPendingPlaceForKey(key: DocKey): void {
    this.pendingPlaces.delete(key);
    this.queuedPlaces.delete(key);
    this.clearPlaceTimerIfEmpty();
  }

  private cacheEncodedEnvelope(
    key: DocKey,
    envelope: EncodedDocEnvelope,
    retainBytes = true
  ): void {
    this.docHashByKey.set(key, envelope.hash);
    if (!retainBytes) return;
    this.encodedBytesCache.delete(envelope.hash);
    this.encodedBytesCache.set(envelope.hash, envelope);
    while (this.encodedBytesCache.size > MAX_ENCODED_BYTES_CACHE) {
      const oldest = this.encodedBytesCache.keys().next().value;
      if (oldest === undefined) break;
      this.encodedBytesCache.delete(oldest);
    }
  }

  private forgetDocCache(key: DocKey): void {
    const hash = this.docHashByKey.get(key);
    this.docHashByKey.delete(key);
    if (hash !== undefined) {
      this.encodedBytesCache.delete(hash);
    }
  }

  private async ackOutboxOrStop(
    opIds: readonly string[],
    metaUpdates?: readonly SyncEntryMeta[],
    deleteMetaIds?: readonly string[]
  ): Promise<boolean> {
    const acked = await this.store.ackOutbox(opIds, metaUpdates, deleteMetaIds);
    if (this.disposed) return false;
    if (!acked) {
      this.onError?.(new Error('Failed to acknowledge outbox operation.'));
      return false;
    }
    return true;
  }

  private enqueueWork(work: () => Promise<void>): Promise<void> {
    const next = this.queueChain.then(async () => {
      if (this.disposed) return;
      try {
        await work();
      } catch (error) {
        if (!this.disposed) this.onError?.(error);
      }
    });
    this.queueChain = next;
    return next;
  }

  async start(): Promise<void> {
    if (this.disposed) return;
    const syncState = await this.store.readSyncState(this.userId);
    if (this.disposed) return;
    if (syncState !== undefined) {
      this.metaCache = new Map(syncState.meta);
      for (const op of syncState.outbox) {
        if (op.seq > this.seq) this.seq = op.seq;
      }
    }

    await this.enqueueWork(async () => {
      await this.flushOutboxInternal();
      if (this.disposed) return;
      const snapshot = await this.transport.fetchSnapshot();
      if (this.disposed) return;
      await this.reconcileSnapshot(snapshot);
    });

    if (this.disposed) return;
    this.unsubscribe = this.transport.subscribeSnapshot(
      (snapshot) => {
        if (this.disposed) return;
        this.latestSnapshot = snapshot;
        this.pendingSnapshot = snapshot;
        void this.enqueueWork(() => this.reconcileSnapshot(snapshot));
      },
      (error) => {
        if (!this.disposed) this.onError?.(error);
      }
    );
  }

  async stop(): Promise<void> {
    if (this.disposed) return;
    this.disposed = true;
    clearTimeout(this.placeTimer);
    this.placeTimer = undefined;
    this.pendingPlaces.clear();
    this.queuedPlaces.clear();
    this.inFlightPlaceByKey.clear();
    this.inFlightCreates.clear();
    this.docHashByKey.clear();
    this.encodedBytesCache.clear();
    this.latestSnapshot = undefined;
    this.pendingSnapshot = undefined;
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    await this.transport.close();
  }

  async prepareDocEnvelope(key: DocKey, doc: Doc): Promise<EncodedDocEnvelope> {
    const encoded = await encodeDocEnvelope(doc);
    if (!this.disposed) this.cacheEncodedEnvelope(key, encoded, true);
    return encoded;
  }

  buildKeepSyncWrite(
    key: DocKey,
    requested: DocKey,
    envelope: EncodedDocEnvelope,
    now: number
  ): (saved: Saved) => AtomicSyncWrite | undefined {
    return (saved) => {
      if (this.disposed) return undefined;
      const existingMeta = this.metaCache.get(key);
      const isExplicitRestore = existingMeta?.deletedAt !== undefined;
      const generation = isExplicitRestore
        ? this.newId()
        : (existingMeta?.generation ?? this.newId());
      const opId = this.newId();
      const ops: OutboxOp[] = [
        {
          opId,
          userId: this.userId,
          seq: this.nextSeq(),
          createdAt: now,
          payload: {
            kind: 'upsertEntry',
            key,
            generation,
            docHash: envelope.hash,
            title: saved.entry.title,
            entryKind: saved.entry.kind,
            added: saved.entry.added,
            opened: saved.entry.opened,
            ...(isExplicitRestore
              ? {
                  explicitRestore: true,
                  expectedRevision: existingMeta.entryRevision
                }
              : {})
          }
        }
      ];
      if (requested !== key) {
        ops.push({
          opId: this.newId(),
          userId: this.userId,
          seq: this.nextSeq(),
          createdAt: now,
          payload: {
            kind: 'upsertAlias',
            from: requested,
            key,
            generation,
            replace: true
          }
        });
      }
      const nextMeta: SyncEntryMeta = {
        id: syncMetaId(this.userId, key),
        userId: this.userId,
        key,
        generation,
        docHash: envelope.hash,
        entryRevision: existingMeta?.entryRevision ?? 0,
        placeRevision: isExplicitRestore
          ? 0
          : (existingMeta?.placeRevision ?? 0)
      };
      this.metaCache.set(key, nextMeta);
      return { outbox: ops, meta: [nextMeta] };
    };
  }

  buildAliasSyncWrite(
    from: DocKey,
    key: DocKey
  ): () => AtomicSyncWrite | undefined {
    return () => {
      if (this.disposed) return undefined;
      const meta = this.metaCache.get(key);
      if (meta === undefined || meta.deletedAt !== undefined) return undefined;
      return {
        outbox: [
          {
            opId: this.newId(),
            userId: this.userId,
            seq: this.nextSeq(),
            createdAt: this.now(),
            payload: {
              kind: 'upsertAlias',
              from,
              key,
              generation: meta.generation,
              replace: true
            }
          }
        ]
      };
    };
  }

  buildRemoveSyncWrite(): (
    removed: readonly Removed[]
  ) => AtomicSyncWrite | undefined {
    return (removed) => {
      if (this.disposed || removed.length === 0) return undefined;
      const deletedAt = this.now();
      const cancelKeys: DocKey[] = [];
      const deleteMetaIds: string[] = [];
      const items: {
        readonly key: DocKey;
        readonly generation: string;
        readonly expectedRevision: number;
        readonly opId: string;
      }[] = [];

      for (const { saved } of removed) {
        const key = saved.entry.key;
        cancelKeys.push(key);
        this.forgetDocCache(key);
        this.clearPendingPlaceForKey(key);

        const meta = this.metaCache.get(key);
        const inFlightGen = this.inFlightCreates.get(key);
        if (meta !== undefined && meta.entryRevision > 0) {
          this.cancelledGenerations.add(generationToken(key, meta.generation));
          items.push({
            key,
            generation: meta.generation,
            expectedRevision: meta.entryRevision,
            opId: this.newId()
          });
        } else if (inFlightGen !== undefined) {
          this.cancelledGenerations.add(generationToken(key, inFlightGen));
          items.push({
            key,
            generation: inFlightGen,
            expectedRevision: 0,
            opId: this.newId()
          });
        } else {
          if (meta !== undefined) {
            this.cancelledGenerations.add(
              generationToken(key, meta.generation)
            );
            this.metaCache.delete(key);
          }
          deleteMetaIds.push(syncMetaId(this.userId, key));
        }
      }

      return {
        cancelOutboxKeys: { userId: this.userId, keys: cancelKeys },
        ...(deleteMetaIds.length > 0 ? { deleteMetaIds } : {}),
        ...(items.length > 0
          ? {
              outbox: [
                {
                  opId: this.newId(),
                  userId: this.userId,
                  seq: this.nextSeq(),
                  createdAt: deletedAt,
                  payload: {
                    kind: 'removeEntries',
                    items,
                    deletedAt
                  }
                }
              ]
            }
          : {})
      };
    };
  }

  async prepareRestoreEnvelopes(
    removed: readonly Removed[]
  ): Promise<Map<DocKey, EncodedDocEnvelope>> {
    const map = new Map<DocKey, EncodedDocEnvelope>();
    for (const item of removed) {
      try {
        const encoded = await encodeDocEnvelope(item.saved.doc);
        map.set(item.saved.entry.key, encoded);
        if (!this.disposed)
          this.cacheEncodedEnvelope(item.saved.entry.key, encoded, true);
      } catch (error) {
        if (!this.disposed) this.onError?.(error);
      }
    }
    return map;
  }

  buildRestoreSyncWrite(
    envelopes: ReadonlyMap<DocKey, EncodedDocEnvelope>
  ): (restored: readonly Removed[]) => AtomicSyncWrite | undefined {
    return (restored) => {
      if (this.disposed) return undefined;
      const now = this.now();
      const items: {
        readonly key: DocKey;
        readonly newGeneration: string;
        readonly expectedRevision: number;
        readonly docHash: string;
        readonly title: string;
        readonly entryKind: Saved['entry']['kind'];
        readonly added: number;
        readonly opened: number;
        readonly opId: string;
        readonly aliases: readonly DocKey[];
        readonly place?: {
          readonly anchor: Anchor;
          readonly read: number;
          readonly deviceId: string;
          readonly updatedAt: number;
        };
      }[] = [];
      const metaUpdates: SyncEntryMeta[] = [];

      for (const item of restored) {
        const { entry, place } = item.saved;
        const envelope = envelopes.get(entry.key);
        if (envelope === undefined) continue;
        const meta = this.metaCache.get(entry.key);
        const newGeneration = this.newId();
        const expectedRevision =
          meta === undefined
            ? 0
            : meta.deletedAt !== undefined
              ? meta.entryRevision
              : meta.entryRevision === 0
                ? 0
                : meta.entryRevision + 1;
        items.push({
          key: entry.key,
          newGeneration,
          expectedRevision,
          docHash: envelope.hash,
          title: entry.title,
          entryKind: entry.kind,
          added: entry.added,
          opened: entry.opened,
          opId: this.newId(),
          aliases: item.aliases,
          ...(place !== undefined
            ? {
                place: {
                  anchor: place,
                  read: entry.read ?? 0,
                  deviceId: this.deviceId,
                  updatedAt: now
                }
              }
            : {})
        });
        const nextMeta: SyncEntryMeta = {
          id: syncMetaId(this.userId, entry.key),
          userId: this.userId,
          key: entry.key,
          generation: newGeneration,
          docHash: envelope.hash,
          entryRevision: expectedRevision,
          placeRevision: 0
        };
        this.metaCache.set(entry.key, nextMeta);
        metaUpdates.push(nextMeta);
      }

      if (items.length === 0) return undefined;
      return {
        outbox: [
          {
            opId: this.newId(),
            userId: this.userId,
            seq: this.nextSeq(),
            createdAt: now,
            payload: {
              kind: 'restoreEntries',
              items
            }
          }
        ],
        meta: metaUpdates
      };
    };
  }

  noteRemotePlace(key: DocKey, anchor: Anchor, read: number): void {
    if (this.disposed) return;
    const candidate: PlaceValue = {
      anchor: { index: anchor.index, offset: anchor.offset },
      read
    };
    const effectiveRemote =
      this.inFlightPlaceByKey.get(key) ?? this.metaCache.get(key)?.lastPlace;
    if (sameAnchor(candidate, effectiveRemote)) {
      this.clearPendingPlaceForKey(key);
      return;
    }
    this.pendingPlaces.set(key, candidate);
    if (this.placeTimer === undefined) {
      this.placeTimer = setTimeout(() => {
        this.placeTimer = undefined;
        void this.flushRemotePlace();
      }, this.placeThrottleMs);
    }
  }

  flushRemotePlace(): Promise<void> {
    clearTimeout(this.placeTimer);
    this.placeTimer = undefined;
    for (const [key, value] of this.pendingPlaces) {
      this.queuedPlaces.set(key, value);
    }
    this.pendingPlaces.clear();
    if (this.disposed || this.queuedPlaces.size === 0) return Promise.resolve();

    return this.enqueueWork(async () => {
      if (this.queuedPlaces.size === 0 || this.disposed) return;
      const batch = new Map(this.queuedPlaces);
      this.queuedPlaces.clear();

      const syncState = await this.store.readSyncState(this.userId);
      if (this.disposed) return;
      if (syncState !== undefined) {
        for (const [k, m] of syncState.meta) {
          if (!this.metaCache.has(k)) this.metaCache.set(k, m);
        }
      }

      const ops: OutboxOp[] = [];
      for (const [key, desired] of batch) {
        const meta = this.metaCache.get(key);
        if (
          meta === undefined ||
          meta.deletedAt !== undefined ||
          meta.entryRevision === 0
        ) {
          continue;
        }
        if (sameAnchor(desired, meta.lastPlace)) continue;
        const timestamp = this.now();
        ops.push({
          opId: this.newId(),
          userId: this.userId,
          seq: this.nextSeq(),
          createdAt: timestamp,
          payload: {
            kind: 'upsertPlace',
            key,
            generation: meta.generation,
            docHash: meta.docHash,
            anchor: desired.anchor,
            read: desired.read,
            expectedRevision: meta.placeRevision,
            deviceId: this.deviceId,
            updatedAt: timestamp
          }
        });
      }

      if (ops.length === 0) return;
      const saved = await this.store.writeSyncRecords({ outbox: ops });
      if (!saved || this.disposed) return;
      await this.flushOutboxInternal();
    });
  }

  triggerFlush(): Promise<void> {
    if (this.disposed) return Promise.resolve();
    return this.enqueueWork(async () => {
      await this.flushOutboxInternal();
      if (this.disposed) return;
      if (!this.hasReconciled) {
        const snapshot = await this.transport.fetchSnapshot();
        if (this.disposed) return;
        await this.reconcileSnapshot(snapshot);
      } else if (this.pendingSnapshot !== undefined) {
        const snapshot = this.latestSnapshot ?? this.pendingSnapshot;
        await this.reconcileSnapshot(snapshot);
      }
    });
  }

  private async ensureDocUploaded(
    key: DocKey,
    docHash: string,
    localDocs?: ReadonlyMap<DocKey, Doc>
  ): Promise<boolean> {
    if (this.readyDocs.has(docHash)) {
      this.encodedBytesCache.delete(docHash);
      return true;
    }
    let envelope = this.encodedBytesCache.get(docHash);
    if (envelope === undefined) {
      const doc =
        localDocs?.get(key) ??
        (await this.store.readLocalSnapshot())?.docs.get(key);
      if (doc === undefined || this.disposed) return false;
      envelope = await encodeDocEnvelope(doc);
      if (this.disposed) return false;
      this.cacheEncodedEnvelope(key, envelope, true);
    }

    const prepared = await this.transport.prepareUpload({
      hash: envelope.hash,
      jsonBytes: envelope.jsonBytes,
      gzipBytes: envelope.gzipBytes
    });
    if (this.disposed) return false;

    const step = nextUploadStep(prepared);
    if (step.state === 'put_then_finish') {
      await this.transport.uploadBlob(step.uploadUrl, envelope.gzipped);
      if (this.disposed) return false;
      await this.transport.finishUpload(envelope.hash);
      if (this.disposed) return false;
    }
    this.readyDocs.add(envelope.hash);
    this.encodedBytesCache.delete(envelope.hash);
    this.encodedBytesCache.delete(docHash);
    return true;
  }

  private recordEntryMeta(
    entry: CloudEntry,
    place?: CloudPlace | null
  ): SyncEntryMeta {
    const key = entry.key as DocKey;
    const prev = this.metaCache.get(key);
    const matchingPlace =
      place !== undefined &&
      place !== null &&
      place.generation === entry.generation
        ? place
        : undefined;
    const sameGen = prev?.generation === entry.generation;
    const next: SyncEntryMeta = {
      id: syncMetaId(this.userId, key),
      userId: this.userId,
      key,
      generation: entry.generation,
      docHash: entry.docHash,
      entryRevision: entry.revision,
      placeRevision:
        matchingPlace?.revision ?? (sameGen ? (prev?.placeRevision ?? 0) : 0),
      ...(entry.deletedAt !== undefined ? { deletedAt: entry.deletedAt } : {}),
      ...(matchingPlace !== undefined
        ? {
            lastPlace: {
              anchor: matchingPlace.anchor,
              read: matchingPlace.read
            }
          }
        : sameGen && prev?.lastPlace !== undefined
          ? { lastPlace: prev.lastPlace }
          : {})
    };
    this.metaCache.set(key, next);
    return next;
  }

  private async flushOutboxInternal(): Promise<void> {
    while (!this.disposed) {
      const syncState = await this.store.readSyncState(this.userId);
      if (this.disposed || syncState === undefined) return;
      for (const [k, m] of syncState.meta) {
        if (!this.metaCache.has(k)) this.metaCache.set(k, m);
      }
      if (syncState.outbox.length === 0) return;

      const reduced = reduceOutbox(syncState.outbox);
      const keptIds = new Set(reduced.map((op) => op.opId));
      const droppedIds = syncState.outbox
        .filter((op) => !keptIds.has(op.opId))
        .map((op) => op.opId);
      if (droppedIds.length > 0) {
        if (!(await this.ackOutboxOrStop(droppedIds))) return;
      }
      if (reduced.length === 0) return;

      for (const op of reduced) {
        if (this.disposed) return;
        const metaUpdates: SyncEntryMeta[] = [];
        const deleteMetaIds: string[] = [];
        let localChanges: CloudPullChanges | undefined;

        switch (op.payload.kind) {
          case 'upsertEntry': {
            const token = generationToken(
              op.payload.key,
              op.payload.generation
            );
            if (this.cancelledGenerations.has(token)) {
              if (!(await this.ackOutboxOrStop([op.opId]))) return;
              continue;
            }
            this.inFlightCreates.set(op.payload.key, op.payload.generation);
            try {
              const uploaded = await this.ensureDocUploaded(
                op.payload.key,
                op.payload.docHash
              );
              if (this.disposed) return;
              if (this.cancelledGenerations.has(token)) {
                if (!(await this.ackOutboxOrStop([op.opId]))) return;
                continue;
              }
              if (!uploaded) return;
              const result = await this.transport.upsertEntry({
                key: op.payload.key,
                generation: op.payload.generation,
                docHash: op.payload.docHash,
                title: op.payload.title,
                kind: op.payload.entryKind,
                added: op.payload.added,
                opened: op.payload.opened,
                opId: op.opId,
                ...(op.payload.explicitRestore !== undefined
                  ? { explicitRestore: op.payload.explicitRestore }
                  : {}),
                ...(op.payload.expectedRevision !== undefined
                  ? { expectedRevision: op.payload.expectedRevision }
                  : {})
              });
              if (this.disposed) return;
              const meta = this.recordEntryMeta(result.entry);
              metaUpdates.push(meta);
              if (result.status === 'tombstoned') {
                localChanges = {
                  entries: [],
                  places: [],
                  removeKeys: [op.payload.key],
                  aliases: [],
                  removeAliases: [],
                  metaUpdates: [meta]
                };
              }
            } finally {
              if (
                this.inFlightCreates.get(op.payload.key) ===
                op.payload.generation
              ) {
                this.inFlightCreates.delete(op.payload.key);
              }
            }
            break;
          }
          case 'removeEntries': {
            const originalByKey = new Map(
              op.payload.items.map((item) => [item.key, item])
            );
            const resolvedItems = op.payload.items.map((item) => {
              if (item.expectedRevision > 0) return item;
              const currentMeta = this.metaCache.get(item.key);
              const expectedRevision =
                currentMeta !== undefined &&
                currentMeta.generation === item.generation &&
                currentMeta.entryRevision > 0
                  ? currentMeta.entryRevision
                  : 1;
              return { ...item, expectedRevision };
            });

            const results = await this.transport.removeEntries({
              items: resolvedItems,
              deletedAt: op.payload.deletedAt
            });
            if (this.disposed) return;

            const retryItems: {
              readonly key: DocKey;
              readonly generation: string;
              readonly expectedRevision: number;
              readonly opId: string;
            }[] = [];

            for (const res of results) {
              const key = res.key as DocKey;
              const original = originalByKey.get(key);
              if (res.status === 'missing') {
                if (
                  original !== undefined &&
                  this.metaCache.get(key)?.generation === original.generation
                ) {
                  this.metaCache.delete(key);
                  deleteMetaIds.push(syncMetaId(this.userId, key));
                }
                continue;
              }
              if (
                res.status === 'conflict' &&
                original !== undefined &&
                original.expectedRevision === 0 &&
                res.entry.generation === original.generation &&
                res.entry.deletedAt === undefined
              ) {
                retryItems.push({
                  key,
                  generation: original.generation,
                  expectedRevision: res.entry.revision,
                  opId: this.newId()
                });
                continue;
              }
              metaUpdates.push(this.recordEntryMeta(res.entry));
            }

            if (retryItems.length > 0) {
              const retryResults = await this.transport.removeEntries({
                items: retryItems,
                deletedAt: op.payload.deletedAt
              });
              if (this.disposed) return;
              for (const res of retryResults) {
                if (res.status !== 'missing') {
                  metaUpdates.push(this.recordEntryMeta(res.entry));
                }
              }
            }
            break;
          }
          case 'restoreEntries': {
            for (const item of op.payload.items) {
              const uploaded = await this.ensureDocUploaded(
                item.key,
                item.docHash
              );
              if (!uploaded || this.disposed) return;
            }
            const results = await this.transport.restoreEntries({
              items: op.payload.items.map((item) => {
                const currentMeta = this.metaCache.get(item.key);
                const expectedRevision =
                  item.expectedRevision === 0 &&
                  currentMeta?.deletedAt !== undefined
                    ? currentMeta.entryRevision
                    : item.expectedRevision;
                return {
                  key: item.key,
                  newGeneration: item.newGeneration,
                  expectedRevision,
                  docHash: item.docHash,
                  title: item.title,
                  kind: item.entryKind,
                  added: item.added,
                  opened: item.opened,
                  opId: item.opId,
                  aliases: item.aliases,
                  ...(item.place !== undefined ? { place: item.place } : {})
                };
              })
            });
            if (this.disposed) return;
            for (const res of results) {
              metaUpdates.push(this.recordEntryMeta(res.entry, res.place));
            }
            break;
          }
          case 'upsertPlace': {
            const token = generationToken(
              op.payload.key,
              op.payload.generation
            );
            if (this.cancelledGenerations.has(token)) {
              if (!(await this.ackOutboxOrStop([op.opId]))) return;
              continue;
            }
            const currentMeta = this.metaCache.get(op.payload.key);
            const generation =
              currentMeta !== undefined &&
              currentMeta.deletedAt === undefined &&
              op.payload.expectedRevision === 0 &&
              currentMeta.placeRevision === 0
                ? currentMeta.generation
                : op.payload.generation;
            this.inFlightPlaceByKey.set(op.payload.key, {
              anchor: op.payload.anchor,
              read: op.payload.read
            });
            let result;
            try {
              result = await this.transport.upsertPlace({
                key: op.payload.key,
                generation,
                docHash: op.payload.docHash,
                anchor: op.payload.anchor,
                read: op.payload.read,
                expectedRevision: op.payload.expectedRevision,
                opId: op.opId,
                deviceId: op.payload.deviceId,
                updatedAt: op.payload.updatedAt
              });
            } finally {
              this.inFlightPlaceByKey.delete(op.payload.key);
            }
            if (this.disposed) return;
            const prev = this.metaCache.get(op.payload.key);
            if (result.status === 'applied' && prev !== undefined) {
              const next: SyncEntryMeta = {
                ...prev,
                placeRevision: result.place.revision,
                lastPlace: {
                  anchor: result.place.anchor,
                  read: result.place.read
                }
              };
              this.metaCache.set(op.payload.key, next);
              metaUpdates.push(next);
            } else if (
              (result.status === 'conflict' ||
                result.status === 'stale_generation') &&
              result.place !== null &&
              prev !== undefined
            ) {
              const next: SyncEntryMeta = {
                ...prev,
                generation: result.place.generation,
                placeRevision: result.place.revision,
                lastPlace: {
                  anchor: result.place.anchor,
                  read: result.place.read
                }
              };
              this.metaCache.set(op.payload.key, next);
              this.clearPendingPlaceForKey(op.payload.key);
              metaUpdates.push(next);
              localChanges = {
                entries: [],
                places: [
                  {
                    key: op.payload.key,
                    anchor: result.place.anchor,
                    read: result.place.read
                  }
                ],
                removeKeys: [],
                aliases: [],
                removeAliases: [],
                metaUpdates: [next]
              };
            } else if (result.status === 'tombstoned') {
              this.clearPendingPlaceForKey(op.payload.key);
            }
            break;
          }
          case 'upsertAlias': {
            const token = generationToken(
              op.payload.key,
              op.payload.generation
            );
            if (this.cancelledGenerations.has(token)) {
              if (!(await this.ackOutboxOrStop([op.opId]))) return;
              continue;
            }
            await this.transport.upsertAlias({
              from: op.payload.from,
              key: op.payload.key,
              generation: op.payload.generation,
              opId: op.opId,
              ...(op.payload.replace !== undefined
                ? { replace: op.payload.replace }
                : {})
            });
            if (this.disposed) return;
            break;
          }
        }

        if (localChanges !== undefined) {
          const outcome = await this.store.applyCloudChanges(localChanges);
          if (this.disposed) return;
          if (outcome?.status === 'applied' && outcome.changed) {
            this.onLibraryChanged?.();
          }
        }
        if (
          !(await this.ackOutboxOrStop([op.opId], metaUpdates, deleteMetaIds))
        ) {
          return;
        }
      }
    }
  }

  private async reconcileSnapshot(snapshot: CloudSnapshot): Promise<void> {
    if (this.disposed) return;
    this.latestSnapshot = snapshot;
    this.pendingSnapshot = snapshot;
    const downloadedByHash = new Map<string, DecodedDocEnvelope>();

    for (let attempt = 0; attempt < MAX_REPLAN_ATTEMPTS; attempt += 1) {
      if (this.disposed) return;
      const activeSnapshot = this.latestSnapshot ?? snapshot;
      for (const hash of activeSnapshot.readyDocs) this.readyDocs.add(hash);

      const [local, syncState] = await Promise.all([
        this.store.readLocalSnapshot(),
        this.store.readSyncState(this.userId)
      ]);
      if (this.disposed || local === undefined || syncState === undefined) {
        return;
      }

      for (const [k, m] of syncState.meta) {
        if (!this.metaCache.has(k)) this.metaCache.set(k, m);
      }

      const docHashes = new Map<DocKey, string>();
      for (const entry of local.entries) {
        if (this.oversizedEntryIds.has(entry.id)) continue;
        const doc = local.docs.get(entry.key);
        if (doc === undefined) continue;
        let docHash = this.docHashByKey.get(entry.key);
        const storedMeta = syncState.meta.get(entry.key);
        if (
          docHash !== undefined &&
          storedMeta !== undefined &&
          storedMeta.docHash !== docHash
        ) {
          this.forgetDocCache(entry.key);
          docHash = undefined;
        }
        if (docHash === undefined) {
          try {
            const encoded = await encodeDocEnvelope(doc);
            if (this.disposed) return;
            docHash = encoded.hash;
            this.cacheEncodedEnvelope(
              entry.key,
              encoded,
              !this.readyDocs.has(encoded.hash)
            );
          } catch (error) {
            if (this.disposed) return;
            this.oversizedEntryIds.add(entry.id);
            this.onError?.(error);
            continue;
          }
        }
        docHashes.set(entry.key, docHash);
      }

      const activePlaceKeys = new Set<DocKey>();
      for (const key of this.pendingPlaces.keys()) activePlaceKeys.add(key);
      for (const key of this.queuedPlaces.keys()) activePlaceKeys.add(key);
      for (const key of this.inFlightPlaceByKey.keys())
        activePlaceKeys.add(key);

      const now = this.now();
      const plan = planMerge(
        {
          entries: local.entries,
          docHashes,
          places: local.places,
          aliases: local.aliases
        },
        activeSnapshot,
        syncState.meta,
        syncState.outbox,
        {
          userId: this.userId,
          deviceId: this.deviceId,
          newId: this.newId,
          now,
          pendingPlaceKeys: activePlaceKeys
        }
      );

      for (const adoption of plan.adoptEntries) {
        if (!adoption.needsDocDownload) continue;
        if (downloadedByHash.has(adoption.docHash)) continue;
        const { url } = await this.transport.getDownloadUrl(adoption.docHash);
        if (this.disposed) return;
        const gzipped = await this.transport.downloadBlob(url);
        if (this.disposed) return;
        const decoded = await decodeDocEnvelopeWithMeta(
          gzipped,
          adoption.docHash
        );
        if (this.disposed) return;
        downloadedByHash.set(adoption.docHash, decoded);
      }

      const mergeOutboxOps: OutboxOp[] = [];
      const metaUpdateByKey = new Map<DocKey, SyncEntryMeta>();
      for (const meta of plan.metaUpdates) {
        metaUpdateByKey.set(meta.key, meta);
      }

      for (const entry of plan.entriesToPush) {
        mergeOutboxOps.push({
          opId: entry.opId,
          userId: this.userId,
          seq: this.nextSeq(),
          createdAt: now,
          payload: {
            kind: 'upsertEntry',
            key: entry.key,
            generation: entry.generation,
            docHash: entry.docHash,
            title: entry.title,
            entryKind: entry.kind,
            added: entry.added,
            opened: entry.opened
          }
        });
        if (!metaUpdateByKey.has(entry.key) && !syncState.meta.has(entry.key)) {
          metaUpdateByKey.set(entry.key, {
            id: syncMetaId(this.userId, entry.key),
            userId: this.userId,
            key: entry.key,
            generation: entry.generation,
            docHash: entry.docHash,
            entryRevision: 0,
            placeRevision: 0
          });
        }
      }

      for (const place of plan.placesToPush) {
        mergeOutboxOps.push({
          opId: place.opId,
          userId: this.userId,
          seq: this.nextSeq(),
          createdAt: now,
          payload: {
            kind: 'upsertPlace',
            key: place.key,
            generation: place.generation,
            docHash: place.docHash,
            anchor: place.anchor,
            read: place.read,
            expectedRevision: place.expectedRevision,
            deviceId: place.deviceId,
            updatedAt: place.updatedAt
          }
        });
      }

      for (const alias of plan.aliasesToPush) {
        mergeOutboxOps.push({
          opId: alias.opId,
          userId: this.userId,
          seq: this.nextSeq(),
          createdAt: now,
          payload: {
            kind: 'upsertAlias',
            from: alias.from,
            key: alias.key,
            generation: alias.generation,
            replace: false
          }
        });
      }

      const allMetaUpdates = [...metaUpdateByKey.values()];
      const hasTransactionWork =
        plan.adoptEntries.length > 0 ||
        plan.adoptPlaces.length > 0 ||
        plan.removeLocalKeys.length > 0 ||
        plan.adoptAliases.length > 0 ||
        plan.removeLocalAliases.length > 0 ||
        allMetaUpdates.length > 0 ||
        mergeOutboxOps.length > 0;

      if (hasTransactionWork) {
        const localByKey = new Map(local.entries.map((e) => [e.key, e]));
        const guardedKeys = new Set<DocKey>();
        for (const adoption of plan.adoptEntries)
          guardedKeys.add(adoption.entry.key);
        for (const place of plan.adoptPlaces) guardedKeys.add(place.key);
        for (const key of plan.removeLocalKeys) guardedKeys.add(key);
        for (const entry of plan.entriesToPush) guardedKeys.add(entry.key);
        for (const place of plan.placesToPush) guardedKeys.add(place.key);
        for (const alias of plan.aliasesToPush) guardedKeys.add(alias.key);
        for (const meta of allMetaUpdates) guardedKeys.add(meta.key);

        const records: ExpectedLocalRecord[] = [];
        for (const key of guardedKeys) {
          const existing = localByKey.get(key);
          records.push({
            key,
            entry:
              existing === undefined
                ? undefined
                : {
                    id: existing.id,
                    title: existing.title,
                    added: existing.added,
                    opened: existing.opened,
                    ...(existing.read !== undefined
                      ? { read: existing.read }
                      : {})
                  },
            place: local.places.get(key)
          });
        }

        const guardedAliasFroms = new Set<DocKey>();
        for (const alias of plan.adoptAliases)
          guardedAliasFroms.add(alias.from);
        for (const from of plan.removeLocalAliases) guardedAliasFroms.add(from);
        for (const alias of plan.aliasesToPush)
          guardedAliasFroms.add(alias.from);
        for (const adoption of plan.adoptEntries)
          guardedAliasFroms.add(adoption.entry.key);
        for (const key of plan.removeLocalKeys) guardedAliasFroms.add(key);

        const guard: CloudPullGuard = {
          userId: this.userId,
          knownOutboxOpIds: syncState.outbox.map((op) => op.opId),
          records,
          aliases: [...guardedAliasFroms].map((from) => ({
            from,
            key: local.aliases.get(from)
          }))
        };

        const outcome = await this.store.applyCloudChanges({
          entries: plan.adoptEntries.map((adoption) => {
            const downloaded = adoption.needsDocDownload
              ? downloadedByHash.get(adoption.docHash)
              : undefined;
            return downloaded === undefined
              ? { entry: adoption.entry }
              : { entry: adoption.entry, doc: downloaded.doc };
          }),
          places: plan.adoptPlaces,
          removeKeys: plan.removeLocalKeys,
          aliases: plan.adoptAliases,
          removeAliases: plan.removeLocalAliases,
          metaUpdates: allMetaUpdates,
          ...(mergeOutboxOps.length > 0 ? { outboxOps: mergeOutboxOps } : {}),
          guard
        });
        if (this.disposed || outcome === undefined) return;
        if (outcome.status === 'stale') {
          if (attempt === MAX_REPLAN_ATTEMPTS - 1) {
            const nextSnapshot = this.latestSnapshot ?? activeSnapshot;
            void this.enqueueWork(() => this.reconcileSnapshot(nextSnapshot));
            return;
          }
          continue;
        }

        for (const meta of allMetaUpdates) this.metaCache.set(meta.key, meta);
        for (const adoption of plan.adoptEntries) {
          if (!adoption.needsDocDownload) continue;
          const downloaded = downloadedByHash.get(adoption.docHash);
          if (downloaded !== undefined) {
            this.docHashByKey.set(adoption.entry.key, downloaded.envelope.hash);
            this.clearPendingPlaceForKey(adoption.entry.key);
          }
        }
        for (const key of plan.removeLocalKeys) {
          this.forgetDocCache(key);
          this.clearPendingPlaceForKey(key);
        }
        if (outcome.changed) this.onLibraryChanged?.();
      }

      this.hasReconciled = true;
      if (this.latestSnapshot === activeSnapshot) {
        this.pendingSnapshot = undefined;
      }
      if (mergeOutboxOps.length > 0 || syncState.outbox.length > 0) {
        await this.flushOutboxInternal();
      }
      return;
    }
  }
}
