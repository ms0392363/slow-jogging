/* Service Worker for 寶貝老婆專屬超慢跑 (Network-First for App Shell, Cache-First for Static Sprites/Icons) */
const CACHE_NAME = 'slowjog-cache-v20261210c';
const SHELL_ASSETS = [
  './',
  './index.html',
  './manifest.json',
  './icon.svg',
  './css/style.css?v=20261210c',
  './js/data.js?v=20261210c',
  './js/storage.js?v=20261210c',
  './js/qr.js?v=20261210c',
  './js/cloud-sync.js?v=20261210c',
  './js/audio.js?v=20261210c',
  './js/app.js?v=20261210c',
  './assets/icons/apple-touch-icon.png',
  './assets/icons/icon-192.png',
  './assets/icons/icon-512.png'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => cache.addAll(SHELL_ASSETS).catch(() => {}))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((k) => k.startsWith('slowjog-cache-') && k !== CACHE_NAME)
            .map((k) => caches.delete(k))
        )
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  let url;
  try {
    url = new URL(req.url);
  } catch {
    return;
  }

  // Never intercept cross-origin API calls (Cloudflare Worker sync, Google Fonts handled by browser)
  if (url.origin !== self.location.origin) return;
  if (url.pathname.includes('/api/')) return;

  const isAssetImage =
    url.pathname.includes('/assets/') &&
    /\.(png|jpg|jpeg|webp|svg|gif)$/i.test(url.pathname);

  if (isAssetImage) {
    // Cache-First for versioned sprite/icon assets
    event.respondWith(
      caches.match(req).then((cached) => {
        if (cached) return cached;
        return fetch(req)
          .then((res) => {
            if (res && res.ok) {
              const copy = res.clone();
              caches.open(CACHE_NAME).then((c) => c.put(req, copy)).catch(() => {});
            }
            return res;
          })
          .catch(() => cached);
      })
    );
    return;
  }

  // Network-First for HTML / CSS / JS / manifest so updates sync immediately on both PC & iPhone PWA
  event.respondWith(
    fetch(req)
      .then((res) => {
        if (res && res.ok) {
          const copy = res.clone();
          caches.open(CACHE_NAME).then((c) => c.put(req, copy)).catch(() => {});
        }
        return res;
      })
      .catch(() => caches.match(req).then((cached) => cached || caches.match('./index.html')))
  );
});
