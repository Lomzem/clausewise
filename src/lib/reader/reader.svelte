<script lang="ts">
  import Trash2Icon from '@lucide/svelte/icons/trash-2';
  import { flushSync, onDestroy, untrack } from 'svelte';
  import { SvelteMap } from 'svelte/reactivity';
  import { Button } from '#lib/components/ui/button/index.js';
  import { Skeleton } from '#lib/components/ui/skeleton/index.js';
  import type { Doc } from '#lib/document.js';
  import type { Line } from '#lib/layout/lines.js';
  import { anchorSaver, readPercent, shareOf, type Anchor } from './anchor';
  import { Layouter } from './layouter';
  import { fitOptions, SAMPLE } from './measure';
  import type { Viewport } from './schedule';
  import { loadSettings, saveSettings, type Settings } from './settings';
  import SettingsDialog from './settings-dialog.svelte';
  import { textRuns } from './text-runs';

  let {
    title,
    doc,
    start,
    startRead,
    onclose,
    onplace,
    onremove,
    onsave,
    saving = false
  }: {
    title: string;
    doc: Doc | undefined;
    start?: Anchor | undefined;
    startRead?: number | undefined;
    onclose: (settled?: Promise<void>) => void;
    onplace?: ((anchor: Anchor, read: number) => Promise<boolean>) | undefined;
    onremove?: ((byKeyboard: boolean) => void) | undefined;
    onsave?: (() => void) | undefined;
    saving?: boolean;
  } = $props();

  let settings = $state(loadSettings());
  const rows = new SvelteMap<number, readonly Line[]>();
  const lineStarts = new SvelteMap<number, number>();
  const paragraphs: HTMLElement[] = [];
  let header = $state<HTMLElement | null>(null);
  let column = $state<HTMLElement | null>(null);
  let contentBox = $state<HTMLElement | null>(null);
  let probe = $state<HTMLElement | null>(null);

  const offsets = $derived.by(() => {
    let next = 0;
    return (doc?.sections ?? []).map((section) => {
      const start = next;
      next += section.paragraphs.length;
      return start;
    });
  });

  const share = $derived(doc === undefined ? undefined : shareOf(doc));
  let position = $state.raw<{ readonly doc: Doc; readonly percent: number }>();
  const progress = $derived(
    doc === undefined || share === undefined
      ? undefined
      : position?.doc === doc
        ? position.percent
        : readPercent(start === undefined ? 0 : (startRead ?? share(start)))
  );

  const atEnd = () =>
    scrollY > 0 &&
    scrollY + innerHeight >= document.documentElement.scrollHeight - 1;

  const readOf = (anchor: Anchor) =>
    share === undefined ? 0 : atEnd() ? 1 : share(anchor);

  const showProgress = (read: number) => {
    if (doc === undefined) return;
    const next = readPercent(read);
    if (position?.doc !== doc || position.percent !== next)
      position = { doc, percent: next };
  };

  const estimatedLines = $derived(
    Math.ceil(
      (doc?.sections ?? []).reduce(
        (sum, section) =>
          sum + section.paragraphs.reduce((acc, text) => acc + text.length, 0),
        0
      ) / 12
    )
  );

  let maxDigits = $state.raw<{ readonly doc: Doc; readonly digits: number }>();

  const computedDigits = $derived.by(() => {
    let known = 0;
    for (const lines of rows.values()) known += lines.length;
    const maxLine = Math.max(known, estimatedLines, 1);
    return Math.min(5, Math.max(2, String(maxLine).length));
  });

  const lineDigits = $derived(
    doc !== undefined && maxDigits?.doc === doc
      ? Math.max(maxDigits.digits, computedDigits)
      : computedDigits
  );

  $effect(() => {
    if (doc === undefined) return;
    const current = lineDigits;
    if (maxDigits?.doc !== doc || current > maxDigits.digits) {
      maxDigits = { doc, digits: current };
    }
  });

  const firstEndingBelow = (y: number) => {
    let low = 0;
    let high = paragraphs.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (paragraphs[middle]!.getBoundingClientRect().bottom > y) high = middle;
      else low = middle + 1;
    }
    return low;
  };

  const readingLine = () => header?.getBoundingClientRect().bottom ?? 0;

  const viewport = (): Viewport => {
    const height = innerHeight;
    return {
      start: firstEndingBelow(-height),
      top: firstEndingBelow(readingLine()),
      end: Math.min(paragraphs.length, firstEndingBelow(2 * height) + 1)
    };
  };

  type Place = Anchor & {
    readonly top: number;
    readonly measure: string;
  };

  type Characters = {
    readonly nodes: readonly Node[];
    readonly starts: readonly number[];
    readonly offsets: Uint32Array;
  };

  const indexCharacters = (paragraph: HTMLElement): Characters => {
    const nodes: Node[] = [];
    const starts: number[] = [];
    const offsets = new Uint32Array(paragraph.textContent?.length ?? 0);
    let count = 0;
    const walker = document.createTreeWalker(paragraph, NodeFilter.SHOW_TEXT);
    for (
      let node = walker.nextNode();
      node !== null;
      node = walker.nextNode()
    ) {
      nodes.push(node);
      starts.push(count);
      const text = node.textContent ?? '';
      for (let at = 0; at < text.length; at += 1)
        if (text[at]!.trim() !== '') {
          offsets[count] = at;
          count += 1;
        }
    }
    return { nodes, starts, offsets: offsets.subarray(0, count) };
  };

  const indexes: (Characters | undefined)[] = [];

  const characters = (index: number, paragraph: HTMLElement) => {
    indexes[index] ??= indexCharacters(paragraph);
    return indexes[index];
  };

  const characterBox = (
    paragraph: HTMLElement,
    { nodes, starts, offsets }: Characters,
    offset: number
  ) => {
    if (offsets.length === 0) return paragraph.getBoundingClientRect();
    const at = Math.min(offset, offsets.length - 1);
    let low = 0;
    let high = nodes.length - 1;
    while (low < high) {
      const middle = (low + high + 1) >> 1;
      if (starts[middle]! <= at) low = middle;
      else high = middle - 1;
    }
    const range = document.createRange();
    range.setStart(nodes[low]!, offsets[at]!);
    range.setEnd(nodes[low]!, offsets[at]! + 1);
    return range.getBoundingClientRect();
  };

  const measureNow = () =>
    column === null || contentBox === null
      ? undefined
      : `${contentBox.getBoundingClientRect().width} ${column.getBoundingClientRect().height}`;

  const capture = (): Place | undefined => {
    const line = readingLine();
    const index = firstEndingBelow(line);
    const paragraph = paragraphs[index];
    const measure = measureNow();
    if (paragraph === undefined || measure === undefined) return undefined;
    const all = characters(index, paragraph);
    let low = 0;
    let high = Math.max(0, all.offsets.length - 1);
    while (low < high) {
      const middle = (low + high) >> 1;
      if (characterBox(paragraph, all, middle).bottom > line) high = middle;
      else low = middle + 1;
    }
    return {
      index,
      offset: low,
      top: characterBox(paragraph, all, low).top,
      measure
    };
  };

  let place: Place | undefined;
  let unscrolled = 0;
  let opening: Anchor | 'top' | undefined = 'top';
  let ownScroll = 0;

  const restore = ({ index, offset, top }: Place) => {
    const paragraph = paragraphs[index];
    if (paragraph === undefined) return;
    const shift =
      characterBox(paragraph, characters(index, paragraph), offset).top -
      top +
      unscrolled;
    const from = scrollY;
    scrollBy(0, shift);
    const rest = shift - (scrollY - from);
    unscrolled = Math.abs(rest) < 1 ? rest : 0;
  };

  const placeBeforeReflow = () =>
    place !== undefined && place.measure !== measureNow() ? place : capture();

  const holdOpening = (at: Anchor | 'top') => {
    if (at === 'top') scrollTo(0, 0);
    else restore({ ...at, top: readingLine(), measure: '' });
    ownScroll = scrollY;
  };

  const noteMovement = () => {
    if (opening === undefined || Math.abs(scrollY - ownScroll) < 1) return;
    opening = undefined;
    place = undefined;
  };

  const keepPlace = (change: () => void) => {
    noteMovement();
    if (opening !== undefined) {
      const held = opening;
      change();
      flushSync();
      holdOpening(held);
      return;
    }
    const before = placeBeforeReflow();
    change();
    flushSync();
    if (before !== undefined) restore(before);
    place = capture();
    if (place !== undefined) showProgress(readOf(place));
  };

  const saver = anchorSaver(
    (anchor, read) => onplace?.(anchor, read) ?? Promise.resolve(false),
    500
  );

  let remembering = 0;

  const rememberPlace = () => {
    noteMovement();
    if (opening !== undefined || remembering !== 0) return;
    remembering = requestAnimationFrame(() => {
      remembering = 0;
      if (place === undefined || place.measure === measureNow())
        place = capture();
      if (place !== undefined) {
        const read = readOf(place);
        showProgress(read);
        saver.note(place, read);
      }
    });
  };

  const savePlaceNow = (): Promise<void> | undefined => {
    noteMovement();
    if (opening !== undefined) return saver.flush();
    const current = placeBeforeReflow();
    if (current !== undefined) {
      const read = readOf(current);
      showProgress(read);
      saver.note(current, read);
    }
    return saver.flush();
  };

  let hadPlace = false;
  $effect(() => {
    const hasPlace = onplace !== undefined;
    if (hasPlace && !hadPlace) untrack(savePlaceNow);
    hadPlace = hasPlace;
  });

  const leave = (then: (settled?: Promise<void>) => void) => {
    then(savePlaceNow());
  };

  onDestroy(() => {
    void saver.flush();
  });

  const changeSettings = (next: Settings) => {
    keepPlace(() => (settings = next));
    saveSettings(next);
  };

  const measure = (column: HTMLElement, probe: HTMLElement) => {
    const box = getComputedStyle(column);
    const indentPx = Number.parseFloat(
      getComputedStyle(probe).paddingInlineStart
    );
    return fitOptions({
      columnPx:
        column.clientWidth -
        Number.parseFloat(box.paddingInlineStart) -
        Number.parseFloat(box.paddingInlineEnd),
      samplePx: probe.getBoundingClientRect().width - indentPx,
      indentPx
    });
  };

  $effect(() => {
    if (
      doc === undefined ||
      column === null ||
      contentBox === null ||
      probe === null
    )
      return;
    const [measured, box, sample] = [column, contentBox, probe];
    const texts = doc.sections.flatMap((section) => section.paragraphs);
    const resume = untrack(() => start);
    opening =
      resume === undefined || (resume.index === 0 && resume.offset === 0)
        ? 'top'
        : resume;
    place = undefined;
    holdOpening(opening);
    const openedRead =
      opening === 'top'
        ? 0
        : (untrack(() => startRead) ?? share?.(opening) ?? 0);
    untrack(() => {
      showProgress(openedRead);
      rows.clear();
      lineStarts.clear();
    });
    indexes.length = 0;
    let layoutVersion = 0;
    const versions: number[] = [];
    let numberedTo = 0;
    let nextLine = 1;
    const layouter = new Layouter(texts, viewport, (laidOut, version) =>
      keepPlace(() => {
        if (version !== layoutVersion) {
          layoutVersion = version;
          numberedTo = 0;
          nextLine = 1;
        }
        for (const [index, lines] of laidOut) {
          indexes[index] = undefined;
          if (lines === null) {
            rows.delete(index);
            versions[index] = 0;
            if (index < numberedTo) {
              numberedTo = index;
              nextLine =
                index === 0
                  ? 1
                  : (lineStarts.get(index - 1) ?? 1) +
                    (rows.get(index - 1)?.length ?? 0);
            }
            for (const at of [...lineStarts.keys()])
              if (at >= index) lineStarts.delete(at);
          } else {
            rows.set(index, lines);
            versions[index] = version;
            if (index >= numberedTo) lineStarts.delete(index);
          }
        }
        while (
          numberedTo < texts.length &&
          versions[numberedTo] === layoutVersion
        ) {
          lineStarts.set(numberedTo, nextLine);
          nextLine += rows.get(numberedTo)!.length;
          numberedTo += 1;
        }
      })
    );
    const fontsLoaded = document.fonts.ready;
    let live = true;
    const widths = new WeakMap<Element, number>();
    const observer = new ResizeObserver((entries) => {
      let resized = false;
      for (const { target, contentRect } of entries) {
        if (target === measured) continue;
        resized ||= widths.get(target) !== contentRect.width;
        widths.set(target, contentRect.width);
      }
      keepPlace(() => {});
      if (!resized) return;
      void fontsLoaded.then(() => {
        if (live) layouter.fit(measure(measured, sample));
      });
    });
    observer.observe(box);
    observer.observe(sample);
    observer.observe(measured);
    return () => {
      live = false;
      cancelAnimationFrame(remembering);
      remembering = 0;
      observer.disconnect();
      layouter.stop();
    };
  });
</script>

<svelte:window
  onscroll={rememberPlace}
  onpagehide={() => void savePlaceNow()}
/>
<svelte:document
  onvisibilitychange={() => {
    if (document.visibilityState === 'hidden') void savePlaceNow();
  }}
/>

<div
  data-reader
  data-size={settings.size}
  data-spacing={settings.spacing}
  data-width={settings.width}
  data-font={settings.font}
  data-colors={settings.colors ? 'on' : 'off'}
  data-numbers={settings.numbers ? 'on' : 'off'}
  data-digits={lineDigits}
  class="min-h-svh"
>
  <header
    bind:this={header}
    class="sticky top-0 z-10 flex items-center justify-between gap-2 bg-background px-2 py-1"
  >
    <div class="flex flex-1 items-center gap-2">
      <Button variant="ghost" size="lg" onclick={() => leave(onclose)}
        >Close</Button
      >
      {#if onremove !== undefined}
        <Button
          variant="ghost"
          size="icon-lg"
          aria-label="Remove"
          onclick={(event) => leave(() => onremove?.(event.detail === 0))}
        >
          <Trash2Icon />
        </Button>
      {:else if onsave !== undefined}
        <Button variant="ghost" size="lg" disabled={saving} onclick={onsave}
          >{saving ? 'Saving…' : 'Save'}</Button
        >
      {/if}
    </div>
    {#if progress !== undefined}
      <span
        role="progressbar"
        aria-label="Reading progress"
        aria-valuenow={progress}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuetext="{progress}%"
        class="shrink-0 text-sm text-muted-foreground tabular-nums select-none"
        >{progress}%</span
      >
    {/if}
    <div class="flex flex-1 items-center justify-end">
      <SettingsDialog {settings} onchange={changeSettings} />
    </div>
  </header>
  <main bind:this={column} data-column>
    <div bind:this={contentBox} data-probe aria-hidden="true">
      <span bind:this={probe}>{SAMPLE}</span>
    </div>
    {#if doc === undefined}
      <article aria-busy="true" class="flex flex-col gap-4">
        {#if title !== ''}
          <h1 class="font-semibold tracking-tight">{title}</h1>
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
        {#if doc.origin.kind !== 'text'}
          <h1 class="font-semibold tracking-tight">{doc.title}</h1>
        {/if}
        {#each doc.sections as section, at (at)}
          <section class="flex flex-col gap-3">
            {#if section.title !== undefined}
              <h2 class="font-semibold tracking-tight">{section.title}</h2>
            {/if}
            {#each section.paragraphs as text, within (within)}
              {@const index = offsets[at]! + within}
              {@const lines = rows.get(index)}
              {@const lineStart = settings.numbers
                ? lineStarts.get(index)
                : undefined}
              <p
                bind:this={paragraphs[index]}
                data-rows={lines === undefined ? undefined : ''}
              >
                {#if lines === undefined}{#each textRuns(text) as run, part (part)}{run}{/each}{:else}{#each lines as line, row (row)}<span
                      data-depth={line.depth}
                      data-line={lineStart === undefined
                        ? undefined
                        : lineStart + row}
                      >{#each line.tokens as token, word (word)}<span
                          data-cue={token.cue}>{token.text}</span
                        >{token.spaceAfter ? ' ' : ''}{/each}</span
                    >{/each}{/if}
              </p>
            {/each}
          </section>
        {/each}
      </article>
    {/if}
  </main>
</div>
