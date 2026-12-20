// Offline support: every page and the CDN files it loads are cached, so the site opens without internet.
const CACHE = 'tv-v6'; // bump on every release so phones fetch the new pages
const SHELL = ['./', 'app.js', 'store.js', 'player.js', 'id3.js', 'split.js', 'styles.css', 'icons.svg', 'manifest.json', 'music.html', 'history.html',
  'web/favicon.png', 'web/apple-touch-icon.png', 'web/icon-192.png', 'web/icon-512.png'];

// cache: 'reload' skips the browser's HTTP cache, so the offline copy is really the new version
self.oninstall = (e) => { self.skipWaiting(); e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL.map((u) => new Request(u, { cache: 'reload' }))))); };
self.onactivate = (e) => e.waitUntil(
  caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim())
);

self.onfetch = (e) => {
  // API calls must be live, never cached
  if (e.request.method !== 'GET' || e.request.url.includes('/api/')) return;
  const own = new URL(e.request.url).origin === location.origin;
  e.respondWith(caches.open(CACHE).then(async (c) => {
    const hit = await c.match(e.request, { ignoreSearch: true });
    // fonts and libraries from CDNs never change: the cached copy is enough
    if (hit && !own) return hit;
    // the app's own files: newest from the network when online (so updates show at once), saved copy when offline
    try {
      // no-cache: ask the server every time (cheap when unchanged); GitHub Pages lets browsers keep files 10 minutes otherwise
      const r = own ? await fetch(e.request.url, { cache: 'no-cache', credentials: 'same-origin' }) : await fetch(e.request);
      if (r.ok || r.type === 'opaque') c.put(e.request, r.clone());
      return r;
    } catch {
      return hit || Response.error();
    }
  }));
};
