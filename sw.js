// Guarda la app para que abra sin señal. Solo toca sus propias copias ("pozos-").
const COPIA = 'pozos-1';
const LEAFLET = 'https://unpkg.com/leaflet@1.9.4/dist/';
const ARCHIVOS = ['./', 'app.js', 'manifest.webmanifest', 'icono.svg', LEAFLET + 'leaflet.js', LEAFLET + 'leaflet.css'];
self.addEventListener('install', e => e.waitUntil(caches.open(COPIA).then(c => c.addAll(ARCHIVOS)).then(() => self.skipWaiting())));
self.addEventListener('activate', e => e.waitUntil(caches.keys()
  .then(ks => Promise.all(ks.filter(k => k.startsWith('pozos-') && k !== COPIA).map(k => caches.delete(k))))
  .then(() => self.clients.claim())));
self.addEventListener('fetch', e => {
  const u = e.request.url;
  if (e.request.method !== 'GET') return;
  if (u.startsWith(LEAFLET)) { e.respondWith(caches.match(u).then(r => r || fetch(e.request))); return; }
  if (!u.startsWith(self.registration.scope)) return;
  e.respondWith(fetch(e.request).then(r => {
    if (r.ok) { const k = r.clone(); caches.open(COPIA).then(c => c.put(e.request, k)); }
    return r;
  }).catch(() => caches.match(e.request, { ignoreSearch: true }).then(r => r || caches.match('./'))));
});
