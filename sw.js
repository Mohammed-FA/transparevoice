// Offline support: every page and the CDN files it loads are cached, so the site opens without internet.
const CACHE = 'tv-v3'; // bump on every release so phones fetch the new pages
const SHELL = ['./', 'app.js', 'store.js', 'player.js', 'id3.js', 'split.js', 'styles.css', 'icons.svg', 'manifest.json', 'music.html', 'history.html',
  'web/favicon.png', 'web/apple-touch-icon.png', 'web/icon-192.png', 'web/icon-512.png'];

self.oninstall = (e) => { self.skipWaiting(); e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL))); };
self.onactivate = (e) => e.waitUntil(
  caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim())
);

self.onfetch = (e) => {
  // API calls and Supabase data must be live, never cached
  if (e.request.method !== 'GET' || e.request.url.includes('/api/') || e.request.url.includes('supabase.co')) return;
  // stale-while-revalidate: cached copy opens instantly (and offline), fresh copy is stored for next time
  e.respondWith(caches.open(CACHE).then(async (c) => {
    const hit = await c.match(e.request, { ignoreSearch: true });
    const net = fetch(e.request)
      .then((r) => { if (r.ok || r.type === 'opaque') c.put(e.request, r.clone()); return r; })
      .catch(() => hit || Response.error());
    return hit || net;
  }));
};
