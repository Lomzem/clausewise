import { Effect, Result } from 'effect';
import type { Doc, Source } from '#lib/document.js';
import {
  EmptyText,
  InvalidUrl,
  TooLarge,
  UnsupportedFile,
  type ImportError
} from './errors';
import { parseLink } from './link';
import { detectFormat } from './signature';
import { paragraphsFromText, titleFromParagraph } from './text';

const MAX_FILE_BYTES = 100 * 1024 * 1024;

const singleSection = (
  paragraphs: readonly string[],
  origin: Doc['origin'],
  empty: () => EmptyText,
  title?: string
): Effect.Effect<Doc, EmptyText> => {
  const [first] = paragraphs;
  if (first === undefined) return Effect.fail(empty());
  return Effect.succeed({
    title: title || titleFromParagraph(first),
    origin,
    sections: [{ title: undefined, paragraphs }]
  });
};

const importLink = (input: string) =>
  Effect.gen(function* () {
    const url = parseLink(input);
    if (url === undefined) {
      return yield* new InvalidUrl({
        message: "That isn't a web link. Check it and try again."
      });
    }
    const { importArticle } = yield* Effect.promise(() => import('./article'));
    return yield* importArticle(url);
  });

const importFile = (file: File) =>
  Effect.gen(function* () {
    if (file.size > MAX_FILE_BYTES) {
      return yield* new TooLarge({
        message: 'This file is too large to open. Choose a file under 100 MB.'
      });
    }
    const bytes = new Uint8Array(
      yield* Effect.promise(() => file.arrayBuffer())
    );
    switch (detectFormat(bytes)) {
      case 'pdf': {
        const { importPdf } = yield* Effect.promise(() => import('./pdf'));
        return yield* importPdf(bytes, file.name);
      }
      case 'epub': {
        const { importEpub } = yield* Effect.promise(() => import('./epub'));
        return yield* importEpub(bytes, file.name);
      }
      case 'txt':
        return yield* singleSection(
          paragraphsFromText(new TextDecoder().decode(bytes)),
          { kind: 'file', name: file.name, format: 'txt' },
          () => new EmptyText({ message: 'This file has no text to read.' }),
          file.name.replace(/\.txt$/i, '')
        );
      default:
        return yield* new UnsupportedFile({
          message: "This file can't be read. Choose a PDF, EPUB, or text file."
        });
    }
  });

export const importSource = (
  source: Source
): Effect.Effect<Doc, ImportError> => {
  switch (source.kind) {
    case 'text':
      return singleSection(
        paragraphsFromText(source.text),
        { kind: 'text' },
        () => new EmptyText({ message: 'There is no text to read.' })
      );
    case 'link':
      return importLink(source.url);
    case 'file':
      return importFile(source.file);
  }
};

export type ImportOutcome =
  | { readonly ok: true; readonly doc: Doc }
  | { readonly ok: false; readonly error: ImportError };

export const runImport = async (source: Source): Promise<ImportOutcome> => {
  const result = await Effect.runPromise(
    importSource(source).pipe(
      Effect.result,
      Effect.catchDefect(() =>
        Effect.succeed(
          Result.fail(
            new UnsupportedFile({ message: "This couldn't be opened." })
          )
        )
      )
    )
  );
  return Result.isSuccess(result)
    ? { ok: true, doc: result.success }
    : { ok: false, error: result.failure };
};
