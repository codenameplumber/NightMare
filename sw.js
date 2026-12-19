// Oracle of Omaha — the app's background worker. It keeps a copy of the app's own files so it opens fast and installs
// as an app, and it shows the alert notifications (a phone needs them to come from here). Prices always come live
// from Deriv; nothing about prices is kept here.
const CACHE = 'oo-shell-1.36.2';
const SHELL = ['./', 'index.html', 'style.css?v=1.36.2', 'setup.js?v=1.36.2', 'marks.js?v=1.36.2', 'app.js?v=1.36.2', 'deriv-api.js?v=1.36.2', 'manifest.webmanifest', 'icons/icon-192.png', 'icons/icon-512.png'];

self.addEventListener('install', (e) => {
    e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
    e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
// the app's files: the network first (so an update shows at once), the saved copy when offline
self.addEventListener('fetch', (e) => {
    const u = new URL(e.request.url);
    if (e.request.method !== 'GET' || u.origin !== self.location.origin) return;
    e.respondWith(fetch(e.request).then((r) => {
        if (r.ok) { const copy = r.clone(); caches.open(CACHE).then((c) => c.put(e.request, copy)); }
        return r;
    }).catch(() => caches.match(e.request).then((r) => r || caches.match('index.html'))));
});
// tapping a notification opens the app on its alerts
self.addEventListener('notificationclick', (e) => {
    e.notification.close();
    e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((cs) => {
        for (const c of cs) { c.postMessage({ type: 'open-alerts', tag: e.notification.tag }); if ('focus' in c) return c.focus(); }
        return self.clients.openWindow('./');
    }));
});
