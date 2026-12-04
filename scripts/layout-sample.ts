import { layoutParagraph, renderLines } from '../src/lib/layout/index.ts';

const [path, maxCharsArgument] = process.argv.slice(2);
if (!path) {
  console.error('usage: bun run layout:sample <file> [maxChars]');
  process.exit(2);
}
const maxChars = Number(maxCharsArgument ?? 48);
const paragraphs = (await Bun.file(path).text())
  .split(/\n\s*\n/u)
  .filter((paragraph) => paragraph.trim() !== '');

console.log(
  paragraphs
    .map((paragraph) => renderLines(layoutParagraph(paragraph, { maxChars })))
    .join('\n\n')
);
