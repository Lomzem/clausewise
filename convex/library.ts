import { v } from 'convex/values';
import { mutation, query } from './_generated/server';
import { requireUser } from './auth';
import {
  applyRemoveEntries,
  applyRestoreEntries,
  applyUpsertAlias,
  applyUpsertEntry,
  applyUpsertPlace,
  getSnapshot
} from './libraryCore';

const kindValidator = v.union(
  v.literal('text'),
  v.literal('link'),
  v.literal('file')
);

const anchorValidator = v.object({
  index: v.number(),
  offset: v.number()
});

export const snapshot = query({
  args: {},
  handler: async (ctx) => {
    const { userId } = await requireUser(ctx);
    return getSnapshot(ctx.db, userId);
  }
});

export const upsertEntry = mutation({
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
    const { userId } = await requireUser(ctx);
    return applyUpsertEntry(ctx.db, userId, args, Date.now());
  }
});

export const removeEntries = mutation({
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
    const { userId } = await requireUser(ctx);
    return applyRemoveEntries(ctx.db, userId, args.items, args.deletedAt);
  }
});

export const restoreEntries = mutation({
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
    const { userId } = await requireUser(ctx);
    return applyRestoreEntries(ctx.db, userId, args.items, Date.now());
  }
});

export const upsertPlace = mutation({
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
    const { userId } = await requireUser(ctx);
    return applyUpsertPlace(ctx.db, userId, args);
  }
});

export const upsertAlias = mutation({
  args: {
    from: v.string(),
    key: v.string(),
    generation: v.string(),
    opId: v.string(),
    replace: v.optional(v.boolean())
  },
  handler: async (ctx, args) => {
    const { userId } = await requireUser(ctx);
    return applyUpsertAlias(ctx.db, userId, args);
  }
});
