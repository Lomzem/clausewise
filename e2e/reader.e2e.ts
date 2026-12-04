import { readFileSync } from 'node:fs';
import { expect, test, type Locator, type Page } from '@playwright/test';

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
const VERY_LONG = [
  SHORT,
  'Holmes said nothing, and the fire burned low. '.repeat(24_800),
  SHORT
].join('\n\n');
const SHEET_TEXT = [
  'Text settings',
  'Text size',
  'Line spacing',
  'Tight',
  'Normal',
  'Loose',
  'Column width',
  'Narrow',
  'Medium',
  'Wide',
  'Font',
  'Sans',
  'Serif',
  'Word colors',
  'On',
  'Off',
  'Close'
];

test.use({ serviceWorkers: 'block' });

const article = (page: Page) => page.locator('article:not([aria-busy])');
const paragraphs = (page: Page) => article(page).locator('p');
const rows = (page: Page) => article(page).locator('[data-depth]');

const shot = (page: Page, name: string) =>
  page.screenshot({ path: `test-results/screens/${name}.png` });

const holdLayout = async (page: Page) => {
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route('**/workers/layout.worker-*', async (route) => {
    await held;
    await route.continue();
  });
  return release;
};

const openText = async (page: Page, name: string, text: string | Buffer) => {
  await page.goto('./');
  await page.getByLabel('Choose file').setInputFiles({
    name,
    mimeType: 'text/plain',
    buffer: Buffer.isBuffer(text) ? text : Buffer.from(text)
  });
  await expect(paragraphs(page).first()).toBeVisible();
};

const laidOut = (page: Page) =>
  expect(article(page).locator('p:not([data-rows])')).toHaveCount(0, {
    timeout: 20_000
  });

const visibleLines = async (locator: Locator) =>
  (await locator.innerText())
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '');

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

const longestRow = (page: Page) =>
  rows(page).evaluateAll((elements) =>
    Math.max(...elements.map((row) => row.textContent?.length ?? 0))
  );

const firstVisibleCharacter = (page: Page) =>
  page.evaluate(() => {
    const line = document
      .querySelector('header')!
      .getBoundingClientRect().bottom;
    const range = document.createRange();
    let offset = 0;
    for (const paragraph of document.querySelectorAll('article p')) {
      const walker = document.createTreeWalker(paragraph, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const text = node.textContent ?? '';
        for (let at = 0; at < text.length; at += 1) {
          if (/\s/.test(text[at]!)) continue;
          range.setStart(node, at);
          range.setEnd(node, at + 1);
          if (range.getBoundingClientRect().bottom > line) return offset;
          offset += 1;
        }
      }
    }
    return offset;
  });

const expectSamePlace = async (page: Page, before: number, when: string) => {
  const after = await firstVisibleCharacter(page);
  const row = await longestRow(page);
  expect(
    Math.abs(after - before),
    `${when}: ${before} -> ${after}`
  ).toBeLessThanOrEqual(row);
};

const settled = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        const quiet = 1_000;
        const observer = new MutationObserver(() => {
          clearTimeout(timer);
          timer = setTimeout(done, quiet);
        });
        const done = () => {
          observer.disconnect();
          resolve();
        };
        let timer = setTimeout(done, quiet);
        observer.observe(document.querySelector('article')!, {
          subtree: true,
          childList: true,
          attributes: true
        });
      })
  );

const nextFrames = (page: Page) =>
  page.evaluate(
    () =>
      new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(resolve))
      )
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

const scrollToMiddle = (page: Page) =>
  page.evaluate(() => scrollTo(0, document.body.scrollHeight / 2));

const openSettings = async (page: Page) => {
  await page.getByRole('button', { name: 'Text settings' }).click();
  const sheet = page.getByRole('dialog', { name: 'Text settings' });
  await expect(sheet).toBeVisible();
  await page.evaluate(() =>
    Promise.all(document.getAnimations().map((animation) => animation.finished))
  );
  return sheet;
};

const scrollSheetToBottom = (sheet: Locator) =>
  sheet.evaluate((dialog) => {
    for (const element of [dialog, ...dialog.querySelectorAll('*')])
      if (/auto|scroll/.test(getComputedStyle(element).overflowY))
        element.scrollTop = element.scrollHeight;
  });

const visibleBox = (locator: Locator) =>
  locator.evaluate((element) => {
    const box = element.getBoundingClientRect();
    return {
      name: element.getAttribute('aria-label') ?? element.textContent?.trim(),
      width: Math.min(box.right, innerWidth) - Math.max(box.left, 0),
      height: Math.min(box.bottom, innerHeight) - Math.max(box.top, 0)
    };
  });

const expectVisibleTapTarget = async (locator: Locator) => {
  const box = await visibleBox(locator);
  expect(box.width, `${box.name} visible width`).toBeGreaterThanOrEqual(44);
  expect(box.height, `${box.name} visible height`).toBeGreaterThanOrEqual(44);
};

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

const expectTapTargets = async (locator: Locator) => {
  const boxes = await locator.evaluateAll((elements) =>
    elements.map((element) => {
      const { width, height } = element.getBoundingClientRect();
      return {
        name: element.getAttribute('aria-label') ?? element.textContent?.trim(),
        width,
        height
      };
    })
  );
  expect(boxes.length).toBeGreaterThan(0);
  for (const box of boxes) {
    expect(box.width, `${box.name} width`).toBeGreaterThanOrEqual(44);
    expect(box.height, `${box.name} height`).toBeGreaterThanOrEqual(44);
  }
};

test('text shows at once and each paragraph becomes indented, colored rows when its layout arrives', async ({
  page
}) => {
  const release = await holdLayout(page);
  await openText(page, 'rain.txt', SHORT);
  await expect(paragraphs(page)).toHaveCount(3);
  await expect(rows(page)).toHaveCount(0);
  expect(await visibleLines(page.locator('body'))).toEqual([
    'Close',
    'rain',
    ...SHORT.split('\n\n')
  ]);
  release();

  await laidOut(page);
  const rowTexts = await rows(page).allInnerTexts();
  expect(await visibleLines(page.locator('body'))).toEqual([
    'Close',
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
      left: row.firstElementChild!.getBoundingClientRect().left
    }))
  );
  const leftAt = (depth: number) =>
    indents.find((row) => row.depth === depth)?.left;
  expect(new Set(indents.map((row) => row.depth)).size).toBeGreaterThan(1);
  for (const { depth, left } of indents) {
    for (const other of indents.filter((row) => row.depth < depth))
      expect(left).toBeGreaterThan(other.left);
    expect(left).toBe(leftAt(depth));
  }

  const roleColor = (role: string) =>
    article(page)
      .locator(`[data-role="${role}"]`)
      .first()
      .evaluate((token) => getComputedStyle(token).color);
  const foreground = await colorOf(page, 'var(--color-foreground)');
  expect(await roleColor('noun')).toBe(
    await colorOf(page, 'var(--color-pos-noun)')
  );
  expect(await roleColor('verb')).toBe(
    await colorOf(page, 'var(--color-pos-verb)')
  );
  expect(await roleColor('noun')).not.toBe(foreground);
  expect(await roleColor('punctuation')).toBe(foreground);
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
  await openText(page, 'chapter.txt', CHAPTER);
  await laidOut(page);
  await scrollToMiddle(page);
  await page.evaluate(
    (text) => (location.hash = `#text=${encodeURIComponent(text)}`),
    HANDOFF
  );
  await expect(paragraphs(page)).toHaveCount(2);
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
    expect(await controls.count()).toBe(13);
    for (const control of await controls.all()) {
      await control.scrollIntoViewIfNeeded();
      await expectVisibleTapTarget(control);
    }
  });
}

test('in landscape, a tap on any settings control at the edge of the scrolled sheet applies it and keeps the sheet open', async ({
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
  for (const name of [
    'Tight',
    'Loose',
    'Normal',
    'Narrow',
    'Wide',
    'Medium',
    'Serif',
    'Sans',
    'Off',
    'On'
  ]) {
    const radio = sheet.getByRole('radio', { name, exact: true });
    await tapAfterScrollingToBottom(radio);
    await expect(radio).toBeChecked();
  }
});

test('the settings sheet changes type live, keeps the reading place, and remembers the choices', async ({
  page
}) => {
  await openText(page, 'chapter.txt', CHAPTER);
  await laidOut(page);
  await expectTapTargets(page.locator('header button'));
  await settled(page);
  await scrollIntoLongParagraph(page);

  const sheet = await openSettings(page);
  expect(await visibleLines(sheet)).toEqual(SHEET_TEXT);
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

  await sheet.getByRole('radio', { name: 'Serif' }).click();
  expect(await style('fontFamily')).not.toContain('Geist');

  await sheet.getByRole('radio', { name: 'Off' }).click();
  const noun = article(page).locator('[data-role="noun"]').first();
  expect(await noun.evaluate((token) => getComputedStyle(token).color)).toBe(
    await colorOf(page, 'var(--color-foreground)')
  );

  await sheet.getByRole('radio', { name: 'Off' }).click();
  await expect(sheet.getByRole('radio', { name: 'Off' })).toBeChecked();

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
  expect(await noun.evaluate((token) => getComputedStyle(token).color)).toBe(
    await colorOf(page, 'var(--color-foreground)')
  );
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
  await sheet.getByRole('radio', { name: 'Serif' }).click();
  expect(
    await paragraphs(page)
      .first()
      .evaluate((element) => getComputedStyle(element).fontFamily)
  ).not.toContain('Geist');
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
      await sheet.getByRole('radio', { name: 'Off' }).click();
      await sheet.getByRole('button', { name: 'Close' }).click();
      await expect(sheet).toBeHidden();
      await shot(page, `reader-colors-off-${scheme}`);

      await openSettings(page);
      await sheet.getByRole('radio', { name: 'On' }).click();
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

    test(`word colors reach AA on the background in ${scheme}`, async ({
      page
    }) => {
      await openText(page, 'chapter.txt', CHAPTER);
      await laidOut(page);
      const colors = await article(page)
        .locator('[data-role]')
        .evaluateAll((tokens) => [
          ...new Map(
            tokens.map((token) => [
              token.getAttribute('data-role'),
              getComputedStyle(token).color
            ])
          )
        ]);
      expect(colors.length).toBeGreaterThanOrEqual(8);
      const background = await page.evaluate(
        () => getComputedStyle(document.body).backgroundColor
      );
      const ratios = await contrastOver(
        page,
        colors.map(([, color]) => [[background, color], [background]] as const)
      );
      colors.forEach(([role], at) =>
        expect(ratios[at], `${role} contrast`).toBeGreaterThanOrEqual(4.5)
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
              group.closest('[data-slot="sheet-content"]')!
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
      expect(groups).toHaveLength(4);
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
