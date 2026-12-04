import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { ESLint } from 'eslint';

const root = new URL('..', import.meta.url).pathname;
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
  'nested-count-badge.svelte'
])('flags %s as a badge or pill', async (fixture) => {
  const pillErrors = (await lintAsAppMarkup(fixture)).filter((message) =>
    message.startsWith('No badges or pills.')
  );
  expect(pillErrors).not.toEqual([]);
});

test.each(['icon-button.svelte', 'sized-icon-button.svelte'])(
  'allows %s, a round icon button with no text',
  async (fixture) => {
    expect(await lintAsAppMarkup(fixture)).toEqual([]);
  }
);
