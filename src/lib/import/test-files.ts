import { deflateSync, strToU8 } from 'fflate';

export interface ZipEntry {
  readonly name: string;
  readonly data: Uint8Array | string;
  readonly stored?: boolean;
}

interface RawEntry {
  readonly name: string;
  readonly method: 0 | 8;
  readonly data: Uint8Array;
  readonly originalSize: number;
}

const header = (fields: readonly (readonly [number, 2 | 4])[]) => {
  const bytes = new Uint8Array(fields.reduce((sum, [, size]) => sum + size, 0));
  const view = new DataView(bytes.buffer);
  let offset = 0;
  for (const [value, size] of fields) {
    if (size === 2) view.setUint16(offset, value, true);
    else view.setUint32(offset, value, true);
    offset += size;
  }
  return bytes;
};

const concat = (parts: readonly Uint8Array[]) => {
  const bytes = new Uint8Array(
    parts.reduce((sum, part) => sum + part.length, 0)
  );
  let offset = 0;
  for (const part of parts) {
    bytes.set(part, offset);
    offset += part.length;
  }
  return bytes;
};

export const rawZip = (
  entries: readonly RawEntry[]
): Uint8Array<ArrayBuffer> => {
  const locals: Uint8Array[] = [];
  const centrals: Uint8Array[] = [];
  let offset = 0;
  for (const { name, method, data, originalSize } of entries) {
    const fileName = strToU8(name);
    const shared = [
      [20, 2],
      [0, 2],
      [method, 2],
      [0, 2],
      [0, 2],
      [0, 4],
      [data.length, 4],
      [originalSize, 4],
      [fileName.length, 2],
      [0, 2]
    ] as const;
    const local = concat([
      header([[0x04034b50, 4], ...shared]),
      fileName,
      data
    ]);
    centrals.push(
      header([
        [0x02014b50, 4],
        [20, 2],
        ...shared,
        [0, 2],
        [0, 2],
        [0, 2],
        [0, 4],
        [offset, 4]
      ]),
      fileName
    );
    locals.push(local);
    offset += local.length;
  }
  const central = concat(centrals);
  const end = header([
    [0x06054b50, 4],
    [0, 2],
    [0, 2],
    [entries.length, 2],
    [entries.length, 2],
    [central.length, 4],
    [offset, 4],
    [0, 2]
  ]);
  return concat([...locals, central, end]);
};

export const zip = (entries: readonly ZipEntry[]): Uint8Array<ArrayBuffer> =>
  rawZip(
    entries.map(({ name, data, stored = false }) => {
      const bytes = typeof data === 'string' ? strToU8(data) : data;
      return {
        name,
        method: stored ? 0 : 8,
        data: stored ? bytes : deflateSync(bytes),
        originalSize: bytes.length
      };
    })
  );

export const deflateBomb = (outputBytes: number): Uint8Array<ArrayBuffer> => {
  const repeats = Math.ceil((outputBytes - 1) / 258);
  const out = new Uint8Array(Math.ceil((18 + repeats * 13) / 8));
  let bit = 0;
  const write = (value: number, length: number, msbFirst: boolean) => {
    for (let index = 0; index < length; index++, bit++) {
      const shift = msbFirst ? length - 1 - index : index;
      if ((value >> shift) & 1) out[bit >> 3]! |= 1 << (bit & 7);
    }
  };
  write(0b011, 3, false);
  write(0x30, 8, true);
  for (let repeat = 0; repeat < repeats; repeat++) {
    write(0xc5, 8, true);
    write(0, 5, true);
  }
  write(0, 7, true);
  return out;
};

export const MIMETYPE: ZipEntry = {
  name: 'mimetype',
  data: 'application/epub+zip',
  stored: true
};

export const CONTAINER: ZipEntry = {
  name: 'META-INF/container.xml',
  data: `<?xml version="1.0"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles>
</container>`
};

export const packageDocument = (
  title: string,
  chapters: readonly { readonly id: string; readonly href: string }[]
): ZipEntry => ({
  name: 'OEBPS/content.opf',
  data: `<?xml version="1.0"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>${title}</dc:title></metadata>
  <manifest>${chapters
    .map(
      ({ id, href }) =>
        `<item id="${id}" href="${href}" media-type="application/xhtml+xml"/>`
    )
    .join('')}</manifest>
  <spine>${chapters.map(({ id }) => `<itemref idref="${id}"/>`).join('')}</spine>
</package>`
});

export const chapter = (
  name: string,
  heading: string,
  paragraph: string
): ZipEntry => ({
  name,
  data: `<?xml version="1.0"?>
<html xmlns="http://www.w3.org/1999/xhtml"><body><h1>${heading}</h1><p>${paragraph}</p></body></html>`
});
