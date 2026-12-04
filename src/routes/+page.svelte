<script lang="ts">
  import ChevronRightIcon from '@lucide/svelte/icons/chevron-right';
  import XIcon from '@lucide/svelte/icons/x';
  import type { Effect } from 'effect';
  import { onMount, tick } from 'svelte';
  import { toast } from 'svelte-sonner';
  import { replaceState } from '$app/navigation';
  import { resolve } from '$app/paths';
  import { page } from '$app/state';
  import { Button } from '#lib/components/ui/button/index.js';
  import { Checkbox } from '#lib/components/ui/checkbox/index.js';
  import { Input } from '#lib/components/ui/input/index.js';
  import { Textarea } from '#lib/components/ui/textarea/index.js';
  import type { Doc, Source } from '#lib/document.js';
  import { sourceFromHash } from '#lib/import/handoff.js';
  import { parseLink } from '#lib/import/link.js';
  import { pastedSource } from '#lib/import/paste.js';
  import {
    docKey,
    earlierKeys,
    sourceKey,
    type DocKey
  } from '#lib/library/key.js';
  import type {
    Entry as Listing,
    LibraryError,
    Removed,
    Saved
  } from '#lib/library/library.js';
  import { shareOf, type Anchor } from '#lib/reader/anchor.js';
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
  let editing = $state(false);
  let chosen = $state<readonly string[]>([]);
  const picked = $derived(listed.filter(({ id }) => chosen.includes(id)));
  const allChosen = $derived(picked.length === listed.length);
  const editingNow = $derived(editing && listed.length > 0);
  let editButton = $state<HTMLButtonElement | null>(null);
  let selectButton = $state<HTMLButtonElement | null>(null);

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
    if (listed.length === 0) editing = false;
  };

  const keyOf = async (source: Source) => {
    try {
      return await sourceKey(source);
    } catch {
      return undefined;
    }
  };

  const openSaved = async (requested: DocKey, source: Source) => {
    const found = await fromLibrary((library) =>
      library.open(requested, Date.now())
    );
    if (found !== undefined) return found;
    for (const key of await earlierKeys(source)) {
      const earlier = await fromLibrary((library) =>
        library.open(key, Date.now())
      );
      if (earlier !== undefined) {
        await fromLibrary((library) =>
          library.alias(requested, key, earlier.entry.id)
        );
        return earlier;
      }
    }
    return undefined;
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

  const open = async (source: Source, cleared: () => void = () => {}) => {
    const current = ++attempt;
    view = { kind: 'importing', title: pendingTitle(source) };
    const requested = await keyOf(source);
    const existing =
      requested === undefined ? undefined : await openSaved(requested, source);
    if (current !== attempt) return;
    if (existing !== undefined) {
      cleared();
      return read(existing.doc, existing);
    }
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
    if (current !== attempt) return;
    cleared();
    read(kept?.doc ?? outcome.doc, kept);
  };

  const clearText = () => {
    text = '';
    entry = 'choose';
  };

  const clearLink = () => {
    link = '';
    entry = 'choose';
  };

  const forgetError = () => {
    if (view.kind === 'form' && view.error !== undefined)
      view = { kind: 'form' };
  };

  const readClipboard = () => {
    try {
      return navigator.clipboard?.readText();
    } catch {
      return undefined;
    }
  };

  const pasteFrom = async (reading: Promise<string> | undefined) => {
    const current = ++attempt;
    const pasted = await Promise.resolve(reading).then(
      (value) => value ?? '',
      () => ''
    );
    if (current !== attempt) return;
    const source = pastedSource(pasted);
    if (source !== undefined) return open(source, () => (entry = 'choose'));
    entry = 'text';
    view = { kind: 'form' };
    await tick();
    textArea?.focus();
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

  const percent = (read: number) => `${String(Math.floor(read * 100))}%`;

  const savePlace = ({ entry: { key, id }, doc }: Saved) => {
    const share = shareOf(doc);
    return async (place: Anchor) =>
      (await fromLibrary((library) =>
        library.savePlace(key, id, place, share(place))
      )) ?? false;
  };

  const focusHome = async (key?: DocKey) => {
    await tick();
    const rows = [...(savedList?.querySelectorAll('li') ?? [])];
    const row = rows.find((item) => item.dataset.key === key) ?? rows[0];
    (row?.querySelector('button') ?? pasteButton)?.focus();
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
    removed: readonly Removed[],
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

  const undo = async (removed: readonly Removed[], byKeyboard: boolean) => {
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
    if (byKeyboard) await focusHome(removed[0]?.saved.entry.key);
  };

  const removedMessage = (removed: readonly Removed[]) =>
    removed.length === 1
      ? `Removed “${removed[0]!.saved.entry.title}”`
      : `Removed ${String(removed.length)}`;

  const remove = async (leaving: readonly Listing[], byKeyboard: boolean) => {
    const keys = new Set(leaving.map(({ key }) => key));
    listed = listed.filter((other) => !keys.has(other.key));
    editing = false;
    chosen = [];
    attempt++;
    view = { kind: 'form' };
    const removed = await fromLibrary((library) => library.remove(leaving));
    if (removed !== undefined && removed.length > 0) {
      offerRestore(toast, removedMessage(removed), 'Undo', removed, byKeyboard);
      return refreshList();
    }
    if (removed === undefined) toast.error(UNREMOVABLE);
    await refreshList();
    if (byKeyboard) await focusHome();
  };

  const startEditing = async () => {
    editing = true;
    chosen = [];
    await tick();
    selectButton?.focus();
  };

  const stopEditing = async () => {
    editing = false;
    chosen = [];
    await tick();
    editButton?.focus();
  };

  const pick = (id: string, checked: boolean) => {
    chosen = checked ? [...chosen, id] : chosen.filter((other) => other !== id);
  };

  const choose = (next: Entry) => {
    attempt++;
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
    const early = window.clausewiseEarly;
    early?.stop();
    if (early?.choice === 'link') entry = 'link';
    if (early?.choice === 'paste') void pasteFrom(early.pasted);
    void refreshList();
    if (fileInput !== null) {
      if (early?.choice === undefined || early.choice === 'file')
        openChosenFile(fileInput);
      else fileInput.value = '';
    }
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
    {#if !editingNow}
      <div class="flex flex-col gap-2">
        <input
          bind:this={fileInput}
          class="hidden"
          type="file"
          accept={ACCEPTED_FILES}
          aria-label="Choose file"
          onchange={(event) => openChosenFile(event.currentTarget)}
        />
        <Button
          bind:ref={pasteButton}
          variant="outline"
          size="lg"
          data-choice="paste"
          aria-expanded={entry === 'text'}
          onclick={() => void pasteFrom(readClipboard())}>Paste</Button
        >
        <Button
          variant="outline"
          size="lg"
          data-choice="link"
          aria-expanded={entry === 'link'}
          onclick={() => choose('link')}>Open link</Button
        >
        <Button
          variant="outline"
          size="lg"
          data-choice="file"
          onclick={() => {
            attempt++;
            fileInput?.click();
          }}>Choose file</Button
        >
      </div>

      {#if entry === 'text'}
        <form
          class="flex flex-col gap-2"
          onsubmit={(event) => {
            event.preventDefault();
            void open({ kind: 'text', text }, clearText);
          }}
        >
          <Textarea
            bind:ref={textArea}
            bind:value={text}
            oninput={forgetError}
            aria-label="Text"
          />
          {#if text !== ''}
            <div class="flex gap-2">
              <div class="grid flex-1">
                {#if text.trim() !== ''}
                  <Button type="submit" size="lg">Read text</Button>
                {/if}
              </div>
              <Button
                variant="ghost"
                size="icon-lg"
                aria-label="Clear"
                onclick={() => {
                  text = '';
                  forgetError();
                  textArea?.focus();
                }}><XIcon /></Button
              >
            </div>
          {/if}
        </form>
      {:else if entry === 'link'}
        <form
          class="flex flex-col gap-2"
          onsubmit={(event) => {
            event.preventDefault();
            void open({ kind: 'link', url: link }, clearLink);
          }}
        >
          <div class="flex gap-2">
            <div class="grid flex-1">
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
                oninput={forgetError}
              />
            </div>
            {#if link !== ''}
              <Button
                variant="ghost"
                size="icon-lg"
                aria-label="Clear"
                onclick={() => {
                  link = '';
                  forgetError();
                  linkInput?.focus();
                }}><XIcon /></Button
              >
            {/if}
          </div>
          {#if link.trim() !== ''}
            <Button type="submit" size="lg">Read link</Button>
          {/if}
        </form>
      {/if}

      {#if view.error !== undefined}
        <p role="alert" class="text-destructive">{view.error}</p>
      {/if}
    {/if}

    {#if listed.length > 0}
      <section class="flex flex-col gap-2 border-t pt-2">
        <div
          class={[
            'flex items-center gap-2',
            editingNow ? 'justify-between' : 'justify-end'
          ]}
        >
          {#if editingNow}
            <Button
              bind:ref={selectButton}
              variant="ghost"
              size="lg"
              onclick={() =>
                (chosen = allChosen ? [] : listed.map(({ id }) => id))}
              >{allChosen ? 'Select none' : 'Select all'}</Button
            >
            <div class="flex gap-2">
              {#if picked.length > 0}
                <Button
                  variant="destructive"
                  size="lg"
                  onclick={(event) => void remove(picked, event.detail === 0)}
                  >Remove {picked.length}</Button
                >
              {/if}
              <Button
                variant="ghost"
                size="lg"
                onclick={() => void stopEditing()}>Done</Button
              >
            </div>
          {:else}
            <Button
              bind:ref={editButton}
              variant="ghost"
              size="lg"
              onclick={() => void startEditing()}>Edit</Button
            >
          {/if}
        </div>
        <ul bind:this={savedList} class="flex flex-col">
          {#each listed as listing (listing.key)}
            <li class="grid" data-key={listing.key}>
              {#if editingNow}
                <label class="flex min-h-11 items-center gap-3 px-2.5">
                  <Checkbox
                    checked={chosen.includes(listing.id)}
                    onCheckedChange={(checked) => pick(listing.id, checked)}
                  />
                  <span class="line-clamp-2 leading-tight wrap-break-word"
                    >{listing.title}</span
                  >
                </label>
              {:else}
                <Button
                  variant="ghost"
                  size="lg"
                  aria-describedby={listing.read === undefined
                    ? undefined
                    : `${listing.key}-read`}
                  onclick={() => reopen(listing)}
                  ><span
                    class="line-clamp-2 w-full text-start leading-tight wrap-break-word whitespace-normal"
                    >{listing.title}</span
                  >{#if listing.read !== undefined}<span
                      id="{listing.key}-read"
                      aria-hidden="true"
                      class="text-muted-foreground"
                      >{percent(listing.read)}</span
                    >{/if}<ChevronRightIcon
                    class="text-muted-foreground"
                  /></Button
                >
              {/if}
            </li>
          {/each}
        </ul>
      </section>
    {/if}
  </main>
{:else}
  {#key attempt}
    <Reader
      title={view.kind === 'importing' ? view.title : view.doc.title}
      doc={view.kind === 'reading' ? view.doc : undefined}
      start={opened?.place}
      onclose={close}
      onplace={opened && savePlace(opened)}
      onremove={opened &&
        ((byKeyboard) => void remove([opened.entry], byKeyboard))}
    />
  {/key}
{/if}
