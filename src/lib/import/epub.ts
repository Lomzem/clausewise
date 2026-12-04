import { Effect } from 'effect';
import { unzipSync, type Unzipped } from 'fflate';
import type { Doc, Section } from '#lib/document.js';
import { blocksOf } from './blocks';
import { readingOrder, type ManifestItem, type SpineRef } from './epub-package';
import { MalformedEpub, ProtectedEpub, TooLarge } from './errors';
import { elementsByName, parseMarkup } from './xml';

const MAX_DECOMPRESSED_BYTES = 200 * 1024 * 1024;
const MARKUP_ENTRY = /(\.(x?html?|xml|opf|ncx)|^mimetype)$/i;
const CONTAINER = 'META-INF/container.xml';
const ENCRYPTION = 'META-INF/encryption.xml';
const FONT_OBFUSCATION = new Set([
  'http://www.idpf.org/2008/embedding',
  'http://ns.adobe.com/pdf/enc#RC'
]);

const malformed = () =>
  new MalformedEpub({
    message: "This EPUB is damaged and can't be opened."
  });

const readMarkupEntries = (bytes: Uint8Array) =>
  Effect.gen(function* () {
    let total = 0;
    const entries = yield* Effect.try({
      try: () =>
        unzipSync(bytes, {
          filter: (entry) => {
            if (!MARKUP_ENTRY.test(entry.name)) return false;
            total += entry.originalSize;
            return total <= MAX_DECOMPRESSED_BYTES;
          }
        }),
      catch: malformed
    });
    if (total > MAX_DECOMPRESSED_BYTES) {
      return yield* new TooLarge({
        message: 'This EPUB is too large to open. Choose a book under 200 MB.'
      });
    }
    return entries;
  });

const textOf = (entries: Unzipped, path: string) => {
  const bytes = entries[path];
  return bytes && new TextDecoder().decode(bytes);
};

const isProtected = (entries: Unzipped) => {
  const text = textOf(entries, ENCRYPTION);
  const document = text && parseMarkup(text, 'application/xml');
  if (!document) return false;
  return elementsByName(document, 'EncryptionMethod').some(
    (method) => !FONT_OBFUSCATION.has(method.getAttribute('Algorithm') ?? '')
  );
};

const readXml = (entries: Unzipped, path: string) =>
  Effect.gen(function* () {
    const text = textOf(entries, path);
    const document = text && parseMarkup(text, 'application/xml');
    return document || (yield* malformed());
  });

const readPackage = (entries: Unzipped) =>
  Effect.gen(function* () {
    const container = yield* readXml(entries, CONTAINER);
    const opfPath = elementsByName(container, 'rootfile')[0]?.getAttribute(
      'full-path'
    );
    if (!opfPath) return yield* malformed();
    const opf = yield* readXml(entries, opfPath);
    const manifest = new Map<string, ManifestItem>(
      elementsByName(opf, 'item').map((item) => [
        item.getAttribute('id') ?? '',
        {
          href: item.getAttribute('href') ?? '',
          mediaType: item.getAttribute('media-type') ?? ''
        }
      ])
    );
    const spine: SpineRef[] = elementsByName(opf, 'itemref').map((ref) => ({
      idref: ref.getAttribute('idref') ?? '',
      linear: ref.getAttribute('linear') !== 'no'
    }));
    const title = elementsByName(opf, 'title')[0]?.textContent?.trim();
    return { title, order: readingOrder(opfPath, manifest, spine) };
  });

const sectionOf = (markup: string): Section | undefined => {
  const document =
    parseMarkup(markup, 'application/xhtml+xml') ??
    new DOMParser().parseFromString(markup, 'text/html');
  const body = elementsByName(document, 'body')[0];
  if (body === undefined) return undefined;
  const blocks = blocksOf(body);
  const heading = blocks.find((block) => block.heading);
  const paragraphs = blocks
    .filter((block) => block !== heading)
    .map((block) => block.text);
  if (paragraphs.length === 0) return undefined;
  return { title: heading?.text, paragraphs };
};

export const importEpub = (
  bytes: Uint8Array,
  name: string
): Effect.Effect<Doc, MalformedEpub | ProtectedEpub | TooLarge> =>
  Effect.gen(function* () {
    const entries = yield* readMarkupEntries(bytes);
    if (isProtected(entries)) {
      return yield* new ProtectedEpub({
        message:
          'This EPUB is copy-protected. Choose a book without DRM, such as one from Project Gutenberg.'
      });
    }
    const { title, order } = yield* readPackage(entries);
    const sections = order.flatMap((path) => {
      const markup = textOf(entries, path);
      const section = markup === undefined ? undefined : sectionOf(markup);
      return section === undefined ? [] : [section];
    });
    if (sections.length === 0) return yield* malformed();
    return {
      title: title || name.replace(/\.epub$/i, ''),
      origin: { kind: 'file', name, format: 'epub' },
      sections
    };
  });
