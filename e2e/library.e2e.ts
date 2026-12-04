import { readFileSync } from 'node:fs';
import { expect, test, type Locator, type Page } from '@playwright/test';
import {
  article,
  expectSamePlace,
  expectTapTargets,
  expectVisibleTapTarget,
  firstVisibleCharacter,
  laidOut,
  nextFrames,
  openText,
  paragraphs,
  scrollToMiddle,
  settled,
  shot
} from './reading.ts';

const CHAPTER = readFileSync(
  new URL(
    '../src/lib/layout/corpus/chapter-scandal-in-bohemia.txt',
    import.meta.url
  )
);
const ALICE = new URL('fixtures/alice.epub', import.meta.url).pathname;
const ARTICLE = readFileSync(
  new URL('fixtures/article.html', import.meta.url),
  'utf8'
);
const ARTICLE_URL = 'https://en.wikipedia.org/wiki/Clause';
const REDIRECTING_URL = 'https://en.m.wikipedia.org/wiki/Clause';
const WORKER = 'https://clausewise-fetch.lawjaylee1.workers.dev/';
const CHOICES = ['Paste text', 'Open link', 'Choose file'];
const NOTES = {
  rain: 'When the rain stopped, the children ran into the garden.',
  letter: 'She did not answer the letter that arrived on Monday.',
  fire: 'Holmes rose from the fire and walked to the window.'
};

test.use({ serviceWorkers: 'block' });

const visibleLines = async (page: Page) =>
  (await page.locator('body').innerText())
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '');

const library = (page: Page) => page.getByRole('main').getByRole('listitem');

const saved = (page: Page, title: string) =>
  library(page).getByRole('button', { name: title, exact: true });

const close = (page: Page) =>
  page.getByRole('button', { name: 'Close' }).click();

const animationsDone = (page: Page) =>
  page.evaluate(() =>
    Promise.all(document.getAnimations().map((animation) => animation.finished))
  );

const saveNotes = async (page: Page) => {
  for (const [name, text] of Object.entries(NOTES)) {
    await openText(page, `${name}.txt`, text);
    await close(page);
  }
  await expect(library(page)).toHaveCount(3);
};

const firstVisibleParagraph = (page: Page) =>
  page.evaluate(() => {
    const line = document
      .querySelector('header')!
      .getBoundingClientRect().bottom;
    return [...document.querySelectorAll('article p')].findIndex(
      (paragraph) => paragraph.getBoundingClientRect().bottom > line
    );
  });

const storedPlaces = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<unknown[]>((resolve, reject) => {
        const request = indexedDB.open('clausewise');
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const database = request.result;
          const all = database
            .transaction('places', 'readwrite')
            .objectStore('places')
            .getAll();
          all.onsuccess = () => {
            database.close();
            resolve(all.result);
          };
          all.onerror = () => {
            database.close();
            reject(all.error);
          };
        };
      })
  );

const visibleAnchor = (page: Page) =>
  page.evaluate(() => {
    const line = document
      .querySelector('header')!
      .getBoundingClientRect().bottom;
    const range = document.createRange();
    const all = [...document.querySelectorAll('article p')];
    const index = all.findIndex(
      (paragraph) => paragraph.getBoundingClientRect().bottom > line
    );
    let offset = 0;
    const walker = document.createTreeWalker(all[index]!, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const text = node.textContent ?? '';
      for (let at = 0; at < text.length; at += 1) {
        if (text[at]!.trim() === '') continue;
        range.setStart(node, at);
        range.setEnd(node, at + 1);
        if (range.getBoundingClientRect().bottom > line)
          return { index, offset };
        offset += 1;
      }
    }
    return { index, offset };
  });

const placeSaved = async (page: Page) => {
  const anchor = await visibleAnchor(page);
  await expect.poll(() => storedPlaces(page)).toEqual([anchor]);
};

const openChapterInMiddle = async (page: Page) => {
  await openText(page, 'chapter.txt', CHAPTER);
  await laidOut(page);
  await settled(page);
  await scrollToMiddle(page);
  await nextFrames(page);
  const place = await firstVisibleCharacter(page);
  expect(place).toBeGreaterThan(1_000);
  return place;
};

const reopenChapter = async (page: Page) => {
  await saved(page, 'chapter').click();
  await laidOut(page);
  await settled(page);
};

const expectTargetGaps = async (locator: Locator, gap: number) => {
  const boxes = await locator.evaluateAll((elements) =>
    elements.map((element) => {
      const { left, right, top, bottom } = element.getBoundingClientRect();
      return {
        name: element.getAttribute('aria-label') ?? element.textContent?.trim(),
        left,
        right,
        top,
        bottom
      };
    })
  );
  for (const [at, first] of boxes.entries())
    for (const second of boxes.slice(at + 1))
      expect(
        Math.max(
          second.left - first.right,
          first.left - second.right,
          second.top - first.bottom,
          first.top - second.bottom
        ),
        `gap between ${first.name} and ${second.name}`
      ).toBeGreaterThanOrEqual(gap);
};

const blockLocalStorage = (page: Page) =>
  page.addInitScript(() => {
    Object.defineProperty(window, 'localStorage', {
      get() {
        throw new DOMException('Storage is blocked.', 'SecurityError');
      }
    });
  });

const routeArticle = (page: Page) =>
  page.route(`${WORKER}**`, (route) =>
    route.fulfill({
      status: 200,
      body: ARTICLE,
      headers: {
        'Content-Type': 'text/html; charset=utf-8',
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Expose-Headers': 'X-Final-URL',
        'X-Final-URL': ARTICLE_URL
      }
    })
  );

const blockWorker = async (page: Page) => {
  await page.unroute(`${WORKER}**`);
  await page.route(`${WORKER}**`, (route) => route.abort('failed'));
};

const removeOpenDocument = async (page: Page) => {
  await page.getByRole('button', { name: 'Remove' }).click();
  const undo = page.getByRole('button', { name: 'Undo' });
  await expect(undo).toBeVisible();
  await animationsDone(page);
  return undo;
};

test('an imported document is listed after a reload and opens from the list', async ({
  page
}) => {
  await openText(page, 'rain.txt', NOTES.rain);
  await page.reload();
  await expect(saved(page, 'rain')).toBeVisible();
  expect(await visibleLines(page)).toEqual([...CHOICES, 'rain']);
  await expectTapTargets(library(page).getByRole('button'));
  await expect(
    saved(page, 'rain').locator('svg[aria-hidden="true"]')
  ).toHaveCount(1);

  await saved(page, 'rain').click();
  await expect(paragraphs(page)).toHaveText([NOTES.rain]);
  await expect(article(page).getByRole('heading', { level: 1 })).toHaveText(
    'rain'
  );
});

test('the list puts the most recently opened document first', async ({
  page
}) => {
  await saveNotes(page);
  await expect(library(page)).toHaveText(['fire', 'letter', 'rain']);
  await saved(page, 'rain').click();
  await expect(paragraphs(page)).toHaveText([NOTES.rain]);
  await close(page);
  await expect(library(page)).toHaveText(['rain', 'fire', 'letter']);
  expect(await visibleLines(page)).toEqual([
    ...CHOICES,
    'rain',
    'fire',
    'letter'
  ]);
});

test('the reading place survives a reload', async ({ page }) => {
  await openText(page, 'chapter.txt', CHAPTER);
  await laidOut(page);
  await settled(page);
  await scrollToMiddle(page);
  await nextFrames(page);
  const place = await firstVisibleCharacter(page);
  expect(place).toBeGreaterThan(1_000);
  await close(page);
  await expect(saved(page, 'chapter')).toBeVisible();

  await page.reload();
  await saved(page, 'chapter').click();
  await laidOut(page);
  await settled(page);
  await expectSamePlace(page, place, 'after a reload');
});

test('a removed document disappears at once and Undo brings it back', async ({
  page
}) => {
  await openText(page, 'rain.txt', NOTES.rain);
  await expectTapTargets(page.locator('header button'));
  await expectTargetGaps(page.locator('header button'), 8);
  const removeBox = await page
    .getByRole('button', { name: 'Remove' })
    .boundingBox();
  const closeBox = await page
    .getByRole('button', { name: 'Close' })
    .boundingBox();
  expect(removeBox!.x).toBeGreaterThan(closeBox!.x);
  expect(removeBox!.x + removeBox!.width).toBeLessThan(
    page.viewportSize()!.width / 2
  );
  const undo = await removeOpenDocument(page);
  await expect(library(page)).toHaveCount(0);
  expect(await visibleLines(page)).toEqual([...CHOICES, 'Removed', 'Undo']);
  await expectVisibleTapTarget(undo);

  await undo.click();
  await expect(saved(page, 'rain')).toBeVisible();
  await page.reload();
  await expect(saved(page, 'rain')).toBeVisible();
});

test('a removed document stays removed after a reload', async ({ page }) => {
  await openText(page, 'rain.txt', NOTES.rain);
  await removeOpenDocument(page);
  await page.reload();
  await expect(page.getByRole('button', { name: 'Paste text' })).toBeVisible();
  await page.waitForLoadState('networkidle');
  expect(await visibleLines(page)).toEqual(CHOICES);
});

test('importing the same EPUB again opens the saved entry at its place', async ({
  page
}) => {
  const importAlice = async () => {
    await page.getByLabel('Choose file').setInputFiles(ALICE);
    await expect(article(page).getByRole('heading', { level: 1 })).toHaveText(
      "Alice's Adventures in Wonderland"
    );
  };
  await page.goto('./');
  await importAlice();
  await scrollToMiddle(page);
  await nextFrames(page);
  const place = await firstVisibleParagraph(page);
  expect(place).toBeGreaterThan(100);
  await close(page);

  await importAlice();
  expect(await firstVisibleParagraph(page)).toBe(place);
  await close(page);
  await expect(library(page)).toHaveText(["Alice's Adventures in Wonderland"]);
});

test('opening the same link again uses the saved copy without a fetch', async ({
  page
}) => {
  await page.route(`${ARTICLE_URL}*`, (route) => route.abort('failed'));
  await routeArticle(page);
  await page.goto(`./#url=${encodeURIComponent(ARTICLE_URL)}`);
  const heading = article(page).getByRole('heading', { level: 1 });
  await expect(heading).toHaveText('Clause');
  await close(page);

  await blockWorker(page);
  await page.goto(`./#url=${encodeURIComponent(`${ARTICLE_URL}#Syntax`)}`);
  await expect(heading).toHaveText('Clause');
  await close(page);
  await expect(library(page)).toHaveText(['Clause']);
});

test('a link that redirected opens from the saved copy without a fetch', async ({
  page
}) => {
  await page.route(`${REDIRECTING_URL}*`, (route) => route.abort('failed'));
  await routeArticle(page);
  await page.goto(`./#url=${encodeURIComponent(REDIRECTING_URL)}`);
  const heading = article(page).getByRole('heading', { level: 1 });
  await expect(heading).toHaveText('Clause');
  await close(page);

  await blockWorker(page);
  await page.goto(`./#url=${encodeURIComponent(REDIRECTING_URL)}`);
  await expect(heading).toHaveText('Clause');
  await close(page);
  await expect(library(page)).toHaveText(['Clause']);
});

test('closing and reopening five times keeps the same first character', async ({
  page
}) => {
  await openChapterInMiddle(page);
  await placeSaved(page);
  const place = await firstVisibleCharacter(page);
  for (let cycle = 1; cycle <= 5; cycle += 1) {
    await close(page);
    await reopenChapter(page);
    expect(await firstVisibleCharacter(page), `cycle ${cycle}`).toBe(place);
  }
});

test('an untouched document reopens at the top with its title visible', async ({
  page
}) => {
  await openText(page, 'chapter.txt', CHAPTER);
  await laidOut(page);
  await settled(page);
  await close(page);
  await reopenChapter(page);
  expect(await page.evaluate(() => scrollY)).toBe(0);
  const title = article(page).getByRole('heading', { level: 1 });
  const [titleBox, headerBox] = await Promise.all([
    title.boundingBox(),
    page.locator('header').boundingBox()
  ]);
  expect(titleBox!.y).toBeGreaterThanOrEqual(headerBox!.y + headerBox!.height);
});

test('an idle second tab does not reset the place on Close', async ({
  page,
  context
}) => {
  await openText(page, 'chapter.txt', CHAPTER);
  await laidOut(page);
  const idle = await context.newPage();
  await idle.goto('./');
  await reopenChapter(idle);

  await settled(page);
  await scrollToMiddle(page);
  await nextFrames(page);
  await placeSaved(page);
  const place = await firstVisibleCharacter(page);

  await close(idle);
  await reopenChapter(idle);
  await expectSamePlace(idle, place, 'after the idle tab closed');
});

test('a place saved after another tab removed the document is dropped', async ({
  page,
  context
}) => {
  await openText(page, 'chapter.txt', CHAPTER);
  await laidOut(page);
  const other = await context.newPage();
  await other.goto('./');
  await reopenChapter(other);
  await removeOpenDocument(other);

  await scrollToMiddle(page);
  await nextFrames(page);
  await close(page);
  expect(await storedPlaces(page)).toEqual([]);

  await openText(page, 'chapter.txt', CHAPTER);
  await laidOut(page);
  expect(await page.evaluate(() => scrollY)).toBe(0);
  await close(page);
  await reopenChapter(page);
  expect(await page.evaluate(() => scrollY)).toBe(0);
});

test('a lost database connection reconnects on the next save', async ({
  page
}) => {
  await page.addInitScript(() => {
    const connections: IDBDatabase[] = [];
    Object.assign(window, { connections });
    const open = IDBFactory.prototype.open;
    IDBFactory.prototype.open = function (...args) {
      const request = open.apply(this, args);
      request.addEventListener('success', () =>
        connections.push(request.result)
      );
      return request;
    };
  });
  await openChapterInMiddle(page);
  await placeSaved(page);
  await page.evaluate(() => {
    for (const connection of (
      window as unknown as { connections: IDBDatabase[] }
    ).connections)
      connection.close();
  });

  await page.evaluate(() => scrollBy(0, 2_000));
  await nextFrames(page);
  await page.waitForTimeout(700);
  await page.evaluate(() => scrollBy(0, 1_000));
  await nextFrames(page);
  const place = await firstVisibleCharacter(page);
  await close(page);
  await reopenChapter(page);
  await expectSamePlace(page, place, 'after reconnecting');
});

test('a remove that fails keeps the document and says so', async ({ page }) => {
  await page.addInitScript(() => {
    const remove = IDBObjectStore.prototype.delete;
    IDBObjectStore.prototype.delete = function (query) {
      if ('failRemove' in window)
        throw new DOMException('Forced failure.', 'UnknownError');
      return remove.call(this, query);
    };
  });
  await openText(page, 'rain.txt', NOTES.rain);
  await page.evaluate(() => Object.assign(window, { failRemove: true }));
  await page.getByRole('button', { name: 'Remove' }).click();
  await expect(page.getByText("This couldn't be removed.")).toBeVisible();
  await expect(saved(page, 'rain')).toBeVisible();
  await animationsDone(page);
  expect(await visibleLines(page)).toEqual([
    ...CHOICES,
    'rain',
    "This couldn't be removed."
  ]);
  await page.reload();
  await expect(saved(page, 'rain')).toBeVisible();
});

test('with localStorage blocked, Remove still offers Undo', async ({
  page
}) => {
  await blockLocalStorage(page);
  await openText(page, 'rain.txt', NOTES.rain);
  const undo = await removeOpenDocument(page);
  await undo.click();
  await expect(saved(page, 'rain')).toBeVisible();
});

test('Undo brings back the reading place', async ({ page }) => {
  const place = await openChapterInMiddle(page);
  const undo = await removeOpenDocument(page);
  await undo.click();
  await reopenChapter(page);
  await expectSamePlace(page, place, 'after Undo');
});

test('the place saved while reading survives a reload without Close', async ({
  page
}) => {
  const place = await openChapterInMiddle(page);
  await placeSaved(page);
  await page.reload();
  await reopenChapter(page);
  await expectSamePlace(page, place, 'after a reload');
});

test('without IndexedDB the app still imports and reads, and saves nothing', async ({
  page
}) => {
  await page.addInitScript(() => {
    IDBFactory.prototype.open = () => {
      throw new DOMException('IndexedDB is blocked.', 'SecurityError');
    };
  });
  await openText(page, 'rain.txt', NOTES.rain);
  await expect(paragraphs(page)).toHaveText([NOTES.rain]);
  await expect(page.getByRole('button', { name: 'Remove' })).toHaveCount(0);
  await close(page);
  await expect(page.getByRole('button', { name: 'Paste text' })).toBeVisible();
  expect(await visibleLines(page)).toEqual(CHOICES);
});

for (const scheme of ['light', 'dark'] as const) {
  test(`library screens in ${scheme}`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: scheme });
    await page.goto('./');
    await expect(
      page.getByRole('button', { name: 'Paste text' })
    ).toBeVisible();
    await shot(page, `library-empty-${scheme}`);

    await saveNotes(page);
    await shot(page, `library-three-${scheme}`);

    await saved(page, 'rain').click();
    await expect(page.getByRole('button', { name: 'Remove' })).toBeVisible();
    await laidOut(page);
    await shot(page, `library-reader-${scheme}`);

    await removeOpenDocument(page);
    await shot(page, `library-undo-${scheme}`);
  });
}
