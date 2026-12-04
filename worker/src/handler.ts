import { checkUrl, type AllowedUrl } from './policy';

export const UPSTREAM_TIMEOUT_MS = 10_000;
export const MAX_BODY_BYTES = 5 * 1024 * 1024;
const MAX_REDIRECTS = 5;
const PAGES_ORIGIN = 'https://lomzem.github.io';
const DEV_HOSTS = new Set(['localhost', '127.0.0.1']);
const HTML_TYPES = new Set(['text/html', 'application/xhtml+xml']);
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const USER_AGENT =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1';

class FetchFailure extends Error {
  constructor(
    readonly status: 400 | 413 | 415 | 502 | 504,
    message: string
  ) {
    super(message);
  }
}

const isAllowedOrigin = (origin: string | null): origin is string => {
  if (origin === null) return false;
  if (origin === PAGES_ORIGIN) return true;
  const url = URL.parse(origin);
  return (
    url !== null &&
    url.origin === origin &&
    url.protocol === 'http:' &&
    DEV_HOSTS.has(url.hostname)
  );
};

const corsHeaders = (origin: string): Record<string, string> => ({
  'Access-Control-Allow-Origin': origin,
  'Access-Control-Expose-Headers': 'X-Final-URL',
  Vary: 'Origin'
});

const errorResponse = (
  status: number,
  error: string,
  headers: Record<string, string> = {}
) =>
  Response.json({ error }, { status, headers: { ...headers, Vary: 'Origin' } });

const mediaType = (contentType: string) =>
  (contentType.split(';')[0] ?? '').trim().toLowerCase();

const charsetOf = (contentType: string, head: Uint8Array) => {
  const fromHeader = /charset\s*=\s*"?([\w.:-]+)/i.exec(contentType)?.[1];
  if (fromHeader !== undefined) return fromHeader;
  const prescan = new TextDecoder('latin1').decode(head.subarray(0, 1024));
  return /<meta[^>]+charset\s*=\s*["']?([\w.:-]+)/i.exec(prescan)?.[1];
};

const decodeHtml = (body: Uint8Array, contentType: string) => {
  const label = charsetOf(contentType, body) ?? 'utf-8';
  try {
    return new TextDecoder(label).decode(body);
  } catch {
    return new TextDecoder().decode(body);
  }
};

const readCapped = async (body: ReadableStream<Uint8Array>) => {
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_BODY_BYTES) {
      await reader.cancel();
      throw new FetchFailure(413, 'The page is larger than 5 MB');
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
};

const allowOrFail = (raw: string | URL, workerHost: string): AllowedUrl => {
  const result = checkUrl(raw, workerHost);
  if (!result.ok) throw new FetchFailure(400, result.reason);
  return result.url;
};

const fetchHtml = async (
  first: AllowedUrl,
  workerHost: string,
  signal: AbortSignal
) => {
  let url = first;
  for (let hop = 0; ; hop++) {
    const upstream = await fetch(url, {
      redirect: 'manual',
      signal,
      headers: {
        Accept: 'text/html,application/xhtml+xml',
        'User-Agent': USER_AGENT
      }
    }).catch((cause: unknown) => {
      if (signal.aborted) throw cause;
      throw new FetchFailure(502, 'The site could not be reached');
    });
    if (REDIRECT_STATUSES.has(upstream.status)) {
      await upstream.body?.cancel();
      const location = upstream.headers.get('Location');
      if (location === null) {
        throw new FetchFailure(
          502,
          'The site sent a redirect without a target'
        );
      }
      if (hop === MAX_REDIRECTS) {
        throw new FetchFailure(502, 'The site redirected too many times');
      }
      url = allowOrFail(new URL(location, url), workerHost);
      continue;
    }
    if (!upstream.ok) {
      await upstream.body?.cancel();
      throw new FetchFailure(502, `The site answered ${upstream.status}`);
    }
    const contentType = upstream.headers.get('Content-Type') ?? '';
    if (!HTML_TYPES.has(mediaType(contentType))) {
      await upstream.body?.cancel();
      throw new FetchFailure(415, 'The page is not HTML');
    }
    const body =
      upstream.body === null
        ? new Uint8Array()
        : await readCapped(upstream.body);
    return { html: decodeHtml(body, contentType), finalUrl: url };
  }
};

export const handle = async (
  request: Request,
  timeoutMs = UPSTREAM_TIMEOUT_MS
): Promise<Response> => {
  const origin = request.headers.get('Origin');
  if (!isAllowedOrigin(origin)) {
    return errorResponse(403, 'This origin is not allowed');
  }
  const cors = corsHeaders(origin);
  if (request.method === 'OPTIONS') {
    return new Response(null, {
      status: 204,
      headers: {
        ...cors,
        'Access-Control-Allow-Methods': 'GET',
        'Access-Control-Max-Age': '86400'
      }
    });
  }
  if (request.method !== 'GET') {
    return errorResponse(405, 'Only GET is allowed', { ...cors, Allow: 'GET' });
  }
  const self = new URL(request.url);
  const target = self.searchParams.get('url');
  if (target === null) {
    return errorResponse(400, 'The url parameter is missing', cors);
  }
  const signal = AbortSignal.timeout(timeoutMs);
  try {
    const { html, finalUrl } = await fetchHtml(
      allowOrFail(target, self.hostname),
      self.hostname,
      signal
    );
    return new Response(html, {
      headers: {
        ...cors,
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Security-Policy': 'sandbox',
        'X-Content-Type-Options': 'nosniff',
        'X-Final-URL': finalUrl.href
      }
    });
  } catch (error) {
    if (error instanceof FetchFailure) {
      return errorResponse(error.status, error.message, cors);
    }
    if (signal.aborted) {
      return errorResponse(504, 'The site took longer than 10 s', cors);
    }
    return errorResponse(502, 'The page could not be read', cors);
  }
};
