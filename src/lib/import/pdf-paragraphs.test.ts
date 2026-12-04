import { expect, test } from 'bun:test';
import { paragraphsFromPages, type PdfTextItem } from './pdf-paragraphs';

const SIZE = 10;
const LEFT = 72;
const WIDTH = 450;

const line = (
  str: string,
  y: number,
  { x = LEFT, width = WIDTH, fontSize = SIZE } = {}
): PdfTextItem => ({ str, x, y, width, fontSize, hasEOL: true });

const runningText = (texts: readonly string[], top: number, gap = 12) =>
  texts.map((text, index) => line(text, top - index * gap));

test('starts a new paragraph after extra vertical space', () => {
  const page = [
    ...runningText(['The first paragraph wraps', 'onto a second line.'], 700),
    ...runningText(['After a blank gap', 'comes the next one.'], 664)
  ];
  expect(paragraphsFromPages([page])).toEqual([
    'The first paragraph wraps onto a second line.',
    'After a blank gap comes the next one.'
  ]);
});

test('starts a new paragraph at a first-line indent', () => {
  const page = [
    ...runningText(['The first paragraph runs', 'flush left to its end.'], 700),
    line('An indented line opens', 676, { x: LEFT + 15 }),
    line('the next paragraph.', 664)
  ];
  expect(paragraphsFromPages([page])).toEqual([
    'The first paragraph runs flush left to its end.',
    'An indented line opens the next paragraph.'
  ]);
});

test('keeps a hanging indent in one paragraph', () => {
  const page = [
    line('1. A numbered clause wraps', 700),
    line('under a hanging indent', 688, { x: LEFT + 15 }),
    line('for three lines.', 676, { x: LEFT + 15 })
  ];
  expect(paragraphsFromPages([page])).toEqual([
    '1. A numbered clause wraps under a hanging indent for three lines.'
  ]);
});

test('joins a line-end hyphen only when the next line starts lowercase', () => {
  const page = runningText(
    [
      'The delegates had to es-',
      'tablish a new Anglo-',
      'Saxon style of gov-',
      'ernment.'
    ],
    700
  );
  expect(paragraphsFromPages([page])).toEqual([
    'The delegates had to establish a new Anglo-Saxon style of government.'
  ]);
});

test('joins words split into separate items on one line', () => {
  const words: PdfTextItem[] = [
    { str: 'Split', x: 72, y: 700, width: 22, fontSize: SIZE, hasEOL: false },
    { str: 'into', x: 97, y: 700, width: 17, fontSize: SIZE, hasEOL: false },
    { str: 'items.', x: 117, y: 700, width: 25, fontSize: SIZE, hasEOL: true }
  ];
  expect(paragraphsFromPages([words])).toEqual(['Split into items.']);
});

test('continues a sentence across a page break and drops running headers and page numbers', () => {
  const bodies = [
    ['It was the best of times,', 'it was the worst'],
    ['of times, it was the age', 'of wisdom, it was the age'],
    ['of foolishness, it was', 'the epoch of belief,'],
    ['it was the epoch of incredulity.']
  ];
  const pages = bodies.map((body, index) => [
    line(`A TALE OF TWO CITIES ${String(index + 1)}`, 760),
    ...runningText(body, 700),
    line(String(index + 1), 40, { x: 300, width: 10 })
  ]);
  expect(paragraphsFromPages(pages)).toEqual([
    'It was the best of times, it was the worst of times, it was the age of wisdom, it was the age of foolishness, it was the epoch of belief, it was the epoch of incredulity.'
  ]);
});

test('starts a new paragraph on a new page after a finished sentence', () => {
  const pages = [
    runningText(['The chapter ends here.'], 700),
    runningText(['A new paragraph begins.'], 700)
  ];
  expect(paragraphsFromPages(pages)).toEqual([
    'The chapter ends here.',
    'A new paragraph begins.'
  ]);
});

test('returns nothing for pages without text', () => {
  expect(paragraphsFromPages([[], [line('   ', 700)]])).toEqual([]);
});

test('keeps a short numbered heading that opens each page', () => {
  const bodies = [
    'Members meet in May.',
    'Votes need a quorum.',
    'Terms last two years.'
  ];
  const pages = bodies.map((body, index) => [
    line(`Section ${String(index + 1)}`, 760, { width: 60, fontSize: 14 }),
    ...runningText([body], 700)
  ]);
  expect(paragraphsFromPages(pages)).toEqual([
    'Section 1',
    'Members meet in May.',
    'Section 2',
    'Votes need a quorum.',
    'Section 3',
    'Terms last two years.'
  ]);
});

test('drops only whole page-number lines, not words made of numeral letters', () => {
  const pages = [
    [
      line('I', 760, { width: 5, fontSize: 14 }),
      ...runningText(['Call me', 'by my name.'], 700),
      line('iv', 40, { x: 300, width: 10 })
    ],
    [
      ...runningText(['The war was long and'], 700),
      line('civil', 688, { width: 20 })
    ],
    [
      line('Page XII', 760, { x: 300, width: 40 }),
      ...runningText(['conflict ended.'], 700),
      line('12', 40, { x: 300, width: 10 })
    ],
    [
      ...runningText(['Peace came.'], 700),
      line('page 3 of 10', 40, { x: 300, width: 50 })
    ]
  ];
  expect(paragraphsFromPages(pages)).toEqual([
    'I',
    'Call me by my name.',
    'The war was long and civil conflict ended.',
    'Peace came.'
  ]);
});
