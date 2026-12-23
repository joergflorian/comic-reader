// Service Worker: legt die App (nicht die Comics!) für den Offline-Start ab.
// Strategie: App-Code zuerst aus dem Netz (max. 3 s, sonst Cache), damit Updates sofort ankommen; Bibliotheken und Icons aus dem Cache.
const CACHE = 'comicreader-1.0.47-rc';
const ASSETS = [
  './', 'index.html', 'styles.css', 'manifest.webmanifest',
  'src/app.js', 'src/reader.js', 'src/archive.js', 'src/rar5.js', 'src/db.js', 'src/debug.js', 'src/series.js', 'src/dom.js', 'src/icons.js', 'src/backup.js',
  'src/rename.js', 'src/version.js', 'src/platform.js', 'src/folder.js', 'src/history.js',
  'vendor/zip.min.js', 'vendor/libarchive.js', 'vendor/worker-bundle.js', 'vendor/libarchive.wasm',
  'vendor/pdf.min.mjs', 'vendor/pdf.worker.min.mjs',
  'icons/icon-192.png', 'icons/icon-512.png', 'icons/apple-touch-icon.png', 'icons/icon-maskable-512.png',
];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(ASSETS.map(u => new Request(u, { cache: 'reload' })))).then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys().then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim()));
});

self.addEventListener('fetch', e => {
  const req = e.request;
  const url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== location.origin) return;
  const stable = /\/(vendor|icons)\//.test(url.pathname);
  e.respondWith(
    caches.open(CACHE).then(async cache => {
      const cached = await cache.match(req, { ignoreSearch: true });
      if (stable && cached) return cached;
      const net = fetch(req, { cache: 'no-cache' }).then(res => {
        if (res.ok) { cache.put(req, res.clone()); return res; }
        if (cached) throw new Error('HTTP ' + res.status);          // Fehlerseite (503, 404 beim Deploy) darf die intakte Kopie nicht ersetzen
        return res;
      });
      if (!cached) return net.catch(() => (req.mode === 'navigate' ? cache.match('index.html') : Response.error()));
      const timeout = new Promise((_, rej) => setTimeout(rej, 3000));
      return Promise.race([net, timeout]).catch(() => cached);
    }));
});
