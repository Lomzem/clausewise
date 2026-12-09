import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, test } from 'bun:test';
import type { Doc } from '#lib/document.js';
import { AccountService } from './account-service';
import {
  buildCallbackUrl,
  clearStoredAuthCache,
  createClausewiseAuthClient,
  createOttRedeemer,
  extractOneTimeToken,
  hasStoredAuthCookie,
  parseCloudConfig,
  readStoredAccountHint,
  writeStoredAccountHint,
  type ClausewiseAuthClient
} from './auth';
import {
  canonicalizeDoc,
  decodeDocEnvelope,
  DocSizeLimitError,
  encodeDocEnvelope,
  MAX_UNCOMPRESSED_DOC_BYTES
} from './envelope';
import { createSafeStorage, getOrCreateDeviceId } from './storage';
import { AccountNotAllowedError } from './types';

const makeDoc = (title = 'Sample', sectionTitle?: string): Doc => ({
  title,
  origin: { kind: 'link', url: 'https://example.com/article' },
  sections: [
    { title: sectionTitle, paragraphs: ['First paragraph.', 'Second.'] }
  ]
});

describe('doc envelope serialization and hashing', () => {
  test('produces deterministic hash and gzip bytes with mtime: 0 and normalizes optional section titles', async () => {
    const a: Doc = {
      title: 'Title',
      origin: { kind: 'text' },
      sections: [{ title: undefined, paragraphs: ['Alpha.'] }]
    };
    const b: Doc = {
      title: 'Title',
      origin: { kind: 'text' },
      sections: [
        { paragraphs: ['Alpha.'] } as unknown as Doc['sections'][number]
      ]
    };

    expect(canonicalizeDoc(a)).toBe(canonicalizeDoc(b));
    const encodedA = await encodeDocEnvelope(a);
    const encodedB = await encodeDocEnvelope(b);
    expect(encodedA.hash).toBe(encodedB.hash);
    expect(encodedA.hash).toMatch(/^[0-9a-f]{64}$/);
    expect(encodedA.gzipped).toEqual(encodedB.gzipped);

    const decoded = await decodeDocEnvelope(encodedA.gzipped, encodedA.hash);
    expect(decoded).toEqual(a);
  });

  test('rejects tampered bytes or mismatched expected hash', async () => {
    const encoded = await encodeDocEnvelope(makeDoc('Clean', 'Chapter 1'));
    await expect(
      decodeDocEnvelope(encoded.gzipped, '0'.repeat(64))
    ).rejects.toThrow('hash mismatch');
  });
});

describe('safeStorage resilience', () => {
  test('falls back to in-memory storage when browser localStorage throws SecurityError', () => {
    const throwingStorage = {
      getItem: () => {
        throw new DOMException('Blocked', 'SecurityError');
      },
      setItem: () => {
        throw new DOMException('Blocked', 'SecurityError');
      },
      removeItem: () => {
        throw new DOMException('Blocked', 'SecurityError');
      }
    } as unknown as Storage;

    const safe = createSafeStorage(() => throwingStorage);
    expect(safe.getItem('missing')).toBeNull();
    safe.setItem('k', 'v');
    expect(safe.getItem('k')).toBe('v');
    safe.removeItem('k');
    expect(safe.getItem('k')).toBeNull();

    const firstId = getOrCreateDeviceId(safe);
    expect(firstId).toBe(getOrCreateDeviceId(safe));
  });

  test('does not revive keys deleted externally in backing storage and isolates fallback writes/removals', () => {
    const backingMap = new Map<string, string>();
    let failSet = false;
    let failRemove = false;
    const backing = {
      getItem: (key: string) => backingMap.get(key) ?? null,
      setItem: (key: string, value: string) => {
        if (failSet) throw new DOMException('Quota', 'QuotaExceededError');
        backingMap.set(key, value);
      },
      removeItem: (key: string) => {
        if (failRemove) throw new DOMException('Blocked', 'SecurityError');
        backingMap.delete(key);
      }
    } as unknown as Storage;

    const safe = createSafeStorage(() => backing);
    safe.setItem('auth_cookie', 'session-1');
    expect(safe.getItem('auth_cookie')).toBe('session-1');

    // Simulate another tab signing out and removing the key from localStorage.
    backingMap.delete('auth_cookie');
    expect(safe.getItem('auth_cookie')).toBeNull();

    // Failed setItem is served from pending fallback until backing write succeeds.
    failSet = true;
    safe.setItem('auth_cookie', 'session-2');
    expect(safe.getItem('auth_cookie')).toBe('session-2');
    expect(backingMap.has('auth_cookie')).toBe(false);

    failSet = false;
    safe.setItem('auth_cookie', 'session-3');
    expect(backingMap.get('auth_cookie')).toBe('session-3');
    backingMap.delete('auth_cookie');
    expect(safe.getItem('auth_cookie')).toBeNull();

    // Failed removeItem shadows the stale backing value until backing removal succeeds.
    backingMap.set('auth_cookie', 'stale-session');
    failRemove = true;
    safe.removeItem('auth_cookie');
    expect(safe.getItem('auth_cookie')).toBeNull();
    expect(backingMap.get('auth_cookie')).toBe('stale-session');

    failRemove = false;
    safe.removeItem('auth_cookie');
    expect(backingMap.has('auth_cookie')).toBe(false);
    expect(safe.getItem('auth_cookie')).toBeNull();
  });
});

describe('auth URL helpers and ?ott= redemption serialization', () => {
  test('extractOneTimeToken removes ott while preserving other query params and hash', () => {
    const result = extractOneTimeToken(
      'https://clausewise.lomzem.dev/?foo=1&ott=secret-token-123&bar=2#text=hello'
    );
    expect(result.token).toBe('secret-token-123');
    expect(result.cleanedUrl).toBe(
      'https://clausewise.lomzem.dev/?foo=1&bar=2#text=hello'
    );

    const none = extractOneTimeToken('https://clausewise.lomzem.dev/');
    expect(none.token).toBeNull();
    expect(none.cleanedUrl).toBe('https://clausewise.lomzem.dev/');
  });

  test('buildCallbackUrl constructs explicit absolute callback URL for root and subpath', () => {
    expect(buildCallbackUrl('https://clausewise.lomzem.dev', '/')).toBe(
      'https://clausewise.lomzem.dev/'
    );
    expect(buildCallbackUrl('http://localhost:5173', '')).toBe(
      'http://localhost:5173/'
    );
    expect(buildCallbackUrl('https://lomzem.github.io', '/clausewise')).toBe(
      'https://lomzem.github.io/clausewise/'
    );
  });

  test('hasStoredAuthCookie detects only non-expired stored auth cookies', () => {
    const storage = createSafeStorage(() => undefined);
    expect(hasStoredAuthCookie(storage)).toBe(false);

    storage.setItem(
      'clausewise_cookie',
      JSON.stringify({
        'better-auth.session_token': {
          value: 'abc',
          expires: new Date(Date.now() - 60_000).toISOString()
        }
      })
    );
    expect(hasStoredAuthCookie(storage)).toBe(false);

    storage.setItem(
      'clausewise_cookie',
      JSON.stringify({
        'better-auth.state': {
          value: 'oauth-state-only',
          expires: new Date(Date.now() + 60_000).toISOString()
        }
      })
    );
    expect(hasStoredAuthCookie(storage)).toBe(false);

    storage.setItem(
      'clausewise_cookie',
      JSON.stringify({
        'better-auth.session_token': {
          value: 'abc',
          expires: new Date(Date.now() + 60_000).toISOString()
        }
      })
    );
    expect(hasStoredAuthCookie(storage)).toBe(true);

    writeStoredAccountHint(storage, {
      userId: 'u-1',
      email: 'ada@example.com',
      name: 'Ada'
    });
    expect(readStoredAccountHint(storage)).toEqual({
      userId: 'u-1',
      email: 'ada@example.com',
      name: 'Ada'
    });

    clearStoredAuthCache(storage);
    expect(hasStoredAuthCookie(storage)).toBe(false);
    expect(readStoredAccountHint(storage)).toBeNull();

    storage.setItem(
      'clausewise_session_data',
      JSON.stringify({
        user: { id: 'u-2', email: 'grace@example.com', name: 'Grace' }
      })
    );
    expect(readStoredAccountHint(storage)).toEqual({
      userId: 'u-2',
      email: 'grace@example.com',
      name: 'Grace'
    });
  });

  test('createOttRedeemer serializes concurrent redemptions and never double-redeems a token', async () => {
    let verifyCalls = 0;
    const hydratedWith: string[] = [];
    let updated = 0;
    let releaseVerify: (() => void) | undefined;

    const redeem = createOttRedeemer({
      verifyOneTimeToken: async (token) => {
        verifyCalls += 1;
        await new Promise<void>((resolve) => {
          releaseVerify = resolve;
        });
        return { sessionToken: `session:${token}` };
      },
      hydrateSession: async (sessionToken) => {
        hydratedWith.push(sessionToken);
      },
      updateSession: () => {
        updated += 1;
      }
    });

    const first = redeem('ott-1');
    const second = redeem('ott-1');
    const concurrentOther = redeem('ott-2');
    releaseVerify?.();
    const [r1, r2, r3] = await Promise.all([first, second, concurrentOther]);

    expect(r1).toBe(true);
    expect(r2).toBe(false);
    expect(r3).toBe(true);
    expect(verifyCalls).toBe(1);
    expect(hydratedWith).toEqual(['session:ott-1']);
    expect(updated).toBe(1);

    // Subsequent call with already-redeemed token is a no-op
    expect(await redeem('ott-1')).toBe(false);
    expect(verifyCalls).toBe(1);
  });

  test('anonymous AccountService makes zero network requests and never connects Convex transport', async () => {
    const originalFetch = globalThis.fetch;
    let fetchCalls = 0;
    let transportConnects = 0;
    globalThis.fetch = (async () => {
      fetchCalls += 1;
      throw new Error('Anonymous startup must not call fetch');
    }) as unknown as typeof fetch;

    try {
      const config = parseCloudConfig(
        'https://successful-peacock-805.convex.cloud',
        'https://successful-peacock-805.convex.site'
      );
      const storage = createSafeStorage(() => undefined);
      const service = new AccountService(config, {
        storage,
        locationHref: () => 'https://clausewise.lomzem.dev/',
        locationOrigin: () => 'https://clausewise.lomzem.dev',
        connectTransport: async () => {
          transportConnects += 1;
          throw new Error('Must not connect Convex while signed out');
        }
      });
      expect(service.configured).toBe(true);
      await service.init({ onLibraryChanged: () => {} });
      expect(service.snapshot.status).toBe('signed-out');
      expect(service.snapshot.user).toBeNull();
      expect(fetchCalls).toBe(0);
      expect(transportConnects).toBe(0);
      await service.destroy();
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  test('AccountService strips ?ott= before hydration, connects transport on session, and closes transport on sign-out', async () => {
    const replacedUrls: string[] = [];
    let verifiedToken: string | undefined;
    let bearerHeader: string | undefined;
    let transportClosed = false;
    let signOutCalled = false;

    const fakeAuth = {
      crossDomain: {
        oneTimeToken: {
          verify: async ({ token }: { token: string }) => {
            verifiedToken = token;
            return { data: { session: { token: 'sess-tok-1' } } };
          }
        }
      },
      getSession: async (opts?: {
        fetchOptions?: { headers?: Record<string, string> };
      }) => {
        if (opts?.fetchOptions?.headers?.Authorization) {
          bearerHeader = opts.fetchOptions.headers.Authorization;
        }
        return {
          data: {
            user: {
              id: 'u1',
              email: 'reader@example.com',
              name: 'Reader'
            }
          }
        };
      },
      updateSession: () => {},
      convex: {
        token: async () => ({ data: { token: 'convex-jwt-1' } })
      },
      signOut: async () => {
        signOutCalled = true;
      },
      signIn: { social: async () => ({}) }
    } as unknown as ClausewiseAuthClient;

    const storage = createSafeStorage(() => undefined);
    const service = new AccountService(
      parseCloudConfig(
        'https://successful-peacock-805.convex.cloud',
        'https://successful-peacock-805.convex.site'
      ),
      {
        storage,
        locationHref: () => 'https://clausewise.lomzem.dev/?ott=one-time-99',
        locationOrigin: () => 'https://clausewise.lomzem.dev',
        replaceUrl: (url) => replacedUrls.push(url),
        createAuthClient: () => fakeAuth,
        store: {
          readLocalSnapshot: async () => ({
            entries: [],
            docs: new Map(),
            places: new Map(),
            aliases: new Map()
          }),
          readSyncState: async () => ({ meta: new Map(), outbox: [] }),
          writeSyncRecords: async () => true,
          ackOutbox: async () => true,
          applyCloudChanges: async () => ({
            status: 'applied',
            changed: false
          })
        },
        connectTransport: async () => ({
          viewer: {
            userId: 'u1',
            email: 'reader@example.com',
            name: 'Reader'
          },
          transport: {
            fetchSnapshot: async () => ({
              entries: [],
              places: [],
              aliases: [],
              readyDocs: []
            }),
            subscribeSnapshot: () => () => {},
            prepareUpload: async () => ({ status: 'present', r2Key: 'k' }),
            uploadBlob: async () => {},
            finishUpload: async () => ({ status: 'ready', r2Key: 'k' }),
            getDownloadUrl: async () => ({
              url: 'https://r2.test/x',
              jsonBytes: 1,
              gzipBytes: 1
            }),
            downloadBlob: async () => new Uint8Array(),
            upsertEntry: async () => {
              throw new Error('unused');
            },
            removeEntries: async () => [],
            restoreEntries: async () => [],
            upsertPlace: async () => {
              throw new Error('unused');
            },
            upsertAlias: async () => {
              throw new Error('unused');
            },
            close: async () => {
              transportClosed = true;
            }
          }
        })
      }
    );

    await service.init({ onLibraryChanged: () => {} });
    expect(replacedUrls).toEqual(['https://clausewise.lomzem.dev/']);
    expect(verifiedToken).toBe('one-time-99');
    expect(bearerHeader).toBe('Bearer sess-tok-1');
    expect(service.snapshot.status).toBe('signed-in');
    expect(service.snapshot.user?.email).toBe('reader@example.com');

    await service.signOut();
    expect(transportClosed).toBe(true);
    expect(signOutCalled).toBe(true);
    expect(service.snapshot.status).toBe('signed-out');
    expect(service.snapshot.user).toBeNull();
  });

  test('cloud size limit does not reject prepareKeep or block local saves while signed in', async () => {
    const fakeAuth = {
      crossDomain: {
        oneTimeToken: {
          verify: async () => ({ data: { session: { token: 'sess-tok-2' } } })
        }
      },
      getSession: async () => ({
        data: {
          user: { id: 'u1', email: 'reader@example.com', name: 'Reader' }
        }
      }),
      updateSession: () => {},
      convex: {
        token: async () => ({ data: { token: 'convex-jwt-2' } })
      },
      signOut: async () => {},
      signIn: { social: async () => ({}) }
    } as unknown as ClausewiseAuthClient;

    const storage = createSafeStorage(() => undefined);
    storage.setItem(
      'clausewise_cookie',
      JSON.stringify({
        'better-auth.session_token': {
          value: 'tok',
          expires: new Date(Date.now() + 60_000).toISOString()
        }
      })
    );

    const service = new AccountService(
      parseCloudConfig(
        'https://successful-peacock-805.convex.cloud',
        'https://successful-peacock-805.convex.site'
      ),
      {
        storage,
        locationHref: () => 'https://clausewise.lomzem.dev/',
        locationOrigin: () => 'https://clausewise.lomzem.dev',
        createAuthClient: () => fakeAuth,
        store: {
          readLocalSnapshot: async () => ({
            entries: [],
            docs: new Map(),
            places: new Map(),
            aliases: new Map()
          }),
          readSyncState: async () => ({ meta: new Map(), outbox: [] }),
          writeSyncRecords: async () => true,
          ackOutbox: async () => true,
          applyCloudChanges: async () => ({
            status: 'applied',
            changed: false
          })
        },
        connectTransport: async () => ({
          viewer: {
            userId: 'u1',
            email: 'reader@example.com',
            name: 'Reader'
          },
          transport: {
            fetchSnapshot: async () => ({
              entries: [],
              places: [],
              aliases: [],
              readyDocs: []
            }),
            subscribeSnapshot: () => () => {},
            prepareUpload: async () => ({ status: 'present', r2Key: 'k' }),
            uploadBlob: async () => {},
            finishUpload: async () => ({ status: 'ready', r2Key: 'k' }),
            getDownloadUrl: async () => ({
              url: 'https://r2.test/x',
              jsonBytes: 1,
              gzipBytes: 1
            }),
            downloadBlob: async () => new Uint8Array(),
            upsertEntry: async () => {
              throw new Error('unused');
            },
            removeEntries: async () => [],
            restoreEntries: async () => [],
            upsertPlace: async () => {
              throw new Error('unused');
            },
            upsertAlias: async () => {
              throw new Error('unused');
            },
            close: async () => {}
          }
        })
      }
    );

    await service.init({ onLibraryChanged: () => {} });
    expect(service.snapshot.status).toBe('signed-in');

    const oversizedDoc: Doc = {
      title: 'Huge Book',
      origin: { kind: 'text' },
      sections: [
        {
          title: undefined,
          paragraphs: ['x'.repeat(MAX_UNCOMPRESSED_DOC_BYTES + 1024)]
        }
      ]
    };

    await expect(encodeDocEnvelope(oversizedDoc)).rejects.toBeInstanceOf(
      DocSizeLimitError
    );

    const key = 'text:oversized-1' as import('#lib/library/key.js').DocKey;
    const syncWrite = await service.prepareKeep(key, key, oversizedDoc, 100);
    expect(syncWrite).toBeUndefined();
    expect(service.snapshot.error).toBeDefined();

    // Local save still succeeds without syncWrite
    const smallSyncWrite = await service.prepareKeep(
      'text:small-1' as import('#lib/library/key.js').DocKey,
      'text:small-1' as import('#lib/library/key.js').DocKey,
      makeDoc('Small'),
      200
    );
    expect(smallSyncWrite).toBeDefined();

    await service.destroy();
  });

  test('stored auth cookie and hint initialize AccountService synchronously as signed-in, stay signed-in offline, and sign out only on definitive unauth', async () => {
    const config = parseCloudConfig(
      'https://successful-peacock-805.convex.cloud',
      'https://successful-peacock-805.convex.site'
    );
    const makeStore = () => ({
      readLocalSnapshot: async () => ({
        entries: [],
        docs: new Map(),
        places: new Map(),
        aliases: new Map()
      }),
      readSyncState: async () => ({ meta: new Map(), outbox: [] }),
      writeSyncRecords: async () => true,
      ackOutbox: async () => true,
      applyCloudChanges: async () => ({
        status: 'applied' as const,
        changed: false
      })
    });
    const makeTransport = () => ({
      viewer: {
        userId: 'u-1',
        email: 'ada@example.com',
        name: 'Ada'
      },
      transport: {
        fetchSnapshot: async () => ({
          entries: [],
          places: [],
          aliases: [],
          readyDocs: []
        }),
        subscribeSnapshot: () => () => {},
        prepareUpload: async () => ({ status: 'present' as const, r2Key: 'k' }),
        uploadBlob: async () => {},
        finishUpload: async () => ({ status: 'ready' as const, r2Key: 'k' }),
        getDownloadUrl: async () => ({
          url: 'https://r2.test/x',
          jsonBytes: 1,
          gzipBytes: 1
        }),
        downloadBlob: async () => new Uint8Array(),
        upsertEntry: async () => {
          throw new Error('unused');
        },
        removeEntries: async () => [],
        restoreEntries: async () => [],
        upsertPlace: async () => {
          throw new Error('unused');
        },
        upsertAlias: async () => {
          throw new Error('unused');
        },
        close: async () => {}
      }
    });

    // 1. ?ott= starts synchronously in loading state (never signed-out)
    const ottService = new AccountService(config, {
      storage: createSafeStorage(() => undefined),
      locationHref: () => 'https://clausewise.lomzem.dev/?ott=abc',
      locationOrigin: () => 'https://clausewise.lomzem.dev'
    });
    expect(ottService.snapshot.status).toBe('loading');
    expect(ottService.snapshot.syncStatus).toBe('connecting');

    // 2. Stored cookie + hint starts synchronously signed-in and stays signed-in offline
    const storage = createSafeStorage(() => undefined);
    storage.setItem(
      'clausewise_cookie',
      JSON.stringify({
        'better-auth.session_token': {
          value: 'tok-offline',
          expires: new Date(Date.now() + 60_000).toISOString()
        }
      })
    );
    writeStoredAccountHint(storage, {
      userId: 'u-1',
      email: 'ada@example.com',
      name: 'Ada'
    });

    let mode: 'network-error' | 'online' | 'unauth' = 'network-error';
    const fakeAuth = {
      crossDomain: {
        oneTimeToken: { verify: async () => ({ data: null }) }
      },
      getSession: async () => {
        if (mode === 'network-error') {
          throw new TypeError('Failed to fetch');
        }
        if (mode === 'unauth') {
          return { data: null, error: null };
        }
        return {
          data: {
            user: { id: 'u-1', email: 'ada@example.com', name: 'Ada' }
          }
        };
      },
      updateSession: () => {},
      convex: {
        token: async () => ({ data: { token: 'jwt-1' } })
      },
      signOut: async () => {},
      signIn: { social: async () => ({}) }
    } as unknown as ClausewiseAuthClient;

    const observedStatuses: string[] = [];
    const service = new AccountService(config, {
      storage,
      locationHref: () => 'https://clausewise.lomzem.dev/',
      locationOrigin: () => 'https://clausewise.lomzem.dev',
      createAuthClient: () => fakeAuth,
      store: makeStore(),
      connectTransport: async () => makeTransport()
    });
    service.subscribe((snap) => observedStatuses.push(snap.status));

    // Synchronously signed-in before init() even runs
    expect(service.snapshot.status).toBe('signed-in');
    expect(service.snapshot.syncStatus).toBe('connecting');
    expect(service.snapshot.user).toEqual({
      userId: 'u-1',
      email: 'ada@example.com',
      name: 'Ada'
    });

    await service.init({ onLibraryChanged: () => {} });
    expect(observedStatuses.includes('signed-out')).toBe(false);
    expect(service.snapshot.status).toBe('signed-in');
    expect(service.snapshot.syncStatus).toBe('offline');
    expect(hasStoredAuthCookie(storage)).toBe(true);

    // retrySync reconnects and reaches synced
    mode = 'online';
    await service.retrySync();
    expect(service.snapshot.status).toBe('signed-in');
    expect(service.snapshot.syncStatus).toBe('synced');

    // Definitive unauthenticated response clears cache and transitions to signed-out
    mode = 'unauth';
    await service.init({ onLibraryChanged: () => {} });
    expect(service.snapshot.status).toBe('signed-out');
    expect(service.snapshot.syncStatus).toBe('idle');
    expect(service.snapshot.user).toBeNull();
    expect(hasStoredAuthCookie(storage)).toBe(false);
    expect(readStoredAccountHint(storage)).toBeNull();

    await service.destroy();
  });

  test('delayed getSession after signOut aborts signal, cannot restore cookies, and allows subsequent signIn', async () => {
    const config = parseCloudConfig(
      'https://successful-peacock-805.convex.cloud',
      'https://successful-peacock-805.convex.site'
    );
    const storage = createSafeStorage(() => undefined);
    const liveCookie = JSON.stringify({
      'better-auth.session_token': {
        value: 'live-session-tok',
        expires: new Date(Date.now() + 60_000).toISOString()
      }
    });
    storage.setItem('clausewise_cookie', liveCookie);
    writeStoredAccountHint(storage, {
      userId: 'u-1',
      email: 'ada@example.com',
      name: 'Ada'
    });

    let getSessionSignal: AbortSignal | undefined;
    let releaseGetSession: (() => void) | undefined;
    let getSessionStarted: (() => void) | undefined;
    const waitGetSessionStarted = new Promise<void>((resolve) => {
      getSessionStarted = resolve;
    });
    let signInCalls = 0;

    const service = new AccountService(config, {
      storage,
      locationHref: () => 'https://clausewise.lomzem.dev/',
      locationOrigin: () => 'https://clausewise.lomzem.dev',
      createAuthClient: (_siteUrl, clientStorage) =>
        ({
          crossDomain: {
            oneTimeToken: { verify: async () => ({ data: null }) }
          },
          getSession: async (opts?: {
            fetchOptions?: { signal?: AbortSignal };
          }) => {
            getSessionSignal = opts?.fetchOptions?.signal;
            getSessionStarted?.();
            // Intentionally ignore AbortSignal to prove epoch-gated storage blocks stale writes too
            await new Promise<void>((resolve) => {
              releaseGetSession = resolve;
            });
            clientStorage.setItem('clausewise_cookie', liveCookie);
            clientStorage.setItem(
              'clausewise_session_data',
              JSON.stringify({
                user: { id: 'u-1', email: 'ada@example.com', name: 'Ada' }
              })
            );
            return {
              data: {
                user: { id: 'u-1', email: 'ada@example.com', name: 'Ada' }
              }
            };
          },
          updateSession: () => {},
          convex: { token: async () => ({ data: { token: 'jwt' } }) },
          signOut: async () => {
            clientStorage.setItem('clausewise_cookie', '{}');
          },
          signIn: {
            social: async () => {
              signInCalls += 1;
              clientStorage.setItem(
                'clausewise_cookie',
                JSON.stringify({ 'better-auth.state': { value: 'oauth-1' } })
              );
              return {};
            }
          }
        }) as unknown as ClausewiseAuthClient
    });

    const initPromise = service.init({ onLibraryChanged: () => {} });
    await waitGetSessionStarted;
    expect(getSessionSignal).toBeDefined();
    expect(getSessionSignal?.aborted).toBe(false);

    await service.signOut();
    expect(getSessionSignal?.aborted).toBe(true);
    expect(service.snapshot.status).toBe('signed-out');
    expect(hasStoredAuthCookie(storage)).toBe(false);

    // Delayed getSession resolves after signOut and tries to write cookies back
    releaseGetSession?.();
    await initPromise;

    expect(service.snapshot.status).toBe('signed-out');
    expect(hasStoredAuthCookie(storage)).toBe(false);
    expect(storage.getItem('clausewise_session_data')).toBeNull();
    expect(readStoredAccountHint(storage)).toBeNull();

    // A fresh AccountService reading the same storage stays signed out
    const reloaded = new AccountService(config, {
      storage,
      locationHref: () => 'https://clausewise.lomzem.dev/',
      locationOrigin: () => 'https://clausewise.lomzem.dev'
    });
    expect(reloaded.snapshot.status).toBe('signed-out');

    // Signing back in after signOut uses a fresh epoch and can write OAuth state
    await service.signIn('google', '/');
    expect(signInCalls).toBe(1);
    expect(storage.getItem('clausewise_cookie')).toContain('better-auth.state');

    await service.destroy();
    await reloaded.destroy();
  });

  test('signOut sends Better-Auth-Cookie via real auth client even before init and clears cache afterward', async () => {
    const config = parseCloudConfig(
      'https://successful-peacock-805.convex.cloud',
      'https://successful-peacock-805.convex.site'
    );
    const storage = createSafeStorage(() => undefined);
    storage.setItem(
      'clausewise_cookie',
      JSON.stringify({
        'better-auth.session_token': {
          value: 'revoke-me-token',
          expires: new Date(Date.now() + 60_000).toISOString()
        }
      })
    );
    writeStoredAccountHint(storage, {
      userId: 'u-1',
      email: 'ada@example.com',
      name: 'Ada'
    });

    const originalFetch = globalThis.fetch;
    const signOutRequests: { url: string; cookieHeader: string | null }[] = [];
    globalThis.fetch = (async (
      input: RequestInfo | URL,
      init?: RequestInit
    ) => {
      const url =
        typeof input === 'string'
          ? input
          : input instanceof URL
            ? input.href
            : input.url;
      const headers = new Headers(
        init?.headers ?? (input instanceof Request ? input.headers : undefined)
      );
      if (url.includes('/sign-out')) {
        signOutRequests.push({
          url,
          cookieHeader: headers.get('Better-Auth-Cookie')
        });
      }
      return new Response(JSON.stringify({ success: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      });
    }) as unknown as typeof fetch;

    try {
      const service = new AccountService(config, {
        storage,
        locationHref: () => 'https://clausewise.lomzem.dev/',
        locationOrigin: () => 'https://clausewise.lomzem.dev',
        createAuthClient: (siteUrl, clientStorage) =>
          createClausewiseAuthClient(siteUrl, clientStorage)
      });

      // Optimistically signed-in, and signOut is called BEFORE init() ever runs
      expect(service.snapshot.status).toBe('signed-in');
      await service.signOut();

      expect(signOutRequests).toHaveLength(1);
      expect(signOutRequests[0]?.cookieHeader).toContain('revoke-me-token');
      expect(service.snapshot.status).toBe('signed-out');
      expect(hasStoredAuthCookie(storage)).toBe(false);
      expect(readStoredAccountHint(storage)).toBeNull();
      expect(storage.getItem('clausewise_cookie')).toBeNull();
      expect(storage.getItem('clausewise_session_data')).toBeNull();

      // Signing out again when already signed out sends zero requests
      await service.signOut();
      expect(signOutRequests).toHaveLength(1);

      await service.destroy();
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  test('init re-entry and definitive unauth stop prior SyncSession cleanly', async () => {
    const config = parseCloudConfig(
      'https://successful-peacock-805.convex.cloud',
      'https://successful-peacock-805.convex.site'
    );
    const storage = createSafeStorage(() => undefined);
    storage.setItem(
      'clausewise_cookie',
      JSON.stringify({
        'better-auth.session_token': {
          value: 'tok-reenter',
          expires: new Date(Date.now() + 60_000).toISOString()
        }
      })
    );

    let authed = true;
    const closedTransports: number[] = [];
    const unsubscribedTransports: number[] = [];
    let transportSeq = 0;

    const fakeAuth = {
      crossDomain: { oneTimeToken: { verify: async () => ({ data: null }) } },
      getSession: async () =>
        authed
          ? {
              data: {
                user: { id: 'u-1', email: 'ada@example.com', name: 'Ada' }
              }
            }
          : { data: null, error: null },
      updateSession: () => {},
      convex: { token: async () => ({ data: { token: 'jwt' } }) },
      signOut: async () => {},
      signIn: { social: async () => ({}) }
    } as unknown as ClausewiseAuthClient;

    const service = new AccountService(config, {
      storage,
      locationHref: () => 'https://clausewise.lomzem.dev/',
      locationOrigin: () => 'https://clausewise.lomzem.dev',
      createAuthClient: () => fakeAuth,
      store: {
        readLocalSnapshot: async () => ({
          entries: [],
          docs: new Map(),
          places: new Map(),
          aliases: new Map()
        }),
        readSyncState: async () => ({ meta: new Map(), outbox: [] }),
        writeSyncRecords: async () => true,
        ackOutbox: async () => true,
        applyCloudChanges: async () => ({
          status: 'applied',
          changed: false
        })
      },
      connectTransport: async () => {
        const id = ++transportSeq;
        return {
          viewer: { userId: 'u-1', email: 'ada@example.com', name: 'Ada' },
          transport: {
            fetchSnapshot: async () => ({
              entries: [],
              places: [],
              aliases: [],
              readyDocs: []
            }),
            subscribeSnapshot: () => () => {
              unsubscribedTransports.push(id);
            },
            prepareUpload: async () => ({ status: 'present', r2Key: 'k' }),
            uploadBlob: async () => {},
            finishUpload: async () => ({ status: 'ready', r2Key: 'k' }),
            getDownloadUrl: async () => ({
              url: 'https://r2.test/x',
              jsonBytes: 1,
              gzipBytes: 1
            }),
            downloadBlob: async () => new Uint8Array(),
            upsertEntry: async () => {
              throw new Error('unused');
            },
            removeEntries: async () => [],
            restoreEntries: async () => [],
            upsertPlace: async () => {
              throw new Error('unused');
            },
            upsertAlias: async () => {
              throw new Error('unused');
            },
            close: async () => {
              closedTransports.push(id);
            }
          }
        };
      }
    });

    await service.init({ onLibraryChanged: () => {} });
    expect(transportSeq).toBe(1);
    expect(closedTransports).toEqual([]);

    // Re-entering init stops session #1 before starting session #2
    await service.init({ onLibraryChanged: () => {} });
    expect(transportSeq).toBe(2);
    expect(closedTransports).toEqual([1]);
    expect(unsubscribedTransports).toEqual([1]);

    // Definitive unauth stops session #2 cleanly
    authed = false;
    await service.init({ onLibraryChanged: () => {} });
    expect(service.snapshot.status).toBe('signed-out');
    expect(closedTransports).toEqual([1, 2]);
    expect(unsubscribedTransports).toEqual([1, 2]);

    await service.destroy();
  });

  test('DocSizeLimitError warning persists across synced status and offline/online handlers update syncStatus', async () => {
    const config = parseCloudConfig(
      'https://successful-peacock-805.convex.cloud',
      'https://successful-peacock-805.convex.site'
    );
    const storage = createSafeStorage(() => undefined);
    storage.setItem(
      'clausewise_cookie',
      JSON.stringify({
        'better-auth.session_token': {
          value: 'tok-size',
          expires: new Date(Date.now() + 60_000).toISOString()
        }
      })
    );

    const fakeAuth = {
      crossDomain: { oneTimeToken: { verify: async () => ({ data: null }) } },
      getSession: async () => ({
        data: {
          user: { id: 'u-1', email: 'ada@example.com', name: 'Ada' }
        }
      }),
      updateSession: () => {},
      convex: { token: async () => ({ data: { token: 'jwt' } }) },
      signOut: async () => {},
      signIn: { social: async () => ({}) }
    } as unknown as ClausewiseAuthClient;

    let emitSnapshotError: ((err: unknown) => void) | undefined;
    let emitSnapshot:
      | ((snap: {
          entries: [];
          places: [];
          aliases: [];
          readyDocs: [];
        }) => void)
      | undefined;

    const service = new AccountService(config, {
      storage,
      locationHref: () => 'https://clausewise.lomzem.dev/',
      locationOrigin: () => 'https://clausewise.lomzem.dev',
      createAuthClient: () => fakeAuth,
      store: {
        readLocalSnapshot: async () => ({
          entries: [],
          docs: new Map(),
          places: new Map(),
          aliases: new Map()
        }),
        readSyncState: async () => ({ meta: new Map(), outbox: [] }),
        writeSyncRecords: async () => true,
        ackOutbox: async () => true,
        applyCloudChanges: async () => ({
          status: 'applied',
          changed: false
        })
      },
      connectTransport: async () => ({
        viewer: { userId: 'u-1', email: 'ada@example.com', name: 'Ada' },
        transport: {
          fetchSnapshot: async () => ({
            entries: [],
            places: [],
            aliases: [],
            readyDocs: []
          }),
          subscribeSnapshot: (onSnap, onErr) => {
            emitSnapshot = onSnap as typeof emitSnapshot;
            emitSnapshotError = onErr;
            return () => {};
          },
          prepareUpload: async () => ({ status: 'present', r2Key: 'k' }),
          uploadBlob: async () => {},
          finishUpload: async () => ({ status: 'ready', r2Key: 'k' }),
          getDownloadUrl: async () => ({
            url: 'https://r2.test/x',
            jsonBytes: 1,
            gzipBytes: 1
          }),
          downloadBlob: async () => new Uint8Array(),
          upsertEntry: async () => {
            throw new Error('unused');
          },
          removeEntries: async () => [],
          restoreEntries: async () => [],
          upsertPlace: async () => {
            throw new Error('unused');
          },
          upsertAlias: async () => {
            throw new Error('unused');
          },
          close: async () => {}
        }
      })
    });

    await service.init({ onLibraryChanged: () => {} });
    expect(service.snapshot.syncStatus).toBe('synced');

    // Transient sync error clears when sync recovers
    emitSnapshotError?.(new Error('network blip'));
    expect(service.snapshot.syncStatus).toBe('error');
    expect(service.snapshot.error).toContain("Couldn't sync right now");

    emitSnapshot?.({ entries: [], places: [], aliases: [], readyDocs: [] });
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(service.snapshot.syncStatus).toBe('synced');
    expect(service.snapshot.error).toBeUndefined();

    // Oversized doc warning persists even after a subsequent 'synced' status update
    const oversizedDoc: Doc = {
      title: 'Huge',
      origin: { kind: 'text' },
      sections: [
        {
          title: undefined,
          paragraphs: ['x'.repeat(MAX_UNCOMPRESSED_DOC_BYTES + 1024)]
        }
      ]
    };
    const key =
      'text:oversized-persist' as import('#lib/library/key.js').DocKey;
    await service.prepareKeep(key, key, oversizedDoc, 100);
    expect(service.snapshot.error).toContain('too large to sync');

    emitSnapshot?.({ entries: [], places: [], aliases: [], readyDocs: [] });
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(service.snapshot.syncStatus).toBe('synced');
    expect(service.snapshot.error).toContain('too large to sync');

    // Going offline updates syncStatus immediately; coming online triggers recovery back to synced
    service.handleOffline();
    expect(service.snapshot.syncStatus).toBe('offline');
    service.handleOnline();
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(service.snapshot.syncStatus).toBe('synced');

    await service.destroy();
  });

  test('app.html inline auth script matches hasStoredAuthCookie and still detects ?ott= when localStorage throws', () => {
    const appHtml = readFileSync(
      fileURLToPath(new URL('../../app.html', import.meta.url)),
      'utf8'
    );
    const match = appHtml.match(/<script>([\s\S]*?)<\/script>/);
    expect(match).not.toBeNull();
    const inlineScript = match![1]!;

    const runInlineScript = (options: {
      readonly cookieValue?: string | null;
      readonly throwStorage?: boolean;
      readonly search?: string;
    }) => {
      const dataset: Record<string, string> = {};
      const storageApi = {
        getItem: (key: string) => {
          if (options.throwStorage) {
            throw new DOMException('Blocked', 'SecurityError');
          }
          if (key === 'clausewise_cookie') return options.cookieValue ?? null;
          return null;
        }
      };
      const fn = new Function(
        'window',
        'document',
        'location',
        'localStorage',
        'sessionStorage',
        'performance',
        'addEventListener',
        'removeEventListener',
        'setTimeout',
        inlineScript
      );
      fn(
        {},
        {
          documentElement: { dataset },
          querySelector: () => null
        },
        { search: options.search ?? '', hash: '' },
        storageApi,
        { getItem: () => null },
        { getEntriesByType: () => [] },
        () => {},
        () => {},
        () => 0
      );
      return dataset.auth;
    };

    const cases: readonly (string | null)[] = [
      null,
      '',
      '{not-json',
      JSON.stringify({}),
      JSON.stringify({
        'better-auth.state': {
          value: 'state-only',
          expires: new Date(Date.now() + 60_000).toISOString()
        }
      }),
      JSON.stringify({
        'better-auth.session_token': {
          value: 'expired',
          expires: new Date(Date.now() - 60_000).toISOString()
        }
      }),
      JSON.stringify({
        'better-auth.session_token': {
          value: '   ',
          expires: new Date(Date.now() + 60_000).toISOString()
        }
      }),
      JSON.stringify({
        'better-auth.session_token': {
          value: 'valid-with-expiry',
          expires: new Date(Date.now() + 60_000).toISOString()
        }
      }),
      JSON.stringify({
        '__Secure-better-auth.session_token': {
          value: 'valid-no-expiry',
          expires: null
        }
      })
    ];

    for (const raw of cases) {
      const mem = createSafeStorage(() => undefined);
      if (raw !== null) mem.setItem('clausewise_cookie', raw);
      const expected = hasStoredAuthCookie(mem) ? 'signed-in' : 'signed-out';
      expect(runInlineScript({ cookieValue: raw })).toBe(expected);
    }

    // SecurityError on localStorage must NOT skip ?ott= detection
    expect(
      runInlineScript({ throwStorage: true, search: '?ott=secret-ott-1' })
    ).toBe('loading');
    expect(runInlineScript({ throwStorage: true, search: '' })).toBe(
      'signed-out'
    );
  });

  test('offline status is never overwritten by flushAfterLocalWrite or retrySync', async () => {
    const config = parseCloudConfig(
      'https://successful-peacock-805.convex.cloud',
      'https://successful-peacock-805.convex.site'
    );
    const storage = createSafeStorage(() => undefined);
    storage.setItem(
      'clausewise_cookie',
      JSON.stringify({
        'better-auth.session_token': {
          value: 'tok-offline-guard',
          expires: new Date(Date.now() + 60_000).toISOString()
        }
      })
    );

    const fakeAuth = {
      crossDomain: { oneTimeToken: { verify: async () => ({ data: null }) } },
      getSession: async () => ({
        data: {
          user: { id: 'u-1', email: 'ada@example.com', name: 'Ada' }
        }
      }),
      updateSession: () => {},
      convex: { token: async () => ({ data: { token: 'jwt' } }) },
      signOut: async () => {},
      signIn: { social: async () => ({}) }
    } as unknown as ClausewiseAuthClient;

    const docKey = 'text:offline-write' as import('#lib/library/key.js').DocKey;
    const localDoc = makeDoc('Offline Draft');
    let outboxOps: import('./types').OutboxOp[] = [];
    let fetchSnapshotCalls = 0;
    let upsertStarted: (() => void) | undefined;
    const waitUpsertStarted = new Promise<void>((resolve) => {
      upsertStarted = resolve;
    });

    const service = new AccountService(config, {
      storage,
      locationHref: () => 'https://clausewise.lomzem.dev/',
      locationOrigin: () => 'https://clausewise.lomzem.dev',
      createAuthClient: () => fakeAuth,
      store: {
        readLocalSnapshot: async () => ({
          entries: [
            {
              key: docKey,
              id: 'entry-offline-1',
              title: 'Offline Draft',
              kind: 'text',
              added: 1,
              opened: 1
            }
          ],
          docs: new Map([[docKey, localDoc]]),
          places: new Map(),
          aliases: new Map()
        }),
        readSyncState: async () => ({ meta: new Map(), outbox: outboxOps }),
        writeSyncRecords: async () => true,
        ackOutbox: async () => true,
        applyCloudChanges: async () => ({
          status: 'applied',
          changed: false
        })
      },
      connectTransport: async () => ({
        viewer: { userId: 'u-1', email: 'ada@example.com', name: 'Ada' },
        transport: {
          fetchSnapshot: async () => {
            fetchSnapshotCalls += 1;
            return {
              entries: [],
              places: [],
              aliases: [],
              readyDocs: []
            };
          },
          subscribeSnapshot: () => () => {},
          prepareUpload: async () => ({ status: 'present', r2Key: 'k' }),
          uploadBlob: async () => {},
          finishUpload: async () => ({ status: 'ready', r2Key: 'k' }),
          getDownloadUrl: async () => ({
            url: 'https://r2.test/x',
            jsonBytes: 1,
            gzipBytes: 1
          }),
          downloadBlob: async () => new Uint8Array(),
          upsertEntry: async () => {
            upsertStarted?.();
            // Intentionally never settles while offline
            return new Promise<never>(() => {});
          },
          removeEntries: async () => [],
          restoreEntries: async () => [],
          upsertPlace: async () => {
            throw new Error('unused');
          },
          upsertAlias: async () => {
            throw new Error('unused');
          },
          close: async () => {}
        }
      })
    });

    await service.init({ onLibraryChanged: () => {} });
    expect(service.snapshot.syncStatus).toBe('synced');
    const fetchesBeforeOffline = fetchSnapshotCalls;

    const statusesAfterOffline: string[] = [];
    service.handleOffline();
    const unsub = service.subscribe((snap) => {
      statusesAfterOffline.push(snap.syncStatus);
    });
    expect(service.snapshot.syncStatus).toBe('offline');

    // Queue a local write and trigger flushAfterLocalWrite while transport never settles
    const encoded = await encodeDocEnvelope(localDoc);
    outboxOps = [
      {
        opId: 'op-offline-1',
        userId: 'u-1',
        seq: 1,
        createdAt: 100,
        payload: {
          kind: 'upsertEntry',
          key: docKey,
          generation: 'gen-1',
          docHash: encoded.hash,
          title: 'Offline Draft',
          entryKind: 'text',
          added: 1,
          opened: 1
        }
      }
    ];
    service.flushAfterLocalWrite();
    await waitUpsertStarted;
    await new Promise((resolve) => setTimeout(resolve, 10));

    expect(service.snapshot.syncStatus).toBe('offline');
    expect(statusesAfterOffline).not.toContain('syncing');
    expect(statusesAfterOffline).not.toContain('synced');

    // Explicit retrySync while offline must stay 'offline' and never emit 'synced'
    await service.retrySync();
    expect(service.snapshot.syncStatus).toBe('offline');
    expect(statusesAfterOffline).not.toContain('syncing');
    expect(statusesAfterOffline).not.toContain('synced');
    expect(fetchSnapshotCalls).toBe(fetchesBeforeOffline);

    unsub();
    await service.destroy();
  });

  test('oversized document warning survives offline/online and retrySync until the oversized document is removed', async () => {
    const config = parseCloudConfig(
      'https://successful-peacock-805.convex.cloud',
      'https://successful-peacock-805.convex.site'
    );
    const storage = createSafeStorage(() => undefined);
    storage.setItem(
      'clausewise_cookie',
      JSON.stringify({
        'better-auth.session_token': {
          value: 'tok-oversized-retry',
          expires: new Date(Date.now() + 60_000).toISOString()
        }
      })
    );

    const fakeAuth = {
      crossDomain: { oneTimeToken: { verify: async () => ({ data: null }) } },
      getSession: async () => ({
        data: {
          user: { id: 'u-1', email: 'ada@example.com', name: 'Ada' }
        }
      }),
      updateSession: () => {},
      convex: { token: async () => ({ data: { token: 'jwt' } }) },
      signOut: async () => {},
      signIn: { social: async () => ({}) }
    } as unknown as ClausewiseAuthClient;

    const hugeKey =
      'text:oversized-retry' as import('#lib/library/key.js').DocKey;
    const hugeDoc: Doc = {
      title: 'Huge Book',
      origin: { kind: 'text' },
      sections: [
        {
          title: undefined,
          paragraphs: ['x'.repeat(MAX_UNCOMPRESSED_DOC_BYTES + 1024)]
        }
      ]
    };
    const hugeEntry: import('#lib/library/records.js').Entry = {
      key: hugeKey,
      id: 'entry-huge-1',
      title: 'Huge Book',
      kind: 'text',
      added: 100,
      opened: 100
    };

    const localEntries = new Map<
      import('#lib/library/key.js').DocKey,
      import('#lib/library/records.js').Entry
    >();
    const localDocs = new Map<import('#lib/library/key.js').DocKey, Doc>();

    const service = new AccountService(config, {
      storage,
      locationHref: () => 'https://clausewise.lomzem.dev/',
      locationOrigin: () => 'https://clausewise.lomzem.dev',
      createAuthClient: () => fakeAuth,
      store: {
        readLocalSnapshot: async () => ({
          entries: [...localEntries.values()],
          docs: new Map(localDocs),
          places: new Map(),
          aliases: new Map()
        }),
        readSyncState: async () => ({ meta: new Map(), outbox: [] }),
        writeSyncRecords: async () => true,
        ackOutbox: async () => true,
        applyCloudChanges: async () => ({
          status: 'applied',
          changed: false
        })
      },
      connectTransport: async () => ({
        viewer: { userId: 'u-1', email: 'ada@example.com', name: 'Ada' },
        transport: {
          fetchSnapshot: async () => ({
            entries: [],
            places: [],
            aliases: [],
            readyDocs: []
          }),
          subscribeSnapshot: () => () => {},
          prepareUpload: async () => ({ status: 'present', r2Key: 'k' }),
          uploadBlob: async () => {},
          finishUpload: async () => ({ status: 'ready', r2Key: 'k' }),
          getDownloadUrl: async () => ({
            url: 'https://r2.test/x',
            jsonBytes: 1,
            gzipBytes: 1
          }),
          downloadBlob: async () => new Uint8Array(),
          upsertEntry: async () => {
            throw new Error('unused');
          },
          removeEntries: async () => [],
          restoreEntries: async () => [],
          upsertPlace: async () => {
            throw new Error('unused');
          },
          upsertAlias: async () => {
            throw new Error('unused');
          },
          close: async () => {}
        }
      })
    });

    await service.init({ onLibraryChanged: () => {} });
    expect(service.snapshot.syncStatus).toBe('synced');
    expect(service.snapshot.error).toBeUndefined();

    // Save oversized document locally
    const syncWrite = await service.prepareKeep(hugeKey, hugeKey, hugeDoc, 100);
    expect(syncWrite).toBeUndefined();
    localEntries.set(hugeKey, hugeEntry);
    localDocs.set(hugeKey, hugeDoc);
    expect(service.snapshot.error).toContain('too large to sync');

    // Going offline -> online retains the size warning while oversized doc remains
    service.handleOffline();
    expect(service.snapshot.syncStatus).toBe('offline');
    service.handleOnline();
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(service.snapshot.syncStatus).toBe('synced');
    expect(service.snapshot.error).toContain('too large to sync');

    // Explicit retrySync also retains the size warning while oversized doc remains
    await service.retrySync();
    expect(service.snapshot.syncStatus).toBe('synced');
    expect(service.snapshot.error).toContain('too large to sync');

    // Removing the oversized doc and syncing clears the warning
    const buildRemove = service.prepareRemove();
    buildRemove?.([
      {
        saved: { entry: hugeEntry, doc: hugeDoc, place: undefined },
        aliases: []
      }
    ]);
    localEntries.delete(hugeKey);
    localDocs.delete(hugeKey);
    await service.retrySync();
    expect(service.snapshot.syncStatus).toBe('synced');
    expect(service.snapshot.error).toBeUndefined();

    await service.destroy();
  });

  test('offline status survives subscription errors and rejected flushes, and retrySync/init reconcile with navigator online state', async () => {
    const config = parseCloudConfig(
      'https://successful-peacock-805.convex.cloud',
      'https://successful-peacock-805.convex.site'
    );
    const storage = createSafeStorage(() => undefined);
    storage.setItem(
      'clausewise_cookie',
      JSON.stringify({
        'better-auth.session_token': {
          value: 'tok-offline-recovery',
          expires: new Date(Date.now() + 60_000).toISOString()
        }
      })
    );

    const fakeAuth = {
      crossDomain: { oneTimeToken: { verify: async () => ({ data: null }) } },
      getSession: async () => ({
        data: {
          user: { id: 'u-1', email: 'ada@example.com', name: 'Ada' }
        }
      }),
      updateSession: () => {},
      convex: { token: async () => ({ data: { token: 'jwt' } }) },
      signOut: async () => {},
      signIn: { social: async () => ({}) }
    } as unknown as ClausewiseAuthClient;

    const docKey = 'text:offline-err' as import('#lib/library/key.js').DocKey;
    const localDoc = makeDoc('Offline Error Draft');
    const encoded = await encodeDocEnvelope(localDoc);
    let outboxOps: import('./types').OutboxOp[] = [];
    let online = true;
    let rejectUpsert = true;
    let fetchSnapshotCalls = 0;
    let emitSnapshotError: ((err: unknown) => void) | undefined;
    let upsertFailed: (() => void) | undefined;
    const waitUpsertFailed = new Promise<void>((resolve) => {
      upsertFailed = resolve;
    });

    const service = new AccountService(config, {
      storage,
      locationHref: () => 'https://clausewise.lomzem.dev/',
      locationOrigin: () => 'https://clausewise.lomzem.dev',
      isOnline: () => online,
      createAuthClient: () => fakeAuth,
      store: {
        readLocalSnapshot: async () => ({
          entries: [
            {
              key: docKey,
              id: 'entry-offline-err',
              title: 'Offline Error Draft',
              kind: 'text',
              added: 1,
              opened: 1
            }
          ],
          docs: new Map([[docKey, localDoc]]),
          places: new Map(),
          aliases: new Map()
        }),
        readSyncState: async () => ({ meta: new Map(), outbox: outboxOps }),
        writeSyncRecords: async () => true,
        ackOutbox: async (opIds) => {
          outboxOps = outboxOps.filter((op) => !opIds.includes(op.opId));
          return true;
        },
        applyCloudChanges: async () => ({
          status: 'applied',
          changed: false
        })
      },
      connectTransport: async () => ({
        viewer: { userId: 'u-1', email: 'ada@example.com', name: 'Ada' },
        transport: {
          fetchSnapshot: async () => {
            fetchSnapshotCalls += 1;
            return {
              entries: [],
              places: [],
              aliases: [],
              readyDocs: []
            };
          },
          subscribeSnapshot: (_onSnap, onErr) => {
            emitSnapshotError = onErr;
            return () => {};
          },
          prepareUpload: async () => ({ status: 'present', r2Key: 'k' }),
          uploadBlob: async () => {},
          finishUpload: async () => ({ status: 'ready', r2Key: 'k' }),
          getDownloadUrl: async () => ({
            url: 'https://r2.test/x',
            jsonBytes: 1,
            gzipBytes: 1
          }),
          downloadBlob: async () => new Uint8Array(),
          upsertEntry: async () => {
            if (rejectUpsert) {
              upsertFailed?.();
              throw new TypeError('Failed to fetch');
            }
            return {
              status: 'applied' as const,
              entry: {
                key: docKey,
                generation: 'gen-1',
                docHash: encoded.hash,
                title: 'Offline Error Draft',
                kind: 'text' as const,
                added: 1,
                opened: 1,
                revision: 1,
                lastOpId: 'op-offline-err-1'
              }
            };
          },
          removeEntries: async () => [],
          restoreEntries: async () => [],
          upsertPlace: async () => {
            throw new Error('unused');
          },
          upsertAlias: async () => {
            throw new Error('unused');
          },
          close: async () => {}
        }
      })
    });

    await service.init({ onLibraryChanged: () => {} });
    expect(service.snapshot.syncStatus).toBe('synced');
    const fetchesBeforeOffline = fetchSnapshotCalls;

    // Go offline and observe all status transitions while offline
    online = false;
    service.handleOffline();
    const observedOffline: {
      readonly syncStatus: string;
      readonly error: string | undefined;
    }[] = [];
    const unsub = service.subscribe((snap) => {
      observedOffline.push({ syncStatus: snap.syncStatus, error: snap.error });
    });
    expect(service.snapshot.syncStatus).toBe('offline');
    expect(service.snapshot.error).toBeUndefined();

    // Subscription error while offline keeps syncStatus 'offline' with no transient error
    emitSnapshotError?.(new Error('websocket closed while offline'));
    expect(service.snapshot.syncStatus).toBe('offline');
    expect(service.snapshot.error).toBeUndefined();

    // Rejected outbox flush while offline also keeps syncStatus 'offline' with no transient error
    outboxOps = [
      {
        opId: 'op-offline-err-1',
        userId: 'u-1',
        seq: 1,
        createdAt: 100,
        payload: {
          kind: 'upsertEntry',
          key: docKey,
          generation: 'gen-1',
          docHash: encoded.hash,
          title: 'Offline Error Draft',
          entryKind: 'text',
          added: 1,
          opened: 1
        }
      }
    ];
    service.flushAfterLocalWrite();
    await waitUpsertFailed;
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(service.snapshot.syncStatus).toBe('offline');
    expect(service.snapshot.error).toBeUndefined();

    // retrySync while still offline stays 'offline' and does not fetch a snapshot
    await service.retrySync();
    expect(service.snapshot.syncStatus).toBe('offline');
    expect(service.snapshot.error).toBeUndefined();
    expect(fetchSnapshotCalls).toBe(fetchesBeforeOffline);
    expect(observedOffline.every((s) => s.syncStatus === 'offline')).toBe(true);
    expect(observedOffline.every((s) => s.error === undefined)).toBe(true);
    unsub();

    // Browser resumes online without firing 'online' event: retrySync reconciles and recovers
    online = true;
    rejectUpsert = false;
    await service.retrySync();
    expect(service.snapshot.syncStatus).toBe('synced');
    expect(service.snapshot.error).toBeUndefined();
    expect(fetchSnapshotCalls).toBeGreaterThan(fetchesBeforeOffline);
    expect(outboxOps).toHaveLength(0);

    // Re-entering init after handleOffline() while online reconciles back to synced
    service.handleOffline();
    expect(service.snapshot.syncStatus).toBe('offline');
    await service.init({ onLibraryChanged: () => {} });
    expect(service.snapshot.syncStatus).toBe('synced');

    // DocSizeLimitError while offline still surfaces size warning without leaving 'offline'
    online = false;
    service.handleOffline();
    const oversizedDoc: Doc = {
      title: 'Huge Offline',
      origin: { kind: 'text' },
      sections: [
        {
          title: undefined,
          paragraphs: ['x'.repeat(MAX_UNCOMPRESSED_DOC_BYTES + 1024)]
        }
      ]
    };
    await service.prepareKeep(
      'text:offline-huge' as import('#lib/library/key.js').DocKey,
      'text:offline-huge' as import('#lib/library/key.js').DocKey,
      oversizedDoc,
      200
    );
    expect(service.snapshot.syncStatus).toBe('offline');
    expect(service.snapshot.error).toContain('too large to sync');

    await service.destroy();
  });

  test('AccountNotAllowedError reports sync error instead of offline while connectivity errors stay offline', async () => {
    const config = parseCloudConfig(
      'https://successful-peacock-805.convex.cloud',
      'https://successful-peacock-805.convex.site'
    );
    const storage = createSafeStorage(() => undefined);
    storage.setItem(
      'clausewise_cookie',
      JSON.stringify({
        'better-auth.session_token': {
          value: 'tok-denied',
          expires: new Date(Date.now() + 60_000).toISOString()
        }
      })
    );
    writeStoredAccountHint(storage, {
      userId: 'u-denied',
      email: 'denied@example.com',
      name: 'Denied Reader'
    });

    const fakeAuth = {
      crossDomain: { oneTimeToken: { verify: async () => ({ data: null }) } },
      getSession: async () => ({
        data: {
          user: {
            id: 'u-denied',
            email: 'denied@example.com',
            name: 'Denied Reader'
          }
        }
      }),
      updateSession: () => {},
      convex: { token: async () => ({ data: { token: 'jwt-denied' } }) },
      signOut: async () => {},
      signIn: { social: async () => ({}) }
    } as unknown as ClausewiseAuthClient;

    let failureMode: 'denied' | 'network' = 'denied';
    const service = new AccountService(config, {
      storage,
      locationHref: () => 'https://clausewise.lomzem.dev/',
      locationOrigin: () => 'https://clausewise.lomzem.dev',
      createAuthClient: () => fakeAuth,
      connectTransport: async () => {
        if (failureMode === 'denied') throw new AccountNotAllowedError();
        throw new TypeError('Failed to fetch');
      }
    });

    await service.init({ onLibraryChanged: () => {} });
    expect(service.snapshot.status).toBe('signed-in');
    expect(service.snapshot.syncStatus).toBe('error');
    expect(service.snapshot.error).toBe('Account is not allowed.');
    expect(service.snapshot.user?.email).toBe('denied@example.com');

    failureMode = 'network';
    await service.init({ onLibraryChanged: () => {} });
    expect(service.snapshot.status).toBe('signed-in');
    expect(service.snapshot.syncStatus).toBe('offline');
    expect(service.snapshot.error).toBeUndefined();

    await service.destroy();
  });

  test('retrySync during active ?ott= redemption does not abort redemption or lose the new account', async () => {
    const config = parseCloudConfig(
      'https://successful-peacock-805.convex.cloud',
      'https://successful-peacock-805.convex.site'
    );
    const makeStore = () => ({
      readLocalSnapshot: async () => ({
        entries: [],
        docs: new Map(),
        places: new Map(),
        aliases: new Map()
      }),
      readSyncState: async () => ({ meta: new Map(), outbox: [] }),
      writeSyncRecords: async () => true,
      ackOutbox: async () => true,
      applyCloudChanges: async () => ({
        status: 'applied' as const,
        changed: false
      })
    });
    const makeTransport = (user: {
      readonly userId: string;
      readonly email: string;
      readonly name: string;
    }) => ({
      viewer: user,
      transport: {
        fetchSnapshot: async () => ({
          entries: [],
          places: [],
          aliases: [],
          readyDocs: []
        }),
        subscribeSnapshot: () => () => {},
        prepareUpload: async () => ({ status: 'present' as const, r2Key: 'k' }),
        uploadBlob: async () => {},
        finishUpload: async () => ({ status: 'ready' as const, r2Key: 'k' }),
        getDownloadUrl: async () => ({
          url: 'https://r2.test/x',
          jsonBytes: 1,
          gzipBytes: 1
        }),
        downloadBlob: async () => new Uint8Array(),
        upsertEntry: async () => {
          throw new Error('unused');
        },
        removeEntries: async () => [],
        restoreEntries: async () => [],
        upsertPlace: async () => {
          throw new Error('unused');
        },
        upsertAlias: async () => {
          throw new Error('unused');
        },
        close: async () => {}
      }
    });

    const storage = createSafeStorage(() => undefined);
    storage.setItem(
      'clausewise_cookie',
      JSON.stringify({
        'better-auth.session_token': {
          value: 'old-session-token',
          expires: new Date(Date.now() + 60_000).toISOString()
        }
      })
    );
    writeStoredAccountHint(storage, {
      userId: 'u-old',
      email: 'old@example.com',
      name: 'Old Reader'
    });

    let currentHref = 'https://clausewise.lomzem.dev/?ott=fresh-ott-1';
    let verifyCalls = 0;
    let verifySignal: AbortSignal | undefined;
    let verifyStarted: (() => void) | undefined;
    const waitVerifyStarted = new Promise<void>((resolve) => {
      verifyStarted = resolve;
    });
    let releaseVerify: (() => void) | undefined;
    let redeemedNewAccount = false;
    let connectCalls = 0;
    let failFirstConnect = true;

    const fakeAuth = {
      crossDomain: {
        oneTimeToken: {
          verify: async ({
            fetchOptions
          }: {
            token: string;
            fetchOptions?: { signal?: AbortSignal };
          }) => {
            verifyCalls += 1;
            verifySignal = fetchOptions?.signal;
            verifyStarted?.();
            await new Promise<void>((resolve) => {
              releaseVerify = resolve;
            });
            if (verifySignal?.aborted) {
              throw new DOMException('Aborted', 'AbortError');
            }
            redeemedNewAccount = true;
            return { data: { session: { token: 'new-session-token' } } };
          }
        }
      },
      getSession: async () => ({
        data: {
          user: redeemedNewAccount
            ? { id: 'u-new', email: 'new@example.com', name: 'New Reader' }
            : { id: 'u-old', email: 'old@example.com', name: 'Old Reader' }
        }
      }),
      updateSession: () => {},
      convex: { token: async () => ({ data: { token: 'jwt-new' } }) },
      signOut: async () => {},
      signIn: { social: async () => ({}) }
    } as unknown as ClausewiseAuthClient;

    const service = new AccountService(config, {
      storage,
      locationHref: () => currentHref,
      locationOrigin: () => 'https://clausewise.lomzem.dev',
      replaceUrl: (url) => {
        currentHref = url;
      },
      isOnline: () => true,
      createAuthClient: () => fakeAuth,
      store: makeStore(),
      connectTransport: async () => {
        connectCalls += 1;
        if (failFirstConnect) {
          failFirstConnect = false;
          throw new TypeError('Transient network hiccup');
        }
        return makeTransport({
          userId: 'u-new',
          email: 'new@example.com',
          name: 'New Reader'
        });
      }
    });

    const initPromise = service.init({ onLibraryChanged: () => {} });
    await waitVerifyStarted;
    expect(currentHref).toBe('https://clausewise.lomzem.dev/');
    expect(service.snapshot.status).toBe('signed-in');

    // Automatic retry during active ?ott= redemption must defer instead of aborting
    await service.retrySync();
    expect(verifySignal?.aborted).toBe(false);
    expect(verifyCalls).toBe(1);

    releaseVerify?.();
    await initPromise;

    expect(verifyCalls).toBe(1);
    expect(connectCalls).toBe(2);
    expect(service.snapshot.status).toBe('signed-in');
    expect(service.snapshot.syncStatus).toBe('synced');
    expect(service.snapshot.user?.email).toBe('new@example.com');

    await service.destroy();
  });
});
