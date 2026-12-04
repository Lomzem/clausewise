import { MAX_FILE_BYTES, type Doc, type Source } from '#lib/document.js';
import { parseLink } from '#lib/import/link.js';

export type DocKey = string & { readonly DocKey: unique symbol };

const sha256 = async (data: BufferSource) =>
  Array.from(
    new Uint8Array(await crypto.subtle.digest('SHA-256', data)),
    (byte) => byte.toString(16).padStart(2, '0')
  ).join('');

const linkKey = (url: URL) => {
  const page = new URL(url);
  page.hash = '';
  return `link:${page.href}` as DocKey;
};

export const sourceKey = async (
  source: Source
): Promise<DocKey | undefined> => {
  switch (source.kind) {
    case 'text':
      return `text:${await sha256(new TextEncoder().encode(source.text.trim()))}` as DocKey;
    case 'link': {
      const url = parseLink(source.url);
      return url && linkKey(url);
    }
    case 'file':
      return source.file.size > MAX_FILE_BYTES
        ? undefined
        : (`file:${await sha256(await source.file.arrayBuffer())}` as DocKey);
  }
};

export const earlierKeys = async (source: Source): Promise<DocKey[]> =>
  source.kind === 'text' && source.text.trim() !== source.text
    ? [`text:${await sha256(new TextEncoder().encode(source.text))}` as DocKey]
    : [];

export const docKey = (doc: Doc, requested: DocKey): DocKey => {
  if (doc.origin.kind !== 'link') return requested;
  const url = URL.parse(doc.origin.url);
  return url === null ? requested : linkKey(url);
};
