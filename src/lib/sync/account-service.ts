import type { Doc } from '#lib/document.js';
import type { DocKey } from '#lib/library/key.js';
import type {
  AtomicSyncWrite,
  CloudPullChanges,
  Removed,
  Saved
} from '#lib/library/library.js';
import type { Anchor } from '#lib/reader/anchor.js';
import {
  buildCallbackUrl,
  clearStoredAuthCache,
  createAuthOttRedeemer,
  createClausewiseAuthClient,
  extractOneTimeToken,
  hasStoredAuthCookie,
  type ClausewiseAuthClient,
  type CloudConfig
} from './auth';
import { SyncSession, type LocalSyncStore } from './controller';
import { DocSizeLimitError, type EncodedDocEnvelope } from './envelope';
import {
  createSafeStorage,
  getOrCreateDeviceId,
  type SafeStorage
} from './storage';
import type { SyncTransport, SyncUser } from './types';

export type AccountStatus = 'disabled' | 'loading' | 'signed-out' | 'signed-in';

export interface AccountSnapshot {
  readonly status: AccountStatus;
  readonly user: SyncUser | null;
  readonly error: string | undefined;
  readonly busy: boolean;
}

export interface AccountDependencies {
  readonly storage?: SafeStorage;
  readonly store?: LocalSyncStore;
  readonly createAuthClient?: (
    convexSiteUrl: string,
    storage: SafeStorage
  ) => ClausewiseAuthClient;
  readonly connectTransport?: (options: {
    readonly convexUrl: string;
    readonly fetchToken: () => Promise<string | null>;
  }) => Promise<{
    readonly transport: SyncTransport;
    readonly viewer: SyncUser;
  }>;
  readonly locationHref?: () => string;
  readonly locationOrigin?: () => string;
  readonly replaceUrl?: (url: string) => void;
}

const createIndexedDbSyncStore = (): LocalSyncStore => {
  let loaded: typeof import('#lib/library/library.js') | undefined;
  const load = async () => (loaded ??= await import('#lib/library/library.js'));
  return {
    readLocalSnapshot: async () => {
      const library = await load();
      const outcome = await library.run(library.readLocalSnapshot);
      return outcome.ok ? outcome.value : undefined;
    },
    readSyncState: async (userId) => {
      const library = await load();
      const outcome = await library.run(library.readSyncState(userId));
      return outcome.ok ? outcome.value : undefined;
    },
    writeSyncRecords: async (write) => {
      const library = await load();
      const outcome = await library.run(library.writeSyncRecords(write));
      return outcome.ok;
    },
    ackOutbox: async (opIds, metaUpdates, deleteMetaIds) => {
      const library = await load();
      const outcome = await library.run(
        library.ackOutbox(opIds, metaUpdates, deleteMetaIds)
      );
      return outcome.ok;
    },
    applyCloudChanges: async (changes: CloudPullChanges) => {
      const library = await load();
      const outcome = await library.run(library.applyCloudChanges(changes));
      return outcome.ok ? outcome.value : undefined;
    }
  };
};

export class AccountService {
  readonly configured: boolean;
  private state: AccountSnapshot;
  private readonly config: CloudConfig | undefined;
  private readonly storage: SafeStorage;
  private readonly store: LocalSyncStore;
  private readonly makeAuthClient: (
    convexSiteUrl: string,
    storage: SafeStorage
  ) => ClausewiseAuthClient;
  private readonly connectTransport: NonNullable<
    AccountDependencies['connectTransport']
  >;
  private readonly locationHref: () => string;
  private readonly locationOrigin: () => string;
  private readonly replaceUrl: (url: string) => void;

  private authClient: ClausewiseAuthClient | undefined;
  private redeemOtt: ((token: string) => Promise<boolean>) | undefined;
  private session: SyncSession | undefined;
  private onLibraryChanged?: () => void;
  private listeners = new Set<(snapshot: AccountSnapshot) => void>();
  private sessionEpoch = 0;

  constructor(config: CloudConfig | undefined, deps: AccountDependencies = {}) {
    this.config = config;
    this.configured = config !== undefined;
    this.storage = deps.storage ?? createSafeStorage();
    this.store = deps.store ?? createIndexedDbSyncStore();
    this.makeAuthClient = deps.createAuthClient ?? createClausewiseAuthClient;
    this.connectTransport =
      deps.connectTransport ??
      (async (options) => {
        const { createConvexTransport } = await import('./convex-transport.js');
        return createConvexTransport(options);
      });
    this.locationHref =
      deps.locationHref ??
      (() => (typeof window === 'undefined' ? '' : window.location.href));
    this.locationOrigin =
      deps.locationOrigin ??
      (() => (typeof window === 'undefined' ? '' : window.location.origin));
    this.replaceUrl =
      deps.replaceUrl ??
      ((url) => {
        if (typeof window !== 'undefined') {
          window.history.replaceState(window.history.state, '', url);
        }
      });
    this.state = {
      status: this.configured ? 'signed-out' : 'disabled',
      user: null,
      error: undefined,
      busy: false
    };
  }

  get snapshot(): AccountSnapshot {
    return this.state;
  }

  subscribe(listener: (snapshot: AccountSnapshot) => void): () => void {
    this.listeners.add(listener);
    listener(this.state);
    return () => this.listeners.delete(listener);
  }

  private setState(patch: Partial<AccountSnapshot>) {
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) listener(this.state);
  }

  private getAuthClient(): ClausewiseAuthClient | undefined {
    if (this.config === undefined) return undefined;
    if (this.authClient === undefined) {
      this.authClient = this.makeAuthClient(
        this.config.convexSiteUrl,
        this.storage
      );
      this.redeemOtt = createAuthOttRedeemer(this.authClient);
    }
    return this.authClient;
  }

  async init(callbacks: {
    readonly onLibraryChanged: () => void;
  }): Promise<void> {
    this.onLibraryChanged = callbacks.onLibraryChanged;
    if (this.config === undefined) return;
    const href = this.locationHref();
    if (href === '') return;

    const extracted = extractOneTimeToken(href);
    if (extracted.token !== null) {
      this.replaceUrl(extracted.cleanedUrl);
    }

    const hasCookie = hasStoredAuthCookie(this.storage);
    if (extracted.token === null && !hasCookie) {
      this.setState({ status: 'signed-out', user: null });
      return;
    }

    const epoch = ++this.sessionEpoch;
    this.setState({ status: 'loading', error: undefined });

    try {
      const authClient = this.getAuthClient();
      if (authClient === undefined) return;

      if (extracted.token !== null && this.redeemOtt !== undefined) {
        await this.redeemOtt(extracted.token);
        if (epoch !== this.sessionEpoch) return;
      }

      const sessionResult = await authClient.getSession({
        fetchOptions: { throw: false }
      });
      if (epoch !== this.sessionEpoch) return;

      if (!sessionResult.data?.user) {
        clearStoredAuthCache(this.storage);
        this.setState({ status: 'signed-out', user: null });
        return;
      }

      const { transport, viewer } = await this.connectTransport({
        convexUrl: this.config.convexUrl,
        fetchToken: async () => {
          const { data } = await authClient.convex.token({
            fetchOptions: { throw: false }
          });
          return data?.token ?? null;
        }
      });

      if (epoch !== this.sessionEpoch) {
        await transport.close();
        return;
      }

      const syncSession = new SyncSession({
        userId: viewer.userId,
        deviceId: getOrCreateDeviceId(this.storage),
        transport,
        store: this.store,
        onLibraryChanged: () => this.onLibraryChanged?.(),
        onError: (error) => {
          if (this.session !== syncSession) return;
          this.recordCloudSyncError(error);
        }
      });
      this.session = syncSession;
      this.setState({ status: 'signed-in', user: viewer, error: undefined });
      await syncSession.start();
    } catch {
      if (epoch !== this.sessionEpoch) return;
      this.setState({
        status: 'signed-out',
        user: null,
        error: extracted.token !== null ? "Couldn't sign in." : undefined
      });
    }
  }

  async signIn(provider: 'google' | 'github', basePath: string): Promise<void> {
    if (this.config === undefined) return;
    const origin = this.locationOrigin();
    if (origin === '') return;
    const authClient = this.getAuthClient();
    if (authClient === undefined) return;
    this.setState({ busy: true, error: undefined });
    try {
      const callbackURL = buildCallbackUrl(origin, basePath);
      const result = await authClient.signIn.social({
        provider,
        callbackURL
      });
      if (result.error) {
        this.setState({ error: "Couldn't sign in." });
      }
    } catch {
      this.setState({ error: "Couldn't sign in." });
    } finally {
      this.setState({ busy: false });
    }
  }

  async signOut(): Promise<void> {
    this.sessionEpoch += 1;
    const active = this.session;
    this.session = undefined;
    this.setState({
      busy: true,
      error: undefined,
      user: null,
      status: this.configured ? 'signed-out' : 'disabled'
    });
    try {
      await active?.stop();
      if (this.authClient !== undefined) {
        await this.authClient.signOut({ fetchOptions: { throw: false } });
      }
    } catch {
      // Clear local auth session state even if remote sign-out fails offline.
    } finally {
      clearStoredAuthCache(this.storage);
      this.setState({ busy: false });
    }
  }

  async destroy(): Promise<void> {
    this.sessionEpoch += 1;
    const active = this.session;
    this.session = undefined;
    await active?.stop();
  }

  private recordCloudSyncError(error: unknown): void {
    const message =
      error instanceof DocSizeLimitError
        ? 'A document is too large to sync and was kept on this device only.'
        : "Couldn't sync right now; local changes are saved on this device.";
    this.setState({ error: message });
  }

  async prepareKeep(
    key: DocKey,
    requested: DocKey,
    doc: Doc,
    now: number
  ): Promise<((saved: Saved) => AtomicSyncWrite | undefined) | undefined> {
    const active = this.session;
    if (active === undefined) return undefined;
    try {
      const envelope = await active.prepareDocEnvelope(key, doc);
      if (this.session !== active) return undefined;
      return active.buildKeepSyncWrite(key, requested, envelope, now);
    } catch (error) {
      if (this.session === active) this.recordCloudSyncError(error);
      return undefined;
    }
  }

  prepareAlias(
    from: DocKey,
    key: DocKey
  ): (() => AtomicSyncWrite | undefined) | undefined {
    return this.session?.buildAliasSyncWrite(from, key);
  }

  prepareRemove():
    | ((removed: readonly Removed[]) => AtomicSyncWrite | undefined)
    | undefined {
    return this.session?.buildRemoveSyncWrite();
  }

  async prepareRestore(
    removed: readonly Removed[]
  ): Promise<
    ((restored: readonly Removed[]) => AtomicSyncWrite | undefined) | undefined
  > {
    const active = this.session;
    if (active === undefined) return undefined;
    try {
      const envelopes: Map<DocKey, EncodedDocEnvelope> =
        await active.prepareRestoreEnvelopes(removed);
      if (this.session !== active || envelopes.size === 0) return undefined;
      return active.buildRestoreSyncWrite(envelopes);
    } catch (error) {
      if (this.session === active) this.recordCloudSyncError(error);
      return undefined;
    }
  }

  flushAfterLocalWrite(): void {
    void this.session?.triggerFlush();
  }

  noteRemotePlace(key: DocKey, anchor: Anchor, read: number): void {
    this.session?.noteRemotePlace(key, anchor, read);
  }

  flushRemotePlace(): void {
    void this.session?.flushRemotePlace();
  }
}
