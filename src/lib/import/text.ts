const TITLE_LIMIT = 80;
const BLANK_LINE = /\n[^\S\n]*\n/;

export const paragraphsFromText = (text: string): string[] => {
  const lines = text.replace(/\r\n?/g, '\n').trim();
  return lines
    .split(BLANK_LINE.test(lines) ? BLANK_LINE : '\n')
    .map((block) => block.replace(/\s+/g, ' ').trim())
    .filter((paragraph) => paragraph !== '');
};

export const titleFromParagraph = (paragraph: string): string =>
  paragraph.length <= TITLE_LIMIT
    ? paragraph
    : `${paragraph.slice(0, TITLE_LIMIT - 1).trimEnd()}…`;
