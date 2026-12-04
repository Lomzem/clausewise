import {
  isDash,
  isOpeningPunctuation,
  relativePronouns,
  startsClause,
  startsVerbGroup,
  type Tokens
} from './grammar.ts';
import {
  appositiveDeterminers,
  articles,
  conjunctions,
  contentNouns,
  nominativePronouns,
  relativeAntecedentPronouns,
  sentenceEnders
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
  | 'coordinator'
  | 'interjection'
  | 'introducer'
  | 'preposition';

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
  ...phrases('coordinator', 'and, but, or, nor, yet, so'),
  ...phrases(
    'interjection',
    'however, therefore, moreover, nevertheless, nonetheless, consequently, ' +
      'furthermore, thus, hence, indeed, of course, in fact, after all, ' +
      'by the way, that is, in other words, on the other hand, in short, ' +
      'at least, as a result, i think, i believe, i suppose, i take it, ' +
      'i fear, i hope, you know, you see, it seems, perhaps, unfortunately, ' +
      'fortunately, naturally, apparently, surely'
  ),
  ...phrases('preposition', 'because of'),
  ...phrases(
    'introducer',
    'such as, for example, for instance, including, e.g., i.e., namely'
  )
];

const listItemStarts: ReadonlySet<Role> = new Set([
  'determiner',
  'adjective',
  'noun',
  'number',
  'conjunction'
]);

const listJoiners: ReadonlySet<string> = new Set(['and', 'or']);

const interjectionEnds: ReadonlySet<string> = new Set([
  ',',
  ';',
  '.',
  '!',
  '?',
  ')'
]);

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

const clauseOpenings: ReadonlySet<Opening> = new Set([
  'subordinate',
  'subordinateBeforeClause',
  'relative'
]);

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
  let coordinatorLine: number | undefined;
  let closedAtComma:
    | { readonly frame: Frame; readonly comma: number }
    | undefined;

  const top = (): Frame => stack[stack.length - 1]!;

  const lineStart = (at: number): number => {
    let start = at;
    while (start > 0 && isOpeningPunctuation(tokens, start - 1)) start -= 1;
    return start;
  };

  const onlyConjunctionsBetween = (from: number, to: number): boolean => {
    for (let index = from; index < to; index += 1) {
      if (!conjunctions.has(tokens[index]!.lower)) return false;
    }
    return true;
  };

  const startLine = (at: number, depth: Depth): void => {
    const start = lineStart(at);
    const joinsCoordinator =
      coordinatorLine !== undefined &&
      onlyConjunctionsBetween(coordinatorLine, start);
    if (joinsCoordinator) starts.set(coordinatorLine!, depth);
    else if (start > 0) starts.set(start, depth);
    coordinatorLine = undefined;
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
    const opensSentence =
      lineStart(at) === 0 ||
      (!frameBehavior[kind].bracket &&
        onlyConjunctionsBetween(0, lineStart(at)));
    const nested = opensSentence ? top().depth : depth;
    stack.push({ kind, depth: nested, openedAt: at, lastVerb: undefined });
    if (opensSentence) resume = false;
    else startLine(at, nested);
  };

  const closeAtComma = (comma: number): boolean => {
    let closed: Frame | undefined;
    while (stack.length > 1 && frameBehavior[top().kind].closesOnComma) {
      closed = stack.pop()!;
      if (tokens[closed.openedAt - 1]?.text === ',') break;
    }
    closedAtComma = closed && { frame: closed, comma };
    return closed !== undefined;
  };

  const siblingSubordinate = (at: number): Frame | undefined => {
    if (!closedAtComma) return undefined;
    const { frame, comma } = closedAtComma;
    return (frame.kind === 'fronted' || frame.kind === 'subordinate') &&
      onlyConjunctionsBetween(comma + 1, at)
      ? frame
      : undefined;
  };

  const opensNestedPhrase = (comma: number): boolean => {
    const before = tokens[comma - 1];
    const after = tokens[comma + 1];
    if (!before || !after) return false;
    const afterNoun = before.role === 'noun' || before.role === 'pronoun';
    if (
      afterNoun &&
      relativePronouns.has(after.lower) &&
      after.lower !== 'that'
    )
      return true;
    if (appositiveFollows(comma)) return true;
    return markersAt(comma + 1).some(
      (marker) =>
        marker.opening === 'interjection' &&
        tokens[comma + 1 + marker.phrase.length]?.text === ','
    );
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
    const sibling = siblingSubordinate(at);
    const isFronted = sibling ? sibling.kind === 'fronted' : fronted(at);
    if (isFronted && tokens[at + 1]?.role === 'verb') return false;
    for (let index = at; index < at + length; index += 1)
      roles[index] = 'conjunction';
    if (sibling) push(sibling.kind, at, sibling.depth);
    else if (isFronted) push('fronted', at, top().depth);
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
      if (!startsClause(tokens, at + 1) && !opensClause(at + 1)) return false;
      startLine(at, top().depth);
      coordinatorLine = lineStart(at);
      clauseStart = at;
      top().lastVerb = undefined;
      return true;
    },
    interjection: (at, length) => {
      if (tokens[at - 1]?.text !== ',') return false;
      const after = tokens[at + length];
      if (after !== undefined && !interjectionEnds.has(after.text))
        return false;
      push('parenthetical', at, deeper(top().depth));
      return true;
    },
    preposition: (at) => {
      roles[at] = 'preposition';
      return true;
    },
    introducer: (at) => {
      if (tokens[at - 1]?.text !== ',') return false;
      push('parenthetical', at, deeper(top().depth));
      return true;
    }
  };

  const opensClause = (at: number): boolean => {
    const opening = markersAt(at).find(
      (marker) =>
        marker.opening === 'preposition' ||
        (clauseOpenings.has(marker.opening) &&
          (marker.opening !== 'subordinateBeforeClause' ||
            startsClause(tokens, at + marker.phrase.length)))
    )?.opening;
    return opening !== undefined && opening !== 'preposition';
  };

  const markersAt = (at: number): readonly Marker[] =>
    (markersByFirstWord.get(tokens[at]?.lower ?? '') ?? []).filter((marker) =>
      marker.phrase.every((word, offset) => tokens[at + offset]?.lower === word)
    );

  const phraseEnd = (from: number): number => {
    let at = from;
    while (tokens[at] && tokens[at]!.kind !== 'punctuation') at += 1;
    return at;
  };

  const hasVerb = (from: number, to: number): boolean =>
    tokens.slice(from, to).some((token) => token.role === 'verb');

  const phraseStart = (to: number): number => {
    let at = to;
    while (at > 0 && tokens[at - 1]!.kind !== 'punctuation') at -= 1;
    return at;
  };

  const nextListComma = (comma: number): number | boolean => {
    const start = comma + 1;
    if (
      listJoiners.has(tokens[start]?.lower ?? '') &&
      hasVerb(phraseStart(comma), comma)
    )
      return false;
    if (!listItemStarts.has(tokens[start]?.role ?? 'punctuation')) return false;
    const end = phraseEnd(start);
    if (hasVerb(start, end)) return false;
    if (tokens.slice(start, end).some((token) => listJoiners.has(token.lower)))
      return true;
    return tokens[end]?.text === ',' ? end : false;
  };

  const listCommas = new Map<number, boolean>();

  const listItemFollows = (comma: number): boolean => {
    const chain: number[] = [];
    let step: number | boolean = comma;
    while (typeof step === 'number') {
      const known = listCommas.get(step);
      if (known !== undefined) {
        step = known;
        break;
      }
      chain.push(step);
      step = nextListComma(step);
    }
    for (const visited of chain) listCommas.set(visited, step);
    return step;
  };

  const appositiveFollows = (comma: number): boolean => {
    const start = comma + 1;
    if (tokens[comma - 1]?.role !== 'noun') return false;
    const first = tokens[start];
    const properName =
      first?.role === 'noun' && /^\p{Lu}.*[^.]$/u.test(first.text);
    if (!first || (!appositiveDeterminers.has(first.lower) && !properName))
      return false;
    const end = phraseEnd(start);
    if (hasVerb(start, end)) return false;
    const closing = tokens[end];
    if (closing === undefined || sentenceEnders.has(closing.text)) return true;
    if (closing.text !== ',') return false;
    const next = tokens[end + 1];
    if (!next || next.lower === 'and' || next.lower === 'or') return false;
    return next.role === 'preposition' || hasVerb(end + 1, phraseEnd(end + 1));
  };

  const verbBeforeList = (comma: number): boolean => {
    let at = comma;
    for (;;) {
      const start = phraseStart(at);
      if (hasVerb(start, at)) return true;
      if (tokens[start - 1]?.text !== ',') return false;
      at = start - 1;
    }
  };

  const appositiveBeforePredicate = (comma: number): boolean => {
    const end = phraseEnd(comma + 1);
    return (
      tokens[end]?.text === ',' &&
      hasVerb(end + 1, phraseEnd(end + 1)) &&
      appositiveFollows(comma) &&
      !verbBeforeList(comma)
    );
  };

  const handlePunctuation = (at: number): void => {
    const text = tokens[at]!.text;
    if (text === ',') {
      if (listItemFollows(at) && !appositiveBeforePredicate(at)) return;
      if (!opensNestedPhrase(at) && closeAtComma(at)) resume = true;
      else if (
        top().lastVerb !== undefined &&
        tokens[at + 1]?.kind !== 'punctuation' &&
        startsClause(tokens, at + 1)
      )
        startLine(at + 1, top().depth);
      else if (appositiveFollows(at))
        push('parenthetical', at + 1, deeper(top().depth));
    } else if (text === ';') {
      popWhile((frame) => !frameBehavior[frame.kind].bracket);
      top().lastVerb = undefined;
      resume = true;
      clauseStart = at + 1;
    } else if (text === ')' || text === ']') {
      if (stack.some((frame) => frame.kind === 'paren')) {
        while (stack.pop()!.kind !== 'paren');
        resume = true;
      }
    } else if (isDash(tokens, at)) {
      const bracket = stack.findLast(
        (frame) => frameBehavior[frame.kind].bracket
      );
      if (bracket?.kind === 'dash') {
        while (stack.pop()!.kind !== 'dash');
        resume = true;
      } else {
        push('dash', at, deeper(top().depth));
      }
    } else if (text === '(' || text === '[') {
      push('paren', at, deeper(top().depth));
    }
  };

  for (let at = 0; at < tokens.length; at += 1) {
    const token = tokens[at]!;
    if (token.kind === 'punctuation') {
      handlePunctuation(at);
      continue;
    }
    const opened = articles.has(tokens[at - 1]?.lower ?? '')
      ? undefined
      : markersAt(at).find((marker) =>
          openings[marker.opening](at, marker.phrase.length)
        );
    if (opened) {
      at += opened.phrase.length - 1;
      continue;
    }
    if (startsVerbGroup(tokens, at) && !token.gerund) closeOnVerb(at);
    if (resume) startLine(at, top().depth);
    if (roles[at] === 'verb' && !token.gerund && tokens[at - 1]?.lower !== 'to')
      top().lastVerb = at;
  }

  const lines = [...starts]
    .sort(([left], [right]) => left - right)
    .map(([start, depth]) => ({ start, depth }));
  return { lines, roles };
};
