<script lang="ts">
  import { resolve } from '$app/paths';
  import { Button } from '#lib/components/ui/button/index.js';
  import * as Sheet from '#lib/components/ui/sheet/index.js';
  import type { AccountController } from './account.svelte';

  let { account }: { readonly account: AccountController } = $props();
  let open = $state(false);

  const label = $derived(
    account.status === 'signed-in' ? 'Account' : 'Sign in'
  );

  const signOut = async () => {
    await account.signOut();
    open = false;
  };
</script>

{#if account.configured}
  <div class="flex justify-end">
    <Button
      variant="ghost"
      size="lg"
      disabled={account.status === 'loading'}
      onclick={() => (open = true)}>{label}</Button
    >
  </div>

  <Sheet.Root bind:open>
    <Sheet.Content side="bottom">
      <Sheet.Header>
        <Sheet.Title>{label}</Sheet.Title>
      </Sheet.Header>
      {#if account.status === 'signed-in' && account.user !== null}
        <div class="flex flex-col gap-1 px-4">
          {#if account.user.name}
            <p class="font-medium">{account.user.name}</p>
          {/if}
          <p class="text-muted-foreground">{account.user.email}</p>
        </div>
        {#if account.error !== undefined}
          <p role="alert" class="px-4 text-destructive">{account.error}</p>
        {/if}
        <Sheet.Footer>
          <Button
            variant="outline"
            size="lg"
            disabled={account.busy}
            onclick={() => void signOut()}>Sign out</Button
          >
        </Sheet.Footer>
      {:else}
        {#if account.error !== undefined}
          <p role="alert" class="px-4 text-destructive">{account.error}</p>
        {/if}
        <Sheet.Footer>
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
        </Sheet.Footer>
      {/if}
    </Sheet.Content>
  </Sheet.Root>
{/if}
