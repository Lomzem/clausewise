import { expect, test, type Locator, type Page } from '@playwright/test';
import {
  cloudEnvConfigured,
  expectTapTargets,
  expectVisibleTapTarget,
  paragraphs,
  shot
} from './reading.ts';

test.use({ serviceWorkers: 'block' });

const visibleLines = async (locator: Locator) =>
  (await locator.innerText())
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '');

const isCloudHost = (urlString: string) => {
  try {
    const { hostname } = new URL(urlString);
    return (
      hostname.endsWith('.convex.cloud') ||
      hostname.endsWith('.convex.site') ||
      hostname.endsWith('.r2.cloudflarestorage.com')
    );
  } catch {
    return false;
  }
};

const trackCloudTraffic = (page: Page) => {
  const requests: string[] = [];
  const websockets: string[] = [];
  page.on('request', (request) => {
    const url = request.url();
    if (isCloudHost(url)) requests.push(url);
  });
  page.on('websocket', (socket) => {
    websockets.push(socket.url());
  });
  return { requests, websockets };
};

test('signed-out usage makes zero HTTP or WebSocket requests to Convex or R2', async ({
  page
}) => {
  const { requests, websockets } = trackCloudTraffic(page);

  await page.goto('./');
  await expect(page.getByRole('button', { name: 'Paste' })).toBeVisible();

  await page.getByRole('button', { name: 'Paste' }).click();
  await page
    .getByRole('textbox', { name: 'Text' })
    .fill('The rain stopped before noon.');
  await page.getByRole('button', { name: 'Read text' }).click();
  await expect(paragraphs(page)).toHaveText(['The rain stopped before noon.']);

  await page.getByRole('button', { name: 'Close' }).click();
  await page.reload();
  await expect(page.getByRole('button', { name: 'Paste' })).toBeVisible();

  expect(requests).toEqual([]);
  expect(websockets).toEqual([]);
});

test('Sign in opens the account sheet with Google and GitHub buttons, valid tap targets, and zero cloud traffic', async ({
  page
}) => {
  const { requests, websockets } = trackCloudTraffic(page);

  await page.goto('./');
  const signIn = page.getByRole('button', { name: 'Sign in', exact: true });
  const configured = cloudEnvConfigured() || (await signIn.count()) > 0;
  test.skip(!configured, 'PUBLIC_CONVEX_URL is not configured in this build');

  await expect(signIn).toBeVisible();
  await expectTapTargets(signIn);
  await expectVisibleTapTarget(signIn);

  await signIn.click();
  const dialog = page.getByRole('dialog', { name: 'Sign in' });
  await expect(dialog).toBeVisible();
  await page.evaluate(() =>
    Promise.all(document.getAnimations().map((animation) => animation.finished))
  );

  const google = dialog.getByRole('button', {
    name: 'Continue with Google',
    exact: true
  });
  const github = dialog.getByRole('button', {
    name: 'Continue with GitHub',
    exact: true
  });
  const close = dialog.getByRole('button', { name: 'Close', exact: true });
  await expect(google).toBeVisible();
  await expect(github).toBeVisible();
  await expect(close).toBeVisible();

  expect(await visibleLines(dialog)).toEqual([
    'Sign in',
    'Continue with Google',
    'Continue with GitHub',
    'Close'
  ]);
  await expectTapTargets(dialog.getByRole('button'));
  await expectVisibleTapTarget(google);
  await expectVisibleTapTarget(github);
  await expectVisibleTapTarget(close);
  await shot(page, 'account-signin-sheet');

  await close.click();
  await expect(dialog).toHaveCount(0);

  expect(requests).toEqual([]);
  expect(websockets).toEqual([]);
});
