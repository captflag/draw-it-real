// Offline support. Network first, so an online visit always gets the newest version;
// the saved copy is only used when there is no connection. Drawing in the air still needs to be online.
const CACHE = 'draw-it-real-v3';
const SHELL = ['./', 'index.html', 'app.js', 'core.js', 'scene.js', 'media.js', 'manifest.webmanifest', 'icon-180.png', 'icon-512.png',
  'vendor/three.module.js', 'vendor/addons/objects/MarchingCubes.js', 'vendor/BagelFatOne-latin.woff2'];
self.addEventListener('install', e => e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting())));
// drop copies kept by older versions of this app (and only this app: other sites on the same address keep theirs)
self.addEventListener('activate', e => e.waitUntil(
  caches.keys().then(keys => Promise.all(keys.filter(k => k.startsWith('draw-it-real-') && k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim())));
self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  const plain = url.origin + url.pathname;              // one saved copy per file, whatever is after the "?"
  e.respondWith(
    fetch(e.request).then(fresh => {
      if (fresh.ok) { const copy = fresh.clone(); e.waitUntil(caches.open(CACHE).then(c => c.put(plain, copy))); }
      return fresh;
    }).catch(() => caches.open(CACHE).then(c => c.match(plain)).then(saved => saved || Response.error()))
  );
});
