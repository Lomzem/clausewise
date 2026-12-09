import { checkUrl, type AllowedUrl } from './policy';

export const UPSTREAM_TIMEOUT_MS = 10_000;
const MAX_BODY_BYTES = 5 * 1024 * 1024;
const MAX_REDIRECTS = 5;
const ALLOWED_ORIGINS = new Set([
  'https://clausewise.lomzem.dev',
  'https://lomzem.github.io'
]);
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

type AllowedOrigin = string & { readonly __brand: 'AllowedOrigin' };

const allowedOrigin = (origin: string | null): AllowedOrigin | null => {
  if (origin === null) return null;
  if (ALLOWED_ORIGINS.has(origin)) return origin as AllowedOrigin;
  const url = URL.parse(origin);
  const isDevOrigin =
    url !== null &&
    url.origin === origin &&
    url.protocol === 'http:' &&
    DEV_HOSTS.has(url.hostname);
  return isDevOrigin ? (origin as AllowedOrigin) : null;
};

const corsHeaders = (origin: AllowedOrigin): Record<string, string> => ({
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

const BYTE_ORDER_MARKS: ReadonlyArray<readonly [number[], string]> = [
  [[0xef, 0xbb, 0xbf], 'utf-8'],
  [[0xfe, 0xff], 'utf-16be'],
  [[0xff, 0xfe], 'utf-16le']
];
const PRESCAN_BYTES = 1024;
const META_START = /<meta[\t\n\f\r /]/iy;
const TAG_START = /<\/?[a-z][^\t\n\f\r >]*/iy;
const ATTRIBUTE =
  /[\t\n\f\r /]*(?:([^\t\n\f\r />][^\t\n\f\r /=>]*)(?:[\t\n\f\r ]*=[\t\n\f\r ]*(?:"([^"]*)"?|'([^']*)'?|([^\t\n\f\r >]*)))?)?/y;
const META_CHARSET = /charset\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s;"']+))/i;

const supportedEncoding = (label: string | undefined) => {
  if (label === undefined) return undefined;
  try {
    return new TextDecoder(label).encoding;
  } catch {
    return undefined;
  }
};

const contentTypeCharset = (contentType: string) => {
  for (
    let at = contentType.indexOf(';');
    at !== -1 && at < contentType.length;
  ) {
    const nameEnd = contentType.slice(at + 1).search(/[;=]/);
    const end = nameEnd === -1 ? contentType.length : at + 1 + nameEnd;
    const name = contentType
      .slice(at + 1, end)
      .trimStart()
      .toLowerCase();
    if (contentType[end] !== '=') {
      at = end;
      continue;
    }
    let value = '';
    let next = end + 1;
    if (contentType[next] === '"') {
      for (
        next += 1;
        next < contentType.length && contentType[next] !== '"';
        next++
      ) {
        if (contentType[next] === '\\' && next + 1 < contentType.length) next++;
        value += contentType[next];
      }
      const semicolon = contentType.indexOf(';', next);
      next = semicolon === -1 ? contentType.length : semicolon;
    } else {
      const semicolon = contentType.indexOf(';', next);
      next = semicolon === -1 ? contentType.length : semicolon;
      value = contentType.slice(end + 1, next).trim();
    }
    if (name === 'charset') return value;
    at = next;
  }
  return undefined;
};

const bomEncoding = (body: Uint8Array) =>
  BYTE_ORDER_MARKS.find(([bom]) =>
    bom.every((byte, index) => body[index] === byte)
  )?.[1];

const matchAt = (pattern: RegExp, text: string, at: number) => {
  pattern.lastIndex = at;
  return pattern.exec(text);
};

const readAttributes = (head: string, from: number) => {
  const values = new Map<string, string>();
  for (let at = from; ;) {
    const match = matchAt(ATTRIBUTE, head, at);
    if (match === null) return undefined;
    at += match[0].length;
    if (at >= head.length) return undefined;
    const [, name, ...value] = match;
    if (name === undefined) return { values, end: at + 1 };
    const key = name.toLowerCase();
    if (!values.has(key)) {
      values.set(key, value.find((part) => part !== undefined) ?? '');
    }
  }
};

const metaCharset = (values: Map<string, string>) => {
  const charset = values.get('charset');
  if (charset !== undefined) return charset;
  if (values.get('http-equiv')?.toLowerCase() !== 'content-type') {
    return undefined;
  }
  return META_CHARSET.exec(values.get('content') ?? '')
    ?.slice(1)
    .find((group) => group !== undefined);
};

const prescanEncoding = (body: Uint8Array) => {
  const head = new TextDecoder('windows-1252').decode(
    body.subarray(0, PRESCAN_BYTES)
  );
  for (let at = 0; at < head.length;) {
    if (head.startsWith('<!--', at)) {
      const close = head.indexOf('-->', at + 2);
      if (close === -1) return undefined;
      at = close + 3;
    } else if (matchAt(META_START, head, at) !== null) {
      const tag = readAttributes(head, META_START.lastIndex);
      if (tag === undefined) return undefined;
      const encoding = supportedEncoding(metaCharset(tag.values));
      if (encoding !== undefined) {
        return encoding.startsWith('utf-16') ? 'utf-8' : encoding;
      }
      at = tag.end;
    } else if (matchAt(TAG_START, head, at) !== null) {
      const tag = readAttributes(head, TAG_START.lastIndex);
      if (tag === undefined) return undefined;
      at = tag.end;
    } else if (/^<[!/?]/.test(head.slice(at, at + 2))) {
      const close = head.indexOf('>', at);
      if (close === -1) return undefined;
      at = close + 1;
    } else {
      at++;
    }
  }
  return undefined;
};

const XML_DECLARATION =
  /^<\?xml\s+version\s*=\s*(["'])[^"']*\1\s+encoding\s*=\s*(["'])([^"']*)\2/;

const xmlDeclarationEncoding = (body: Uint8Array) =>
  XML_DECLARATION.exec(
    new TextDecoder('windows-1252').decode(body.subarray(0, PRESCAN_BYTES))
  )?.[3];

const decodeHtml = (body: Uint8Array, contentType: string) => {
  const encoding =
    bomEncoding(body) ??
    supportedEncoding(contentTypeCharset(contentType)) ??
    (mediaType(contentType) === 'application/xhtml+xml'
      ? supportedEncoding(xmlDeclarationEncoding(body))
      : prescanEncoding(body)) ??
    'utf-8';
  return new TextDecoder(encoding).decode(body);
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
      throw new FetchFailure(413, 'The page is larger than 5 MiB');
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
  const origin = allowedOrigin(request.headers.get('Origin'));
  if (origin === null) {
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
