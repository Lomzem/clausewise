const limit = 1024;
const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

const lastWhitespaceEnd = (text: string, start: number) => {
  for (let at = start + limit - 1; at > start; at -= 1) {
    if (/\s/.test(text[at]!)) return at + 1;
  }
  return undefined;
};

const lastGraphemeEnd = (text: string, start: number) => {
  let end = start;
  for (const { index, segment } of graphemes.segment(
    text.slice(start, start + limit * 2)
  )) {
    if (index + segment.length > limit)
      return end === start ? start + index + segment.length : end;
    end = start + index + segment.length;
  }
  return end;
};

// WebKit measures a Range in time proportional to the length of its text node.
export const textRuns = (text: string): string[] => {
  const runs: string[] = [];
  let start = 0;
  while (text.length - start > limit) {
    const end = lastWhitespaceEnd(text, start) ?? lastGraphemeEnd(text, start);
    runs.push(text.slice(start, end));
    start = end;
  }
  if (start < text.length) runs.push(text.slice(start));
  return runs;
};
