/* Reflow Reader service worker: offline shell + share target.
   Bump VERSION when you change index.html so installed copies refresh. */
const VERSION = 'v12';
const SHELL = 'reader-shell-' + VERSION;
const FONTS = 'reader-fonts'; // downloaded Google Fonts; never purged on updates
const LIB = 'reader-lib'; // user's saved PDFs; never purged on updates
const CDN = 'reader-cdn'; // pdf.js and pdf-lib; never purged on updates, so an update made without a connection can't lose them
const PDFJS = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/';
const SHELL_FILES = ['./', './index.html', './manifest.webmanifest', './icon-192.png', './icon-512.png'];
const PDFLIB = 'https://cdnjs.cloudflare.com/ajax/libs/pdf-lib/1.17.1/pdf-lib.min.js';
const CDN_FILES = [PDFJS + 'pdf.min.js', PDFJS + 'pdf.worker.min.js', PDFLIB];

// Fetch a library with CORS (so the copy is readable and ok), and keep it in the permanent cache.
async function fetchLib(u) {
  const cache = await caches.open(CDN);
  if (await cache.match(u)) return;
  try { const r = await fetch(u, { mode: 'cors' }); if (r.ok) await cache.put(u, r); } catch (e) {}
}

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(SHELL);
    await cache.addAll(SHELL_FILES);
    // the libraries are best-effort: a failure here must not block installation
    await Promise.all(CDN_FILES.map(fetchLib));
    self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    for (const k of await caches.keys()) {
      if (k.startsWith('reader-shell-') && k !== SHELL) await caches.delete(k);
    }
    // pull in anything that is still missing (old versions kept their libraries in the shell cache)
    for (const u of CDN_FILES) {
      if (await caches.match(u)) continue;
      await fetchLib(u);
    }
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  const url = new URL(req.url);

  // PDF shared to the installed app from Android's share sheet
  if (req.method === 'POST' && url.pathname.endsWith('/share-target')) {
    event.respondWith((async () => {
      try {
        const fd = await req.formData();
        const f = fd.get('pdf');
        if (f && f.size) {
          const cache = await caches.open(LIB);
          await cache.put(new URL('__shared', self.registration.scope).href, new Response(f, {
            headers: {
              'Content-Type': 'application/pdf',
              'X-Filename': encodeURIComponent(f.name || 'shared.pdf'),
              'X-Size': String(f.size)
            }
          }));
        }
      } catch (e) {}
      return Response.redirect(new URL('./?shared=1', self.registration.scope).href, 303);
    })());
    return;
  }

  if (req.method !== 'GET') return;

  // pdf.js from the CDN: cache first
  if (CDN_FILES.includes(req.url)) {
    event.respondWith((async () => {
      const hit = await caches.match(req.url);
      if (hit) return hit;
      // a <script> tag asks without CORS, which gives an unreadable (opaque) reply that can't be cached;
      // ask again with CORS so the library is kept for offline use
      try {
        const res = await fetch(req.url, { mode: 'cors' });
        if (res.ok) { try { await (await caches.open(CDN)).put(req.url, res.clone()); } catch (e) {} }
        return res;
      } catch (e) { return fetch(req); }
    })());
    return;
  }

  // Google Fonts (stylesheet + font files): cache after first use so reading fonts work offline
  if (url.hostname === 'fonts.googleapis.com' || url.hostname === 'fonts.gstatic.com') {
    event.respondWith((async () => {
      const cache = await caches.open(FONTS);
      const hit = await cache.match(req);
      if (hit) {
        if (url.hostname === 'fonts.googleapis.com') {
          event.waitUntil(fetch(req).then((r) => { if (r && (r.ok || r.type === 'opaque')) cache.put(req, r); }).catch(() => {}));
        }
        return hit;
      }
      const res = await fetch(req);
      try { if (res && (res.ok || res.type === 'opaque')) await cache.put(req, res.clone()); } catch (e) {}
      return res;
    })());
    return;
  }

  // App shell: cached copy now, refreshed in the background
  if (url.origin === location.origin) {
    event.respondWith((async () => {
      const cache = await caches.open(SHELL);
      const cached = await cache.match(req, { ignoreSearch: true });
      const refresh = fetch(req).then((res) => {
        if (res && res.ok) cache.put(req, res.clone());
        return res;
      }).catch(() => null);
      if (cached) { event.waitUntil(refresh); return cached; }
      const res = await refresh;
      if (res) return res;
      if (req.mode === 'navigate') return (await cache.match('./index.html')) || Response.error();
      return Response.error();
    })());
  }
});
