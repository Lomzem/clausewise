const [mode = 'layout', size = '100000'] = process.argv.slice(2);
const characters = Number(size);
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

let milliseconds: number;
if (mode === 'tagger') {
  const { default: nlp } = await import('compromise/two');
  const started = performance.now();
  nlp(book.join('\n\n'));
  milliseconds = performance.now() - started;
} else {
  const { layoutParagraphs } = await import('../src/lib/layout/index.ts');
  const started = performance.now();
  layoutParagraphs(book, { maxChars: 40 });
  milliseconds = performance.now() - started;
}

console.log(
  JSON.stringify({ characters: total, paragraphs: book.length, milliseconds })
);
