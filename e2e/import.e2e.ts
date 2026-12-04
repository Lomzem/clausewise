import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';

const FIXTURES = new URL('fixtures/', import.meta.url);
const fixturePath = (name: string) => new URL(name, FIXTURES).pathname;
const ARTICLE_URL = 'https://en.wikipedia.org/wiki/Clause';
const WORKER = 'https://clausewise-fetch.lawjaylee1.workers.dev/';
const CHOICES = ['Paste text', 'Open link', 'Choose file'];

test.use({ serviceWorkers: 'block' });

const visibleLines = async (page: Page) =>
  (await page.locator('body').innerText())
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '');

const contentLines = async (page: Page) =>
  (await page.locator('article :is(h1, h2, p)').allInnerTexts()).map((text) =>
    text.trim()
  );

const expectOnlyChrome = async (page: Page, chrome: readonly string[]) => {
  const content = new Set(await contentLines(page));
  const alerts = new Set(await page.getByRole('alert').allInnerTexts());
  const rest = (await visibleLines(page)).filter(
    (line) => !content.has(line) && !alerts.has(line)
  );
  expect(rest).toEqual(chrome);
};

const shot = (page: Page, name: string) =>
  page.screenshot({ path: `test-results/screens/${name}.png` });

const article = (page: Page) => page.locator('article:not([aria-busy])');

const serveArticleThroughWorker = async (page: Page, held?: Promise<void>) => {
  const html = readFileSync(fixturePath('article.html'), 'utf8');
  await page.route(`${ARTICLE_URL}*`, (route) => route.abort('failed'));
  await page.route(`${WORKER}**`, async (route) => {
    expect(new URL(route.request().url()).searchParams.get('url')).toBe(
      ARTICLE_URL
    );
    await held;
    await route.fulfill({
      status: 200,
      body: html,
      headers: {
        'Content-Type': 'text/html; charset=utf-8',
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Expose-Headers': 'X-Final-URL',
        'X-Final-URL': ARTICLE_URL
      }
    });
  });
};

test('the empty home screen shows only the three import choices', async ({
  page
}) => {
  await page.goto('./');
  await expect(page.getByRole('button', { name: 'Paste text' })).toBeVisible();
  expect(await visibleLines(page)).toEqual(CHOICES);
  await shot(page, 'home');
});

test('pasted text becomes paragraphs split on blank lines', async ({
  page
}) => {
  await page.goto('./');
  await page.getByRole('button', { name: 'Paste text' }).click();
  const box = page.getByRole('textbox', { name: 'Text' });
  await expect(box).toBeFocused();
  await expect(page.getByRole('button', { name: 'Read text' })).toHaveCount(0);
  await expectOnlyChrome(page, CHOICES);

  await box.fill(
    'The cat sat on the mat\nwhile the dog slept.\n\nThen the rain came.'
  );
  await expectOnlyChrome(page, [...CHOICES, 'Read text']);
  await shot(page, 'paste-form');
  await page.getByRole('button', { name: 'Read text' }).click();

  await expect(article(page).locator('p')).toHaveText([
    'The cat sat on the mat while the dog slept.',
    'Then the rain came.'
  ]);
  await expectOnlyChrome(page, ['Close']);
  await shot(page, 'paste');
});

test('a .txt file opens as plain paragraphs', async ({ page }) => {
  await page.goto('./');
  await page.getByLabel('Choose file').setInputFiles({
    name: 'notes.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from('First line\nof the note.\r\n\r\nSecond note.')
  });
  await expect(article(page).getByRole('heading', { level: 1 })).toHaveText(
    'notes'
  );
  await expect(article(page).locator('p')).toHaveText([
    'First line of the note.',
    'Second note.'
  ]);
  await expectOnlyChrome(page, ['Close']);
  await shot(page, 'txt');
});

test('a PDF opens with paragraphs rebuilt from its text lines', async ({
  page
}) => {
  await page.goto('./');
  await page
    .getByLabel('Choose file')
    .setInputFiles(fixturePath('constitution.pdf'));
  const paragraphs = article(page).locator('p');
  await expect(
    paragraphs.filter({
      hasText:
        'The Delegates who convened at the Federal Convention on May 25, 1787, quickly rejected the idea of revising the Articles of Confederation'
    })
  ).toHaveCount(1);
  await expect(
    paragraphs.filter({
      hasText:
        'expected the new charter to provide a permanent guarantee of the political liberties achieved in the Revolution.'
    })
  ).toHaveCount(1);
  await expect(
    paragraphs.filter({
      hasText:
        'WE THE PEOPLE of the United States, in Order to form a more perfect Union, establish Justice, insure domestic Tranquility'
    })
  ).toHaveCount(1);
  await expect(paragraphs.filter({ hasText: 'VerDate' })).toHaveCount(0);
  await expectOnlyChrome(page, ['Close']);
  await shot(page, 'pdf');
});

test('an EPUB opens as one section per chapter in spine order', async ({
  page
}) => {
  await page.goto('./');
  await page.getByLabel('Choose file').setInputFiles(fixturePath('alice.epub'));
  await expect(article(page).getByRole('heading', { level: 1 })).toHaveText(
    "Alice's Adventures in Wonderland"
  );
  const chapters = (
    await article(page).getByRole('heading', { level: 2 }).allInnerTexts()
  ).filter((title) => title.startsWith('CHAPTER'));
  expect(chapters).toEqual([
    'CHAPTER I. Down the Rabbit-Hole',
    'CHAPTER II. The Pool of Tears',
    'CHAPTER III. A Caucus-Race and a Long Tale',
    'CHAPTER IV. The Rabbit Sends in a Little Bill',
    'CHAPTER V. Advice from a Caterpillar',
    'CHAPTER VI. Pig and Pepper',
    'CHAPTER VII. A Mad Tea-Party',
    'CHAPTER VIII. The Queen’s Croquet-Ground',
    'CHAPTER IX. The Mock Turtle’s Story',
    'CHAPTER X. The Lobster Quadrille',
    'CHAPTER XI. Who Stole the Tarts?',
    'CHAPTER XII. Alice’s Evidence'
  ]);
  await expect(
    article(page).locator('p').filter({
      hasText:
        'Alice was beginning to get very tired of sitting by her sister on the bank, and of having nothing to do'
    })
  ).toHaveCount(1);
  await expectOnlyChrome(page, ['Close']);
  await shot(page, 'epub');
});

test('a link falls back to the Worker, shows the document at once, then fills it in', async ({
  page
}) => {
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  await serveArticleThroughWorker(page, held);
  await page.goto('./');
  await page.getByRole('button', { name: 'Open link' }).click();
  const field = page.getByRole('textbox', { name: 'Link' });
  await expect(field).toBeFocused();
  await expect(page.getByRole('button', { name: 'Read link' })).toHaveCount(0);
  await field.fill(ARTICLE_URL);
  await expectOnlyChrome(page, [...CHOICES, 'Read link']);
  await page.getByRole('button', { name: 'Read link' }).click();

  const pending = page.locator('article[aria-busy="true"]');
  await expect(pending.getByRole('heading', { level: 1 })).toHaveText(
    'en.wikipedia.org'
  );
  await expectOnlyChrome(page, ['Close']);
  await shot(page, 'link-loading');
  release();

  await expect(
    article(page)
      .locator('p')
      .filter({ hasText: 'In language, a clause is a constituent or phrase' })
  ).toHaveCount(1);
  await expect(article(page).getByRole('heading', { level: 1 })).toHaveText(
    'Clause'
  );
  await expectOnlyChrome(page, ['Close']);
  await shot(page, 'link');
});

test('#url= imports the link on load and clears the hash', async ({ page }) => {
  await serveArticleThroughWorker(page);
  await page.goto(`./#url=${encodeURIComponent(ARTICLE_URL)}`);
  await expect(
    article(page)
      .locator('p')
      .filter({ hasText: 'In language, a clause is a constituent or phrase' })
  ).toHaveCount(1);
  expect(new URL(page.url()).hash).toBe('');
  await shot(page, 'handoff-url');
});

test('#text= imports the text on load and clears the hash', async ({
  page
}) => {
  const text =
    'Shared from a Shortcut, with 100% & more.\n\nA second paragraph.';
  await page.goto(`./#text=${encodeURIComponent(text)}`);
  await expect(article(page).locator('p')).toHaveText([
    'Shared from a Shortcut, with 100% & more.',
    'A second paragraph.'
  ]);
  expect(new URL(page.url()).hash).toBe('');
  await shot(page, 'handoff-text');
});

test('a file that is not a PDF, EPUB, or text is rejected even with a .pdf name', async ({
  page
}) => {
  await page.goto('./');
  await page.getByLabel('Choose file').setInputFiles({
    name: 'scan.pdf',
    mimeType: 'application/pdf',
    buffer: readFileSync(
      new URL('../static/icons/favicon.png', import.meta.url)
    )
  });
  await expect(page.getByRole('alert')).toHaveText(
    "This file can't be read. Choose a PDF, EPUB, or text file."
  );
  await expectOnlyChrome(page, CHOICES);
  await shot(page, 'rejected-file');
});

test('an unreachable Worker shows a short error in the form', async ({
  page
}) => {
  await page.route(`${ARTICLE_URL}*`, (route) => route.abort('failed'));
  await page.route(`${WORKER}**`, (route) => route.abort('failed'));
  await page.goto('./');
  await page.getByRole('button', { name: 'Open link' }).click();
  await page.getByRole('textbox', { name: 'Link' }).fill(ARTICLE_URL);
  await page.getByRole('button', { name: 'Read link' }).click();
  await expect(page.getByRole('alert')).toHaveText(
    "Couldn't reach the article service. Try again."
  );
  await expect(page.getByRole('textbox', { name: 'Link' })).toHaveValue(
    ARTICLE_URL
  );
  await expectOnlyChrome(page, [...CHOICES, 'Read link']);
});
