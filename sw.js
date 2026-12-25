/* TOC service worker v145 */
const CACHE = 'toc-v126';
const ASSETS = ['./', './index.html', './styles.css?v=5', './bundle.js?v=28', './links.js?v=6', './install.js?v=4', './player-bridge.js?v=145', './manifest.webmanifest', './icon-192.png', './icon-512.png', './apple-touch-icon.png'];
self.addEventListener('install', (e) => {
  e.waitUntil(
    caches.open(CACHE).then((c) => Promise.all(ASSETS.map((u) =>
      fetch(new Request(u, { cache: 'reload' })).then((r) => {
        if (r && r.ok) return c.put(u, r);
      }).catch(() => {})
    ))).then(() => self.skipWaiting())
  );
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
function offlineHtml() {
  return new Response('<!DOCTYPE html><html lang="pt"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>TOC</title><style>html,body{margin:0;height:100%;background:#0b0b0b;color:#fff;font:600 15px Inter,system-ui,sans-serif}.w{height:100%;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:14px;text-align:center;padding:32px;box-sizing:border-box}h1{font-size:42px;letter-spacing:.35em;margin:0;color:#ff5a1f}p{color:#888;margin:0;max-width:300px;line-height:1.4}button{background:#ff5a1f;color:#fff;border:none;border-radius:999px;padding:12px 28px;font:700 13px Inter,system-ui,sans-serif;letter-spacing:.12em;cursor:pointer}</style></head><body><div class="w"><h1>TOC</h1><p id="m">A ligar ao TOC…</p><button onclick="location.reload()">TENTAR AGORA</button></div><script>var n=3;setInterval(function(){if(--n<=0){location.reload();return}var m=document.getElementById("m");if(m)m.textContent="A ligar ao TOC… nova tentativa em "+n+"s."},1000);</script></body></html>', { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } });
}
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
      const fallback = () => cached.then((c) => { if (!done) { done = true; resolve(c || offlineHtml()); } });
      const timer = setTimeout(fallback, 3500);
      fetch(e.request).then((res) => {
        const copy = res.clone();
        caches.open(CACHE).then((c) => c.put('./index.html', copy)).catch(() => {});
        if (!done) { done = true; clearTimeout(timer); resolve(res); }
      }).catch(() => {
        clearTimeout(timer);
        if (!done) cached.then((c) => { done = true; resolve(c || offlineHtml()); });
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
