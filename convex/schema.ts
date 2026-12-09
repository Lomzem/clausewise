import { defineSchema, defineTable } from 'convex/server';
import { v } from 'convex/values';

const kind = v.union(v.literal('text'), v.literal('link'), v.literal('file'));

export default defineSchema({
  entries: defineTable({
    userId: v.string(),
    key: v.string(),
    generation: v.string(),
    docHash: v.string(),
    title: v.string(),
    kind,
    added: v.number(),
    opened: v.number(),
    revision: v.number(),
    lastOpId: v.string(),
    deletedAt: v.optional(v.number())
  })
    .index('by_user_key', ['userId', 'key'])
    .index('by_user_opened', ['userId', 'opened']),

  places: defineTable({
    userId: v.string(),
    key: v.string(),
    generation: v.string(),
    docHash: v.string(),
    anchor: v.object({
      index: v.number(),
      offset: v.number()
    }),
    read: v.number(),
    revision: v.number(),
    lastOpId: v.string(),
    deviceId: v.string(),
    updatedAt: v.number()
  }).index('by_user_key', ['userId', 'key']),

  aliases: defineTable({
    userId: v.string(),
    from: v.string(),
    key: v.string(),
    generation: v.string(),
    revision: v.number(),
    lastOpId: v.string(),
    deletedAt: v.optional(v.number())
  })
    .index('by_user_from', ['userId', 'from'])
    .index('by_user_target', ['userId', 'key']),

  docs: defineTable({
    userId: v.string(),
    hash: v.string(),
    r2Key: v.string(),
    formatVersion: v.literal(1),
    jsonBytes: v.number(),
    gzipBytes: v.number(),
    state: v.union(v.literal('pending'), v.literal('ready')),
    leaseId: v.optional(v.string()),
    leaseUntil: v.optional(v.number()),
    createdAt: v.number()
  }).index('by_user_hash', ['userId', 'hash'])
});
