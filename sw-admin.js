// Service worker for the admin PWA (scope /admin). Only handles push alerts
// for the WhatsApp inbox — no offline caching, so the admin always loads fresh.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));

self.addEventListener('push', e => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch { d = { title: 'StayDekho', body: e.data && e.data.text() }; }
  e.waitUntil(self.registration.showNotification(d.title || 'StayDekho', {
    body: d.body || '',
    tag: d.tag || 'wa',
    renotify: true,
    icon: '/images/icons/admin-192.png',
    badge: '/images/icons/admin-192.png',
    data: { url: d.url || '/admin.html#wa' },
  }));
});

self.addEventListener('notificationclick', e => {
  e.notification.close();
  const url = new URL(e.notification.data?.url || '/admin.html#wa', self.location.origin).href;
  e.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const admin = wins.find(w => new URL(w.url).pathname.startsWith('/admin'));
    // Open the chat in the already-open admin tab without reloading it.
    if (admin) { await admin.focus(); admin.postMessage({ type: 'wa-open', url }); return null; }
    return self.clients.openWindow(url);
  })());
});
