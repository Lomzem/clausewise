<script lang="ts">
  import { flushSync, untrack } from 'svelte';
  import { SvelteMap } from 'svelte/reactivity';
  import { Button } from '#lib/components/ui/button/index.js';
  import { Skeleton } from '#lib/components/ui/skeleton/index.js';
  import type { Doc } from '#lib/document.js';
  import type { Line } from '#lib/layout/lines.js';
  import { Layouter } from './layouter';
  import { fitOptions, SAMPLE } from './measure';
  import type { Viewport } from './schedule';
  import { loadSettings, saveSettings, type Settings } from './settings';
  import SettingsSheet from './settings-sheet.svelte';

  let {
    title,
    doc,
    onclose
  }: { title: string; doc: Doc | undefined; onclose: () => void } = $props();

  let settings = $state(loadSettings());
  const rows = new SvelteMap<number, readonly Line[]>();
  const paragraphs: HTMLElement[] = [];
  let header = $state<HTMLElement | null>(null);
  let column = $state<HTMLElement | null>(null);
  let probe = $state<HTMLElement | null>(null);

  const offsets = $derived.by(() => {
    let next = 0;
    return (doc?.sections ?? []).map((section) => {
      const start = next;
      next += section.paragraphs.length;
      return start;
    });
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

  let unscrolled = 0;

  const keepTopParagraph = (change: () => void) => {
    const anchor = paragraphs[firstEndingBelow(readingLine())];
    const before = anchor?.getBoundingClientRect().top;
    change();
    flushSync();
    if (anchor === undefined || before === undefined) return;
    const shift = anchor.getBoundingClientRect().top - before + unscrolled;
    const from = scrollY;
    scrollBy(0, shift);
    const rest = shift - (scrollY - from);
    unscrolled = Math.abs(rest) < 1 ? rest : 0;
  };

  const changeSettings = (next: Settings) => {
    keepTopParagraph(() => (settings = next));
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
    if (doc === undefined || column === null || probe === null) return;
    const [measured, sample] = [column, probe];
    const texts = doc.sections.flatMap((section) => section.paragraphs);
    untrack(() => rows.clear());
    const layouter = new Layouter(texts, viewport, (laidOut) =>
      keepTopParagraph(() => {
        for (const [index, lines] of laidOut) rows.set(index, lines);
      })
    );
    const observer = new ResizeObserver(() =>
      layouter.fit(measure(measured, sample))
    );
    let live = true;
    void document.fonts.ready.then(() => {
      if (!live) return;
      observer.observe(measured);
      observer.observe(sample);
    });
    return () => {
      live = false;
      observer.disconnect();
      layouter.stop();
    };
  });
</script>

<div
  data-reader
  data-size={settings.size}
  data-spacing={settings.spacing}
  data-width={settings.width}
  data-font={settings.font}
  data-colors={settings.colors ? 'on' : 'off'}
  class="min-h-svh"
>
  <header
    bind:this={header}
    class="sticky top-0 z-10 flex items-center justify-between bg-background px-2 py-1"
  >
    <Button variant="ghost" size="lg" onclick={onclose}>Close</Button>
    <SettingsSheet {settings} onchange={changeSettings} />
  </header>
  <main bind:this={column} data-column>
    <div data-probe aria-hidden="true">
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
              <p
                bind:this={paragraphs[index]}
                data-rows={lines === undefined ? undefined : ''}
              >
                {#if lines === undefined}{text}{:else}{#each lines as line, row (row)}<span
                      data-depth={line.depth}
                      >{#each line.tokens as token, word (word)}<span
                          data-role={token.role}>{token.text}</span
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
