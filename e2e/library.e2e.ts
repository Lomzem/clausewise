import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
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
  await page.route(`${WORKER}**`, (route) =>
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
  await page.goto(`./#url=${encodeURIComponent(ARTICLE_URL)}`);
  const heading = article(page).getByRole('heading', { level: 1 });
  await expect(heading).toHaveText('Clause');
  await close(page);

  await page.unroute(`${WORKER}**`);
  await page.route(`${WORKER}**`, (route) => route.abort('failed'));
  await page.goto(`./#url=${encodeURIComponent(`${ARTICLE_URL}#Syntax`)}`);
  await expect(heading).toHaveText('Clause');
  await close(page);
  await expect(library(page)).toHaveText(['Clause']);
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
