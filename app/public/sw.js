// Shows notifications, and keeps a copy of the app's own files so it opens without internet.
// Anything from another address (Supabase) is never touched or stored.
const CACHE = 'loopy-shell';
const HOME = new URL('./', self.registration.scope).href;
const ASSETS = new URL('./assets/', self.registration.scope).href;
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

async function keepPage(response) {
  const cache = await caches.open(CACHE);
  const html = await response.clone().text();
  const wanted = [...html.matchAll(/(?:src|href)="([^"]*assets\/[^"]+)"/g)].map((m) => new URL(m[1], HOME).href);
  const saved = (await cache.keys()).map((r) => r.url);
  const missing = wanted.filter((url) => !saved.includes(url));
  await cache.addAll(missing);
  await cache.put(HOME, response);
  // A new build: the old build's files are not needed any more.
  if (missing.length) for (const url of saved) if (url.startsWith(ASSETS) && !wanted.includes(url)) await cache.delete(url);
}

self.addEventListener('install', (event) => {
  self.skipWaiting();
  // Failing to save a copy must not stop notifications from working.
  event.waitUntil(fetch(HOME, { cache: 'no-cache' }).then((r) => (r.ok ? keepPage(r) : undefined)).catch(() => {}));
});

self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  if (request.mode === 'navigate' && request.url.split(/[?#]/)[0] === HOME) {
    event.respondWith((async () => {
      try {
        const response = await fetch(request);
        if (response.ok) event.waitUntil(keepPage(response.clone()).catch(() => {}));
        return response;
      } catch (error) {
        const saved = await caches.match(HOME);
        if (saved) return saved;
        throw error;
      }
    })());
  } else if (request.url.startsWith(ASSETS)) {
    // File names change with every build, so a saved one is never out of date.
    event.respondWith((async () => {
      const saved = await caches.match(request.url);
      if (saved) return saved;
      const response = await fetch(request);
      if (response.ok) {
        const copy = response.clone();
        event.waitUntil(caches.open(CACHE).then((cache) => cache.put(request.url, copy)).catch(() => {}));
      }
      return response;
    })());
  }
});

self.addEventListener('push', (event) => {
  let data = {};
  try { data = event.data?.json() ?? {}; } catch { /* still show something: iPhones require it */ }
  const runId = UUID.test(data.runId) ? data.runId : null;
  event.waitUntil(self.registration.showNotification(String(data.title || 'Loopy'), {
    body: String(data.body || 'Your run has news.'),
    icon: new URL('icon-192.png', HOME).href,
    tag: runId ?? 'loopy',
    data: { runId },
  }));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const runId = event.notification.data?.runId;
  const hash = runId ? `#/run/${runId}` : '#/';
  event.waitUntil((async () => {
    const open = (await self.clients.matchAll({ type: 'window' })).find((c) => c.url.startsWith(HOME));
    if (!open) return self.clients.openWindow(HOME + hash);
    open.postMessage({ type: 'open', hash });
    return open.focus();
  })());
});
