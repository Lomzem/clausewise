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
const clauseSeparators: ReadonlySet<string> = new Set([',', ';', ':']);

export const wrapSpan = (
  tokens: Tokens,
  roles: readonly Role[],
  span: Span,
  maxChars: number,
  continuation: Depth = deeper(span.depth)
): Span[] => {
  const { start, end } = span;
  const widthTo = (cut: number): number => {
    let width = 0;
    for (let index = start; index < cut; index += 1) {
      width += tokens[index]!.text.length;
      if (index < cut - 1 && tokens[index]!.spaceAfter) width += 1;
    }
    return width;
  };
  if (widthTo(end) <= maxChars) return [span];

  let firstSpace: number | undefined;
  let fittingSpace: number | undefined;
  let fittingPhrase: number | undefined;
  for (let cut = start + 1; cut < end; cut += 1) {
    const before = tokens[cut - 1]!;
    const closes =
      closingPunctuation.has(tokens[cut]!.text) &&
      !isOpeningPunctuation(tokens, cut) &&
      (cut === end - 1 || tokens[cut]!.spaceAfter);
    if (!before.spaceAfter || closes) continue;
    firstSpace ??= cut;
    if (widthTo(cut) > maxChars) break;
    fittingSpace = cut;
    if (
      phraseRoles.has(roles[cut]!) ||
      startsVerbGroup(tokens, cut) ||
      clauseSeparators.has(before.text)
    )
      fittingPhrase = cut;
  }
  const cut = fittingPhrase ?? fittingSpace ?? firstSpace;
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
