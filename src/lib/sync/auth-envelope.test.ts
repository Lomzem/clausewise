import { describe, expect, test } from 'bun:test';
import type { Doc } from '#lib/document.js';
import { AccountService } from './account-service';
import {
  buildCallbackUrl,
  clearStoredAuthCache,
  createOttRedeemer,
  extractOneTimeToken,
  hasStoredAuthCookie,
  parseCloudConfig,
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
        'better-auth.session_token': {
          value: 'abc',
          expires: new Date(Date.now() + 60_000).toISOString()
        }
      })
    );
    expect(hasStoredAuthCookie(storage)).toBe(true);

    clearStoredAuthCache(storage);
    expect(hasStoredAuthCookie(storage)).toBe(false);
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
});
