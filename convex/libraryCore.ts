import type {
  DataModelFromSchemaDefinition,
  GenericDatabaseReader,
  GenericDatabaseWriter
} from 'convex/server';
import { ConvexError } from 'convex/values';
import {
  areValidDocSizes,
  isValidAnchor,
  isValidDocHash,
  isValidRead,
  UPLOAD_LEASE_MS
} from './policy';
import type schema from './schema';

export type AppDataModel = DataModelFromSchemaDefinition<typeof schema>;
export type Reader = GenericDatabaseReader<AppDataModel>;
export type Writer = GenericDatabaseWriter<AppDataModel>;

export type EntryKind = 'text' | 'link' | 'file';

export interface CloudEntry {
  readonly key: string;
  readonly generation: string;
  readonly docHash: string;
  readonly title: string;
  readonly kind: EntryKind;
  readonly added: number;
  readonly opened: number;
  readonly revision: number;
  readonly lastOpId: string;
  readonly deletedAt?: number;
}

export interface CloudPlace {
  readonly key: string;
  readonly generation: string;
  readonly docHash: string;
  readonly anchor: { readonly index: number; readonly offset: number };
  readonly read: number;
  readonly revision: number;
  readonly lastOpId: string;
  readonly deviceId: string;
  readonly updatedAt: number;
}

export interface CloudAlias {
  readonly from: string;
  readonly key: string;
  readonly generation: string;
  readonly revision: number;
  readonly lastOpId: string;
  readonly deletedAt?: number;
}

export interface CloudSnapshot {
  readonly entries: readonly CloudEntry[];
  readonly places: readonly CloudPlace[];
  readonly aliases: readonly CloudAlias[];
  readonly readyDocs: readonly string[];
}

const toCloudEntry = (doc: {
  key: string;
  generation: string;
  docHash: string;
  title: string;
  kind: EntryKind;
  added: number;
  opened: number;
  revision: number;
  lastOpId: string;
  deletedAt?: number;
}): CloudEntry => ({
  key: doc.key,
  generation: doc.generation,
  docHash: doc.docHash,
  title: doc.title,
  kind: doc.kind,
  added: doc.added,
  opened: doc.opened,
  revision: doc.revision,
  lastOpId: doc.lastOpId,
  ...(doc.deletedAt !== undefined ? { deletedAt: doc.deletedAt } : {})
});

const toCloudPlace = (doc: {
  key: string;
  generation: string;
  docHash: string;
  anchor: { index: number; offset: number };
  read: number;
  revision: number;
  lastOpId: string;
  deviceId: string;
  updatedAt: number;
}): CloudPlace => ({
  key: doc.key,
  generation: doc.generation,
  docHash: doc.docHash,
  anchor: { index: doc.anchor.index, offset: doc.anchor.offset },
  read: doc.read,
  revision: doc.revision,
  lastOpId: doc.lastOpId,
  deviceId: doc.deviceId,
  updatedAt: doc.updatedAt
});

const toCloudAlias = (doc: {
  from: string;
  key: string;
  generation: string;
  revision: number;
  lastOpId: string;
  deletedAt?: number;
}): CloudAlias => ({
  from: doc.from,
  key: doc.key,
  generation: doc.generation,
  revision: doc.revision,
  lastOpId: doc.lastOpId,
  ...(doc.deletedAt !== undefined ? { deletedAt: doc.deletedAt } : {})
});

const requireReadyDoc = async (db: Reader, userId: string, docHash: string) => {
  if (!isValidDocHash(docHash)) {
    throw new ConvexError({
      code: 'INVALID_DOC_HASH',
      message: 'Invalid document hash.'
    });
  }
  const stored = await db
    .query('docs')
    .withIndex('by_user_hash', (q) =>
      q.eq('userId', userId).eq('hash', docHash)
    )
    .unique();
  if (!stored || stored.state !== 'ready') {
    throw new ConvexError({
      code: 'DOC_NOT_READY',
      message: 'Document content must be uploaded before linking.'
    });
  }
};

const tombstoneAliasAt = async (
  db: Writer,
  userId: string,
  from: string,
  opId: string,
  now: number
) => {
  const existing = await db
    .query('aliases')
    .withIndex('by_user_from', (q) => q.eq('userId', userId).eq('from', from))
    .unique();
  if (existing && existing.deletedAt === undefined) {
    await db.patch(existing._id, {
      deletedAt: now,
      revision: existing.revision + 1,
      lastOpId: opId
    });
  }
};

export const getSnapshot = async (
  db: Reader,
  userId: string
): Promise<CloudSnapshot> => {
  const [entries, places, aliases, docs] = await Promise.all([
    db
      .query('entries')
      .withIndex('by_user_key', (q) => q.eq('userId', userId))
      .collect(),
    db
      .query('places')
      .withIndex('by_user_key', (q) => q.eq('userId', userId))
      .collect(),
    db
      .query('aliases')
      .withIndex('by_user_from', (q) => q.eq('userId', userId))
      .collect(),
    db
      .query('docs')
      .withIndex('by_user_hash', (q) => q.eq('userId', userId))
      .collect()
  ]);

  return {
    entries: entries.map(toCloudEntry),
    places: places.map(toCloudPlace),
    aliases: aliases.map(toCloudAlias),
    readyDocs: docs.filter((doc) => doc.state === 'ready').map((d) => d.hash)
  };
};

export interface UpsertEntryArgs {
  readonly key: string;
  readonly generation: string;
  readonly docHash: string;
  readonly title: string;
  readonly kind: EntryKind;
  readonly added: number;
  readonly opened: number;
  readonly opId: string;
  readonly explicitRestore?: boolean;
  readonly expectedRevision?: number;
}

export type UpsertEntryResult =
  | { readonly status: 'applied'; readonly entry: CloudEntry }
  | { readonly status: 'tombstoned'; readonly entry: CloudEntry }
  | { readonly status: 'conflict'; readonly entry: CloudEntry };

export const applyUpsertEntry = async (
  db: Writer,
  userId: string,
  args: UpsertEntryArgs,
  now: number
): Promise<UpsertEntryResult> => {
  await requireReadyDoc(db, userId, args.docHash);
  const existing = await db
    .query('entries')
    .withIndex('by_user_key', (q) => q.eq('userId', userId).eq('key', args.key))
    .unique();

  if (existing) {
    if (existing.lastOpId === args.opId) {
      return { status: 'applied', entry: toCloudEntry(existing) };
    }
    if (existing.deletedAt !== undefined) {
      if (args.explicitRestore !== true) {
        return { status: 'tombstoned', entry: toCloudEntry(existing) };
      }
      if (args.expectedRevision !== existing.revision) {
        return { status: 'conflict', entry: toCloudEntry(existing) };
      }
      const nextGeneration =
        args.generation !== '' && args.generation !== existing.generation
          ? args.generation
          : `${existing.generation}:r${String(existing.revision + 1)}`;
      const nextPatch = {
        generation: nextGeneration,
        docHash: args.docHash,
        title: args.title,
        kind: args.kind,
        added: Math.min(existing.added, args.added),
        opened: Math.max(existing.opened, args.opened),
        revision: existing.revision + 1,
        lastOpId: args.opId,
        deletedAt: undefined
      };
      await db.patch(existing._id, nextPatch);
      await tombstoneAliasAt(db, userId, args.key, args.opId, now);
      const stalePlace = await db
        .query('places')
        .withIndex('by_user_key', (q) =>
          q.eq('userId', userId).eq('key', args.key)
        )
        .unique();
      if (stalePlace && stalePlace.generation !== nextGeneration) {
        await db.delete(stalePlace._id);
      }
      const updated = (await db.get(existing._id))!;
      return { status: 'applied', entry: toCloudEntry(updated) };
    }

    const nextOpened = Math.max(existing.opened, args.opened);
    const nextAdded = Math.min(existing.added, args.added);
    await db.patch(existing._id, {
      opened: nextOpened,
      added: nextAdded,
      lastOpId: args.opId
    });
    const updated = (await db.get(existing._id))!;
    return { status: 'applied', entry: toCloudEntry(updated) };
  }

  const insertedId = await db.insert('entries', {
    userId,
    key: args.key,
    generation: args.generation,
    docHash: args.docHash,
    title: args.title,
    kind: args.kind,
    added: args.added,
    opened: args.opened,
    revision: 1,
    lastOpId: args.opId
  });
  await tombstoneAliasAt(db, userId, args.key, args.opId, now);
  const inserted = (await db.get(insertedId))!;
  return { status: 'applied', entry: toCloudEntry(inserted) };
};

export interface RemoveEntryItem {
  readonly key: string;
  readonly generation: string;
  readonly expectedRevision: number;
  readonly opId: string;
}

export type RemoveEntryResult =
  | { readonly key: string; readonly status: 'missing' }
  | {
      readonly key: string;
      readonly status: 'applied' | 'tombstoned' | 'conflict';
      readonly entry: CloudEntry;
    };

export const applyRemoveEntries = async (
  db: Writer,
  userId: string,
  items: readonly RemoveEntryItem[],
  deletedAt: number
): Promise<RemoveEntryResult[]> => {
  const results: RemoveEntryResult[] = [];
  for (const item of items) {
    const existing = await db
      .query('entries')
      .withIndex('by_user_key', (q) =>
        q.eq('userId', userId).eq('key', item.key)
      )
      .unique();
    if (!existing) {
      results.push({ key: item.key, status: 'missing' });
      continue;
    }
    if (existing.lastOpId === item.opId) {
      results.push({
        key: item.key,
        status: 'applied',
        entry: toCloudEntry(existing)
      });
      continue;
    }
    if (existing.deletedAt !== undefined) {
      results.push({
        key: item.key,
        status:
          existing.generation === item.generation &&
          existing.revision === item.expectedRevision + 1
            ? 'tombstoned'
            : 'conflict',
        entry: toCloudEntry(existing)
      });
      continue;
    }
    if (
      existing.generation !== item.generation ||
      existing.revision !== item.expectedRevision
    ) {
      results.push({
        key: item.key,
        status: 'conflict',
        entry: toCloudEntry(existing)
      });
      continue;
    }

    await db.patch(existing._id, {
      deletedAt,
      revision: existing.revision + 1,
      lastOpId: item.opId
    });
    const place = await db
      .query('places')
      .withIndex('by_user_key', (q) =>
        q.eq('userId', userId).eq('key', item.key)
      )
      .unique();
    if (place && place.generation === existing.generation) {
      await db.delete(place._id);
    }
    const aliases = await db
      .query('aliases')
      .withIndex('by_user_target', (q) =>
        q.eq('userId', userId).eq('key', item.key)
      )
      .collect();
    for (const alias of aliases) {
      if (alias.deletedAt === undefined) {
        await db.patch(alias._id, {
          deletedAt,
          revision: alias.revision + 1,
          lastOpId: item.opId
        });
      }
    }
    const updated = (await db.get(existing._id))!;
    results.push({
      key: item.key,
      status: 'applied',
      entry: toCloudEntry(updated)
    });
  }
  return results;
};

export interface RestoreEntryItem {
  readonly key: string;
  readonly newGeneration: string;
  readonly expectedRevision: number;
  readonly docHash: string;
  readonly title: string;
  readonly kind: EntryKind;
  readonly added: number;
  readonly opened: number;
  readonly opId: string;
  readonly aliases?: readonly string[];
  readonly place?: {
    readonly anchor: { readonly index: number; readonly offset: number };
    readonly read: number;
    readonly deviceId: string;
    readonly updatedAt: number;
  };
}

export type RestoreEntryResult = {
  readonly key: string;
  readonly status: 'applied' | 'conflict';
  readonly entry: CloudEntry;
  readonly place?: CloudPlace;
};

export const applyRestoreEntries = async (
  db: Writer,
  userId: string,
  items: readonly RestoreEntryItem[],
  now: number
): Promise<RestoreEntryResult[]> => {
  const results: RestoreEntryResult[] = [];
  for (const item of items) {
    await requireReadyDoc(db, userId, item.docHash);
    const existing = await db
      .query('entries')
      .withIndex('by_user_key', (q) =>
        q.eq('userId', userId).eq('key', item.key)
      )
      .unique();

    if (existing && existing.lastOpId === item.opId) {
      const currentPlace = await db
        .query('places')
        .withIndex('by_user_key', (q) =>
          q.eq('userId', userId).eq('key', item.key)
        )
        .unique();
      results.push({
        key: item.key,
        status: 'applied',
        entry: toCloudEntry(existing),
        ...(currentPlace ? { place: toCloudPlace(currentPlace) } : {})
      });
      continue;
    }

    let entryRecord;
    if (!existing) {
      const insertedId = await db.insert('entries', {
        userId,
        key: item.key,
        generation: item.newGeneration,
        docHash: item.docHash,
        title: item.title,
        kind: item.kind,
        added: item.added,
        opened: item.opened,
        revision: 1,
        lastOpId: item.opId
      });
      entryRecord = (await db.get(insertedId))!;
    } else if (
      existing.deletedAt === undefined ||
      existing.revision !== item.expectedRevision
    ) {
      results.push({
        key: item.key,
        status: 'conflict',
        entry: toCloudEntry(existing)
      });
      continue;
    } else {
      if (
        item.newGeneration === '' ||
        item.newGeneration === existing.generation
      ) {
        throw new ConvexError({
          code: 'SAME_GENERATION',
          message: 'Restore must create a new generation.'
        });
      }
      await db.patch(existing._id, {
        generation: item.newGeneration,
        docHash: item.docHash,
        title: item.title,
        kind: item.kind,
        added: Math.min(existing.added, item.added),
        opened: Math.max(existing.opened, item.opened),
        revision: existing.revision + 1,
        lastOpId: item.opId,
        deletedAt: undefined
      });
      entryRecord = (await db.get(existing._id))!;
    }

    await tombstoneAliasAt(db, userId, item.key, item.opId, now);

    let restoredPlace: CloudPlace | undefined;
    const oldPlace = await db
      .query('places')
      .withIndex('by_user_key', (q) =>
        q.eq('userId', userId).eq('key', item.key)
      )
      .unique();
    if (item.place !== undefined) {
      if (!isValidAnchor(item.place.anchor) || !isValidRead(item.place.read)) {
        throw new ConvexError({
          code: 'INVALID_PLACE',
          message: 'Invalid reading place.'
        });
      }
      const nextPlace = {
        userId,
        key: item.key,
        generation: entryRecord.generation,
        docHash: item.docHash,
        anchor: {
          index: item.place.anchor.index,
          offset: item.place.anchor.offset
        },
        read: item.place.read,
        revision: 1,
        lastOpId: item.opId,
        deviceId: item.place.deviceId,
        updatedAt: item.place.updatedAt
      };
      if (oldPlace) {
        await db.patch(oldPlace._id, nextPlace);
        restoredPlace = toCloudPlace((await db.get(oldPlace._id))!);
      } else {
        const placeId = await db.insert('places', nextPlace);
        restoredPlace = toCloudPlace((await db.get(placeId))!);
      }
    } else if (oldPlace && oldPlace.generation !== entryRecord.generation) {
      await db.delete(oldPlace._id);
    }

    for (const from of item.aliases ?? []) {
      if (from === item.key) continue;
      const blockingEntry = await db
        .query('entries')
        .withIndex('by_user_key', (q) => q.eq('userId', userId).eq('key', from))
        .unique();
      if (blockingEntry && blockingEntry.deletedAt === undefined) continue;
      const existingAlias = await db
        .query('aliases')
        .withIndex('by_user_from', (q) =>
          q.eq('userId', userId).eq('from', from)
        )
        .unique();
      if (existingAlias && existingAlias.deletedAt === undefined) continue;
      if (existingAlias) {
        await db.patch(existingAlias._id, {
          key: item.key,
          generation: entryRecord.generation,
          revision: existingAlias.revision + 1,
          lastOpId: item.opId,
          deletedAt: undefined
        });
      } else {
        await db.insert('aliases', {
          userId,
          from,
          key: item.key,
          generation: entryRecord.generation,
          revision: 1,
          lastOpId: item.opId
        });
      }
    }

    results.push({
      key: item.key,
      status: 'applied',
      entry: toCloudEntry(entryRecord),
      ...(restoredPlace ? { place: restoredPlace } : {})
    });
  }
  return results;
};

export interface UpsertPlaceArgs {
  readonly key: string;
  readonly generation: string;
  readonly docHash: string;
  readonly anchor: { readonly index: number; readonly offset: number };
  readonly read: number;
  readonly expectedRevision: number;
  readonly opId: string;
  readonly deviceId: string;
  readonly updatedAt: number;
}

export type UpsertPlaceResult =
  | { readonly status: 'applied'; readonly place: CloudPlace }
  | { readonly status: 'conflict'; readonly place: CloudPlace | null }
  | { readonly status: 'stale_generation'; readonly place: CloudPlace | null }
  | { readonly status: 'tombstoned'; readonly place: null };

export const applyUpsertPlace = async (
  db: Writer,
  userId: string,
  args: UpsertPlaceArgs
): Promise<UpsertPlaceResult> => {
  if (
    !isValidAnchor(args.anchor) ||
    !isValidRead(args.read) ||
    !isValidDocHash(args.docHash)
  ) {
    throw new ConvexError({
      code: 'INVALID_PLACE',
      message: 'Invalid reading place.'
    });
  }
  const entry = await db
    .query('entries')
    .withIndex('by_user_key', (q) => q.eq('userId', userId).eq('key', args.key))
    .unique();
  if (!entry || entry.deletedAt !== undefined) {
    return { status: 'tombstoned', place: null };
  }
  const existing = await db
    .query('places')
    .withIndex('by_user_key', (q) => q.eq('userId', userId).eq('key', args.key))
    .unique();

  if (entry.generation !== args.generation) {
    return {
      status: 'stale_generation',
      place: existing ? toCloudPlace(existing) : null
    };
  }

  if (existing && existing.lastOpId === args.opId) {
    return { status: 'applied', place: toCloudPlace(existing) };
  }

  if (existing && existing.generation === args.generation) {
    if (existing.revision !== args.expectedRevision) {
      return { status: 'conflict', place: toCloudPlace(existing) };
    }
    await db.patch(existing._id, {
      docHash: args.docHash,
      anchor: { index: args.anchor.index, offset: args.anchor.offset },
      read: args.read,
      revision: existing.revision + 1,
      lastOpId: args.opId,
      deviceId: args.deviceId,
      updatedAt: args.updatedAt
    });
    const updated = (await db.get(existing._id))!;
    return { status: 'applied', place: toCloudPlace(updated) };
  }

  if (args.expectedRevision !== 0) {
    return { status: 'conflict', place: null };
  }

  if (existing) {
    await db.patch(existing._id, {
      generation: args.generation,
      docHash: args.docHash,
      anchor: { index: args.anchor.index, offset: args.anchor.offset },
      read: args.read,
      revision: 1,
      lastOpId: args.opId,
      deviceId: args.deviceId,
      updatedAt: args.updatedAt
    });
    const updated = (await db.get(existing._id))!;
    return { status: 'applied', place: toCloudPlace(updated) };
  }

  const insertedId = await db.insert('places', {
    userId,
    key: args.key,
    generation: args.generation,
    docHash: args.docHash,
    anchor: { index: args.anchor.index, offset: args.anchor.offset },
    read: args.read,
    revision: 1,
    lastOpId: args.opId,
    deviceId: args.deviceId,
    updatedAt: args.updatedAt
  });
  const inserted = (await db.get(insertedId))!;
  return { status: 'applied', place: toCloudPlace(inserted) };
};

export interface UpsertAliasArgs {
  readonly from: string;
  readonly key: string;
  readonly generation: string;
  readonly opId: string;
  readonly replace?: boolean;
}

export type UpsertAliasResult =
  | { readonly status: 'applied'; readonly alias: CloudAlias }
  | { readonly status: 'conflict'; readonly alias: CloudAlias }
  | { readonly status: 'tombstoned' | 'blocked_by_entry' | 'rejected' };

export const applyUpsertAlias = async (
  db: Writer,
  userId: string,
  args: UpsertAliasArgs
): Promise<UpsertAliasResult> => {
  if (args.from === args.key) {
    return { status: 'rejected' };
  }
  const target = await db
    .query('entries')
    .withIndex('by_user_key', (q) => q.eq('userId', userId).eq('key', args.key))
    .unique();
  if (
    !target ||
    target.deletedAt !== undefined ||
    target.generation !== args.generation
  ) {
    return { status: 'tombstoned' };
  }
  const exact = await db
    .query('entries')
    .withIndex('by_user_key', (q) =>
      q.eq('userId', userId).eq('key', args.from)
    )
    .unique();
  if (exact && exact.deletedAt === undefined) {
    return { status: 'blocked_by_entry' };
  }

  const existing = await db
    .query('aliases')
    .withIndex('by_user_from', (q) =>
      q.eq('userId', userId).eq('from', args.from)
    )
    .unique();
  if (existing && existing.lastOpId === args.opId) {
    return { status: 'applied', alias: toCloudAlias(existing) };
  }
  if (
    existing &&
    existing.deletedAt === undefined &&
    existing.key !== args.key &&
    args.replace !== true
  ) {
    return { status: 'conflict', alias: toCloudAlias(existing) };
  }

  if (existing) {
    await db.patch(existing._id, {
      key: args.key,
      generation: args.generation,
      revision: existing.revision + 1,
      lastOpId: args.opId,
      deletedAt: undefined
    });
    const updated = (await db.get(existing._id))!;
    return { status: 'applied', alias: toCloudAlias(updated) };
  }

  const insertedId = await db.insert('aliases', {
    userId,
    from: args.from,
    key: args.key,
    generation: args.generation,
    revision: 1,
    lastOpId: args.opId
  });
  const inserted = (await db.get(insertedId))!;
  return { status: 'applied', alias: toCloudAlias(inserted) };
};

export const claimDocUploadLease = async (
  db: Writer,
  args: {
    readonly userId: string;
    readonly hash: string;
    readonly r2Key: string;
    readonly jsonBytes: number;
    readonly gzipBytes: number;
    readonly leaseId: string;
    readonly now: number;
  }
): Promise<
  | { readonly status: 'ready'; readonly r2Key: string }
  | {
      readonly status: 'pending';
      readonly r2Key: string;
      readonly leaseId: string;
      readonly leaseUntil: number;
    }
> => {
  if (!isValidDocHash(args.hash)) {
    throw new ConvexError({
      code: 'INVALID_DOC_HASH',
      message: 'Invalid document hash.'
    });
  }
  if (!areValidDocSizes(args.jsonBytes, args.gzipBytes)) {
    throw new ConvexError({
      code: 'DOC_TOO_LARGE',
      message: 'Document exceeds allowed size limit.'
    });
  }
  const existing = await db
    .query('docs')
    .withIndex('by_user_hash', (q) =>
      q.eq('userId', args.userId).eq('hash', args.hash)
    )
    .unique();
  if (existing?.state === 'ready') {
    const { r2Key } = existing;
    return { status: 'ready', r2Key };
  }
  const leaseUntil = args.now + UPLOAD_LEASE_MS;
  if (existing) {
    await db.patch(existing._id, {
      jsonBytes: args.jsonBytes,
      gzipBytes: args.gzipBytes,
      leaseId: args.leaseId,
      leaseUntil
    });
    return {
      status: 'pending',
      r2Key: existing.r2Key,
      leaseId: args.leaseId,
      leaseUntil
    };
  }
  await db.insert('docs', {
    userId: args.userId,
    hash: args.hash,
    r2Key: args.r2Key,
    formatVersion: 1,
    jsonBytes: args.jsonBytes,
    gzipBytes: args.gzipBytes,
    state: 'pending',
    leaseId: args.leaseId,
    leaseUntil,
    createdAt: args.now
  });
  return {
    status: 'pending',
    r2Key: args.r2Key,
    leaseId: args.leaseId,
    leaseUntil
  };
};

export const markDocReadyRecord = async (
  db: Writer,
  userId: string,
  hash: string
): Promise<{ readonly r2Key: string }> => {
  const existing = await db
    .query('docs')
    .withIndex('by_user_hash', (q) => q.eq('userId', userId).eq('hash', hash))
    .unique();
  if (!existing) {
    throw new ConvexError({
      code: 'DOC_NOT_FOUND',
      message: 'Document upload record not found.'
    });
  }
  if (existing.state !== 'ready') {
    await db.patch(existing._id, {
      state: 'ready',
      leaseId: undefined,
      leaseUntil: undefined
    });
  }
  const { r2Key } = existing;
  return { r2Key };
};
