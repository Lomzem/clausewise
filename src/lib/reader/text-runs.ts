const limit = 1024;
const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

// WebKit measures a Range in time proportional to the length of its text node.
export const textRuns = (text: string): string[] => {
  if (text.length <= limit) return text === '' ? [] : [text];
  const runs: string[] = [];
  let start = 0;
  let afterSpace = 0;
  for (const { index, segment } of graphemes.segment(text)) {
    const end = index + segment.length;
    if (end - start > limit && index > start) {
      const cut = afterSpace > start ? afterSpace : index;
      runs.push(text.slice(start, cut));
      start = cut;
    }
    if (/^\s+$/u.test(segment)) afterSpace = end;
  }
  runs.push(text.slice(start));
  return runs;
};
