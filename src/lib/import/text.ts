const TITLE_LIMIT = 80;
const BLANK_LINE = /\n[^\S\n]*\n/;

export const SENTENCE_END = /[.!?:;"”’)\]]$/;

const MIN_WRAP_WIDTH = 40;
const WRAPPED_SHARE = 0.6;

const joinWrappedLines = (text: string): string[] => {
  const lines = text.split('\n').map((line) => line.trimEnd());
  const width = lines.reduce(
    (widest, line) => Math.max(widest, line.length),
    0
  );
  const wraps = (line: string) =>
    width >= MIN_WRAP_WIDTH &&
    line.length >= width * WRAPPED_SHARE &&
    !SENTENCE_END.test(line);
  const paragraphs: string[] = [];
  let group: string[] = [];
  for (const line of lines) {
    group.push(line);
    if (wraps(line)) continue;
    paragraphs.push(group.join(' '));
    group = [];
  }
  if (group.length > 0) paragraphs.push(group.join(' '));
  return paragraphs;
};

export const paragraphsFromText = (text: string): string[] => {
  const lines = text.replace(/\r\n?/g, '\n').trim();
  return (
    BLANK_LINE.test(lines) ? lines.split(BLANK_LINE) : joinWrappedLines(lines)
  )
    .map((block) => block.replace(/\s+/g, ' ').trim())
    .filter((paragraph) => paragraph !== '');
};

export const titleFromParagraph = (paragraph: string): string =>
  paragraph.length <= TITLE_LIMIT
    ? paragraph
    : `${paragraph.slice(0, TITLE_LIMIT - 1).trimEnd()}…`;
