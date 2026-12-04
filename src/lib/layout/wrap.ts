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

const headWidths = (tokens: Tokens, { start, end }: Span): number[] => {
  const widths = [0];
  for (let index = start; index < end; index += 1) {
    const space = index > start && tokens[index - 1]!.spaceAfter ? 1 : 0;
    widths.push(widths.at(-1)! + space + tokens[index]!.text.length);
  }
  return widths;
};

export const wrapSpan = (
  tokens: Tokens,
  roles: readonly Role[],
  span: Span,
  maxChars: number,
  continuation: Depth = deeper(span.depth)
): Span[] => {
  const { start, end } = span;
  const widths = headWidths(tokens, span);
  if (widths.at(-1)! <= maxChars) return [span];

  let firstSpace: number | undefined;
  let fittingSpace: number | undefined;
  let fittingPhrase: number | undefined;
  let fittingClause: number | undefined;
  for (let cut = start + 1; cut < end; cut += 1) {
    const before = tokens[cut - 1]!;
    const closes =
      closingPunctuation.has(tokens[cut]!.text) &&
      !isOpeningPunctuation(tokens, cut) &&
      (cut === end - 1 || tokens[cut]!.spaceAfter);
    if (!before.spaceAfter || closes) continue;
    firstSpace ??= cut;
    const width = widths[cut - start]!;
    if (width > maxChars) break;
    fittingSpace = cut;
    const afterSeparator = clauseSeparators.has(before.text);
    if (afterSeparator && width * 2 >= maxChars) fittingClause = cut;
    if (
      afterSeparator ||
      phraseRoles.has(roles[cut]!) ||
      (startsVerbGroup(tokens, cut) && !bindsForward.has(roles[cut - 1]!))
    )
      fittingPhrase = cut;
  }
  const cut = fittingClause ?? fittingPhrase ?? fittingSpace ?? firstSpace;
  if (cut === undefined) return [span];
  return [
    { depth: span.depth, start, end: cut },
    ...wrapSpan(
      tokens,
      roles,
      { depth: continuation, start: cut, end },
      maxChars,
      continuation
    )
  ];
};
