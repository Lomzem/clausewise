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
  clearStoredAuthHintAndSessionData,
  createAuthOttRedeemer,
  createClausewiseAuthClient,
  extractOneTimeToken,
  hasStoredAuthCookie,
  readStoredAccountHint,
  writeStoredAccountHint,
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
import {
  AccountNotAllowedError,
  type SyncTransport,
  type SyncUser
} from './types';

export type AccountStatus = 'disabled' | 'loading' | 'signed-out' | 'signed-in';

export type SyncStatus =
  | 'idle'
  | 'connecting'
  | 'syncing'
  | 'synced'
  | 'offline'
  | 'error';

export interface AccountSnapshot {
  readonly status: AccountStatus;
  readonly syncStatus: SyncStatus;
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
  readonly isOnline?: () => boolean;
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

const DOC_SIZE_LIMIT_MESSAGE =
  'A document is too large to sync and was kept on this device only.';
const SYNC_ERROR_MESSAGE =
  "Couldn't sync right now; local changes are saved on this device.";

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
  private readonly usingDefaultTransport: boolean;
  private readonly locationHref: () => string;
  private readonly locationOrigin: () => string;
  private readonly replaceUrl: (url: string) => void;
  private readonly isOnline: () => boolean | undefined;

  private authClient: ClausewiseAuthClient | undefined;
  private authClientEpoch: number | undefined;
  private redeemOtt:
    | ((token: string, signal?: AbortSignal) => Promise<boolean>)
    | undefined;
  private initAbortController: AbortController | undefined;
  private redeemingOtt = false;
  private pendingRetryAfterInit = false;
  private session: SyncSession | undefined;
  private offline = false;
  private sizeWarning: string | undefined;
  private onLibraryChanged?: () => void;
  private listeners = new Set<(snapshot: AccountSnapshot) => void>();
  private sessionEpoch = 0;

  constructor(config: CloudConfig | undefined, deps: AccountDependencies = {}) {
    this.config = config;
    this.configured = config !== undefined;
    this.storage = deps.storage ?? createSafeStorage();
    this.store = deps.store ?? createIndexedDbSyncStore();
    this.makeAuthClient = deps.createAuthClient ?? createClausewiseAuthClient;
    this.usingDefaultTransport = deps.connectTransport === undefined;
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
    this.isOnline =
      deps.isOnline ??
      (() =>
        typeof navigator !== 'undefined' &&
        typeof navigator.onLine === 'boolean'
          ? navigator.onLine
          : undefined);
    const canInspectClient =
      typeof window !== 'undefined' ||
      deps.storage !== undefined ||
      deps.locationHref !== undefined;
    this.state = this.initialSnapshot(canInspectClient);
  }

  private initialSnapshot(canInspectClient: boolean): AccountSnapshot {
    if (!this.configured) {
      return {
        status: 'disabled',
        syncStatus: 'idle',
        user: null,
        error: undefined,
        busy: false
      };
    }
    if (!canInspectClient) {
      return {
        status: 'signed-out',
        syncStatus: 'idle',
        user: null,
        error: undefined,
        busy: false
      };
    }
    if (hasStoredAuthCookie(this.storage)) {
      return {
        status: 'signed-in',
        syncStatus: 'connecting',
        user: readStoredAccountHint(this.storage),
        error: undefined,
        busy: false
      };
    }
    const href = this.locationHref();
    if (href !== '') {
      try {
        if (extractOneTimeToken(href).token !== null) {
          return {
            status: 'loading',
            syncStatus: 'connecting',
            user: null,
            error: undefined,
            busy: false
          };
        }
      } catch {
        // Ignore malformed URLs during initial state construction.
      }
    }
    return {
      status: 'signed-out',
      syncStatus: 'idle',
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

  private abortInit(): void {
    this.initAbortController?.abort();
    this.initAbortController = undefined;
    this.redeemingOtt = false;
    this.pendingRetryAfterInit = false;
  }

  private clearAuthClient(): void {
    this.authClient = undefined;
    this.authClientEpoch = undefined;
    this.redeemOtt = undefined;
  }

  private detachSession(): SyncSession | undefined {
    const active = this.session;
    this.session = undefined;
    return active;
  }

  private createEpochStorage(epoch: number): SafeStorage {
    return {
      getItem: (key) => this.storage.getItem(key),
      setItem: (key, value) => {
        if (epoch !== this.sessionEpoch) return;
        this.storage.setItem(key, value);
      },
      removeItem: (key) => {
        if (epoch !== this.sessionEpoch) return;
        this.storage.removeItem(key);
      }
    };
  }

  private getAuthClient(epoch: number): ClausewiseAuthClient | undefined {
    if (this.config === undefined) return undefined;
    if (this.authClient === undefined || this.authClientEpoch !== epoch) {
      this.authClient = this.makeAuthClient(
        this.config.convexSiteUrl,
        this.createEpochStorage(epoch)
      );
      this.authClientEpoch = epoch;
      this.redeemOtt = createAuthOttRedeemer(this.authClient);
    }
    return this.authClient;
  }

  private reconcileOffline(): void {
    const online = this.isOnline();
    if (typeof online === 'boolean') {
      this.offline = !online;
    }
  }

  async init(callbacks: {
    readonly onLibraryChanged: () => void;
  }): Promise<void> {
    this.onLibraryChanged = callbacks.onLibraryChanged;
    if (this.config === undefined) return;
    this.reconcileOffline();
    const href = this.locationHref();
    if (href === '') return;

    const extracted = extractOneTimeToken(href);
    if (extracted.token !== null) {
      this.replaceUrl(extracted.cleanedUrl);
    }

    const epoch = ++this.sessionEpoch;
    this.abortInit();
    const previousSession = this.detachSession();

    const hasCookie = hasStoredAuthCookie(this.storage);
    if (extracted.token === null && !hasCookie) {
      this.sizeWarning = undefined;
      this.setState({
        status: 'signed-out',
        syncStatus: 'idle',
        user: null,
        error: undefined
      });
      await previousSession?.stop();
      return;
    }

    const abortController = new AbortController();
    this.initAbortController = abortController;
    const { signal } = abortController;
    this.redeemingOtt = extracted.token !== null;
    this.pendingRetryAfterInit = false;

    const cachedUser = hasCookie
      ? (this.state.user ?? readStoredAccountHint(this.storage))
      : null;
    this.setState({
      status: hasCookie ? 'signed-in' : 'loading',
      syncStatus: hasCookie && this.offline ? 'offline' : 'connecting',
      user: cachedUser,
      error: this.sizeWarning
    });

    try {
      if (previousSession !== undefined) {
        await previousSession.stop();
        if (epoch !== this.sessionEpoch) return;
      }

      const authClient = this.getAuthClient(epoch);
      if (authClient === undefined) return;

      const preloadTransport = this.usingDefaultTransport
        ? import('./convex-transport.js').catch(() => undefined)
        : undefined;

      if (extracted.token !== null && this.redeemOtt !== undefined) {
        await this.redeemOtt(extracted.token, signal);
        if (epoch !== this.sessionEpoch || signal.aborted) return;
      }

      const sessionResult = await authClient.getSession({
        fetchOptions: { throw: false, signal }
      });
      if (epoch !== this.sessionEpoch || signal.aborted) return;

      const sessionUserData = sessionResult.data?.user;
      if (!sessionUserData) {
        const sessionError = (
          sessionResult as {
            readonly error?: { readonly status?: number } | null;
          }
        ).error;
        const definitiveUnauth =
          sessionError === undefined ||
          sessionError === null ||
          sessionError.status === 401 ||
          sessionError.status === 403;
        if (definitiveUnauth) {
          const lingering = this.detachSession();
          await lingering?.stop();
          if (epoch !== this.sessionEpoch) return;
          this.sizeWarning = undefined;
          this.clearAuthClient();
          clearStoredAuthCache(this.storage);
          this.setState({
            status: 'signed-out',
            syncStatus: 'idle',
            user: null,
            error: extracted.token !== null ? "Couldn't sign in." : undefined
          });
          return;
        }
        if (hasStoredAuthCookie(this.storage)) {
          this.setState({
            status: 'signed-in',
            syncStatus: 'offline',
            user: this.state.user ?? readStoredAccountHint(this.storage),
            error: this.sizeWarning
          });
          return;
        }
        this.sizeWarning = undefined;
        this.setState({
          status: 'signed-out',
          syncStatus: 'idle',
          user: null,
          error: extracted.token !== null ? "Couldn't sign in." : undefined
        });
        return;
      }

      const sessionUser: SyncUser = {
        userId: sessionUserData.id,
        email: sessionUserData.email,
        name:
          typeof sessionUserData.name === 'string' &&
          sessionUserData.name !== ''
            ? sessionUserData.name
            : null
      };
      writeStoredAccountHint(this.storage, sessionUser);
      this.setState({
        status: 'signed-in',
        syncStatus: this.offline ? 'offline' : 'connecting',
        user: sessionUser,
        error: this.sizeWarning
      });

      await preloadTransport;
      if (epoch !== this.sessionEpoch || signal.aborted) return;
      const { transport, viewer } = await this.connectTransport({
        convexUrl: this.config.convexUrl,
        fetchToken: async () => {
          if (epoch !== this.sessionEpoch) return null;
          const { data } = await authClient.convex.token({
            fetchOptions: { throw: false }
          });
          return data?.token ?? null;
        }
      });

      if (epoch !== this.sessionEpoch || signal.aborted) {
        await transport.close();
        return;
      }

      writeStoredAccountHint(this.storage, viewer);

      const syncSession = new SyncSession({
        userId: viewer.userId,
        deviceId: getOrCreateDeviceId(this.storage),
        transport,
        store: this.store,
        onLibraryChanged: () => this.onLibraryChanged?.(),
        onStatusChange: (syncStatus) => {
          if (this.session !== syncSession || this.offline) return;
          if (syncStatus === 'synced') {
            this.setState({ syncStatus: 'synced', error: this.sizeWarning });
          } else {
            this.setState({ syncStatus });
          }
        },
        onSizeWarningChange: (active) => {
          if (this.session !== syncSession) return;
          if (active) {
            this.sizeWarning = DOC_SIZE_LIMIT_MESSAGE;
            if (this.state.error === undefined) {
              this.setState({ error: DOC_SIZE_LIMIT_MESSAGE });
            }
          } else if (this.sizeWarning !== undefined) {
            this.sizeWarning = undefined;
            if (this.state.error === DOC_SIZE_LIMIT_MESSAGE) {
              this.setState({ error: undefined });
            }
          }
        },
        onError: (error) => {
          if (this.session !== syncSession) return;
          this.recordCloudSyncError(error);
        }
      });
      const existing = this.detachSession();
      this.session = syncSession;
      await existing?.stop();
      if (this.session !== syncSession) return;
      this.setState({
        status: 'signed-in',
        syncStatus: this.offline ? 'offline' : 'syncing',
        user: viewer,
        error: this.sizeWarning
      });
      await syncSession.start();
    } catch (error) {
      if (epoch !== this.sessionEpoch || signal.aborted) return;
      if (error instanceof AccountNotAllowedError) {
        this.setState({
          status: 'signed-in',
          syncStatus: 'error',
          user: this.state.user ?? readStoredAccountHint(this.storage),
          error: error.message
        });
        return;
      }
      if (hasStoredAuthCookie(this.storage)) {
        this.setState({
          status: 'signed-in',
          syncStatus: 'offline',
          user: this.state.user ?? readStoredAccountHint(this.storage),
          error: this.sizeWarning
        });
        return;
      }
      this.sizeWarning = undefined;
      this.setState({
        status: 'signed-out',
        syncStatus: 'idle',
        user: null,
        error: extracted.token !== null ? "Couldn't sign in." : undefined
      });
    } finally {
      if (this.initAbortController === abortController) {
        this.initAbortController = undefined;
      }
      if (epoch === this.sessionEpoch) {
        this.redeemingOtt = false;
        const shouldDeferredRetry =
          this.pendingRetryAfterInit &&
          this.session === undefined &&
          this.state.status === 'signed-in' &&
          this.state.syncStatus !== 'error' &&
          !this.offline &&
          this.onLibraryChanged !== undefined;
        this.pendingRetryAfterInit = false;
        if (shouldDeferredRetry) {
          await this.retrySync();
        }
      }
    }
  }

  handleOffline(): void {
    this.offline = true;
    if (this.state.status !== 'signed-in') return;
    this.setState({ syncStatus: 'offline', error: this.sizeWarning });
  }

  handleOnline(): void {
    this.offline = false;
    if (this.state.status !== 'signed-in') return;
    void this.retrySync();
  }

  async retrySync(): Promise<void> {
    if (this.config === undefined || this.state.status !== 'signed-in') {
      return;
    }
    this.reconcileOffline();
    if (this.offline) {
      this.setState({ syncStatus: 'offline', error: this.sizeWarning });
      return;
    }
    if (this.session !== undefined) {
      this.setState({ syncStatus: 'syncing', error: this.sizeWarning });
      await this.session.triggerFlush({ forceSnapshot: true });
      return;
    }
    if (this.redeemingOtt) {
      this.pendingRetryAfterInit = true;
      return;
    }
    if (this.onLibraryChanged !== undefined) {
      await this.init({ onLibraryChanged: this.onLibraryChanged });
    }
  }

  async signIn(provider: 'google' | 'github', basePath: string): Promise<void> {
    if (this.config === undefined) return;
    const origin = this.locationOrigin();
    if (origin === '') return;
    const signInEpoch = ++this.sessionEpoch;
    this.abortInit();
    const authClient = this.getAuthClient(signInEpoch);
    if (authClient === undefined) return;
    this.setState({ busy: true, error: undefined });
    try {
      const callbackURL = buildCallbackUrl(origin, basePath);
      const result = await authClient.signIn.social({
        provider,
        callbackURL
      });
      if (signInEpoch !== this.sessionEpoch) return;
      if (result.error) {
        this.setState({ error: "Couldn't sign in." });
      }
    } catch {
      if (signInEpoch !== this.sessionEpoch) return;
      this.setState({ error: "Couldn't sign in." });
    } finally {
      if (signInEpoch === this.sessionEpoch) {
        this.setState({ busy: false });
      }
    }
  }

  async signOut(): Promise<void> {
    const signOutEpoch = ++this.sessionEpoch;
    this.abortInit();
    const active = this.detachSession();
    const shouldRevokeRemote =
      this.authClient !== undefined || hasStoredAuthCookie(this.storage);
    clearStoredAuthHintAndSessionData(this.storage);
    this.offline = false;
    this.sizeWarning = undefined;
    this.setState({
      busy: true,
      error: undefined,
      user: null,
      syncStatus: 'idle',
      status: this.configured ? 'signed-out' : 'disabled'
    });
    try {
      const client = shouldRevokeRemote
        ? this.getAuthClient(signOutEpoch)
        : undefined;
      const remoteSignOut = client?.signOut({ fetchOptions: { throw: false } });
      await Promise.allSettled([active?.stop(), remoteSignOut]);
    } catch {
      // Clear local auth session state even if remote sign-out fails offline.
    } finally {
      if (signOutEpoch === this.sessionEpoch) {
        this.clearAuthClient();
        clearStoredAuthCache(this.storage);
        this.setState({ busy: false });
      }
    }
  }

  async destroy(): Promise<void> {
    this.sessionEpoch += 1;
    this.offline = false;
    this.abortInit();
    this.clearAuthClient();
    const active = this.detachSession();
    await active?.stop();
  }

  private recordCloudSyncError(error: unknown): void {
    if (error instanceof DocSizeLimitError) {
      this.sizeWarning = DOC_SIZE_LIMIT_MESSAGE;
      this.setState({
        error: DOC_SIZE_LIMIT_MESSAGE,
        ...(this.offline ? { syncStatus: 'offline' } : {})
      });
      return;
    }
    if (this.offline) {
      this.setState({ syncStatus: 'offline', error: this.sizeWarning });
      return;
    }
    this.setState({ error: SYNC_ERROR_MESSAGE });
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
