import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, test, type Locator, type Page } from '@playwright/test';
import {
  article,
  expectSamePlace,
  expectTapTargets,
  expectVisibleTapTarget,
  firstVisibleCharacter,
  homeChoices,
  installLayoutStabilityTracker,
  laidOut,
  nextFrames,
  openText,
  paragraphs,
  readLayoutStability,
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
const ALICE = fileURLToPath(new URL('fixtures/alice.epub', import.meta.url));
const ARTICLE = readFileSync(
  new URL('fixtures/article.html', import.meta.url),
  'utf8'
);
const ARTICLE_URL = 'https://en.wikipedia.org/wiki/Clause';
const REDIRECTING_URL = 'https://en.m.wikipedia.org/wiki/Clause';
const PHRASE_URL = 'https://en.wikipedia.org/wiki/Phrase';
const TERM_URL = 'https://en.wikipedia.org/wiki/Term';
const PHRASE = ARTICLE.replaceAll('Clause', 'Phrase');
const WORKER = 'https://clausewise-fetch.lawjaylee1.workers.dev/';
const LONG_TITLES = [
  'The Adventure of the Speckled Band and Other Stories, Part One',
  'The Adventure of the Speckled Band and Other Stories, Part Two'
];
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
    Promise.allSettled(
      document.getAnimations().map((animation) => animation.finished)
    )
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

const routeRedirects = async (
  page: Page,
  redirects: Record<string, readonly [final: string, html: string]>
) => {
  await page.route('https://en.wikipedia.org/**', (route) =>
    route.abort('failed')
  );
  await page.route(`${WORKER}**`, (route) => {
    const requested = new URL(route.request().url()).searchParams.get('url')!;
    const [final, html] = redirects[requested]!;
    return route.fulfill({
      status: 200,
      body: html,
      headers: {
        'Content-Type': 'text/html; charset=utf-8',
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Expose-Headers': 'X-Final-URL',
        'X-Final-URL': final
      }
    });
  });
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
  await close(page);
  await page.reload();
  await expect(saved(page, 'rain')).toBeVisible();
  expect(await visibleLines(page)).toEqual([
    ...(await homeChoices(page)),
    'Library 1',
    'Edit',
    'rain'
  ]);
  await expectTapTargets(library(page).getByRole('button'));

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
    ...(await homeChoices(page)),
    'Library 3',
    'Edit',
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
  expect(await visibleLines(page)).toEqual([
    ...(await homeChoices(page)),
    'Removed “rain”',
    'Undo'
  ]);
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
  await expect(page.getByRole('button', { name: 'Paste' })).toBeVisible();
  await page.waitForLoadState('networkidle');
  expect(await visibleLines(page)).toEqual(await homeChoices(page));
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
  await expect(library(page)).toHaveCount(1);
});

const shownProgress = async (page: Page, title: string, at: RegExp) => {
  const row = saved(page, title);
  await expect(row).toContainText(at);
  const shown = at.exec(await row.innerText())![0];
  await expect(row).toHaveAccessibleDescription(shown);
};

test('a saved document shows how far it was read, even inside one long paragraph', async ({
  page
}) => {
  await openText(page, 'chapter.txt', CHAPTER.toString().replace(/\s+/g, ' '));
  await laidOut(page);
  await settled(page);
  await scrollToMiddle(page);
  await nextFrames(page);
  await placeSaved(page);
  await close(page);
  await shownProgress(page, 'chapter', /(?<!\d)(2[5-9]|[3-6]\d|7[0-5])%/);

  await reopenChapter(page);
  await page.evaluate(() => scrollTo(0, document.body.scrollHeight));
  await nextFrames(page);
  await placeSaved(page);
  await close(page);
  await shownProgress(page, 'chapter', /(?<!\d)(9\d|100)%/);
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

test('a lost database connection reconnects and keeps the first save after it', async ({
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
    ...(await homeChoices(page)),
    'Library 1',
    'Edit',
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

test('a reload reopens the place the reader last showed, even when storage missed it and still refuses writes, and a reload after Close shows the library', async ({
  page
}) => {
  await failSaves(page);
  await openText(page, 'chapter.txt', CHAPTER);
  await laidOut(page);
  await settled(page);
  await savesFail(page);
  await scrollToMiddle(page);
  await nextFrames(page);
  const place = await firstVisibleCharacter(page);
  await expect(saveFailed(page)).toBeVisible();
  await savesKeepFailing(page);
  await page.reload();
  await laidOut(page);
  await settled(page);
  await expectSamePlace(page, place, 'after a reload');
  await close(page);
  await page.reload();
  await expect(saved(page, 'chapter')).toBeVisible();
  await expect(page.locator('[data-reader]')).toHaveCount(0);
});

test("a reload reopens this tab's document after another tab opened and closed one", async ({
  page
}) => {
  const place = await openChapterInMiddle(page);
  await placeSaved(page);
  const other = await page.context().newPage();
  await openText(other, 'rain.txt', NOTES.rain);
  await close(other);
  await expect(saved(other, 'rain')).toBeVisible();
  await other.close();
  await page.reload();
  await laidOut(page);
  await settled(page);
  await expectSamePlace(page, place, 'after a reload');
});

test('with IndexedDB blocked the app still imports and reads, and says it could not save', async ({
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
  await expect(page.getByText("This couldn't be saved.")).toBeVisible();
  await close(page);
  await expect(page.getByRole('button', { name: 'Paste' })).toBeVisible();
  await expect(library(page)).toHaveCount(0);
});

test('a saved document opens itself, not the copy its link once redirected to', async ({
  page
}) => {
  await routeRedirects(page, {
    [PHRASE_URL]: [ARTICLE_URL, ARTICLE],
    [TERM_URL]: [PHRASE_URL, PHRASE]
  });
  const heading = article(page).getByRole('heading', { level: 1 });
  await page.goto(`./#url=${encodeURIComponent(PHRASE_URL)}`);
  await expect(heading).toHaveText('Clause');
  await close(page);
  await page.goto(`./#url=${encodeURIComponent(TERM_URL)}`);
  await expect(heading).toHaveText('Phrase');
  await close(page);
  await expect(library(page)).toHaveText(['Phrase', 'Clause']);

  await saved(page, 'Phrase').click();
  await expect(heading).toHaveText('Phrase');
});

test('Undo keeps a copy that another tab saved after the remove', async ({
  page,
  context
}) => {
  await openChapterInMiddle(page);
  await placeSaved(page);
  const undo = await removeOpenDocument(page);
  const other = await context.newPage();
  await openText(other, 'chapter.txt', CHAPTER);
  await close(other);

  await undo.click();
  await expect(saved(page, 'chapter')).toBeVisible();
  await reopenChapter(page);
  expect(await page.evaluate(() => scrollY)).toBe(0);
});

test('a reader opened before another tab imported the document again leaves the new place alone', async ({
  page,
  context
}) => {
  await openText(page, 'chapter.txt', CHAPTER);
  await laidOut(page);
  await settled(page);
  const other = await context.newPage();
  await other.goto('./');
  await reopenChapter(other);
  await removeOpenDocument(other);
  await openText(other, 'chapter.txt', CHAPTER);
  await close(other);

  await scrollToMiddle(page);
  await nextFrames(page);
  await close(page);
  await reopenChapter(page);
  expect(await page.evaluate(() => scrollY)).toBe(0);
});

test('an Undo that fails says so, and Retry brings the document back', async ({
  page
}) => {
  await page.addInitScript(() => {
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (...args) {
      if ('failRestore' in window)
        throw new DOMException('Forced failure.', 'QuotaExceededError');
      return put.apply(this, args);
    };
  });
  await openText(page, 'rain.txt', NOTES.rain);
  const undo = await removeOpenDocument(page);
  await page.evaluate(() => Object.assign(window, { failRestore: true }));
  await undo.click();
  const retry = page.getByRole('button', { name: 'Retry' });
  await expect(retry).toBeVisible();
  await animationsDone(page);
  expect(await visibleLines(page)).toEqual([
    ...(await homeChoices(page)),
    "This couldn't be restored.",
    'Retry'
  ]);
  await expectVisibleTapTarget(retry);

  await page.evaluate(() => Reflect.deleteProperty(window, 'failRestore'));
  await retry.click();
  await expect(saved(page, 'rain')).toBeVisible();
  await page.reload();
  await expect(saved(page, 'rain')).toBeVisible();
});

test('Remove after another tab removed the document closes the reader without Undo', async ({
  page,
  context
}) => {
  await openText(page, 'rain.txt', NOTES.rain);
  const other = await context.newPage();
  await other.goto('./');
  await saved(other, 'rain').click();
  await removeOpenDocument(other);

  await page.getByRole('button', { name: 'Remove' }).click();
  await expect(page.getByRole('button', { name: 'Paste' })).toBeVisible();
  await page.waitForTimeout(500);
  await animationsDone(page);
  expect(await visibleLines(page)).toEqual(await homeChoices(page));
});

test('Remove from the keyboard moves focus to Undo, and Undo moves it to the restored document', async ({
  page
}) => {
  await saveNotes(page);
  await saved(page, 'rain').click();
  await page.getByRole('button', { name: 'Remove' }).focus();
  await page.keyboard.press('Enter');
  const undo = page.getByRole('button', { name: 'Undo' });
  await expect(undo).toBeFocused();

  await page.keyboard.press('Enter');
  await expect(library(page)).toHaveText(['rain', 'fire', 'letter']);
  await expect(saved(page, 'rain')).toBeFocused();
});

test('when the Undo toast closes by itself, focus goes to the import controls', async ({
  page
}) => {
  await openText(page, 'rain.txt', NOTES.rain);
  await page.getByRole('button', { name: 'Remove' }).focus();
  await page.keyboard.press('Enter');
  const undo = page.getByRole('button', { name: 'Undo' });
  await expect(undo).toBeFocused();
  await expect(undo).toBeHidden({ timeout: 8_000 });
  await expect(page.getByRole('button', { name: 'Paste' })).toBeFocused();
});

test('Remove in an old reader leaves the copy another tab imported again', async ({
  page,
  context
}) => {
  await openText(page, 'rain.txt', NOTES.rain);
  const other = await context.newPage();
  await other.goto('./');
  await saved(other, 'rain').click();
  await removeOpenDocument(other);
  await openText(other, 'storm.txt', NOTES.rain);
  await close(other);

  await page.getByRole('button', { name: 'Remove' }).click();
  await expect(page.getByRole('button', { name: 'Paste' })).toBeVisible();
  await page.waitForTimeout(500);
  await expect(page.getByRole('button', { name: 'Undo' })).toHaveCount(0);
  await page.reload();
  await expect(library(page)).toHaveText(['storm']);
});

test('a stale row for a document another tab removed does not open the copy its link once redirected to', async ({
  page,
  context
}) => {
  await page.addInitScript(() => {
    Reflect.deleteProperty(window, 'BroadcastChannel');
  });
  await routeRedirects(page, {
    [PHRASE_URL]: [ARTICLE_URL, ARTICLE],
    [TERM_URL]: [PHRASE_URL, PHRASE]
  });
  const heading = article(page).getByRole('heading', { level: 1 });
  await page.goto(`./#url=${encodeURIComponent(PHRASE_URL)}`);
  await expect(heading).toHaveText('Clause');
  await close(page);
  await page.goto(`./#url=${encodeURIComponent(TERM_URL)}`);
  await expect(heading).toHaveText('Phrase');
  await close(page);
  await expect(library(page)).toHaveText(['Phrase', 'Clause']);
  const other = await context.newPage();
  await other.goto('./');
  await saved(other, 'Phrase').click();
  await removeOpenDocument(other);

  await saved(page, 'Phrase').click();
  await expect(page.getByText("This couldn't be opened.")).toBeVisible();
  await expect(heading).toHaveCount(0);
  await expect(library(page)).toHaveText(['Clause']);
});

test('when an older Undo toast closes, focus stays on the newer Undo', async ({
  page
}) => {
  await saveNotes(page);
  for (const title of ['rain', 'fire']) {
    await saved(page, title).click();
    await page.getByRole('button', { name: 'Remove' }).focus();
    await page.keyboard.press('Enter');
    await expect(page.locator(':focus')).toHaveText('Undo');
    if (title === 'rain') await page.waitForTimeout(1_500);
  }
  await page.waitForFunction(
    () =>
      document.querySelectorAll('[data-sonner-toast] [data-button]').length ===
      1,
    undefined,
    { polling: 'raf', timeout: 8_000 }
  );
  await expect(page.locator(':focus')).toHaveText('Undo');
  await expect(page.getByRole('button', { name: 'Undo' })).toBeHidden({
    timeout: 8_000
  });
  await expect(saved(page, 'letter')).toBeFocused();
});

test('when the Undo toast closes with focus on the toast itself, focus goes home', async ({
  page
}) => {
  await openText(page, 'rain.txt', NOTES.rain);
  await page.getByRole('button', { name: 'Remove' }).focus();
  await page.keyboard.press('Enter');
  const undo = page.getByRole('button', { name: 'Undo' });
  await expect(undo).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(page.locator('[data-sonner-toast]')).toBeFocused();
  await expect(undo).toBeHidden({ timeout: 8_000 });
  await expect(page.getByRole('button', { name: 'Paste' })).toBeFocused();
});

test('long titles wrap so two documents that differ only at the end look different', async ({
  page
}) => {
  const [first, second] = LONG_TITLES as [string, string];
  await openText(page, `${first}.txt`, NOTES.rain);
  await close(page);
  await openText(page, `${second}.txt`, NOTES.letter);
  await close(page);
  const rows = library(page).getByRole('button');
  await expect(rows).toHaveText([second, first]);
  await expectTapTargets(rows);
  for (const row of await rows.all()) {
    const title = row.locator('span');
    const fits = await title.evaluate(
      (element) =>
        element.scrollWidth <= element.clientWidth &&
        element.scrollHeight <= element.clientHeight
    );
    expect(fits, `${await title.textContent()} shows in full`).toBe(true);
    const [rowBox, titleBox, chevronBox] = await Promise.all([
      row.boundingBox(),
      title.boundingBox(),
      row.locator('svg').last().boundingBox()
    ]);
    expect(titleBox!.height).toBeGreaterThan(20);
    expect(chevronBox!.x + chevronBox!.width).toBeLessThanOrEqual(
      rowBox!.x + rowBox!.width
    );
    expect(
      Math.abs(
        chevronBox!.y +
          chevronBox!.height / 2 -
          (rowBox!.y + rowBox!.height / 2)
      )
    ).toBeLessThanOrEqual(1);
  }
  await shot(page, 'library-long-titles-light');
});

for (const scheme of ['light', 'dark'] as const) {
  test(`library screens in ${scheme}`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: scheme });
    await page.goto('./');
    await expect(page.getByRole('button', { name: 'Paste' })).toBeVisible();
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

const textKey = (text: string) =>
  `text:${createHash('sha256').update(text).digest('hex')}`;

const moveSaved = (page: Page, from: string, to: string) =>
  page.evaluate(
    ({ from, to }) =>
      new Promise<void>((resolve, reject) => {
        const request = indexedDB.open('clausewise');
        request.onsuccess = () => {
          const database = request.result;
          const move = database.transaction(
            ['entries', 'docs', 'places'],
            'readwrite'
          );
          const entries = move.objectStore('entries');
          const docs = move.objectStore('docs');
          const entry = entries.get(from);
          const doc = docs.get(from);
          doc.onsuccess = () => {
            entries.put({ ...entry.result, key: to });
            docs.put(doc.result, to);
            entries.delete(from);
            docs.delete(from);
          };
          move.oncomplete = () => {
            database.close();
            resolve();
          };
          move.onerror = () => reject(move.error);
        };
        request.onerror = () => reject(request.error);
      }),
    { from, to }
  );

const readPasted = async (page: Page, text: string) => {
  await page.getByRole('button', { name: 'Paste' }).click();
  await page.getByRole('textbox', { name: 'Text' }).fill(text);
  await page.getByRole('button', { name: 'Read text' }).click();
  await expect(paragraphs(page)).toHaveText([text.trim()]);
  await close(page);
};

test('a text saved with its outer whitespace before keys ignored it stays one entry', async ({
  page
}) => {
  const padded = `\n  ${NOTES.rain}\n`;
  await page.goto('./');
  await readPasted(page, padded);
  await moveSaved(page, textKey(NOTES.rain), textKey(padded));
  await page.reload();
  await expect(library(page)).toHaveCount(1);

  await readPasted(page, padded);
  await expect(library(page)).toHaveCount(1);
  await readPasted(page, NOTES.rain);
  await page.reload();
  await expect(library(page).first()).toBeVisible();
  await expect(library(page)).toHaveCount(1);
});

test('Edit removes the chosen documents at once, and one Undo restores each with its place and link', async ({
  page
}) => {
  await saveNotes(page);
  await page.route(`${REDIRECTING_URL}*`, (route) => route.abort('failed'));
  await routeArticle(page);
  await page.goto(`./#url=${encodeURIComponent(REDIRECTING_URL)}`);
  await expect(article(page).getByRole('heading', { level: 1 })).toHaveText(
    'Clause'
  );
  await close(page);
  const place = await openChapterInMiddle(page);
  await placeSaved(page);
  await close(page);
  await expect(library(page)).toHaveCount(5);

  await page.getByRole('button', { name: 'Edit' }).click();
  await expect(page.getByRole('button', { name: 'Paste' })).toHaveCount(0);
  await page.getByRole('checkbox').nth(1).click();
  await expect(page.getByRole('button', { name: 'Remove 1' })).toBeVisible();
  await page.getByRole('button', { name: 'Select all' }).click();
  await expect(page.getByRole('checkbox', { checked: true })).toHaveCount(5);
  await page.getByRole('checkbox', { name: 'fire' }).click();
  await expectTapTargets(library(page).locator('label'));
  expect(await visibleLines(page)).toEqual([
    'Select all',
    'Remove 4',
    'Done',
    'chapter',
    'Clause',
    'fire',
    'letter',
    'rain'
  ]);
  await shot(page, 'library-edit');
  await page.getByRole('button', { name: 'Remove 4' }).click();
  await expect(library(page)).toHaveText(['fire']);
  const undo = page.getByRole('button', { name: 'Undo' });
  await expect(page.getByText('Removed 4')).toBeVisible();
  const other = await page.context().newPage();
  await other.goto('./');
  await expect(library(other)).toHaveText(['fire']);
  await other.close();
  await undo.click();
  await expect(library(page)).toHaveCount(5);

  await reopenChapter(page);
  await expectSamePlace(page, place, 'after Undo of all');
  await close(page);
  await blockWorker(page);
  await page.goto(`./#url=${encodeURIComponent(REDIRECTING_URL)}`);
  await expect(article(page).getByRole('heading', { level: 1 })).toHaveText(
    'Clause'
  );
});

test('Done leaves edit mode without removing anything, and the keyboard keeps its place', async ({
  page
}) => {
  await saveNotes(page);
  await page.getByRole('button', { name: 'Edit' }).focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('button', { name: 'Select all' })).toBeFocused();
  await page.keyboard.press('Enter');
  await page.getByRole('button', { name: 'Done' }).focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('button', { name: 'Edit' })).toBeFocused();
  await expect(page.getByRole('checkbox')).toHaveCount(0);
  await expect(library(page)).toHaveCount(3);
  await expect(page.getByRole('button', { name: 'Paste' })).toBeVisible();
});

test('a batch remove that fails after its first document keeps every document', async ({
  page
}) => {
  await page.addInitScript(() => {
    const remove = IDBObjectStore.prototype.delete;
    IDBObjectStore.prototype.delete = function (query) {
      const armed = window as unknown as { failRemove?: number };
      if (
        this.name === 'entries' &&
        armed.failRemove !== undefined &&
        ++armed.failRemove > 1
      )
        throw new DOMException('Forced failure.', 'UnknownError');
      return remove.call(this, query);
    };
  });
  await saveNotes(page);
  await page.getByRole('button', { name: 'Edit' }).click();
  await page.getByRole('button', { name: 'Select all' }).click();
  await page.evaluate(() => Object.assign(window, { failRemove: 0 }));
  await page.getByRole('button', { name: 'Remove 3' }).click();
  await page
    .getByRole('dialog', { name: 'Remove all 3?' })
    .getByRole('button', { name: 'Remove all', exact: true })
    .click();
  await expect(page.getByText("This couldn't be removed.")).toBeVisible();
  await page.reload();
  await expect(library(page)).toHaveCount(3);
});

const replaceInOtherTab = async (page: Page, name: keyof typeof NOTES) => {
  const other = await page.context().newPage();
  await other.goto('./');
  await saved(other, name).click();
  await other.getByRole('button', { name: 'Remove' }).click();
  await expect(saved(other, name)).toHaveCount(0);
  await openText(other, `${name}.txt`, NOTES[name]);
  await other.close();
};

test('a document replaced in another tab is not chosen in Edit', async ({
  page
}) => {
  await saveNotes(page);
  await saved(page, 'fire').click();
  await page.getByRole('button', { name: 'Remove' }).click();
  const undo = page.getByRole('button', { name: 'Undo' });
  await page.getByRole('button', { name: 'Edit' }).click();
  await page.getByRole('checkbox', { name: 'rain' }).click();
  await replaceInOtherTab(page, 'rain');
  await undo.click();
  await expect(library(page)).toHaveCount(3);
  await expect(page.getByRole('checkbox', { name: 'rain' })).not.toBeChecked();
  await expect(page.getByRole('button', { name: /^Remove/ })).toHaveCount(0);
});

test('a batch remove that meets a document replaced in another tab keeps the replacement listed', async ({
  page
}) => {
  await page.addInitScript(() => {
    Reflect.deleteProperty(window, 'BroadcastChannel');
  });
  await saveNotes(page);
  await page.getByRole('button', { name: 'Edit' }).click();
  await page.getByRole('checkbox', { name: 'rain' }).click();
  await page.getByRole('checkbox', { name: 'letter' }).click();
  await replaceInOtherTab(page, 'rain');
  await page.getByRole('button', { name: 'Remove 2' }).click();
  await expect(library(page)).toHaveText(['rain', 'fire']);
});

const failSaves = (page: Page) =>
  page.addInitScript(() => {
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (
      ...args: Parameters<IDBObjectStore['put']>
    ) {
      if ('failSaves' in window || sessionStorage.getItem('failSaves') !== null)
        throw new DOMException('Forced failure.', 'QuotaExceededError');
      return put.apply(this, args);
    };
  });

const saveFailed = (page: Page) => page.getByText("This couldn't be saved.");

const savesWork = (page: Page) =>
  page.evaluate(() => Reflect.deleteProperty(window, 'failSaves'));

const savesFail = (page: Page) =>
  page.evaluate(() => Object.assign(window, { failSaves: true }));

const savesKeepFailing = (page: Page) =>
  page.evaluate(() => sessionStorage.setItem('failSaves', ''));

test('a new document that cannot be saved stays open to read, and Retry saves it at the place being read', async ({
  page
}) => {
  await failSaves(page);
  await page.goto('./');
  await savesFail(page);
  await page.getByLabel('Choose file').setInputFiles({
    name: 'chapter.txt',
    mimeType: 'text/plain',
    buffer: CHAPTER
  });
  await laidOut(page);
  await settled(page);
  await expect(saveFailed(page)).toBeVisible();
  await scrollToMiddle(page);
  await nextFrames(page);
  const place = await firstVisibleCharacter(page);
  await savesWork(page);
  await expect(
    page.getByRole('button', { name: 'Save', exact: true })
  ).toBeVisible();
  await page.getByRole('button', { name: 'Retry' }).click();
  await expect(saveFailed(page)).toHaveCount(0);
  await expect(
    page.getByRole('button', { name: 'Save', exact: true })
  ).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Remove' })).toBeVisible();
  await nextFrames(page);
  await expectSamePlace(page, place, 'after Retry');
  await close(page);
  await expect(saved(page, 'chapter')).toBeVisible();
});

test('a reading place that cannot be saved keeps the reader going, Retry saves it, and the warning leaves once a save works or the document closes', async ({
  page
}) => {
  await failSaves(page);
  await openText(page, 'chapter.txt', CHAPTER);
  await laidOut(page);
  await settled(page);
  await savesFail(page);
  await scrollToMiddle(page);
  await nextFrames(page);
  await expect(saveFailed(page)).toBeVisible();
  await expect(paragraphs(page).first()).toBeVisible();
  await savesWork(page);
  await page.getByRole('button', { name: 'Retry' }).click();
  await placeSaved(page);
  await savesFail(page);
  await page.evaluate(() => scrollBy(0, 2_000));
  await expect(saveFailed(page)).toBeVisible();
  await savesWork(page);
  await page.evaluate(() => scrollBy(0, 2_000));
  await expect(saveFailed(page)).toHaveCount(0, { timeout: 2_000 });
  await placeSaved(page);
  await savesFail(page);
  await page.evaluate(() => scrollBy(0, 2_000));
  await expect(saveFailed(page)).toBeVisible();
  await close(page);
  await expect(saveFailed(page)).toHaveCount(0, { timeout: 2_000 });
});

test('typed text and link drafts survive a reload and clear only on Clear or after save succeeds', async ({
  page
}) => {
  await failSaves(page);
  await page.goto('./');
  await page.getByRole('button', { name: 'Paste' }).click();
  const textBox = page.getByRole('textbox', { name: 'Text' });
  await textBox.fill('Unfinished draft paragraph.');
  await page.reload();
  await expect(textBox).toHaveValue('Unfinished draft paragraph.');

  await page.getByRole('button', { name: 'Open link' }).click();
  const linkBox = page.getByRole('textbox', { name: 'Link' });
  await linkBox.fill(ARTICLE_URL);
  await page.reload();
  await expect(linkBox).toHaveValue(ARTICLE_URL);

  await page.getByRole('button', { name: 'Clear' }).click();
  await expect(linkBox).toHaveValue('');
  await page.reload();
  await expect(textBox).toHaveValue('Unfinished draft paragraph.');

  await savesFail(page);
  await page.getByRole('button', { name: 'Read text' }).click();
  await expect(saveFailed(page)).toBeVisible();
  await close(page);
  await expect(textBox).toHaveValue('Unfinished draft paragraph.');

  await page.reload();
  await expect(textBox).toHaveValue('Unfinished draft paragraph.');

  await savesWork(page);
  await page.getByRole('button', { name: 'Read text' }).click();
  await expect(page.getByRole('button', { name: 'Remove' })).toBeVisible();
  await close(page);
  await page.getByRole('button', { name: 'Paste' }).click();
  await expect(textBox).toHaveValue('');
});

test('when key hashing fails after import, the draft stays, Save stays visible after the toast closes, and Save persists the document and checkpoint', async ({
  page
}) => {
  await page.addInitScript(() => {
    const digest = crypto.subtle.digest.bind(crypto.subtle);
    crypto.subtle.digest = function (algorithm, data) {
      if ('failDigest' in window)
        return Promise.reject(
          new DOMException('Hash failed.', 'OperationError')
        );
      return digest(algorithm, data);
    };
  });
  await page.goto('./');
  await page.getByRole('button', { name: 'Paste' }).click();
  const textBox = page.getByRole('textbox', { name: 'Text' });
  await textBox.fill(NOTES.rain);
  await page.evaluate(() => Object.assign(window, { failDigest: true }));
  await page.getByRole('button', { name: 'Read text' }).click();

  await expect(paragraphs(page)).toHaveText([NOTES.rain]);
  await expect(saveFailed(page)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Remove' })).toHaveCount(0);
  const saveButton = page.getByRole('button', { name: 'Save', exact: true });
  await expect(saveButton).toBeVisible();
  await expectTapTargets(page.locator('header button'));
  await expectTargetGaps(page.locator('header button'), 8);

  await expect(saveFailed(page)).toBeHidden({ timeout: 8_000 });
  await expect(saveButton).toBeVisible();

  await page.evaluate(() => Reflect.deleteProperty(window, 'failDigest'));
  await saveButton.click();
  await expect(saveButton).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Remove' })).toBeVisible();

  await page.reload();
  await expect(paragraphs(page)).toHaveText([NOTES.rain]);
  await close(page);
  await expect(library(page)).toHaveCount(1);
  await page.getByRole('button', { name: 'Paste' }).click();
  await expect(textBox).toHaveValue('');
});

test('Retry binds to a record saved concurrently by another tab and immediately saves place and checkpoint', async ({
  page,
  context
}) => {
  await failSaves(page);
  await page.goto('./');
  await savesFail(page);
  await page.getByLabel('Choose file').setInputFiles({
    name: 'chapter.txt',
    mimeType: 'text/plain',
    buffer: CHAPTER
  });
  await laidOut(page);
  await settled(page);
  await expect(saveFailed(page)).toBeVisible();
  await scrollToMiddle(page);
  await nextFrames(page);
  const place = await firstVisibleCharacter(page);

  const other = await context.newPage();
  await openText(other, 'chapter.txt', CHAPTER);
  await close(other);
  await other.close();

  await savesWork(page);
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(
    page.getByRole('button', { name: 'Save', exact: true })
  ).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Remove' })).toBeVisible();
  await expect(saveFailed(page)).toHaveCount(0);
  await placeSaved(page);

  await page.reload();
  await laidOut(page);
  await settled(page);
  await expectSamePlace(page, place, 'after concurrent Retry and reload');
});

test('a #text= handoff that fails to save clears the hash without looping on reload and remains retryable', async ({
  page
}) => {
  await failSaves(page);
  await page.goto('./');
  await savesKeepFailing(page);
  const shared = 'Shared text that must not vanish.';
  await page.goto(`./#text=${encodeURIComponent(shared)}`);
  await expect(paragraphs(page)).toHaveText([shared]);
  await expect(saveFailed(page)).toBeVisible();
  expect(new URL(page.url()).hash).toBe('');

  await page.reload();
  await expect(page.locator('[data-reader]')).toHaveCount(0);
  const textBox = page.getByRole('textbox', { name: 'Text' });
  await expect(textBox).toHaveValue(shared);

  await page.evaluate(() => sessionStorage.removeItem('failSaves'));
  await page.getByRole('button', { name: 'Read text' }).click();
  await expect(page.getByRole('button', { name: 'Remove' })).toBeVisible();
  await close(page);
  await expect(library(page)).toHaveCount(1);
  await page.reload();
  await expect(page.getByRole('textbox', { name: 'Text' })).toHaveCount(0);
});

test('saving a staged handoff preserves a pre-existing typed draft', async ({
  page
}) => {
  await failSaves(page);
  await page.goto('./');
  await page.getByRole('button', { name: 'Paste' }).click();
  const textBox = page.getByRole('textbox', { name: 'Text' });
  const draft = 'Unfinished typed note that must survive handoffs.';
  await textBox.fill(draft);

  await savesKeepFailing(page);
  const shared = 'Shared handoff text to retry.';
  await page.goto(`./#text=${encodeURIComponent(shared)}`);
  await expect(paragraphs(page)).toHaveText([shared]);
  await expect(saveFailed(page)).toBeVisible();

  await page.reload();
  await expect(textBox).toHaveValue(shared);

  await page.evaluate(() => sessionStorage.removeItem('failSaves'));
  await page.getByRole('button', { name: 'Read text' }).click();
  await expect(page.getByRole('button', { name: 'Remove' })).toBeVisible();
  await close(page);
  await expect(library(page)).toHaveCount(1);

  await page.getByRole('button', { name: 'Paste' }).click();
  await expect(textBox).toHaveValue(draft);
  await page.reload();
  await expect(textBox).toHaveValue(draft);
});

test('a #url= handoff whose import fails keeps the URL in the form for retry', async ({
  page
}) => {
  await page.route(`${ARTICLE_URL}*`, (route) => route.abort('failed'));
  await page.route(`${WORKER}**`, (route) => route.abort('failed'));
  await page.goto(`./#url=${encodeURIComponent(ARTICLE_URL)}`);
  await expect(page.getByRole('alert')).toHaveText(
    "Couldn't reach the article service."
  );
  expect(new URL(page.url()).hash).toBe('');
  await expect(page.getByRole('textbox', { name: 'Link' })).toHaveValue(
    ARTICLE_URL
  );
});

test('Close keeps the checkpoint and save-error warning until the async place save settles', async ({
  page
}) => {
  await failSaves(page);
  await page.addInitScript(() => {
    const connections: IDBDatabase[] = [];
    const pendingOpens: Array<() => void> = [];
    Object.assign(window, {
      connections,
      pendingOpens,
      releaseOpens: () => {
        while (pendingOpens.length > 0) pendingOpens.shift()!();
      }
    });
    const open = IDBFactory.prototype.open;
    IDBFactory.prototype.open = function (...args) {
      if ('holdOpen' in window) {
        const deferred: {
          onupgradeneeded: ((event: Event) => void) | null;
          onblocked: ((event: Event) => void) | null;
          onsuccess: ((event: Event) => void) | null;
          onerror: ((event: Event) => void) | null;
          result: IDBDatabase | undefined;
          error: DOMException | null;
        } = {
          onupgradeneeded: null,
          onblocked: null,
          onsuccess: null,
          onerror: null,
          result: undefined,
          error: null
        };
        pendingOpens.push(() => {
          const real = open.apply(this, args);
          real.onupgradeneeded = (event) => {
            deferred.result = real.result;
            deferred.onupgradeneeded?.(event);
          };
          real.onblocked = (event) => {
            deferred.onblocked?.(event);
          };
          real.onsuccess = (event) => {
            deferred.result = real.result;
            connections.push(real.result);
            deferred.onsuccess?.(event);
          };
          real.onerror = (event) => {
            deferred.error = real.error;
            deferred.onerror?.(event);
          };
        });
        return deferred as unknown as IDBOpenDBRequest;
      }
      const request = open.apply(this, args);
      request.addEventListener('success', () =>
        connections.push(request.result)
      );
      return request;
    };
  });

  await openChapterInMiddle(page);
  await placeSaved(page);
  await savesFail(page);
  await page.evaluate(() => scrollBy(0, 1_500));
  await nextFrames(page);
  await expect(saveFailed(page)).toBeVisible();

  await savesWork(page);
  await page.evaluate(() => {
    for (const connection of (
      window as unknown as { connections: IDBDatabase[] }
    ).connections)
      connection.close();
    Object.assign(window, { holdOpen: true });
  });
  await page.evaluate(() => scrollBy(0, 1_500));
  await nextFrames(page);
  const place = await firstVisibleCharacter(page);
  await close(page);

  await expect(page.getByRole('button', { name: 'Paste' })).toBeVisible();
  expect(
    await page.evaluate(() => sessionStorage.getItem('clausewise:reading'))
  ).not.toBeNull();
  await expect(saveFailed(page)).toBeVisible();

  await page.getByRole('button', { name: 'Open link' }).click();
  await expect(page.getByRole('textbox', { name: 'Link' })).toBeVisible();

  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as unknown as { pendingOpens: unknown[] }).pendingOpens.length
      )
    )
    .toBeGreaterThan(0);

  await page.evaluate(() => {
    Reflect.deleteProperty(window, 'holdOpen');
    (window as unknown as { releaseOpens: () => void }).releaseOpens();
  });
  await expect
    .poll(() =>
      page.evaluate(() => sessionStorage.getItem('clausewise:reading'))
    )
    .toBeNull();
  await expect(saveFailed(page)).toHaveCount(0, { timeout: 2_000 });

  await page.reload();
  await expect(page.locator('[data-reader]')).toHaveCount(0);
  await reopenChapter(page);
  await expectSamePlace(page, place, 'after settled Close');

  await page.evaluate(() => {
    for (const connection of (
      window as unknown as { connections: IDBDatabase[] }
    ).connections)
      connection.close();
    Object.assign(window, { holdOpen: true });
  });
  await page.evaluate(() => scrollBy(0, 1_500));
  await nextFrames(page);
  await close(page);

  await expect(page.getByRole('button', { name: 'Paste' })).toBeVisible();
  expect(
    await page.evaluate(() => sessionStorage.getItem('clausewise:reading'))
  ).not.toBeNull();

  await page.reload();
  await expect(page.locator('[data-reader]')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Paste' })).toBeVisible();
  await expect
    .poll(() =>
      page.evaluate(() => sessionStorage.getItem('clausewise:reading'))
    )
    .toBeNull();
});

test('another tab mutating the library refreshes an open home tab immediately and on visibilitychange', async ({
  page,
  context
}) => {
  await openText(page, 'rain.txt', NOTES.rain);
  await close(page);
  await expect(library(page)).toHaveText(['rain']);

  const other = await context.newPage();
  await openText(other, 'letter.txt', NOTES.letter);
  await close(other);
  await expect(library(page)).toHaveText(['letter', 'rain']);

  const quiet = await context.newPage();
  await quiet.addInitScript(() => {
    Reflect.deleteProperty(window, 'BroadcastChannel');
  });
  await quiet.goto('./');
  await expect(library(quiet)).toHaveText(['letter', 'rain']);

  await openText(other, 'fire.txt', NOTES.fire);
  await close(other);
  await other.close();
  await expect(library(quiet)).toHaveText(['letter', 'rain']);

  await quiet.evaluate(() => {
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await expect(library(quiet)).toHaveText(['fire', 'letter', 'rain']);
  await quiet.close();
});

test('when loading the library fails at startup, the home screen shows an error with Retry that loads once storage works', async ({
  page
}) => {
  await page.addInitScript(() => {
    const open = IDBFactory.prototype.open;
    IDBFactory.prototype.open = function (...args) {
      if (sessionStorage.getItem('blockOpen') !== null)
        throw new DOMException('IndexedDB is blocked.', 'SecurityError');
      return open.apply(this, args);
    };
  });
  await openText(page, 'rain.txt', NOTES.rain);
  await close(page);
  await expect(saved(page, 'rain')).toBeVisible();

  await page.evaluate(() => sessionStorage.setItem('blockOpen', '1'));
  await page.reload();
  await expect(page.getByRole('alert')).toHaveText("Library couldn't load.");
  const retry = page.getByRole('button', { name: 'Retry', exact: true });
  await expect(retry).toBeVisible();
  await expectVisibleTapTarget(retry);
  expect(await visibleLines(page)).toEqual([
    ...(await homeChoices(page)),
    "Library couldn't load.",
    'Retry'
  ]);

  await page.evaluate(() => sessionStorage.removeItem('blockOpen'));
  await retry.click();
  await expect(page.getByRole('alert')).toHaveCount(0);
  await expect(saved(page, 'rain')).toBeVisible();
});

test('Remove all asks for confirmation, Cancel keeps the library, and confirming removes all with Undo', async ({
  page
}) => {
  await saveNotes(page);
  await page.getByRole('button', { name: 'Edit' }).click();
  await page.getByRole('button', { name: 'Select all' }).click();
  await page.getByRole('button', { name: 'Remove 3' }).click();

  const dialog = page.getByRole('dialog', { name: 'Remove all 3?' });
  await expect(dialog).toBeVisible();
  await expect(dialog).toHaveAttribute('data-slot', 'dialog-content');
  await expect(page.locator('[data-slot="sheet-content"]')).toHaveCount(0);
  await page.evaluate(() =>
    Promise.all(document.getAnimations().map((animation) => animation.finished))
  );
  await expectTapTargets(dialog.getByRole('button'));
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(library(page)).toHaveCount(3);
  await expect(page.getByRole('button', { name: 'Remove 3' })).toBeVisible();

  await page.getByRole('button', { name: 'Remove 3' }).click();
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: 'Remove all', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(library(page)).toHaveCount(0);
  const undo = page.getByRole('button', { name: 'Undo' });
  await expect(page.getByText('Removed 3')).toBeVisible();
  await undo.click();
  await expect(library(page)).toHaveCount(3);
});

test('reloading the library or an active draft has zero layout shift', async ({
  page
}) => {
  const trackedSelectors = [
    '[data-choice="paste"]',
    '[data-choice="link"]',
    '[data-choice="file"]',
    'main section h2',
    'main ul li:first-child'
  ];
  await saveNotes(page);
  await installLayoutStabilityTracker(page, trackedSelectors);

  await page.reload();
  await expect(library(page)).toHaveCount(3);
  await page.waitForLoadState('networkidle');
  await nextFrames(page);
  const libraryStability = await readLayoutStability(page);
  expect(libraryStability.cls).toBe(0);
  expect(
    libraryStability.maxDeltaPx,
    `library reload shifts: ${JSON.stringify(libraryStability.shifts)}`
  ).toBeLessThanOrEqual(0.5);
  expect(libraryStability.observedSelectors).toEqual(
    expect.arrayContaining(trackedSelectors)
  );

  await page.getByRole('button', { name: 'Paste' }).click();
  await page
    .getByRole('textbox', { name: 'Text' })
    .fill('Saved draft before reload.');
  await page.reload();
  await expect(page.getByRole('textbox', { name: 'Text' })).toHaveValue(
    'Saved draft before reload.'
  );
  await expect(library(page)).toHaveCount(3);
  await page.waitForLoadState('networkidle');
  await nextFrames(page);
  const draftStability = await readLayoutStability(page);
  expect(draftStability.cls).toBe(0);
  expect(
    draftStability.maxDeltaPx,
    `draft reload shifts: ${JSON.stringify(draftStability.shifts)}`
  ).toBeLessThanOrEqual(0.5);
  expect(draftStability.observedSelectors).toEqual(
    expect.arrayContaining(trackedSelectors)
  );
});
