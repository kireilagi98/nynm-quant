/* NYNM Quant M15 Scanner — Trading-Safe PWA Service Worker
 * Rules:
 *  - /api/* is STRICTLY Network-Only (never cache live Binance prices/signals).
 *  - Navigation (HTML) is Network-First with cached app-shell fallback when offline.
 *  - Hashed /assets/* and /icons/* are Cache-First for instant standalone launch.
 */

const CACHE_NAME = 'nynm-pwa-dev';
const PRECACHE_URLS = [
  '/',
  '/manifest.webmanifest',
  '/favicon.svg',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
  '/icons/apple-touch-icon.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) =>
        Promise.allSettled(
          PRECACHE_URLS.map((url) =>
            cache.add(new Request(url, { cache: 'reload' })).catch(() => undefined),
          ),
        ),
      ),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((k) => k.startsWith('nynm-pwa-') && k !== CACHE_NAME)
            .map((k) => caches.delete(k)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  // 1. Live trading APIs: NEVER cache — strictly network-only with clean offline JSON error
  if (url.pathname.startsWith('/api/')) {
    event.respondWith(
      fetch(req, { cache: 'no-store' }).catch(
        () =>
          new Response(
            JSON.stringify({
              error:
                'Sedang offline — gagal menghubungi server NYNM / Binance. Plan Terkunci tetap tersimpan lokal.',
            }),
            {
              status: 503,
              headers: {
                'Content-Type': 'application/json; charset=utf-8',
                'Cache-Control': 'no-store',
              },
            },
          ),
      ),
    );
    return;
  }

  // 2. Service worker script itself: always hit network
  if (url.pathname === '/sw.js') return;

  // 3. Page navigation: Network-First so updates land immediately, offline falls back to cached shell
  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req)
        .then((res) => {
          if (res.ok) {
            const copy = res.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put('/', copy)).catch(() => undefined);
          }
          return res;
        })
        .catch(async () => {
          const cached = await caches.match('/');
          return (
            cached ||
            new Response('Offline — NYNM Quant app shell belum ter-cache.', {
              status: 503,
              headers: { 'Content-Type': 'text/plain; charset=utf-8' },
            })
          );
        }),
    );
    return;
  }

  // 4. Manifest: Network-First with cache fallback
  if (url.pathname === '/manifest.webmanifest') {
    event.respondWith(
      fetch(req)
        .then((res) => {
          if (res.ok) {
            const copy = res.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(req, copy)).catch(() => undefined);
          }
          return res;
        })
        .catch(
          async () =>
            (await caches.match(req)) ||
            new Response('{}', {
              status: 503,
              headers: { 'Content-Type': 'application/manifest+json; charset=utf-8' },
            }),
        ),
    );
    return;
  }

  // 5. Static hashed bundles, fonts, and icons: Cache-First with network backfill
  if (
    url.pathname.startsWith('/assets/') ||
    url.pathname.startsWith('/icons/') ||
    url.pathname === '/favicon.svg'
  ) {
    event.respondWith(
      caches.match(req).then((cached) => {
        if (cached) return cached;
        return fetch(req).then((res) => {
          if (res.ok && res.type === 'basic') {
            const copy = res.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(req, copy)).catch(() => undefined);
          }
          return res;
        });
      }),
    );
  }
});
