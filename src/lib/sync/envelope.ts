import { gunzipSync, gzipSync } from 'fflate';
import type { Doc, Origin, Section } from '#lib/document.js';
import { parseDoc } from '#lib/library/records.js';

export const DOC_FORMAT_VERSION = 1;
export const MAX_COMPRESSED_DOC_BYTES = 25 * 1024 * 1024;
export const MAX_UNCOMPRESSED_DOC_BYTES = 50 * 1024 * 1024;

export class DocSizeLimitError extends Error {
  override readonly name = 'DocSizeLimitError';
}

export interface DocEnvelope {
  readonly formatVersion: typeof DOC_FORMAT_VERSION;
  readonly doc: Doc;
}

export interface EncodedDocEnvelope {
  readonly hash: string;
  readonly jsonBytes: number;
  readonly gzipBytes: number;
  readonly gzipped: Uint8Array;
}

const normalizeOrigin = (origin: Origin): Origin => {
  switch (origin.kind) {
    case 'text':
      return { kind: 'text' };
    case 'link':
      return { kind: 'link', url: origin.url };
    case 'file':
      return { kind: 'file', name: origin.name, format: origin.format };
  }
};

const normalizeSection = (section: Section) =>
  section.title === undefined
    ? { paragraphs: [...section.paragraphs] }
    : { title: section.title, paragraphs: [...section.paragraphs] };

export const canonicalizeDoc = (doc: Doc): string =>
  JSON.stringify({
    formatVersion: DOC_FORMAT_VERSION,
    doc: {
      title: doc.title,
      origin: normalizeOrigin(doc.origin),
      sections: doc.sections.map(normalizeSection)
    }
  });

const sha256Hex = async (bytes: Uint8Array): Promise<string> => {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const digest = await crypto.subtle.digest('SHA-256', copy);
  return Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, '0')
  ).join('');
};

export const encodeDocEnvelope = async (
  doc: Doc
): Promise<EncodedDocEnvelope> => {
  const json = canonicalizeDoc(doc);
  const utf8 = new TextEncoder().encode(json);
  if (utf8.byteLength > MAX_UNCOMPRESSED_DOC_BYTES) {
    throw new DocSizeLimitError('Document exceeds uncompressed size limit.');
  }
  const hash = await sha256Hex(utf8);
  const gzipped = gzipSync(utf8, { mtime: 0 });
  if (gzipped.byteLength > MAX_COMPRESSED_DOC_BYTES) {
    throw new DocSizeLimitError('Document exceeds compressed size limit.');
  }
  return {
    hash,
    jsonBytes: utf8.byteLength,
    gzipBytes: gzipped.byteLength,
    gzipped
  };
};

export interface DecodedDocEnvelope {
  readonly doc: Doc;
  readonly envelope: EncodedDocEnvelope;
}

export const decodeDocEnvelopeWithMeta = async (
  gzipped: Uint8Array,
  expectedHash: string
): Promise<DecodedDocEnvelope> => {
  if (gzipped.byteLength === 0 || gzipped.byteLength > MAX_COMPRESSED_DOC_BYTES)
    throw new DocSizeLimitError('Compressed document size out of range.');

  const utf8 = gunzipSync(gzipped);
  if (utf8.byteLength === 0 || utf8.byteLength > MAX_UNCOMPRESSED_DOC_BYTES)
    throw new DocSizeLimitError('Uncompressed document size out of range.');

  const actualHash = await sha256Hex(utf8);
  if (actualHash !== expectedHash) {
    throw new Error('Document hash mismatch.');
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder().decode(utf8));
  } catch {
    throw new Error('Invalid document envelope JSON.');
  }

  if (typeof parsed !== 'object' || parsed === null) {
    throw new Error('Invalid document envelope.');
  }
  const record = parsed as Partial<Record<'formatVersion' | 'doc', unknown>>;
  if (record.formatVersion !== DOC_FORMAT_VERSION) {
    throw new Error('Unsupported document envelope version.');
  }
  const doc = parseDoc(record.doc);
  if (doc === undefined) {
    throw new Error('Invalid document structure in envelope.');
  }
  return {
    doc,
    envelope: {
      hash: actualHash,
      jsonBytes: utf8.byteLength,
      gzipBytes: gzipped.byteLength,
      gzipped: new Uint8Array(gzipped)
    }
  };
};

export const decodeDocEnvelope = async (
  gzipped: Uint8Array,
  expectedHash: string
): Promise<Doc> => {
  const { doc } = await decodeDocEnvelopeWithMeta(gzipped, expectedHash);
  return doc;
};
