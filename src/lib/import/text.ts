const TITLE_LIMIT = 80;

export const paragraphsFromText = (text: string): string[] =>
  text
    .replace(/\r\n?/g, '\n')
    .split(/\n[^\S\n]*\n/)
    .map((block) => block.replace(/\s+/g, ' ').trim())
    .filter((paragraph) => paragraph !== '');

export const titleFromParagraph = (paragraph: string): string =>
  paragraph.length <= TITLE_LIMIT
    ? paragraph
    : `${paragraph.slice(0, TITLE_LIMIT - 1).trimEnd()}…`;
