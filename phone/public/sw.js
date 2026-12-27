// Keeps the whole app on the phone, so it opens with every radio switched off.
const CACHE = 'countersign-1';
const FILES = ['./', 'manifest.webmanifest', 'icon.svg', 'icon.png'];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(FILES)));
  self.skipWaiting();
});

self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

// Saved copy only. The app never quietly replaces itself with a newer download.
self.addEventListener('fetch', (event) => {
  event.respondWith(
    caches.match(event.request, { ignoreSearch: true }).then((saved) => saved ?? fetch(event.request)),
  );
});
