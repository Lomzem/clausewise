import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { defineTestApp } from 'convex-test';
import { ConvexError, v } from 'convex/values';
import {
  applyRemoveEntries,
  applyRestoreEntries,
  applyUpsertAlias,
  applyUpsertEntry,
  applyUpsertPlace,
  claimDocUploadLease,
  getSnapshot,
  markDocReadyRecord
} from '../../../convex/libraryCore';
import {
  areValidDocSizes,
  buildDocR2Key,
  isEmailAllowed,
  MAX_COMPRESSED_DOC_BYTES,
  MAX_UNCOMPRESSED_DOC_BYTES
} from '../../../convex/policy';
import schema from '../../../convex/schema';

const HASH_A = 'a'.repeat(64);
const HASH_B = 'b'.repeat(64);

const kindValidator = v.union(
  v.literal('text'),
  v.literal('link'),
  v.literal('file')
);
const anchorValidator = v.object({ index: v.number(), offset: v.number() });

let activeAllowlist: string | undefined;

const testApp = defineTestApp({ schema });

const requireTestUser = async (ctx: {
  auth: {
    getUserIdentity: () => Promise<{
      subject: string;
      email?: string;
      emailVerified?: boolean;
    } | null>;
  };
}) => {
  const identity = await ctx.auth.getUserIdentity();
  if (!identity) {
    throw new ConvexError({ code: 'UNAUTHENTICATED' });
  }
  if (
    !isEmailAllowed(identity.email, identity.emailVerified, activeAllowlist)
  ) {
    throw new ConvexError({ code: 'NOT_ALLOWED' });
  }
  return identity.subject;
};

const { api, createTest } = testApp.defineModules({
  library: {
    snapshot: testApp.query({
      args: {},
      handler: async (ctx) => {
        const userId = await requireTestUser(ctx);
        return getSnapshot(ctx.db, userId);
      }
    }),
    markDocReady: testApp.mutation({
      args: {
        hash: v.string(),
        jsonBytes: v.number(),
        gzipBytes: v.number()
      },
      handler: async (ctx, args) => {
        const userId = await requireTestUser(ctx);
        const r2Key = buildDocR2Key(
          'https://successful-peacock-805.convex.site',
          userId,
          args.hash
        );
        await claimDocUploadLease(ctx.db, {
          userId,
          hash: args.hash,
          r2Key,
          jsonBytes: args.jsonBytes,
          gzipBytes: args.gzipBytes,
          leaseId: 'lease-1',
          now: 100
        });
        return markDocReadyRecord(ctx.db, userId, args.hash);
      }
    }),
    upsertEntry: testApp.mutation({
      args: {
        key: v.string(),
        generation: v.string(),
        docHash: v.string(),
        title: v.string(),
        kind: kindValidator,
        added: v.number(),
        opened: v.number(),
        opId: v.string(),
        explicitRestore: v.optional(v.boolean()),
        expectedRevision: v.optional(v.number())
      },
      handler: async (ctx, args) => {
        const userId = await requireTestUser(ctx);
        return applyUpsertEntry(ctx.db, userId, args, 1000);
      }
    }),
    removeEntries: testApp.mutation({
      args: {
        items: v.array(
          v.object({
            key: v.string(),
            generation: v.string(),
            expectedRevision: v.number(),
            opId: v.string()
          })
        ),
        deletedAt: v.number()
      },
      handler: async (ctx, args) => {
        const userId = await requireTestUser(ctx);
        return applyRemoveEntries(ctx.db, userId, args.items, args.deletedAt);
      }
    }),
    restoreEntries: testApp.mutation({
      args: {
        items: v.array(
          v.object({
            key: v.string(),
            newGeneration: v.string(),
            expectedRevision: v.number(),
            docHash: v.string(),
            title: v.string(),
            kind: kindValidator,
            added: v.number(),
            opened: v.number(),
            opId: v.string(),
            aliases: v.optional(v.array(v.string())),
            place: v.optional(
              v.object({
                anchor: anchorValidator,
                read: v.number(),
                deviceId: v.string(),
                updatedAt: v.number()
              })
            )
          })
        )
      },
      handler: async (ctx, args) => {
        const userId = await requireTestUser(ctx);
        return applyRestoreEntries(ctx.db, userId, args.items, 2000);
      }
    }),
    upsertPlace: testApp.mutation({
      args: {
        key: v.string(),
        generation: v.string(),
        docHash: v.string(),
        anchor: anchorValidator,
        read: v.number(),
        expectedRevision: v.number(),
        opId: v.string(),
        deviceId: v.string(),
        updatedAt: v.number()
      },
      handler: async (ctx, args) => {
        const userId = await requireTestUser(ctx);
        return applyUpsertPlace(ctx.db, userId, args);
      }
    }),
    upsertAlias: testApp.mutation({
      args: {
        from: v.string(),
        key: v.string(),
        generation: v.string(),
        opId: v.string(),
        replace: v.optional(v.boolean())
      },
      handler: async (ctx, args) => {
        const userId = await requireTestUser(ctx);
        return applyUpsertAlias(ctx.db, userId, args);
      }
    })
  }
});

const originalFetch = globalThis.fetch;

beforeEach(() => {
  activeAllowlist = undefined;
  globalThis.fetch = (() => {
    throw new Error('convex-test backend suite must stay 100% offline');
  }) as unknown as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = originalFetch;
});

describe('policy helpers', () => {
  test('ALLOWED_EMAILS allowlist and deployment-isolated R2 keys and size caps', () => {
    expect(isEmailAllowed('anyone@example.com', false, undefined)).toBe(true);
    expect(isEmailAllowed('anyone@example.com', false, '')).toBe(true);
    expect(isEmailAllowed('anyone@example.com', false, '   ')).toBe(true);

    // Non-blank separator-only or malformed allowlists must fail closed.
    expect(isEmailAllowed('alice@example.com', true, ', ,')).toBe(false);
    expect(isEmailAllowed('alice@example.com', true, ';;;')).toBe(false);
    expect(isEmailAllowed('alice@example.com', true, ' , ; , ')).toBe(false);
    expect(isEmailAllowed('alice@example.com', true, 'not-an-email')).toBe(
      false
    );

    const list = 'Alice@Example.com, bob@example.com';
    expect(isEmailAllowed('alice@example.com', true, list)).toBe(true);
    expect(isEmailAllowed('alice@example.com', false, list)).toBe(false);
    expect(isEmailAllowed('eve@example.com', true, list)).toBe(false);

    expect(
      buildDocR2Key(
        'https://successful-peacock-805.convex.site',
        'user_123',
        HASH_A
      )
    ).toBe(
      `deployments/successful-peacock-805.convex.site/users/user_123/v1/${HASH_A}.json.gz`
    );

    expect(
      areValidDocSizes(MAX_UNCOMPRESSED_DOC_BYTES, MAX_COMPRESSED_DOC_BYTES)
    ).toBe(true);
    expect(areValidDocSizes(MAX_UNCOMPRESSED_DOC_BYTES + 1, 100)).toBe(false);
    expect(areValidDocSizes(100, MAX_COMPRESSED_DOC_BYTES + 1)).toBe(false);
    expect(areValidDocSizes(0, 10)).toBe(false);
  });
});

describe('convex-test transactional library invariants', () => {
  test('enforces authentication, ALLOWED_EMAILS guard, and strict owner isolation', async () => {
    const t = createTest();

    await expect(t.query(api.library.snapshot, {})).rejects.toThrow();

    activeAllowlist = 'alice@example.com';
    const alice = t.withIdentity({
      subject: 'user-alice',
      email: 'alice@example.com',
      emailVerified: true
    });
    const unverifiedAlice = t.withIdentity({
      subject: 'user-alice',
      email: 'alice@example.com',
      emailVerified: false
    });
    const bob = t.withIdentity({
      subject: 'user-bob',
      email: 'bob@example.com',
      emailVerified: true
    });

    await expect(
      unverifiedAlice.query(api.library.snapshot, {})
    ).rejects.toThrow();
    await expect(bob.query(api.library.snapshot, {})).rejects.toThrow();

    // Open allowlist to test cross-user isolation
    activeAllowlist = undefined;
    await alice.mutation(api.library.markDocReady, {
      hash: HASH_A,
      jsonBytes: 120,
      gzipBytes: 80
    });
    await alice.mutation(api.library.upsertEntry, {
      key: 'text:secret',
      generation: 'g-alice',
      docHash: HASH_A,
      title: 'Alice Secret',
      kind: 'text',
      added: 10,
      opened: 20,
      opId: 'op-a1'
    });

    const bobSnap = await bob.query(api.library.snapshot, {});
    expect(bobSnap.entries).toEqual([]);
    expect(bobSnap.readyDocs).toEqual([]);

    // Bob cannot delete or update Alice's entry
    const bobDelete = await bob.mutation(api.library.removeEntries, {
      items: [
        {
          key: 'text:secret',
          generation: 'g-alice',
          expectedRevision: 1,
          opId: 'op-b1'
        }
      ],
      deletedAt: 50
    });
    expect(bobDelete).toEqual([{ key: 'text:secret', status: 'missing' }]);

    const aliceSnap = await alice.query(api.library.snapshot, {});
    expect(aliceSnap.entries).toHaveLength(1);
    expect(aliceSnap.entries[0]?.deletedAt).toBeUndefined();
  });

  test('enforces doc-ready gating, idempotent lastOpId, tombstones, revision checks, and exact-key alias precedence', async () => {
    const t = createTest();
    const user = t.withIdentity({
      subject: 'user-1',
      email: 'u@example.com',
      emailVerified: true
    });

    // Cannot link entry before doc is marked ready
    await expect(
      user.mutation(api.library.upsertEntry, {
        key: 'text:doc1',
        generation: 'g1',
        docHash: HASH_A,
        title: 'Doc 1',
        kind: 'text',
        added: 10,
        opened: 20,
        opId: 'op-1'
      })
    ).rejects.toThrow();

    await user.mutation(api.library.markDocReady, {
      hash: HASH_A,
      jsonBytes: 200,
      gzipBytes: 90
    });

    const created = await user.mutation(api.library.upsertEntry, {
      key: 'text:doc1',
      generation: 'g1',
      docHash: HASH_A,
      title: 'Doc 1',
      kind: 'text',
      added: 10,
      opened: 20,
      opId: 'op-1'
    });
    expect(created.status).toBe('applied');
    expect(created.entry.revision).toBe(1);

    // Repeating same opId is idempotent
    const repeated = await user.mutation(api.library.upsertEntry, {
      key: 'text:doc1',
      generation: 'g1',
      docHash: HASH_A,
      title: 'Doc 1',
      kind: 'text',
      added: 10,
      opened: 20,
      opId: 'op-1'
    });
    expect(repeated).toEqual(created);

    // Place revision checks + intentional backward reading + idempotent opId
    const p1 = await user.mutation(api.library.upsertPlace, {
      key: 'text:doc1',
      generation: 'g1',
      docHash: HASH_A,
      anchor: { index: 2, offset: 15 },
      read: 0.75,
      expectedRevision: 0,
      opId: 'op-p1',
      deviceId: 'd1',
      updatedAt: 100
    });
    expect(p1.status).toBe('applied');
    expect(p1.place?.revision).toBe(1);

    // Stale expectedRevision=0 is rejected and returns current place
    const stalePlace = await user.mutation(api.library.upsertPlace, {
      key: 'text:doc1',
      generation: 'g1',
      docHash: HASH_A,
      anchor: { index: 1, offset: 0 },
      read: 0.3,
      expectedRevision: 0,
      opId: 'op-p-stale',
      deviceId: 'd2',
      updatedAt: 110
    });
    expect(stalePlace.status).toBe('conflict');
    expect(stalePlace.place?.anchor).toEqual({ index: 2, offset: 15 });

    // Intentional backward reading with expectedRevision=1 succeeds
    const back = await user.mutation(api.library.upsertPlace, {
      key: 'text:doc1',
      generation: 'g1',
      docHash: HASH_A,
      anchor: { index: 0, offset: 3 },
      read: 0.1,
      expectedRevision: 1,
      opId: 'op-p2',
      deviceId: 'd1',
      updatedAt: 120
    });
    expect(back.status).toBe('applied');
    expect(back.place?.revision).toBe(2);
    expect(back.place?.read).toBe(0.1);

    // Alias creation and exact-key precedence
    const aliasCreated = await user.mutation(api.library.upsertAlias, {
      from: 'link:https://m.example.com/1',
      key: 'text:doc1',
      generation: 'g1',
      opId: 'op-al-1'
    });
    expect(aliasCreated.status).toBe('applied');

    // Adding an exact entry at the alias source tombstones the alias
    await user.mutation(api.library.markDocReady, {
      hash: HASH_B,
      jsonBytes: 150,
      gzipBytes: 70
    });
    await user.mutation(api.library.upsertEntry, {
      key: 'link:https://m.example.com/1',
      generation: 'g-exact',
      docHash: HASH_B,
      title: 'Exact',
      kind: 'link',
      added: 30,
      opened: 30,
      opId: 'op-exact'
    });
    const blockedAlias = await user.mutation(api.library.upsertAlias, {
      from: 'link:https://m.example.com/1',
      key: 'text:doc1',
      generation: 'g1',
      opId: 'op-al-2'
    });
    expect(blockedAlias.status).toBe('blocked_by_entry');

    // Remove creates tombstone, deletes place, and beats ordinary merge
    const del = await user.mutation(api.library.removeEntries, {
      items: [
        {
          key: 'text:doc1',
          generation: 'g1',
          expectedRevision: 1,
          opId: 'op-del-1'
        }
      ],
      deletedAt: 500
    });
    expect(del[0]?.status).toBe('applied');

    const staleMerge = await user.mutation(api.library.upsertEntry, {
      key: 'text:doc1',
      generation: 'g1',
      docHash: HASH_A,
      title: 'Doc 1',
      kind: 'text',
      added: 10,
      opened: 9999,
      opId: 'op-stale-merge'
    });
    expect(staleMerge.status).toBe('tombstoned');

    // Explicit restore with observed revision=2 creates new generation g2
    const restored = await user.mutation(api.library.restoreEntries, {
      items: [
        {
          key: 'text:doc1',
          newGeneration: 'g2',
          expectedRevision: 2,
          docHash: HASH_A,
          title: 'Doc 1',
          kind: 'text',
          added: 10,
          opened: 600,
          opId: 'op-restore-1',
          place: {
            anchor: { index: 0, offset: 3 },
            read: 0.1,
            deviceId: 'd1',
            updatedAt: 600
          }
        }
      ]
    });
    expect(restored[0]?.status).toBe('applied');
    expect(restored[0]?.entry.generation).toBe('g2');
    expect(restored[0]?.entry.revision).toBe(3);
    expect(restored[0]?.entry.deletedAt).toBeUndefined();
    expect(restored[0]?.place?.generation).toBe('g2');
  });
});
