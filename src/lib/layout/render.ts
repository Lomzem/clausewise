import type { Line } from './types.ts';

export const lineText = (line: Line): string =>
  line.tokens
    .map((token, index) =>
      token.spaceAfter && index < line.tokens.length - 1
        ? `${token.text} `
        : token.text
    )
    .join('');

export const renderLines = (lines: readonly Line[]): string =>
  lines.map((line) => '  '.repeat(line.depth) + lineText(line)).join('\n');
