export interface ManifestItem {
  readonly href: string;
  readonly mediaType: string;
}

export interface SpineRef {
  readonly idref: string;
  readonly linear: boolean;
}

const ARCHIVE_ROOT = 'https://epub.invalid/';
const CONTENT_TYPES = new Set(['application/xhtml+xml', 'text/html']);

export const resolveHref = (fromPath: string, href: string): string => {
  const url = new URL(href, new URL(fromPath, ARCHIVE_ROOT));
  return decodeURIComponent(url.pathname.slice(1));
};

export const readingOrder = (
  opfPath: string,
  manifest: ReadonlyMap<string, ManifestItem>,
  spine: readonly SpineRef[]
): string[] =>
  spine.flatMap(({ idref, linear }) => {
    const item = manifest.get(idref);
    if (!linear || item === undefined || !CONTENT_TYPES.has(item.mediaType)) {
      return [];
    }
    return [resolveHref(opfPath, item.href)];
  });
