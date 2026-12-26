// Network first so updates arrive at once; the cached copy is used offline.
const C = 'hisaab-16';
const SHELL = ['./', 'index.html', 'style.css', 'app.js', 'store.js', 'report.js', 'motion.js', 'strip.js', 'help.js', 'config.js', 'manifest.webmanifest', 'icons/192.png', 'icons/512.png'];
const full = p => new URL(p, self.location).href;
self.addEventListener('install', e => e.waitUntil(caches.open(C).then(c => c.addAll(SHELL)).then(() => self.skipWaiting())));
self.addEventListener('activate', e => e.waitUntil(caches.keys().then(k => Promise.all(k.filter(n => n.startsWith('hisaab-') && n !== C).map(n => caches.delete(n)))).then(() => self.clients.claim())));
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url), key = u.origin + u.pathname;
  if (e.request.method !== 'GET' || !SHELL.some(p => full(p) === key)) return;
  e.respondWith(fetch(key, { cache: 'no-cache' }).then(r => {
    if (r.ok) { const copy = r.clone(); e.waitUntil(caches.open(C).then(c => c.put(key, copy))); }
    return r;
  }).catch(() => caches.match(key)));
});
