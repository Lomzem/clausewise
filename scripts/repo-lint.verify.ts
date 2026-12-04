import { describe, expect, test } from 'bun:test';
import { fileURLToPath } from 'node:url';
import { ESLint } from 'eslint';

const root = fileURLToPath(new URL('..', import.meta.url));
const eslint = new ESLint({ cwd: root });

const errorLines = async (rule: string, path: string, source: string) => {
  const [result] = await eslint.lintText(source, {
    filePath: `${root}${path}`
  });
  const messages = result?.messages ?? [];
  expect(messages.filter((message) => message.ruleId === null)).toEqual([]);
  return messages
    .filter((message) => message.ruleId === `clausewise/${rule}`)
    .map((message) => message.line);
};

type Case = readonly [name: string, path: string, source: string];

const expectFlagged = (rule: string, cases: readonly Case[]) =>
  test.each(cases)('flags %s', async (_name, path, source) => {
    const marked = source
      .split('\n')
      .flatMap((line, index) =>
        line.includes('// flagged') ? [index + 1] : []
      );
    expect(marked).not.toEqual([]);
    expect(await errorLines(rule, path, source)).toEqual(marked);
  });

const expectAllowed = (rule: string, cases: readonly Case[]) =>
  test.each(cases)('allows %s', async (_name, path, source) => {
    expect(await errorLines(rule, path, source)).toEqual([]);
  });

describe('clausewise/fixed-time-limit', () => {
  expectFlagged('fixed-time-limit', [
    [
      'an elapsed time from a start passed in as a parameter',
      'src/lib/import/text.test.ts',
      `const check = (startedAt) => {
  const elapsed = Date.now() - startedAt;
  expect(elapsed).toBeLessThan(500); // flagged
};
`
    ],
    [
      'the 750 ms ceiling at layout.verify.ts:62 in 3ebc92e~1, a time from child processes',
      'src/lib/layout/layout.verify.ts',
      `const median = (runs) => runs.map((run) => run.ms).sort((a, b) => a - b)[1];
const layoutMs = median(layout);
const taggerMs = median(tagger);
const ratio = layoutMs / taggerMs;
expect(layoutMs).toBeLessThan(750); // flagged
expect(ratio).toBeLessThan(1.25);
`
    ],
    [
      'the 500 ms wrap limits at layout.verify.ts:77, 90, and 102 in 3ebc92e~1',
      'src/lib/layout/layout.verify.ts',
      `for (const maxChars of [1, 40]) {
  const started = performance.now();
  const lines = layoutParagraph(text, { maxChars });
  const elapsed = performance.now() - started;
  expect(rebuild(lines)).toBe(normalize(text));
  expect(overlongLineWithManyWords(lines, maxChars)).toBe(false);
  expect(elapsed).toBeLessThan(500); // flagged
}
`
    ],
    [
      'the 1 s join limit at text.test.ts:61 on main',
      'src/lib/import/text.test.ts',
      `const started = performance.now();
const paragraphs = paragraphsFromText(text);
const elapsed = performance.now() - started;
expect(paragraphs).toHaveLength(1);
expect(elapsed).toBeLessThan(1_000); // flagged
`
    ],
    [
      'the 1 s zip-bomb limit at signature.test.ts:56 on main',
      'src/lib/import/signature.test.ts',
      `const start = performance.now();
expect(detectFormat(bomb)).toBeUndefined();
expect(performance.now() - start).toBeLessThan(1_000); // flagged
`
    ],
    [
      'a limit in a constant binding',
      'src/lib/import/text.test.ts',
      `const budgetMs = 500;
const started = Date.now();
run();
expect(Date.now() - started).toBeLessThan(budgetMs); // flagged
`
    ],
    [
      'a limit in an imported constant',
      'src/lib/import/text.test.ts',
      `import { BUDGET } from './budget';
const started = performance.now();
run();
expect(performance.now() - started).toBeLessThanOrEqual(BUDGET); // flagged
`
    ],
    [
      'a limit written as arithmetic',
      'src/lib/import/text.test.ts',
      `const started = performance.now();
run();
expect(performance.now() - started).toBeLessThan(2 * 500); // flagged
`
    ],
    [
      'a comparison asserted with toBe(true)',
      'src/lib/import/text.test.ts',
      `const started = performance.now();
run();
const elapsed = performance.now() - started;
expect(elapsed < 1000).toBe(true); // flagged
expect(1000 > elapsed).toBeTruthy(); // flagged
`
    ],
    [
      'a time named ratio',
      'src/lib/import/text.test.ts',
      `const started = performance.now();
run();
const ratio = performance.now() - started;
expect(ratio).toBeLessThan(500); // flagged
`
    ],
    [
      'a time from a local timing helper',
      'src/lib/import/text.test.ts',
      `const timed = (run: () => void) => {
  const started = performance.now();
  run();
  return performance.now() - started;
};
expect(timed(run)).toBeLessThan(200); // flagged
expect(500).toBeGreaterThan(timed(run)); // flagged
`
    ],
    [
      'a time from process.hrtime.bigint converted to milliseconds',
      'src/lib/import/text.test.ts',
      `const started = process.hrtime.bigint();
run();
const nanos = process.hrtime.bigint() - started;
expect(Number(nanos) / 1e6).toBeLessThan(500); // flagged
`
    ],
    [
      'a time from Bun.nanoseconds',
      'src/lib/import/text.test.ts',
      `const started = Bun.nanoseconds();
run();
expect((Bun.nanoseconds() - started) / 1e6).toBeLessThan(500); // flagged
`
    ],
    [
      'an upper bound written with .not',
      'src/lib/import/text.test.ts',
      `const started = performance.now();
run();
const elapsed = performance.now() - started;
expect(elapsed).not.toBeGreaterThan(500); // flagged
expect(500).not.toBeLessThanOrEqual(elapsed); // flagged
expect(elapsed).not.not.toBeLessThan(500); // flagged
`
    ],
    [
      'an upper bound written as a negated lower bound',
      'src/lib/import/text.test.ts',
      `const started = performance.now();
run();
const elapsed = performance.now() - started;
assert(!(elapsed >= 1000)); // flagged
`
    ]
  ]);

  expectAllowed('fixed-time-limit', [
    [
      'a fixed bound on a value from a function whose name ends in Time',
      'src/lib/captions.test.ts',
      `import { parseTime } from './captions';
expect(parseTime('00:00.250')).toBeLessThan(1000);
`
    ],
    [
      'a timestamp after setSystemTime, which is not an elapsed time',
      'src/lib/clock.test.ts',
      `import { setSystemTime } from 'bun:test';
setSystemTime(new Date(250));
expect(Date.now()).toBeLessThan(1000);
`
    ],
    [
      'a comparison under a matcher that accepts either result',
      'src/lib/import/text.test.ts',
      `const started = performance.now();
const elapsed = performance.now() - started;
expect(elapsed < 500).toBeBoolean();
`
    ],
    [
      'a count limit in a file that reads a clock',
      'src/lib/layout/layout.verify.ts',
      `const started = performance.now();
const lines = layoutParagraph(text, { maxChars: 40 });
console.info(performance.now() - started);
expect(lines.length).toBeLessThan(40);
expect(paragraphs).toHaveLength(1);
`
    ],
    [
      'a ratio of two timings',
      'src/lib/layout/layout.verify.ts',
      `const time = medianTime(() => run(double));
const base = medianTime(() => run(single));
expect(time / base).toBeLessThan(3);
`
    ],
    [
      'a ratio from a local ratio helper',
      'src/lib/layout/layout.verify.ts',
      `const timed = (run: () => void) => {
  const started = performance.now();
  run();
  return performance.now() - started;
};
const ratioOf = (measured: () => void, baseline: () => void) =>
  timed(measured) / timed(baseline);
expect(ratioOf(run4, run1)).toBeLessThan(8);
`
    ],
    [
      'a ratio of destructured medians',
      'scripts/speed.ts',
      `const { time, base } = interleavedMedians(measured, baseline);
const ratio = time / base;
expect(ratio).toBeLessThan(8);
`
    ],
    [
      'a time against a limit scaled from another time in the same run',
      'src/lib/layout/layout.verify.ts',
      `let started = performance.now();
run(single);
const base = performance.now() - started;
started = performance.now();
run(double);
const elapsed = performance.now() - started;
expect(elapsed).toBeLessThan(base * 3);
`
    ],
    [
      'the ratio check in scripts/speed.ts',
      'scripts/speed.ts',
      `export const expectRatioBelow = (label: string, measured: () => unknown, baseline: () => unknown, limit: number) => {
  expect(measureRatio(label, measured, baseline, limit)).toBeLessThan(limit);
};
`
    ],
    [
      'a throttle in app code',
      'src/lib/reader/anchor.ts',
      `export const due = (last: number) => performance.now() - last >= 500;
`
    ],
    [
      'a time-named member property',
      'src/lib/reader/anchor.test.ts',
      `expect(opts.delayMs).toBeLessThan(500);
expect(rows[0].endTime).toBeLessThanOrEqual(1000);
expect(caption.durationMs).toBeGreaterThan(5000);
`
    ],
    [
      'a time-named binding read from a property',
      'src/lib/reader/anchor.test.ts',
      `const { durationMs } = caption;
const delayMs = opts.delayMs;
const check = ({ endTime }: Row) => expect(endTime).toBeLessThan(1000);
expect(durationMs).toBeLessThan(5000);
expect(delayMs).toBeLessThan(500);
`
    ],
    [
      'a lower bound on a time',
      'src/lib/reader/anchor.test.ts',
      `const started = performance.now();
await wait(500);
const elapsed = performance.now() - started;
expect(elapsed >= 500).toBe(true);
expect(scrollTime > 0).toBeTruthy();
expect(0 < elapsed).toEqual(true);
expect(elapsed < 500).toBe(false);
expect(elapsed < 500).not.toBe(true);
assert(elapsed >= 500);
assert.ok(!(elapsed < 500));
`
    ],
    [
      'a lower bound written with .not',
      'src/lib/reader/anchor.test.ts',
      `const started = performance.now();
await wait(500);
const elapsed = performance.now() - started;
expect(elapsed).not.toBeLessThan(500);
expect(500).not.toBeGreaterThan(elapsed);
`
    ]
  ]);
});

describe('clausewise/file-url-pathname', () => {
  expectFlagged('file-url-pathname', [
    [
      'a parameter whose https default a caller can replace with a relative path',
      'scripts/fixtures.ts',
      `const read = (input = 'https://example.org/book') =>
  new URL(input, import.meta.url).pathname; // flagged
`
    ],
    [
      'pathname read with a static bracket key',
      'scripts/fixtures.ts',
      `const path = new URL('./fixture%20a.txt', import.meta.url)['pathname']; // flagged
`
    ],
    [
      'the spawn path at layout.verify.ts:29 in dec53b9',
      'src/lib/layout/layout.verify.ts',
      `const coldRun = (): SpeedRun => {
  const run = Bun.spawnSync([
    process.execPath,
    new URL('../../../scripts/layout-speed.ts', import.meta.url).pathname // flagged
  ]);
  return JSON.parse(run.stdout.toString()) as SpeedRun;
};
`
    ],
    [
      'the ESLint root at ui-lint.test.ts:5 in 5330b75',
      'scripts/ui-lint.verify.ts',
      `const root = new URL('..', import.meta.url).pathname; // flagged
const eslint = new ESLint({ cwd: root });
`
    ],
    [
      'the fixture path at library.e2e.ts:24 in 0433d37',
      'e2e/library.e2e.ts',
      `const ALICE = new URL('fixtures/alice.epub', import.meta.url).pathname; // flagged
`
    ],
    [
      'the pathname of a module URL in a local binding',
      'scripts/fixtures.ts',
      `import { readFileSync } from 'node:fs';
const url = new URL('fixture.pdf', import.meta.url);
const data = readFileSync(url.pathname); // flagged
`
    ],
    [
      'the fixture path at import.e2e.ts:13, a URL resolved against a module URL binding',
      'e2e/import.e2e.ts',
      `const FIXTURES = new URL('fixtures/', import.meta.url);
const fixturePath = (name: string) => new URL(name, FIXTURES).pathname; // flagged
`
    ],
    [
      'a module URL pathname in app markup',
      'src/routes/icon.svelte',
      `<script lang="ts">
  const icon = new URL('./icon.png', import.meta.url).pathname; // flagged
</script>

<img src={icon} alt="" />
`
    ],
    [
      'a file: URL resolved against a module URL',
      'scripts/fixtures.ts',
      `const path = new URL('file:///tmp/a b.pdf', import.meta.url).pathname; // flagged
`
    ],
    [
      'a destructured pathname of a module URL',
      'scripts/fixtures.ts',
      `const { pathname } = new URL('fixture.pdf', import.meta.url); // flagged
const url = new URL('fixture.pdf', import.meta.url);
const { pathname: file } = url; // flagged
let other;
({ pathname: other } = url); // flagged
`
    ],
    [
      'a module URL binding read before a later reassignment',
      'scripts/fixtures.ts',
      `import { readFileSync } from 'node:fs';
let url = new URL('fixture.pdf', import.meta.url);
readFileSync(url.pathname); // flagged
url = new URL('https://example.com');
`
    ]
  ]);

  expectAllowed('file-url-pathname', [
    [
      'a Svelte {@const} that holds an absolute https URL',
      'src/routes/book.svelte',
      `{#each [1] as _}
  {@const input = 'https://example.org/book'}
  <a href={new URL(input, import.meta.url).pathname}>Book</a>
{/each}
`
    ],
    [
      'a local constant that holds an absolute https URL',
      'src/lib/import/link.test.ts',
      `const BOOK_URL = 'https://example.org/book';
const path = new URL(BOOK_URL, import.meta.url).pathname;
`
    ],
    [
      'the pathname of the page URL in app code',
      'src/routes/page.ts',
      `export const here = () => new URL(location.href).pathname;
`
    ],
    [
      'the pathname of a URL built from import.meta.env',
      'src/routes/page.ts',
      `export const base = new URL(import.meta.env.BASE_URL, location.href).pathname;
`
    ],
    [
      'the pathname of a request URL in the fetch Worker',
      'worker/src/handler.ts',
      `export const path = (request: Request) => new URL(request.url).pathname;
`
    ],
    [
      'fileURLToPath of a module URL',
      'scripts/fixtures.ts',
      `import { fileURLToPath } from 'node:url';
const root = fileURLToPath(new URL('..', import.meta.url));
`
    ],
    [
      'an absolute web URL with a module URL base it does not use',
      'src/routes/page.ts',
      `export const chapter = new URL('https://example.com/chapter', import.meta.url).pathname;
export const asset = (host: string) => new URL(\`https://\${host}/a\`, import.meta.url).pathname;
const page = new URL(' HTTPS://example.com/b', import.meta.url);
export const { pathname } = page;
`
    ],
    [
      'a destructured pathname of the page URL',
      'src/routes/page.ts',
      `const { pathname } = new URL(location.href);
export const here = pathname;
`
    ]
  ]);
});

const discoveredByBunTest = ['.test', '_test', '.spec', '_spec'].flatMap(
  (suffix) =>
    ['js', 'jsx', 'ts', 'tsx', 'mjs', 'cjs', 'mts', 'cts'].map(
      (extension): Case => [
        `a jsdom import in a ${suffix}.${extension} file`,
        `src/lib/import/html${suffix}.${extension}`,
        extension === 'cjs'
          ? "const { JSDOM } = require('jsdom'); // flagged\n"
          : "import { JSDOM } from 'jsdom'; // flagged\n"
      ]
    )
);

describe('clausewise/fast-lane-imports', () => {
  expectFlagged('fast-lane-imports', discoveredByBunTest);
  expectFlagged('fast-lane-imports', [
    [
      'the ESLint import at ui-lint.test.ts:4 in f90af9d',
      'scripts/ui-lint.test.ts',
      `import { expect, test } from 'bun:test';
import { ESLint } from 'eslint'; // flagged
`
    ],
    [
      'the jsdom import at index.test.ts:11 in 76faa94',
      'src/lib/import/index.test.ts',
      `import { Effect, Result } from 'effect';
import { JSDOM } from 'jsdom'; // flagged
`
    ],
    [
      'a pdf.js subpath import',
      'src/lib/import/pdf.test.ts',
      `import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs'; // flagged
`
    ],
    [
      'a Playwright import',
      'e2e/home.test.ts',
      `import { test } from '@playwright/test'; // flagged
`
    ],
    [
      'an import with one value among type specifiers',
      'src/lib/import/html.test.ts',
      `import { type JSDOM, VirtualConsole } from 'jsdom'; // flagged
`
    ],
    [
      'a literal dynamic import',
      'src/lib/import/html.test.ts',
      `const { JSDOM } = await import('jsdom'); // flagged
const pdfjs = await import(\`pdfjs-dist\`); // flagged
`
    ]
  ]);

  expectAllowed('fast-lane-imports', [
    [
      'a type-only import',
      'src/lib/import/html.test.ts',
      `import type { JSDOM } from 'jsdom';
import { type DOMWindow } from 'jsdom';
export type Window = DOMWindow | JSDOM['window'];
`
    ],
    [
      'jsdom in a comprehensive-lane file',
      'src/lib/import/index.verify.ts',
      `import { JSDOM } from 'jsdom';
const pdfjs = await import('pdfjs-dist');
`
    ],
    [
      'jsdom in a file bun test does not discover',
      'src/lib/import/html.tests.ts',
      `import { JSDOM } from 'jsdom';
`
    ]
  ]);
});
