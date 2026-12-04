import { Data } from 'effect';

export class EmptyText extends Data.TaggedError('EmptyText')<{
  readonly message: string;
}> {}

export class InvalidUrl extends Data.TaggedError('InvalidUrl')<{
  readonly message: string;
}> {}

export class FetchFailed extends Data.TaggedError('FetchFailed')<{
  readonly message: string;
}> {}

export class NotAnArticle extends Data.TaggedError('NotAnArticle')<{
  readonly message: string;
}> {}

export class ScannedPdf extends Data.TaggedError('ScannedPdf')<{
  readonly message: string;
}> {}

export class ProtectedEpub extends Data.TaggedError('ProtectedEpub')<{
  readonly message: string;
}> {}

export class MalformedEpub extends Data.TaggedError('MalformedEpub')<{
  readonly message: string;
}> {}

export class TooLarge extends Data.TaggedError('TooLarge')<{
  readonly message: string;
}> {}

export class UnsupportedFile extends Data.TaggedError('UnsupportedFile')<{
  readonly message: string;
}> {}

export type ImportError =
  | EmptyText
  | InvalidUrl
  | FetchFailed
  | NotAnArticle
  | ScannedPdf
  | ProtectedEpub
  | MalformedEpub
  | TooLarge
  | UnsupportedFile;
