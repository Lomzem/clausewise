export const MAX_FILE_BYTES = 100 * 1024 * 1024;

export type FileFormat = 'pdf' | 'epub' | 'txt';

export type Source =
  | { readonly kind: 'text'; readonly text: string }
  | { readonly kind: 'link'; readonly url: string }
  | { readonly kind: 'file'; readonly file: File };

export type Origin =
  | { readonly kind: 'text' }
  | { readonly kind: 'link'; readonly url: string }
  | {
      readonly kind: 'file';
      readonly name: string;
      readonly format: FileFormat;
    };

export interface Section {
  readonly title: string | undefined;
  readonly paragraphs: readonly string[];
}

export interface Doc {
  readonly title: string;
  readonly origin: Origin;
  readonly sections: readonly Section[];
}
