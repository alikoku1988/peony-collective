// Peony paneli: yüklenebilir uygulama (PWA). Veri her zaman ağdan gelir; çevrimdışıyken yalnızca ana sayfa kabuğu açılır.
const CACHE = 'peony-shell-v2';
self.addEventListener('install', e => { self.skipWaiting(); e.waitUntil(caches.open(CACHE).then(c => c.add('/')).catch(() => {})); });
self.addEventListener('activate', e => { e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET' || new URL(req.url).pathname.startsWith('/api') || new URL(req.url).pathname.startsWith('/webhook')) return;
  e.respondWith(fetch(req).then(r => { if (req.mode === 'navigate') { const c = r.clone(); caches.open(CACHE).then(ch => ch.put('/', c)); } return r; }).catch(() => caches.match(req.mode === 'navigate' ? '/' : req)));
});
self.addEventListener('push', e => {
  let d = {}; try { d = e.data.json(); } catch (x) {}
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(cs => {
    if (cs.some(c => c.visibilityState === 'visible' && c.focused)) return; // panel açık ve önde: uygulama içi bildirim yeterli
    return self.registration.showNotification(d.title || 'Peony Collective', { body: d.body || 'Yeni WhatsApp mesajınız var', icon: '/icon-192.png', badge: '/icon-192.png', tag: d.tag || 'peony', renotify: true, data: { url: d.url || '/#incoming' } });
  }));
});
self.addEventListener('notificationclick', e => { e.notification.close(); const url = (e.notification.data && e.notification.data.url) || '/#incoming'; e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(cs => { if (cs.length) { cs[0].postMessage({ type: 'open-incoming' }); return cs[0].focus(); } return self.clients.openWindow(url); })); });
