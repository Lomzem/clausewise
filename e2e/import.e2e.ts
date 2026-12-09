import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import {
  chapter,
  CONTAINER,
  MIMETYPE,
  packageDocument,
  zip
} from '../src/lib/import/test-files.ts';
import { expectTapTargets, homeChoices, laidOut } from './reading.ts';

const FIXTURES = new URL('fixtures/', import.meta.url);
const fixturePath = (name: string) => fileURLToPath(new URL(name, FIXTURES));
const ARTICLE_URL = 'https://en.wikipedia.org/wiki/Clause';
const WORKER = 'https://clausewise-fetch.lawjaylee1.workers.dev/';
const BLANK_PDF = `%PDF-1.4
1 0 obj <</Type /Catalog /Pages 2 0 R>> endobj
2 0 obj <</Type /Pages /Kids [3 0 R] /Count 1>> endobj
3 0 obj <</Type /Page /Parent 2 0 R /MediaBox [0 0 200 200]>> endobj
trailer <</Root 1 0 R>>
%%EOF`;

test.use({ serviceWorkers: 'block' });

const visibleLines = async (page: Page) =>
  (
    await page
      .locator('body')
      .evaluate((body: HTMLElement) =>
        [...body.querySelectorAll<HTMLElement>('p[data-rows]')].reduce(
          (text, paragraph) =>
            text.replace(
              paragraph.innerText,
              () => paragraph.textContent ?? ''
            ),
          body.innerText
        )
      )
  )
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '');

const expectVisibleText = async (page: Page, snapshot: string) =>
  expect(`${(await visibleLines(page)).join('\n')}\n`).toMatchSnapshot(
    `${snapshot}.txt`
  );

const shot = (page: Page, name: string) =>
  page.screenshot({ path: `test-results/screens/${name}.png` });

const article = (page: Page) => page.locator('article:not([aria-busy])');

const routeWorker = async (page: Page, body: string, held?: Promise<void>) => {
  await page.route(`${ARTICLE_URL}*`, (route) => route.abort('failed'));
  await page.route(`${WORKER}**`, async (route) => {
    expect(new URL(route.request().url()).searchParams.get('url')).toBe(
      ARTICLE_URL
    );
    await held;
    await route.fulfill({
      status: 200,
      body,
      headers: {
        'Content-Type': 'text/html; charset=utf-8',
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Expose-Headers': 'X-Final-URL',
        'X-Final-URL': ARTICLE_URL
      }
    });
  });
};

const serveArticleThroughWorker = (page: Page, held?: Promise<void>) =>
  routeWorker(page, readFileSync(fixturePath('article.html'), 'utf8'), held);

const readLink = async (page: Page) => {
  await page.getByRole('button', { name: 'Open link' }).click();
  await page.getByRole('textbox', { name: 'Link' }).fill(ARTICLE_URL);
  await page.getByRole('button', { name: 'Read link' }).click();
};

const expectFormError = async (page: Page, message: string) => {
  await expect(page.getByRole('alert')).toHaveText(message);
  expect(await visibleLines(page)).toEqual([
    ...(await homeChoices(page)),
    message
  ]);
};

test('the empty home screen shows only the home choices', async ({ page }) => {
  await page.goto('./');
  await expect(page.getByRole('button', { name: 'Paste' })).toBeVisible();
  expect(await visibleLines(page)).toEqual(await homeChoices(page));
  await shot(page, 'home');
});

test('pasted text becomes paragraphs split on blank lines', async ({
  page
}) => {
  await page.goto('./');
  const choices = await homeChoices(page);
  const choice = page.getByRole('button', { name: 'Paste' });
  await choice.click();
  await expect(choice).toHaveAttribute('aria-expanded', 'true');
  const box = page.getByRole('textbox', { name: 'Text' });
  await expect(box).toBeFocused();
  await expect(page.getByRole('button', { name: 'Read text' })).toHaveCount(0);
  expect(await visibleLines(page)).toEqual(choices);

  await box.fill(
    'The cat sat on the mat\nwhile the dog slept.\n\nThen the rain came.'
  );
  expect(await visibleLines(page)).toEqual([...choices, 'Read text']);
  const filled = await page
    .getByRole('button')
    .evaluateAll(async (buttons, submit) => {
      await Promise.all(
        document.getAnimations().map((animation) => animation.finished)
      );
      const primary = getComputedStyle(
        document.querySelector(submit)!
      ).backgroundColor;
      return buttons
        .filter(
          (button) => getComputedStyle(button).backgroundColor === primary
        )
        .map((button) => button.textContent?.trim());
    }, 'button[type="submit"]');
  expect(filled).toEqual(['Read text']);
  await shot(page, 'paste-form');
  await page.getByRole('button', { name: 'Read text' }).click();

  await expect(article(page).locator('p')).toHaveCount(2);
  expect(await visibleLines(page)).toEqual([
    'Close',
    '0%',
    'The cat sat on the mat while the dog slept.',
    'Then the rain came.'
  ]);
  await expect(page).toHaveTitle('The cat sat on the mat while the dog slept.');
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
  expect(await visibleLines(page)).toEqual([
    'Close',
    '0%',
    'notes',
    'First line of the note.',
    'Second note.'
  ]);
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
        'WE THE PEOPLE of the United States, in Order to form a more perfect Union, establish Justice, insure domestic Tranquility'
    })
  ).toHaveCount(1);
  await expect(paragraphs.filter({ hasText: 'VerDate' })).toHaveCount(0);
  await laidOut(page);
  await expectVisibleText(page, 'pdf');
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
  await expectVisibleText(page, 'epub');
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
  expect(await visibleLines(page)).toEqual([
    ...(await homeChoices(page)),
    'Read link'
  ]);
  await page.getByRole('button', { name: 'Read link' }).click();

  const pending = page.locator('article[aria-busy="true"]');
  await expect(pending.getByRole('heading', { level: 1 })).toHaveText(
    'en.wikipedia.org'
  );
  expect(await visibleLines(page)).toEqual(['Close', 'en.wikipedia.org']);
  await shot(page, 'link-loading');
  release();

  await expect(article(page).getByRole('heading', { level: 1 })).toHaveText(
    'Clause'
  );
  await expectVisibleText(page, 'link');
  await shot(page, 'link');
});

test('#url= imports the link on load and clears the hash', async ({ page }) => {
  await serveArticleThroughWorker(page);
  await page.goto(`./#url=${encodeURIComponent(ARTICLE_URL)}`);
  await expect(article(page).getByRole('heading', { level: 1 })).toHaveText(
    'Clause'
  );
  expect(new URL(page.url()).hash).toBe('');
  await expectVisibleText(page, 'link');
  await shot(page, 'handoff-url');
});

test('#text= imports the text on load and clears the hash', async ({
  page
}) => {
  const text =
    'Shared from a Shortcut, with 100% & more.\n\nA second paragraph.';
  await page.goto(`./#text=${encodeURIComponent(text)}`);
  await expect(article(page).locator('p')).toHaveCount(2);
  expect(new URL(page.url()).hash).toBe('');
  expect(await visibleLines(page)).toEqual([
    'Close',
    '0%',
    'Shared from a Shortcut, with 100% & more.',
    'A second paragraph.'
  ]);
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
  await expectFormError(page, "This file isn't a PDF, EPUB, or text file.");
  await shot(page, 'rejected-file');
});

test('a PDF with no text layer shows a short error in the form', async ({
  page
}) => {
  await page.goto('./');
  await page.getByLabel('Choose file').setInputFiles({
    name: 'scan.pdf',
    mimeType: 'application/pdf',
    buffer: Buffer.from(BLANK_PDF)
  });
  await expectFormError(page, 'This PDF has no selectable text.');
  await shot(page, 'scanned-pdf');
});

test('a copy-protected EPUB shows a short error in the form', async ({
  page
}) => {
  const epub = zip([
    MIMETYPE,
    CONTAINER,
    {
      name: 'META-INF/encryption.xml',
      data: `<?xml version="1.0"?>
<encryption xmlns="urn:oasis:names:tc:opendocument:xmlns:container" xmlns:enc="http://www.w3.org/2001/04/xmlenc#">
  <enc:EncryptedData><enc:EncryptionMethod Algorithm="http://www.w3.org/2001/04/xmlenc#aes128-cbc"/>
    <enc:CipherData><enc:CipherReference URI="OEBPS/one.xhtml"/></enc:CipherData>
  </enc:EncryptedData>
</encryption>`
    },
    packageDocument('Locked', [{ id: 'one', href: 'one.xhtml' }]),
    chapter('OEBPS/one.xhtml', 'One', 'The first chapter.')
  ]);
  await page.goto('./');
  await page.getByLabel('Choose file').setInputFiles({
    name: 'locked.epub',
    mimeType: 'application/epub+zip',
    buffer: Buffer.from(epub)
  });
  await expectFormError(page, 'This EPUB is copy-protected.');
  await shot(page, 'protected-epub');
});

test('a page with no article shows a short error in the form', async ({
  page
}) => {
  await routeWorker(page, '<!doctype html><html><body></body></html>');
  await page.goto('./');
  await readLink(page);
  await expect(page.getByRole('alert')).toHaveText(
    'This page has no article to read.'
  );
  expect(await visibleLines(page)).toEqual([
    ...(await homeChoices(page)),
    'Read link',
    'This page has no article to read.'
  ]);
  await shot(page, 'not-an-article');
});

test('an unreachable Worker shows a short error in the form', async ({
  page
}) => {
  await page.route(`${ARTICLE_URL}*`, (route) => route.abort('failed'));
  await page.route(`${WORKER}**`, (route) => route.abort('failed'));
  await page.goto('./');
  await readLink(page);
  await expect(page.getByRole('alert')).toHaveText(
    "Couldn't reach the article service."
  );
  await expect(page.getByRole('textbox', { name: 'Link' })).toHaveValue(
    ARTICLE_URL
  );
  expect(await visibleLines(page)).toEqual([
    ...(await homeChoices(page)),
    'Read link',
    "Couldn't reach the article service."
  ]);
});

test('an importer that fails to load returns to the form with an error', async ({
  page
}) => {
  await page.goto('./');
  await page.getByRole('button', { name: 'Paste' }).click();
  await page.getByRole('textbox', { name: 'Text' }).fill('Some text.');
  await page.route('**/_app/immutable/**', (route) => route.abort('failed'));
  await page.getByRole('button', { name: 'Read text' }).click();
  await expect(page.getByRole('alert')).toHaveText("This couldn't be opened.");
  expect(await visibleLines(page)).toEqual([
    ...(await homeChoices(page)),
    'Read text',
    "This couldn't be opened."
  ]);
});

test('closing an import before its importer fails to load keeps the form clear', async ({
  page
}) => {
  await page.goto('./');
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  let requested = () => {};
  const loading = new Promise<void>((resolve) => (requested = resolve));
  await page.getByRole('button', { name: 'Paste' }).click();
  await page.getByRole('textbox', { name: 'Text' }).fill('Some text.');
  await page.route('**/_app/immutable/**/*.js', async (route) => {
    requested();
    await held;
    await route.abort('failed');
  });
  await page.getByRole('button', { name: 'Read text' }).click();
  await loading;
  await page.getByRole('button', { name: 'Close' }).click();
  release();
  await expect(page.getByRole('button', { name: 'Read text' })).toBeVisible();
  await page.waitForLoadState('networkidle');
  await expect(page.getByRole('alert')).toHaveCount(0);
  expect(await visibleLines(page)).toEqual([
    ...(await homeChoices(page)),
    'Read text'
  ]);
});

test('a text that opened leaves an empty field for the next one', async ({
  page
}) => {
  await page.goto('./');
  await page.getByRole('button', { name: 'Paste' }).click();
  const box = page.getByRole('textbox', { name: 'Text' });
  await box.fill('The first text.');
  await page.getByRole('button', { name: 'Read text' }).click();
  await expect(article(page).locator('p')).toHaveText(['The first text.']);
  await page.getByRole('button', { name: 'Close' }).click();
  await page.getByRole('button', { name: 'Paste' }).click();
  await expect(box).toBeFocused();
  await expect(box).toHaveValue('');
});

const holdApp = async (page: Page) => {
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route('**/_app/immutable/**', async (route) => {
    if (route.request().resourceType() === 'script') await held;
    await route.continue();
  });
  return release;
};

const tapBeforeStart = async (page: Page, name: string) => {
  const box = await page
    .getByRole('button', { name, exact: true })
    .boundingBox();
  expect(box).not.toBeNull();
  await page.touchscreen.tap(box!.x + box!.width / 2, box!.y + box!.height / 2);
};

const seedClipboard = async (context: BrowserContext, text: string) => {
  await context.grantPermissions(['clipboard-read']);
  const other = await context.newPage();
  await other.goto('./');
  await other.evaluate((copied) => navigator.clipboard.writeText(copied), text);
  await other.close();
};

test('a choice tapped before the app starts still opens', async ({ page }) => {
  const release = await holdApp(page);
  await page.goto('./', { waitUntil: 'commit' });
  await tapBeforeStart(page, 'Open link');
  release();
  await expect(page.getByRole('textbox', { name: 'Link' })).toBeFocused();
});

test('Paste tapped before the app starts still reads the clipboard', async ({
  page,
  context
}) => {
  await seedClipboard(context, 'The early bird read the clause.');
  const release = await holdApp(page);
  await page.goto('./', { waitUntil: 'commit' });
  await tapBeforeStart(page, 'Paste');
  release();
  await expect(article(page).locator('p')).toHaveText([
    'The early bird read the clause.'
  ]);
});

test('Choose file tapped before the app starts still opens the picker', async ({
  page
}) => {
  const release = await holdApp(page);
  await page.goto('./', { waitUntil: 'commit' });
  const chooser = page.waitForEvent('filechooser');
  await tapBeforeStart(page, 'Choose file PDF, EPUB, TXT');
  await (
    await chooser
  ).setFiles({
    name: 'early.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from('The early file opened.')
  });
  release();
  await expect(article(page).locator('p')).toHaveText([
    'The early file opened.'
  ]);
});

test('Paste with a blank clipboard opens the text field, focused', async ({
  page,
  context
}) => {
  await seedClipboard(context, '   ');
  await page.goto('./');
  await page.getByRole('button', { name: 'Paste' }).click();
  const box = page.getByRole('textbox', { name: 'Text' });
  await expect(box).toBeFocused();
  expect(await visibleLines(page)).toEqual(await homeChoices(page));
  await shot(page, 'paste-fallback');
});

test('a link error disappears once the link changes', async ({ page }) => {
  await page.goto('./');
  await page.getByRole('button', { name: 'Open link' }).click();
  const box = page.getByRole('textbox', { name: 'Link' });
  await box.fill('not a link');
  await page.getByRole('button', { name: 'Read link' }).click();
  await expect(page.getByRole('alert')).toHaveText("That isn't a web link.");
  await box.fill('en.wikipedia.org/wiki/Clause');
  await expect(page.getByRole('alert')).toHaveCount(0);
});

test('Clear empties a typed field and keeps it ready for typing, and the link field is a full tap target', async ({
  page
}) => {
  await page.goto('./');
  await page.getByRole('button', { name: 'Open link' }).click();
  const link = page.getByRole('textbox', { name: 'Link' });
  await expectTapTargets(link);
  await expect(page.getByRole('button', { name: 'Clear' })).toHaveCount(0);
  await link.fill(ARTICLE_URL);
  await shot(page, 'link-draft');
  await page.getByRole('button', { name: 'Clear' }).click();
  await expect(link).toHaveValue('');
  await expect(link).toBeFocused();
  await expect(page.getByRole('button', { name: 'Clear' })).toHaveCount(0);

  await page.getByRole('button', { name: 'Paste' }).click();
  const text = page.getByRole('textbox', { name: 'Text' });
  await text.fill('A draft to discard.');
  await page.getByRole('button', { name: 'Clear' }).click();
  await expect(text).toHaveValue('');
  await expect(text).toBeFocused();
});

test('a Paste still waiting for the clipboard gives way to a later choice', async ({
  page
}) => {
  await page.addInitScript(() => {
    const reads: { reject: (reason: unknown) => void }[] = [];
    Object.assign(window, { reads });
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        readText: () =>
          new Promise<string>((_, reject) => reads.push({ reject }))
      }
    });
  });
  await page.goto('./');
  await page.getByRole('button', { name: 'Paste' }).click();
  await page.getByRole('button', { name: 'Open link' }).click();
  const link = page.getByRole('textbox', { name: 'Link' });
  await expect(link).toBeFocused();
  await page.evaluate(() =>
    (
      window as unknown as { reads: { reject: (reason: unknown) => void }[] }
    ).reads[0]!.reject(new DOMException('Denied.', 'NotAllowedError'))
  );
  await expect(link).toBeFocused();
  await expect(page.getByRole('textbox', { name: 'Text' })).toHaveCount(0);
});

test('a later early tap wins over a file chosen before the app starts', async ({
  page
}) => {
  const release = await holdApp(page);
  await page.goto('./', { waitUntil: 'commit' });
  const chooser = page.waitForEvent('filechooser');
  await tapBeforeStart(page, 'Choose file PDF, EPUB, TXT');
  await (
    await chooser
  ).setFiles({
    name: 'early.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from('The early file opened.')
  });
  await tapBeforeStart(page, 'Open link');
  release();
  await expect(page.getByRole('textbox', { name: 'Link' })).toBeFocused();
  await expect(page.locator('[data-reader]')).toHaveCount(0);
});
