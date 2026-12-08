import {
  convexClient,
  crossDomainClient
} from '@convex-dev/better-auth/client/plugins';
import { createAuthClient } from 'better-auth/svelte';
import { createSafeStorage, type SafeStorage } from './storage';

const STORAGE_PREFIX = 'clausewise';
const COOKIE_KEY = `${STORAGE_PREFIX}_cookie`;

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
    return Object.values(parsed).some(
      (entry) =>
        typeof entry?.value === 'string' &&
        entry.value !== '' &&
        (entry.expires === undefined ||
          entry.expires === null ||
          new Date(entry.expires).getTime() >= now)
    );
  } catch {
    return false;
  }
};

export const clearStoredAuthCache = (
  storage: SafeStorage,
  prefix: string = STORAGE_PREFIX
): void => {
  storage.removeItem(`${prefix}_cookie`);
  storage.removeItem(`${prefix}_session_data`);
};

export interface OttRedemptionClient {
  readonly verifyOneTimeToken: (
    token: string
  ) => Promise<{ readonly sessionToken: string | null }>;
  readonly hydrateSession: (sessionToken: string) => Promise<void>;
  readonly updateSession: () => void;
}

export const createOttRedeemer = (client: OttRedemptionClient) => {
  let inflight: Promise<boolean> | undefined;
  const redeemed = new Set<string>();

  return (token: string): Promise<boolean> => {
    if (redeemed.has(token)) return Promise.resolve(false);
    if (inflight !== undefined) return inflight;
    redeemed.add(token);
    const run = (async () => {
      const result = await client.verifyOneTimeToken(token);
      if (!result.sessionToken) return false;
      await client.hydrateSession(result.sessionToken);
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
    verifyOneTimeToken: async (token) => {
      const result = await authClient.crossDomain.oneTimeToken.verify({
        token
      });
      return { sessionToken: result.data?.session?.token ?? null };
    },
    hydrateSession: async (sessionToken) => {
      await authClient.getSession({
        fetchOptions: {
          headers: {
            Authorization: `Bearer ${sessionToken}`
          }
        }
      });
    },
    updateSession: () => {
      authClient.updateSession();
    }
  });

export { COOKIE_KEY, STORAGE_PREFIX };
