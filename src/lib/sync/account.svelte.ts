import { PUBLIC_CONVEX_SITE_URL, PUBLIC_CONVEX_URL } from '$app/env/public';
import type { Doc } from '#lib/document.js';
import type { DocKey } from '#lib/library/key.js';
import type { AtomicSyncWrite, Removed, Saved } from '#lib/library/library.js';
import type { Anchor } from '#lib/reader/anchor.js';
import {
  AccountService,
  type AccountDependencies,
  type AccountStatus,
  type SyncStatus
} from './account-service';
import { parseCloudConfig, type CloudConfig } from './auth';
import type { SyncUser } from './types';

export type { AccountStatus, SyncStatus } from './account-service';

export class AccountController {
  readonly configured: boolean;
  status = $state<AccountStatus>('disabled');
  syncStatus = $state<SyncStatus>('idle');
  user = $state<SyncUser | null>(null);
  error = $state<string | undefined>(undefined);
  busy = $state(false);

  private readonly service: AccountService;
  private readonly unsubscribe: () => void;

  constructor(
    config: CloudConfig | undefined = parseCloudConfig(
      PUBLIC_CONVEX_URL,
      PUBLIC_CONVEX_SITE_URL
    ),
    deps?: AccountDependencies
  ) {
    this.service = new AccountService(config, deps);
    this.configured = this.service.configured;
    this.unsubscribe = this.service.subscribe((snapshot) => {
      this.status = snapshot.status;
      this.syncStatus = snapshot.syncStatus;
      this.user = snapshot.user;
      this.error = snapshot.error;
      this.busy = snapshot.busy;
      if (typeof document !== 'undefined' && this.configured) {
        document.documentElement.dataset.auth =
          snapshot.status === 'disabled' ? 'signed-out' : snapshot.status;
      }
    });
  }

  init(callbacks: { readonly onLibraryChanged: () => void }): Promise<void> {
    return this.service.init(callbacks);
  }

  retrySync(): Promise<void> {
    return this.service.retrySync();
  }

  handleOffline(): void {
    this.service.handleOffline();
  }

  handleOnline(): void {
    this.service.handleOnline();
  }

  signIn(provider: 'google' | 'github', basePath: string): Promise<void> {
    return this.service.signIn(provider, basePath);
  }

  signOut(): Promise<void> {
    return this.service.signOut();
  }

  async destroy(): Promise<void> {
    this.unsubscribe();
    await this.service.destroy();
  }

  prepareKeep(
    key: DocKey,
    requested: DocKey,
    doc: Doc,
    now: number
  ): Promise<((saved: Saved) => AtomicSyncWrite | undefined) | undefined> {
    return this.service.prepareKeep(key, requested, doc, now);
  }

  prepareAlias(
    from: DocKey,
    key: DocKey
  ): (() => AtomicSyncWrite | undefined) | undefined {
    return this.service.prepareAlias(from, key);
  }

  prepareRemove():
    | ((removed: readonly Removed[]) => AtomicSyncWrite | undefined)
    | undefined {
    return this.service.prepareRemove();
  }

  prepareRestore(
    removed: readonly Removed[]
  ): Promise<
    ((restored: readonly Removed[]) => AtomicSyncWrite | undefined) | undefined
  > {
    return this.service.prepareRestore(removed);
  }

  flushAfterLocalWrite(): void {
    this.service.flushAfterLocalWrite();
  }

  noteRemotePlace(key: DocKey, anchor: Anchor, read: number): void {
    this.service.noteRemotePlace(key, anchor, read);
  }

  flushRemotePlace(): void {
    this.service.flushRemotePlace();
  }
}
