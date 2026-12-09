import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { userInfo } from 'node:os';

const { version } = JSON.parse(
  readFileSync('node_modules/@playwright/test/package.json', 'utf8')
) as { version: string };
const { uid, gid } = userInfo();

const { status } = spawnSync(
  'docker',
  [
    'run',
    '--rm',
    '--ipc=host',
    '--user',
    `${String(uid)}:${String(gid)}`,
    '--env',
    'HOME=/tmp',
    '--env',
    'BASE_PATH',
    '--env',
    'PUBLIC_CONVEX_URL',
    '--env',
    'PUBLIC_CONVEX_SITE_URL',
    '--env',
    'CI',
    '--volume',
    `${process.cwd()}:/work`,
    '--workdir',
    '/work',
    `mcr.microsoft.com/playwright:v${version}-noble`,
    'npx',
    'playwright',
    'test',
    ...process.argv.slice(2)
  ],
  { stdio: 'inherit' }
);
process.exitCode = status ?? 1;
