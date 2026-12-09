<script lang="ts">
  import './layout.css';
  import geistLatin from '@fontsource-variable/geist/files/geist-latin-wght-normal.woff2?url';
  import geistMonoLatin from '@fontsource-variable/geist-mono/files/geist-mono-latin-wght-normal.woff2?url';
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

<svelte:head>
  <link
    rel="preload"
    as="font"
    type="font/woff2"
    href={geistLatin}
    crossorigin="anonymous"
  />
  <link
    rel="preload"
    as="font"
    type="font/woff2"
    href={geistMonoLatin}
    crossorigin="anonymous"
  />
</svelte:head>

{@render children()}
{#if Toaster !== undefined}
  <Toaster
    theme="system"
    position="bottom-center"
    mobileOffset={{ bottom: 'max(16px, env(safe-area-inset-bottom))' }}
  />
{/if}
