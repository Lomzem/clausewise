import { createClient, type GenericCtx } from '@convex-dev/better-auth';
import { convex, crossDomain } from '@convex-dev/better-auth/plugins';
import { betterAuth } from 'better-auth/minimal';
import { ConvexError } from 'convex/values';
import { components } from './_generated/api';
import type { DataModel } from './_generated/dataModel';
import { query } from './_generated/server';
import authConfig from './auth.config';
import { isEmailAllowed, parseTrustedOrigins } from './policy';

export interface AuthenticatedUser {
  readonly userId: string;
  readonly email: string;
  readonly name: string | null;
}

export const authComponent = createClient<DataModel>(components.betterAuth);

const requireEnv = (name: string): string => {
  const value = process.env[name];
  if (!value) throw new Error(`Missing required environment variable: ${name}`);
  return value;
};

export const createAuth = (ctx: GenericCtx<DataModel>) => {
  const siteUrl = requireEnv('SITE_URL');
  const trustedOrigins = parseTrustedOrigins(
    siteUrl,
    process.env.EXTRA_TRUSTED_ORIGINS
  );
  return betterAuth({
    secret: requireEnv('BETTER_AUTH_SECRET'),
    baseURL: requireEnv('CONVEX_SITE_URL'),
    trustedOrigins,
    database: authComponent.adapter(ctx),
    socialProviders: {
      google: {
        clientId: requireEnv('GOOGLE_CLIENT_ID'),
        clientSecret: requireEnv('GOOGLE_CLIENT_SECRET')
      },
      github: {
        clientId: requireEnv('GITHUB_CLIENT_ID'),
        clientSecret: requireEnv('GITHUB_CLIENT_SECRET')
      }
    },
    user: {
      validateUserInfo: async ({ user, source }) => {
        if (source.method !== 'oauth') return { error: 'not_allowed' };
        if (
          !isEmailAllowed(
            user.email,
            user.emailVerified,
            process.env.ALLOWED_EMAILS
          )
        ) {
          return { error: 'not_allowed' };
        }
        return undefined;
      }
    },
    plugins: [crossDomain({ siteUrl }), convex({ authConfig })]
  });
};

export const requireUser = async (
  ctx: GenericCtx<DataModel>
): Promise<AuthenticatedUser> => {
  let user;
  try {
    user = await authComponent.getAuthUser(ctx);
  } catch {
    throw new ConvexError({
      code: 'UNAUTHENTICATED',
      message: 'Authentication required.'
    });
  }
  if (
    !isEmailAllowed(user.email, user.emailVerified, process.env.ALLOWED_EMAILS)
  ) {
    throw new ConvexError({
      code: 'NOT_ALLOWED',
      message: 'Account is not allowed.'
    });
  }
  return {
    userId: user._id,
    email: user.email,
    name: user.name ?? null
  };
};

export const viewer = query({
  args: {},
  handler: async (ctx): Promise<AuthenticatedUser | null> => {
    const user = await authComponent.safeGetAuthUser(ctx);
    if (!user) return null;
    if (
      !isEmailAllowed(
        user.email,
        user.emailVerified,
        process.env.ALLOWED_EMAILS
      )
    ) {
      return null;
    }
    return {
      userId: user._id,
      email: user.email,
      name: user.name ?? null
    };
  }
});
