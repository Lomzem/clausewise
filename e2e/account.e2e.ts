import { expect, test, type Locator, type Page } from '@playwright/test';
import {
  cloudEnvConfigured,
  expectTapTargets,
  expectVisibleTapTarget,
  installLayoutStabilityTracker,
  nextFrames,
  paragraphs,
  readLayoutStability,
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

test('Sign in opens the account dialog with Google and GitHub buttons, valid tap targets, and zero cloud traffic', async ({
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
  await expect(dialog).toHaveAttribute('data-slot', 'dialog-content');
  await expect(page.locator('[data-slot="sheet-content"]')).toHaveCount(0);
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
  await shot(page, 'account-signin-dialog');

  await close.click();
  await expect(dialog).toHaveCount(0);

  expect(requests).toEqual([]);
  expect(websockets).toEqual([]);
});

test('authenticated reload shows Account immediately without Sign in flash or layout shift', async ({
  page
}) => {
  await page.goto('./');
  const configured =
    cloudEnvConfigured() ||
    (await page.getByRole('button', { name: 'Sign in', exact: true }).count()) >
      0;
  test.skip(!configured, 'PUBLIC_CONVEX_URL is not configured in this build');

  await page.evaluate(() => {
    localStorage.setItem(
      'clausewise_cookie',
      JSON.stringify({
        'better-auth.session_token': {
          value: 'e2e-session-token',
          expires: new Date(Date.now() + 86_400_000).toISOString()
        }
      })
    );
    localStorage.setItem(
      'clausewise:account-hint',
      JSON.stringify({
        userId: 'u-e2e',
        email: 'reader@example.com',
        name: 'Ada Lovelace'
      })
    );
  });

  const origin = new URL(page.url()).origin;
  const corsHeaders = {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Credentials': 'true'
  };

  let releaseSession: (() => void) | undefined;
  const sessionGate = new Promise<void>((resolve) => {
    releaseSession = resolve;
  });
  let resolveTokenHit: (() => void) | undefined;
  const tokenHit = new Promise<void>((resolve) => {
    resolveTokenHit = resolve;
  });
  const unmockedConvexCloudRequests: string[] = [];

  await page.route('**/*.convex.cloud/**', (route) => {
    unmockedConvexCloudRequests.push(route.request().url());
    return route.abort('failed');
  });
  await page.routeWebSocket(/\.convex\.cloud/, (ws) => {
    ws.close();
  });

  await page.route('**/api/auth/get-session**', async (route) => {
    await sessionGate;
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      headers: corsHeaders,
      body: JSON.stringify({
        session: { id: 's-e2e', userId: 'u-e2e' },
        user: {
          id: 'u-e2e',
          email: 'reader@example.com',
          name: 'Ada Lovelace'
        }
      })
    });
  });

  await page.route('**/api/auth/convex/token**', async (route) => {
    resolveTokenHit?.();
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      headers: corsHeaders,
      body: JSON.stringify({ token: null })
    });
  });

  await installLayoutStabilityTracker(page, [
    '[data-choice="paste"]',
    '[data-choice="link"]',
    '[data-choice="file"]',
    '[data-auth-state]'
  ]);

  await page.addInitScript(() => {
    const win = window as unknown as {
      __sawSignIn: boolean;
    };
    win.__sawSignIn = false;
    const scan = () => {
      for (const button of document.querySelectorAll('button')) {
        if ((button.textContent ?? '').trim() !== 'Sign in') continue;
        const style = getComputedStyle(button);
        const box = button.getBoundingClientRect();
        if (
          style.visibility !== 'hidden' &&
          style.display !== 'none' &&
          box.width > 0 &&
          box.height > 0
        ) {
          win.__sawSignIn = true;
        }
      }
    };
    new MutationObserver(scan).observe(document, {
      subtree: true,
      childList: true,
      attributes: true
    });
    requestAnimationFrame(scan);
  });

  await page.reload();
  const accountButton = page.getByRole('button', {
    name: 'Account',
    exact: true
  });
  await expect(accountButton).toBeVisible();
  await expect(
    page.getByRole('button', { name: 'Sign in', exact: true })
  ).toHaveCount(0);

  releaseSession?.();
  await tokenHit;
  await nextFrames(page);

  const stability = await readLayoutStability(page);
  const sawSignIn = await page.evaluate(
    () => (window as unknown as { __sawSignIn: boolean }).__sawSignIn
  );
  expect(sawSignIn).toBe(false);
  expect(stability.cls).toBe(0);
  expect(
    stability.maxDeltaPx,
    `geometry shifts: ${JSON.stringify(stability.shifts)}`
  ).toBeLessThanOrEqual(0.5);
  expect(stability.observedSelectors).toEqual(
    expect.arrayContaining([
      '[data-choice="paste"]',
      '[data-choice="link"]',
      '[data-choice="file"]',
      '[data-auth-state]'
    ])
  );
  expect(unmockedConvexCloudRequests).toEqual([]);

  await accountButton.click();
  const dialog = page.getByRole('dialog', { name: 'Account' });
  await expect(dialog).toBeVisible();
  await expect(dialog).toHaveAttribute('data-slot', 'dialog-content');
  await expect(dialog.getByText('Ada Lovelace')).toBeVisible();
  await expect(dialog.getByText('reader@example.com')).toBeVisible();
  await expect(dialog.getByText('Syncing…')).toBeVisible();
});
