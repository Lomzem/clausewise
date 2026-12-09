import {
  convexClient,
  crossDomainClient
} from '@convex-dev/better-auth/client/plugins';
import { createAuthClient } from 'better-auth/svelte';
import { createSafeStorage, type SafeStorage } from './storage';
import type { SyncUser } from './types';

const STORAGE_PREFIX = 'clausewise';
const COOKIE_KEY = `${STORAGE_PREFIX}_cookie`;
const ACCOUNT_HINT_SUFFIX = ':account-hint';

export interface CloudConfig {
  readonly convexUrl: string;
  readonly convexSiteUrl: string;
}

export const parseCloudConfig = (
  convexUrl: string | undefined,
  convexSiteUrl: string | undefined
): CloudConfig | undefined => {
  if (!convexUrl || !convexSiteUrl) return undefined;
  try {
    return {
      convexUrl: new URL(convexUrl).origin,
      convexSiteUrl: new URL(convexSiteUrl).origin
    };
  } catch {
    return undefined;
  }
};

export const buildCallbackUrl = (origin: string, base: string): string => {
  const normalizedBase =
    base === '' || base === '/'
      ? '/'
      : `${base.startsWith('/') ? base : `/${base}`}${base.endsWith('/') ? '' : '/'}`;
  return new URL(normalizedBase, origin).href;
};

export const extractOneTimeToken = (
  href: string
): { readonly token: string | null; readonly cleanedUrl: string } => {
  const url = new URL(href);
  const token = url.searchParams.get('ott');
  if (token === null) return { token: null, cleanedUrl: href };
  url.searchParams.delete('ott');
  return {
    token: token.trim() === '' ? null : token,
    cleanedUrl: url.href
  };
};

export const hasStoredAuthCookie = (
  storage: SafeStorage,
  prefix: string = STORAGE_PREFIX
): boolean => {
  const raw = storage.getItem(`${prefix}_cookie`);
  if (!raw) return false;
  try {
    const parsed = JSON.parse(raw) as Record<
      string,
      { value?: unknown; expires?: string | null }
    >;
    if (typeof parsed !== 'object' || parsed === null) return false;
    const now = Date.now();
    return Object.entries(parsed).some(([name, entry]) => {
      if (
        !name.includes('session_token') ||
        typeof entry !== 'object' ||
        entry === null ||
        typeof entry.value !== 'string' ||
        entry.value.trim() === ''
      ) {
        return false;
      }
      if (entry.expires === undefined || entry.expires === null) return true;
      const expiresAt = Date.parse(entry.expires);
      return !Number.isNaN(expiresAt) && expiresAt >= now;
    });
  } catch {
    return false;
  }
};

const parseUserObject = (raw: unknown): SyncUser | null => {
  if (typeof raw !== 'object' || raw === null) return null;
  const record = raw as Record<string, unknown>;
  const userId =
    typeof record.userId === 'string' && record.userId !== ''
      ? record.userId
      : typeof record.id === 'string' && record.id !== ''
        ? record.id
        : undefined;
  if (userId === undefined || typeof record.email !== 'string') return null;
  const name =
    typeof record.name === 'string' && record.name !== '' ? record.name : null;
  return {
    userId,
    email: record.email,
    name
  };
};

export const readStoredAccountHint = (
  storage: SafeStorage,
  prefix: string = STORAGE_PREFIX
): SyncUser | null => {
  const rawHint = storage.getItem(`${prefix}${ACCOUNT_HINT_SUFFIX}`);
  if (rawHint !== null) {
    try {
      const parsed = parseUserObject(JSON.parse(rawHint));
      if (parsed !== null) return parsed;
    } catch {
      // Fall through to Better Auth session_data cache.
    }
  }
  const rawSession = storage.getItem(`${prefix}_session_data`);
  if (rawSession === null) return null;
  try {
    const parsed = JSON.parse(rawSession) as {
      readonly user?: unknown;
      readonly data?: { readonly user?: unknown };
    };
    return (
      parseUserObject(parsed?.user) ??
      parseUserObject(parsed?.data?.user) ??
      null
    );
  } catch {
    return null;
  }
};

export const writeStoredAccountHint = (
  storage: SafeStorage,
  user: SyncUser,
  prefix: string = STORAGE_PREFIX
): void => {
  storage.setItem(
    `${prefix}${ACCOUNT_HINT_SUFFIX}`,
    JSON.stringify({
      userId: user.userId,
      email: user.email,
      name: user.name
    })
  );
};

export const clearStoredAuthHintAndSessionData = (
  storage: SafeStorage,
  prefix: string = STORAGE_PREFIX
): void => {
  storage.removeItem(`${prefix}_session_data`);
  storage.removeItem(`${prefix}${ACCOUNT_HINT_SUFFIX}`);
};

export const clearStoredAuthCache = (
  storage: SafeStorage,
  prefix: string = STORAGE_PREFIX
): void => {
  storage.removeItem(`${prefix}_cookie`);
  clearStoredAuthHintAndSessionData(storage, prefix);
};

export interface OttRedemptionClient {
  readonly verifyOneTimeToken: (
    token: string,
    signal?: AbortSignal
  ) => Promise<{ readonly sessionToken: string | null }>;
  readonly hydrateSession: (
    sessionToken: string,
    signal?: AbortSignal
  ) => Promise<void>;
  readonly updateSession: () => void;
}

export const createOttRedeemer = (client: OttRedemptionClient) => {
  let inflight: Promise<boolean> | undefined;
  const redeemed = new Set<string>();

  return (token: string, signal?: AbortSignal): Promise<boolean> => {
    if (redeemed.has(token)) return Promise.resolve(false);
    if (inflight !== undefined) return inflight;
    redeemed.add(token);
    const run = (async () => {
      const result = await client.verifyOneTimeToken(token, signal);
      if (signal?.aborted || !result.sessionToken) return false;
      await client.hydrateSession(result.sessionToken, signal);
      if (signal?.aborted) return false;
      client.updateSession();
      return true;
    })();
    const tracked = run.finally(() => {
      if (inflight === tracked) inflight = undefined;
    });
    inflight = tracked;
    return tracked;
  };
};

export const createClausewiseAuthClient = (
  convexSiteUrl: string,
  storage: SafeStorage = createSafeStorage()
) =>
  createAuthClient({
    baseURL: convexSiteUrl,
    plugins: [
      convexClient(),
      crossDomainClient({
        storagePrefix: STORAGE_PREFIX,
        storage
      })
    ]
  });

export type ClausewiseAuthClient = ReturnType<
  typeof createClausewiseAuthClient
>;

export const createAuthOttRedeemer = (authClient: ClausewiseAuthClient) =>
  createOttRedeemer({
    verifyOneTimeToken: async (token, signal) => {
      const result = await authClient.crossDomain.oneTimeToken.verify({
        token,
        ...(signal !== undefined ? { fetchOptions: { signal } } : {})
      });
      return { sessionToken: result.data?.session?.token ?? null };
    },
    hydrateSession: async (sessionToken, signal) => {
      await authClient.getSession({
        fetchOptions: {
          headers: {
            Authorization: `Bearer ${sessionToken}`
          },
          ...(signal !== undefined ? { signal } : {})
        }
      });
    },
    updateSession: () => {
      authClient.updateSession();
    }
  });

export { COOKIE_KEY, STORAGE_PREFIX };
