/* TOC service worker v119 */
const CACHE = 'toc-v100';
const ASSETS = ['./', './index.html', './styles.css?v=3', './bundle.js?v=26', './links.js?v=6', './player-bridge.js?v=124', './manifest.webmanifest', './icon-192.png', './icon-512.png', './apple-touch-icon.png'];
self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(ASSETS)).then(() => self.skipWaiting()).catch(() => {}));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET') return;
  const url = new URL(e.request.url);
  if (url.origin !== location.origin) return; // streams vêm da net
  if (url.pathname.startsWith('/api/')) return; // API sempre rede — nunca cachear
  /* áudio do catálogo: sempre rede (Range/seek); nunca guardar MP3 no Cache Storage */
  if (url.pathname.startsWith('/catalog/') || /\.(mp3|wav|ogg|m4a|aac|flac)$/i.test(url.pathname)) return;
  // Navegação: tenta rede primeiro, cai para cache. Se a rede (Render a dormir)
  // demorar mais de 3.5s, abre já o cache e actualiza em segundo plano.
  if (e.request.mode === 'navigate') {
    e.respondWith(new Promise((resolve) => {
      let done = false;
      const cached = caches.match('./index.html');
      const fallback = () => cached.then((c) => { if (c && !done) { done = true; resolve(c); } });
      const timer = setTimeout(fallback, 3500);
      fetch(e.request).then((res) => {
        const copy = res.clone();
        caches.open(CACHE).then((c) => c.put('./index.html', copy)).catch(() => {});
        if (!done) { done = true; clearTimeout(timer); resolve(res); }
      }).catch(() => {
        clearTimeout(timer);
        if (!done) cached.then((c) => { done = true; resolve(c || Response.error()); });
      });
    }));
    return;
  }
  e.respondWith(
    caches.match(e.request, { ignoreSearch: false }).then((hit) => hit || fetch(e.request).then((res) => {
      if (!res || !res.ok || res.type === 'opaque') return res;
      const copy = res.clone();
      caches.open(CACHE).then((c) => c.put(e.request, copy)).catch(() => {});
      return res;
    }).catch(() => caches.match(e.request)))
  );
});
