import {
  isOpeningPunctuation,
  startsClause,
  startsVerbGroup,
  type Tokens
} from './grammar.ts';
import {
  articles,
  conjunctions,
  contentNouns,
  nominativePronouns,
  relativeAntecedentPronouns
} from './lexicon.ts';
import { deeper, type Depth, type Role } from './types.ts';

type FrameKind =
  | 'base'
  | 'fronted'
  | 'subordinate'
  | 'relative'
  | 'parenthetical'
  | 'paren'
  | 'dash';

const frameBehavior: Record<
  FrameKind,
  {
    readonly closesOnComma: boolean;
    readonly closesOnVerb: boolean;
    readonly bracket: boolean;
  }
> = {
  base: { closesOnComma: false, closesOnVerb: false, bracket: true },
  fronted: { closesOnComma: true, closesOnVerb: false, bracket: false },
  subordinate: { closesOnComma: true, closesOnVerb: true, bracket: false },
  relative: { closesOnComma: true, closesOnVerb: true, bracket: false },
  parenthetical: { closesOnComma: true, closesOnVerb: false, bracket: false },
  paren: { closesOnComma: false, closesOnVerb: false, bracket: true },
  dash: { closesOnComma: false, closesOnVerb: false, bracket: true }
};

type Frame = {
  readonly kind: FrameKind;
  readonly depth: Depth;
  readonly openedAt: number;
  lastVerb: number | undefined;
};

type Opening =
  | 'subordinate'
  | 'subordinateBeforeClause'
  | 'relative'
  | 'relativeThat'
  | 'coordinator';

type Marker = { readonly phrase: readonly string[]; readonly opening: Opening };

const phrases = (opening: Opening, list: string): Marker[] =>
  list.split(',').map((phrase) => ({
    phrase: phrase.trim().split(' '),
    opening
  }));

const markers: readonly Marker[] = [
  ...phrases(
    'subordinate',
    'although, because, when, if, while, unless, whereas, so that, even though'
  ),
  ...phrases('subordinateBeforeClause', 'since, after, before, until'),
  ...phrases('relative', 'who, whom, whose, which'),
  ...phrases('relativeThat', 'that'),
  ...phrases('coordinator', 'and, but, or, nor, yet, so')
];

type ThatReading = 'relative' | 'complementizer' | 'determiner' | 'pronoun';

const thatRoles: Record<ThatReading, Role> = {
  relative: 'pronoun',
  complementizer: 'conjunction',
  determiner: 'determiner',
  pronoun: 'pronoun'
};

const readThat = (tokens: Tokens, at: number): ThatReading => {
  const previous = tokens[at - 1];
  const next = tokens[at + 1];
  if (!next || next.kind === 'punctuation') return 'pronoun';
  const clauseFollows = startsClause(tokens, at + 1);
  const antecedent =
    previous !== undefined &&
    (previous.role === 'noun' ||
      relativeAntecedentPronouns.has(previous.lower)) &&
    !contentNouns.has(previous.lower);
  if (
    antecedent &&
    (clauseFollows ||
      next.role === 'verb' ||
      next.role === 'adverb' ||
      next.role === 'negation')
  )
    return 'relative';
  if (
    clauseFollows ||
    next.role === 'determiner' ||
    nominativePronouns.has(next.lower)
  )
    return 'complementizer';
  if (
    next.role === 'verb' ||
    next.role === 'adverb' ||
    next.role === 'negation'
  )
    return 'pronoun';
  return 'determiner';
};

const markersByFirstWord = new Map<string, readonly Marker[]>();
for (const marker of [...markers].sort(
  (left, right) => right.phrase.length - left.phrase.length
)) {
  const first = marker.phrase[0]!;
  markersByFirstWord.set(first, [
    ...(markersByFirstWord.get(first) ?? []),
    marker
  ]);
}

export type ClauseLine = { readonly start: number; readonly depth: Depth };

export type SentenceAnalysis = {
  readonly lines: readonly ClauseLine[];
  readonly roles: readonly Role[];
};

export const analyzeSentence = (tokens: Tokens): SentenceAnalysis => {
  const roles = tokens.map((token) => token.role);
  const stack: Frame[] = [
    { kind: 'base', depth: 0, openedAt: 0, lastVerb: undefined }
  ];
  const starts = new Map<number, Depth>([[0, 0]]);
  let clauseStart = 0;
  let resume = false;

  const top = (): Frame => stack[stack.length - 1]!;

  const lineStart = (at: number): number => {
    let start = at;
    while (start > 0 && isOpeningPunctuation(tokens, start - 1)) start -= 1;
    return start;
  };

  const startLine = (at: number, depth: Depth): void => {
    const start = lineStart(at);
    if (start > 0) starts.set(start, depth);
    resume = false;
  };

  const firstWordInBracket = (at: number): boolean => {
    const frame = top();
    if (!frameBehavior[frame.kind].bracket || frame.kind === 'base')
      return false;
    for (let index = frame.openedAt + 1; index < at; index += 1) {
      if (tokens[index]!.kind !== 'punctuation') return false;
    }
    return true;
  };

  const push = (kind: FrameKind, at: number, depth: Depth): void => {
    if (firstWordInBracket(at)) {
      stack.push({
        kind,
        depth: top().depth,
        openedAt: at,
        lastVerb: undefined
      });
      resume = false;
      return;
    }
    const nested = lineStart(at) === 0 ? top().depth : depth;
    stack.push({ kind, depth: nested, openedAt: at, lastVerb: undefined });
    startLine(at, nested);
  };

  const popWhile = (closes: (frame: Frame) => boolean): boolean => {
    let popped = false;
    while (stack.length > 1 && closes(top())) {
      stack.pop();
      popped = true;
    }
    return popped;
  };

  const fronted = (at: number): boolean => {
    for (let index = clauseStart; index < at; index += 1) {
      const token = tokens[index]!;
      if (token.kind !== 'punctuation' && !conjunctions.has(token.lower))
        return false;
    }
    return true;
  };

  const embeddedSubjectBetween = (from: number, to: number): boolean => {
    for (let index = from + 1; index < to; index += 1) {
      const token = tokens[index]!;
      if (nominativePronouns.has(token.lower) || conjunctions.has(token.lower))
        return true;
    }
    return false;
  };

  const closeOnVerb = (at: number): void => {
    let closed = false;
    while (
      frameBehavior[top().kind].closesOnVerb &&
      top().lastVerb !== undefined &&
      !embeddedSubjectBetween(top().lastVerb!, at)
    ) {
      stack.pop();
      closed = true;
    }
    if (closed) startLine(at, top().depth);
  };

  const openSubordinate = (at: number, length: number): boolean => {
    const isFronted = fronted(at);
    if (isFronted && tokens[at + 1]?.role === 'verb') return false;
    for (let index = at; index < at + length; index += 1)
      roles[index] = 'conjunction';
    if (isFronted) push('fronted', at, top().depth);
    else push('subordinate', at, deeper(top().depth));
    return true;
  };

  const relativeStart = (at: number): number | undefined => {
    const previous = tokens[at - 1];
    if (!previous || fronted(at)) return undefined;
    if (
      previous.text === ',' ||
      previous.role === 'noun' ||
      previous.role === 'pronoun'
    )
      return at;
    const beforePreposition = tokens[at - 2];
    if (
      previous.role === 'preposition' &&
      beforePreposition !== undefined &&
      (beforePreposition.text === ',' ||
        beforePreposition.role === 'noun' ||
        beforePreposition.role === 'pronoun')
    )
      return at - 1;
    return undefined;
  };

  const openRelative = (at: number, start: number | undefined): boolean => {
    if (start === undefined) return false;
    roles[at] = 'pronoun';
    push('relative', start, deeper(top().depth));
    return true;
  };

  const openings: Record<Opening, (at: number, length: number) => boolean> = {
    subordinate: openSubordinate,
    subordinateBeforeClause: (at, length) =>
      startsClause(tokens, at + length) && openSubordinate(at, length),
    relative: (at) => openRelative(at, relativeStart(at)),
    relativeThat: (at) => {
      const reading = readThat(tokens, at);
      roles[at] = thatRoles[reading];
      return reading === 'relative' && openRelative(at, at);
    },
    coordinator: (at) => {
      let before = at - 1;
      while (isOpeningPunctuation(tokens, before)) before -= 1;
      const separator = tokens[before]?.text;
      if (separator !== ',' && separator !== ';') return false;
      const nextMarker = matchMarker(at + 1)?.opening;
      if (
        !startsClause(tokens, at + 1) &&
        nextMarker !== 'subordinate' &&
        nextMarker !== 'subordinateBeforeClause' &&
        nextMarker !== 'relative'
      )
        return false;
      startLine(at, top().depth);
      top().lastVerb = undefined;
      return true;
    }
  };

  const matchMarker = (at: number): Marker | undefined =>
    markersByFirstWord
      .get(tokens[at]!.lower)
      ?.find((marker) =>
        marker.phrase.every(
          (word, offset) => tokens[at + offset]?.lower === word
        )
      );

  const handlePunctuation = (at: number): void => {
    const text = tokens[at]!.text;
    if (text === ',') {
      if (popWhile((frame) => frameBehavior[frame.kind].closesOnComma))
        resume = true;
      else if (
        top().lastVerb !== undefined &&
        tokens[at + 1]?.kind !== 'punctuation' &&
        startsClause(tokens, at + 1)
      )
        startLine(at + 1, top().depth);
    } else if (text === ';') {
      popWhile((frame) => !frameBehavior[frame.kind].bracket);
      top().lastVerb = undefined;
      resume = true;
      clauseStart = at + 1;
    }
  };

  for (let at = 0; at < tokens.length; at += 1) {
    const token = tokens[at]!;
    if (token.kind === 'punctuation') {
      handlePunctuation(at);
      continue;
    }
    const marker = articles.has(tokens[at - 1]?.lower ?? '')
      ? undefined
      : matchMarker(at);
    if (marker && openings[marker.opening](at, marker.phrase.length)) {
      at += marker.phrase.length - 1;
      continue;
    }
    if (startsVerbGroup(tokens, at) && !token.gerund) closeOnVerb(at);
    if (resume) startLine(at, top().depth);
    if (roles[at] === 'verb') top().lastVerb = at;
  }

  const lines = [...starts]
    .sort(([left], [right]) => left - right)
    .map(([start, depth]) => ({ start, depth }));
  return { lines, roles };
};
