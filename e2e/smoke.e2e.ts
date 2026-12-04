import { expect, test } from '@playwright/test';

test('home page offers imports, links its manifest, and works offline', async ({
  page,
  context,
  request
}) => {
  await page.goto('./');
  await expect(page).toHaveTitle('clausewise');
  await expect(page.getByRole('button', { name: 'Paste text' })).toBeVisible();

  const manifestUrl = await page
    .locator('link[rel="manifest"]')
    .evaluate((link: HTMLLinkElement) => link.href);
  const manifest = await request.get(manifestUrl);
  expect(manifest.ok()).toBe(true);
  expect(await manifest.json()).toMatchObject({
    name: 'clausewise',
    display: 'standalone'
  });

  const scope = await page.evaluate(
    async () => (await navigator.serviceWorker.ready).scope
  );
  expect(scope).toBe(page.url());

  await context.setOffline(true);
  await page.reload();
  await expect(page.getByRole('button', { name: 'Paste text' })).toBeVisible();
});
