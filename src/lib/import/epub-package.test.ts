import { expect, test } from 'bun:test';
import { readingOrder, type ManifestItem } from './epub-package';

const xhtml = (href: string): ManifestItem => ({
  href,
  mediaType: 'application/xhtml+xml'
});

test('follows spine order, not manifest order, and resolves paths from the OPF', () => {
  const manifest = new Map([
    ['ch2', xhtml('text/chapter%202.xhtml')],
    ['ch1', xhtml('../shared/chapter1.xhtml#start')],
    ['cover', xhtml('cover.xhtml')]
  ]);
  const spine = [
    { idref: 'cover', linear: false },
    { idref: 'ch1', linear: true },
    { idref: 'ch2', linear: true }
  ];
  expect(readingOrder('OEBPS/content.opf', manifest, spine)).toEqual([
    'shared/chapter1.xhtml',
    'OEBPS/text/chapter 2.xhtml'
  ]);
});

test('skips spine items that are missing or not XHTML', () => {
  const manifest = new Map([
    ['image', { href: 'plate.svg', mediaType: 'image/svg+xml' }],
    ['text', xhtml('text.xhtml')]
  ]);
  const spine = [
    { idref: 'image', linear: true },
    { idref: 'gone', linear: true },
    { idref: 'text', linear: true }
  ];
  expect(readingOrder('content.opf', manifest, spine)).toEqual(['text.xhtml']);
});
