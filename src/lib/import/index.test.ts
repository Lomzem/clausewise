import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test
} from 'bun:test';
import { readFileSync } from 'node:fs';
import { Effect, Result } from 'effect';
import { JSDOM } from 'jsdom';
import type { Source } from '#lib/document.js';
import { TEST_FETCH_PROXY } from '../../../scripts/test-modules';
import { importSource, runImport } from './index';
import {
  chapter,
  CONTAINER,
  deflateBomb,
  MIMETYPE,
  packageDocument,
  rawZip,
  zip,
  type ZipEntry
} from './test-files';

const { window } = new JSDOM('');
Object.assign(globalThis, { DOMParser: window.DOMParser, Node: window.Node });

const failure = async (source: Source) => {
  const result = await Effect.runPromise(Effect.result(importSource(source)));
  if (Result.isSuccess(result)) throw new Error('expected the import to fail');
  return { tag: result.failure._tag, message: result.failure.message };
};

const file = (bytes: Uint8Array<ArrayBuffer>, name: string): Source => ({
  kind: 'file',
  file: new File([bytes], name)
});

const fixture = (name: string) =>
  new Uint8Array(
    readFileSync(new URL(`../../../e2e/fixtures/${name}`, import.meta.url))
  );

describe('text and files', () => {
  test.each([
    [
      'blank text',
      { kind: 'text', text: ' \n\n ' },
      'EmptyText',
      'There is no text to read.'
    ],
    [
      'a non-link',
      { kind: 'link', url: 'not a link' },
      'InvalidUrl',
      "That isn't a web link."
    ],
    [
      'a blank .txt',
      file(new TextEncoder().encode('\n \n'), 'blank.txt'),
      'EmptyText',
      'This file has no text to read.'
    ],
    [
      'a PNG named .pdf',
      file(Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x00), 'scan.pdf'),
      'UnsupportedFile',
      "This file isn't a PDF, EPUB, or text file."
    ]
  ] as const)('fails %s with %s', async (_name, source, tag, message) => {
    expect(await failure(source)).toEqual({ tag, message });
  });

  test('fails with TooLarge for a file over 100 MB before reading it', async () => {
    expect(
      await failure(file(new Uint8Array(100 * 1024 * 1024 + 1), 'big.txt'))
    ).toEqual({ tag: 'TooLarge', message: 'This file is too large to open.' });
  });

  test('reports a defect as an UnsupportedFile that could not be opened', async () => {
    const unreadable = Object.assign(new File(['text'], 'notes.txt'), {
      arrayBuffer: () => Promise.reject(new Error('the disk went away'))
    });
    expect(await runImport({ kind: 'file', file: unreadable })).toEqual({
      ok: false,
      error: expect.objectContaining({
        _tag: 'UnsupportedFile',
        message: "This couldn't be opened."
      })
    });
  });
});

describe('PDF', () => {
  const pdf = (text: string) => new TextEncoder().encode(text);
  const BLANK_PAGE = `%PDF-1.4
1 0 obj <</Type /Catalog /Pages 2 0 R>> endobj
2 0 obj <</Type /Pages /Kids [3 0 R] /Count 1>> endobj
3 0 obj <</Type /Page /Parent 2 0 R /MediaBox [0 0 200 200]>> endobj
trailer <</Root 1 0 R>>
%%EOF`;

  test('fails with ScannedPdf when no page has selectable text', async () => {
    expect(await failure(file(pdf(BLANK_PAGE), 'scan.pdf'))).toEqual({
      tag: 'ScannedPdf',
      message: 'This PDF has no selectable text.'
    });
  });

  test('fails with UnsupportedFile for a password-protected PDF', async () => {
    expect(await failure(file(fixture('locked.pdf'), 'locked.pdf'))).toEqual({
      tag: 'UnsupportedFile',
      message: 'This PDF is password-protected.'
    });
  });

  test('fails with UnsupportedFile for a damaged PDF', async () => {
    expect(await failure(file(pdf('%PDF-1.4\ngarbage'), 'bad.pdf'))).toEqual({
      tag: 'UnsupportedFile',
      message: "This PDF is damaged and can't be opened."
    });
  });
});

describe('EPUB', () => {
  test('opens the Gutenberg fixture with chapters in spine order', async () => {
    const doc = await Effect.runPromise(
      importSource(file(fixture('alice.epub'), 'alice.epub'))
    );
    expect(doc.title).toBe("Alice's Adventures in Wonderland");
    expect(
      doc.sections
        .map((section) => section.title)
        .filter((title) => title?.startsWith('CHAPTER'))
        .slice(0, 2)
    ).toEqual([
      'CHAPTER I. Down the Rabbit-Hole',
      'CHAPTER II. The Pool of Tears'
    ]);
  });

  test('stops with TooLarge once real inflated bytes pass 200 MB, whatever the header declares', async () => {
    const bomb = rawZip([
      {
        name: 'mimetype',
        method: 0,
        data: new TextEncoder().encode('application/epub+zip'),
        originalSize: 20
      },
      {
        name: 'OEBPS/bomb.xhtml',
        method: 8,
        data: deflateBomb(250 * 1024 * 1024),
        originalSize: 10
      }
    ]);
    const start = performance.now();
    expect(await failure(file(bomb, 'bomb.epub'))).toEqual({
      tag: 'TooLarge',
      message: 'This EPUB is too large to open.'
    });
    console.log(
      `zip bomb rejected in ${(performance.now() - start).toFixed(0)} ms`
    );
  });

  const book = (extra: readonly ZipEntry[]) =>
    zip([
      MIMETYPE,
      CONTAINER,
      ...extra,
      packageDocument('Book', [{ id: 'one', href: 'one.xhtml' }]),
      chapter('OEBPS/one.xhtml', 'One', 'The first chapter.')
    ]);
  const encryption = (algorithm: string): ZipEntry => ({
    name: 'META-INF/encryption.xml',
    data: `<?xml version="1.0"?>
<encryption xmlns="urn:oasis:names:tc:opendocument:xmlns:container" xmlns:enc="http://www.w3.org/2001/04/xmlenc#">
  <enc:EncryptedData><enc:EncryptionMethod Algorithm="${algorithm}"/>
    <enc:CipherData><enc:CipherReference URI="OEBPS/one.xhtml"/></enc:CipherData>
  </enc:EncryptedData>
</encryption>`
  });

  test('fails with ProtectedEpub when a chapter is encrypted', async () => {
    const epub = book([
      encryption('http://www.w3.org/2001/04/xmlenc#aes128-cbc')
    ]);
    expect(await failure(file(epub, 'drm.epub'))).toEqual({
      tag: 'ProtectedEpub',
      message: 'This EPUB is copy-protected.'
    });
  });

  test('opens an EPUB whose only encryption is font obfuscation', async () => {
    const epub = book([encryption('http://www.idpf.org/2008/embedding')]);
    const doc = await Effect.runPromise(importSource(file(epub, 'fonts.epub')));
    expect(doc.sections).toEqual([
      { title: 'One', paragraphs: ['The first chapter.'] }
    ]);
  });

  test('finds a package document whose full-path is percent-encoded', async () => {
    const epub = zip([
      MIMETYPE,
      {
        name: 'META-INF/container.xml',
        data: `<?xml version="1.0"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles><rootfile full-path="OEBPS/My%20Book.opf" media-type="application/oebps-package+xml"/></rootfiles>
</container>`
      },
      {
        ...packageDocument('Spaced', [{ id: 'one', href: 'one.xhtml' }]),
        name: 'OEBPS/My Book.opf'
      },
      chapter('OEBPS/one.xhtml', 'One', 'Text.')
    ]);
    const doc = await Effect.runPromise(
      importSource(file(epub, 'spaced.epub'))
    );
    expect(doc.sections).toEqual([{ title: 'One', paragraphs: ['Text.'] }]);
  });

  test('keeps a chapter that holds only a heading', async () => {
    const epub = zip([
      MIMETYPE,
      CONTAINER,
      packageDocument('Parts', [
        { id: 'part', href: 'part.xhtml' },
        { id: 'one', href: 'one.xhtml' }
      ]),
      {
        name: 'OEBPS/part.xhtml',
        data: '<?xml version="1.0"?><html xmlns="http://www.w3.org/1999/xhtml"><body><h1>Part Two</h1></body></html>'
      },
      chapter('OEBPS/one.xhtml', 'One', 'Text.')
    ]);
    const doc = await Effect.runPromise(importSource(file(epub, 'parts.epub')));
    expect(doc.sections).toEqual([
      { title: 'Part Two', paragraphs: [] },
      { title: 'One', paragraphs: ['Text.'] }
    ]);
  });

  test('fails with MalformedEpub when a manifest href has a broken percent escape', async () => {
    const epub = zip([
      MIMETYPE,
      CONTAINER,
      packageDocument('Broken', [{ id: 'one', href: 'one%E0%A4%A.xhtml' }]),
      chapter('OEBPS/one.xhtml', 'One', 'Text.')
    ]);
    expect(await failure(file(epub, 'broken.epub'))).toEqual({
      tag: 'MalformedEpub',
      message: "This EPUB is damaged and can't be opened."
    });
  });
});

describe('link', () => {
  const ARTICLE = 'https://news.example/story';
  const PARAGRAPH =
    'The committee met on a rainy Tuesday to weigh the proposal, and after a long debate about costs, schedules, and the needs of the neighborhood, it voted to build the new library on the corner lot beside the old mill.';
  const articleHtml = `<!doctype html><html><head><title>Library vote</title></head><body><article><h1>Library vote</h1>${`<p>${PARAGRAPH}</p>`.repeat(4)}</article></body></html>`;
  const html = (body: BodyInit, init: ResponseInit = {}) =>
    new Response(body, {
      ...init,
      headers: { 'Content-Type': 'text/html; charset=utf-8' }
    });

  type Route = (url: URL) => Response;
  const realFetch = globalThis.fetch;
  const requested: string[] = [];
  let route: Route = () => {
    throw new Error('no route');
  };

  const corsBlocked = () => {
    throw new TypeError('Load failed');
  };
  const throughWorker =
    (respond: (target: string | null) => Response): Route =>
    (url) =>
      url.origin === new URL(TEST_FETCH_PROXY).origin
        ? respond(url.searchParams.get('url'))
        : corsBlocked();

  beforeAll(() => {
    globalThis.fetch = Object.assign(
      async (input: string | URL | Request) => {
        const url = new URL(input instanceof Request ? input.url : input);
        requested.push(url.href);
        return route(url);
      },
      { preconnect: realFetch.preconnect }
    );
  });
  beforeEach(() => {
    requested.length = 0;
  });
  afterAll(() => {
    globalThis.fetch = realFetch;
  });

  const link: Source = { kind: 'link', url: ARTICLE };

  test('reads an article that the site serves directly', async () => {
    route = (url) => (url.href === ARTICLE ? html(articleHtml) : corsBlocked());
    const doc = await Effect.runPromise(importSource(link));
    expect(doc.title).toBe('Library vote');
    expect(doc.sections[0]?.paragraphs).toEqual(Array(4).fill(PARAGRAPH));
    expect(requested).toEqual([ARTICLE]);
  });

  test('decodes a direct page in the charset it declares', async () => {
    const bytes = Uint8Array.from(
      [
        ...articleHtml.replace(
          'Library vote</h1>',
          'Library vote</h1><p>Caf\u00e9 owners voted for the library and the new reading room.</p>'
        )
      ].map((character) => character.charCodeAt(0))
    );
    route = (url) =>
      url.href === ARTICLE
        ? new Response(bytes, {
            headers: { 'Content-Type': 'text/html; charset=windows-1252' }
          })
        : corsBlocked();
    const doc = await Effect.runPromise(importSource(link));
    expect(doc.sections[0]?.paragraphs[0]).toBe(
      'Caf\u00e9 owners voted for the library and the new reading room.'
    );
  });

  test('stops at a direct error status without asking the Worker', async () => {
    route = () => html('Not found', { status: 404 });
    expect(await failure(link)).toEqual({
      tag: 'FetchFailed',
      message: "This page couldn't be loaded."
    });
    expect(requested).toEqual([ARTICLE]);
  });

  test('rejects a direct response that is not HTML before reading its body', async () => {
    let pulled = false;
    route = () =>
      new Response(
        new ReadableStream(
          {
            pull: () => {
              pulled = true;
            }
          },
          { highWaterMark: 0 }
        ),
        { headers: { 'Content-Type': 'application/pdf' } }
      );
    expect(await failure(link)).toEqual({
      tag: 'NotAnArticle',
      message: "This link isn't a web page."
    });
    expect(pulled).toBe(false);
  });

  test('stops reading a direct body after 5 MiB', async () => {
    const chunk = new Uint8Array(64 * 1024).fill(0x61);
    let sent = 0;
    route = () =>
      html(
        new ReadableStream<Uint8Array>(
          {
            pull: (controller) => {
              if (sent >= 8 * 1024 * 1024) return controller.close();
              sent += chunk.byteLength;
              controller.enqueue(chunk);
            }
          },
          { highWaterMark: 0 }
        )
      );
    expect(await failure(link)).toEqual({
      tag: 'TooLarge',
      message: 'This page is too large to open.'
    });
    expect(sent).toBeLessThanOrEqual(5 * 1024 * 1024 + 2 * chunk.byteLength);
  });

  test.each([
    [400, 'FetchFailed', "This link can't be opened."],
    [413, 'TooLarge', 'This page is too large to open.'],
    [415, 'NotAnArticle', "This link isn't a web page."],
    [502, 'FetchFailed', "This page couldn't be loaded."],
    [504, 'FetchFailed', 'This page took too long to load.'],
    [500, 'FetchFailed', "Couldn't reach the article service."]
  ] as const)(
    'maps Worker status %i to its own message and ignores the body',
    async (status, tag, message) => {
      route = throughWorker((target) => {
        expect(target).toBe(ARTICLE);
        return Response.json({ error: 'Worker wording' }, { status });
      });
      expect(await failure(link)).toEqual({ tag, message });
    }
  );

  test('fails with NotAnArticle when the page has no article', async () => {
    route = throughWorker(() =>
      html('<!doctype html><html><body></body></html>')
    );
    expect(await failure(link)).toEqual({
      tag: 'NotAnArticle',
      message: 'This page has no article to read.'
    });
  });

  test('fails with NotAnArticle for a direct HTML response with no body', async () => {
    route = () =>
      new Response(null, {
        status: 200,
        headers: { 'Content-Type': 'text/html' }
      });
    expect(await failure(link)).toEqual({
      tag: 'NotAnArticle',
      message: 'This page has no article to read.'
    });
  }, 2_000);

  test('fails with FetchFailed when the Worker is unreachable', async () => {
    route = corsBlocked;
    expect(await failure(link)).toEqual({
      tag: 'FetchFailed',
      message: "Couldn't reach the article service."
    });
  });
});
