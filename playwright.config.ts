import { defineConfig, devices } from '@playwright/test';
import { basePath } from './scripts/base-path.ts';

const origin = 'http://127.0.0.1:4173';
const home = `${origin}${basePath}/`;

export default defineConfig({
  testDir: 'e2e',
  testMatch: '**/*.e2e.ts',
  outputDir: 'test-results',
  reporter: 'list',
  forbidOnly: Boolean(process.env.CI),
  fullyParallel: true,
  ...(process.env.CI ? { workers: '100%', timeout: 60_000, retries: 1 } : {}),
  use: { baseURL: home, trace: 'off', screenshot: 'off', video: 'off' },
  projects: [{ name: 'iphone-webkit', use: { ...devices['iPhone 17'] } }],
  webServer: {
    command: 'npx vite preview --host 127.0.0.1 --port 4173 --strictPort',
    url: home,
    reuseExistingServer: false
  }
});
