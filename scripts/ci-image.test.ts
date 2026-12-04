import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import packageJson from '../package.json';

test('CI runs e2e in the image of the installed Playwright version', () => {
  const workflow = readFileSync(
    new URL('../.github/workflows/ci.yml', import.meta.url),
    'utf8'
  );
  expect(workflow).toContain(
    `mcr.microsoft.com/playwright:v${packageJson.devDependencies['@playwright/test']}-noble`
  );
});
