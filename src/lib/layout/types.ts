export const roles = [
  'noun',
  'verb',
  'adjective',
  'adverb',
  'pronoun',
  'determiner',
  'preposition',
  'conjunction',
  'negation',
  'number',
  'punctuation',
  'other'
] as const;

export type Role = (typeof roles)[number];

export const cues = [
  'connector',
  'negation',
  'name',
  'acronym',
  'number',
  'quote',
  'aside',
  'punctuation'
] as const;

export type Cue = (typeof cues)[number];

export type Depth = 0 | 1 | 2 | 3;

export const maxDepth: Depth = 3;

export type Token = {
  readonly text: string;
  readonly role: Role;
  readonly cue?: Cue;
  readonly spaceAfter: boolean;
};

export type Line = {
  readonly depth: Depth;
  readonly startsSentence: boolean;
  readonly continues: boolean;
  readonly tokens: readonly Token[];
};

export type LayoutOptions = {
  readonly maxChars: number;
  readonly indentWidth?: number;
};

export const defaultIndentWidth = 2;

export const minLineChars = 12;

export const lineWidth = (
  { maxChars, indentWidth = defaultIndentWidth }: LayoutOptions,
  depth: Depth
): number =>
  Math.max(maxChars - depth * indentWidth, Math.min(minLineChars, maxChars));

export const deeper = (depth: Depth): Depth =>
  depth >= maxDepth ? maxDepth : ((depth + 1) as Depth);
