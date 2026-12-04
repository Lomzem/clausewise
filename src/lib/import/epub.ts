import { Effect } from 'effect';
import { Unzip, UnzipPassThrough } from 'fflate';
import type { Doc, Section } from '#lib/document.js';
import { blocksOf } from './blocks';
import { readingOrder, type ManifestItem, type SpineRef } from './epub-package';
import { MalformedEpub, ProtectedEpub, TooLarge } from './errors';
import { readCapped } from './stream';
import { elementsByName, parseMarkup } from './xml';

const MAX_DECOMPRESSED_BYTES = 200 * 1024 * 1024;
const MARKUP_ENTRY = /(\.(x?html?|xml|opf|ncx)|^mimetype)$/i;
const STORED = 0;
const DEFLATED = 8;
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

const tooLarge = () =>
  new TooLarge({ message: 'This EPUB is too large to open.' });

class DeflatedPassThrough extends UnzipPassThrough {
  static override compression = DEFLATED;
}

interface CompressedEntry {
  readonly method: number;
  readonly chunks: Uint8Array<ArrayBuffer>[];
}

const splitMarkupEntries = (bytes: Uint8Array) => {
  const entries = new Map<string, CompressedEntry>();
  const unzip = new Unzip((file) => {
    if (!MARKUP_ENTRY.test(file.name)) return;
    const chunks: Uint8Array<ArrayBuffer>[] = [];
    entries.set(file.name, { method: file.compression, chunks });
    file.ondata = (error, chunk) => {
      if (error) throw error;
      chunks.push(chunk.slice());
    };
    file.start();
  });
  unzip.register(DeflatedPassThrough);
  unzip.push(bytes, true);
  return entries;
};

const contentsOf = ({ method, chunks }: CompressedEntry) => {
  const stream = new Blob(chunks).stream();
  if (method === STORED) return stream;
  if (method === DEFLATED) {
    return stream.pipeThrough(new DecompressionStream('deflate-raw'));
  }
  throw new Error(`ZIP method ${String(method)} is not supported`);
};

const readMarkupEntries = (bytes: Uint8Array) =>
  Effect.gen(function* () {
    const compressed = yield* Effect.try({
      try: () => splitMarkupEntries(bytes),
      catch: malformed
    });
    const entries: Record<string, Uint8Array> = {};
    let budget = MAX_DECOMPRESSED_BYTES;
    for (const [name, entry] of compressed) {
      const data = yield* Effect.tryPromise({
        try: () => readCapped(contentsOf(entry), budget),
        catch: malformed
      });
      if (data === undefined) return yield* tooLarge();
      budget -= data.byteLength;
      entries[name] = data;
    }
    return entries;
  });

type Entries = Readonly<Record<string, Uint8Array>>;

const textOf = (entries: Entries, path: string) => {
  const bytes = entries[path];
  return bytes && new TextDecoder().decode(bytes);
};

const isProtected = (entries: Entries) => {
  const text = textOf(entries, ENCRYPTION);
  const document = text && parseMarkup(text, 'application/xml');
  if (!document) return false;
  return elementsByName(document, 'EncryptionMethod').some(
    (method) => !FONT_OBFUSCATION.has(method.getAttribute('Algorithm') ?? '')
  );
};

const readXml = (entries: Entries, path: string) =>
  Effect.gen(function* () {
    const text = textOf(entries, path);
    const document = text && parseMarkup(text, 'application/xml');
    return document || (yield* malformed());
  });

const readPackage = (entries: Entries) =>
  Effect.gen(function* () {
    const container = yield* readXml(entries, CONTAINER);
    const opfPath = elementsByName(container, 'rootfile')[0]?.getAttribute(
      'full-path'
    );
    if (!opfPath) return yield* malformed();
    const opfEntry = yield* Effect.try({
      try: () => decodeURIComponent(opfPath),
      catch: malformed
    });
    const opf = yield* readXml(entries, opfEntry);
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
    const order = yield* Effect.try({
      try: () => readingOrder(opfPath, manifest, spine),
      catch: malformed
    });
    return { title, order };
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
  if (heading === undefined && paragraphs.length === 0) return undefined;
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
        message: 'This EPUB is copy-protected.'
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
