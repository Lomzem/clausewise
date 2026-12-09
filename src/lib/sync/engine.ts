import type { DocKey } from '#lib/library/key.js';
import type { Entry } from '#lib/library/records.js';
import type { Anchor } from '#lib/reader/anchor.js';
import {
  syncMetaId,
  type CloudAlias,
  type CloudEntry,
  type CloudPlace,
  type CloudSnapshot,
  type OutboxOp,
  type PrepareUploadResponse,
  type SyncEntryMeta
} from './types';

export interface LocalMergeInput {
  readonly entries: readonly Entry[];
  readonly docHashes: ReadonlyMap<DocKey, string>;
  readonly places: ReadonlyMap<DocKey, Anchor>;
  readonly aliases: ReadonlyMap<DocKey, DocKey>;
}

export interface LocalEntryAdoption {
  readonly entry: Entry;
  readonly docHash: string;
  readonly needsDocDownload: boolean;
}

export interface LocalPlaceAdoption {
  readonly key: DocKey;
  readonly anchor: Anchor;
  readonly read: number;
}

export interface MergePlan {
  readonly docHashesToUpload: readonly {
    readonly key: DocKey;
    readonly docHash: string;
  }[];
  readonly entriesToPush: readonly {
    readonly key: DocKey;
    readonly generation: string;
    readonly docHash: string;
    readonly title: string;
    readonly kind: Entry['kind'];
    readonly added: number;
    readonly opened: number;
    readonly opId: string;
  }[];
  readonly placesToPush: readonly {
    readonly key: DocKey;
    readonly generation: string;
    readonly docHash: string;
    readonly anchor: Anchor;
    readonly read: number;
    readonly expectedRevision: number;
    readonly opId: string;
    readonly deviceId: string;
    readonly updatedAt: number;
  }[];
  readonly aliasesToPush: readonly {
    readonly from: DocKey;
    readonly key: DocKey;
    readonly generation: string;
    readonly opId: string;
  }[];
  readonly adoptEntries: readonly LocalEntryAdoption[];
  readonly adoptPlaces: readonly LocalPlaceAdoption[];
  readonly removeLocalKeys: readonly DocKey[];
  readonly adoptAliases: readonly {
    readonly from: DocKey;
    readonly key: DocKey;
  }[];
  readonly removeLocalAliases: readonly DocKey[];
  readonly metaUpdates: readonly SyncEntryMeta[];
}

export const planMerge = (
  local: LocalMergeInput,
  cloud: CloudSnapshot,
  knownMeta: ReadonlyMap<DocKey, SyncEntryMeta>,
  pendingOutbox: readonly OutboxOp[],
  options: {
    readonly userId: string;
    readonly deviceId: string;
    readonly newId: () => string;
    readonly now: number;
    readonly pendingPlaceKeys?: ReadonlySet<DocKey>;
  }
): MergePlan => {
  const localByKey = new Map<DocKey, Entry>();
  for (const entry of local.entries) localByKey.set(entry.key, entry);

  const cloudByKey = new Map<DocKey, CloudEntry>();
  for (const entry of cloud.entries) cloudByKey.set(entry.key as DocKey, entry);

  const cloudPlaceByKey = new Map<DocKey, CloudPlace>();
  for (const place of cloud.places)
    cloudPlaceByKey.set(place.key as DocKey, place);

  const readyDocs = new Set(cloud.readyDocs);

  const pendingPlaceKeys = new Set<DocKey>(options.pendingPlaceKeys);
  const pendingRestoreKeys = new Set<DocKey>();
  const pendingRemoveKeys = new Set<DocKey>();
  const pendingUpsertEntryGeneration = new Map<DocKey, string>();
  const pendingAliasFroms = new Set<DocKey>();
  for (const op of pendingOutbox) {
    if (op.payload.kind === 'upsertPlace') pendingPlaceKeys.add(op.payload.key);
    else if (op.payload.kind === 'restoreEntries') {
      for (const item of op.payload.items) {
        pendingRestoreKeys.add(item.key);
        pendingUpsertEntryGeneration.set(item.key, item.newGeneration);
      }
    } else if (op.payload.kind === 'upsertEntry') {
      pendingUpsertEntryGeneration.set(op.payload.key, op.payload.generation);
      if (op.payload.explicitRestore === true) {
        pendingRestoreKeys.add(op.payload.key);
      }
    } else if (op.payload.kind === 'removeEntries') {
      for (const item of op.payload.items) pendingRemoveKeys.add(item.key);
    } else if (op.payload.kind === 'upsertAlias') {
      pendingAliasFroms.add(op.payload.from);
    }
  }

  const docHashesToUpload: {
    readonly key: DocKey;
    readonly docHash: string;
  }[] = [];
  const scheduledUploadHashes = new Set<string>();
  const entriesToPush: MergePlan['entriesToPush'][number][] = [];
  const placesToPush: MergePlan['placesToPush'][number][] = [];
  const aliasesToPush: MergePlan['aliasesToPush'][number][] = [];
  const adoptEntries: LocalEntryAdoption[] = [];
  const adoptPlaces: LocalPlaceAdoption[] = [];
  const removeLocalKeys: DocKey[] = [];
  const adoptAliases: { readonly from: DocKey; readonly key: DocKey }[] = [];
  const removeLocalAliases: DocKey[] = [];
  const metaUpdates: SyncEntryMeta[] = [];

  const liveKeyGeneration = new Map<DocKey, string>();

  const scheduleUpload = (key: DocKey, docHash: string) => {
    if (!readyDocs.has(docHash) && !scheduledUploadHashes.has(docHash)) {
      scheduledUploadHashes.add(docHash);
      docHashesToUpload.push({ key, docHash });
    }
  };

  for (const [key, cloudEntry] of cloudByKey) {
    const localEntry = localByKey.get(key);
    const known = knownMeta.get(key);
    const cloudPlace = cloudPlaceByKey.get(key);

    if (cloudEntry.deletedAt !== undefined) {
      metaUpdates.push({
        id: syncMetaId(options.userId, key),
        userId: options.userId,
        key,
        generation: cloudEntry.generation,
        docHash: cloudEntry.docHash,
        entryRevision: cloudEntry.revision,
        placeRevision: 0,
        deletedAt: cloudEntry.deletedAt
      });
      if (localEntry !== undefined && !pendingRestoreKeys.has(key)) {
        removeLocalKeys.push(key);
      }
      continue;
    }

    if (pendingRemoveKeys.has(key)) {
      metaUpdates.push({
        id: syncMetaId(options.userId, key),
        userId: options.userId,
        key,
        generation: cloudEntry.generation,
        docHash: cloudEntry.docHash,
        entryRevision: cloudEntry.revision,
        placeRevision:
          cloudPlace?.generation === cloudEntry.generation
            ? cloudPlace.revision
            : 0
      });
      continue;
    }

    liveKeyGeneration.set(key, cloudEntry.generation);
    const matchingCloudPlace =
      cloudPlace !== undefined &&
      cloudPlace.generation === cloudEntry.generation &&
      cloudPlace.docHash === cloudEntry.docHash
        ? cloudPlace
        : undefined;

    if (localEntry === undefined) {
      adoptEntries.push({
        entry: {
          key,
          id: options.newId(),
          title: cloudEntry.title,
          kind: cloudEntry.kind,
          added: cloudEntry.added,
          opened: cloudEntry.opened,
          ...(matchingCloudPlace !== undefined
            ? { read: matchingCloudPlace.read }
            : {})
        },
        docHash: cloudEntry.docHash,
        needsDocDownload: true
      });
      if (matchingCloudPlace !== undefined) {
        adoptPlaces.push({
          key,
          anchor: matchingCloudPlace.anchor,
          read: matchingCloudPlace.read
        });
      }
      metaUpdates.push({
        id: syncMetaId(options.userId, key),
        userId: options.userId,
        key,
        generation: cloudEntry.generation,
        docHash: cloudEntry.docHash,
        entryRevision: cloudEntry.revision,
        placeRevision: matchingCloudPlace?.revision ?? 0,
        ...(matchingCloudPlace !== undefined
          ? {
              lastPlace: {
                anchor: matchingCloudPlace.anchor,
                read: matchingCloudPlace.read
              }
            }
          : {})
      });
      continue;
    }

    const localDocHash = local.docHashes.get(key);
    const mergedOpened = Math.max(localEntry.opened, cloudEntry.opened);
    const mergedAdded = Math.min(localEntry.added, cloudEntry.added);
    const needsDocDownload = localDocHash !== cloudEntry.docHash;

    const shouldAdoptCloudPlace =
      matchingCloudPlace !== undefined &&
      (needsDocDownload ||
        (!pendingPlaceKeys.has(key) &&
          (known === undefined ||
            known.generation !== cloudEntry.generation ||
            matchingCloudPlace.revision > known.placeRevision ||
            local.places.get(key) === undefined)));

    const effectiveRead = shouldAdoptCloudPlace
      ? matchingCloudPlace.read
      : needsDocDownload
        ? undefined
        : localEntry.read;

    const entryChanged =
      needsDocDownload ||
      localEntry.opened !== mergedOpened ||
      localEntry.added !== mergedAdded ||
      localEntry.title !== cloudEntry.title ||
      localEntry.read !== effectiveRead;

    if (entryChanged) {
      adoptEntries.push({
        entry: {
          key,
          id: needsDocDownload ? options.newId() : localEntry.id,
          title: cloudEntry.title,
          kind: cloudEntry.kind,
          added: mergedAdded,
          opened: mergedOpened,
          ...(effectiveRead !== undefined ? { read: effectiveRead } : {})
        },
        docHash: cloudEntry.docHash,
        needsDocDownload
      });
    }

    if (shouldAdoptCloudPlace) {
      adoptPlaces.push({
        key,
        anchor: matchingCloudPlace.anchor,
        read: matchingCloudPlace.read
      });
    }

    if (
      !pendingUpsertEntryGeneration.has(key) &&
      (localEntry.opened > cloudEntry.opened ||
        localEntry.added < cloudEntry.added)
    ) {
      entriesToPush.push({
        key,
        generation: cloudEntry.generation,
        docHash: cloudEntry.docHash,
        title: cloudEntry.title,
        kind: cloudEntry.kind,
        added: mergedAdded,
        opened: mergedOpened,
        opId: options.newId()
      });
    }

    const localPlace = local.places.get(key);
    if (
      matchingCloudPlace === undefined &&
      localPlace !== undefined &&
      localDocHash === cloudEntry.docHash &&
      !pendingPlaceKeys.has(key)
    ) {
      placesToPush.push({
        key,
        generation: cloudEntry.generation,
        docHash: cloudEntry.docHash,
        anchor: localPlace,
        read: localEntry.read ?? 0,
        expectedRevision: 0,
        opId: options.newId(),
        deviceId: options.deviceId,
        updatedAt: options.now
      });
    }

    metaUpdates.push({
      id: syncMetaId(options.userId, key),
      userId: options.userId,
      key,
      generation: cloudEntry.generation,
      docHash: cloudEntry.docHash,
      entryRevision: cloudEntry.revision,
      placeRevision: matchingCloudPlace?.revision ?? 0,
      ...(matchingCloudPlace !== undefined
        ? {
            lastPlace: {
              anchor: matchingCloudPlace.anchor,
              read: matchingCloudPlace.read
            }
          }
        : known?.lastPlace !== undefined &&
            known.generation === cloudEntry.generation &&
            known.docHash === cloudEntry.docHash
          ? { lastPlace: known.lastPlace }
          : {})
    });
  }

  for (const [key, localEntry] of localByKey) {
    if (cloudByKey.has(key) || pendingRemoveKeys.has(key)) continue;
    const docHash = local.docHashes.get(key);
    if (docHash === undefined) continue;
    const pendingGen = pendingUpsertEntryGeneration.get(key);
    const generation =
      pendingGen ?? knownMeta.get(key)?.generation ?? options.newId();
    liveKeyGeneration.set(key, generation);
    if (pendingGen === undefined) {
      scheduleUpload(key, docHash);
      entriesToPush.push({
        key,
        generation,
        docHash,
        title: localEntry.title,
        kind: localEntry.kind,
        added: localEntry.added,
        opened: localEntry.opened,
        opId: options.newId()
      });
    }
    const localPlace = local.places.get(key);
    if (localPlace !== undefined && !pendingPlaceKeys.has(key)) {
      placesToPush.push({
        key,
        generation,
        docHash,
        anchor: localPlace,
        read: localEntry.read ?? 0,
        expectedRevision: 0,
        opId: options.newId(),
        deviceId: options.deviceId,
        updatedAt: options.now
      });
    }
  }

  const cloudAliasByFrom = new Map<DocKey, CloudAlias>();
  for (const alias of cloud.aliases)
    cloudAliasByFrom.set(alias.from as DocKey, alias);

  for (const [from, cloudAlias] of cloudAliasByFrom) {
    const targetKey = cloudAlias.key as DocKey;
    const targetGeneration = liveKeyGeneration.get(targetKey);
    const blockedByExact = liveKeyGeneration.has(from);
    if (
      cloudAlias.deletedAt !== undefined ||
      targetGeneration === undefined ||
      targetGeneration !== cloudAlias.generation ||
      blockedByExact
    ) {
      if (local.aliases.has(from)) removeLocalAliases.push(from);
      continue;
    }
    if (local.aliases.get(from) !== targetKey) {
      adoptAliases.push({ from, key: targetKey });
    }
  }

  for (const [from, targetKey] of local.aliases) {
    if (liveKeyGeneration.has(from)) {
      removeLocalAliases.push(from);
      continue;
    }
    const targetGeneration = liveKeyGeneration.get(targetKey);
    if (targetGeneration === undefined) continue;
    const existingCloud = cloudAliasByFrom.get(from);
    if (
      existingCloud !== undefined &&
      existingCloud.deletedAt === undefined &&
      existingCloud.key === targetKey &&
      existingCloud.generation === targetGeneration
    ) {
      continue;
    }
    if (
      existingCloud !== undefined &&
      existingCloud.deletedAt !== undefined &&
      existingCloud.generation === targetGeneration
    ) {
      removeLocalAliases.push(from);
      continue;
    }
    if (pendingAliasFroms.has(from)) continue;
    aliasesToPush.push({
      from,
      key: targetKey,
      generation: targetGeneration,
      opId: options.newId()
    });
  }

  return {
    docHashesToUpload,
    entriesToPush,
    placesToPush,
    aliasesToPush,
    adoptEntries,
    adoptPlaces,
    removeLocalKeys,
    adoptAliases,
    removeLocalAliases,
    metaUpdates
  };
};

export const reduceOutbox = (ops: readonly OutboxOp[]): OutboxOp[] => {
  const ordered = ops.toSorted((a, b) => a.seq - b.seq);
  const seenOpIds = new Set<string>();
  const deduped: OutboxOp[] = [];
  for (const op of ordered) {
    if (seenOpIds.has(op.opId)) continue;
    seenOpIds.add(op.opId);
    deduped.push(op);
  }

  const removedGenerations = new Set<string>();
  for (const op of deduped) {
    if (op.payload.kind === 'removeEntries') {
      for (const item of op.payload.items) {
        removedGenerations.add(`${item.key}\u0000${item.generation}`);
      }
    }
  }

  const result: OutboxOp[] = [];
  const placeIndexByKeyGen = new Map<string, number>();

  for (const op of deduped) {
    if (op.payload.kind === 'upsertPlace') {
      const token = `${op.payload.key}\u0000${op.payload.generation}`;
      if (removedGenerations.has(token)) continue;
      const existingAt = placeIndexByKeyGen.get(token);
      if (existingAt !== undefined) {
        const earlier = result[existingAt]!;
        if (earlier.payload.kind === 'upsertPlace') {
          result[existingAt] = {
            ...op,
            payload: {
              ...op.payload,
              expectedRevision: earlier.payload.expectedRevision
            }
          };
          continue;
        }
      }
      placeIndexByKeyGen.set(token, result.length);
      result.push(op);
      continue;
    }
    if (op.payload.kind === 'upsertEntry') {
      const token = `${op.payload.key}\u0000${op.payload.generation}`;
      if (removedGenerations.has(token)) continue;
    }
    if (op.payload.kind === 'upsertAlias') {
      const token = `${op.payload.key}\u0000${op.payload.generation}`;
      if (removedGenerations.has(token)) continue;
    }
    result.push(op);
  }

  return result;
};

export type UploadStep =
  | { readonly state: 'done'; readonly r2Key?: string }
  | {
      readonly state: 'put_then_finish';
      readonly r2Key: string;
      readonly uploadUrl: string;
      readonly leaseId: string;
    };

export const nextUploadStep = (prepare: PrepareUploadResponse): UploadStep =>
  prepare.status === 'present'
    ? { state: 'done', r2Key: prepare.r2Key }
    : {
        state: 'put_then_finish',
        r2Key: prepare.r2Key,
        uploadUrl: prepare.uploadUrl,
        leaseId: prepare.leaseId
      };
