// Service worker: makes the app installable and lets it open with no signal (e.g. on a plane).
// Everything is network-first, so a deploy shows up on the next load. A copy of each good GET
// response is kept and served when the network fails or takes too long. Writes (POST/PUT/DELETE) are never
// touched. The app deletes the data cache on sign-out (DATA_CACHE in app.js must match).
const SHELL_CACHE = 'ttb-shell-v6';
const DATA_CACHE = 'ttb-data';
const NETWORK_WAIT_MS = 3000;
// After one request times out, the next ones (app.js, then the trip data...) don't each wait again:
// they use the saved copy at once for a while. Any good network answer ends this.
const SLOW_MS = 30000;
let slowUntil = 0;
const SHELL = ['/', '/theme.js', '/app.css', '/app.js', '/cruise-data.js', '/reports.js', '/inbox.js', '/brand.js', '/icons/icon-192.png', '/fonts/big-shoulders-display-latin-800-normal.woff2', '/fonts/figtree-latin-wght-normal.woff2', '/fonts/dm-mono-latin-500-normal.woff2'];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(SHELL_CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== SHELL_CACHE && k !== DATA_CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  const url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== self.location.origin) return;
  if (url.pathname === '/sw.js') return;

  const isApi = url.pathname.startsWith('/api/');
  const cacheName = isApi ? DATA_CACHE : SHELL_CACHE;
  // Page loads (any hash route) all fall back to the cached app shell.
  const key = req.mode === 'navigate' ? '/' : req;

  const fromCache = () => caches.open(cacheName).then((c) => c.match(key));
  const network = fetch(req).then((res) => {
    if (res.ok && res.type === 'basic') {
      const copy = res.clone();
      event.waitUntil(caches.open(cacheName).then((c) => c.put(key, copy)));
    }
    slowUntil = 0;
    return res;
  });
  event.waitUntil(network.catch(() => {}));

  event.respondWith(
    new Promise((resolve) => {
      let done = false;
      const finish = (res) => { if (!done && res) { done = true; resolve(res); } };
      // A bad signal can leave a request hanging rather than failing: after a few seconds, show
      // the saved copy if there is one, and let the network answer refresh the cache in the background.
      const wait = Date.now() < slowUntil ? 0 : NETWORK_WAIT_MS;
      const timer = setTimeout(
        () =>
          fromCache().then((hit) => {
            if (hit && !done) slowUntil = Date.now() + SLOW_MS;
            finish(hit);
          }),
        wait,
      );
      network
        .then((res) => { clearTimeout(timer); finish(res); })
        .catch(() => { clearTimeout(timer); fromCache().then((hit) => finish(hit || Response.error())); });
    }),
  );
});
