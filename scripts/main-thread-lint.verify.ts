import { expect, test } from 'bun:test';
import { fileURLToPath } from 'node:url';
import { ESLint } from 'eslint';

const root = fileURLToPath(new URL('..', import.meta.url));
const eslint = new ESLint({ cwd: root });

const offMainThreadErrors = async (path: string, source: string) => {
  const [result] = await eslint.lintText(source, {
    filePath: `${root}${path}`
  });
  return (result?.messages ?? []).filter((message) =>
    message.message.includes('Tag and lay out text only in a Web Worker')
  );
};

test.each([
  [
    'src/lib/reader/reader.ts',
    "import { layoutParagraphs } from '#lib/layout/index.js';"
  ],
  ['src/routes/page.ts', "import nlp from 'compromise';"],
  ['src/lib/reader/tagger.ts', "import { tagSentences } from '../layout/tag';"],
  ['src/routes/page.ts', "const nlp = await import('compromise');"],
  [
    'src/routes/reader.svelte',
    `<script lang="ts">const layout = import('#lib/layout/index.js');</script>`
  ]
])('flags tagging code imported by main-thread %s', async (path, source) => {
  expect(await offMainThreadErrors(path, `${source}\n`)).not.toEqual([]);
});

test.each([
  [
    'src/lib/reader/layout.worker.ts',
    "import { layoutParagraphs } from '#lib/layout/index.js';"
  ],
  [
    'src/lib/reader/reader.ts',
    "import type { Line } from '#lib/layout/lines.js';"
  ],
  ['src/lib/layout/layout.ts', "import { tagSentences } from './tag';"],
  ['src/routes/page.ts', "const lines = await import('#lib/layout/lines.js');"]
])('allows %s', async (path, source) => {
  expect(await offMainThreadErrors(path, `${source}\n`)).toEqual([]);
});
