import { readFileSync } from 'node:fs';
import { expect, test, type Locator, type Page } from '@playwright/test';
import {
  article,
  paragraphs,
  rows,
  shot,
  openText,
  laidOut,
  longestRow,
  firstVisibleCharacter,
  expectSamePlace,
  settled,
  nextFrames,
  scrollToMiddle,
  expectVisibleTapTarget,
  expectTapTargets
} from './reading.ts';

const CHAPTER = readFileSync(
  new URL(
    '../src/lib/layout/corpus/chapter-scandal-in-bohemia.txt',
    import.meta.url
  )
);
const SHORT = [
  'When the rain stopped, the children who had waited all morning ran into the garden because the sun was finally out.',
  'She did not answer the letter that arrived on Monday, although she had read it twice before lunch.',
  'Holmes, who had been sitting quietly by the fire, rose and walked slowly to the window.'
].join('\n\n');
const HANDOFF = [
  'The letter came on Tuesday, and nobody in the house would open it.',
  'By evening the fog had lifted, so they walked down to the river together.'
].join('\n\n');
const LONG_LINK = [
  `Read https://example.com/${'archive/'.repeat(40)}chapter-one.html before Monday.`,
  'The second paragraph is ordinary prose that wraps the usual way.'
].join('\n\n');
const WRAPPED_NESTED = `She stayed at the desk because https://example.com/${'archive/'.repeat(12)}chapter-one.html had not loaded yet.`;
const ALL_CUES =
  'Holmes did not send the PDF (draft 2) because "urgent" reports arrived on 12 March.';
const VERY_LONG = [
  SHORT,
  'Holmes said nothing, and the fire burned low. '.repeat(24_800),
  SHORT
].join('\n\n');
const DIALOG_TEXT = [
  'Text settings',
  'Text size',
  '18 px',
  'Line spacing',
  'Tight',
  'Normal',
  'Loose',
  'Column width',
  'Narrow',
  'Medium',
  'Wide',
  'Font',
  'Geist Mono',
  'Geist',
  'Literata',
  'Word colors',
  'On',
  'Off',
  'Line numbers',
  'On',
  'Off',
  'Close'
];

test.use({ serviceWorkers: 'block' });

const holdLayout = async (page: Page) => {
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route('**/workers/layout.worker-*', async (route) => {
    await held;
    await route.continue();
  });
  return release;
};

const visibleLines = async (locator: Locator) =>
  (await locator.innerText())
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '');

const markerText = (content: string) =>
  content.match(/^"([^"]*)"(?:\s*\/\s*"")?$/)?.[1];

const colorOf = (page: Page, value: string) =>
  page.evaluate((value) => {
    const probe = document.createElement('span');
    probe.style.color = value;
    document.body.append(probe);
    const color = getComputedStyle(probe).color;
    probe.remove();
    return color;
  }, value);

const wrappedRows = (page: Page) =>
  rows(page).evaluateAll((elements) =>
    elements
      .filter((row) => {
        const lineHeight = Number.parseFloat(getComputedStyle(row).lineHeight);
        return row.getBoundingClientRect().height > lineHeight * 1.5;
      })
      .map((row) => row.textContent)
  );

const scrollIntoLongParagraph = async (page: Page) => {
  await page.evaluate(() => {
    const all = [...document.querySelectorAll('article p')];
    const later = all.slice(Math.floor(all.length / 2));
    const longest = later.reduce((best, paragraph) =>
      (paragraph.textContent?.length ?? 0) > (best.textContent?.length ?? 0)
        ? paragraph
        : best
    );
    const box = longest.getBoundingClientRect();
    const line = document
      .querySelector('header')!
      .getBoundingClientRect().bottom;
    scrollBy(0, box.top + box.height / 2 - line);
  });
  await nextFrames(page);
};

const topParagraph = (page: Page) =>
  page.evaluate(() => {
    const line = document
      .querySelector('header')!
      .getBoundingClientRect().bottom;
    return [...document.querySelectorAll('article p')].findIndex(
      (paragraph) => paragraph.getBoundingClientRect().bottom > line
    );
  });

const openSettings = async (page: Page) => {
  await page.getByRole('button', { name: 'Text settings' }).click();
  const sheet = page.getByRole('dialog', { name: 'Text settings' });
  await expect(sheet).toBeVisible();
  await page.evaluate(() =>
    Promise.all(document.getAnimations().map((animation) => animation.finished))
  );
  return sheet;
};

const toggleIn = (sheet: Locator, group: string, option: string) =>
  sheet
    .getByRole('group', { name: group })
    .getByRole('radio', { name: option, exact: true });

const scrollSheetToBottom = (sheet: Locator) =>
  sheet.evaluate((dialog) => {
    for (const element of [dialog, ...dialog.querySelectorAll('*')])
      if (/auto|scroll/.test(getComputedStyle(element).overflowY))
        element.scrollTop = element.scrollHeight;
  });

const contrastOver = (
  page: Page,
  pairs: readonly (readonly [readonly string[], readonly string[]])[]
) =>
  page.evaluate((pairs) => {
    const canvas = document.createElement('canvas');
    canvas.width = 1;
    canvas.height = 1;
    const context = canvas.getContext('2d', { willReadFrequently: true })!;
    const paint = (...layers: string[]) => {
      context.clearRect(0, 0, 1, 1);
      for (const layer of layers) {
        context.fillStyle = layer;
        context.fillRect(0, 0, 1, 1);
      }
      return [...context.getImageData(0, 0, 1, 1).data.slice(0, 3)];
    };
    const luminance = (rgb: number[]) => {
      const [red, green, blue] = rgb.map((channel) => {
        const value = channel / 255;
        return value <= 0.04045
          ? value / 12.92
          : ((value + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * red! + 0.7152 * green! + 0.0722 * blue!;
    };
    return pairs.map(([first, second]) => {
      const [light, dark] = [
        luminance(paint(...first)),
        luminance(paint(...second))
      ].sort((x, y) => y - x);
      return (light! + 0.05) / (dark! + 0.05);
    });
  }, pairs);

test('text shows at once and each paragraph becomes indented, colored rows when its layout arrives', async ({
  page
}) => {
  const release = await holdLayout(page);
  await openText(page, 'rain.txt', SHORT);
  await expect(paragraphs(page)).toHaveCount(3);
  await expect(rows(page)).toHaveCount(0);
  expect(await visibleLines(page.locator('body'))).toEqual([
    'Close',
    '0%',
    'rain',
    ...SHORT.split('\n\n')
  ]);
  release();

  await laidOut(page);
  const rowTexts = await rows(page).allInnerTexts();
  expect(await visibleLines(page.locator('body'))).toEqual([
    'Close',
    '0%',
    'rain',
    ...rowTexts
  ]);
  const byParagraph = await paragraphs(page).evaluateAll((elements) =>
    elements.map((paragraph) =>
      [...paragraph.querySelectorAll('[data-depth]')]
        .map((row) => row.textContent?.trim())
        .join(' ')
    )
  );
  expect(byParagraph).toEqual(SHORT.split('\n\n'));
  expect(rowTexts.length).toBeGreaterThan(6);

  const indents = await rows(page).evaluateAll((elements) =>
    elements.map((row) => ({
      depth: Number(row.getAttribute('data-depth')),
      left: row.firstElementChild!.getBoundingClientRect().left,
      guide: getComputedStyle(row).backgroundImage
    }))
  );
  const leftAt = (depth: number) =>
    indents.find((row) => row.depth === depth)?.left;
  expect(new Set(indents.map((row) => row.depth)).size).toBeGreaterThan(1);
  for (const { depth, left, guide } of indents) {
    for (const other of indents.filter((row) => row.depth < depth))
      expect(left).toBeGreaterThan(other.left);
    expect(left).toBe(leftAt(depth));
    if (depth === 0) expect(guide).toBe('none');
    else expect(guide).not.toBe('none');
  }

  const lineNumbers = await rows(page).evaluateAll((elements) =>
    elements.map((row) => ({
      line: row.getAttribute('data-line'),
      marker: getComputedStyle(row, '::before').content
    }))
  );
  expect(lineNumbers.map((entry) => entry.line)).toEqual(
    Array.from({ length: lineNumbers.length }, (_, index) => String(index + 1))
  );
  for (const { line, marker } of lineNumbers)
    expect(markerText(marker)).toBe(line);

  const firstParagraphAria = await paragraphs(page).first().ariaSnapshot();
  expect(firstParagraphAria).toContain('When the rain stopped');
  expect(firstParagraphAria).not.toMatch(/\b1\s+When the rain stopped/);

  const cueColor = (cue: string) =>
    article(page)
      .locator(`[data-cue="${cue}"]`)
      .first()
      .evaluate((token) => getComputedStyle(token).color);
  const foreground = await colorOf(page, 'var(--color-foreground)');
  expect(await cueColor('connector')).toBe(
    await colorOf(page, 'var(--color-cue-connector)')
  );
  expect(await cueColor('negation')).toBe(
    await colorOf(page, 'var(--color-cue-negation)')
  );
  expect(await cueColor('name')).toBe(
    await colorOf(page, 'var(--color-cue-name)')
  );
  expect(await cueColor('punctuation')).toBe(
    await colorOf(page, 'var(--color-cue-punctuation)')
  );
  expect(await cueColor('connector')).not.toBe(foreground);
  const uncued = article(page).locator('[data-depth] > span:not([data-cue])');
  expect(await uncued.count()).toBeGreaterThan(5);
  expect(
    await uncued.first().evaluate((token) => getComputedStyle(token).color)
  ).toBe(foreground);
  expect(await wrappedRows(page)).toEqual([]);
});

test('first paint shows the text before the worker returns any layout', async ({
  page
}) => {
  await page.addInitScript(() => {
    const marks: Record<string, number> = {};
    Object.assign(window, { marks });
    const watch = () => {
      if (marks.text === undefined && document.querySelector('article p'))
        marks.text = performance.now();
      if (marks.rows === undefined && document.querySelector('p[data-rows]'))
        marks.rows = performance.now();
      if (marks.rows === undefined) requestAnimationFrame(watch);
    };
    requestAnimationFrame(watch);
  });
  await openText(page, 'chapter.txt', CHAPTER);
  await expect(paragraphs(page).first()).toHaveAttribute('data-rows', '', {
    timeout: 20_000
  });
  const marks = await page.evaluate(
    () => (window as unknown as { marks: { text: number; rows: number } }).marks
  );
  test.info().annotations.push({
    type: 'first paint',
    description: `text at ${marks.text.toFixed(0)} ms, first rows at ${marks.rows.toFixed(0)} ms (${(marks.rows - marks.text).toFixed(0)} ms later)`
  });
  console.log(
    `first paint: text ${marks.text.toFixed(0)} ms, rows ${marks.rows.toFixed(0)} ms`
  );
  expect(marks.text).toBeLessThan(marks.rows);
});

test('rows near the viewport come first and the first visible text stays put as rows replace text', async ({
  page
}) => {
  const release = await holdLayout(page);
  await openText(page, 'chapter.txt', CHAPTER);
  await scrollIntoLongParagraph(page);
  const top = await topParagraph(page);
  const place = await firstVisibleCharacter(page);
  const heightBefore = await page.evaluate(() => document.body.scrollHeight);
  await page.evaluate(() => {
    const order: number[] = [];
    Object.assign(window, { order });
    const all = [...document.querySelectorAll('article p')];
    new MutationObserver((records) => {
      for (const record of records)
        if (record.attributeName === 'data-rows')
          order.push(all.indexOf(record.target as Element));
    }).observe(document.querySelector('article')!, {
      subtree: true,
      attributeFilter: ['data-rows']
    });
  });
  release();

  await laidOut(page);
  await settled(page);
  expect(await page.evaluate(() => document.body.scrollHeight)).toBeGreaterThan(
    heightBefore
  );
  await expectSamePlace(page, place, 'rows arrive');
  const order = await page.evaluate(
    () => (window as unknown as { order: number[] }).order
  );
  expect(order.indexOf(top)).toBeLessThan(order.indexOf(top + 40));
  expect(order.indexOf(top)).toBeLessThan(order.indexOf(top - 40));
  expect(await wrappedRows(page)).toEqual([]);
});

test('resuming mid-document omits line numbers until earlier paragraphs finish, then numbers every row consecutively', async ({
  page
}) => {
  await openText(page, 'chapter.txt', CHAPTER);
  await laidOut(page);
  await settled(page);
  await scrollIntoLongParagraph(page);
  const savedTop = await topParagraph(page);
  expect(savedTop).toBeGreaterThan(20);

  const release = await holdLayout(page);
  await page.reload();
  await expect(paragraphs(page).first()).toBeVisible();
  await expect(rows(page)).toHaveCount(0);
  expect(await topParagraph(page)).toBeGreaterThan(20);

  await page.evaluate(() => {
    const partial: {
      firstLaidOut: boolean;
      laidOutIndices: number[];
      rows: { line: string | null; marker: string }[];
    }[] = [];
    Object.assign(window, { partial });
    const all = [...document.querySelectorAll('article p')];
    const observer = new MutationObserver((records) => {
      if (!records.some((record) => record.attributeName === 'data-rows'))
        return;
      if (all[0]!.hasAttribute('data-rows')) return;
      const laidOutParagraphs = all.filter((paragraph) =>
        paragraph.hasAttribute('data-rows')
      );
      if (laidOutParagraphs.length === 0) return;
      partial.push({
        firstLaidOut: all[0]!.hasAttribute('data-rows'),
        laidOutIndices: laidOutParagraphs.map((paragraph) =>
          all.indexOf(paragraph)
        ),
        rows: laidOutParagraphs.flatMap((paragraph) =>
          [...paragraph.querySelectorAll('[data-depth]')].map((row) => ({
            line: row.getAttribute('data-line'),
            marker: getComputedStyle(row, '::before').content
          }))
        )
      });
      observer.disconnect();
    });
    observer.observe(document.querySelector('article')!, {
      subtree: true,
      attributeFilter: ['data-rows']
    });
  });

  release();
  await laidOut(page);

  const partial = await page.evaluate(
    () =>
      (
        window as unknown as {
          partial: {
            firstLaidOut: boolean;
            laidOutIndices: number[];
            rows: { line: string | null; marker: string }[];
          }[];
        }
      ).partial
  );
  expect(partial).toHaveLength(1);
  expect(partial[0]!.firstLaidOut).toBe(false);
  expect(partial[0]!.laidOutIndices.every((index) => index > 0)).toBe(true);
  expect(partial[0]!.rows.length).toBeGreaterThan(0);
  for (const row of partial[0]!.rows) {
    expect(row.line).toBeNull();
    expect(row.marker).toBe('none');
  }

  const byParagraph = await paragraphs(page).evaluateAll((elements) =>
    elements.map((paragraph) =>
      [...paragraph.querySelectorAll('[data-depth]')].map((row) =>
        row.getAttribute('data-line')
      )
    )
  );
  expect(byParagraph.length).toBeGreaterThan(20);
  let next = 1;
  for (const lines of byParagraph) {
    expect(lines.length).toBeGreaterThan(0);
    for (const line of lines) {
      expect(line).toBe(String(next));
      next += 1;
    }
  }
});

test('row swaps after the first layout do not measure the column again', async ({
  page
}) => {
  await page.addInitScript(() => {
    const counts = { column: 0 };
    Object.assign(window, { counts });
    const original = window.getComputedStyle;
    window.getComputedStyle = (element, pseudo) => {
      if (element.matches('[data-column]')) counts.column += 1;
      return original(element, pseudo);
    };
  });
  const measures = () =>
    page.evaluate(
      () => (window as unknown as { counts: { column: number } }).counts.column
    );
  await openText(page, 'chapter.txt', CHAPTER);
  await expect(paragraphs(page).first()).toHaveAttribute('data-rows', '', {
    timeout: 20_000
  });
  const first = await measures();
  expect(first).toBeGreaterThan(0);
  await laidOut(page);
  await settled(page);
  expect(await measures()).toBe(first);
});

test('rotating the phone lays the rows out again for the wider column and keeps the first visible text', async ({
  page
}) => {
  await openText(page, 'chapter.txt', CHAPTER);
  await laidOut(page);
  await settled(page);
  const portrait = await longestRow(page);
  await scrollIntoLongParagraph(page);
  const { width, height } = page.viewportSize()!;

  let place = await firstVisibleCharacter(page);
  await page.setViewportSize({ width: height, height: width });
  await expect.poll(() => longestRow(page)).toBeGreaterThan(portrait * 1.2);
  await laidOut(page);
  await settled(page);
  expect(await wrappedRows(page)).toEqual([]);
  await expectSamePlace(page, place, 'portrait to landscape');

  await nextFrames(page);
  place = await firstVisibleCharacter(page);
  await page.setViewportSize({ width, height });
  await expect.poll(() => longestRow(page)).toBeLessThanOrEqual(portrait);
  await settled(page);
  await expectSamePlace(page, place, 'landscape to portrait');
});

test('a change of the column insets keeps the first visible text', async ({
  page
}) => {
  await openText(page, 'chapter.txt', CHAPTER);
  await laidOut(page);
  await settled(page);
  await scrollIntoLongParagraph(page);
  const place = await firstVisibleCharacter(page);
  await page
    .locator('[data-column]')
    .evaluate((column) => (column.style.paddingInline = '60px'));
  await settled(page);
  await expectSamePlace(page, place, 'wider insets');
});

test('a scroll inside a very long paragraph costs less than a quarter of one pass over its text', async ({
  page
}) => {
  await page.addInitScript(() => {
    const spent = { ms: 0 };
    Object.assign(window, { spent });
    const timed =
      <A extends unknown[]>(run: (...args: A) => unknown) =>
      (...args: A) => {
        const start = performance.now();
        try {
          return run(...args);
        } finally {
          spent.ms += performance.now() - start;
        }
      };
    const listen = window.addEventListener.bind(window);
    window.addEventListener = (
      type: string,
      listener: EventListenerOrEventListenerObject,
      options?: boolean | AddEventListenerOptions
    ) =>
      listen(
        type,
        type === 'scroll' && typeof listener === 'function'
          ? timed(listener)
          : listener,
        options
      );
    const frame = window.requestAnimationFrame.bind(window);
    window.requestAnimationFrame = (callback) => frame(timed(callback));
  });
  await holdLayout(page);
  await openText(page, 'long.txt', VERY_LONG);
  await scrollIntoLongParagraph(page);
  const { perScroll, pass } = await page.evaluate(async () => {
    const frames = () =>
      new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(resolve))
      );
    const longest = [...document.querySelectorAll('article p')].reduce(
      (best, paragraph) =>
        (paragraph.textContent?.length ?? 0) > (best.textContent?.length ?? 0)
          ? paragraph
          : best
    );
    const passes = [0, 1, 2].map(() => {
      const start = performance.now();
      let count = 0;
      const walker = document.createTreeWalker(longest, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const text = node.textContent ?? '';
        for (let at = 0; at < text.length; at += 1)
          if (text[at]!.trim() !== '') count += 1;
      }
      return count > 0 ? performance.now() - start : 0;
    });
    const spent = (window as unknown as { spent: { ms: number } }).spent;
    scrollBy(0, 4);
    await frames();
    spent.ms = 0;
    const scrolls = 20;
    for (let step = 0; step < scrolls; step += 1) {
      scrollBy(0, 4);
      await frames();
    }
    return {
      perScroll: spent.ms / scrolls,
      pass: passes.sort((x, y) => x - y)[1]!
    };
  });
  console.log(
    `scroll handler: ${perScroll.toFixed(2)} ms per scroll, one pass over the text ${pass.toFixed(2)} ms`
  );
  expect(perScroll).toBeLessThan(pass / 4);
});

test('a paragraph whose layout fails at a new width falls back to plain text', async ({
  page
}) => {
  await page.route('**/workers/layout.worker-*', async (route) => {
    const response = await route.fetch();
    const failAfterFirstWidth = `{
      const listen = self.addEventListener.bind(self);
      let firstWidth;
      self.addEventListener = (type, handler, options) =>
        listen(type, type !== 'message' ? handler : (event) => {
          firstWidth ??= event.data.options.maxChars;
          if (event.data.options.maxChars === firstWidth) handler(event);
          else postMessage(event.data.texts.map(() => null));
        }, options);
    }\n`;
    await route.fulfill({
      response,
      body: failAfterFirstWidth + (await response.text())
    });
  });
  await openText(page, 'rain.txt', SHORT);
  await laidOut(page);
  const { width, height } = page.viewportSize()!;
  await page.setViewportSize({ width: height, height: width });
  await expect(rows(page)).toHaveCount(0);
  expect(await paragraphs(page).allInnerTexts()).toEqual(SHORT.split('\n\n'));
});

test('a layout Worker that crashes at a new width falls back to plain text', async ({
  page
}) => {
  await page.route('**/workers/layout.worker-*', async (route) => {
    const response = await route.fetch();
    const crashAfterFirstWidth = `{
      const listen = self.addEventListener.bind(self);
      let firstWidth;
      self.addEventListener = (type, handler, options) =>
        listen(type, type !== 'message' ? handler : (event) => {
          firstWidth ??= event.data.options.maxChars;
          if (event.data.options.maxChars === firstWidth) handler(event);
          else throw new Error('layout crashed');
        }, options);
    }\n`;
    await route.fulfill({
      response,
      body: crashAfterFirstWidth + (await response.text())
    });
  });
  await openText(page, 'rain.txt', SHORT);
  await laidOut(page);
  const { width, height } = page.viewportSize()!;
  await page.setViewportSize({ width: height, height: width });
  await expect(rows(page)).toHaveCount(0);
  expect(await paragraphs(page).allInnerTexts()).toEqual(SHORT.split('\n\n'));
});

test('a text handed off into an open reader lays out and takes settings', async ({
  page
}) => {
  const progress = page.getByRole('progressbar', { name: 'Reading progress' });
  await openText(page, 'chapter.txt', CHAPTER);
  await laidOut(page);
  await scrollToMiddle(page);
  await nextFrames(page);
  await expect(progress).not.toHaveText('0%');
  await page.evaluate(
    (text) => (location.hash = `#text=${encodeURIComponent(text)}`),
    HANDOFF
  );
  await expect(paragraphs(page)).toHaveCount(2);
  await expect(progress).toHaveText('0%');
  await laidOut(page);
  expect(await visibleLines(article(page))).toEqual(
    await rows(page).allInnerTexts()
  );

  const size = () =>
    paragraphs(page)
      .first()
      .evaluate((element) =>
        Number.parseFloat(getComputedStyle(element).fontSize)
      );
  const before = await size();
  const sheet = await openSettings(page);
  await sheet.getByRole('button', { name: 'Larger text' }).click();
  expect(await size()).toBeGreaterThan(before);
});

test('a long link stays inside the column', async ({ page }) => {
  const release = await holdLayout(page);
  await openText(page, 'link.txt', LONG_LINK);
  const overflow = () =>
    page.evaluate(
      () =>
        document.documentElement.scrollWidth -
        document.documentElement.clientWidth
    );
  expect(await overflow()).toBe(0);
  release();
  await laidOut(page);
  expect(await overflow()).toBe(0);
});

test('a long document widens the line-number gutter and renders full-width markers on one line without overflow', async ({
  page
}) => {
  const columnStartInset = () =>
    page
      .locator('[data-column]')
      .evaluate((element) =>
        Number.parseFloat(getComputedStyle(element).paddingInlineStart)
      );

  await openText(page, 'rain.txt', SHORT);
  await laidOut(page);
  await expect(page.locator('[data-reader]')).toHaveAttribute(
    'data-digits',
    '2'
  );
  const shortInset = await columnStartInset();

  await openText(page, 'chapter.txt', CHAPTER);
  await laidOut(page);
  const digits = Number(
    await page.locator('[data-reader]').getAttribute('data-digits')
  );
  expect(digits).toBeGreaterThanOrEqual(3);
  const chapterInset = await columnStartInset();
  expect(chapterInset).toBeGreaterThan(shortInset);

  const expectedLine = String(10 ** (digits - 1));
  const marker = await article(page)
    .locator(`[data-depth][data-line="${expectedLine}"]`)
    .evaluate((row, expected) => {
      const style = getComputedStyle(row, '::before');
      const rowStyle = getComputedStyle(row);
      const rowLeft = row.getBoundingClientRect().left;
      const offset = Number.parseFloat(style.left);
      const boxWidth = Number.parseFloat(style.width);
      const height = Number.parseFloat(style.height);
      const rowLineHeight = Number.parseFloat(rowStyle.lineHeight);
      const canvas = document.createElement('canvas');
      const context = canvas.getContext('2d')!;
      context.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
      const textWidth = context.measureText(expected).width;
      return {
        content: style.content,
        left: rowLeft + offset,
        right: rowLeft + offset + boxWidth,
        rowLeft,
        boxWidth,
        textWidth,
        height,
        rowLineHeight,
        overflow:
          document.documentElement.scrollWidth -
          document.documentElement.clientWidth
      };
    }, expectedLine);
  expect(markerText(marker.content)).toBe(expectedLine);
  expect(marker.left).toBeGreaterThanOrEqual(0);
  expect(marker.right).toBeLessThan(marker.rowLeft);
  expect(marker.textWidth).toBeLessThanOrEqual(marker.boxWidth);
  expect(marker.height).toBeLessThanOrEqual(marker.rowLineHeight * 1.1);
  expect(marker.overflow).toBe(0);
});

test('a wrapped nested clause keeps full-height indent guides at each parent indent column', async ({
  page
}) => {
  await openText(page, 'nested-link.txt', WRAPPED_NESTED);
  await laidOut(page);

  const measured = await rows(page).evaluateAll((elements) => {
    const byDepth = new Map<number, number>();
    for (const row of elements) {
      const depth = Number(row.getAttribute('data-depth'));
      if (!byDepth.has(depth))
        byDepth.set(depth, row.firstElementChild!.getBoundingClientRect().left);
    }
    const wrapped = elements.filter((row) => {
      const depth = Number(row.getAttribute('data-depth'));
      const lineHeight = Number.parseFloat(getComputedStyle(row).lineHeight);
      return (
        depth >= 1 && row.getBoundingClientRect().height > lineHeight * 1.5
      );
    });
    return {
      overflow:
        document.documentElement.scrollWidth -
        document.documentElement.clientWidth,
      wrapped: wrapped.map((row) => {
        const style = getComputedStyle(row);
        const depth = Number(row.getAttribute('data-depth'));
        const rowLeft = row.getBoundingClientRect().left;
        const sizes = style.backgroundSize
          .split(',')
          .map((part) => part.trim());
        const positions = style.backgroundPosition.split(',').map((part) =>
          part
            .trim()
            .split(/\s+/)
            .map((value) => Number.parseFloat(value))
        );
        const expectedOffsets = Array.from(
          { length: depth },
          (_, level) => byDepth.get(level)! - rowLeft
        );
        return {
          depth,
          height: row.getBoundingClientRect().height,
          lineHeight: Number.parseFloat(style.lineHeight),
          backgroundImage: style.backgroundImage,
          sizes,
          positions,
          expectedOffsets
        };
      })
    };
  });

  expect(measured.overflow).toBe(0);
  expect(measured.wrapped.length).toBeGreaterThan(0);
  for (const row of measured.wrapped) {
    expect(row.depth).toBeGreaterThanOrEqual(1);
    expect(row.height).toBeGreaterThan(row.lineHeight * 1.5);
    expect(row.backgroundImage).not.toBe('none');
    for (const size of row.sizes) expect(size).toBe('1px 100%');
    expect(row.positions).toHaveLength(row.depth);
    row.positions.forEach(([x, y], level) => {
      expect(x).toBeCloseTo(row.expectedOffsets[level]!, 0);
      expect(y).toBe(0);
    });
  }
});

for (const [orientation, size] of [
  ['portrait', undefined],
  ['landscape', { width: 667, height: 320 }]
] as const) {
  test(`every settings control is fully visible and tappable in ${orientation}`, async ({
    page
  }) => {
    if (size !== undefined) await page.setViewportSize(size);
    await openText(page, 'rain.txt', SHORT);
    const sheet = await openSettings(page);
    await expect(
      sheet.getByRole('heading', { name: 'Text settings' })
    ).toBeInViewport();
    await expectVisibleTapTarget(sheet.getByRole('button', { name: 'Close' }));
    const controls = sheet.locator('button, [data-slot="toggle-group-item"]');
    expect(await controls.count()).toBe(16);
    for (const control of await controls.all()) {
      await control.scrollIntoViewIfNeeded();
      await expectVisibleTapTarget(control);
    }
  });
}

test('in landscape, a tap on any settings control at the edge of the scrolled dialog applies it and keeps the dialog open', async ({
  page
}) => {
  await page.setViewportSize({ width: 667, height: 320 });
  await openText(page, 'rain.txt', SHORT);
  const sheet = await openSettings(page);
  const fontSize = () =>
    paragraphs(page)
      .first()
      .evaluate((element) =>
        Number.parseFloat(getComputedStyle(element).fontSize)
      );
  const tapAfterScrollingToBottom = async (control: Locator) => {
    await scrollSheetToBottom(sheet);
    await control.evaluate((element) =>
      element.scrollIntoView({ block: 'nearest' })
    );
    const box = (await control.boundingBox())!;
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    await expect(sheet).toHaveAttribute('data-state', 'open');
  };
  for (const [name, grows] of [
    ['Larger text', true],
    ['Smaller text', false]
  ] as const) {
    const before = await fontSize();
    await tapAfterScrollingToBottom(sheet.getByRole('button', { name }));
    expect((await fontSize()) > before, name).toBe(grows);
  }
  for (const [group, name] of [
    ['Line spacing', 'Tight'],
    ['Line spacing', 'Loose'],
    ['Line spacing', 'Normal'],
    ['Column width', 'Narrow'],
    ['Column width', 'Wide'],
    ['Column width', 'Medium'],
    ['Font', 'Literata'],
    ['Font', 'Geist'],
    ['Font', 'Geist Mono'],
    ['Word colors', 'Off'],
    ['Word colors', 'On'],
    ['Line numbers', 'Off'],
    ['Line numbers', 'On']
  ] as const) {
    const radio = toggleIn(sheet, group, name);
    await tapAfterScrollingToBottom(radio);
    await expect(radio).toBeChecked();
  }
});

test('the settings dialog changes type live, keeps the reading place, and remembers the choices', async ({
  page
}) => {
  await openText(page, 'chapter.txt', CHAPTER);
  await laidOut(page);
  await expectTapTargets(page.locator('header button'));
  await settled(page);
  await scrollIntoLongParagraph(page);

  const dialog = await openSettings(page);
  await expect(dialog).toHaveAttribute('data-slot', 'dialog-content');
  await expect(page.locator('[data-slot="sheet-content"]')).toHaveCount(0);
  expect(await visibleLines(dialog)).toEqual(DIALOG_TEXT);
  const sheet = dialog;
  await expectTapTargets(sheet.getByRole('button'));
  await expectTapTargets(sheet.locator('[data-slot="toggle-group-item"]'));

  const paragraph = paragraphs(page).first();
  const style = (property: 'fontSize' | 'lineHeight' | 'fontFamily') =>
    paragraph.evaluate(
      (element, property) => getComputedStyle(element)[property],
      property
    );
  const columnWidth = () =>
    paragraph.evaluate((element) => element.getBoundingClientRect().width);

  expect(await style('fontFamily')).toContain('Geist Mono');
  const size = Number.parseFloat(await style('fontSize'));
  const place = await firstVisibleCharacter(page);
  const longest = await longestRow(page);
  await sheet.getByRole('button', { name: 'Larger text' }).click();
  expect(Number.parseFloat(await style('fontSize'))).toBeGreaterThan(size);
  await expectSamePlace(page, place, 'larger text, old rows');
  await expect.poll(() => longestRow(page)).toBeLessThan(longest);
  await settled(page);
  await expectSamePlace(page, place, 'larger text, new rows');

  const leading = Number.parseFloat(await style('lineHeight'));
  await sheet.getByRole('radio', { name: 'Loose' }).click();
  expect(Number.parseFloat(await style('lineHeight'))).toBeGreaterThan(leading);

  const width = await columnWidth();
  await sheet.getByRole('radio', { name: 'Narrow' }).click();
  expect(await columnWidth()).toBeLessThan(width);

  await sheet.getByRole('radio', { name: 'Literata' }).click();
  expect(await style('fontFamily')).toContain('Literata');

  const colorsOff = toggleIn(sheet, 'Word colors', 'Off');
  await colorsOff.click();
  const cued = article(page).locator('[data-cue="connector"]').first();
  const foreground = await colorOf(page, 'var(--color-foreground)');
  expect(await cued.evaluate((token) => getComputedStyle(token).color)).toBe(
    foreground
  );

  await colorsOff.click();
  await expect(colorsOff).toBeChecked();

  const widthWithNumbers = await columnWidth();
  const numbersOff = toggleIn(sheet, 'Line numbers', 'Off');
  await numbersOff.click();
  expect(await columnWidth()).toBeGreaterThan(widthWithNumbers);
  expect(
    await rows(page)
      .first()
      .evaluate((row) => getComputedStyle(row, '::before').content)
  ).toBe('none');
  await numbersOff.click();
  await expect(numbersOff).toBeChecked();

  const chosen = {
    fontSize: await style('fontSize'),
    lineHeight: await style('lineHeight'),
    fontFamily: await style('fontFamily'),
    width: await columnWidth()
  };
  await openText(page, 'chapter.txt', CHAPTER);
  expect({
    fontSize: await style('fontSize'),
    lineHeight: await style('lineHeight'),
    fontFamily: await style('fontFamily'),
    width: await columnWidth()
  }).toEqual(chosen);
  await laidOut(page);
  expect(await cued.evaluate((token) => getComputedStyle(token).color)).toBe(
    foreground
  );
  expect(
    await rows(page)
      .first()
      .evaluate((row) => getComputedStyle(row, '::before').content)
  ).toBe('none');
});

test('toggling line numbers reflows the column and keeps the reading place', async ({
  page
}) => {
  await openText(page, 'chapter.txt', CHAPTER);
  await laidOut(page);
  await settled(page);
  await scrollIntoLongParagraph(page);

  const sheet = await openSettings(page);
  const paragraph = paragraphs(page).first();
  const columnWidth = () =>
    paragraph.evaluate((element) => element.getBoundingClientRect().width);

  const placeBeforeNumbers = await firstVisibleCharacter(page);
  const widthWithNumbers = await columnWidth();
  const longestWithNumbers = await longestRow(page);
  const numbersOff = toggleIn(sheet, 'Line numbers', 'Off');
  const numbersOn = toggleIn(sheet, 'Line numbers', 'On');

  await numbersOff.click();
  expect(await columnWidth()).toBeGreaterThan(widthWithNumbers);
  expect(
    await rows(page)
      .first()
      .evaluate((row) => getComputedStyle(row, '::before').content)
  ).toBe('none');
  await expect.poll(() => longestRow(page)).toBeGreaterThan(longestWithNumbers);
  await settled(page);
  await expectSamePlace(page, placeBeforeNumbers, 'line numbers off');
  await numbersOff.click();
  await expect(numbersOff).toBeChecked();

  await numbersOn.click();
  expect(await columnWidth()).toBeCloseTo(widthWithNumbers, 0);
  expect(
    markerText(
      await rows(page)
        .first()
        .evaluate((row) => getComputedStyle(row, '::before').content)
    )
  ).toBe('1');
  await expect
    .poll(() => longestRow(page))
    .toBeLessThanOrEqual(longestWithNumbers);
  await settled(page);
  await expectSamePlace(page, placeBeforeNumbers, 'line numbers on');
});

const MIXED = Array.from(
  { length: 55 },
  (_, index) =>
    `Holmes said: «Мой дорогой Ватсон, я должен рассказать вам одну удивительную историю. Было уже поздно, когда мы услышали приближающийся экипаж. На улице сверкала молния, а дождь бил по окнам. В коридоре стоял незнакомый человек в тёмном пальто». This was the message that he read before dawn. ${index}.`
).join('\n\n');

for (const [script, text, held] of [
  ['Latin', CHAPTER, '**/literata-latin-wght-*.woff2'],
  ['Cyrillic', MIXED, '**/literata-cyrillic-wght-*.woff2']
] as const) {
  test(`a ${script} font file that finishes loading after the font is chosen keeps the first visible text`, async ({
    page
  }) => {
    let release = () => {};
    const loaded = new Promise<void>((resolve) => (release = resolve));
    await page.route(held, async (route) => {
      await loaded;
      await route.continue();
    });
    await openText(page, 'chapter.txt', text);
    await laidOut(page);
    await settled(page);
    await scrollIntoLongParagraph(page);
    const sheet = await openSettings(page);
    await sheet.getByRole('radio', { name: 'Literata' }).click();
    await sheet.getByRole('button', { name: 'Close' }).click();
    await expect(sheet).toHaveCount(0);
    await settled(page);
    const place = await firstVisibleCharacter(page);
    release();
    await page.evaluate(() => document.fonts.ready);
    await settled(page);
    await expectSamePlace(page, place, 'font loaded late');
  });
}

test('Reset appears once a setting changes, restores every default, and Undo brings the choices back', async ({
  page
}) => {
  await openText(page, 'rain.txt', SHORT);
  const sheet = await openSettings(page);
  const reset = sheet.getByRole('button', { name: 'Reset' });
  const undo = sheet.getByRole('button', { name: 'Undo' });
  await expect(reset).toHaveCount(0);

  await sheet.getByRole('button', { name: 'Larger text' }).click();
  await sheet.getByRole('radio', { name: 'Loose' }).click();
  await sheet.getByRole('radio', { name: 'Narrow' }).click();
  await sheet.getByRole('radio', { name: 'Literata' }).click();
  await toggleIn(sheet, 'Word colors', 'Off').click();
  await toggleIn(sheet, 'Line numbers', 'Off').click();
  expect(await visibleLines(sheet)).toEqual([
    'Text settings',
    'Reset',
    'Text size',
    '20 px',
    ...DIALOG_TEXT.slice(3)
  ]);
  await expectVisibleTapTarget(reset);
  const reader = page.locator('[data-reader]');
  const chosen = {
    'data-size': 'xl',
    'data-spacing': 'loose',
    'data-width': 'narrow',
    'data-font': 'serif',
    'data-colors': 'off',
    'data-numbers': 'off'
  };
  const defaults = {
    'data-size': 'lg',
    'data-spacing': 'normal',
    'data-width': 'medium',
    'data-font': 'mono',
    'data-colors': 'on',
    'data-numbers': 'on'
  };
  const shown = () =>
    reader.evaluate((element) =>
      Object.fromEntries(
        [
          'data-size',
          'data-spacing',
          'data-width',
          'data-font',
          'data-colors',
          'data-numbers'
        ].map((name) => [name, element.getAttribute(name)])
      )
    );
  expect(await shown()).toEqual(chosen);

  await reset.click();
  expect(await shown()).toEqual(defaults);
  await expect(reset).toHaveCount(0);
  await undo.click();
  expect(await shown()).toEqual(chosen);
  await expect(undo).toHaveCount(0);
  await expect(reset).toBeVisible();
  await sheet.getByRole('button', { name: 'Close' }).click();
  await openText(page, 'rain.txt', SHORT);
  expect(await shown()).toEqual(chosen);

  await (
    await openSettings(page)
  )
    .getByRole('button', { name: 'Reset' })
    .click();
  await sheet.getByRole('button', { name: 'Close' }).click();
  await openText(page, 'rain.txt', SHORT);
  expect(await shown()).toEqual(defaults);
});

test('the reader works and its settings apply when storage throws', async ({
  page
}) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, 'localStorage', {
      get() {
        throw new DOMException('Storage is blocked.', 'SecurityError');
      }
    });
  });
  await openText(page, 'rain.txt', SHORT);
  await laidOut(page);
  const sheet = await openSettings(page);
  await sheet.getByRole('radio', { name: 'Literata' }).click();
  expect(
    await paragraphs(page)
      .first()
      .evaluate((element) => getComputedStyle(element).fontFamily)
  ).toContain('Literata');
});

test('the header shows reading progress as it scrolls, reflows, saves, and reopens', async ({
  page
}) => {
  const progress = page.getByRole('progressbar', { name: 'Reading progress' });
  const release = await holdLayout(page);
  await openText(page, 'chapter.txt', CHAPTER);
  await expect(progress).toHaveText('0%');
  await expect(progress).toHaveAttribute('aria-valuenow', '0');
  await expect(progress).toHaveAttribute('aria-valuetext', '0%');
  await expect(rows(page)).toHaveCount(0);
  release();

  await laidOut(page);
  await settled(page);
  await expect(progress).toHaveText('0%');
  await expect(progress).toHaveAttribute('aria-valuenow', '0');

  await scrollToMiddle(page);
  await nextFrames(page);
  await expect(progress).not.toHaveText('0%');
  const midText = (await progress.innerText()).trim();
  const midMatch = /^(\d+)%$/.exec(midText);
  expect(midMatch).not.toBeNull();
  const midPercent = Number(midMatch![1]);
  expect(midPercent).toBeGreaterThan(20);
  expect(midPercent).toBeLessThan(85);
  await expect(progress).toHaveAttribute('aria-valuenow', String(midPercent));
  await expect(progress).toHaveAttribute('aria-valuetext', midText);

  const sheet = await openSettings(page);
  await sheet.getByRole('button', { name: 'Larger text' }).click();
  await sheet.getByRole('button', { name: 'Close' }).click();
  await expect(sheet).toBeHidden();
  await settled(page);
  const afterText = (await progress.innerText()).trim();
  const afterMatch = /^(\d+)%$/.exec(afterText);
  expect(afterMatch).not.toBeNull();
  const afterPercent = Number(afterMatch![1]);
  expect(Math.abs(afterPercent - midPercent)).toBeLessThanOrEqual(1);
  await expect(progress).toHaveAttribute('aria-valuenow', String(afterPercent));
  await expect(progress).toHaveAttribute('aria-valuetext', afterText);

  await page.getByRole('button', { name: 'Close' }).click();
  const saved = page
    .getByRole('main')
    .getByRole('listitem')
    .getByRole('button', { name: 'chapter', exact: true });
  await expect(saved).toContainText(afterText);
  await expect(saved).toHaveAccessibleDescription(afterText);

  const holdReopen = await holdLayout(page);
  await saved.click();
  await expect(progress).toHaveText(afterText);
  await expect(progress).toHaveAttribute('aria-valuenow', String(afterPercent));
  await expect(rows(page)).toHaveCount(0);
  holdReopen();
  await laidOut(page);
  await settled(page);
  await expect(progress).toHaveText(afterText);

  await page.evaluate(() =>
    window.scrollTo(0, document.documentElement.scrollHeight)
  );
  await nextFrames(page);
  await expect(progress).toHaveText('100%');
  await expect(progress).toHaveAttribute('aria-valuenow', '100');
  await expect(progress).toHaveAttribute('aria-valuetext', '100%');

  await page.getByRole('button', { name: 'Close' }).click();
  await expect(saved).toContainText('100%');
  await expect(saved).toHaveAccessibleDescription('100%');

  const holdBottomReopen = await holdLayout(page);
  await saved.click();
  await expect(progress).toHaveText('100%');
  await expect(progress).toHaveAttribute('aria-valuenow', '100');
  await expect(rows(page)).toHaveCount(0);
  holdBottomReopen();
  await laidOut(page);
  await settled(page);
  await expect(progress).toHaveText('100%');

  await page.evaluate(() => scrollTo(0, 0));
  await nextFrames(page);
  await expect(progress).toHaveText('0%');
  await expect(progress).toHaveAttribute('aria-valuenow', '0');
});

for (const scheme of ['light', 'dark'] as const) {
  test.describe(`${scheme} screens`, () => {
    test.use({ colorScheme: scheme });

    test(`the reader states in ${scheme}`, async ({ page }) => {
      const release = await holdLayout(page);
      await openText(page, 'chapter.txt', CHAPTER);
      await shot(page, `reader-plain-${scheme}`);
      release();
      await laidOut(page);
      const longest = await longestRow(page);
      await shot(page, `reader-rows-${scheme}`);

      const sheet = await openSettings(page);
      await shot(page, `reader-settings-${scheme}`);
      await toggleIn(sheet, 'Word colors', 'Off').click();
      await sheet.getByRole('button', { name: 'Close' }).click();
      await expect(sheet).toBeHidden();
      await shot(page, `reader-colors-off-${scheme}`);

      await openSettings(page);
      await toggleIn(sheet, 'Word colors', 'On').click();
      await sheet.getByRole('button', { name: 'Larger text' }).click();
      await sheet.getByRole('button', { name: 'Larger text' }).click();
      await sheet.getByRole('button', { name: 'Close' }).click();
      await expect(sheet).toBeHidden();
      await expect.poll(() => longestRow(page)).toBeLessThan(longest);
      await shot(page, `reader-larger-${scheme}`);

      await page.evaluate(
        (text) => (location.hash = `#text=${encodeURIComponent(text)}`),
        HANDOFF
      );
      await expect(paragraphs(page)).toHaveCount(2);
      await laidOut(page);
      await shot(page, `reader-handoff-${scheme}`);

      await page.setViewportSize({ width: 667, height: 320 });
      await openSettings(page);
      await shot(page, `reader-settings-landscape-${scheme}`);
      await scrollSheetToBottom(sheet);
      await shot(page, `reader-settings-landscape-bottom-${scheme}`);
    });

    test(`cue, prose, and line-number colors reach AA on the background in ${scheme}`, async ({
      page
    }) => {
      await openText(page, 'cues.txt', ALL_CUES);
      await laidOut(page);
      const cueColors = await article(page)
        .locator('[data-cue]')
        .evaluateAll((tokens) => [
          ...new Map(
            tokens.map((token) => [
              token.getAttribute('data-cue')!,
              getComputedStyle(token).color
            ])
          )
        ]);
      expect(cueColors.map(([cue]) => cue).sort()).toEqual([
        'acronym',
        'aside',
        'connector',
        'name',
        'negation',
        'number',
        'punctuation',
        'quote'
      ]);
      const prose = await article(page)
        .locator('[data-depth] > span:not([data-cue])')
        .first()
        .evaluate((token) => getComputedStyle(token).color);
      const lineNumber = await rows(page)
        .first()
        .evaluate((row) => getComputedStyle(row, '::before').color);
      const colors: readonly (readonly [string, string])[] = [
        ...cueColors,
        ['prose', prose],
        ['line-number', lineNumber]
      ];
      const background = await page.evaluate(
        () => getComputedStyle(document.body).backgroundColor
      );
      const ratios = await contrastOver(
        page,
        colors.map(([, color]) => [[background, color], [background]] as const)
      );
      colors.forEach(([name], at) =>
        expect(ratios[at], `${name} contrast`).toBeGreaterThanOrEqual(4.5)
      );
    });

    test(`the selected setting stands out from the others in ${scheme}`, async ({
      page
    }) => {
      await openText(page, 'rain.txt', SHORT);
      const sheet = await openSettings(page);
      const groups = await sheet
        .locator('[data-slot="toggle-group"]')
        .evaluateAll((elements) =>
          elements.map((group) => {
            const surface = getComputedStyle(
              group.closest('[data-slot="dialog-content"]')!
            ).backgroundColor;
            const fill = (state: string) =>
              getComputedStyle(group.querySelector(`[data-state="${state}"]`)!)
                .backgroundColor;
            const text = getComputedStyle(
              group.querySelector('[data-state="on"]')!
            ).color;
            return { surface, on: fill('on'), off: fill('off'), text };
          })
        );
      expect(groups).toHaveLength(5);
      const ratios = await contrastOver(
        page,
        groups.flatMap(({ surface, on, off, text }) => [
          [
            [surface, on],
            [surface, off]
          ] as const,
          [
            [surface, on, text],
            [surface, on]
          ] as const
        ])
      );
      groups.forEach((_, at) => {
        expect(ratios[2 * at], `group ${at} fill`).toBeGreaterThanOrEqual(3);
        expect(ratios[2 * at + 1], `group ${at} text`).toBeGreaterThanOrEqual(
          4.5
        );
      });
    });
  });
}
