import { Readability } from '@mozilla/readability';
import { Data, Effect } from 'effect';
import { PUBLIC_FETCH_PROXY } from '$app/env/public';
import type { Doc } from '#lib/document.js';
import { blocksOf } from './blocks';
import { FetchFailed, NotAnArticle, TooLarge } from './errors';
import { readCapped } from './stream';

const DIRECT_TIMEOUT_MS = 8_000;
const WORKER_TIMEOUT_MS = 15_000;
const MAX_PAGE_BYTES = 5 * 1024 * 1024;
const HTML_TYPES = new Set(['text/html', 'application/xhtml+xml']);

interface Page {
  readonly html: string;
  readonly url: string;
}

type PageError = FetchFailed | NotAnArticle | TooLarge;

class DirectBlocked extends Data.TaggedError('DirectBlocked') {}

const unreachable = () =>
  new FetchFailed({ message: "Couldn't reach the article service." });

const notLoaded = () =>
  new FetchFailed({ message: "This page couldn't be loaded." });

const notWebPage = () =>
  new NotAnArticle({ message: "This link isn't a web page." });

const tooLarge = () =>
  new TooLarge({ message: 'This page is too large to open.' });

const WORKER_ERRORS: Readonly<Record<number, () => PageError>> = {
  400: () => new FetchFailed({ message: "This link can't be opened." }),
  413: tooLarge,
  415: notWebPage,
  502: notLoaded,
  504: () => new FetchFailed({ message: 'This page took too long to load.' })
};

const mediaType = (response: Response) =>
  (response.headers.get('Content-Type') ?? '')
    .split(';')[0]
    ?.trim()
    .toLowerCase();

const discardBody = (response: Response) =>
  Effect.ignore(Effect.tryPromise(async () => response.body?.cancel()));

const CHARSET = /;\s*charset\s*=\s*"?([^";\s]+)/i;

const decoderFor = (response: Response) => {
  const label = CHARSET.exec(response.headers.get('Content-Type') ?? '')?.[1];
  try {
    return new TextDecoder(label);
  } catch {
    return new TextDecoder();
  }
};

const readHtml = <E>(response: Response, onError: () => E) =>
  Effect.gen(function* () {
    if (response.body === null) return '';
    const { body } = response;
    const bytes = yield* Effect.tryPromise({
      try: () => readCapped(body, MAX_PAGE_BYTES),
      catch: onError
    });
    if (bytes === undefined) return yield* tooLarge();
    return decoderFor(response).decode(bytes);
  });

const fetchThroughWorker = (url: URL): Effect.Effect<Page, PageError> =>
  Effect.gen(function* () {
    const proxy = new URL(PUBLIC_FETCH_PROXY);
    proxy.searchParams.set('url', url.href);
    const response = yield* Effect.tryPromise({
      try: (signal) =>
        fetch(proxy, {
          signal: AbortSignal.any([
            signal,
            AbortSignal.timeout(WORKER_TIMEOUT_MS)
          ])
        }),
      catch: unreachable
    });
    if (!response.ok) {
      yield* discardBody(response);
      return yield* (WORKER_ERRORS[response.status] ?? unreachable)();
    }
    const html = yield* readHtml(response, unreachable);
    return { html, url: response.headers.get('X-Final-URL') ?? url.href };
  });

const fetchDirect = (
  url: URL
): Effect.Effect<Page, PageError | DirectBlocked> =>
  Effect.gen(function* () {
    const response = yield* Effect.tryPromise({
      try: (signal) =>
        fetch(url, {
          signal: AbortSignal.any([
            signal,
            AbortSignal.timeout(DIRECT_TIMEOUT_MS)
          ])
        }),
      catch: () => new DirectBlocked()
    });
    if (!response.ok || !HTML_TYPES.has(mediaType(response) ?? '')) {
      yield* discardBody(response);
      return yield* response.ok ? notWebPage() : notLoaded();
    }
    const html = yield* readHtml(response, () => new DirectBlocked());
    return { html, url: response.url || url.href };
  });

const fetchPage = (url: URL): Effect.Effect<Page, PageError> =>
  fetchDirect(url).pipe(
    Effect.catchTag('DirectBlocked', () => fetchThroughWorker(url))
  );

const readArticle = ({ html, url }: Page) => {
  const page = new DOMParser().parseFromString(html, 'text/html');
  const base = page.createElement('base');
  base.href = url;
  page.head.prepend(base);
  const article = new Readability(page).parse();
  if (!article?.content) return undefined;
  const content = new DOMParser().parseFromString(article.content, 'text/html');
  const paragraphs = blocksOf(content.body).map((block) => block.text);
  if (paragraphs.length === 0) return undefined;
  return { title: article.title?.trim(), paragraphs };
};

export const importArticle = (url: URL): Effect.Effect<Doc, PageError> =>
  Effect.gen(function* () {
    const page = yield* fetchPage(url);
    const article = readArticle(page);
    if (article === undefined) {
      return yield* new NotAnArticle({
        message: 'This page has no article to read.'
      });
    }
    return {
      title: article.title || new URL(page.url).hostname,
      origin: { kind: 'link', url: page.url },
      sections: [{ title: undefined, paragraphs: article.paragraphs }]
    };
  });
