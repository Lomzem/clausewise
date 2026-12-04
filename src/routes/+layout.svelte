<script lang="ts">
  import './layout.css';
  import { onMount } from 'svelte';
  import type { LayoutProps } from './$types';

  let { children }: LayoutProps = $props();
  let Toaster = $state<typeof import('svelte-sonner').Toaster>();

  onMount(() => {
    import('svelte-sonner').then(
      (sonner) => (Toaster = sonner.Toaster),
      () => {}
    );
  });
</script>

{@render children()}
{#if Toaster !== undefined}
  <Toaster
    theme="system"
    position="bottom-center"
    mobileOffset={{ bottom: 'max(16px, env(safe-area-inset-bottom))' }}
  />
{/if}
