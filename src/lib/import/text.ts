const TITLE_LIMIT = 80;
const BLANK_LINE = /\n[^\S\n]*\n/;

export const SENTENCE_END = /[.!?:;"”’)\]]$/;

const joinWrappedLines = (text: string): string[] =>
  text.split('\n').reduce<string[]>((paragraphs, line) => {
    const last = paragraphs.at(-1);
    if (last === undefined || SENTENCE_END.test(last.trimEnd()))
      paragraphs.push(line);
    else paragraphs[paragraphs.length - 1] = `${last} ${line}`;
    return paragraphs;
  }, []);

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
