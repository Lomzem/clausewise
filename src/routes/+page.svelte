<script lang="ts">
  import { onMount } from 'svelte';
  import { replaceState } from '$app/navigation';
  import { resolve } from '$app/paths';
  import { page } from '$app/state';
  import { Button } from '#lib/components/ui/button/index.js';
  import { Input } from '#lib/components/ui/input/index.js';
  import { Skeleton } from '#lib/components/ui/skeleton/index.js';
  import { Textarea } from '#lib/components/ui/textarea/index.js';
  import type { Doc, Source } from '#lib/document.js';
  import { sourceFromHash } from '#lib/import/handoff.js';
  import { parseLink } from '#lib/import/link.js';

  type Entry = 'choose' | 'text' | 'link';
  type View =
    | { readonly kind: 'form'; readonly error?: string }
    | { readonly kind: 'importing'; readonly title: string }
    | { readonly kind: 'reading'; readonly doc: Doc };

  const UNOPENABLE = "This couldn't be opened.";
  const ACCEPTED_FILES =
    '.pdf,application/pdf,.epub,application/epub+zip,.txt,text/plain';

  let entry = $state<Entry>('choose');
  let view = $state<View>({ kind: 'form' });
  let text = $state('');
  let link = $state('');
  let fileInput = $state<HTMLInputElement | null>(null);
  let textArea = $state<HTMLTextAreaElement | null>(null);
  let linkInput = $state<HTMLInputElement | null>(null);
  let attempt = 0;

  const pendingTitle = (source: Source) => {
    switch (source.kind) {
      case 'text':
        return '';
      case 'link':
        return parseLink(source.url)?.hostname ?? source.url;
      case 'file':
        return source.file.name.replace(/\.txt$/i, '');
    }
  };

  const importOutcome = async (source: Source) => {
    try {
      const { runImport } = await import('#lib/import/index.js');
      return await runImport(source);
    } catch {
      return { ok: false, error: { message: UNOPENABLE } } as const;
    }
  };

  const open = async (source: Source) => {
    const current = ++attempt;
    view = { kind: 'importing', title: pendingTitle(source) };
    const outcome = await importOutcome(source);
    if (current !== attempt) return;
    view = outcome.ok
      ? { kind: 'reading', doc: outcome.doc }
      : { kind: 'form', error: outcome.error.message };
  };

  const close = () => {
    attempt++;
    view = { kind: 'form' };
  };

  const choose = (next: Entry) => {
    entry = entry === next ? 'choose' : next;
    view = { kind: 'form' };
  };

  const openChosenFile = (input: HTMLInputElement) => {
    const [file] = input.files ?? [];
    input.value = '';
    if (file !== undefined) void open({ kind: 'file', file });
  };

  const openHandoff = () => {
    const source = sourceFromHash(location.hash);
    if (source === undefined) return;
    replaceState(resolve('/'), page.state);
    void open(source);
  };

  $effect(() => {
    if (entry === 'text') textArea?.focus();
    if (entry === 'link') linkInput?.focus();
  });

  onMount(() => {
    if (fileInput !== null) openChosenFile(fileInput);
    openHandoff();
    addEventListener('hashchange', openHandoff);
    return () => removeEventListener('hashchange', openHandoff);
  });
</script>

<svelte:head>
  <title>{view.kind === 'reading' ? view.doc.title : 'clausewise'}</title>
</svelte:head>

<main class="mx-auto flex min-h-svh max-w-prose flex-col gap-4 p-6">
  {#if view.kind === 'form'}
    <div class="flex flex-col gap-2">
      <Button
        variant="outline"
        size="lg"
        aria-expanded={entry === 'text'}
        onclick={() => choose('text')}>Paste text</Button
      >
      <Button
        variant="outline"
        size="lg"
        aria-expanded={entry === 'link'}
        onclick={() => choose('link')}>Open link</Button
      >
      <Button variant="outline" size="lg" onclick={() => fileInput?.click()}
        >Choose file</Button
      >
      <input
        bind:this={fileInput}
        class="hidden"
        type="file"
        accept={ACCEPTED_FILES}
        aria-label="Choose file"
        onchange={(event) => openChosenFile(event.currentTarget)}
      />
    </div>

    {#if entry === 'text'}
      <form
        class="flex flex-col gap-2"
        onsubmit={(event) => {
          event.preventDefault();
          void open({ kind: 'text', text });
        }}
      >
        <Textarea bind:ref={textArea} bind:value={text} aria-label="Text" />
        {#if text.trim() !== ''}
          <Button type="submit" size="lg">Read text</Button>
        {/if}
      </form>
    {:else if entry === 'link'}
      <form
        class="flex flex-col gap-2"
        onsubmit={(event) => {
          event.preventDefault();
          void open({ kind: 'link', url: link });
        }}
      >
        <Input
          bind:ref={linkInput}
          bind:value={link}
          type="text"
          inputmode="url"
          autocapitalize="off"
          autocomplete="url"
          spellcheck={false}
          placeholder="https://"
          aria-label="Link"
        />
        {#if link.trim() !== ''}
          <Button type="submit" size="lg">Read link</Button>
        {/if}
      </form>
    {/if}

    {#if view.error !== undefined}
      <p role="alert" class="text-destructive">{view.error}</p>
    {/if}
  {:else}
    <div>
      <Button variant="ghost" size="lg" onclick={close}>Close</Button>
    </div>
    {#if view.kind === 'importing'}
      <article aria-busy="true" class="flex flex-col gap-4">
        {#if view.title !== ''}
          <h1 class="text-2xl font-semibold tracking-tight">{view.title}</h1>
        {/if}
        <div class="flex flex-col gap-2">
          <div class="grid h-4 w-full"><Skeleton /></div>
          <div class="grid h-4 w-full"><Skeleton /></div>
          <div class="grid h-4 w-11/12"><Skeleton /></div>
          <div class="grid h-4 w-2/3"><Skeleton /></div>
        </div>
      </article>
    {:else}
      <article class="flex flex-col gap-4">
        {#if view.doc.origin.kind !== 'text'}
          <h1 class="text-2xl font-semibold tracking-tight">
            {view.doc.title}
          </h1>
        {/if}
        {#each view.doc.sections as section, index (index)}
          <section class="flex flex-col gap-3">
            {#if section.title !== undefined}
              <h2 class="text-xl font-semibold tracking-tight">
                {section.title}
              </h2>
            {/if}
            {#each section.paragraphs as paragraph, at (at)}
              <p>{paragraph}</p>
            {/each}
          </section>
        {/each}
      </article>
    {/if}
  {/if}
</main>
