import { version } from '$app/env';
import { assets, immutable } from '$app/manifest';
import { self } from '$app/service-worker';

const PREFIX = 'clausewise-';
const CACHE = `${PREFIX}${version}`;
const root = new URL('./', self.location.href);
const shell = root.pathname;

const isHostMetadata = (path: string) => path.startsWith('.');

const precached = new Set([
  shell,
  ...[...immutable, ...assets]
    .map(({ path }) => path)
    .filter((path) => !isHostMetadata(path))
    .map((path) => new URL(path, root).pathname)
]);

const cachedPath = (request: Request) => {
  if (request.method !== 'GET') return null;
  const url = new URL(request.url);
  if (url.origin !== root.origin) return null;
  if (precached.has(url.pathname)) return url.pathname;
  return request.mode === 'navigate' && url.pathname.startsWith(shell)
    ? shell
    : null;
};

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE).then((cache) => cache.addAll([...precached]))
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key.startsWith(PREFIX) && key !== CACHE)
            .map((key) => caches.delete(key))
        )
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const path = cachedPath(event.request);
  if (path === null) return;
  event.respondWith(
    caches.match(path).then((cached) => cached ?? fetch(event.request))
  );
});
