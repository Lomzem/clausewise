<script lang="ts">
  import ChevronRightIcon from '@lucide/svelte/icons/chevron-right';
  import ClipboardPasteIcon from '@lucide/svelte/icons/clipboard-paste';
  import FileIcon from '@lucide/svelte/icons/file';
  import FileTextIcon from '@lucide/svelte/icons/file-text';
  import FileUpIcon from '@lucide/svelte/icons/file-up';
  import LinkIcon from '@lucide/svelte/icons/link';
  import XIcon from '@lucide/svelte/icons/x';
  import type { Effect } from 'effect';
  import { onMount, tick } from 'svelte';
  import { toast } from 'svelte-sonner';
  import { replaceState } from '$app/navigation';
  import { resolve } from '$app/paths';
  import { page } from '$app/state';
  import { Button } from '#lib/components/ui/button/index.js';
  import { Checkbox } from '#lib/components/ui/checkbox/index.js';
  import * as Dialog from '#lib/components/ui/dialog/index.js';
  import { Input } from '#lib/components/ui/input/index.js';
  import { Textarea } from '#lib/components/ui/textarea/index.js';
  import {
    clearClosedCheckpoint,
    forgetCheckpoint,
    forgetClosedCheckpoint,
    markCheckpointClosed,
    readCheckpoint,
    saveCheckpoint
  } from '#lib/checkpoint.js';
  import type { Doc, Source } from '#lib/document.js';
  import {
    clearDraftField,
    clearHandoff,
    editDraftField,
    finishSubmittedField,
    loadDrafts,
    loadHandoff,
    saveHandoff,
    stageHandoff,
    unstageHandoff,
    type DraftKind,
    type FormDrafts,
    type PendingHandoff,
    type StagedHandoff
  } from '#lib/drafts.js';
  import { sourceFromHash } from '#lib/import/handoff.js';
  import { parseLink } from '#lib/import/link.js';
  import { pastedSource } from '#lib/import/paste.js';
  import {
    loadLibraryIndex,
    optimisticRemove,
    optimisticRestore,
    optimisticUpdateRead,
    optimisticUpsert,
    saveLibraryIndex
  } from '#lib/library/index-cache.js';
  import {
    docKey,
    earlierKeys,
    sourceKey,
    type DocKey
  } from '#lib/library/key.js';
  import type {
    Entry as Listing,
    LibraryError,
    Outcome,
    Removed,
    Saved
  } from '#lib/library/library.js';
  import {
    openLibraryChannel,
    type LibraryChannel
  } from '#lib/library/sync.js';
  import { readPercent, type Anchor } from '#lib/reader/anchor.js';
  import { warmLayout } from '#lib/reader/layouter.js';
  import Reader from '#lib/reader/reader.svelte';
  import AccountDialog from '#lib/sync/account-dialog.svelte';
  import { AccountController } from '#lib/sync/account.svelte.js';

  type Entry = 'choose' | 'text' | 'link';
  type View =
    | { readonly kind: 'form'; readonly error?: string }
    | { readonly kind: 'importing'; readonly title: string }
    | {
        readonly kind: 'reading';
        readonly doc: Doc;
        readonly saved: Saved | undefined;
        readonly retrySave?: (() => void) | undefined;
      };
  type Library = typeof import('#lib/library/library.js');

  const UNLOADABLE = "Library couldn't load.";
  const UNOPENABLE = "This couldn't be opened.";
  const UNREMOVABLE = "This couldn't be removed.";
  const UNRESTORABLE = "This couldn't be restored.";
  const UNSAVED = "This couldn't be saved.";
  const NOT_LOADED = { ok: false, error: undefined } as const;
  const TOAST_MS = 5000;
  const ACCEPTED_FILES =
    '.pdf,application/pdf,.epub,application/epub+zip,.txt,text/plain';

  const isBrowser = typeof window !== 'undefined';
  const initialDrafts = isBrowser
    ? loadDrafts()
    : { text: '', link: '', active: undefined };
  const initialHandoff = isBrowser ? loadHandoff() : undefined;
  const earlyInit = isBrowser ? window.clausewiseEarly : undefined;
  const hasHashInit = isBrowser && sourceFromHash(location.hash) !== undefined;
  const shouldRestoreForm =
    isBrowser &&
    earlyInit?.choice === undefined &&
    earlyInit?.resume !== true &&
    !hasHashInit;
  const initialForm: FormDrafts =
    shouldRestoreForm && initialHandoff !== undefined
      ? stageHandoff(
          {
            text: initialDrafts.text,
            link: initialDrafts.link,
            staged: undefined
          },
          initialHandoff
        )
      : {
          text: initialDrafts.text,
          link: initialDrafts.link,
          staged: undefined
        };
  const initialEntry: Entry = !isBrowser
    ? 'choose'
    : earlyInit?.choice === 'link'
      ? 'link'
      : shouldRestoreForm && initialHandoff !== undefined
        ? initialHandoff.kind
        : shouldRestoreForm && initialDrafts.active !== undefined
          ? initialDrafts.active
          : 'choose';

  let entry = $state<Entry>(initialEntry);
  let view = $state<View>({ kind: 'form' });
  let listed = $state<readonly Listing[]>(isBrowser ? loadLibraryIndex() : []);
  let listLoaded = $state(false);
  let listFailed = $state(false);
  let savingRetry = $state(false);
  let confirmRemoveAll = $state(false);
  let confirmRemoveCount = $state(0);
  const opened = $derived(view.kind === 'reading' ? view.saved : undefined);
  let text = $state(initialForm.text);
  let link = $state(initialForm.link);
  let stagedHandoff = $state<StagedHandoff | undefined>(initialForm.staged);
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
  let channel: LibraryChannel | undefined;
  let activeHandoff: PendingHandoff | undefined;
  let latestRead: { readonly key: DocKey; readonly read: number } | undefined;
  let pendingRestore: Promise<void> | undefined;
  let removeEpoch = 0;
  const account = new AccountController();

  const notifyLibrary = () => channel?.notify();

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
  ): Promise<Outcome<A> | typeof NOT_LOADED> => {
    try {
      const loaded = (loadedLibrary ??=
        await import('#lib/library/library.js'));
      return await loaded.run(use(loaded));
    } catch {
      return NOT_LOADED;
    }
  };

  const refreshList = async () => {
    const found = await fromLibrary((library) => library.list);
    if (found.ok) {
      listed = found.value;
      saveLibraryIndex(found.value);
      listLoaded = true;
      listFailed = false;
    } else if (!listLoaded) {
      listed = [];
      listFailed = true;
    }
    if (listed.length === 0) {
      editing = false;
      confirmRemoveAll = false;
    } else if (!allChosen || picked.length <= 1) {
      confirmRemoveAll = false;
    } else if (confirmRemoveAll) {
      confirmRemoveCount = picked.length;
    }
  };

  const checkpoint = (
    { entry: { key, id } }: Saved,
    place: Anchor,
    read?: number
  ) => saveCheckpoint(key, id, place, read);

  const unsaved = (retry: () => void) =>
    toast.error(UNSAVED, {
      id: UNSAVED,
      duration: TOAST_MS,
      action: { label: 'Retry', onClick: retry }
    });

  const keyOf = async (source: Source) => {
    try {
      return await sourceKey(source);
    } catch {
      return undefined;
    }
  };

  const openSaved = async (
    requested: DocKey,
    source: Source
  ): Promise<Saved | undefined> => {
    const found = await fromLibrary((library) =>
      library.open(requested, Date.now())
    );
    if (found.ok && found.value !== undefined) return found.value;
    for (const key of await earlierKeys(source)) {
      const earlier = await fromLibrary((library) =>
        library.open(key, Date.now())
      );
      if (earlier.ok && earlier.value !== undefined) {
        const { id } = earlier.value.entry;
        const syncWrite = account.prepareAlias(requested, key);
        await fromLibrary((library) =>
          library.alias(requested, key, id, syncWrite)
        );
        if (syncWrite !== undefined) account.flushAfterLocalWrite();
        return earlier.value;
      }
    }
    return undefined;
  };

  const read = (doc: Doc, saved: Saved | undefined, retrySave?: () => void) => {
    savingRetry = false;
    latestRead = undefined;
    view = { kind: 'reading', doc, saved, retrySave };
    if (saved === undefined) forgetCheckpoint();
    else
      checkpoint(
        saved,
        saved.place ?? { index: 0, offset: 0 },
        saved.entry.read
      );
  };

  const importOutcome = async (source: Source) => {
    try {
      const { runImport } = await import('#lib/import/index.js');
      return await runImport(source);
    } catch {
      return { ok: false, error: { message: UNOPENABLE } } as const;
    }
  };

  const cacheEntry = (saved: Listing) => {
    listed = optimisticUpsert(listed, saved);
    saveLibraryIndex(listed);
  };

  const open = async (
    source: Source,
    cleared: () => void = () => {},
    onImportError?: () => void
  ) => {
    const current = ++attempt;
    toast.dismiss(UNSAVED);
    view = { kind: 'importing', title: pendingTitle(source) };
    let requested = await keyOf(source);
    const existing =
      requested === undefined ? undefined : await openSaved(requested, source);
    if (current !== attempt) return;
    if (existing !== undefined) {
      cleared();
      cacheEntry(existing.entry);
      notifyLibrary();
      return read(existing.doc, existing);
    }
    const outcome = await importOutcome(source);
    if (current !== attempt) return;
    if (!outcome.ok) {
      onImportError?.();
      view = { kind: 'form', error: outcome.error.message };
      return;
    }
    const { doc } = outcome;
    const keep = async () => {
      const key = requested ?? (await keyOf(source));
      if (key === undefined) return NOT_LOADED;
      requested = key;
      const canonical = docKey(doc, key);
      const now = Date.now();
      const syncWrite = await account.prepareKeep(canonical, key, doc, now);
      return fromLibrary((library) =>
        library.keep(canonical, key, doc, now, syncWrite)
      );
    };
    const kept = requested === undefined ? NOT_LOADED : await keep();
    if (current !== attempt) return;
    if (kept.ok) {
      cleared();
      cacheEntry(kept.value.entry);
      notifyLibrary();
      account.flushAfterLocalWrite();
      return read(kept.value.doc, kept.value);
    }
    let retrying = false;
    const retry = async () => {
      if (retrying || current !== attempt) return;
      retrying = true;
      savingRetry = true;
      try {
        const again = await keep();
        if (current !== attempt) return;
        if (!again.ok) return unsaved(() => void retry());
        cleared();
        toast.dismiss(UNSAVED);
        cacheEntry(again.value.entry);
        notifyLibrary();
        account.flushAfterLocalWrite();
        if (view.kind === 'reading') {
          checkpoint(
            again.value,
            { index: 0, offset: 0 },
            again.value.entry.read
          );
          view = { ...view, saved: again.value, retrySave: undefined };
        }
      } finally {
        retrying = false;
        if (current === attempt) savingRetry = false;
      }
    };
    read(doc, undefined, () => void retry());
    unsaved(() => void retry());
  };

  const currentDrafts = (): FormDrafts => ({
    text,
    link,
    staged: stagedHandoff
  });

  const applyDrafts = (next: FormDrafts) => {
    text = next.text;
    link = next.link;
    stagedHandoff = next.staged;
  };

  const clearSubmitted = (
    kind: DraftKind,
    submitted: string,
    fromHandoff: boolean
  ) => {
    const result = finishSubmittedField(
      currentDrafts(),
      kind,
      submitted,
      fromHandoff
    );
    applyDrafts(result.drafts);
    if (result.cleared) entry = 'choose';
  };

  const stageHandoffInForm = (source: PendingHandoff) => {
    applyDrafts(stageHandoff(currentDrafts(), source));
    entry = source.kind;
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
    if (existing.ok && existing.value !== undefined) {
      cacheEntry(existing.value.entry);
      notifyLibrary();
      return read(existing.value.doc, existing.value);
    }
    view = { kind: 'form', error: UNOPENABLE };
    void refreshList();
  };

  const resume = async () => {
    try {
      const last = readCheckpoint();
      if (last === undefined) return;
      const current = ++attempt;
      view = { kind: 'importing', title: '' };
      const existing = await fromLibrary((library) =>
        library.openSaved(last.key, Date.now())
      );
      if (current !== attempt) return;
      if (existing.ok && existing.value?.entry.id === last.id) {
        const resumedEntry = { ...existing.value.entry, read: last.read };
        cacheEntry(resumedEntry);
        notifyLibrary();
        read(existing.value.doc, {
          ...existing.value,
          entry: resumedEntry,
          place: last.place
        });
        return;
      }
      if (existing.ok) forgetCheckpoint();
      view = { kind: 'form' };
    } finally {
      await tick();
      delete document.documentElement.dataset.resuming;
    }
  };

  const close = (settled?: Promise<void>) => {
    const closing = view.kind === 'reading' ? view.saved?.entry : undefined;
    const closingHandoff =
      view.kind === 'reading' &&
      view.saved === undefined &&
      activeHandoff !== undefined
        ? activeHandoff
        : undefined;
    savingRetry = false;
    attempt++;
    account.flushRemotePlace();
    const finish = () => {
      if (closing !== undefined)
        forgetClosedCheckpoint(closing.key, closing.id);
      if (view.kind === 'form') toast.dismiss(UNSAVED);
      void refreshList();
    };
    if (closing !== undefined) {
      const nextRead =
        latestRead?.key === closing.key ? latestRead.read : closing.read;
      listed = optimisticUpdateRead(listed, closing, nextRead, !listLoaded);
      saveLibraryIndex(listed);
    }
    latestRead = undefined;
    if (closingHandoff !== undefined) {
      stageHandoffInForm(closingHandoff);
      activeHandoff = undefined;
    }
    view = { kind: 'form' };
    if (closing === undefined || settled === undefined) {
      if (closing !== undefined) forgetCheckpoint();
      finish();
    } else {
      markCheckpointClosed(closing.key, closing.id);
      void settled.finally(finish);
    }
  };

  const percent = (read: number) => `${String(readPercent(read))}%`;

  const savePlace = (saved: Saved) => {
    const {
      entry: { key, id }
    } = saved;
    const reader = attempt;
    let latest: { readonly place: Anchor; readonly read: number } | undefined;
    let warned = false;
    const save = async (place: Anchor, read: number): Promise<boolean> => {
      latest = { place, read };
      if (reader === attempt) {
        latestRead = { key, read };
        checkpoint(saved, place, read);
      }
      const written = await fromLibrary((library) =>
        library.savePlace(key, id, place, read)
      );
      if (written.ok) {
        if (warned && reader === attempt) toast.dismiss(UNSAVED);
        warned = false;
        if (written.value) {
          listed = optimisticUpdateRead(listed, saved.entry, read, !listLoaded);
          saveLibraryIndex(listed);
          notifyLibrary();
          account.noteRemotePlace(key, place, read);
        }
        return written.value;
      }
      if (!warned && reader === attempt) {
        warned = true;
        unsaved(() => {
          warned = false;
          if (reader === attempt && latest !== undefined)
            void save(latest.place, latest.read);
        });
      }
      return false;
    };
    return save;
  };

  const onplace = $derived(opened && savePlace(opened));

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
    const { entries, addedIds } = optimisticRestore(listed, removed);
    listed = entries;
    saveLibraryIndex(listed);
    const previousRestore = pendingRestore;
    const startedRemoveEpoch = removeEpoch;
    let finishRestore!: () => void;
    const currentRestore = new Promise<void>((resolve) => {
      finishRestore = resolve;
    });
    pendingRestore = currentRestore;
    try {
      await previousRestore;
      const syncWrite = await account.prepareRestore(removed);
      const restored = await fromLibrary((library) =>
        library.restore(removed, syncWrite)
      );
      if (!restored.ok) {
        listed = optimisticRemove(listed, addedIds);
        saveLibraryIndex(listed);
        if (removeEpoch === startedRemoveEpoch) void refreshList();
        offerRestore(toast.error, UNRESTORABLE, 'Retry', removed, byKeyboard);
        return;
      }
      if (restored.value > 0) {
        notifyLibrary();
        account.flushAfterLocalWrite();
      }
      if (removeEpoch === startedRemoveEpoch) {
        await refreshList();
        if (byKeyboard) await focusHome(removed[0]?.saved.entry.key);
      }
    } finally {
      finishRestore();
      if (pendingRestore === currentRestore) pendingRestore = undefined;
    }
  };

  const removedMessage = (removed: readonly Removed[]) =>
    removed.length === 1
      ? `Removed “${removed[0]!.saved.entry.title}”`
      : `Removed ${String(removed.length)}`;

  const remove = async (leaving: readonly Listing[], byKeyboard: boolean) => {
    removeEpoch += 1;
    const waitForRestore = pendingRestore;
    const ids = new Set(leaving.map(({ id }) => id));
    listed = optimisticRemove(listed, ids);
    saveLibraryIndex(listed);
    editing = false;
    confirmRemoveAll = false;
    chosen = [];
    attempt++;
    forgetCheckpoint();
    toast.dismiss(UNSAVED);
    view = { kind: 'form' };
    if (waitForRestore !== undefined) await waitForRestore;
    const syncWrite = account.prepareRemove();
    const removed = await fromLibrary((library) =>
      library.remove(leaving, syncWrite)
    );
    if (removed.ok && removed.value.length > 0) {
      notifyLibrary();
      account.flushAfterLocalWrite();
      offerRestore(
        toast,
        removedMessage(removed.value),
        'Undo',
        removed.value,
        byKeyboard
      );
      return refreshList();
    }
    if (!removed.ok) toast.error(UNREMOVABLE);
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
    confirmRemoveAll = false;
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
    if (source === undefined || source.kind === 'file') return;
    applyDrafts(unstageHandoff(currentDrafts()));
    const pending: PendingHandoff = source;
    activeHandoff = pending;
    const staged = saveHandoff(pending);
    if (staged) replaceState(resolve('/'), page.state);
    void open(
      pending,
      () => {
        clearHandoff();
        if (activeHandoff === pending) activeHandoff = undefined;
        if (!staged && location.hash !== '')
          replaceState(resolve('/'), page.state);
      },
      () => {
        stageHandoffInForm(pending);
        if (activeHandoff === pending) activeHandoff = undefined;
      }
    );
  };

  $effect(() => {
    if (entry === 'text') textArea?.focus();
    if (entry === 'link') linkInput?.focus();
  });

  onMount(() => {
    const early = window.clausewiseEarly;
    early?.stop();
    clearClosedCheckpoint();
    const hasFile = (fileInput?.files?.length ?? 0) > 0;
    const resuming = early?.resume === true && early.choice === undefined;
    if (early?.choice === 'paste') void pasteFrom(early.pasted);
    if (resuming) void resume();
    else delete document.documentElement.dataset.resuming;
    if (hasFile && (early?.choice === undefined || early.choice === 'file')) {
      applyDrafts(unstageHandoff(currentDrafts()));
      entry = 'choose';
    }
    void refreshList();
    if (typeof requestIdleCallback === 'function')
      requestIdleCallback(warmLayout);
    else setTimeout(warmLayout);
    if (fileInput !== null) {
      if (early?.choice === undefined || early.choice === 'file')
        openChosenFile(fileInput);
      else fileInput.value = '';
    }
    openHandoff();
    void account.init({ onLibraryChanged: () => void refreshList() });
    channel = openLibraryChannel(() => void refreshList());
    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        void refreshList();
        if (
          account.syncStatus === 'offline' ||
          account.syncStatus === 'error'
        ) {
          void account.retrySync();
        } else {
          account.flushAfterLocalWrite();
        }
      } else if (document.visibilityState === 'hidden') {
        account.flushRemotePlace();
      }
    };
    const onOnline = () => {
      account.handleOnline();
    };
    const onOffline = () => {
      account.handleOffline();
    };
    addEventListener('hashchange', openHandoff);
    addEventListener('online', onOnline);
    addEventListener('offline', onOffline);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      removeEventListener('hashchange', openHandoff);
      removeEventListener('online', onOnline);
      removeEventListener('offline', onOffline);
      document.removeEventListener('visibilitychange', onVisibility);
      channel?.close();
      channel = undefined;
      void account.destroy();
    };
  });
</script>

<svelte:head>
  <title>{view.kind === 'reading' ? view.doc.title : 'clausewise'}</title>
</svelte:head>

{#if view.kind === 'form'}
  <main class="mx-auto flex min-h-svh max-w-prose flex-col gap-4 p-6">
    {#if !editingNow}
      <AccountDialog {account} />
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
          onclick={() => void pasteFrom(readClipboard())}
        >
          <span class="flex w-full items-center gap-2.5">
            <ClipboardPasteIcon class="shrink-0 text-muted-foreground" />
            <span>Paste</span>
          </span>
        </Button>
        <Button
          variant="outline"
          size="lg"
          data-choice="link"
          aria-expanded={entry === 'link'}
          onclick={() => choose('link')}
        >
          <span class="flex w-full items-center gap-2.5">
            <LinkIcon class="shrink-0 text-muted-foreground" />
            <span>Open link</span>
          </span>
        </Button>
        <Button
          variant="outline"
          size="lg"
          data-choice="file"
          onclick={() => {
            attempt++;
            fileInput?.click();
          }}
        >
          <span class="flex w-full items-center gap-2.5">
            <FileUpIcon class="shrink-0 text-muted-foreground" />
            <span class="flex flex-1 items-center justify-between gap-2">
              <span>Choose file</span>
              <span class="text-xs text-muted-foreground">PDF, EPUB, TXT</span>
            </span>
          </span>
        </Button>
      </div>

      {#if entry === 'text'}
        <form
          class="flex flex-col gap-2"
          onsubmit={(event) => {
            event.preventDefault();
            const submitted = text;
            const fromHandoff = stagedHandoff?.kind === 'text';
            void open({ kind: 'text', text: submitted }, () =>
              clearSubmitted('text', submitted, fromHandoff)
            );
          }}
        >
          <Textarea
            bind:ref={textArea}
            bind:value={text}
            oninput={(event) => {
              applyDrafts(
                editDraftField(
                  currentDrafts(),
                  'text',
                  event.currentTarget.value
                )
              );
              forgetError();
            }}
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
                  applyDrafts(clearDraftField(currentDrafts(), 'text'));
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
            const submitted = link;
            const fromHandoff = stagedHandoff?.kind === 'link';
            void open({ kind: 'link', url: submitted }, () =>
              clearSubmitted('link', submitted, fromHandoff)
            );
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
                oninput={(event) => {
                  applyDrafts(
                    editDraftField(
                      currentDrafts(),
                      'link',
                      event.currentTarget.value
                    )
                  );
                  forgetError();
                }}
              />
            </div>
            {#if link !== ''}
              <Button
                variant="ghost"
                size="icon-lg"
                aria-label="Clear"
                onclick={() => {
                  applyDrafts(clearDraftField(currentDrafts(), 'link'));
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

    {#if listFailed}
      <section class="flex items-center justify-between gap-2 border-t pt-2">
        <p role="alert" class="text-destructive">{UNLOADABLE}</p>
        <Button variant="outline" size="lg" onclick={() => void refreshList()}
          >Retry</Button
        >
      </section>
    {/if}

    {#if listed.length > 0}
      <section class="flex flex-col gap-2 border-t pt-2">
        <div class="flex items-center justify-between gap-2">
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
                  onclick={(event) => {
                    if (allChosen && picked.length > 1) {
                      confirmRemoveCount = picked.length;
                      confirmRemoveAll = true;
                      return;
                    }
                    void remove(picked, event.detail === 0);
                  }}>Remove {picked.length}</Button
                >
              {/if}
              <Button
                variant="ghost"
                size="lg"
                onclick={() => void stopEditing()}>Done</Button
              >
            </div>
          {:else}
            <h2 class="ps-2.5 text-sm font-medium">
              Library <span class="text-muted-foreground tabular-nums"
                >{listed.length}</span
              >
            </h2>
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
                >
                  {#if listing.kind === 'link'}
                    <LinkIcon class="shrink-0 text-muted-foreground" />
                  {:else if listing.kind === 'file'}
                    <FileIcon class="shrink-0 text-muted-foreground" />
                  {:else}
                    <FileTextIcon class="shrink-0 text-muted-foreground" />
                  {/if}
                  <span
                    class="line-clamp-2 w-full text-start leading-tight font-medium wrap-break-word whitespace-normal"
                    >{listing.title}</span
                  >{#if listing.read !== undefined}<span
                      id="{listing.key}-read"
                      aria-hidden="true"
                      class="shrink-0 text-muted-foreground tabular-nums"
                      >{percent(listing.read)}</span
                    >{/if}<ChevronRightIcon
                    class="shrink-0 text-muted-foreground"
                  /></Button
                >
              {/if}
            </li>
          {/each}
        </ul>
      </section>
    {/if}
  </main>
  <Dialog.Root bind:open={confirmRemoveAll}>
    <Dialog.Content showCloseButton={false}>
      <Dialog.Header>
        <Dialog.Title>Remove all {confirmRemoveCount}?</Dialog.Title>
      </Dialog.Header>
      <Dialog.Footer>
        <Dialog.Close>
          {#snippet child({ props })}
            <Button {...props} variant="outline" size="lg">Cancel</Button>
          {/snippet}
        </Dialog.Close>
        <Button
          variant="destructive"
          size="lg"
          onclick={(event) => {
            confirmRemoveAll = false;
            void remove(picked, event.detail === 0);
          }}>Remove all</Button
        >
      </Dialog.Footer>
    </Dialog.Content>
  </Dialog.Root>
{:else}
  {#key attempt}
    <Reader
      title={view.kind === 'importing' ? view.title : view.doc.title}
      doc={view.kind === 'reading' ? view.doc : undefined}
      start={opened?.place}
      startRead={opened?.entry.read}
      onclose={close}
      {onplace}
      onremove={opened &&
        ((byKeyboard) => void remove([opened.entry], byKeyboard))}
      onsave={view.kind === 'reading' && view.saved === undefined
        ? view.retrySave
        : undefined}
      saving={savingRetry}
    />
  {/key}
{/if}
