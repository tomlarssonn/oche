/* Oche service worker: keeps the app working offline. Bump VERSION on every release. */
const VERSION = 'oche-0.10.19';
const FILES = ['./', 'index.html', 'js/core.js', 'js/vision.js', 'js/link.js', 'js/peerjs.min.js', 'js/app.js', 'manifest.webmanifest',
  'icons/icon-192.png', 'icons/icon-512.png', 'icons/apple-touch-icon.png', 'icons/maskable-512.png'];
self.addEventListener('install', e => { e.waitUntil(caches.open(VERSION).then(c => c.addAll(FILES)).then(() => self.skipWaiting())); });
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== VERSION).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
// Network first (so updates arrive when online), cache as the offline fallback.
self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET' || new URL(e.request.url).origin !== location.origin) return;
  if (new URL(e.request.url).pathname.endsWith('version.json')) return;   // always straight from the network
  // 'no-cache' asks GitHub for the current file every time, so a fresh page never runs with an old script
  e.respondWith(fetch(new Request(e.request, { cache: 'no-cache' })).then(r => { const copy = r.clone(); caches.open(VERSION).then(c => c.put(e.request, copy)); return r; })
    .catch(() => caches.match(e.request, { ignoreSearch: true }).then(r => r || caches.match('index.html'))));
});
