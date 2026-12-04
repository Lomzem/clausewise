import type { Doc, FileFormat, Origin, Section } from '#lib/document.js';
import type { DocKey } from './key';

export interface Entry {
  readonly key: DocKey;
  readonly id: string;
  readonly title: string;
  readonly kind: Origin['kind'];
  readonly added: number;
  readonly opened: number;
  readonly read?: number;
}

const KINDS = [
  'text',
  'link',
  'file'
] as const satisfies readonly Origin['kind'][];

export const parseEntry = (raw: unknown): Entry | undefined => {
  if (typeof raw !== 'object' || raw === null) return undefined;
  const { key, id, title, kind, added, opened, read } = raw as Partial<
    Record<keyof Entry, unknown>
  >;
  const known = KINDS.find((option) => option === kind);
  return typeof key === 'string' &&
    typeof id === 'string' &&
    typeof title === 'string' &&
    known !== undefined &&
    typeof added === 'number' &&
    typeof opened === 'number'
    ? {
        key: key as DocKey,
        id,
        title,
        kind: known,
        added,
        opened,
        ...(typeof read === 'number' && read >= 0 && read <= 1 ? { read } : {})
      }
    : undefined;
};

const FORMATS = ['pdf', 'epub', 'txt'] as const satisfies readonly FileFormat[];

const parseOrigin = (raw: unknown): Origin | undefined => {
  if (typeof raw !== 'object' || raw === null) return undefined;
  const { kind, url, name, format } = raw as Partial<
    Record<'kind' | 'url' | 'name' | 'format', unknown>
  >;
  const known = FORMATS.find((option) => option === format);
  switch (kind) {
    case 'text':
      return { kind };
    case 'link':
      return typeof url === 'string' ? { kind, url } : undefined;
    case 'file':
      return typeof name === 'string' && known !== undefined
        ? { kind, name, format: known }
        : undefined;
    default:
      return undefined;
  }
};

const isSection = (raw: unknown): raw is Section => {
  if (typeof raw !== 'object' || raw === null) return false;
  const { title, paragraphs } = raw as Partial<Record<keyof Section, unknown>>;
  return (
    (title === undefined || typeof title === 'string') &&
    Array.isArray(paragraphs) &&
    paragraphs.every((paragraph) => typeof paragraph === 'string')
  );
};

export const parseDoc = (raw: unknown): Doc | undefined => {
  if (typeof raw !== 'object' || raw === null) return undefined;
  const { title, origin, sections } = raw as Partial<
    Record<keyof Doc, unknown>
  >;
  const parsedOrigin = parseOrigin(origin);
  return typeof title === 'string' &&
    parsedOrigin !== undefined &&
    Array.isArray(sections) &&
    sections.every(isSection)
    ? { title, origin: parsedOrigin, sections }
    : undefined;
};
