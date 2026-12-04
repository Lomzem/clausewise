import type { FileFormat } from '#lib/document.js';

const PDF_MAGIC = Uint8Array.of(0x25, 0x50, 0x44, 0x46, 0x2d);
const ZIP_MAGIC = Uint8Array.of(0x50, 0x4b, 0x03, 0x04);
const MIMETYPE_NAME = new TextEncoder().encode('mimetype');
const EPUB_MIMETYPE = new TextEncoder().encode('application/epub+zip');
const CENTRAL_DIRECTORY = Uint8Array.of(0x50, 0x4b, 0x01, 0x02);
const LOCAL_HEADER_BYTES = 30;
const STORED = 0;
const DATA_DESCRIPTOR = 0x8;

const matchesAt = (bytes: Uint8Array, expected: Uint8Array, offset = 0) =>
  expected.every((byte, index) => bytes[offset + index] === byte);

const DESCRIPTOR_SIGNATURE = 0x08074b50;

const declaredSizes = (bytes: Uint8Array, dataEnd: number) => {
  const view = new DataView(bytes.buffer, bytes.byteOffset);
  if (dataEnd + 16 > bytes.length) return undefined;
  const sizes =
    view.getUint32(dataEnd, true) === DESCRIPTOR_SIGNATURE
      ? dataEnd + 8
      : dataEnd + 4;
  return {
    compressed: view.getUint32(sizes, true),
    uncompressed: view.getUint32(sizes + 4, true),
    end: sizes + 8
  };
};

const startsWithEpubMimetype = (bytes: Uint8Array) => {
  if (bytes.length < LOCAL_HEADER_BYTES) return false;
  const header = new DataView(bytes.buffer, bytes.byteOffset);
  const nameLength = header.getUint16(26, true);
  const dataStart =
    LOCAL_HEADER_BYTES + nameLength + header.getUint16(28, true);
  const dataEnd = dataStart + EPUB_MIMETYPE.length;
  if (
    header.getUint16(8, true) !== STORED ||
    nameLength !== MIMETYPE_NAME.length ||
    !matchesAt(bytes, MIMETYPE_NAME, LOCAL_HEADER_BYTES) ||
    !matchesAt(bytes, EPUB_MIMETYPE, dataStart)
  )
    return false;
  const sizes =
    header.getUint16(6, true) & DATA_DESCRIPTOR
      ? declaredSizes(bytes, dataEnd)
      : {
          compressed: header.getUint32(18, true),
          uncompressed: header.getUint32(22, true),
          end: dataEnd
        };
  return (
    sizes !== undefined &&
    sizes.compressed === EPUB_MIMETYPE.length &&
    sizes.uncompressed === EPUB_MIMETYPE.length &&
    (matchesAt(bytes, ZIP_MAGIC, sizes.end) ||
      matchesAt(bytes, CENTRAL_DIRECTORY, sizes.end))
  );
};

const isUtf8Text = (bytes: Uint8Array) => {
  if (bytes.includes(0)) return false;
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    return true;
  } catch {
    return false;
  }
};

export const detectFormat = (bytes: Uint8Array): FileFormat | undefined => {
  if (matchesAt(bytes, PDF_MAGIC)) return 'pdf';
  if (matchesAt(bytes, ZIP_MAGIC)) {
    return startsWithEpubMimetype(bytes) ? 'epub' : undefined;
  }
  return isUtf8Text(bytes) ? 'txt' : undefined;
};
