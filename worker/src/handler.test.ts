import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test
} from 'bun:test';
import { handle } from './handler';
import worker from './index';

const WORKER = 'https://clausewise-fetch.lawjaylee1.workers.dev/';
const APP_ORIGIN = 'https://clausewise.lomzem.dev';
const LEGACY_PAGES = 'https://lomzem.github.io';
const FIVE_MIB = 5 * 1024 * 1024;

const proxied = (target: string, init: RequestInit = {}) =>
  new Request(`${WORKER}?url=${encodeURIComponent(target)}`, {
    ...init,
    headers: { Origin: APP_ORIGIN, ...init.headers }
  });

const html = (body: BodyInit, headers: HeadersInit = {}) =>
  new Response(body, {
    headers: { 'Content-Type': 'text/html; charset=utf-8', ...headers }
  });

const redirect = (location: string, status = 302) =>
  new Response(null, { status, headers: { Location: location } });

const stream = (size: number) => {
  const chunk = new Uint8Array(64 * 1024).fill(0x61);
  let sent = 0;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      const next = Math.min(chunk.byteLength, size - sent);
      if (next === 0) return controller.close();
      controller.enqueue(chunk.subarray(0, next));
      sent += next;
    }
  });
};

const stalled = () =>
  new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode('<html>'));
    }
  });

const ascii = (text: string) => [...new TextEncoder().encode(text)];
const E_ACUTE_UTF8 = [0xc3, 0xa9];
const E_ACUTE_LATIN1 = 0xe9;

const charsetCases: ReadonlyArray<
  readonly [name: string, contentType: string, body: number[], text: string]
> = [
  [
    'the Content-Type charset',
    'text/html; charset=windows-1252',
    [...ascii('caf'), E_ACUTE_LATIN1],
    'café'
  ],
  [
    'the exact charset parameter of Content-Type',
    'text/html; x-charset=windows-1252; charset=utf-8',
    [...ascii('caf'), ...E_ACUTE_UTF8],
    'café'
  ],
  [
    'the charset parameter, not one with a space before its equals sign',
    'text/html; charset =utf-8; charset=windows-1252',
    [...ascii('caf'), E_ACUTE_LATIN1],
    'café'
  ],
  [
    'a charset only inside a quoted parameter value',
    'text/html; profile="a;charset=utf-8"; charset=windows-1252',
    [...ascii('caf'), E_ACUTE_LATIN1],
    'café'
  ],
  [
    'the XML declaration of an XHTML page',
    'application/xhtml+xml',
    [
      ...ascii('<?xml version="1.0" encoding="ISO-8859-1"?><p>caf'),
      E_ACUTE_LATIN1
    ],
    '<?xml version="1.0" encoding="ISO-8859-1"?><p>café'
  ],
  [
    'a quoted Content-Type charset',
    'text/html; charset="windows-1252"',
    [...ascii('caf'), E_ACUTE_LATIN1],
    'café'
  ],
  [
    'a UTF-8 BOM over the Content-Type charset',
    'text/html; charset=windows-1252',
    [0xef, 0xbb, 0xbf, ...ascii('caf'), ...E_ACUTE_UTF8],
    'café'
  ],
  [
    'a UTF-16LE BOM',
    'text/html',
    [0xff, 0xfe, 0x63, 0, 0x61, 0, 0x66, 0, 0xe9, 0],
    'café'
  ],
  [
    'a UTF-16BE BOM',
    'text/html',
    [0xfe, 0xff, 0, 0x63, 0, 0x61, 0, 0x66, 0, 0xe9],
    'café'
  ],
  [
    'the Content-Type charset over a meta charset',
    'text/html; charset=windows-1252',
    [...ascii('<meta charset="utf-8">'), E_ACUTE_LATIN1],
    '<meta charset="utf-8">é'
  ],
  [
    'a meta charset after an unsupported Content-Type charset',
    'text/html; charset=no-such-encoding',
    [...ascii('<meta charset="iso-8859-1">'), E_ACUTE_LATIN1],
    '<meta charset="iso-8859-1">é'
  ],
  [
    'a meta charset',
    'text/html',
    [...ascii('<meta charset="iso-8859-1">'), E_ACUTE_LATIN1],
    '<meta charset="iso-8859-1">é'
  ],
  [
    'a meta http-equiv Content-Type',
    'text/html',
    [
      ...ascii(
        '<meta http-equiv="Content-Type" content="text/html; charset=windows-1252">'
      ),
      E_ACUTE_LATIN1
    ],
    '<meta http-equiv="Content-Type" content="text/html; charset=windows-1252">é'
  ],
  [
    'ignoring a meta charset in a comment',
    'text/html',
    [...ascii('<!-- <meta charset="windows-1252"> -->'), ...E_ACUTE_UTF8],
    '<!-- <meta charset="windows-1252"> -->é'
  ],
  [
    'a meta charset after a comment opener in a quoted attribute',
    'text/html',
    [
      ...ascii(
        '<meta name="description" content="a <!-- b"><meta charset="windows-1252">'
      ),
      E_ACUTE_LATIN1
    ],
    '<meta name="description" content="a <!-- b"><meta charset="windows-1252">é'
  ],
  [
    'a meta charset after a quoted > in the same tag',
    'text/html',
    [...ascii('<meta content="a > b" charset="windows-1252">'), E_ACUTE_LATIN1],
    '<meta content="a > b" charset="windows-1252">é'
  ],
  [
    'ignoring a meta charset in a quoted attribute of another tag',
    'text/html',
    [...ascii(`<a title='<meta charset="windows-1252">'>`), ...E_ACUTE_UTF8],
    `<a title='<meta charset="windows-1252">'>é`
  ],
  [
    'ignoring a meta charset after 1024 bytes',
    'text/html',
    [
      ...ascii(' '.repeat(1024) + '<meta charset="windows-1252">'),
      ...E_ACUTE_UTF8
    ],
    ' '.repeat(1024) + '<meta charset="windows-1252">é'
  ],
  [
    'ignoring charset text in a meta without http-equiv',
    'text/html',
    [
      ...ascii('<meta name="description" content="charset=windows-1252">'),
      ...E_ACUTE_UTF8
    ],
    '<meta name="description" content="charset=windows-1252">é'
  ],
  [
    'reading a meta charset of UTF-16 as UTF-8',
    'text/html',
    [...ascii('<meta charset="utf-16le">'), ...E_ACUTE_UTF8],
    '<meta charset="utf-16le">é'
  ],
  ['defaulting to UTF-8', 'text/html', E_ACUTE_UTF8, 'é']
];

let loopHits = 0;
const attempts: string[] = [];
let server: ReturnType<typeof Bun.serve>;
const realFetch = globalThis.fetch;

const routes: Record<
  string,
  (request: Request) => Response | Promise<Response>
> = {
  '/blog.example/post': (request) =>
    html(
      JSON.stringify({
        accept: request.headers.get('Accept'),
        userAgent: request.headers.get('User-Agent'),
        cookie: request.headers.get('Cookie'),
        authorization: request.headers.get('Authorization')
      })
    ),
  '/a.example/hop': () => redirect('https://b.example/hop', 301),
  '/b.example/hop': () => redirect('/final?x=1', 308),
  '/b.example/final': () => html('<h1>final</h1>'),
  '/a.example/to-metadata': () =>
    redirect('http://169.254.169.254/latest/meta-data/'),
  '/a.example/to-loopback': () => redirect('http://127.0.0.1/b.example/final'),
  '/a.example/to-ftp': () => redirect('ftp://b.example/file'),
  '/a.example/loop': () => {
    loopHits++;
    return redirect('/loop');
  },
  '/a.example/no-location': () => new Response(null, { status: 302 }),
  '/a.example/json': () =>
    Response.json(
      { not: 'html' },
      { headers: { 'Content-Type': 'application/json' } }
    ),
  '/a.example/xhtml': () =>
    html('<p>x</p>', { 'Content-Type': 'application/xhtml+xml' }),
  '/a.example/missing': () => new Response('gone', { status: 404 }),
  '/a.example/exactly-cap': () => html(stream(FIVE_MIB)),
  '/a.example/over-cap': () => html(stream(FIVE_MIB + 1)),
  ...Object.fromEntries(
    charsetCases.map(([, contentType, body], index) => [
      `/charset.example/${index}`,
      () => html(new Uint8Array(body), { 'Content-Type': contentType })
    ])
  ),
  '/a.example/slow-headers': () => Bun.sleep(1_000).then(() => html('late')),
  '/a.example/slow-body': () => html(stalled())
};

beforeAll(() => {
  server = Bun.serve({
    port: 0,
    fetch: (request) => {
      const route = routes[new URL(request.url).pathname];
      return route ? route(request) : new Response('no route', { status: 500 });
    }
  });
  const closedPort = Bun.serve({ port: 0, fetch: () => new Response() });
  const unreachable = `http://127.0.0.1:${closedPort.port}`;
  closedPort.stop(true);
  globalThis.fetch = Object.assign(
    (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : input);
      attempts.push(url.href);
      if (!url.hostname.endsWith('.example')) {
        return Promise.reject(new Error(`unrouted upstream ${url.href}`));
      }
      const local =
        url.hostname === 'down.example'
          ? unreachable
          : `http://127.0.0.1:${server.port}/${url.hostname}`;
      return realFetch(`${local}${url.pathname}${url.search}`, init);
    },
    { preconnect: realFetch.preconnect }
  );
});

beforeEach(() => {
  attempts.length = 0;
});

afterAll(() => {
  globalThis.fetch = realFetch;
  server.stop(true);
});

const errorOf = async (response: Response) => {
  expect(response.headers.get('Content-Type')).toStartWith('application/json');
  const body: unknown = await response.json();
  expect(body).toEqual({ error: expect.any(String) });
  return body;
};

describe('origin lock', () => {
  test.each([
    ['no Origin', undefined],
    ['another site', 'https://evil.example'],
    [
      'a look-alike host for clausewise',
      'https://clausewise.lomzem.dev.evil.com'
    ],
    ['a look-alike prefix host', 'https://evil-clausewise.lomzem.dev'],
    ['a subdomain of clausewise', 'https://sub.clausewise.lomzem.dev'],
    ['the app origin over http', 'http://clausewise.lomzem.dev'],
    ['a look-alike host', 'https://lomzem.github.io.evil.example'],
    ['the Pages origin over http', 'http://lomzem.github.io'],
    ['localhost over https', 'https://localhost:5173'],
    ['a LAN address', 'http://192.168.1.5:5173'],
    ['null', 'null']
  ])('rejects %s with 403 and no CORS grant', async (_, origin) => {
    const response = await worker.fetch(
      new Request(`${WORKER}?url=https%3A%2F%2Fblog.example%2Fpost`, {
        headers: origin === undefined ? {} : { Origin: origin }
      })
    );
    expect(response.status).toBe(403);
    expect(response.headers.get('Access-Control-Allow-Origin')).toBeNull();
    await errorOf(response);
  });

  test.each([
    APP_ORIGIN,
    LEGACY_PAGES,
    'http://localhost:5173',
    'http://127.0.0.1:4173'
  ])('answers a GET preflight from %s', async (origin) => {
    const response = await worker.fetch(
      new Request(WORKER, {
        method: 'OPTIONS',
        headers: { Origin: origin, 'Access-Control-Request-Method': 'GET' }
      })
    );
    expect(response.status).toBe(204);
    expect(response.headers.get('Access-Control-Allow-Origin')).toBe(origin);
    expect(response.headers.get('Access-Control-Allow-Methods')).toBe('GET');
    expect(response.headers.get('Vary')).toBe('Origin');
  });

  test.each([APP_ORIGIN, LEGACY_PAGES])(
    'grants CORS on GET from %s',
    async (origin) => {
      const response = await worker.fetch(
        proxied('https://blog.example/post', { headers: { Origin: origin } })
      );
      expect(response.status).toBe(200);
      expect(response.headers.get('Access-Control-Allow-Origin')).toBe(origin);
      expect(response.headers.get('Access-Control-Expose-Headers')).toBe(
        'X-Final-URL'
      );
      expect(response.headers.get('Vary')).toBe('Origin');
    }
  );

  test('rejects methods other than GET', async () => {
    const response = await worker.fetch(
      proxied('https://blog.example/post', { method: 'POST' })
    );
    expect(response.status).toBe(405);
    expect(response.headers.get('Access-Control-Allow-Origin')).toBe(
      APP_ORIGIN
    );
    await errorOf(response);
  });
});

describe('request validation', () => {
  test('rejects a missing url parameter with 400', async () => {
    const response = await worker.fetch(
      new Request(WORKER, { headers: { Origin: APP_ORIGIN } })
    );
    expect(response.status).toBe(400);
    expect(response.headers.get('Access-Control-Allow-Origin')).toBe(
      APP_ORIGIN
    );
    await errorOf(response);
  });

  test.each([
    'http://169.254.169.254/latest/meta-data/',
    'http://0x7f.1/',
    'http://localhost/',
    `${WORKER}?url=https%3A%2F%2Fblog.example%2Fpost`
  ])('rejects %s with 400 before any upstream request', async (target) => {
    const response = await worker.fetch(proxied(target));
    expect(response.status).toBe(400);
    expect(response.headers.get('Access-Control-Allow-Origin')).toBe(
      APP_ORIGIN
    );
    await errorOf(response);
    expect(attempts).toEqual([]);
  });
});

describe('upstream fetch', () => {
  test('returns the page with CORS headers and sends no credentials', async () => {
    const response = await worker.fetch(
      proxied('https://blog.example/post', {
        headers: { Cookie: 'session=1', Authorization: 'Bearer t' }
      })
    );
    expect(response.status).toBe(200);
    expect(response.headers.get('Content-Type')).toBe(
      'text/html; charset=utf-8'
    );
    expect(response.headers.get('Access-Control-Allow-Origin')).toBe(
      APP_ORIGIN
    );
    expect(response.headers.get('Access-Control-Expose-Headers')).toBe(
      'X-Final-URL'
    );
    expect(response.headers.get('Vary')).toBe('Origin');
    expect(response.headers.get('X-Final-URL')).toBe(
      'https://blog.example/post'
    );
    const seen = JSON.parse(await response.text());
    expect(seen).toMatchObject({
      accept: 'text/html,application/xhtml+xml',
      cookie: null,
      authorization: null
    });
    expect(seen.userAgent).toContain('Mozilla/5.0');
  });

  test('follows allowed redirects and reports the final URL', async () => {
    const response = await worker.fetch(proxied('https://a.example/hop'));
    expect(response.status).toBe(200);
    expect(response.headers.get('X-Final-URL')).toBe(
      'https://b.example/final?x=1'
    );
    expect(await response.text()).toBe('<h1>final</h1>');
    expect(attempts).toEqual([
      'https://a.example/hop',
      'https://b.example/hop',
      'https://b.example/final?x=1'
    ]);
  });

  test.each(['to-metadata', 'to-loopback', 'to-ftp'])(
    'rejects a redirect %s with 400 without requesting it',
    async (path) => {
      const response = await worker.fetch(proxied(`https://a.example/${path}`));
      expect(response.status).toBe(400);
      await errorOf(response);
      expect(attempts).toEqual([`https://a.example/${path}`]);
    }
  );

  test('stops after 5 redirects', async () => {
    loopHits = 0;
    const response = await worker.fetch(proxied('https://a.example/loop'));
    expect(response.status).toBe(502);
    expect(loopHits).toBe(6);
    await errorOf(response);
  });

  test.each([
    ['a redirect without Location', 'https://a.example/no-location'],
    ['a 404', 'https://a.example/missing'],
    ['an unreachable host', 'https://down.example/']
  ])('answers 502 for %s', async (_, target) => {
    const response = await worker.fetch(proxied(target));
    expect(response.status).toBe(502);
    await errorOf(response);
  });

  test('rejects a non-HTML page with 415', async () => {
    const response = await worker.fetch(proxied('https://a.example/json'));
    expect(response.status).toBe(415);
    await errorOf(response);
  });

  test('accepts XHTML', async () => {
    const response = await worker.fetch(proxied('https://a.example/xhtml'));
    expect(response.status).toBe(200);
  });

  test('accepts a page of exactly 5 MiB', async () => {
    const response = await worker.fetch(
      proxied('https://a.example/exactly-cap')
    );
    expect(response.status).toBe(200);
    expect((await response.arrayBuffer()).byteLength).toBe(FIVE_MIB);
  });

  test('rejects a page over 5 MiB with 413', async () => {
    const response = await worker.fetch(proxied('https://a.example/over-cap'));
    expect(response.status).toBe(413);
    await errorOf(response);
  });

  test.each(charsetCases.map(([name, , , text], index) => [name, index, text]))(
    'decodes the page as UTF-8 by %s',
    async (_, index, text) => {
      const response = await worker.fetch(
        proxied(`https://charset.example/${index}`)
      );
      expect(await response.text()).toBe(text);
    }
  );

  test.each(['slow-headers', 'slow-body'])(
    'answers 504 when %s passes the time limit',
    async (path) => {
      const response = await handle(proxied(`https://a.example/${path}`), 100);
      expect(response.status).toBe(504);
      await errorOf(response);
    }
  );
});
