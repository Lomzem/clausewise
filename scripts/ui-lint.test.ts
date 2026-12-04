import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { ESLint } from 'eslint';

const root = fileURLToPath(new URL('..', import.meta.url));
const eslint = new ESLint({ cwd: root });

const lintAsAppMarkup = async (fixture: string) => {
  const source = readFileSync(
    new URL(`ui-lint-fixtures/${fixture}`, import.meta.url),
    'utf8'
  );
  const [result] = await eslint.lintText(source, {
    filePath: `${root}src/routes/${fixture}`
  });
  return (result?.messages ?? []).map((message) => message.message);
};

test.each([
  'padded-pill.svelte',
  'small-tag.svelte',
  'bordered-tag.svelte',
  'count-badge.svelte',
  'medium-tag.svelte',
  'nested-count-badge.svelte',
  'chip-class.svelte'
])('flags %s as a badge or pill', async (fixture) => {
  const pillErrors = (await lintAsAppMarkup(fixture)).filter((message) =>
    message.startsWith('No badges or pills.')
  );
  expect(pillErrors).not.toEqual([]);
});

test.each([
  'icon-button.svelte',
  'sized-icon-button.svelte',
  'chip-text.svelte'
])('allows %s, which has no badge or pill', async (fixture) => {
  expect(await lintAsAppMarkup(fixture)).toEqual([]);
});
