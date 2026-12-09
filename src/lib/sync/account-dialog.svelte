<script lang="ts">
  import CloudCheckIcon from '@lucide/svelte/icons/cloud-check';
  import CloudExclamationPointIcon from '@lucide/svelte/icons/cloud-exclamation-point';
  import CloudOffIcon from '@lucide/svelte/icons/cloud-off';
  import LoaderCircleIcon from '@lucide/svelte/icons/loader-circle';
  import RefreshCwIcon from '@lucide/svelte/icons/refresh-cw';
  import UserIcon from '@lucide/svelte/icons/user';
  import { resolve } from '$app/paths';
  import { Button } from '#lib/components/ui/button/index.js';
  import * as Dialog from '#lib/components/ui/dialog/index.js';
  import type { AccountController, SyncStatus } from './account.svelte';
  import type { SyncUser } from './types';

  const SPINNER_DELAY_MS = 300;

  let { account }: { readonly account: AccountController } = $props();
  let open = $state(false);
  let closingAfterSignOut = $state(false);
  let latchedUser = $state<SyncUser | null>(null);
  let latchedSyncStatus = $state<SyncStatus>('idle');
  let latchedError = $state<string | undefined>(undefined);
  let hasSyncedOnce = $state(false);
  let showDelayedSpinner = $state(false);

  const label = $derived(
    account.status === 'signed-in'
      ? 'Account'
      : account.status === 'loading'
        ? 'Signing in…'
        : 'Sign in'
  );

  const showSignedIn = $derived(
    closingAfterSignOut || account.status === 'signed-in'
  );
  const dialogTitle = $derived(closingAfterSignOut ? 'Account' : label);
  const viewUser = $derived(closingAfterSignOut ? latchedUser : account.user);
  const viewSyncStatus = $derived(
    closingAfterSignOut ? latchedSyncStatus : account.syncStatus
  );
  const viewError = $derived(
    closingAfterSignOut ? latchedError : account.error
  );
  const syncStatusLabel = $derived(
    viewSyncStatus === 'synced'
      ? 'Synced'
      : viewSyncStatus === 'offline'
        ? 'Offline'
        : viewSyncStatus === 'error'
          ? ''
          : 'Syncing…'
  );

  $effect(() => {
    if (account.status !== 'signed-in') {
      hasSyncedOnce = false;
      showDelayedSpinner = false;
      return;
    }
    if (account.syncStatus === 'synced') {
      hasSyncedOnce = true;
      showDelayedSpinner = false;
      return;
    }
    if (account.syncStatus === 'syncing' && hasSyncedOnce) {
      showDelayedSpinner = false;
      const timer = setTimeout(() => {
        showDelayedSpinner = true;
      }, SPINNER_DELAY_MS);
      return () => clearTimeout(timer);
    }
    showDelayedSpinner = false;
  });

  const triggerSyncIcon = $derived(
    account.syncStatus === 'synced'
      ? 'synced'
      : account.syncStatus === 'offline'
        ? 'offline'
        : account.syncStatus === 'error'
          ? 'error'
          : account.syncStatus === 'connecting' ||
              account.syncStatus === 'syncing'
            ? hasSyncedOnce &&
              account.syncStatus === 'syncing' &&
              !showDelayedSpinner
              ? 'synced'
              : 'syncing'
            : 'idle'
  );

  const signOut = () => {
    latchedUser = account.user;
    latchedSyncStatus = account.syncStatus;
    latchedError = account.error;
    closingAfterSignOut = true;
    open = false;
    void account.signOut();
  };
</script>

{#if account.configured}
  <Dialog.Root
    bind:open
    onOpenChange={(nextOpen) => {
      if (nextOpen) closingAfterSignOut = false;
    }}
    onOpenChangeComplete={(isOpen) => {
      if (!isOpen) closingAfterSignOut = false;
    }}
  >
    <div class="flex min-h-11 items-center justify-end">
      <div data-auth-state={account.status}>
        <Dialog.Trigger>
          {#snippet child({ props })}
            <Button
              {...props}
              variant="ghost"
              size="lg"
              disabled={account.status === 'loading'}
            >
              {#if account.status === 'loading'}
                <LoaderCircleIcon
                  class="text-muted-foreground motion-safe:animate-spin"
                />
              {:else if account.status === 'signed-in'}
                {#if triggerSyncIcon === 'synced'}
                  <CloudCheckIcon class="text-muted-foreground" />
                {:else if triggerSyncIcon === 'offline'}
                  <CloudOffIcon class="text-muted-foreground" />
                {:else if triggerSyncIcon === 'error'}
                  <CloudExclamationPointIcon class="text-destructive" />
                {:else if triggerSyncIcon === 'syncing'}
                  <RefreshCwIcon
                    class="text-muted-foreground motion-safe:animate-spin"
                  />
                {:else}
                  <UserIcon class="text-muted-foreground" />
                {/if}
              {:else}
                <UserIcon class="text-muted-foreground" />
              {/if}
              <span>{label}</span>
            </Button>
          {/snippet}
        </Dialog.Trigger>
      </div>
    </div>

    <Dialog.Content>
      <div class="-mt-2 flex min-h-11 shrink-0 items-center pe-12">
        <Dialog.Header>
          <Dialog.Title>{dialogTitle}</Dialog.Title>
        </Dialog.Header>
      </div>
      {#if showSignedIn}
        <div class="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto">
          {#if viewUser !== null}
            <div class="flex flex-col gap-0.5">
              {#if viewUser.name}
                <p class="font-medium">{viewUser.name}</p>
              {/if}
              <p class="text-muted-foreground">{viewUser.email}</p>
            </div>
          {/if}
          <div
            class={viewSyncStatus === 'error' && viewError !== undefined
              ? 'flex items-start justify-between gap-2'
              : 'flex items-center justify-between gap-2'}
          >
            <div
              class={viewSyncStatus === 'error' && viewError !== undefined
                ? 'flex items-start gap-2 text-destructive'
                : 'flex items-center gap-2 text-muted-foreground'}
            >
              {#if viewSyncStatus === 'error' && viewError !== undefined}
                <CloudExclamationPointIcon class="mt-0.5 size-4 shrink-0" />
                <p role="alert">{viewError}</p>
              {:else if viewSyncStatus === 'error'}
                <CloudExclamationPointIcon
                  class="size-4 shrink-0 text-destructive"
                />
                <span role="alert" class="text-destructive">Sync paused</span>
              {:else if viewSyncStatus === 'synced'}
                <CloudCheckIcon class="size-4 shrink-0" />
              {:else if viewSyncStatus === 'offline'}
                <CloudOffIcon class="size-4 shrink-0" />
              {:else}
                <RefreshCwIcon
                  class="size-4 shrink-0 motion-safe:animate-spin"
                />
              {/if}
              <span
                role="status"
                class={viewSyncStatus === 'error' ? 'sr-only' : undefined}
                >{syncStatusLabel}</span
              >
            </div>
            {#if viewSyncStatus === 'offline' || viewSyncStatus === 'error'}
              <Button
                variant="outline"
                size="lg"
                onclick={() => void account.retrySync()}>Retry</Button
              >
            {/if}
          </div>
          {#if viewSyncStatus !== 'error' && viewError !== undefined}
            <p role="alert" class="text-destructive">{viewError}</p>
          {/if}
        </div>
        <Dialog.Footer>
          <Button
            variant="outline"
            size="lg"
            disabled={account.busy}
            onclick={signOut}>Sign out</Button
          >
        </Dialog.Footer>
      {:else}
        {#if viewError !== undefined}
          <p role="alert" class="text-destructive">{viewError}</p>
        {/if}
        <div class="flex flex-col gap-2">
          <Button
            variant="outline"
            size="lg"
            disabled={account.busy}
            onclick={() => void account.signIn('google', resolve('/'))}
            >Continue with Google</Button
          >
          <Button
            variant="outline"
            size="lg"
            disabled={account.busy}
            onclick={() => void account.signIn('github', resolve('/'))}
            >Continue with GitHub</Button
          >
        </div>
      {/if}
    </Dialog.Content>
  </Dialog.Root>
{/if}
