export interface Block {
  readonly text: string;
  readonly heading: boolean;
}

const HEADINGS = new Set(['h1', 'h2', 'h3', 'h4', 'h5', 'h6']);
const BLOCKS = new Set([
  ...HEADINGS,
  'address',
  'article',
  'aside',
  'blockquote',
  'body',
  'caption',
  'dd',
  'div',
  'dl',
  'dt',
  'figcaption',
  'figure',
  'footer',
  'header',
  'hr',
  'li',
  'main',
  'nav',
  'ol',
  'p',
  'pre',
  'section',
  'table',
  'td',
  'th',
  'tr',
  'ul'
]);
const SKIPPED = new Set([
  'head',
  'math',
  'noscript',
  'script',
  'style',
  'svg',
  'template'
]);

export const blocksOf = (root: Element): Block[] => {
  const blocks: Block[] = [];
  let run = '';
  let runInHeading = false;

  const flush = () => {
    const text = run.replace(/\s+/g, ' ').trim();
    if (text !== '') blocks.push({ text, heading: runInHeading });
    run = '';
  };

  const visit = (node: Node, inHeading: boolean) => {
    if (
      node.nodeType === Node.TEXT_NODE ||
      node.nodeType === Node.CDATA_SECTION_NODE
    ) {
      run += node.nodeValue ?? '';
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const tag = (node as Element).localName.toLowerCase();
    if (SKIPPED.has(tag)) return;
    if (tag === 'br') {
      run += ' ';
      return;
    }
    const isBlock = BLOCKS.has(tag);
    const childHeading = inHeading || HEADINGS.has(tag);
    if (isBlock) flush();
    runInHeading = childHeading;
    for (const child of node.childNodes) visit(child, childHeading);
    if (isBlock) flush();
    runInHeading = inHeading;
  };

  visit(root, false);
  flush();
  return blocks;
};
