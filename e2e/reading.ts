import { expect, type Locator, type Page } from '@playwright/test';

export const article = (page: Page) => page.locator('article:not([aria-busy])');
export const paragraphs = (page: Page) => article(page).locator('p');
export const rows = (page: Page) => article(page).locator('[data-depth]');
export const IMPORT_CHOICES = ['Paste', 'Open link', 'Choose file'] as const;

export const cloudEnvConfigured = () =>
  Boolean(
    process.env.PUBLIC_CONVEX_URL?.trim() &&
    process.env.PUBLIC_CONVEX_SITE_URL?.trim()
  );

export const homeChoices = async (page: Page): Promise<readonly string[]> => {
  const hasSignIn =
    cloudEnvConfigured() ||
    (await page.getByRole('button', { name: 'Sign in', exact: true }).count()) >
      0;
  return hasSignIn ? ['Sign in', ...IMPORT_CHOICES] : [...IMPORT_CHOICES];
};

export const shot = (page: Page, name: string) =>
  page.screenshot({ path: `test-results/screens/${name}.png` });

export const openText = async (
  page: Page,
  name: string,
  text: string | Buffer
) => {
  await page.goto('./');
  await page.getByLabel('Choose file').setInputFiles({
    name,
    mimeType: 'text/plain',
    buffer: Buffer.isBuffer(text) ? text : Buffer.from(text)
  });
  await expect(paragraphs(page).first()).toBeVisible();
};

export const laidOut = async (page: Page) => {
  await expect(article(page).locator('p[data-rows]').first()).toBeAttached({
    timeout: 20_000
  });
  await expect(article(page).locator('p:not([data-rows])')).toHaveCount(0, {
    timeout: 20_000
  });
};

export const longestRow = (page: Page) =>
  rows(page).evaluateAll((elements) =>
    Math.max(...elements.map((row) => row.textContent?.length ?? 0))
  );

export const firstVisibleCharacter = (page: Page) =>
  page.evaluate(() => {
    const line = document
      .querySelector('header')!
      .getBoundingClientRect().bottom;
    const range = document.createRange();
    let offset = 0;
    for (const paragraph of document.querySelectorAll('article p')) {
      if (paragraph.getBoundingClientRect().bottom <= line) {
        offset += (paragraph.textContent ?? '').replace(/\s/g, '').length;
        continue;
      }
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

export const expectSamePlace = async (
  page: Page,
  before: number,
  when: string
) => {
  const after = await firstVisibleCharacter(page);
  const row = await longestRow(page);
  expect(
    Math.abs(after - before),
    `${when}: ${before} -> ${after}`
  ).toBeLessThanOrEqual(row);
};

export const settled = (page: Page) =>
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

export const nextFrames = (page: Page) =>
  page.evaluate(
    () =>
      new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(resolve))
      )
  );

export const scrollToMiddle = (page: Page) =>
  page.evaluate(() => scrollTo(0, document.body.scrollHeight / 2));

const visibleBox = (locator: Locator) =>
  locator.evaluate((element) => {
    const box = element.getBoundingClientRect();
    return {
      name: element.getAttribute('aria-label') ?? element.textContent?.trim(),
      width: Math.min(box.right, innerWidth) - Math.max(box.left, 0),
      height: Math.min(box.bottom, innerHeight) - Math.max(box.top, 0)
    };
  });

export const expectVisibleTapTarget = async (locator: Locator) => {
  const box = await visibleBox(locator);
  expect(box.width, `${box.name} visible width`).toBeGreaterThanOrEqual(44);
  expect(box.height, `${box.name} visible height`).toBeGreaterThanOrEqual(44);
};

export const expectTapTargets = async (locator: Locator) => {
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
