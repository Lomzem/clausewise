import type { FileFormat } from '#lib/document.js';

const PDF_MAGIC = Uint8Array.of(0x25, 0x50, 0x44, 0x46, 0x2d);
const ZIP_MAGIC = Uint8Array.of(0x50, 0x4b, 0x03, 0x04);
const MIMETYPE_NAME = new TextEncoder().encode('mimetype');
const EPUB_MIMETYPE = new TextEncoder().encode('application/epub+zip');
const NEXT_RECORD = ZIP_MAGIC.subarray(0, 2);
const LOCAL_HEADER_BYTES = 30;
const STORED = 0;
const DATA_DESCRIPTOR = 0x8;

const matchesAt = (bytes: Uint8Array, expected: Uint8Array, offset = 0) =>
  expected.every((byte, index) => bytes[offset + index] === byte);

const startsWithEpubMimetype = (bytes: Uint8Array) => {
  if (bytes.length < LOCAL_HEADER_BYTES) return false;
  const header = new DataView(bytes.buffer, bytes.byteOffset);
  const nameLength = header.getUint16(26, true);
  const dataStart =
    LOCAL_HEADER_BYTES + nameLength + header.getUint16(28, true);
  return (
    header.getUint16(8, true) === STORED &&
    nameLength === MIMETYPE_NAME.length &&
    matchesAt(bytes, MIMETYPE_NAME, LOCAL_HEADER_BYTES) &&
    matchesAt(bytes, EPUB_MIMETYPE, dataStart) &&
    (header.getUint16(6, true) & DATA_DESCRIPTOR
      ? matchesAt(bytes, NEXT_RECORD, dataStart + EPUB_MIMETYPE.length)
      : header.getUint32(18, true) === EPUB_MIMETYPE.length &&
        header.getUint32(22, true) === EPUB_MIMETYPE.length)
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
