import { SENTENCE_END } from './text';
export interface PdfTextItem {
  readonly str: string;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly fontSize: number;
  readonly hasEOL: boolean;
}

interface Line {
  text: string;
  readonly x: number;
  readonly y: number;
  readonly fontSize: number;
  end: number;
}

const SAME_LINE = 0.5;
const WORD_GAP = 0.15;
const PARAGRAPH_GAP = 1.3;
const INDENT = 0.8;
const SHORT_LINE = 4;
const FALLBACK_LEADING = 1.2;
const PAGE_NUMBER = /^\(?(page\s+)?([a-z]+|\d+)(\s+of\s+\d+)?\)?$/i;
const ROMAN_NUMERAL =
  /^(?=[mdclxvi])m{0,3}(cm|cd|d?c{0,3})(xc|xl|l?x{0,3})(ix|iv|v?i{0,3})$/;
const ROMAN_PAGE_MAX = 6;
const TITLE_WORDS = 2;
const EDGE_LINES = 3;
const REPEATING_MIN_PAGES = 3;

const linesOf = (items: readonly PdfTextItem[]): Line[] => {
  const lines: Line[] = [];
  let line: Line | undefined;
  let lineEnded = false;
  for (const item of items) {
    const sameLine =
      line !== undefined &&
      !lineEnded &&
      Math.abs(item.y - line.y) <= line.fontSize * SAME_LINE;
    if (line !== undefined && sameLine) {
      const gap = item.x - line.end;
      const needsSpace =
        gap > line.fontSize * WORD_GAP &&
        !/\s$/.test(line.text) &&
        !/^\s/.test(item.str);
      line.text += (needsSpace ? ' ' : '') + item.str;
      line.end = Math.max(line.end, item.x + item.width);
    } else if (item.str.trim() !== '') {
      line = {
        text: item.str,
        x: item.x,
        y: item.y,
        fontSize: item.fontSize,
        end: item.x + item.width
      };
      lines.push(line);
    }
    lineEnded = item.hasEOL;
  }
  return lines
    .map((each) => ({ ...each, text: each.text.replace(/\s+/g, ' ').trim() }))
    .filter((each) => each.text !== '');
};

const median = (values: readonly number[]) => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
};

const isPageNumber = (text: string) => {
  const [, page, number = ''] = PAGE_NUMBER.exec(text) ?? [];
  if (/^\d+$/.test(number)) return true;
  const numeral = page === undefined ? number : number.toLowerCase();
  return numeral.length <= ROMAN_PAGE_MAX && ROMAN_NUMERAL.test(numeral);
};

const marginKey = (text: string) => {
  const lower = text.toLowerCase();
  const words = lower.replace(/\d+/g, ' ').match(/\p{L}+/gu) ?? [];
  const withoutPageNumbers =
    words.length >= TITLE_WORDS ? lower.replace(/\d+/g, ' # ') : lower;
  return withoutPageNumbers.replace(/\s+/g, ' ').trim();
};

const withoutMargins = (pages: readonly Line[][]): Line[][] => {
  const counts = new Map<string, number>();
  for (const lines of pages) {
    const edges = new Set(
      [...lines.slice(0, EDGE_LINES), ...lines.slice(-EDGE_LINES)].map((line) =>
        marginKey(line.text)
      )
    );
    for (const key of edges) counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const threshold = Math.max(REPEATING_MIN_PAGES, pages.length / 2);
  const isMargin = (line: Line | undefined) =>
    line !== undefined &&
    (isPageNumber(line.text) ||
      (counts.get(marginKey(line.text)) ?? 0) >= threshold);
  return pages.map((lines) => {
    const body = [...lines];
    while (isMargin(body[0])) body.shift();
    while (isMargin(body.at(-1))) body.pop();
    return body;
  });
};

const joinLines = (paragraph: string, next: string) => {
  if (!/\p{L}-$/u.test(paragraph)) return `${paragraph} ${next}`;
  return /^\p{Ll}/u.test(next)
    ? paragraph.slice(0, -1) + next
    : paragraph + next;
};

const sizeKey = (line: Line) => Math.round(line.fontSize);

const lineGapsBySize = (lines: readonly Line[]) => {
  const gaps = new Map<number, number[]>();
  lines.slice(1).forEach((line, index) => {
    const previous = lines[index];
    const gap = previous === undefined ? 0 : previous.y - line.y;
    if (previous === undefined || gap <= 0) return;
    if (sizeKey(previous) !== sizeKey(line)) return;
    gaps.set(sizeKey(line), [...(gaps.get(sizeKey(line)) ?? []), gap]);
  });
  return (line: Line) =>
    median(gaps.get(sizeKey(line)) ?? []) ?? line.fontSize * FALLBACK_LEADING;
};

const startsParagraph = (
  line: Line,
  previous: Line,
  next: Line | undefined,
  lineGap: (line: Line) => number,
  rightEdge: number
) => {
  const gap = previous.y - line.y;
  if (gap > lineGap(line) * PARAGRAPH_GAP) return true;
  if (gap <= 0) return SENTENCE_END.test(previous.text);
  const indent = line.fontSize * INDENT;
  const hangingIndent = next !== undefined && next.x >= line.x - indent;
  if (line.x > previous.x + indent && !hangingIndent) return true;
  return (
    previous.end < rightEdge - previous.fontSize * SHORT_LINE &&
    SENTENCE_END.test(previous.text)
  );
};

export const paragraphsFromPages = (
  pages: readonly (readonly PdfTextItem[])[]
): string[] => {
  const paragraphs: string[] = [];
  const append = (text: string, continues: boolean) => {
    const last = paragraphs.at(-1);
    if (continues && last !== undefined) {
      paragraphs[paragraphs.length - 1] = joinLines(last, text);
    } else {
      paragraphs.push(text);
    }
  };
  for (const lines of withoutMargins(pages.map(linesOf))) {
    const lineGap = lineGapsBySize(lines);
    const rightEdge = Math.max(...lines.map((line) => line.end));
    lines.forEach((line, index) => {
      const previous = lines[index - 1];
      const continues =
        previous === undefined
          ? !SENTENCE_END.test(paragraphs.at(-1) ?? '.')
          : !startsParagraph(
              line,
              previous,
              lines[index + 1],
              lineGap,
              rightEdge
            );
      append(line.text, continues);
    });
  }
  return paragraphs;
};
