// Peony paneli: yüklenebilir uygulama (PWA). Veri her zaman ağdan gelir; çevrimdışıyken yalnızca ana sayfa kabuğu açılır.
const CACHE = 'peony-shell-v1';
self.addEventListener('install', e => { self.skipWaiting(); e.waitUntil(caches.open(CACHE).then(c => c.add('/')).catch(() => {})); });
self.addEventListener('activate', e => { e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET' || new URL(req.url).pathname.startsWith('/api') || new URL(req.url).pathname.startsWith('/webhook')) return;
  e.respondWith(fetch(req).then(r => { if (req.mode === 'navigate') { const c = r.clone(); caches.open(CACHE).then(ch => ch.put('/', c)); } return r; }).catch(() => caches.match(req.mode === 'navigate' ? '/' : req)));
});
self.addEventListener('notificationclick', e => { e.notification.close(); e.waitUntil(self.clients.matchAll({ type: 'window' }).then(cs => cs.length ? cs[0].focus() : self.clients.openWindow('/'))); });
