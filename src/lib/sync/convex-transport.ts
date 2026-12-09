import { ConvexClient } from 'convex/browser';
import { api } from '../../../convex/_generated/api.js';
import { MAX_COMPRESSED_DOC_BYTES } from './envelope';
import {
  AccountNotAllowedError,
  type CloudSnapshot,
  type SyncTransport,
  type SyncUser
} from './types';

export interface ConvexTransportOptions {
  readonly convexUrl: string;
  readonly fetchToken: () => Promise<string | null>;
  readonly authTimeoutMs?: number;
}

const DEFAULT_AUTH_TIMEOUT_MS = 15_000;

export const createConvexTransport = async (
  options: ConvexTransportOptions
): Promise<{
  readonly transport: SyncTransport;
  readonly viewer: SyncUser;
}> => {
  const client = new ConvexClient(options.convexUrl, {
    unsavedChangesWarning: false
  });
  const unsubscribes = new Set<() => void>();

  const authenticated = new Promise<boolean>((resolve) => {
    let settled = false;
    const finish = (value: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(value);
    };
    const timer = setTimeout(
      () => finish(false),
      options.authTimeoutMs ?? DEFAULT_AUTH_TIMEOUT_MS
    );
    client.setAuth(options.fetchToken, (isAuthenticated) => {
      if (isAuthenticated) finish(true);
    });
  });

  const isAuthed = await authenticated;
  if (!isAuthed) {
    await client.close();
    throw new Error('Could not authenticate Convex session.');
  }

  const viewer = await client.query(api.auth.viewer, {});
  if (viewer === null) {
    await client.close();
    throw new AccountNotAllowedError();
  }

  const transport: SyncTransport = {
    fetchSnapshot: () => client.query(api.library.snapshot, {}),
    subscribeSnapshot: (onSnapshot, onError) => {
      const unsubscribe = client.onUpdate(
        api.library.snapshot,
        {},
        (snapshot) => onSnapshot(snapshot as CloudSnapshot),
        (error) => onError?.(error)
      );
      const stop = () => {
        unsubscribes.delete(stop);
        unsubscribe();
      };
      unsubscribes.add(stop);
      return stop;
    },
    prepareUpload: (args) => client.action(api.r2.prepareUpload, args),
    uploadBlob: async (uploadUrl, gzipped) => {
      const copy = new Uint8Array(gzipped.byteLength);
      copy.set(gzipped);
      const response = await fetch(uploadUrl, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/gzip' },
        body: copy
      });
      if (!response.ok) {
        throw new Error(`Upload failed (${String(response.status)}).`);
      }
    },
    finishUpload: (hash) => client.action(api.r2.finishUpload, { hash }),
    getDownloadUrl: (hash) => client.action(api.r2.getDownloadUrl, { hash }),
    downloadBlob: async (url) => {
      const response = await fetch(url);
      if (!response.ok) {
        throw new Error(`Download failed (${String(response.status)}).`);
      }
      const buffer = await response.arrayBuffer();
      if (buffer.byteLength > MAX_COMPRESSED_DOC_BYTES) {
        throw new Error('Downloaded document exceeds compressed size limit.');
      }
      return new Uint8Array(buffer);
    },
    upsertEntry: (args) => client.mutation(api.library.upsertEntry, args),
    removeEntries: (args) =>
      client.mutation(api.library.removeEntries, {
        items: args.items.map((item) => ({ ...item })),
        deletedAt: args.deletedAt
      }),
    restoreEntries: (args) =>
      client.mutation(api.library.restoreEntries, {
        items: args.items.map((item) => ({
          key: item.key,
          newGeneration: item.newGeneration,
          expectedRevision: item.expectedRevision,
          docHash: item.docHash,
          title: item.title,
          kind: item.kind,
          added: item.added,
          opened: item.opened,
          opId: item.opId,
          ...(item.aliases !== undefined ? { aliases: [...item.aliases] } : {}),
          ...(item.place !== undefined
            ? {
                place: {
                  anchor: {
                    index: item.place.anchor.index,
                    offset: item.place.anchor.offset
                  },
                  read: item.place.read,
                  deviceId: item.place.deviceId,
                  updatedAt: item.place.updatedAt
                }
              }
            : {})
        }))
      }),
    upsertPlace: (args) =>
      client.mutation(api.library.upsertPlace, {
        ...args,
        anchor: { ...args.anchor }
      }),
    upsertAlias: (args) => client.mutation(api.library.upsertAlias, args),
    close: async () => {
      for (const stop of [...unsubscribes]) stop();
      unsubscribes.clear();
      await client.close();
    }
  };

  return { transport, viewer };
};
