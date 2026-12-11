// Service worker: keeps a copy of the app files so it opens offline.
// Analogy: a pocket photocopy of the app. Bump VERSION whenever any file changes,
// so phones swap their old copy for the new one.
const VERSION = 'ft-v12';
const FILES = ['./', 'index.html', 'manifest.webmanifest', 'js/config.js', 'js/store.js', 'js/totals.js', 'js/uni.js', 'js/app.js',
  'data/seed-entries.json', 'icons/icon-192.png', 'icons/icon-512.png', 'icons/apple-touch-icon.png'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(FILES)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

// Network first (so updates show up), falling back to the saved copy when offline.
self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET' || new URL(e.request.url).origin !== location.origin) return;
  e.respondWith(
    // cache: 'no-cache' asks GitHub for the newest file every time, instead of the browser's 10-minute copy.
    // (A page-load request can't take options, so fetch it by its address instead.)
    fetch(e.request.mode === 'navigate' ? e.request.url : e.request, { cache: 'no-cache' }).then((res) => {
      const copy = res.clone();
      caches.open(VERSION).then((c) => c.put(e.request, copy));
      return res;
    }).catch(() => caches.match(e.request, { ignoreSearch: true }))
  );
});
