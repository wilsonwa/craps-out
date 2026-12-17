const CACHE = 'craps-v38-games';
const ASSETS = [
  '.',
  'index.html',
  'styles.css',
  'save-config.js',
  'save.js',
  'craps-engine.js',
  'app.js',
  'hub.js',
  'blackjack.css',
  'blackjack-engine.js',
  'blackjack.js',
  'roulette.css',
  'roulette-engine.js',
  'roulette.js',
  'baccarat.css',
  'baccarat-engine.js',
  'baccarat.js',
  'holdem.css',
  'holdem-engine.js',
  'holdem.js',
  'vpoker.css',
  'vpoker-engine.js',
  'vpoker.js',
  'ultimatex.css',
  'ultimatex.js',
  'uth.css',
  'uth-engine.js',
  'uth.js',
  'manifest.json',
  'icons/icon.svg',
  'icons/icon-192.png',
  'icons/icon-512.png',
];

self.addEventListener('install', e => {
  // cache: 'reload' skips the browser's HTTP cache (GitHub Pages sends max-age=600)
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(ASSETS.map(u => new Request(u, { cache: 'reload' })))));
  self.skipWaiting();
});

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys().then(keys =>
      Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k)))
    )
  );
  self.clients.claim();
});

// Network-first, so updates show immediately, but never wait long for it:
// if the network has not answered within NET_WAIT_MS (weak signal), show the
// saved copy at once and let the download finish in the background, where it
// refreshes the cache for the next launch. Offline falls back to the cache.
// Only same-origin app files are cached; tests/ is never cached. Requests to
// the save server (another origin, and anything under /v1/) are never touched:
// they go straight to the network so a sync can never be served from cache.
const NET_WAIT_MS = 1200;

self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET') return;
  const url = new URL(e.request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.indexOf('/tests/') !== -1) return;
  if (url.pathname.indexOf('/v1/') !== -1) return;

  const cached = () =>
    caches.match(e.request, { ignoreSearch: true })
      .then(r => r || (e.request.mode === 'navigate' ? caches.match('index.html') : undefined));

  // no-cache: always ask GitHub Pages (a cheap 304 when nothing changed), so a
  // new version is never held back by the 10-minute HTTP cache. A navigation
  // request cannot be copied with options, so fetch its URL instead.
  const fresh = e.request.mode === 'navigate'
    ? fetch(e.request.url, { cache: 'no-cache', credentials: 'same-origin' })
    : fetch(e.request, { cache: 'no-cache' });
  const network = fresh.then(resp => {
    // e.g. /craps-out -> /craps-out/: a followed redirect cannot answer a navigation
    if (resp.redirected && e.request.mode === 'navigate') return Response.redirect(resp.url, 302);
    if (resp && resp.ok && resp.type === 'basic') {
      const copy = resp.clone();
      e.waitUntil(caches.open(CACHE).then(c => c.put(e.request, copy)).catch(() => {}));
    }
    return resp;
  });

  e.respondWith(new Promise((resolve, reject) => {
    let done = false;
    const finish = r => { if (!done) { done = true; clearTimeout(timer); resolve(r); } };
    // slow network: use the saved copy if there is one, otherwise keep waiting
    const timer = setTimeout(() => cached().then(r => { if (r) finish(r); }), NET_WAIT_MS);
    network.then(finish, () =>
      cached().then(r => { if (r) finish(r); else if (!done) { done = true; reject(new TypeError('offline')); } })
    );
  }));
  e.waitUntil(network.catch(() => {}));
});
