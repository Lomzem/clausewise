import { Readability } from '@mozilla/readability';
import { Effect } from 'effect';
import { PUBLIC_FETCH_PROXY } from '$app/env/public';
import type { Doc } from '#lib/document.js';
import { blocksOf } from './blocks';
import { FetchFailed, NotAnArticle } from './errors';

const DIRECT_TIMEOUT_MS = 8_000;

interface Page {
  readonly html: string;
  readonly url: string;
}

const unreachable = () =>
  new FetchFailed({
    message: "Couldn't reach the article service. Try again."
  });

const failedStatus = (status: number) =>
  new FetchFailed({
    message: `The page couldn't be loaded (error ${String(status)}). Check the link.`
  });

const workerError = async (response: Response) => {
  const body: unknown = await response.json().catch(() => undefined);
  const error =
    typeof body === 'object' && body !== null && 'error' in body
      ? body.error
      : undefined;
  return typeof error === 'string' && error !== ''
    ? new FetchFailed({ message: error })
    : failedStatus(response.status);
};

const fetchThroughWorker = (url: URL) =>
  Effect.gen(function* () {
    const proxy = new URL(PUBLIC_FETCH_PROXY);
    proxy.searchParams.set('url', url.href);
    const response = yield* Effect.tryPromise({
      try: (signal) => fetch(proxy, { signal }),
      catch: unreachable
    });
    if (!response.ok) {
      return yield* Effect.flatMap(
        Effect.promise(() => workerError(response)),
        Effect.fail
      );
    }
    const html = yield* Effect.tryPromise({
      try: () => response.text(),
      catch: unreachable
    });
    return { html, url: response.headers.get('X-Final-URL') ?? url.href };
  });

const fetchDirect = (url: URL) =>
  Effect.tryPromise(async (signal) => {
    const response = await fetch(url, {
      signal: AbortSignal.any([signal, AbortSignal.timeout(DIRECT_TIMEOUT_MS)])
    });
    return { response, html: await response.text() };
  });

const fetchPage = (url: URL): Effect.Effect<Page, FetchFailed> =>
  Effect.gen(function* () {
    const direct = yield* Effect.result(fetchDirect(url));
    if (direct._tag === 'Failure') return yield* fetchThroughWorker(url);
    const { response, html } = direct.success;
    if (!response.ok) return yield* failedStatus(response.status);
    return { html, url: response.url || url.href };
  });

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

export const importArticle = (
  url: URL
): Effect.Effect<Doc, FetchFailed | NotAnArticle> =>
  Effect.gen(function* () {
    const page = yield* fetchPage(url);
    const article = readArticle(page);
    if (article === undefined) {
      return yield* new NotAnArticle({
        message:
          "This page has no article to read. Open the article's own link."
      });
    }
    return {
      title: article.title || new URL(page.url).hostname,
      origin: { kind: 'link', url: page.url },
      sections: [{ title: undefined, paragraphs: article.paragraphs }]
    };
  });
