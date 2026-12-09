import type { Doc, Origin } from '#lib/document.js';
import type { DocKey } from '#lib/library/key.js';
import type { Entry } from '#lib/library/records.js';
import type { Anchor } from '#lib/reader/anchor.js';

export type EntryKind = Origin['kind'];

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
  readonly anchor: Anchor;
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

export interface SyncEntryMeta {
  readonly id: string;
  readonly userId: string;
  readonly key: DocKey;
  readonly generation: string;
  readonly docHash: string;
  readonly entryRevision: number;
  readonly placeRevision: number;
  readonly deletedAt?: number;
  readonly lastPlace?: {
    readonly anchor: Anchor;
    readonly read: number;
  };
}

export const syncMetaId = (userId: string, key: DocKey): string =>
  `${userId}\u0000${key}`;

export type OutboxPayload =
  | {
      readonly kind: 'upsertEntry';
      readonly key: DocKey;
      readonly generation: string;
      readonly docHash: string;
      readonly title: string;
      readonly entryKind: EntryKind;
      readonly added: number;
      readonly opened: number;
      readonly explicitRestore?: boolean;
      readonly expectedRevision?: number;
    }
  | {
      readonly kind: 'removeEntries';
      readonly items: readonly {
        readonly key: DocKey;
        readonly generation: string;
        readonly expectedRevision: number;
        readonly opId: string;
      }[];
      readonly deletedAt: number;
    }
  | {
      readonly kind: 'restoreEntries';
      readonly items: readonly {
        readonly key: DocKey;
        readonly newGeneration: string;
        readonly expectedRevision: number;
        readonly docHash: string;
        readonly title: string;
        readonly entryKind: EntryKind;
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
      }[];
    }
  | {
      readonly kind: 'upsertPlace';
      readonly key: DocKey;
      readonly generation: string;
      readonly docHash: string;
      readonly anchor: Anchor;
      readonly read: number;
      readonly expectedRevision: number;
      readonly deviceId: string;
      readonly updatedAt: number;
    }
  | {
      readonly kind: 'upsertAlias';
      readonly from: DocKey;
      readonly key: DocKey;
      readonly generation: string;
      readonly replace?: boolean;
    };

export interface OutboxOp {
  readonly opId: string;
  readonly userId: string;
  readonly seq: number;
  readonly createdAt: number;
  readonly payload: OutboxPayload;
}

export interface LocalLibrarySnapshot {
  readonly entries: readonly Entry[];
  readonly docs: ReadonlyMap<DocKey, Doc>;
  readonly places: ReadonlyMap<DocKey, Anchor>;
  readonly aliases: ReadonlyMap<DocKey, DocKey>;
}

export type PrepareUploadResponse =
  | { readonly status: 'present'; readonly r2Key: string }
  | {
      readonly status: 'upload';
      readonly r2Key: string;
      readonly uploadUrl: string;
      readonly leaseId: string;
    };

export type UpsertEntryResponse =
  | { readonly status: 'applied'; readonly entry: CloudEntry }
  | { readonly status: 'tombstoned'; readonly entry: CloudEntry }
  | { readonly status: 'conflict'; readonly entry: CloudEntry };

export type RemoveEntryResponse =
  | { readonly key: string; readonly status: 'missing' }
  | {
      readonly key: string;
      readonly status: 'applied' | 'tombstoned' | 'conflict';
      readonly entry: CloudEntry;
    };

export type RestoreEntryResponse = {
  readonly key: string;
  readonly status: 'applied' | 'conflict';
  readonly entry: CloudEntry;
  readonly place?: CloudPlace;
};

export type UpsertPlaceResponse =
  | { readonly status: 'applied'; readonly place: CloudPlace }
  | { readonly status: 'conflict'; readonly place: CloudPlace | null }
  | { readonly status: 'stale_generation'; readonly place: CloudPlace | null }
  | { readonly status: 'tombstoned'; readonly place: null };

export type UpsertAliasResponse =
  | { readonly status: 'applied'; readonly alias: CloudAlias }
  | { readonly status: 'conflict'; readonly alias: CloudAlias }
  | { readonly status: 'tombstoned' | 'blocked_by_entry' | 'rejected' };

export interface SyncTransport {
  readonly fetchSnapshot: () => Promise<CloudSnapshot>;
  readonly subscribeSnapshot: (
    onSnapshot: (snapshot: CloudSnapshot) => void,
    onError?: (error: unknown) => void
  ) => () => void;
  readonly prepareUpload: (args: {
    readonly hash: string;
    readonly jsonBytes: number;
    readonly gzipBytes: number;
  }) => Promise<PrepareUploadResponse>;
  readonly uploadBlob: (
    uploadUrl: string,
    gzipped: Uint8Array
  ) => Promise<void>;
  readonly finishUpload: (
    hash: string
  ) => Promise<{ readonly status: 'ready'; readonly r2Key: string }>;
  readonly getDownloadUrl: (hash: string) => Promise<{
    readonly url: string;
    readonly jsonBytes: number;
    readonly gzipBytes: number;
  }>;
  readonly downloadBlob: (url: string) => Promise<Uint8Array>;
  readonly upsertEntry: (args: {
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
  }) => Promise<UpsertEntryResponse>;
  readonly removeEntries: (args: {
    readonly items: readonly {
      readonly key: string;
      readonly generation: string;
      readonly expectedRevision: number;
      readonly opId: string;
    }[];
    readonly deletedAt: number;
  }) => Promise<readonly RemoveEntryResponse[]>;
  readonly restoreEntries: (args: {
    readonly items: readonly {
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
        readonly anchor: Anchor;
        readonly read: number;
        readonly deviceId: string;
        readonly updatedAt: number;
      };
    }[];
  }) => Promise<readonly RestoreEntryResponse[]>;
  readonly upsertPlace: (args: {
    readonly key: string;
    readonly generation: string;
    readonly docHash: string;
    readonly anchor: Anchor;
    readonly read: number;
    readonly expectedRevision: number;
    readonly opId: string;
    readonly deviceId: string;
    readonly updatedAt: number;
  }) => Promise<UpsertPlaceResponse>;
  readonly upsertAlias: (args: {
    readonly from: string;
    readonly key: string;
    readonly generation: string;
    readonly opId: string;
    readonly replace?: boolean;
  }) => Promise<UpsertAliasResponse>;
  readonly close: () => Promise<void>;
}

export class AccountNotAllowedError extends Error {
  override readonly name = 'AccountNotAllowedError';
  constructor(message = 'Account is not allowed.') {
    super(message);
  }
}

export interface SyncUser {
  readonly userId: string;
  readonly email: string;
  readonly name: string | null;
}
