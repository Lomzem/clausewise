import { layoutParagraphs } from '../src/lib/layout/index.ts';

const characters = Number(process.argv[2] ?? 100_000);
const chapter = await Bun.file(
  new URL(
    '../src/lib/layout/corpus/chapter-scandal-in-bohemia.txt',
    import.meta.url
  )
).text();
const paragraphs = chapter
  .split(/\n\s*\n/u)
  .filter((paragraph) => paragraph.trim() !== '');

const book: string[] = [];
let total = 0;
while (total < characters) {
  const paragraph = paragraphs[book.length % paragraphs.length]!;
  book.push(paragraph);
  total += paragraph.length;
}

const started = performance.now();
layoutParagraphs(book, { maxChars: 40 });
const milliseconds = performance.now() - started;

console.log(
  JSON.stringify({ characters: total, paragraphs: book.length, milliseconds })
);
