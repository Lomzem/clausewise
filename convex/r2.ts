import { R2 } from '@convex-dev/r2';
import { ConvexError, v } from 'convex/values';
import { components, internal } from './_generated/api';
import { action, internalMutation, internalQuery } from './_generated/server';
import { requireUser } from './auth';
import { claimDocUploadLease, markDocReadyRecord } from './libraryCore';
import {
  areValidDocSizes,
  buildDocR2Key,
  isValidDocHash,
  MAX_COMPRESSED_DOC_BYTES
} from './policy';

export const r2 = new R2(components.r2);

const requireSiteUrl = (): string => {
  const url = process.env.CONVEX_SITE_URL;
  if (!url) {
    throw new Error('Missing required environment variable: CONVEX_SITE_URL');
  }
  return url;
};

export const getDocRecord = internalQuery({
  args: {
    userId: v.string(),
    hash: v.string()
  },
  handler: async (ctx, args) => {
    const existing = await ctx.db
      .query('docs')
      .withIndex('by_user_hash', (q) =>
        q.eq('userId', args.userId).eq('hash', args.hash)
      )
      .unique();
    if (!existing) return null;
    return {
      r2Key: existing.r2Key,
      jsonBytes: existing.jsonBytes,
      gzipBytes: existing.gzipBytes,
      state: existing.state,
      leaseId: existing.leaseId,
      leaseUntil: existing.leaseUntil
    };
  }
});

export const claimUploadLease = internalMutation({
  args: {
    userId: v.string(),
    hash: v.string(),
    r2Key: v.string(),
    jsonBytes: v.number(),
    gzipBytes: v.number(),
    leaseId: v.string(),
    now: v.number()
  },
  handler: async (ctx, args) => claimDocUploadLease(ctx.db, args)
});

export const markDocReady = internalMutation({
  args: {
    userId: v.string(),
    hash: v.string()
  },
  handler: async (ctx, args) =>
    markDocReadyRecord(ctx.db, args.userId, args.hash)
});

export type PrepareUploadResult =
  | { readonly status: 'present'; readonly r2Key: string }
  | {
      readonly status: 'upload';
      readonly r2Key: string;
      readonly uploadUrl: string;
      readonly leaseId: string;
    };

export const prepareUpload = action({
  args: {
    hash: v.string(),
    jsonBytes: v.number(),
    gzipBytes: v.number()
  },
  handler: async (ctx, args): Promise<PrepareUploadResult> => {
    const { userId } = await requireUser(ctx);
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

    const r2Key = buildDocR2Key(requireSiteUrl(), userId, args.hash);
    const existing = await ctx.runQuery(internal.r2.getDocRecord, {
      userId,
      hash: args.hash
    });
    if (existing?.state === 'ready') {
      const { r2Key: readyKey } = existing;
      return { status: 'present', r2Key: readyKey };
    }

    if (existing?.state === 'pending') {
      try {
        await r2.syncMetadata(ctx, existing.r2Key);
        const metadata = await r2.getMetadata(ctx, existing.r2Key);
        if (
          metadata !== null &&
          metadata.size === existing.gzipBytes &&
          metadata.size <= MAX_COMPRESSED_DOC_BYTES
        ) {
          await ctx.runMutation(internal.r2.markDocReady, {
            userId,
            hash: args.hash
          });
          const { r2Key: readyKey } = existing;
          return { status: 'present', r2Key: readyKey };
        }
      } catch {
        // Object does not exist in R2 yet; continue to issue an upload lease.
      }
    }

    const leaseId = crypto.randomUUID();
    const claimed = await ctx.runMutation(internal.r2.claimUploadLease, {
      userId,
      hash: args.hash,
      r2Key,
      jsonBytes: args.jsonBytes,
      gzipBytes: args.gzipBytes,
      leaseId,
      now: Date.now()
    });
    if (claimed.status === 'ready') {
      const { r2Key: claimedKey } = claimed;
      return { status: 'present', r2Key: claimedKey };
    }

    const { url } = await r2.generateUploadUrl(claimed.r2Key);
    return {
      status: 'upload',
      r2Key: claimed.r2Key,
      uploadUrl: url,
      leaseId: claimed.leaseId
    };
  }
});

export const finishUpload = action({
  args: {
    hash: v.string()
  },
  handler: async (
    ctx,
    args
  ): Promise<{ readonly status: 'ready'; readonly r2Key: string }> => {
    const { userId } = await requireUser(ctx);
    if (!isValidDocHash(args.hash)) {
      throw new ConvexError({
        code: 'INVALID_DOC_HASH',
        message: 'Invalid document hash.'
      });
    }
    const existing = await ctx.runQuery(internal.r2.getDocRecord, {
      userId,
      hash: args.hash
    });
    if (!existing) {
      throw new ConvexError({
        code: 'DOC_NOT_FOUND',
        message: 'Document upload record not found.'
      });
    }
    const { r2Key } = existing;
    if (existing.state === 'ready') {
      return { status: 'ready', r2Key };
    }

    await r2.syncMetadata(ctx, r2Key);
    const metadata = await r2.getMetadata(ctx, r2Key);
    if (
      metadata === null ||
      typeof metadata.size !== 'number' ||
      metadata.size !== existing.gzipBytes ||
      metadata.size > MAX_COMPRESSED_DOC_BYTES
    ) {
      throw new ConvexError({
        code: 'UPLOAD_INCOMPLETE',
        message: 'Uploaded object metadata did not match expected size.'
      });
    }

    await ctx.runMutation(internal.r2.markDocReady, {
      userId,
      hash: args.hash
    });
    return { status: 'ready', r2Key };
  }
});

export const getDownloadUrl = action({
  args: {
    hash: v.string()
  },
  handler: async (
    ctx,
    args
  ): Promise<{
    readonly url: string;
    readonly jsonBytes: number;
    readonly gzipBytes: number;
  }> => {
    const { userId } = await requireUser(ctx);
    if (!isValidDocHash(args.hash)) {
      throw new ConvexError({
        code: 'INVALID_DOC_HASH',
        message: 'Invalid document hash.'
      });
    }
    const existing = await ctx.runQuery(internal.r2.getDocRecord, {
      userId,
      hash: args.hash
    });
    if (!existing || existing.state !== 'ready') {
      throw new ConvexError({
        code: 'DOC_NOT_READY',
        message: 'Document content is not ready.'
      });
    }
    const url = await r2.getUrl(existing.r2Key, { expiresIn: 300 });
    return {
      url,
      jsonBytes: existing.jsonBytes,
      gzipBytes: existing.gzipBytes
    };
  }
});
