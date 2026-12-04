<script lang="ts">
  import ChevronRightIcon from '@lucide/svelte/icons/chevron-right';
  import type { Effect } from 'effect';
  import { onMount, tick } from 'svelte';
  import { toast } from 'svelte-sonner';
  import { replaceState } from '$app/navigation';
  import { resolve } from '$app/paths';
  import { page } from '$app/state';
  import { Button } from '#lib/components/ui/button/index.js';
  import { Input } from '#lib/components/ui/input/index.js';
  import { Textarea } from '#lib/components/ui/textarea/index.js';
  import type { Doc, Source } from '#lib/document.js';
  import { sourceFromHash } from '#lib/import/handoff.js';
  import { parseLink } from '#lib/import/link.js';
  import { docKey, sourceKey } from '#lib/library/key.js';
  import type {
    Entry as Listing,
    LibraryError,
    Removed,
    Saved
  } from '#lib/library/library.js';
  import type { Anchor } from '#lib/reader/anchor.js';
  import Reader from '#lib/reader/reader.svelte';

  type Entry = 'choose' | 'text' | 'link';
  type View =
    | { readonly kind: 'form'; readonly error?: string }
    | { readonly kind: 'importing'; readonly title: string }
    | {
        readonly kind: 'reading';
        readonly doc: Doc;
        readonly saved: Saved | undefined;
      };
  type Library = typeof import('#lib/library/library.js');

  const UNOPENABLE = "This couldn't be opened.";
  const UNREMOVABLE = "This couldn't be removed.";
  const UNRESTORABLE = "This couldn't be restored.";
  const TOAST_MS = 5000;
  const ACCEPTED_FILES =
    '.pdf,application/pdf,.epub,application/epub+zip,.txt,text/plain';

  let entry = $state<Entry>('choose');
  let view = $state<View>({ kind: 'form' });
  let listed = $state<readonly Listing[]>([]);
  const opened = $derived(view.kind === 'reading' ? view.saved : undefined);
  let text = $state('');
  let link = $state('');
  let fileInput = $state<HTMLInputElement | null>(null);
  let textArea = $state<HTMLTextAreaElement | null>(null);
  let linkInput = $state<HTMLInputElement | null>(null);
  let pasteButton = $state<HTMLButtonElement | null>(null);
  let savedList = $state<HTMLUListElement | null>(null);
  let attempt = $state(0);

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

  let loadedLibrary: Library | undefined;

  const fromLibrary = async <A>(
    use: (library: Library) => Effect.Effect<A, LibraryError>
  ) => {
    try {
      const loaded = (loadedLibrary ??=
        await import('#lib/library/library.js'));
      return await loaded.run(use(loaded));
    } catch {
      return undefined;
    }
  };

  const refreshList = async () => {
    listed = (await fromLibrary((library) => library.list)) ?? listed;
  };

  const keyOf = async (source: Source) => {
    try {
      return await sourceKey(source);
    } catch {
      return undefined;
    }
  };

  const read = (doc: Doc, saved: Saved | undefined) => {
    view = { kind: 'reading', doc, saved };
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
    const requested = await keyOf(source);
    const existing =
      requested === undefined
        ? undefined
        : await fromLibrary((library) => library.open(requested, Date.now()));
    if (current !== attempt) return;
    if (existing !== undefined) return read(existing.doc, existing);
    const outcome = await importOutcome(source);
    if (current !== attempt) return;
    if (!outcome.ok) {
      view = { kind: 'form', error: outcome.error.message };
      return;
    }
    const kept =
      requested === undefined
        ? undefined
        : await fromLibrary((library) =>
            library.keep(
              docKey(outcome.doc, requested),
              requested,
              outcome.doc,
              Date.now()
            )
          );
    if (current === attempt) read(kept?.doc ?? outcome.doc, kept);
  };

  const reopen = async ({ key, title, kind }: Listing) => {
    const current = ++attempt;
    view = { kind: 'importing', title: kind === 'text' ? '' : title };
    const existing = await fromLibrary((library) =>
      library.openSaved(key, Date.now())
    );
    if (current !== attempt) return;
    if (existing !== undefined) return read(existing.doc, existing);
    view = { kind: 'form', error: UNOPENABLE };
    void refreshList();
  };

  const close = () => {
    attempt++;
    view = { kind: 'form' };
    void refreshList();
  };

  const savePlace =
    ({ key, id }: Listing) =>
    async (place: Anchor) =>
      (await fromLibrary((library) => library.savePlace(key, id, place))) !==
      undefined;

  const focusHome = async () => {
    await tick();
    (savedList?.querySelector('button') ?? pasteButton)?.focus();
  };

  const toastActions = () =>
    document.querySelectorAll<HTMLElement>('[data-sonner-toast] [data-button]');

  const focusNewAction = async (before: ReadonlySet<HTMLElement>) => {
    for (let frame = 0; frame < 10; frame += 1) {
      await new Promise(requestAnimationFrame);
      const action = [...toastActions()].find((button) => !before.has(button));
      if (action !== undefined) {
        action.focus();
        return action;
      }
    }
  };

  const offerRestore = (
    show: typeof toast.error,
    message: string,
    label: string,
    removed: Removed,
    byKeyboard: boolean
  ) => {
    let shown: Element | null | undefined;
    const leave = () => {
      const focused = document.activeElement;
      if (byKeyboard && (focused === document.body || shown?.contains(focused)))
        void focusHome();
    };
    const before = new Set(toastActions());
    show(message, {
      duration: TOAST_MS,
      action: { label, onClick: () => void undo(removed, byKeyboard) },
      onAutoClose: leave,
      onDismiss: leave
    });
    if (byKeyboard)
      void focusNewAction(before).then(
        (focused) => (shown = focused?.closest('[data-sonner-toast]'))
      );
  };

  const undo = async (removed: Removed, byKeyboard: boolean) => {
    const restored = await fromLibrary((library) => library.restore(removed));
    if (restored === undefined)
      return offerRestore(
        toast.error,
        UNRESTORABLE,
        'Retry',
        removed,
        byKeyboard
      );
    await refreshList();
    if (byKeyboard) await focusHome();
  };

  const remove = async ({ key, id }: Listing, byKeyboard: boolean) => {
    listed = listed.filter((other) => other.key !== key);
    attempt++;
    view = { kind: 'form' };
    const removed = await fromLibrary((library) => library.remove(key, id));
    if (removed?.saved !== undefined)
      return offerRestore(toast, 'Removed', 'Undo', removed, byKeyboard);
    if (removed === undefined) toast.error(UNREMOVABLE);
    await refreshList();
    if (byKeyboard) await focusHome();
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
    void refreshList();
    if (fileInput !== null) openChosenFile(fileInput);
    openHandoff();
    addEventListener('hashchange', openHandoff);
    return () => removeEventListener('hashchange', openHandoff);
  });
</script>

<svelte:head>
  <title>{view.kind === 'reading' ? view.doc.title : 'clausewise'}</title>
</svelte:head>

{#if view.kind === 'form'}
  <main class="mx-auto flex min-h-svh max-w-prose flex-col gap-4 p-6">
    <div class="flex flex-col gap-2">
      <Button
        bind:ref={pasteButton}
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

    {#if listed.length > 0}
      <ul bind:this={savedList} class="flex flex-col border-t pt-2">
        {#each listed as listing (listing.key)}
          <li class="grid">
            <Button variant="ghost" size="lg" onclick={() => reopen(listing)}
              ><span
                class="line-clamp-2 w-full text-start leading-tight wrap-break-word whitespace-normal"
                >{listing.title}</span
              ><ChevronRightIcon class="text-muted-foreground" /></Button
            >
          </li>
        {/each}
      </ul>
    {/if}
  </main>
{:else}
  {#key attempt}
    <Reader
      title={view.kind === 'importing' ? view.title : view.doc.title}
      doc={view.kind === 'reading' ? view.doc : undefined}
      start={opened?.place}
      onclose={close}
      onplace={opened && savePlace(opened.entry)}
      onremove={opened &&
        ((byKeyboard) => void remove(opened.entry, byKeyboard))}
    />
  {/key}
{/if}
