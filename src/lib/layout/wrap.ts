import {
  isOpeningPunctuation,
  startsVerbGroup,
  type Tokens
} from './grammar.ts';
import { closingPunctuation } from './lexicon.ts';
import { deeper, type Depth, type Role } from './types.ts';

export type Span = {
  readonly depth: Depth;
  readonly start: number;
  readonly end: number;
};

const phraseRoles: ReadonlySet<Role> = new Set(['preposition', 'conjunction']);
const bindsForward: ReadonlySet<Role> = new Set([
  'preposition',
  'conjunction',
  'determiner'
]);
const clauseSeparators: ReadonlySet<string> = new Set([',', ';', ':']);

const prefixWidths = (tokens: Tokens, { start, end }: Span): number[] => {
  const widths = [0];
  for (let index = start; index < end; index += 1) {
    const space = index > start && tokens[index - 1]!.spaceAfter ? 1 : 0;
    widths.push(widths.at(-1)! + space + tokens[index]!.text.length);
  }
  return widths;
};

const prefixWords = (tokens: Tokens, { start, end }: Span): number[] => {
  const words = [0];
  for (let index = start; index < end; index += 1)
    words.push(words.at(-1)! + (tokens[index]!.kind === 'punctuation' ? 0 : 1));
  return words;
};

export const wrapSpan = (
  tokens: Tokens,
  roles: readonly Role[],
  span: Span,
  widthAt: (depth: Depth) => number
): Span[] => {
  const { start, end } = span;
  const widths = prefixWidths(tokens, span);
  const widthFrom = (head: number, cut: number): number =>
    widths[cut - start]! -
    widths[head - start]! -
    (head > start && tokens[head - 1]!.spaceAfter ? 1 : 0);
  const words = prefixWords(tokens, span);
  const headHasTwoWords = (head: number, cut: number): boolean =>
    words[cut - start]! - words[head - start]! >= 2;
  const continuation = deeper(span.depth);
  const rows: Span[] = [];
  let head = start;
  const depthOf = (head: number): Depth =>
    head === start ? span.depth : continuation;
  while (widthFrom(head, end) > widthAt(depthOf(head))) {
    const maxChars = widthAt(depthOf(head));
    let firstSpace: number | undefined;
    let fittingSpace: number | undefined;
    let fittingPhrase: number | undefined;
    let fittingClause: number | undefined;
    for (let cut = head + 1; cut < end; cut += 1) {
      const before = tokens[cut - 1]!;
      const closes =
        closingPunctuation.has(tokens[cut]!.text) &&
        !isOpeningPunctuation(tokens, cut) &&
        (cut === end - 1 || tokens[cut]!.spaceAfter);
      if (!before.spaceAfter || closes) continue;
      firstSpace ??= cut;
      const width = widthFrom(head, cut);
      if (width > maxChars) break;
      fittingSpace = cut;
      const afterSeparator = clauseSeparators.has(before.text);
      if (afterSeparator && width * 2 >= maxChars) fittingClause = cut;
      if (width * 2 < maxChars && !headHasTwoWords(head, cut)) continue;
      if (
        afterSeparator ||
        phraseRoles.has(roles[cut]!) ||
        (startsVerbGroup(tokens, cut) && !bindsForward.has(roles[cut - 1]!))
      )
        fittingPhrase = cut;
    }
    const cut = fittingClause ?? fittingPhrase ?? fittingSpace ?? firstSpace;
    if (cut === undefined) break;
    rows.push({ depth: depthOf(head), start: head, end: cut });
    head = cut;
  }
  rows.push({
    depth: depthOf(head),
    start: head,
    end
  });
  return rows;
};
