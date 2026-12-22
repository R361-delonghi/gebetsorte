// Service Worker: App offline nutzbar machen.
// Strategie: zuerst Netz (immer aktuell), bei fehlender Verbindung aus dem Cache.
// Kartenkacheln und Routen werden nicht zwischengespeichert.
const CACHE = 'gebetsorte-v4';
const SHELL = [
  './', 'index.html', 'css/app.css',
  'js/app.js', 'js/i18n.js', 'js/prayer.js', 'js/util.js', 'js/icons.js', 'js/hours.js',
  'js/routing.js', 'js/geo.js', 'js/mapview.js', 'js/sheet.js',
  'config/settings.json', 'locales/de.json', 'data/berlin.json', 'manifest.webmanifest',
  'icons/icon.svg', 'icons/icon-192.png',
  'vendor/maplibre/maplibre-gl.js', 'vendor/maplibre/maplibre-gl.css', 'vendor/adhan/adhan.umd.min.js',
  'vendor/inter/inter-latin-wght-normal.woff2', 'vendor/inter/inter-latin-ext-wght-normal.woff2',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== self.location.origin) return;
  e.respondWith(
    fetch(e.request)
      .then((res) => {
        if (res.ok) {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put(e.request, copy));
        }
        return res;
      })
      .catch(() => caches.match(e.request, { ignoreSearch: true })
        .then((r) => r || (e.request.mode === 'navigate' ? caches.match('index.html') : Response.error()))),
  );
});
