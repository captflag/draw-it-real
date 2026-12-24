// Offline support. Network first, so an online visit always gets the newest version;
// the saved copy is only used when there is no connection. Drawing in the air still needs to be online.
const CACHE = 'draw-it-real-v2';
const SHELL = ['./', 'index.html', 'app.js', 'core.js', 'scene.js', 'media.js', 'manifest.webmanifest', 'icon-180.png', 'icon-512.png',
  'vendor/three.module.js', 'vendor/addons/objects/MarchingCubes.js', 'vendor/BagelFatOne-latin.woff2'];
self.addEventListener('install', e => e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting())));
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET' || new URL(e.request.url).origin !== location.origin) return;
  e.respondWith(
    fetch(e.request).then(fresh => {
      if (fresh.ok) { const copy = fresh.clone(); caches.open(CACHE).then(c => c.put(e.request, copy)); }
      return fresh;
    }).catch(() => caches.match(e.request, { ignoreSearch: true }).then(saved => saved || Response.error()))
  );
});
