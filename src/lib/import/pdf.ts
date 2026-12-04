import { Effect } from 'effect';
import {
  getDocument,
  GlobalWorkerOptions,
  PasswordException
} from 'pdfjs-dist';
import type { TextItem } from 'pdfjs-dist/types/src/display/api';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import type { Doc } from '#lib/document.js';
import { ScannedPdf, UnsupportedFile } from './errors';
import { paragraphsFromPages, type PdfTextItem } from './pdf-paragraphs';

GlobalWorkerOptions.workerSrc = workerUrl;

const toPdfTextItem = (item: TextItem): PdfTextItem => {
  const [, , c = 0, d = 0, x = 0, y = 0] = item.transform as number[];
  return {
    str: item.str,
    x,
    y,
    width: item.width,
    fontSize: Math.hypot(c, d) || item.height,
    hasEOL: item.hasEOL
  };
};

const readPages = async (bytes: Uint8Array) => {
  const task = getDocument({ data: bytes, verbosity: 0 });
  try {
    const pdf = await task.promise;
    const pages: PdfTextItem[][] = [];
    for (let number = 1; number <= pdf.numPages; number++) {
      const page = await pdf.getPage(number);
      const content = await page.getTextContent();
      pages.push(
        content.items.flatMap((item) =>
          'str' in item ? [toPdfTextItem(item)] : []
        )
      );
      page.cleanup();
    }
    const { info } = await pdf.getMetadata();
    const title = (info as { Title?: unknown }).Title;
    return { pages, title: typeof title === 'string' ? title.trim() : '' };
  } finally {
    await task.destroy();
  }
};

export const importPdf = (
  bytes: Uint8Array,
  name: string
): Effect.Effect<Doc, ScannedPdf | UnsupportedFile> =>
  Effect.gen(function* () {
    const { pages, title } = yield* Effect.tryPromise({
      try: () => readPages(bytes),
      catch: (cause) =>
        new UnsupportedFile({
          message:
            cause instanceof PasswordException
              ? 'This PDF is password-protected. Remove the password and choose it again.'
              : "This PDF is damaged and can't be opened."
        })
    });
    const paragraphs = paragraphsFromPages(pages);
    if (paragraphs.length === 0) {
      return yield* new ScannedPdf({
        message:
          'This PDF has no selectable text. It may be a scan; run text recognition on it first.'
      });
    }
    return {
      title: title || name.replace(/\.pdf$/i, ''),
      origin: { kind: 'file', name, format: 'pdf' },
      sections: [{ title: undefined, paragraphs }]
    };
  });
