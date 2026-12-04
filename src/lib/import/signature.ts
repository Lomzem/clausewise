import { unzipSync } from 'fflate';
import type { FileFormat } from '#lib/document.js';

const PDF_MAGIC = [0x25, 0x50, 0x44, 0x46, 0x2d];
const ZIP_MAGIC = [0x50, 0x4b, 0x03, 0x04];
const EPUB_MIMETYPE = 'application/epub+zip';

const startsWith = (bytes: Uint8Array, magic: readonly number[]) =>
  magic.every((byte, index) => bytes[index] === byte);

const zipMimetype = (bytes: Uint8Array) => {
  try {
    const { mimetype } = unzipSync(bytes, {
      filter: (entry) => entry.name === 'mimetype'
    });
    return mimetype && new TextDecoder().decode(mimetype).trim();
  } catch {
    return undefined;
  }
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
  if (startsWith(bytes, PDF_MAGIC)) return 'pdf';
  if (startsWith(bytes, ZIP_MAGIC)) {
    return zipMimetype(bytes) === EPUB_MIMETYPE ? 'epub' : undefined;
  }
  return isUtf8Text(bytes) ? 'txt' : undefined;
};
