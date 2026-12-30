  /* TOC Engine v34 — estado único do player + UI única + todos os triggers → playItem */
(function () {
  'use strict';

  /* App nativa (Capacitor): o site vai dentro do APK e a API fica no Render.
     No browser TOC_API_BASE não existe e tudo continua a ser relativo. */
  var API_BASE = (typeof window !== 'undefined' && window.TOC_API_BASE)
    ? String(window.TOC_API_BASE).replace(/\/+$/, '')
    : '';
  function api(u) {
    u = String(u || '');
    if (!u) return u;
    if (/^(https?:)?\/\//i.test(u) || u.indexOf('data:') === 0 || u.indexOf('blob:') === 0) return u;
    if (!API_BASE) return u;
    return API_BASE + (u.charAt(0) === '/' ? u : '/' + u);
  }

  /* Offline React: só importados — default vazio antes do 1º syncGlobals */
  window.tocOffRows = window.tocOffRows || [];

  /* ---------- utils ---------- */
  function $(sel, root) { try { return (root || document).querySelector(sel); } catch (e) { return null; } }
  function $all(sel, root) { try { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); } catch (e) { return []; } }
  function norm(s) { return (s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9 ]/g, '').trim(); }
  function fmt(s) { s = Math.max(0, Math.floor(s || 0)); return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); }
  function parseT(s) { var m = /^(\d+):(\d{2})$/.exec((s || '').trim()); return m ? (+m[1]) * 60 + (+m[2]) : -1; }
  function uid() { return 'x' + Date.now().toString(36) + Math.floor(Math.random() * 1e6).toString(36); }
  function esc(s) { return (s || '').replace(/</g, '&lt;').replace(/>/g, '&gt;'); }
  var toastNode = null, toastTimer = null, toastHideTimer = null;
  var lastToastMessage = '', lastToastAt = 0;
  function toast(msg) {
    try {
      if (!document.body) return;
      msg = String(msg || '');
      var now = Date.now();
      /* Evita repetir o mesmo aviso quando vários callbacks de áudio falham juntos. */
      if (msg && msg === lastToastMessage && now - lastToastAt < 4000) return;
      lastToastMessage = msg;
      lastToastAt = now;
      if (!toastNode || !document.body.contains(toastNode)) {
        toastNode = document.createElement('div');
        toastNode.id = 'toc-toast';
        toastNode.setAttribute('role', 'status');
        toastNode.setAttribute('aria-live', 'polite');
        toastNode.style.cssText = 'position:fixed;left:50%;bottom:calc(112px + env(safe-area-inset-bottom));transform:translate(-50%,8px);background:rgba(25,25,25,.96);backdrop-filter:blur(18px);border:1px solid rgba(255,255,255,.1);color:#f5f5f5;font:600 13px Inter,system-ui,sans-serif;padding:11px 16px;border-radius:14px;z-index:9999;box-shadow:0 12px 36px rgba(0,0,0,.42);max-width:min(90vw,440px);text-align:center;opacity:0;pointer-events:none;transition:opacity .18s ease,transform .18s ease;';
        document.body.appendChild(toastNode);
      }
      if (toastTimer) clearTimeout(toastTimer);
      if (toastHideTimer) clearTimeout(toastHideTimer);
      toastNode.textContent = msg;
      toastNode.style.opacity = '1';
      toastNode.style.transform = 'translate(-50%,0)';
      toastTimer = setTimeout(function () {
        if (!toastNode) return;
        toastNode.style.opacity = '0';
        toastNode.style.transform = 'translate(-50%,8px)';
        toastHideTimer = setTimeout(function () {
          if (toastNode) toastNode.textContent = '';
        }, 220);
      }, 2400);
    } catch (e) {}
  }

  /* Sem faixas fictícias: só biblioteca local e resultados reais */

  /* ---------- estado ---------- */
  var SND = new Audio();
  SND.preload = 'auto';
  /* iOS Safari só mantém o áudio vivo em 2º plano se for SEMPRE o mesmo elemento
     <audio>, ligado ao DOM e com playsinline (um `new Audio()` solto é suspenso
     quando o separador/app é minimizado). */
  try {
    SND.playsInline = true;
    SND.setAttribute('playsinline', '');
    SND.setAttribute('webkit-playsinline', '');
    SND.setAttribute('x-webkit-airplay', 'allow');
    SND.setAttribute('aria-hidden', 'true');
    SND.setAttribute('tabindex', '-1');
    SND.style.cssText = 'position:fixed;left:0;bottom:0;width:1px;height:1px;opacity:0;pointer-events:none;';
    (function attachSnd() {
      try {
        if (SND.parentNode) return;
        if (!document.body) { setTimeout(attachSnd, 50); return; }
        document.body.appendChild(SND);
      } catch (eA) {}
    })();
  } catch (e0) {}
  /* iOS 17+: declara o áudio como "playback" — sem isto o Safari/WKWebView pausa
     a música ao bloquear o ecrã (categoria ambient). Embutido no PWA standalone
     e no WebView da app nativa (AppDelegate também configura AVAudioSession). */
  function setupIOSAudioSession() {
    try {
      if (navigator.audioSession && navigator.audioSession.type !== 'playback') {
        navigator.audioSession.type = 'playback';
      }
    } catch (e) {}
  }
  setupIOSAudioSession();
  try { document.addEventListener('pointerdown', setupIOSAudioSession, { once: true, passive: true }); } catch (e) {}
  /* interrupções do sistema (chamada, outra app, notificação): ao voltar a "active"
     retoma a faixa se o utilizador queria estar a ouvir. */
  try {
    if (navigator.audioSession && navigator.audioSession.addEventListener) {
      navigator.audioSession.addEventListener('statechange', function () {
        try {
          setupIOSAudioSession();
          if (navigator.audioSession.state === 'active' && playReq && SND.paused && SND.src && !ytOn) {
            var p = SND.play();
            if (p && p.catch) p.catch(function () {});
          }
        } catch (eSC) {}
      });
    }
  } catch (eAS) {}
  /* YouTube IFrame: música exacta, corre no browser do utilizador (sem extração) */
  var ytApiP = null, ytPlayer = null, ytOn = false, ytVid = '', ytCur = 0, ytDur = 0, ytPaused = true, ytBox = null, ytOpenBtn = null, ytReady = false, ytSeq = 0, ytReadyTimer = null;
  var mode = 'sheet';
  var shuffleOn = false;
  var repeatMode = 'off'; // one | all | off
  var seqFixFirst = false;
  try {
    if (!localStorage.getItem('toca.seqfix.v1')) { seqFixFirst = true; localStorage.setItem('toca.seqfix.v1', '1'); }
  } catch (eSF) {}
  var ACCENT = '#ff5a1f';
  var sheetQueue = [];
  var sheetQi = -1;
  var sheetName = '';
  var upNext = [];
  var activeQueued = null;
  var webResults = [];
  var catalogAll = [];
  var lastQuery = '';
  var lib = [];
  var libURL = {};
  var libLoaded = false;
  var playlists = [];
  var openPid = null;
  var pendingAdd = null;
  var gestured = false;
  var playReq = false;
  var autoClick = false; // clique programático: só eventos, nunca escritas (seguro p/ React)
  var frzPrev = -1;
  var PD = null;
  var currentKey = ''; // chave da faixa realmente carregada em SND (D:/L:/W:)
  var _sndDurKey = ''; // chave para a qual SND.duration já é válida (evita duração da faixa anterior)
  var playGen = 0; // token: invalida procuras do catálogo/assignSrc atrasados ao mudar de faixa
  var reactM = true; // espelho do estado "a tocar" do botão play do React (useState(!0))
  var now = { title: 'TOC', artist: 'Pronto a tocar', cover: '' }; // o que está a sair nas colunas
  window.__tocState = { cur: 0, dur: 0, paused: true };
  window.__tocNow = { title: 'TOC', artist: 'Pronto a tocar', cover: '' };
  window.__tocNowLocal = false;
  /* ================= NÚCLEO COMUM: primeiro plano virtual permanente =================
     Estado central único e partilhado: userWantsPlay. Só o botão play/pause do
     utilizador (ou o botão nativo/lockscreen, que é o mesmo gesto) o muda.
     Nenhuma plataforma pausa a música por minimizar, trocar de tarefa/separador
     ou bloquear o ecrã. Cada plataforma tem um adaptador: Android implementado
     nesta tarefa; iOS fica com a estrutura pronta (sem implementação); web usa
     o shim de página + keepalive. */
  var TOCForeground = (function () {
    var userWantsPlay = false;
    var _plat = 'web';
    try {
      if (window.TOC_NATIVE) _plat = (window.Capacitor && window.Capacitor.getPlatform && window.Capacitor.getPlatform()) || 'android';
    } catch (e) {}
    function tocPlugin() {
      try { return window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.TocMedia; } catch (e) { return null; }
    }
    /* --- adaptador iOS: estrutura preparada (implementação fica para depois) --- */
    var iosAdapter = {
      name: 'ios',
      /* TODO iOS: AVAudioSession playback + MPNowPlayingInfoCenter + comandos remotos */
      sync: function (st) {},
      ensure: function (st) {},
      stop: function (st) {}
    };
    /* --- adaptador web: sem serviço nativo; shim de página + keepalive mantêm a música --- */
    var webAdapter = {
      name: 'web',
      sync: function (st) {},
      ensure: function (st) {},
      stop: function (st) {}
    };
    /* --- adaptador Android: foreground service mediaPlayback + wake/wifi lock + MediaSession --- */
    var androidAdapter = {
      name: 'android',
      sync: function (st) {
        var plug = tocPlugin();
        if (!plug || !plug.update) return;
        try {
          plug.update({
            title: (st && st.title) || 'TOC',
            artist: (st && st.artist) || '',
            cover: (st && st.cover) || '',
            playing: !!(st && st.userWantsPlay),
            userWantsPlay: !!(st && st.userWantsPlay),
            position: Math.round((st && st.position) || 0)
          }).catch(function () {});
        } catch (e) {}
      },
      ensure: function (st) { androidAdapter.sync(st); },
      stop: function (st) { androidAdapter.sync(st); }
    };
    var adapter = _plat === 'ios' ? iosAdapter : (_plat === 'android' ? androidAdapter : webAdapter);
    var _lastKey = '';
    function snapshot() {
      var pos = 0;
      try { pos = (nowCur() || 0) * 1000; } catch (e) {}
      return {
        userWantsPlay: userWantsPlay,
        title: (now && now.title) || 'TOC',
        artist: (now && now.artist) || '',
        cover: (now && now.cover) || '',
        position: pos || 0
      };
    }
    function push(force) {
      var st = snapshot();
      var key = (st.userWantsPlay ? '1' : '0') + '|' + st.title + '|' + st.artist + '|' + st.cover;
      if (!force && key === _lastKey) return;
      _lastKey = key;
      try { adapter.sync(st); } catch (e) {}
    }
    return {
      platform: adapter.name,
      getUserWantsPlay: function () { return userWantsPlay; },
      /* única entrada que muda o estado central — só play/pause do utilizador */
      setUserWantsPlay: function (v) {
        userWantsPlay = !!v;
        try { playReq = userWantsPlay; } catch (e) {}
        push(true);
        return userWantsPlay;
      },
      /* nova faixa/metadados: reenvia o estado sem mudar userWantsPlay */
      sync: function (force) { push(!!force); },
      /* ciclo de vida: garante FGS/wake lock/MediaSession sem mudar o estado */
      ensure: function () {
        try { adapter.ensure(snapshot()); } catch (e) {}
      },
      stop: function () {
        try { adapter.stop(snapshot()); } catch (e) {}
      },
      seek: function (sec) {
        if (adapter.name === 'android') {
          try {
            var plug = tocPlugin();
            if (plug && plug.seek) plug.seek({ position: Math.max(0, Math.round((sec || 0) * 1000)) }).catch(function () {});
          } catch (e) {}
          return true;
        }
        return false;
      }
    };
  })();
  var nativeAndroid = TOCForeground.platform === 'android';
  var nativeState = { active: false, ready: false, playing: false, position: 0, duration: 0, failed: false, mediaId: '' };
  var nativeLocalUris = {}, nativeLocalPromises = {}, nativeSendSeq = 0, nativePrefetchGen = 0;
  var nativePendingPos = -1, nativeAwaitKey = '', nativeAwaitAt = 0;
  var NATIVE_FALLBACK_BASE = 'https://toc-l8np.onrender.com';

  /* O ExoPlayer é dono da fila completa; estas funções só enviam o plano,
     traduzem o estado nativo para a UI e importam ficheiros locais. */
  function nativeStateStale(st) {
    if (!nativeAwaitKey) return false;
    if (st && st.mediaId === nativeAwaitKey) { nativeAwaitKey = ''; return false; }
    if (Date.now() - nativeAwaitAt > 8000) { nativeAwaitKey = ''; return false; }
    return true;
  }
  function applyNativePlaybackState(st) {
    if (!nativeAndroid || !st) return;
    if (nativeStateStale(st)) return;
    var currentAttempt = nativeState.active;
    nativeState.ready = !!st.ready;
    nativeState.playing = !!st.playing;
    if (st.mediaId !== undefined) nativeState.mediaId = String(st.mediaId || '');
    if (currentAttempt && st.failed && !nativeState.failed) {
      nativeState.active = false; /* terminal: para em silêncio, sem aviso */
    }
    nativeState.failed = !!st.failed;
    if (st.ready || st.playing || st.failed) nativePendingPos = -1;
    nativeState.position = (nativePendingPos >= 0 && !st.ready && !st.playing)
      ? nativePendingPos
      : Math.max(0, Number(st.position) || 0) / 1000;
    nativeState.duration = Math.max(0, Number(st.duration) || 0) / 1000;
    window.__tocState.cur = nativeState.position;
    window.__tocState.dur = nativeState.duration;
    window.__tocState.paused = !nativeState.playing;
    /* Eventos do serviço podem chegar entre faixas; só uma tentativa atual
       pode alterar a intenção de reprodução mantida pelo player JS. */
    if (currentAttempt && typeof st.userWantsPlay === 'boolean') {
      if (TOCForeground.getUserWantsPlay() !== st.userWantsPlay) TOCForeground.setUserWantsPlay(st.userWantsPlay);
      playReq = !!st.userWantsPlay;
    }
    if (currentAttempt && st.mediaId && st.mediaId !== currentKey) {
      var nextTrack = null, nextIndex = -1, isUpNext = false, ui = -1;
      for (var ni = 0; ni < sheetQueue.length; ni++) {
        if (trackKey(sheetQueue[ni]) === st.mediaId) { nextTrack = sheetQueue[ni]; nextIndex = ni; break; }
      }
      if (!nextTrack) for (var uj = 0; uj < upNext.length; uj++) {
        if (trackKey(upNext[uj]) === st.mediaId) { nextTrack = upNext[uj]; isUpNext = true; ui = uj; break; }
      }
      currentKey = st.mediaId;
      if (nextTrack) {
        if (isUpNext) { activeQueued = nextTrack; upNext.splice(ui, 1); }
        else { sheetQi = nextIndex; activeQueued = null; }
        pushRecent(nextTrack);
        var nm = nativeTrackMeta(nextTrack);
        /* metadados da própria fila: o getMediaMetadata() do ExoPlayer pode
           ainda devolver a faixa ANTERIOR durante a transição (título velho) */
        var qd = Number(nextTrack.duration || (nextTrack.ref && nextTrack.ref.duration) || 0) || nativeState.duration;
        setNow(nm.title || st.title || 'TOC',
          nm.artist || st.artist || '',
          nm.cover || '',
          nextTrack.kind === 'local', qd);
      } else if (st.title) {
        setNow(st.title, st.artist || '', st.cover || '', false, nativeState.duration);
      }
    }
    try { setMsState(nativeState.playing ? 'playing' : 'paused'); } catch (eMS) {}
    try { updateLyricIndex(); flushPendingLyrics(); paintBar(); } catch (e) {}
  }
  function nativePlugin() {
    try { return window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.TocMedia; } catch (e) { return null; }
  }
  function nativeBase() {
    return API_BASE || (typeof window !== 'undefined' && window.TOC_API_BASE) || NATIVE_FALLBACK_BASE;
  }
  function nativeAbsUrl(raw) {
    raw = String(raw || '').trim();
    if (!raw) return '';
    if (/^(https?:)?\/\//i.test(raw)) return raw;
    if (raw.charAt(0) === '/') return nativeBase() + raw;
    try { return new URL(raw, location.href).href; } catch (e) { return raw; }
  }
  function nativeTrackMeta(t) {
    if (!t) return { title: 'TOC', artist: '', cover: '' };
    if (t.kind === 'local') {
      var nm = 'Ficheiro local';
      try { nm = trackName(t) || nm; } catch (e1) {}
      var pa = { title: nm, artist: '' };
      try { pa = splitArtistTitle(nm) || pa; } catch (e2) {}
      var cov = '';
      try { cov = coverFor(t.lid, nm) || ''; } catch (e3) {}
      return { title: pa.title || nm, artist: pa.artist || '', cover: cov };
    }
    if (t.kind === 'catalog') {
      return { title: t.title || 'TOC', artist: t.artist || '', cover: t.cover || t.thumbnail || '' };
    }
    var ref = t.ref || {};
    return { title: ref.title || t.title || 'TOC', artist: ref.uploader || t.artist || '', cover: ref.thumbnail || t.cover || '' };
  }
  function nativeTrackUri(t) {
    if (!t) return '';
    if (t.kind === 'local') {
      var lid = String(t.lid || '');
      return /^[A-Za-z0-9_-]{1,100}$/.test(lid) ? 'tocres://local?lid=' + encodeURIComponent(lid) : '';
    }
    var raw = '';
    if (t.kind === 'catalog') raw = t.src || t.url || '';
    else if (t.kind === 'web' && t.ref) {
      var match = catalogMatchUrl(t.ref.url || t.ref.original_url || '');
      if (!match) return '';
      raw = match.src || '';
    }
    else return '';
    var meta = nativeTrackMeta(t);
    var dur = Math.round(Number(t.duration || (t.ref && t.ref.duration) || 0) || 0);
    return 'tocres://stream?base=' + encodeURIComponent(nativeBase()) +
      '&url=' + encodeURIComponent(nativeAbsUrl(raw)) +
      '&title=' + encodeURIComponent(meta.title || '') +
      '&artist=' + encodeURIComponent(meta.artist || '') +
      '&dur=' + dur;
  }
  /* Ordem real da fila JS: [sheet .. faixa atual] + upNext + [resto da sheet].
     Com activeQueued (faixa vinda da fila): sheet até qi + activeQueued + upNext + resto. */
  function nativeBuildPlan() {
    var plan = [], i;
    if (activeQueued) {
      if (sheetQueue.length && sheetQi >= 0 && sheetQi < sheetQueue.length) {
        for (i = 0; i <= sheetQi; i++) plan.push(sheetQueue[i]);
      }
      plan.push(activeQueued);
      for (i = 0; i < upNext.length; i++) plan.push(upNext[i]);
      if (sheetQueue.length && sheetQi >= 0 && sheetQi < sheetQueue.length) {
        for (i = sheetQi + 1; i < sheetQueue.length; i++) plan.push(sheetQueue[i]);
      }
    } else if (sheetQueue.length && sheetQi >= 0 && sheetQi < sheetQueue.length) {
      for (i = 0; i <= sheetQi; i++) plan.push(sheetQueue[i]);
      for (i = 0; i < upNext.length; i++) plan.push(upNext[i]);
      for (i = sheetQi + 1; i < sheetQueue.length; i++) plan.push(sheetQueue[i]);
    } else {
      for (i = 0; i < upNext.length; i++) plan.push(upNext[i]);
    }
    var key = wantKey(), startIndex = -1;
    for (i = 0; i < plan.length; i++) {
      if (key && trackKey(plan[i]) === key) { startIndex = i; break; }
    }
    if (startIndex < 0) startIndex = 0;
    return { tracks: plan, startIndex: startIndex };
  }
  function nativeImportLocal(lid, plug) {
    return idbGet(lid).then(function (rec) {
      if (!rec || !rec.blob) throw new Error('Ficheiro local indisponível');
      return rec.blob.arrayBuffer().then(function (buffer) {
        var chunkSize = 196608, offset = 0, path = '';
        function sendNext() {
          if (offset >= buffer.byteLength) return Promise.resolve(path);
          var end = Math.min(buffer.byteLength, offset + chunkSize);
          var bytes = new Uint8Array(buffer, offset, end - offset), binary = '';
          for (var i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode.apply(null, bytes.subarray(i, Math.min(bytes.length, i + 0x8000)));
          var payload = { lid: lid, chunk: btoa(binary), first: offset === 0, last: end === buffer.byteLength };
          offset = end;
          return plug.writeLocalChunk(payload).then(function (result) {
            if (result && result.uri) path = result.uri;
            return sendNext();
          });
        }
        return sendNext().then(function (fullPath) {
          if (!fullPath) throw new Error('Ficheiro local indisponível');
          nativeLocalUris[lid] = fullPath;
          return fullPath;
        });
      });
    });
  }
  function nativeEnsureLocal(lid, plug) {
    lid = String(lid || '');
    if (!/^[A-Za-z0-9_-]{1,100}$/.test(lid)) return Promise.reject(new Error('lid inválido'));
    if (nativeLocalUris[lid]) return Promise.resolve(nativeLocalUris[lid]);
    if (nativeLocalPromises[lid]) return nativeLocalPromises[lid];
    if (!plug) plug = nativePlugin();
    if (!plug) return Promise.reject(new Error('Player Android indisponível'));
    var p;
    if (plug.getLocalUri) {
      p = Promise.resolve(plug.getLocalUri({ lid: lid })).then(function (res) {
        var existing = res && res.uri ? res.uri : '';
        if (existing) { nativeLocalUris[lid] = existing; return existing; }
        return nativeImportLocal(lid, plug);
      });
    } else {
      p = nativeImportLocal(lid, plug);
    }
    nativeLocalPromises[lid] = p;
    p.then(function () { delete nativeLocalPromises[lid]; }, function () { delete nativeLocalPromises[lid]; });
    return p;
  }
  function nativePrefetchLocals(plan, plug) {
    if (!nativeAndroid || !plan || !plan.tracks) return;
    var gen = ++nativePrefetchGen;
    if (!plug) plug = nativePlugin();
    if (!plug) return;
    var lids = [], seen = {};
    function addRange(from, to) {
      from = Math.max(0, from);
      to = Math.min(to, plan.tracks.length);
      for (var i = from; i < to; i++) {
        var t = plan.tracks[i];
        if (t && t.kind === 'local' && t.lid && !seen[t.lid]) { seen[t.lid] = 1; lids.push(t.lid); }
      }
    }
    addRange(plan.startIndex, plan.startIndex + 1);
    addRange(plan.startIndex + 1, plan.tracks.length);
    addRange(0, plan.startIndex);
    var ix = 0;
    function next() {
      if (gen !== nativePrefetchGen || ix >= lids.length) return;
      var lid = lids[ix++];
      nativeEnsureLocal(lid, plug).then(next, next);
    }
    next();
  }
  function nativeCurrentLocalReady(plan, plug) {
    var t = plan && plan.tracks && plan.tracks[plan.startIndex];
    if (!t || t.kind !== 'local' || !t.lid) return Promise.resolve();
    return nativeEnsureLocal(t.lid, plug).catch(function () {});
  }
  function nativeSendPlaylist(positionMs, play) {
    if (!nativeAndroid) return Promise.reject(new Error('Não é Android'));
    var plug = nativePlugin();
    if (!plug || !plug.setPlaylist) return Promise.reject(new Error('Player Android indisponível'));
    var plan = nativeBuildPlan();
    if (!plan.tracks || !plan.tracks.length) return Promise.reject(new Error('Fila vazia'));
    var key = wantKey() || currentKey || trackKey(plan.tracks[plan.startIndex]);
    var gen = playGen;
    var seq = ++nativeSendSeq;
    var startPos = Math.max(0, Math.round(Number(positionMs) || 0));
    var wantPlay = !!play;
    var items = [], startIndex = -1;
    for (var i = 0; i < plan.tracks.length; i++) {
      var t = plan.tracks[i];
      var uri = nativeTrackUri(t);
      if (!uri) continue;
      var tk = trackKey(t);
      var meta = nativeTrackMeta(t);
      if (startIndex < 0 && tk && tk === key) startIndex = items.length;
      items.push({ mediaId: tk, uri: uri, title: meta.title || 'TOC', artist: meta.artist || '', cover: meta.cover || '' });
    }
    if (!items.length) return Promise.reject(new Error('Fila vazia'));
    if (startIndex < 0) startIndex = Math.min(plan.startIndex, items.length - 1);
    var rm = repeatMode === 'one' ? 1 : (repeatMode === 'all' ? 2 : 0);
    var shuf = !!shuffleOn;
    return nativeCurrentLocalReady(plan, plug).then(function () {
      if (gen !== playGen) return null;
      if (key && wantKey() && wantKey() !== key) return null;
      if (seq !== nativeSendSeq) return null;
      var prevMedia = nativeState.mediaId || '';
      nativeState.active = true;
      nativeState.ready = false;
      nativeState.playing = false;
      nativeState.failed = false;
      nativeState.mediaId = key || '';
      nativeState.position = startPos / 1000;
      if (prevMedia !== key) nativeState.duration = 0;
      window.__tocState.cur = nativeState.position;
      window.__tocState.dur = nativeState.duration;
      window.__tocState.paused = true;
      nativePendingPos = startPos / 1000;
      nativeAwaitKey = key || '';
      nativeAwaitAt = Date.now();
      return Promise.resolve(plug.setPlaylist({
        items: items, startIndex: startIndex, positionMs: startPos, play: wantPlay,
        repeatMode: rm, shuffle: shuf
      })).then(function () {
        if (seq !== nativeSendSeq) return;
        nativePrefetchLocals(plan, plug);
        try { paintBar(); } catch (e) {}
      });
    }).catch(function (err) {
      if (seq === nativeSendSeq) { nativeState.active = false; nativeAwaitKey = ''; }
      throw err;
    });
  }
  function nativeSyncQueue() {
    if (!nativeAndroid || !nativeState.active) return;
    try {
      var pos = Math.max(0, Math.round(nativeState.position * 1000));
      var wantPlay = !!TOCForeground.getUserWantsPlay();
      nativeSendPlaylist(pos, wantPlay).catch(function () {});
    } catch (e) {}
  }
  function nativePlayCurrent() {
    if (!nativeAndroid) return Promise.reject(new Error('Não é Android'));
    var plug = nativePlugin();
    if (!plug) return Promise.reject(new Error('Player Android indisponível'));
    var key = currentKey || wantKey();
    if (nativeState.active && key && nativeState.mediaId === key && plug.resume) {
      TOCForeground.setUserWantsPlay(true);
      nativeState.failed = false;
      try {
        return Promise.resolve(plug.resume()).then(function () {
          nativeState.playing = true;
          nativePendingPos = -1;
          nativeAwaitKey = '';
          try { paintBar(); } catch (e) {}
        }).catch(function () {
          return nativeSendPlaylist(Math.round(nativeState.position * 1000) || 0, true);
        });
      } catch (eRes) {}
    }
    return nativeSendPlaylist(Math.round(nativeState.position * 1000) || 0, true);
  }
  function restoreNativeSession(t, st, key) {
    if (!nativeAndroid) return;
    var plug = nativePlugin();
    if (!plug) return;
    var gen = playGen;
    var curPos = Math.max(0, Math.round((Number(st && st.cur) || 0) * 1000));
    function loadPaused() {
      if (gen !== playGen) return;
      if (key && wantKey() && wantKey() !== key) return;
      nativeSendPlaylist(curPos, false).catch(function () {});
    }
    if (!plug.getState) { loadPaused(); return; }
    try {
      Promise.resolve(plug.getState()).then(function (ns) {
        if (gen !== playGen) return;
        if (key && wantKey() && wantKey() !== key) return;
        if (ns && ns.mediaId) {
          nativeState.active = true;
          nativeState.failed = false;
          nativeState.mediaId = String(ns.mediaId || '');
          applyNativePlaybackState(ns);
          return;
        }
        loadPaused();
      }).catch(loadPaused);
    } catch (eGS) { loadPaused(); }
  }
  function syncNativeModes() {
    if (!nativeAndroid) return;
    var plug = nativePlugin();
    if (!plug || !plug.setModes) return;
    try { plug.setModes({ repeatMode: repeatMode === 'one' ? 1 : (repeatMode === 'all' ? 2 : 0), shuffle: !!shuffleOn }).catch(function () {}); } catch (e) {}
  }
  if (nativeAndroid) {
    try {
      var nativePlug = nativePlugin();
      if (nativePlug && nativePlug.addListener) nativePlug.addListener('nativePlaybackState', applyNativePlaybackState);
    } catch (e) {}
  }
  if (nativeAndroid) {
    try {
      SND.play = function () { return nativePlayCurrent(); };
      SND.pause = function () {
        var plug = nativePlugin();
        nativeState.playing = false;
        try { if (plug && plug.pause) plug.pause().catch(function () {}); } catch (e) {}
      };
      /* Estes atributos são apenas o espelho da posição real mantida pelo serviço. */
      Object.defineProperty(SND, 'currentTime', { configurable: true, get: function () { return nativeState.position; }, set: function (v) { nativePendingPos = -1; TOCForeground.seek(v); nativeState.position = Math.max(0, Number(v) || 0); } });
      Object.defineProperty(SND, 'duration', { configurable: true, get: function () { return nativeState.duration; } });
      Object.defineProperty(SND, 'paused', { configurable: true, get: function () { return !nativeState.playing; } });
      Object.defineProperty(SND, 'ended', { configurable: true, get: function () { return nativeState.ready && nativeState.duration > 0 && nativeState.position >= nativeState.duration; } });
      Object.defineProperty(SND, 'readyState', { configurable: true, get: function () { return nativeState.ready ? 4 : 0; } });
    } catch (e) {}
  }
  window.__tocSeek = function (sec) {
    try {
      var duration = Number(nowDur()) || Number(window.__tocNow && window.__tocNow.duration) || 0;
      if (!isFinite(duration) || duration <= 0) return false;
      var target = Math.max(0, Math.min(duration - Math.min(1, duration * 0.01), Number(sec) || 0));
      if (ytOn) return ytSeek(target);
      if (nativeAndroid) {
        nativePendingPos = target;
        TOCForeground.seek(target);
        nativeState.position = target;
        window.__tocState.cur = target;
        try { paintBar(); } catch (eP) {}
        return true;
      }
      if (!SND.duration) return false;
      SND.currentTime = target;
      return true;
    } catch (e) { return false; }
  };
  window.__tocSeekRatio = function (ratio) {
    var fraction = Number(ratio);
    if (!isFinite(fraction)) return false;
    fraction = Math.max(0, Math.min(1, fraction));
    var duration = Number(nowDur()) || Number(window.__tocNow && window.__tocNow.duration) || 0;
    return duration > 0 ? window.__tocSeek(fraction * duration) : false;
  };
  function trackKey(t) {
    if (!t) return '';
    if (t.kind === 'local') return 'L:' + t.lid;
    if (t.kind === 'catalog') return 'C:' + (t.src || t.url || t.title || '');
    if (t.kind === 'web' && t.ref) return 'W:' + (t.ref.url || '') + '|' + (t.ref.title || '');
    return '';
  }
  function trackEq(a, b) {
    if (!a || !b) return false;
    return trackKey(a) === trackKey(b) && !!trackKey(a);
  }
  function setQueue(queue, qi, qname, t) {
    if (queue && queue.length) {
      sheetQueue = queue.slice();
      sheetQi = (qi == null || qi < 0) ? 0 : qi;
      if (qname != null) sheetName = qname;
      return;
    }
    var ix = -1;
    for (var i = 0; i < sheetQueue.length; i++) {
      if (trackEq(sheetQueue[i], t)) { ix = i; break; }
    }
    if (ix >= 0) sheetQi = ix;
    else { sheetQueue = [t]; sheetQi = 0; }
  }
  function wantKey() {
    if (activeQueued) return trackKey(activeQueued);
    if (sheetQueue.length && sheetQi >= 0 && sheetQi < sheetQueue.length) return trackKey(sheetQueue[sheetQi]);
    return '';
  }
  function stopAudioNow() {
    playGen++; /* mata resolves pendentes desta geração */
    _sndDurKey = '';
    try { lastStopT = Date.now(); } catch (eLT) {}
    try { ytStop(); } catch (eY) {}
    try { SND.pause(); } catch (e) {}
    try { SND.currentTime = 0; } catch (e) {}
    try {
      window.__tocState.cur = 0;
      window.__tocState.dur = 0;
      window.__tocState.paused = true;
    } catch (e) {}
    try { paintBar(); } catch (e) {}
  }
  function nowCur() { return ytOn ? ytCur : (SND.currentTime || 0); }
  function nowDur() {
    if (ytOn) return ytDur;
    if (nativeAndroid) return SND.duration || 0;
    if (!SND || !SND.src) return 0;
    if (SND.readyState < 1) return 0;
    if (_sndDurKey !== currentKey) return 0;
    var d = Number(SND.duration);
    return isFinite(d) && d > 0 ? d : 0;
  }
  function nowPaused() { return ytOn ? ytPaused : !!SND.paused; }
  function assignSrc(src, key) {
    try {
      setupIOSAudioSession();
      ytStop(); /* faixa SND manda no YouTube */
      try { lastStopT = Date.now(); } catch (eLT) {}
      if (nativeAndroid) {
        /* No Android o src do elemento nunca é definido: o ExoPlayer resolve tocres:// */
        currentKey = key || '';
        nativeState.active = false;
        nativeState.ready = false;
        nativeState.playing = false;
        nativeState.failed = false;
        nativeState.mediaId = '';
        nativeState.position = 0;
        nativeState.duration = 0;
        return;
      }
      if (SND.src !== src) {
        _sndDurKey = '';
        try { SND.currentTime = 0; } catch (e0) {}
        SND.src = src;
      } else if (SND.readyState >= 1 && isFinite(SND.duration) && SND.duration > 0) {
        _sndDurKey = key || '';
      }
      currentKey = key || '';
    } catch (e) {}
  }
  function syncReactPlayIcon() {
    try {
      var want = !nowPaused();
      if (reactM === want) return;
      var gg = transport();
      if (!gg || !gg.play) { reactM = want; return; }
      autoClick = true;
      try { gg.play.click(); } finally { autoClick = false; }
      reactM = !reactM;
    } catch (e) {}
  }
  /* histórico real: faixas tocadas (ordena "Tocados recentemente" / "Para você") */
  /* RECENTES reais: chaves estáveis L:<lid> / W:<titulo>|<artista> — a preencher em playItem */
  var recent = [];
  function loadRecent() { try { recent = JSON.parse(localStorage.getItem('toc.recent') || '[]'); if (!Array.isArray(recent)) recent = []; } catch (e) { recent = []; } }
  function saveRecent() { try { localStorage.setItem('toc.recent', JSON.stringify(recent.slice(0, 20))); } catch (e) {} }
  function recentKeyFor(t) {
    if (!t) return '';
    if (t.kind === 'local' && t.lid) return 'L:' + t.lid;
    if (t.kind === 'web' && t.ref) return 'W:' + norm(t.ref.title) + '|' + norm(t.ref.uploader || '');
    return '';
  }
  function pushRecent(t) {
    try {
      var k = recentKeyFor(t);
      if (!k) return;
      recent = [k].concat(recent.filter(function (x) { return x !== k; })).slice(0, 20);
      saveRecent();
    } catch (e) {}
  }
  /* cartões p/ o React: {id, lid?, wid?, title, artist, cover, duration} */
  function resolveRecent() {
    var out = [], seen = {};
    var i, f, t;
    function pushLocal(lid) {
      for (var j = 0; j < lib.length; j++) {
        if (lib[j].lid === lid) {
          var k = 'L:' + lid;
          if (seen[k]) return;
          seen[k] = 1;
          var nm = '';
          try { for (var j2 = 0; j2 < lib.length; j2++) if (lib[j2].lid === lid) nm = lib[j2].name; } catch (e) {}
          out.push({ id: k, lid: lid, title: lib[j].name, artist: 'Ficheiro local', cover: coverFor(lid, nm || lib[j].name), duration: (typeof durCache !== 'undefined' && durCache[lid]) || 0 });
          return;
        }
      }
    }
    function pushWeb(wid) {
      var e = weblib[wid];
      if (!e || !e.track || !e.track.ref) return;
      var ck = webCanon(e.track);
      if (!ck || seen[ck]) return;
      seen[ck] = 1;
      out.push({ id: 'W:' + wid + ':' + ck, wid: wid, title: e.track.ref.title || 'Web', artist: e.track.ref.uploader || '', cover: e.track.ref.thumbnail || '', duration: Number(e.track.ref.duration) || 0 });
    }
    /* 1º: ordem de reprodução */
    for (i = 0; i < recent.length; i++) {
      var k = recent[i];
      if (!k) continue;
      if (k.charAt(0) === 'L') { pushLocal(k.slice(2)); continue; }
      /* W: resolve pela canónica atual (wid pode ter mudado) */
      var want = k.slice(2);
      for (var w = 0; w < weblib.length; w++) {
        var wt = weblib[w].track;
        if (wt && webCanon(wt) === want) { pushWeb(w); break; }
      }
    }
    /* 2º: completa com o resto da Biblioteca (sem duplicar) */
    for (i = 0; i < lib.length; i++) pushLocal(lib[i].lid);
    for (i = 0; i < weblib.length; i++) pushWeb(i);
    return out;
  }
  window.tocSort = function (arr) {
    /* Tocados recentes / Para você = faixas reais (tocadas + Biblioteca). */
    try { return resolveRecent(); } catch (e) {}
    return [];
  };
  ['click', 'keydown', 'touchstart'].forEach(function (ev) {
    document.addEventListener(ev, function () { gestured = true; }, { capture: true, passive: true });
  });
  window.tocBridgeV = 123; /* layout periódico + seek cola na hora */

  function setNow(title, artist, cover, local, knownDur, keepLyrics) {
    var nextTitle = title || '?', nextArtist = artist || '';
    var sameTrack = !!(now && now.title === nextTitle && now.artist === nextArtist);
    now = { title: nextTitle, artist: nextArtist, cover: cover || '' };
    var d0 = Number(knownDur) || 0;
    if (nativeAndroid && !d0) d0 = Number(nativeState.duration) || 0;
    window.__tocNow = { title: now.title, artist: now.artist, cover: now.cover, duration: d0 };
    window.__tocNowLocal = !!local;
    if (!(keepLyrics && sameTrack)) fetchLyrics(now.title, now.artist, knownDur);
    msMeta(now.title, now.artist, now.cover);
    TOCForeground.sync(); /* nova faixa: reenvia estado/metadados ao adaptador da plataforma */
    try { document.title = '▶ ' + now.title + ' — TOC'; } catch (e) {}
    paintBar();
    try { ensureNowPlayingTitle(); } catch (eNT) {}
    setTimeout(function () { try { ensureNowPlayingTitle(); } catch (eNT2) {} }, 160);
  }
  function splitArtistTitle(nm) {
    nm = (nm || '').replace(/\.[a-z0-9]{2,4}$/i, '').trim();
    nm = nm.replace(/\s*\[[^\]]*\]\s*/g, ' ').replace(/\s+/g, ' ').trim();
    nm = nm.replace(/^\s*\d{1,3}\s*[-–—.)]\s*/, ''); /* número de faixa "01 - ...", "12. ..." */
    var m = /^(.{1,60}?)\s+[-–—]\s+(.{1,80})$/.exec(nm);
    if (m) return { artist: m[1].trim(), title: m[2].trim() };
    return { artist: '', title: nm };
  }
  /* ---------- letras sincronizadas: iniciador de voz 100% automático, sem botões ----------
     REGRA: a linha só acende 1s ANTES da voz entrar (t <= cur + 1.0).
     - parado/pause/mount => nunca acende (isPlaying)
     - intro (cur+1 < 1ª linha) => null, nada laranja aos 0:02
     - ignora tag fantasma [00:00.00] (t < 1.0 na 1ª linha)
     - outro (cur > última + 8s) => null, não fica preso no fim */
  var lyrCache = {};
  var lyrReq = 0;
  var lyrDurTried = '';
  var lyrFetchedDur = 0;
  var VOICE_LEAD = 1.0;
  var VOICE_OUTRO_HOLD = 8;
  /* realce laranja/zoom em bloco: linha atual + LYR_SPAN-1 seguintes (atenção do utilizador) */
  var LYR_SPAN = 4;
  window.tocLyricOffset = VOICE_LEAD;
  /* MÚSICA PRIMEIRO: a letra só aparece depois do áudio estar a tocar.
     Enquanto resolve/bufferiza, guarda em pending e mantém painel vazio. */
  var pendingLyrics = null;
  function audioReadyForLyrics() {
    try {
      if (nativeAndroid && nativeState.active) {
        if (!nativeState.ready || !nativeState.playing || nativeState.position < 0.2) return false;
        return true;
      }
      if (ytOn) {
        if (ytPaused) return false;
        if ((ytCur || 0) < 0.2) return false;
        try { if (typeof wantKey === 'function' && typeof currentKey === 'string' && wantKey() && currentKey !== wantKey()) return false; } catch (e) {}
        return true;
      }
      if (!SND || !SND.src) return false;
      if (SND.paused) return false;
      if (SND.ended) return false;
      if ((SND.currentTime || 0) < 0.2) return false;
      try { if (SND.readyState < 2) return false; } catch (e) {}
      try { if (typeof wantKey === 'function' && typeof currentKey === 'string' && wantKey() && currentKey !== wantKey()) return false; } catch (e) {}
      return true;
    } catch (e) { return false; }
  }
  function publishLyricPayload(payload) {
    var clean = payload.lines.slice();
    while (clean.length > 1 && clean[0] && typeof clean[0].t === 'number' && clean[0].t < 1.0) clean.shift();
    if (clean.length && typeof clean[0].t === 'number' && clean[0].t < 1.0) clean[0] = { t: 1.0, text: clean[0].text };
    window.tocLyrics = clean.map(function (l) { return l.text; });
    window.tocLyricApprox = !!payload.approx;
    window.tocLyricTimes = payload.approx ? null : clean.map(function (l) { return l.t; });
    window.tocLyricIndex = null;
    window.tocLyricIndexEnd = null;
    lastLyrScroll = -1;
    lyricFollowStart();
    snapLyricTop();
  }
  function flushPendingLyrics() {
    if (!pendingLyrics) return false;
    if (!audioReadyForLyrics()) return false;
    var p = pendingLyrics;
    pendingLyrics = null;
    publishLyricPayload(p);
    return true;
  }
  function applyLyrics(lines, approx) {
    if (!lines || !lines.length) { pendingLyrics = null; window.tocLyrics = null; window.tocLyricTimes = null; window.tocLyricIndex = null; window.tocLyricIndexEnd = null; window.tocLyricApprox = false; return; }
    /* corta etiqueta fantasma [00:00.00]/[00:00.50]: mantém texto, nunca timestamps < 1.0 no arranque */
    var clean = lines.slice();
    while (clean.length > 1 && clean[0] && typeof clean[0].t === 'number' && clean[0].t < 1.0) clean.shift();
    if (clean.length && typeof clean[0].t === 'number' && clean[0].t < 1.0) clean[0] = { t: 1.0, text: clean[0].text };
    /* música ainda a resolver/bufferizar? segura a letra, não mostra antes da música */
    if (!audioReadyForLyrics()) {
      pendingLyrics = { lines: clean, approx: !!approx };
      window.tocLyrics = null; window.tocLyricTimes = null; window.tocLyricIndex = null; window.tocLyricIndexEnd = null; window.tocLyricApprox = false;
      lastLyrScroll = -1;
      return;
    }
    pendingLyrics = null;
    window.tocLyrics = clean.map(function (l) { return l.text; });
    window.tocLyricApprox = !!approx;
    window.tocLyricTimes = approx ? null : clean.map(function (l) { return l.t; });
    window.tocLyricIndex = null;
    window.tocLyricIndexEnd = null;
    lastLyrScroll = -1;
    lyricFollowStart();
    snapLyricTop();
    updateLyricIndex();
  }
  function updateLyricIndex() {
    function clearIdx() { window.tocLyricIndex = null; window.tocLyricIndexEnd = null; return null; }
    try {
      flushPendingLyrics();
      if (ytOn) { if (ytPaused) return clearIdx(); }
      else if (!SND || SND.paused) return clearIdx();
      if (window.tocLyricApprox) return clearIdx();
      var cur = nowCur() || 0;
      var times = window.tocLyricTimes;
      if (times && times.length) {
        /* iniciador de voz: sem voz ainda => null */
        if (cur + VOICE_LEAD < times[0]) return clearIdx();
        /* outro: voz já acabou há +8s => solta o laranja, música continua instrumental */
        if (cur > times[times.length - 1] + VOICE_OUTRO_HOLD) return clearIdx();
        /* findLastIndex: última linha com t <= cur + 1.0 (acende 1s antes da voz) */
        var li = null;
        for (var k = times.length - 1; k >= 0; k--) {
          if (times[k] <= cur + VOICE_LEAD) { li = k; break; }
        }
        window.tocLyricIndex = li;
        window.tocLyricIndexEnd = li == null ? null : Math.min(li + LYR_SPAN - 1, times.length - 1);
        return li;
      }
      return clearIdx();
    } catch (e) {}
    return window.tocLyricIndex;
  }
  var lastLyrScroll = -1;
  function scrollLyricToIndex() {
    /* salto imediato só quando muda de faixa (o seguimento suave é o rAF abaixo) */
    lastLyrScroll = window.tocLyricIndex;
  }
  /* salto (seek): centra logo a linha ativa, sem easing */
  function snapLyricToIndex() {
    try {
      var ix = window.tocLyricIndex;
      lastLyrScroll = ix;
      if (ix == null) return;
      var lists = lyricLists();
      for (var L = 0; L < lists.length; L++) {
        var box = lists[L];
        if (!box || !box.parentElement) continue;
        var lines = lyricLinesOf(box);
        var line = (ix >= 0 && ix < lines.length) ? lines[ix] : null;
        if (!line || !line.getBoundingClientRect) continue;
        var br = box.getBoundingClientRect();
        var r = line.getBoundingClientRect();
        var want = box.scrollTop + (r.top + r.height / 2 - br.top) - box.clientHeight / 2;
        var max = box.scrollHeight - box.clientHeight;
        box.scrollTop = Math.max(0, Math.min(max, want));
      }
      paintLyricLines(ix);
    } catch (e) {}
  }
  /* repeat/recomeço: painel volta ao topo logo, sem arrastar do fim */
  function snapLyricTop() {
    try {
      window.tocLyricIndex = null;
      try { window.tocLyricIndexEnd = null; } catch (e0) {}
      lastLyrScroll = -1;
      var lists = lyricLists();
      for (var i = 0; i < lists.length; i++) {
        try { lists[i].scrollTop = 0; } catch (e) {}
      }
      paintLyricLines(null);
    } catch (e) {}
  }
  var LYR_ON = 'leading-[1.5] transition-all duration-[400ms] text-[#ff5a1f] font-bold text-[20px] tracking-[-0.01em]';
  var LYR_BEFORE = 'leading-[1.5] transition-all duration-[400ms] text-white/90 text-[15px]';
  var LYR_AFTER = 'leading-[1.5] transition-all duration-[400ms] text-white/50 text-[15px]';
  /* highlight + scroll direto no DOM a 60fps — não depende do re-render do React */
  var lyrRafOn = false;
  function lyricLists() {
    try { return $all('aside [class*="space-y-[14px]"], [class*="lg:flex"] [class*="space-y-[14px]"], [class*="lg:hidden"] [class*="overflow-y-auto"][class*="space-y-3"]'); } catch (e) { return []; }
  }
  /* modal mobile "LETRAS" (sem leading-[1.5]) usa as classes do React */
  var MOD_ON = 'transition-all duration-[400ms] text-[#ff5a1f] font-bold text-[20px]';
  var MOD_DIM = 'transition-all duration-[400ms] text-white/55 text-[15px]';
  /* linhas de letra de um painel — exclui rodapés, objeto "pt-8" e o mini-card now-playing */
  function lyricLinesOf(box) {
    var out = [];
    try {
      var mob = !!(box.className && box.className.indexOf('space-y-3') !== -1 && box.className.indexOf('space-y-[14px]') === -1);
      var kids = box.children;
      for (var i = 0; i < kids.length; i++) {
        var el = kids[i];
        if (!el || !el.className) continue;
        if (mob) { /* modal mobile: exclui só o rodapé */
          if (el.className.indexOf('pt-8') !== -1 || el.className.indexOf('border-t') !== -1) continue;
        } else { /* painel desktop: só as linhas com leading-[1.5] são letra (card/rodapé ficam intactos) */
          if (el.className.indexOf('leading-[1.5]') === -1) continue;
        }
        out.push(el);
      }
    } catch (e) {}
    return out;
  }
  function paintLyricLines(ix) {
    var lists = lyricLists();
    var approx = !!window.tocLyricApprox; /* letra sem timestamps reais: nunca finge orange/sincronismo */
    var ixEnd = (ix == null) ? null : window.tocLyricIndexEnd;
    if (ix != null && (ixEnd == null || ixEnd < ix)) ixEnd = ix;
    for (var L = 0; L < lists.length; L++) {
      var box = lists[L];
      var mob = !!(box.className && box.className.indexOf('space-y-3') !== -1 && box.className.indexOf('space-y-[14px]') === -1);
      var lines = lyricLinesOf(box);
      for (var j = 0; j < lines.length; j++) {
        var el = lines[j];
        var want;
        var on = (ix != null && j >= ix && j <= ixEnd);
        if (approx) want = mob ? MOD_DIM : (j < 4 ? LYR_BEFORE : LYR_AFTER);
        else want = on
          ? (mob ? MOD_ON : LYR_ON)
          : (mob ? MOD_DIM : (j < 4 ? LYR_BEFORE : LYR_AFTER));
        if (el.className !== want) el.className = want;
      }
    }
  }
  function lyricFollowTick() {
    try {
      updateLyricIndex();
      var ix = window.tocLyricIndex;
      paintLyricLines(ix);
      /* sem sincronismo real: nunca faz scroll karaoke */
      if (window.tocLyricApprox || ix == null) {
        try { lyrRafOn && requestAnimationFrame(lyricFollowTick); } catch (e) { lyrRafOn = false; }
        return;
      }
      var lists = lyricLists();
      for (var L = 0; L < lists.length; L++) {
        var box = lists[L];
        if (!box || !box.parentElement) continue;
        var lines = lyricLinesOf(box);
        /* centro do bloco realçado (3-4 linhas) fica ao meio do painel */
        var mid = (window.tocLyricIndexEnd != null) ? Math.min(lines.length - 1, Math.floor((ix + window.tocLyricIndexEnd) / 2)) : ix;
        var line = (mid >= 0 && mid < lines.length) ? lines[mid] : null;
        if (!line || !line.getBoundingClientRect) continue;
        /* KARAOKE: a linha ativa (laranja/zoom) fica FIXA ao meio; as restantes sobem/descem por baixo */
        var r = line.getBoundingClientRect();
        var br = box.getBoundingClientRect();
        var lineC = r.top + r.height / 2;
        var want = box.scrollTop + (lineC - br.top) - box.clientHeight / 2;
        var max = box.scrollHeight - box.clientHeight;
        want = Math.max(0, Math.min(max, want));
        var d = want - box.scrollTop;
        if (Math.abs(d) > 0.3) box.scrollTop += d * 0.18;
      }
    } catch (e) {}
    try { lyrRafOn && requestAnimationFrame(lyricFollowTick); } catch (e) { lyrRafOn = false; }
  }
  function lyricFollowStart() {
    if (lyrRafOn) return;
    lyrRafOn = true;
    try { requestAnimationFrame(lyricFollowTick); } catch (e) { lyrRafOn = false; }
  }
  /* sem botões: 100% automático (pedido). Remove bolha antiga se existir de cache. */
  try { var _oldSync = document.getElementById('toc-lyr-sync'); if (_oldSync) _oldSync.remove(); } catch (e) {}
  function fetchLyrics(title, artist, knownDur) {
    var myReq = ++lyrReq;
    pendingLyrics = null;
    window.tocLyrics = null; window.tocLyricTimes = null; window.tocLyricIndex = null; window.tocLyricIndexEnd = null; window.tocLyricApprox = false;
    lastLyrScroll = -1;
    try { snapLyricTop(); } catch (eST) {}
    if (!title || title === 'TOC') { lyrFetchedDur = 0; return; }
    artist = (artist || '').replace(/Biblioteca • offline/i, '').trim();
    /* dur=0 = desconhecida (neutra). NUNCA usa SND.duration aqui: no setNow ainda é da faixa ANTERIOR */
    var dur = Math.round(knownDur || 0);
    lyrFetchedDur = dur;
    var key = (title + '|' + artist + '|' + dur).toLowerCase();
    if (lyrCache[key]) {
      if (myReq === lyrReq) applyLyrics(lyrCache[key].lines, lyrCache[key].approx);
      return;
    }
    function done(d, cacheKey) {
      var lines = (d && d.lines) || [];
      lyrCache[cacheKey] = { lines: lines, approx: !!(d && d.approx) };
      if (myReq !== lyrReq) return;
      applyLyrics(lines, d && d.approx);
      /* sem sincronismo e sem artista? tenta só o título (2ª hipótese) */
      if (!lines.length && artist) fetchLyricsTitleOnly(title, myReq, dur);
    }
    fetch(api('/api/lyrics?track=' + encodeURIComponent(title) + '&artist=' + encodeURIComponent(artist) + '&dur=' + dur))
      .then(function (r) { return r.json(); })
      .then(function (d) { done(d, key); })
      .catch(function () {
        if (myReq === lyrReq && artist) fetchLyricsTitleOnly(title, myReq, dur);
      });
  }
  function fetchLyricsTitleOnly(title, myReq, knownDur) {
    var dur = Math.round(knownDur || 0);
    var key = (title + '|' + '|' + dur).toLowerCase();
    if (lyrCache[key]) { if (myReq === lyrReq) applyLyrics(lyrCache[key].lines, lyrCache[key].approx); return; }
    fetch(api('/api/lyrics?track=' + encodeURIComponent(title) + '&artist=&dur=' + dur))
      .then(function (r) { return r.json(); })
      .then(function (d) {
        var lines = (d && d.lines) || [];
        lyrCache[key] = { lines: lines, approx: !!(d && d.approx) };
        if (myReq === lyrReq) applyLyrics(lines, d && d.approx);
      }).catch(function () {});
  }
  function msMeta(title, artist, cover) {
    try {
      if (nativeAndroid) return;
      if (!('mediaSession' in navigator)) return;
      var art = [];
      if (cover) {
        var src = String(cover);
        try { src = new URL(src, location.href).href; } catch (eU) {}
        var type = /\.png(\?|#|$)/i.test(src) ? 'image/png' : (/\.webp(\?|#|$)/i.test(src) ? 'image/webp' : 'image/jpeg');
        art = [{ src: src, sizes: '512x512', type: type }];
      }
      navigator.mediaSession.metadata = new MediaMetadata({
        title: title || 'TOC', artist: artist || 'TOC',
        artwork: art
      });
    } catch (e) {}
  }
  /* playbackState: sem isto o Android trata a media session como inativa
     (notificação do ecrã de bloqueio não aparece / controles não respondem).
     Com userWantsPlay=true a MediaSession fica sempre em playing. */
  function setMsState(s) {
    try {
      if (nativeAndroid) return;
      if ('mediaSession' in navigator) {
        navigator.mediaSession.playbackState = (s === 'paused' && TOCForeground.getUserWantsPlay()) ? 'playing' : s;
      }
    } catch (e) {}
  }

  /* A reprodução online usa somente fontes presentes no catálogo do TOC. */
  function ytIdFromUrl(u) {
    if (!u) return '';
    var m = String(u).match(/[?&]v=([\w-]{6,})/) || String(u).match(/youtu\.be\/([\w-]{6,})/) || String(u).match(/\/embed\/([\w-]{6,})/);
    return m ? m[1] : '';
  }
  function loadYtApi() {
    if (ytApiP) return ytApiP;
    ytApiP = new Promise(function (resolve, reject) {
      var done = false, timer = null;
      function finish(fn, val) {
        if (done) return;
        done = true;
        if (timer) { try { clearTimeout(timer); } catch (eT) {} }
        if (fn === reject) ytApiP = null; /* permite nova tentativa no próximo play */
        fn(val);
      }
      function ready() {
        if (window.YT && window.YT.Player) finish(resolve, window.YT);
        else finish(reject, new Error('yt api timeout'));
      }
      if (window.YT && window.YT.Player) { finish(resolve, window.YT); return; }
      var prev = window.onYouTubeIframeAPIReady;
      window.onYouTubeIframeAPIReady = function () { if (prev) { try { prev(); } catch (e) {} } ready(); };
      var s = document.createElement('script');
      s.src = 'https://www.youtube.com/iframe_api';
      s.onerror = function () { finish(reject, new Error('yt api')); };
      s.onload = function () { setTimeout(ready, 50); };
      document.head.appendChild(s);
      /* nunca ficar pendente para sempre (rede lenta / iframe_api bloqueado) */
      timer = setTimeout(ready, 12000);
    });
    return ytApiP;
  }
  function ensureYtBox() {
    if (ytBox && document.body.contains(ytBox)) return ytBox;
    if (!mbar) { try { ensureBar(); } catch (eB) {} }
    ytBox = document.createElement('div');
    ytBox.id = 'toc-ytbox';
    /* mini vídeo oficial dentro da barra, no lugar da capa (80x45) */
    ytBox.style.cssText = 'width:80px;height:45px;background:#000;border-radius:6px;overflow:hidden;display:block;flex-shrink:0;';
    ytBox.innerHTML = '<div id="toc-yt-mount" style="width:100%;height:100%;background:#000;"></div>';
    try { ytBox.addEventListener('click', function (ev) { ev.stopPropagation(); }); } catch (eC) {}
    var slot = document.getElementById('mb-yt-slot');
    if (!slot) {
      var cover = document.getElementById('mb-cover');
      if (cover && cover.parentNode) {
        slot = document.createElement('div');
        slot.id = 'mb-yt-slot';
        slot.style.cssText = 'width:80px;height:45px;border-radius:6px;overflow:hidden;background:#000;flex-shrink:0;display:none;';
        cover.parentNode.insertBefore(slot, cover);
      }
    }
    (slot || document.body).appendChild(ytBox);
    return ytBox;
  }
  /* IFrame oficial tem de ficar visível (sem display:none nem off-screen) */
  function ytBoxShow() {
    var box = ensureYtBox();
    try {
      var slot = document.getElementById('mb-yt-slot');
      if (slot) slot.style.display = 'block';
      var cov = document.getElementById('mb-cover');
      if (cov) cov.style.display = 'none';
      box.style.display = 'block';
      box.style.visibility = 'visible';
      box.style.opacity = '1';
      box.style.pointerEvents = 'auto';
    } catch (e) {}
    return box;
  }
  function ytBoxHide(box) {
    try {
      var slot = document.getElementById('mb-yt-slot');
      if (slot) slot.style.display = 'none';
      if (box) box.style.display = 'none';
      var cov = document.getElementById('mb-cover');
      if (cov) cov.style.display = 'block';
    } catch (e) {}
  }
  function ytSetState(cur, dur, paused) {
    try {
      var st = window.__tocState;
      st.cur = cur || 0; st.dur = dur || st.dur || 0; st.paused = !!paused;
      window.__tocNow.duration = dur || (window.__tocNow && window.__tocNow.duration) || 0;
    } catch (e) {}
  }
  function ytStop() {
    try {
      if (ytPlayer && ytPlayer.stopVideo) ytPlayer.stopVideo();
    } catch (e) {}
    ytSeq++; /* invalida players/promessas antigas */
    ytOn = false; ytVid = ''; ytCur = 0; ytDur = 0; ytPaused = true; ytReady = false;
    if (ytReadyTimer) { try { clearTimeout(ytReadyTimer); } catch (eT) {} ytReadyTimer = null; }
    try { ytBoxHide(ytBox); } catch (e) {}
  }
  function ytSeek(sec) {
    try {
      if (!ytPlayer || !ytOn) return false;
      var t = Math.min(Math.max(0, sec || 0), Math.max(0, (ytDur || 0) - 1));
      ytPlayer.seekTo(t, true);
      ytCur = t;
      ytSetState(ytCur, ytDur, ytPaused);
      try { updateLyricIndex(); snapLyricToIndex(); } catch (e2) {}
      paintBar();
      return true;
    } catch (e) { return false; }
  }
  /* retoma YT em 2º plano (só com intenção: playReq). Máx 3 tentativas. */
  var ytBgTries = 0;
  function ytResumeBg() {
    try {
      if (!ytOn || !playReq || !ytPlayer) return;
      var ps = -1;
      try { ps = ytPlayer.getPlayerState ? ytPlayer.getPlayerState() : -1; } catch (ePS0) {}
      if (ps === 1 || ps === 3) { ytBgTries = 0; return; } /* já toca ou está a carregar */
      if (ytBgTries >= 3) { ytBgTries = 0; ytPaused = true; try { paintBar(); } catch (e) {} return; }
      ytBgTries++;
      try { ytPlayer.playVideo(); } catch (e) {}
      setTimeout(function () {
        try { if (ytOn && playReq) ytResumeBg(); } catch (e) {}
      }, 1500);
    } catch (e) {}
  }
  /* se o player restaurado nunca ficar pronto (iframe preto), recria-o com autoplay
     ao fim de alguns segundos — o mesmo que o "seguinte" faz e que sempre resultou. */
  function armYtReadyWatch() {
    if (!ytOn || ytReady) return;
    if (ytReadyTimer) { try { clearTimeout(ytReadyTimer); } catch (e) {} }
    ytReadyTimer = setTimeout(function () {
      ytReadyTimer = null;
      try {
        if (ytOn && playReq && !ytReady) {
          var vid = ytVid, key = currentKey;
          ytPlay(vid, key, 0, true);
        }
      } catch (e) {}
    }, 5000);
  }
  function ytToggle() {
    try {
      if (!ytOn) return false;
      if (!ytPlayer) {
        /* API/player ainda a carregar: guarda a intenção e deixa o onReady arrancar */
        TOCForeground.setUserWantsPlay(true); ytPaused = false;
        ytSetState(ytCur, ytDur, false);
        paintBar();
        armYtReadyWatch();
        return true;
      }
      /* decide pelo estado que o utilizador vê (ytPaused): se o ícone está em ▶,
         o clique TEM de tocar. No play recria-se o player com autoplay — é o
         mesmo caminho do "seguinte"/"anterior", que sempre funcionou. O
         playVideo() no iframe restaurado não arranca de forma fiável. */
      if (!ytPaused) {
        /* a tocar -> pausa */
        TOCForeground.setUserWantsPlay(false); ytPaused = true;
        try { ytPlayer.pauseVideo(); } catch (e) {}
        ytSetState(ytCur, ytDur, true);
        paintBar();
        return true;
      }
      /* play: recomeça a faixa do início, exatamente como uma nova reprodução
         (mesmo caminho do "seguinte"/"anterior") — sem seekTo, que era o que
         prendia o iframe restaurado em pausa. */
      TOCForeground.setUserWantsPlay(true); ytPaused = false; ytCur = 0;
      ytSetState(0, ytDur, false);
      paintBar();
      ytPlay(ytVid, currentKey, 0, true);
      return true;
    } catch (e) { return false; }
  }
  function endedAdvance() {
    try {
      if (upNext.length) return playQueuedNext();
      if (activeQueued) {
        activeQueued = null;
        if (sheetQueue.length) { sheetStep(1); return true; }
      }
    } catch (e) {}
    return false;
  }
  function ytOnEnded() {
    try {
      ytPaused = true;
      if (endedAdvance()) return;
      if (repeatMode === 'one') {
        ytPlayer.seekTo(0, true); ytPlayer.playVideo(); ytPaused = false;
        try { snapLyricTop(); } catch (e2) {}
        paintBar();
        return;
      }
      if (sheetQueue.length) { sheetStep(1); return; }
      TOCForeground.setUserWantsPlay(false);
      paintBar();
    } catch (e) {}
  }
  /* relógio YT: só tempo/ecrã (nunca decide o que toca). Re-arrancável: se morrer
     no 1º play, o evento PLAYING chama startYtClock() e o tempo volta a andar. */
  function startYtClock() {
      if (window.__ytClock) clearInterval(window.__ytClock);
      window.__ytClock = setInterval(function () {
        if (!ytOn || !ytPlayer || !ytPlayer.getCurrentTime) { clearInterval(window.__ytClock); window.__ytClock = null; return; }
        try {
          var c = ytPlayer.getCurrentTime() || 0;
          var d = ytPlayer.getDuration() || ytDur || 0;
          /* seguro do ícone: lê o estado real (1=playing, 2=paused, 5=cued).
             3=buffering só conta como "a tocar" enquanto o tempo avança;
             se ficar preso, o ícone volta a ▶ e o clique pode recriar o player. */
          var lastC = window.__ytLastC;
          var moved = typeof lastC === 'number' && lastC >= 0 && Math.abs(c - lastC) > 0.05;
          window.__ytLastC = c;
          if (moved) window.__ytMovedAt = Date.now();
          try {
            var ps = ytPlayer.getPlayerState ? ytPlayer.getPlayerState() : -1;
            if (ps === 1) {
              /* ps=1 mentiroso (diz que toca mas o tempo não anda) não pode
                 manter o ícone em pausa, senão o clique seguinte só pausava. */
              ytPaused = !(window.__ytMovedAt && Date.now() - window.__ytMovedAt < 2500);
            } else if (ps === 3) {
              ytPaused = !(window.__ytMovedAt && Date.now() - window.__ytMovedAt < 4000);
            } else if (ps === 2 || ps === 5 || ps === 0) ytPaused = true;
          } catch (ePS) {}
          ytCur = c; if (d) ytDur = d;
          ytSetState(ytCur, ytDur, ytPaused);
          if (!ytPaused) {
            var jumped = Math.abs(c - (window.__tocState._p || 0)) > 2;
            window.__tocState._p = c;
            var prev = window.tocLyricIndex;
            updateLyricIndex();
            if (jumped) { if (window.tocLyricIndex == null) { try { snapLyricTop(); } catch (eS) {} } else { try { snapLyricToIndex(); } catch (eS) {} } }
            else if (window.tocLyricIndex !== prev) scrollLyricToIndex();
          }
          paintBar();
        } catch (e) {}
      }, 500);
  }
  /* toca vídeo YouTube no IFrame oficial visível; gen invalida se o utilizador mudar de faixa */
  function ytPlay(vid, wkey, seekTo, autoplay) {
    failPause('Só é possível reproduzir ficheiros do catálogo');
    return;
    if (!vid) return;
    var myGen = playGen;
    var mySeq = ++ytSeq;
    var shouldPlay = autoplay !== false;
    TOCForeground.setUserWantsPlay(shouldPlay);
    ytOn = true; ytVid = vid; ytCur = seekTo || 0; ytDur = 0; ytPaused = !shouldPlay; ytReady = false;
    /* relógio: no restauro (autoplay=false) não há tolerância de buffering;
       um 3 preso é logo tratado como pausa para o play recriar o player. */
    window.__ytLastC = -1;
    window.__ytMovedAt = shouldPlay ? Date.now() : 0;
    if (ytReadyTimer) { try { clearTimeout(ytReadyTimer); } catch (eT) {} ytReadyTimer = null; }
    currentKey = wkey || '';
    try { lastStopT = Date.now(); } catch (eLT) {}
    try { SND.pause(); } catch (e) {}
    var box = ytBoxShow();
    try { paintBar(); } catch (ePB) {}
    loadYtApi().then(function (YT) {
      if (mySeq !== ytSeq || myGen !== playGen || !ytOn) return; /* já mudou de faixa / foi parado */
      function mkPlayer() {
        var mount = box.querySelector('#toc-yt-mount');
        if (!mount) { try { if (ytBox) ytBox.remove(); } catch (e0) {} ytBox = null; box = ytBoxShow(); mount = box.querySelector('#toc-yt-mount'); }
        ytPlayer = new YT.Player(mount, {
          videoId: vid,
          width: '100%', height: '100%',
          /* se o utilizador já carregou em play enquanto a API carregava, nasce a tocar */
          playerVars: { autoplay: (playReq || shouldPlay) ? 1 : 0, controls: 1, rel: 0, playsinline: 1, modestbranding: 1, origin: location.origin },
          events: {
            onReady: function (ev) {
              if (mySeq !== ytSeq || myGen !== playGen || !ytOn) { try { ev.target.stopVideo(); } catch (x) {} return; }
              ytReady = true;
              if (ytReadyTimer) { try { clearTimeout(ytReadyTimer); } catch (eT) {} ytReadyTimer = null; }
              try { ev.target.setVolume(Math.round((SND.volume || 0.8) * 100)); } catch (x) {}
              if (seekTo) {
                try {
                  ev.target.seekTo(seekTo, false); ytCur = seekTo;
                  /* o salto do seek não é "tempo a andar": sem isto um buffering
                     preso no restauro parecia saudável durante 4s. */
                  window.__ytLastC = seekTo;
                } catch (x) {}
              }
              if (!playReq) window.__ytMovedAt = 0;
              /* intenção ATUAL (não a do restauro): carregar em play antes do onReady toca já */
              if (playReq) {
                ytPaused = false;
                ytSetState(ytCur, ytDur, false);
                try { paintBar(); } catch (xP) {}
                try { ev.target.playVideo(); } catch (x) {}
                /* autoplay bloqueado no 1º call: 2ª tentativa aos 2.5s */
                setTimeout(function () {
                  try {
                    if (mySeq === ytSeq && myGen === playGen && ytOn && playReq) {
                      var ps = ev.target.getPlayerState ? ev.target.getPlayerState() : -1;
                      if (ps !== 1 && ps !== 3) ev.target.playVideo();
                    }
                  } catch (x) {}
                }, 2500);
              } else {
                try { ev.target.pauseVideo(); } catch (x) {}
              }
            },
            onStateChange: function (ev) {
              if (mySeq !== ytSeq || myGen !== playGen || !ytOn) return;
              try {
                var d = ev.target.getDuration() || 0;
                var c = ev.target.getCurrentTime() || 0;
                if (d) ytDur = d;
                ytCur = c;
                var YTS = YT.PlayerState;
                if (ev.data === YTS.PLAYING) { ytPaused = false; TOCForeground.setUserWantsPlay(true); ytBgTries = 0; try { startYtClock(); } catch (xC) {} try { flushPendingLyrics(); } catch (x) {} }
                else if (ev.data === YTS.PAUSED) { ytPaused = true; }
                else if (ev.data === YTS.BUFFERING) { /* mantém estado */ }
                else if (ev.data === YTS.ENDED) { ytOnEnded(); return; }
                ytSetState(ytCur, ytDur, ytPaused);
                var prevL = window.tocLyricIndex;
                updateLyricIndex();
                if (window.tocLyricIndex !== prevL) scrollLyricToIndex();
                paintBar();
              } catch (x) {}
            },
            onError: function (ev) {
              if (mySeq !== ytSeq || myGen !== playGen) return;
              var code = ev && ev.data;
              var msg = 'Este vídeo não permite reprodução incorporada';
              if (code === 100) msg = 'Vídeo indisponível ou removido';
              else if (code === 2) msg = 'Link do vídeo inválido';
              else if (code === 5) msg = 'Vídeo não toca neste browser';
              try { ytStop(); } catch (x) {}
              failPause(msg);
            }
          }
        });
      }
      /* player fresco por faixa: handlers presos à faixa nova. Reutilizar o player
         deixava os events da faixa anterior (ignorados por geração) → ícone preso no ▶. */
      try { if (ytPlayer && ytPlayer.destroy) ytPlayer.destroy(); } catch (xD) {}
      ytPlayer = null;
      mkPlayer();
      /* relógio: __tocState/letras continuam a andar sem events */
      startYtClock();
      /* watchdog: só repete playVideo() se o iframe ainda não arrancou */
      setTimeout(function () {
        try {
          if (mySeq === ytSeq && myGen === playGen && ytOn && playReq) ytResumeBg();
        } catch (e) {}
      }, 7000);
    }).catch(function () {
      if (mySeq !== ytSeq || myGen !== playGen) return;
      try { ytStop(); } catch (x) {}
      failPause('Não deu para carregar o player do YouTube — verifica a ligação');
      try { paintBar(); } catch (e) {}
    });
  }

  /* ---------- leitura (só lê!) do React ---------- */
  function rootEl() { return document.getElementById('root'); }
  function transport() {
    try {
      var root = rootEl();
      if (!root) return null;
      var foot = root.querySelector('div[class*="h-[84px]"]');
      if (foot) {
        var btns = null;
        try {
          var pb = foot.querySelector('button[class*="bg-white"]');
          var p = pb && pb.parentNode;
          if (p && p.querySelectorAll) {
            var b = p.querySelectorAll(':scope > button');
            if (b.length === 5) btns = { shuffle: b[0], prev: b[1], play: b[2], next: b[3], repeat: b[4] };
          }
        } catch (e) {}
        if (btns) {
          var vis = true;
          try { vis = foot.getClientRects().length > 0; } catch (e2) {}
          if (vis) return btns;
        }
      }
      var big = root.querySelector('button[class*="w-[72px]"]');
      if (big && big.parentNode && big.parentNode.querySelectorAll) {
        try {
          var b2 = big.parentNode.querySelectorAll(':scope > button');
          if (b2.length === 5) return { shuffle: b2[0], prev: b2[1], play: b2[2], next: b2[3], repeat: b2[4] };
        } catch (e) {}
      }
    } catch (e) {}
    return null;
  }

  /* ---------- abre a vista grande "AGORA A TOCAR" (React) ---------- */
  function openNowPlayingView(tries) {
    tries = tries || 0;
    /* ao tocar/clicar numa faixa: fecha o painel de resultados/lista e vai para a play view
       (só UI — a lógica de reprodução não é afectada) */
    try { if (sheet) sheet.style.display = 'none'; } catch (eS) {}
    try {
      var root = rootEl();
      if (!root) return;
      if (typeof window.tocShowNP === 'function') {
        window.tocShowNP();
        /* grava já a play view (o save periódico só corre a cada 2s;
           um F5 imediato ainda apanhava a vista anterior). */
        setTimeout(function () {
          try { if (detectViewId() === 'nowplaying') saveUIState(true); } catch (eS) {}
        }, 500);
        return;
      }
      if (root.textContent.indexOf('AGORA A TOCAR') !== -1) return;
      var foot = root.querySelector('div[class*="h-[84px]"]');
      if (!foot) {
        /* React ainda não montou: tenta outra vez em vez de ficar sem play view */
        if (tries < 10) setTimeout(function () { try { openNowPlayingView(tries + 1); } catch (eR) {} }, 500);
        return;
      }
      var btns = foot.querySelectorAll('button');
      for (var i = 0; i < btns.length; i++) {
        var cls = btns[i].className || '';
        /* overview: bg-[#1e1e1e] real; NUNCA hover:bg (coração C() → Favoritos) */
        if (cls.indexOf('hover:bg-[#1e1e1e]') !== -1) continue;
        if (cls.indexOf('rounded-full bg-[#1e1e1e]') !== -1) {
          autoClick = true;
          try { btns[i].click(); } finally { autoClick = false; }
          return;
        }
      }
      if (tries < 10) setTimeout(function () { try { openNowPlayingView(tries + 1); } catch (eR) {} }, 500);
    } catch (e) {}
  }

  /* ---------- motor: TODOS os triggers entram aqui ---------- */
  function playItem(t, queue, qi, qname) {
    if (!t) return;
    activeQueued = null;
    setQueue(queue, qi, qname, t);
    startTrack(t, qname);
  }
  function startTrack(t, qname) {
    if (!t) return;
    /* Descarta eventos/erros pendentes da faixa anterior antes de qualquer
       update ou pause nativo disparado ao iniciar a próxima faixa. */
    if (nativeAndroid) { nativeState.active = false; nativeState.failed = false; nativeState.mediaId = ''; }
    if (t.kind === 'catalog' && (t.src || t.url)) {
      mode = 'sheet';
      TOCForeground.setUserWantsPlay(true);
      try { ytStop(); } catch (e) {}
      stopAudioNow();
      setNow(t.title || 'TOC', t.artist || '', t.cover || t.thumbnail || catalogCoverFor(t) || '', false, Number(t.duration) || 0);
      assignSrc(t.src || t.url, trackKey(t));
      SND.play().catch(function () {});
      try { syncReactPlayIcon(); } catch (e) {}
      paintBar();
      renderSheet();
      openNowPlayingView();
      return;
    }
    mode = 'sheet';
    TOCForeground.setUserWantsPlay(true);
    stopAudioNow();
    if (t.kind === 'local' || t.kind === 'web' || t.kind === 'catalog') pushRecent(t);
    if (t.kind === 'web') {
      try { webAdd(t); } catch (e) {}
      try { renderLibPanel(); syncGlobals(); } catch (e) {}
      playWebTrack(t.ref, null, null, qname);
      openNowPlayingView();
      return;
    }
    var url = libURL[t.lid];
    if (!url) { toast('Ficheiro indisponível'); return; }
    var nm = '';
    for (var i = 0; i < lib.length; i++) if (lib[i].lid === t.lid) nm = lib[i].name;
    /* ficheiros locais: "Artista - Título" → procura a letra com artista real (nunca "Biblioteca • offline") */
    var pa = splitArtistTitle(nm);
    setNow(pa.title || nm || 'Ficheiro local', pa.artist || '', coverFor(t.lid, nm), true, (typeof durCache !== 'undefined' && durCache[t.lid]) || 0);
    assignSrc(url, trackKey(t));
    SND.play().catch(function () {});
    renderSheet();
    openNowPlayingView();
  }
  function playQueuedNext() {
    if (!upNext.length) return false;
    var qt = upNext.shift();
    activeQueued = qt;
    toast('Da fila: ' + trackName(qt));
    startTrack(qt, 'Fila');
    return true;
  }
  function nativePlayWeb(ref, wkey, myGen, raw, silentResolve) {
    if (myGen !== playGen) return;
    raw = String(raw || '').trim();
    var catalogHit = catalogMatchUrl(raw);
    if (!catalogHit) raw = '';
    else {
      ref.url = catalogHit.src;
      ref.original_url = catalogHit.src;
      ref.source = 'catalog';
      ref.uploader = catalogHit.artist || ref.uploader || '';
      ref.duration = catalogHit.duration || ref.duration || 0;
      ref.thumbnail = catalogHit.cover || catalogCoverFor(catalogHit) || ref.thumbnail || '';
    }
    var liveKey = trackKey({ kind: 'web', ref: ref }) || wkey;
    assignSrc('', liveKey);
    if (raw) {
      TOCForeground.setUserWantsPlay(true);
      nativeSendPlaylist(0, true).then(function () {
        try { paintBar(); } catch (eP) {}
      }).catch(function () {
        if (myGen === playGen) failPause('Não foi possível reproduzir esta faixa');
      });
      return;
    }
    catalogLookup(ref.title, ref.uploader, function (hit) {
      if (myGen !== playGen) return;
      if (!hit || !hit.url) { failPause('Faixa não encontrada na biblioteca local'); return; }
      ref.url = hit.url;
      ref.original_url = hit.url;
      ref.source = 'catalog';
      if (!ref.uploader && hit.uploader) ref.uploader = hit.uploader;
      if (!ref.thumbnail && hit.thumbnail) ref.thumbnail = hit.thumbnail;
      if (!ref.duration && hit.duration) ref.duration = hit.duration;
      try { setNow(ref.title || hit.title || 'TOC', ref.uploader || hit.uploader || '', ref.thumbnail || hit.thumbnail || '', false, ref.duration || 0); } catch (eN) {}
      nativePlayWeb(ref, wkey, myGen, hit.url, true);
    });
  }
  function playWebTrack(ref, queue, qi, qname) {
    if (!ref) return;
    mode = 'sheet';
    TOCForeground.setUserWantsPlay(true);
    if (queue && queue.length) setQueue(queue, qi, qname, { kind: 'web', ref: ref });
    var myGen = playGen;
    /* metadados e letra mudam JÁ (mesmo antes da resolução assíncrona no catálogo) */
    setNow(ref.title || 'TOC', ref.uploader || '', ref.thumbnail || '', false, Number(ref.duration) || 0);
    openNowPlayingView();
    function startCatalogTrack(hit) {
      if (myGen !== playGen) return;
      var src = String(hit && (hit.src || hit.url) || '').trim();
      if (!hit || !src) { failPause('Esta faixa não está no catálogo'); return; }
      ref.title = hit.title || ref.title || 'Faixa do catálogo';
      ref.uploader = hit.artist || hit.uploader || ref.uploader || '';
      ref.url = src;
      ref.original_url = src;
      ref.source = 'catalog';
      ref.duration = Number(hit.duration) || Number(ref.duration) || 0;
      ref.thumbnail = hit.cover || hit.thumbnail || catalogCoverFor(hit) || '';
      var wkey = trackKey({ kind: 'web', ref: ref });
      setNow(ref.title, ref.uploader, ref.thumbnail, false, ref.duration, true);
      try { webAdd({ kind: 'web', ref: { title: ref.title, uploader: ref.uploader, thumbnail: ref.thumbnail, url: src, original_url: src, source: 'catalog', duration: ref.duration } }); } catch (e) {}
      try { if (typeof renderLibPanel === 'function') renderLibPanel(); } catch (e) {}
      try { renderSheet(); } catch (e) {}
      if (nativeAndroid) {
        nativePlayWeb(ref, wkey, myGen, src, true);
        return;
      }
      assignSrc(src, wkey);
      SND.play().catch(function () {});
    }
    var exact = catalogMatchUrl(ref.url || ref.original_url || '');
    if (exact) startCatalogTrack(exact);
    else catalogLookup(ref.title, ref.uploader, startCatalogTrack);
  }
  function sheetStep(dir) {
    try {
      if (dir < 0 && nowCur() > 3) {
        if (ytOn) { ytSeek(0); return; }
        try { SND.currentTime = 0; } catch (e) {}
        return;
      }
      if (dir > 0 && upNext.length) { playQueuedNext(); return; }
      if (activeQueued) activeQueued = null;
      if (sheetQueue.length) {
        var n = sheetQi + dir;
        if (n >= sheetQueue.length) {
          if (repeatMode === 'off') { TOCForeground.setUserWantsPlay(false); try { if (ytOn) ytToggle(); else SND.pause(); } catch (e) {} paintBar(); return; }
          n = shuffleOn && sheetQueue.length > 1 ? Math.floor(Math.random() * sheetQueue.length) : 0;
        }
        if (n < 0) n = sheetQueue.length - 1;
        if (dir > 0 && shuffleOn && sheetQueue.length > 1) {
          var guard = 0;
          while (n === sheetQi && guard++ < 8) n = Math.floor(Math.random() * sheetQueue.length);
        }
        sheetQi = n;
        mode = 'sheet';
        playItem(sheetQueue[n], sheetQueue, sheetQi, sheetName);
        return;
      }
    } catch (e) {}
  }
  function toggleAll() {
    try {
      if (ytOn) {
        if (ytPlayer) { ytToggle(); return true; }
        /* API/player ainda a carregar: guarda a intenção sem reiniciar a faixa (não volta a 0:00) */
        TOCForeground.setUserWantsPlay(true); ytPaused = false;
        ytSetState(ytCur, ytDur, false);
        paintBar();
        armYtReadyWatch();
        return true;
      }
      var wk = wantKey();
      if (nativeAndroid && nativeState.active && currentKey && currentKey === wk) {
        if (TOCForeground.getUserWantsPlay()) {
          TOCForeground.setUserWantsPlay(false);
          SND.pause();
        } else {
          setupIOSAudioSession();
          TOCForeground.setUserWantsPlay(true);
          SND.play().catch(function () {});
        }
        paintBar();
        return true;
      }
      if (SND.src && currentKey === wk) {
        if (SND.paused) { setupIOSAudioSession(); TOCForeground.setUserWantsPlay(true); SND.play().catch(function () {}); }
        else { TOCForeground.setUserWantsPlay(false); SND.pause(); }
        paintBar();
        return true;
      }
      if (activeQueued) {
        startTrack(activeQueued, 'Fila');
        return true;
      }
      if (sheetQueue.length && sheetQi >= 0 && sheetQi < sheetQueue.length) {
        playItem(sheetQueue[sheetQi], sheetQueue, sheetQi, sheetName);
        return true;
      }
      if (upNext.length) return playQueuedNext();
    } catch (e) {}
    return false;
  }
  /* 2º PLANO: pausa involuntária com intenção de tocar → retoma sozinho.
     Pausa do utilizador põe playReq=false primeiro: nunca luta contra o dono. */
  var lastStopT = 0;
  try {
    SND.addEventListener('pause', function () {
      try {
        if (!playReq || ytOn) return;
        /* o shim de visibilidade força document.hidden=false; a intenção
           (playReq) é que decide — pausa involuntária do sistema retoma já. */
        if (Date.now() - lastStopT < 800) return;
        if (!SND.src || !(SND.currentTime > 0)) return;
        try { var p = SND.play(); if (p && p.catch) p.catch(function () {}); } catch (e) {}
        setTimeout(function () {
          try { if (playReq && !ytOn && SND.paused && SND.src && (Date.now() - lastStopT > 800)) { var p2 = SND.play(); if (p2 && p2.catch) p2.catch(function () {}); } } catch (e) {}
        }, 1500);
      } catch (e) {}
    });
  } catch (e) {}
  var webRetries = {};
  /* erro final: desistir em vez de retomar em loop — intenção off + pause de estado */
  function failPause(msg) {
    try { TOCForeground.setUserWantsPlay(false); } catch (e1) {}
    try { setMsState('paused'); } catch (e2) {}
    /* sem notificações de erro (YouTube/catálogo): o player apenas pausa em silêncio */
    try { paintBar(); } catch (e4) {}
  }
  SND.addEventListener('error', function () {
    try {
      if (currentKey && currentKey.charAt(0) === 'W' && playReq) {
        webRetries[currentKey] = (webRetries[currentKey] || 0) + 1;
        if (webRetries[currentKey] > 1) {
          failPause('Ficheiro do catálogo indisponível');
          return;
        }
        var cur = activeQueued || ((sheetQueue.length && sheetQi >= 0 && sheetQi < sheetQueue.length) ? sheetQueue[sheetQi] : null);
        if (cur && cur.kind === 'web' && cur.ref) {
          var rk = currentKey;
          var rGen = playGen;
          catalogLookup(cur.ref.title, cur.ref.uploader, function (hit) {
            if (currentKey !== rk || rGen !== playGen) return;
            if (!hit || !hit.url) { failPause('Esta faixa não está no catálogo'); return; }
            cur.ref.url = hit.url;
            cur.ref.original_url = hit.url;
            cur.ref.source = 'catalog';
            cur.ref.thumbnail = hit.thumbnail || '';
            if (nativeAndroid) nativePlayWeb(cur.ref, rk, rGen, hit.url, true);
            else {
              assignSrc(hit.url, rk);
              SND.play().catch(function () {});
            }
          });
        } else {
          failPause('Ficheiro do catálogo indisponível');
        }
      }
    } catch (e) {}
  });
  SND.addEventListener('ended', function () {
    try {
      if (endedAdvance()) return;
      if (repeatMode === 'one') {
        try { SND.currentTime = 0; SND.play().catch(function () {}); } catch (e) {}
        try { snapLyricTop(); } catch (e2) {}
        return;
      }
      if (sheetQueue.length) { sheetStep(1); return; }
      TOCForeground.setUserWantsPlay(false);
      setMsState('paused');
      paintBar();
    } catch (e) {}
  });
  SND.addEventListener('play', function () { try { setMsState('playing'); paintBar(); } catch (e) {} });
  SND.addEventListener('playing', function () { try { setMsState('playing'); flushPendingLyrics(); updateLyricIndex(); paintBar(); } catch (e) {} });
  SND.addEventListener('canplay', function () { try { flushPendingLyrics(); } catch (e) {} });
  SND.addEventListener('pause', function () { try { if (!ytOn) setMsState('paused'); paintBar(); } catch (e) {} });
  var _prevAudioT = 0;
  SND.addEventListener('timeupdate', function () {
    try {
      var st = window.__tocState;
      st.cur = SND.currentTime || 0;
      st.dur = nowDur() || st.dur || 0;
      st.paused = !!SND.paused;
      /* salto (avançar/recuar/repeat): cola logo na linha certa, sem arrastar */
      var jumped = Math.abs(st.cur - _prevAudioT) > 2;
      _prevAudioT = st.cur;
      var prev = window.tocLyricIndex;
      updateLyricIndex();
      if (jumped) {
        if (window.tocLyricIndex == null) { try { snapLyricTop(); } catch (eS) {} }
        else { try { snapLyricToIndex(); } catch (eS) {} }
      }
      else if (window.tocLyricIndex !== prev) scrollLyricToIndex();
    } catch (e) {}
  });
  SND.addEventListener('seeked', function () {
    try {
      _prevAudioT = SND.currentTime || 0;
      updateLyricIndex();
      if (window.tocLyricIndex == null) { try { snapLyricTop(); } catch (eS) {} }
      else { try { snapLyricToIndex(); } catch (eS) {} }
      try { paintBar(); } catch (eP) {}
    } catch (e) {}
  });
  SND.addEventListener('durationchange', function () {
    try {
      if (SND.readyState >= 1 && isFinite(SND.duration) && SND.duration > 0) _sndDurKey = currentKey;
      window.__tocState.dur = nowDur() || (window.__tocNow && window.__tocNow.duration) || 0;
    } catch (e) {}
  });
  SND.addEventListener('loadedmetadata', function () {
    try {
      if (isFinite(SND.duration) && SND.duration > 0) _sndDurKey = currentKey;
      window.__tocState.dur = nowDur() || SND.duration || 0;
      try {
        if (currentKey && currentKey.charAt(0) === 'L' && SND.duration && typeof durCache !== 'undefined') {
          var _dl = currentKey.slice(2);
          if (!durCache[_dl]) { durCache[_dl] = Math.floor(SND.duration) || 0; saveDurCache(); try { syncGlobals(); } catch (eS) {} }
        }
      } catch (eD) {}
      var nd = Math.round(SND.duration || 0);
      var empty = !window.tocLyricTimes || !window.tocLyricTimes.length;
      /* nd<55 = preview/fragmento de 30s: mantém a letra da faixa completa (os 1ºs 30s batem) */
      if (nd >= 55 && now.title && (empty || Math.abs(SND.duration - lyrFetchedDur) > 2) && lyrDurTried !== (now.title + '|' + nd)) {
        lyrDurTried = now.title + '|' + nd;
        fetchLyrics(now.title, now.artist, SND.duration);
      }
    } catch (e) {}
  });
  if (nativeAndroid) {
    /* A posição e duração reais vêm do MediaPlayer no serviço, não do elemento Audio vazio. */
    try { setInterval(function () {
      if (!nativeState.active) return;
      var plug = nativePlugin();
      if (!plug || !plug.getState) return;
      plug.getState().then(function (st) {
        applyNativePlaybackState(st);
      }).catch(function () {});
    }, 1000); } catch (e) {}
  }

  /* ---------- IndexedDB (ficheiros offline) ---------- */
  var DB = null;
  function idb() {
    return new Promise(function (res) {
      if (DB) return res(DB);
      try {
        var rq = indexedDB.open('toca', 1);
        rq.onupgradeneeded = function () { rq.result.createObjectStore('files', { keyPath: 'lid' }); };
        rq.onsuccess = function () { DB = rq.result; res(DB); };
        rq.onerror = function () { res(null); };
      } catch (e) { res(null); }
    });
  }
  function idbAll() {
    return idb().then(function (db) {
      return new Promise(function (res) {
        if (!db) return res([]);
        try {
          var tx = db.transaction('files', 'readonly').objectStore('files').getAll();
          tx.onsuccess = function () { res(tx.result || []); };
          tx.onerror = function () { res([]); };
        } catch (e) { res([]); }
      });
    });
  }
  function idbPut(rec) {
    return idb().then(function (db) {
      return new Promise(function (res) {
        if (!db) return res(false);
        try {
          var tx = db.transaction('files', 'readwrite').objectStore('files').put(rec);
          tx.onsuccess = function () { res(true); };
          tx.onerror = function () { res(false); };
        } catch (e) { res(false); }
      });
    });
  }
  /* confirmação de persistência: lê de volta e valida o blob */
  function idbGet(lid) {
    return idb().then(function (db) {
      return new Promise(function (res) {
        if (!db) return res(null);
        try {
          var tx = db.transaction('files', 'readonly').objectStore('files').get(lid);
          tx.onsuccess = function () { res(tx.result || null); };
          tx.onerror = function () { res(null); };
        } catch (e) { res(null); }
      });
    });
  }
  function idbDel(lid) {
    return idb().then(function (db) {
      return new Promise(function (res) {
        if (!db) return res();
        try {
          var tx = db.transaction('files', 'readwrite').objectStore('files').delete(lid);
          tx.onsuccess = function () { res(); };
          tx.onerror = function () { res(); };
        } catch (e) { res(); }
      });
    });
  }

  /* ---------- playlists (localStorage) ---------- */
  function plsLoad() {
    try {
      playlists = JSON.parse(localStorage.getItem('toca.playlists.v1') || '[]');
      var before = JSON.stringify(playlists);
      playlists.forEach(function (p) { p.tracks = (p.tracks || []).filter(function (t) { return t && t.kind !== 'demo'; }); });
      if (JSON.stringify(playlists) !== before) plsSave();
    } catch (e) { playlists = []; }
  }
  function plsSave() { try { localStorage.setItem('toca.playlists.v1', JSON.stringify(playlists)); } catch (e) {} }
  function plsGet(pid) {
    try {
      if (pid == null) return null;
      pid = String(pid);
      for (var i = 0; i < playlists.length; i++) if (String(playlists[i].pid) === pid) return playlists[i];
    } catch (e) {}
    return null;
  }
  var weblib = []; // faixas da net guardadas na BIBLIOTECA [{track, fav}] — Favoritos só via like (fav:true)
  function webLoad() {
    try {
      if (!localStorage.getItem('toca.weblib.zerada.v1')) {
        try { localStorage.setItem('toca.weblib.zerada.v1', '1'); } catch (e) {}
        try { localStorage.removeItem('toca.weblib.v1'); } catch (e) {}
        try { localStorage.removeItem('toc.recent'); } catch (e) {}
        try { localStorage.setItem('toca.weblib.migrated', '1'); } catch (e) {}
        weblib = [];
        return;
      }
      weblib = JSON.parse(localStorage.getItem('toca.weblib.v1') || '[]');
      var n0 = weblib.length;
      weblib = weblib.filter(function (x) { return x && x.track && x.track.kind !== 'demo'; });
      /* migração: play antigo marcava fav:true → Biblioteca; Favoritos só com like explícito pós-mig */
      var needSave = weblib.length !== n0;
      if (!localStorage.getItem('toca.weblib.migrated')) {
        weblib.forEach(function (x) { if (x.fav !== false) { x.fav = false; needSave = true; } });
        try { localStorage.setItem('toca.weblib.migrated', '1'); } catch (e) {}
      } else {
        weblib.forEach(function (x) { if (x.fav !== true) { x.fav = false; needSave = true; } });
      }
      if (needSave) webSave();
    } catch (e) { weblib = []; }
  }
  function webSave() { try { localStorage.setItem('toca.weblib.v1', JSON.stringify(weblib)); } catch (e) {} }
  function webKey(t) {
    if (!t) return '';
    if (t.kind === 'web' && t.ref) return 'W:' + (t.ref.url || '') + '|' + (t.ref.title || '');
    return '';
  }
  /* LÓGICA SIMPLES: 1 faixa = 1 entrada. Título+artista normalizados = identidade. */
  function webCanon(t) {
    if (!t) return '';
    if (t.kind === 'web' && t.ref) return norm(t.ref.title) + '|' + norm(t.ref.uploader || '');
    if (t.kind === 'local') {
      for (var i = 0; i < lib.length; i++) if (lib[i].lid === t.lid) return 'L:' + norm(lib[i].name);
      return '';
    }
    return webKey(t);
  }
  function libHasTitle(name) {
    var n = norm(name);
    if (!n) return false;
    for (var i = 0; i < lib.length; i++) if (norm(lib[i].name) === n) return true;
    return false;
  }
  /* mesma música? canónica exata OU mesmo título com artista contido ("Nas" vs "Nas - Topic").
     Títulos iguais de artistas diferentes ("Mockingbird" Eminem vs Tiësto) NÃO fundem. */
  function sameWebRef(a, b) {
    if (!a || !b) return false;
    try {
      var ka = webKey(a), kb = webKey(b);
      if (ka && ka === kb) return true;
      var ca = webCanon(a), cb = webCanon(b);
      if (ca && ca === cb) return true;
      var ta = norm(a.ref && a.ref.title), tb = norm(b.ref && b.ref.title);
      if (!ta || ta !== tb) return false;
      var ua = norm(a.ref && a.ref.uploader), ub = norm(b.ref && b.ref.uploader);
      if (!ua || !ub) return true;
      if (ua === ub || ua.indexOf(ub) !== -1 || ub.indexOf(ua) !== -1) return true;
    } catch (e) {}
    return false;
  }
  function weblibHas(t) {
    if (!t) return -1;
    for (var i = 0; i < weblib.length; i++) {
      var e = weblib[i].track;
      if (!e) continue;
      if (sameWebRef(e, t)) return i;
    }
    return -1;
  }
  /* SEM REPETIR de sessão nenhuma: dedupe por canónica + título/artista; funde "X" vs "X - Topic" */
  function dedupeWeb() {
    try {
      var kept = [], changed = false;
      for (var i = 0; i < weblib.length; i++) {
        var x = weblib[i];
        if (!x || !x.track) { changed = true; continue; }
        var dup = false;
        for (var j = 0; j < kept.length; j++) {
          if (sameWebRef(kept[j].track, x.track)) { dup = true; break; }
        }
        /* promovida a offline: já existe o ficheiro local — a Biblioteca já tem */
        if (!dup && x.track.kind === 'web' && x.track.ref && libHasTitle(x.track.ref.title)) dup = true;
        if (dup) { changed = true; continue; }
        kept.push(x);
      }
      if (changed) { weblib = kept; webSave(); try { syncGlobals(); } catch (e) {} }
    } catch (e) {}
  }
  /* play → BIBLIOTECA (fav:false). Like → Favoritos (toggleFavTrack põe fav:true). Nunca duplicar. */
  function webAdd(t, fav) {
    var k = webKey(t);
    if (!k) return -1;
    var ex = weblibHas(t);
    if (ex >= 0) return ex;
    /* já existe como ficheiro local/offline? não duplicar — a Biblioteca já tem */
    if (t && t.kind === 'web' && t.ref && libHasTitle(t.ref.title)) return -2;
    weblib.push({ track: t, fav: fav === true });
    webSave();
    try { syncGlobals(); } catch (e) {}
    return weblib.length - 1;
  }
  function trackSame(a, b) {
    if (!a || !b) return false;
    try {
      if (trackKey(a) && trackKey(a) === trackKey(b)) return true;
    } catch (e) {}
    try {
      if (a.kind === 'web' && b.kind === 'web' && sameWebRef(a, b)) return true;
    } catch (e) {}
    var ka = '', kb = '';
    try { ka = webCanon(a); kb = webCanon(b); } catch (e) {}
    if (ka && ka === kb) return true;
    try {
      var na = norm(trackName(a)), nb = norm(trackName(b));
      if (na && na === nb) return true;
    } catch (e) {}
    return false;
  }
  /* ---------- capas verdadeiras: arte embutida (mp3/m4a/flac) → pesquisa → letra ---------- */
  var coverURL = {};   // lid -> objectURL/blob:http (memória)
  var coverBlobs = {}; // lid -> Blob (p/ extrair a embutida)
  var coverSearch = {}; // norm(título) -> thumbnail http (persistida)
  try { coverSearch = JSON.parse(localStorage.getItem('toc.covers') || '{}') || {}; } catch (e) { coverSearch = {}; }
  var catalogArtworkCache = {};
  try { catalogArtworkCache = JSON.parse(localStorage.getItem('toc.catalog.covers') || '{}') || {}; } catch (e) { catalogArtworkCache = {}; }
  function isOfficialCatalogArtwork(url) {
    return /^https:\/\/(?:[a-z0-9-]+\.)?(?:dzcdn\.net|mzstatic\.com)\//i.test(String(url || '').trim());
  }
  function saveCoverSearch() { try { localStorage.setItem('toc.covers', JSON.stringify(coverSearch)); } catch (e) {} }
  function saveCatalogArtworkCache() { try { localStorage.setItem('toc.catalog.covers', JSON.stringify(catalogArtworkCache)); } catch (e) {} }
  function coverFor(lid, title) {
    try {
      if (lid && coverURL[lid]) return coverURL[lid];
      var n = norm(title || '');
      if (n && coverSearch[n]) return coverSearch[n];
    } catch (e) {}
    return '';
  }
  function blobBytes(blob, maxMB) {
    return new Promise(function (res) {
      try {
        var size = blob.size || 0;
        var lim = (maxMB || 12) * 1024 * 1024;
        var sl = size > lim ? blob.slice(0, lim) : blob; // moov no fim em ficheiros gigantes pode falhar — aceitável
        var fr = new FileReader();
        fr.onload = function () { res(fr.result); };
        fr.onerror = function () { res(null); };
        fr.readAsArrayBuffer(sl);
      } catch (e) { res(null); }
    });
  }
  function apicFromID3(buf) {
    try {
      var b = new Uint8Array(buf);
      if (b.length < 16 || b[0] !== 0x49 || b[1] !== 0x44 || b[2] !== 0x33) return null;
      var ver = b[3];
      var tagSize = ((b[6] & 0x7F) << 21) | ((b[7] & 0x7F) << 14) | ((b[8] & 0x7F) << 7) | (b[9] & 0x7F);
      var pos = 10, end = Math.min(b.length, 10 + tagSize);
      if ((b[5] & 0x40) && pos + 4 <= end) { /* extended header */
        var eh = ver >= 4 ? (((b[pos] & 0x7F) << 21) | ((b[pos + 1] & 0x7F) << 14) | ((b[pos + 2] & 0x7F) << 7) | (b[pos + 3] & 0x7F))
                          : ((b[pos] << 24) | (b[pos + 1] << 16) | (b[pos + 2] << 8) | b[pos + 3]);
        pos += 4 + eh;
      }
      while (pos + 10 <= end) {
        var id = String.fromCharCode(b[pos], b[pos + 1], b[pos + 2], b[pos + 3]);
        if (id === '\0\0\0\0' || id.charCodeAt(0) < 32) break;
        var sz = ver >= 4 ? (((b[pos + 4] & 0x7F) << 21) | ((b[pos + 5] & 0x7F) << 14) | ((b[pos + 6] & 0x7F) << 7) | (b[pos + 7] & 0x7F))
                          : ((b[pos + 4] << 24) | (b[pos + 5] << 16) | (b[pos + 6] << 8) | b[pos + 7]);
        if (sz <= 0 || sz > end - pos - 10 || sz > 12 * 1024 * 1024) break;
        if (id === 'APIC') {
          var p = pos + 10, fend = p + sz;
          var enc = b[p++];
          var mime = '';
          while (p < fend && b[p] !== 0) { mime += String.fromCharCode(b[p++]); }
          p++;
          p++; /* picture type */
          if (enc === 1 || enc === 2) { while (p + 1 < fend && !(b[p] === 0 && b[p + 1] === 0)) p++; p += 2; }
          else { while (p < fend && b[p] !== 0) p++; p++; }
          if (fend - p > 200) {
            var m2 = 'image/jpeg';
            if (b[p] === 0x89 && b[p + 1] === 0x50) m2 = 'image/png';
            else if (b[p] === 0xFF && b[p + 1] === 0xD8) m2 = 'image/jpeg';
            else if (/png/i.test(mime)) m2 = 'image/png';
            return { bytes: b.slice(p, fend), mime: m2 };
          }
          return null;
        }
        pos += 10 + sz;
      }
    } catch (e) {}
    return null;
  }
  function covrFromMP4(buf) {
    try {
      var b = new Uint8Array(buf), dv = new DataView(buf);
      for (var i = 0; i + 16 < b.length; i++) {
        if (b[i] === 0x63 && b[i + 1] === 0x6F && b[i + 2] === 0x76 && b[i + 3] === 0x72) { /* 'covr' */
          for (var j = i + 4; j + 16 < b.length && j < i + 65536; j++) {
            if (b[j + 4] === 0x64 && b[j + 5] === 0x61 && b[j + 6] === 0x74 && b[j + 7] === 0x61) { /* 'data' */
              var sz = dv.getUint32(j);
              if (sz > 24 && j + sz <= b.length) {
                var dtype = dv.getUint32(j + 8), st = j + 16, en = j + sz;
                if (en - st > 200) {
                  var m = dtype === 14 ? 'image/png' : 'image/jpeg';
                  if (b[st] === 0x89 && b[st + 1] === 0x50) m = 'image/png';
                  else if (!(b[st] === 0xFF && b[st + 1] === 0xD8) && dtype !== 13 && dtype !== 14) continue;
                  return { bytes: b.slice(st, en), mime: m };
                }
              }
            }
          }
        }
      }
    } catch (e) {}
    return null;
  }
  function picFromFLAC(buf) {
    try {
      var b = new Uint8Array(buf), dv = new DataView(buf);
      if (b.length < 16 || b[0] !== 0x66 || b[1] !== 0x4C || b[2] !== 0x61 || b[3] !== 0x43) return null;
      var p = 4;
      while (p + 4 <= b.length) {
        var last = (b[p] & 0x80) !== 0, type = b[p] & 0x7F, len = (b[p + 1] << 16) | (b[p + 2] << 8) | b[p + 3];
        p += 4;
        if (len < 0 || p + len > b.length) break;
        if (type === 6 && len > 40) {
          var q = p;
          var ml = dv.getUint32(q); q += 4 + ml;
          var dl = dv.getUint32(q); q += 4 + dl;
          q += 16;
          var dlen = dv.getUint32(q); q += 4;
          if (dlen > 200 && q + dlen <= p + len) {
            var m = (b[q] === 0x89 && b[q + 1] === 0x50) ? 'image/png' : 'image/jpeg';
            return { bytes: b.slice(q, q + dlen), mime: m };
          }
          return null;
        }
        p += len;
        if (last) break;
      }
    } catch (e) {}
    return null;
  }
  function artFromBuffer(buf) {
    if (!buf || buf.byteLength < 16) return null;
    try {
      var b = new Uint8Array(buf);
      if (b[0] === 0x49 && b[1] === 0x44 && b[2] === 0x33) return apicFromID3(buf);
      if (b[0] === 0x66 && b[1] === 0x4C && b[2] === 0x61 && b[3] === 0x43) return picFromFLAC(buf);
      var head = '';
      for (var i = 0; i < 12 && i < b.length; i++) head += String.fromCharCode(b[i]);
      if (head.indexOf('ftyp') !== -1) return covrFromMP4(buf);
    } catch (e) {}
    return null;
  }
  var coverBusy = false;
  function ensureCovers() {
    if (coverBusy) return;
    var queue = [];
    try { queue = lib.filter(function (f) { return !coverURL[f.lid] && !coverSearch[norm(f.name)]; }); } catch (e) { queue = []; }
    if (!queue.length) return;
    coverBusy = true;
    var ix = 0;
    function done() {
      try { syncGlobals(); } catch (e) {}
      try { renderLibPanel(); } catch (e) {}
      try { paintCovers(); } catch (e) {}
    }
    function next() {
      if (ix >= queue.length) { coverBusy = false; done(); return; }
      var f = queue[ix++];
      function useSearch() {
        var pa = splitArtistTitle(f.name);
        var request = '/api/catalog/artwork?title=' + encodeURIComponent(pa.title || f.name) + '&artist=' + encodeURIComponent(pa.artist || '');
        fetch(api(request)).then(function (r) { return r.json(); }).then(function (d) {
          try {
            if (d && d.url) { coverSearch[norm(f.name)] = d.url; saveCoverSearch(); }
          } catch (e) {}
          try { syncGlobals(); } catch (e2) {}
          setTimeout(next, 150);
        }).catch(function () { setTimeout(next, 150); });
      }
      var blob = coverBlobs[f.lid];
      if (blob) {
        blobBytes(blob).then(function (buf) {
          var art = buf ? artFromBuffer(buf) : null;
          if (art && art.bytes && art.bytes.length > 200) {
            try {
              var u = URL.createObjectURL(new Blob([art.bytes], { type: art.mime }));
              if (u) { coverURL[f.lid] = u; try { syncGlobals(); } catch (e) {} setTimeout(next, 60); return; }
            } catch (e) {}
          }
          useSearch();
        });
      } else useSearch();
    }
    next();
  }
  /* repinta imgs do React que ainda têm placeholder/logo (os cartões lêem coverFor no render) */
  function paintCovers() {
    try {
      var map = {}, k;
      for (var i = 0; i < lib.length; i++) {
        var u = coverURL[lib[i].lid] || coverSearch[norm(lib[i].name)];
        if (u) map[norm(lib[i].name)] = u;
      }
      for (var w = 0; w < weblib.length; w++) {
        var t = (weblib[w] || {}).track;
        if (t && t.ref && t.ref.thumbnail) map[norm(t.ref.title)] = t.ref.thumbnail;
      }
      for (var c = 0; c < catalogAll.length; c++) {
        var art = catalogCoverFor(catalogAll[c]);
        if (art) map[norm(catalogAll[c].title)] = art;
      }
      var keys = Object.keys(map);
      if (!keys.length) return;
      var imgs = document.querySelectorAll('#root img');
      for (var m = 0; m < imgs.length; m++) {
        var im = imgs[m];
        if (!im) continue;
        /* logótipos TOC nunca são capas de música (sidebar/header/empty-state) */
        if (im.getAttribute('data-toc-logo') || im.getAttribute('data-toc-logo-mobile')) continue;
        if (String(im.getAttribute('alt') || '').trim().toUpperCase() === 'TOC') continue;
        var cur = im.getAttribute('src') || '';
        /* só repinta placeholders/avatares; capas já reais ficam como estão */
        if (cur && cur.indexOf('toca_logo') === -1 && cur.indexOf('toc_slogan_5.png') === -1 && cur.indexOf('unsplash') === -1) continue;
        var card = im.closest ? im.closest('div[class*="cursor-pointer"]') : null;
        var scope = card ? card.textContent : ((im.parentElement && im.parentElement.parentElement) ? im.parentElement.parentElement.textContent : '');
        var n = norm(scope || '');
        if (!n) continue;
        for (var x = 0; x < keys.length; x++) {
          if (keys[x] && n.indexOf(keys[x]) !== -1) {
            if (cur !== map[keys[x]]) im.setAttribute('src', map[keys[x]]);
            break;
          }
        }
      }
    } catch (e) {}
  }
  var catalogArtworkPending = [], catalogArtworkQueued = {}, catalogArtworkBusy = false, catalogArtworkPaintTimer = null;
  function queueCatalogArtworkPaint() {
    if (catalogArtworkPaintTimer) return;
    catalogArtworkPaintTimer = setTimeout(function () {
      catalogArtworkPaintTimer = null;
      try { syncGlobals(); } catch (e) {}
      try { TOCForeground.sync(true); } catch (e6) {}
      try { renderSheet(); } catch (e2) {}
      try { renderLibPanel(); } catch (e3) {}
      try { paintCovers(); } catch (e4) {}
      try { paintBar(); } catch (e5) {}
    }, 250);
  }
  function ensureCatalogCovers(list) {
    list = list || catalogAll;
    for (var i = 0; i < list.length; i++) {
      var c = list[i];
      var id = String(c && c.id || '');
      if (!c || !id || !c.title || !c.artist || catalogCoverFor(c) || catalogArtworkQueued[id]) continue;
      catalogArtworkQueued[id] = true;
      catalogArtworkPending.push(c);
    }
    if (catalogArtworkBusy || !catalogArtworkPending.length) return;
    catalogArtworkBusy = true;
    var active = 0;
    function pump() {
      while (active < 5 && catalogArtworkPending.length) {
        (function (c) {
          active++;
          var query = '/api/catalog/artwork?title=' + encodeURIComponent(c.title || '') +
            '&artist=' + encodeURIComponent(c.artist || '') + '&album=' + encodeURIComponent(c.album || '');
          fetchJsonTimed(api(query), 12000).then(function (d) {
            var cover = String(d && d.url || '').trim();
            if (!isOfficialCatalogArtwork(cover)) return;
            var id = String(c.id || '');
            c.cover = cover;
            if (id) catalogArtworkCache[id] = cover;
            coverSearch[norm(String(c.title || '') + ' ' + String(c.artist || ''))] = cover;
            if (!coverSearch[norm(c.title || '')]) coverSearch[norm(c.title || '')] = cover;
            saveCatalogArtworkCache();
            saveCoverSearch();
            for (var w = 0; w < weblib.length; w++) {
              var ref = weblib[w] && weblib[w].track && weblib[w].track.ref;
              if (ref && norm(ref.title) === norm(c.title) && norm(ref.uploader) === norm(c.artist)) ref.thumbnail = cover;
            }
            for (var p = 0; p < playlists.length; p++) {
              var tracks = playlists[p] && playlists[p].tracks || [];
              for (var ti = 0; ti < tracks.length; ti++) {
                var pref = tracks[ti] && tracks[ti].ref;
                if (pref && norm(pref.title) === norm(c.title) && norm(pref.uploader) === norm(c.artist)) pref.thumbnail = cover;
              }
            }
            var pending = sheetQueue.concat(upNext);
            if (activeQueued) pending.push(activeQueued);
            for (var qi = 0; qi < pending.length; qi++) {
              var qref = pending[qi] && pending[qi].ref;
              if (qref && norm(qref.title) === norm(c.title) && norm(qref.uploader) === norm(c.artist)) qref.thumbnail = cover;
            }
            if (norm(now.title) === norm(c.title) && norm(now.artist) === norm(c.artist)) {
              now.cover = cover;
              window.__tocNow.cover = cover;
              try { msMeta(now.title, now.artist, cover); } catch (e) {}
            }
            queueCatalogArtworkPaint();
          }).catch(function () {}).then(function () {
            active--;
            if (!catalogCoverFor(c)) catalogArtworkQueued[String(c.id || '')] = false;
            if (!catalogArtworkPending.length && !active) catalogArtworkBusy = false;
            pump();
          });
        })(catalogArtworkPending.shift());
      }
      if (!active && !catalogArtworkPending.length) catalogArtworkBusy = false;
    }
    pump();
  }
  setInterval(function () {
    try { if (catalogAll.length) ensureCatalogCovers(catalogAll); } catch (e) {}
  }, 5 * 60 * 1000);
  function trackName(t) {
    if (!t) return '?';
    if (t.kind === 'web') return (t.ref && t.ref.title ? t.ref.title + ' — ' + (t.ref.uploader || '') : 'Resultado web');
    for (var i = 0; i < lib.length; i++) if (lib[i].lid === t.lid) return lib[i].name;
    return 'Ficheiro local';
  }

  /* catálogo online do TOC: entra na Biblioteca como faixas "Online" */
  var CATALOG_CACHE_KEY = 'toc.catalog.v1';
  var catalogFetchP = null;
  function normCat(s) {
    return String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
  }
  function catalogCacheRead() {
    try {
      var raw = JSON.parse(localStorage.getItem(CATALOG_CACHE_KEY) || 'null');
      if (raw && Array.isArray(raw.results)) return raw.results.filter(function (c) { return c && c.src; });
    } catch (e) {}
    return [];
  }
  function catalogCacheSave(list) {
    try { localStorage.setItem(CATALOG_CACHE_KEY, JSON.stringify({ t: Date.now(), results: list })); } catch (e) {}
  }
  /* fetch com timeout + retry: o Render free pode estar a acordar (cold start) */
  function fetchJsonTimed(url, timeoutMs) {
    return new Promise(function (resolve, reject) {
      var done = false, ctrl = null, timer = null;
      function finish(fn, val) {
        if (done) return;
        done = true;
        if (timer) clearTimeout(timer);
        fn(val);
      }
      try {
        if (typeof AbortController !== 'undefined') ctrl = new AbortController();
      } catch (e) {}
      timer = setTimeout(function () {
        try { if (ctrl) ctrl.abort(); } catch (e) {}
        finish(reject, new Error('timeout'));
      }, timeoutMs || 20000);
      fetch(url, ctrl ? { signal: ctrl.signal } : {}).then(function (r) {
        if (!r.ok) throw new Error('HTTP ' + r.status);
        return r.json();
      }).then(function (d) { finish(resolve, d); }).catch(function (e) { finish(reject, e); });
    });
  }
  function fetchJsonRetry(url, tries, timeoutMs, onRetry) {
    tries = Math.max(1, Number(tries) || 1);
    return new Promise(function (resolve, reject) {
      var attempt = 0;
      function go() {
        attempt++;
        fetchJsonTimed(url, timeoutMs).then(resolve).catch(function (err) {
          if (attempt >= tries) { reject(err); return; }
          if (onRetry) { try { onRetry(attempt, err); } catch (e) {} }
          setTimeout(go, Math.min(5000, 1200 * attempt));
        });
      }
      go();
    });
  }
  function catalogMatchTitle(ref) {
    var nt = catalogTitleKey(ref && ref.title), na = norm(ref && ref.uploader);
    for (var i = 0; i < catalogAll.length; i++) {
      var c = catalogAll[i];
      if (!c || !c.src) continue;
      var ct = catalogTitleKey(c.title), ca = norm(c.artist);
      if (!nt || ct !== nt) continue;
      if (!na || !ca || ca.indexOf(na) !== -1 || na.indexOf(ca) !== -1) return c;
    }
    return null;
  }
  function catalogTitleKey(s) {
    return norm(String(s || '')
      .replace(/\([^)]*(?:official|music video|official video|official audio|lyrics|lyric video|audio|video|hd|4k)[^)]*\)/gi, ' ')
      .replace(/\[[^\]]*(?:official|music video|official video|official audio|lyrics|lyric video|audio|video|hd|4k)[^\]]*\]/gi, ' ')
      .replace(/\b(?:official|music video|lyrics|lyric video|hd|4k)\b/gi, ' '));
  }
  function catalogMatchUrl(url) {
    var raw = String(url || '').trim();
    if (!raw) return null;
    var wanted = '';
    try { wanted = new URL(raw, location.href).href; } catch (e) { return null; }
    for (var i = 0; i < catalogAll.length; i++) {
      var c = catalogAll[i];
      if (!c || !c.src) continue;
      try { if (new URL(String(c.src), location.href).href === wanted) return c; } catch (e2) {}
    }
    return null;
  }
  function catalogCoverFor(c) {
    if (!c) return '';
    var id = String(c.id || '');
    if (isOfficialCatalogArtwork(c.cover)) return c.cover;
    var cached = id && catalogArtworkCache[id];
    return isOfficialCatalogArtwork(cached) ? cached : '';
  }
  function catalogToResult(c) {
    var dur = Number(c.duration) || 0;
    return {
      id: 'toc_' + (c.id || ''),
      title: c.title || 'Sem título',
      uploader: c.artist || '',
      duration: dur,
      duration_str: dur ? fmt(dur) : '--:--',
      thumbnail: catalogCoverFor(c),
      url: c.src || '',
      original_url: c.src || '',
      source: 'catalog',
      source_label: 'TOC',
      kind: 'catalog',
      is_preview: false
    };
  }
  /* mesma lógica do /api/search (server.js catalogHits): todas as palavras >=2 no título/artista/álbum/tags */
  function searchCatalogLocal(q, limit) {
    var words = normCat(q).split(' ').filter(function (w) { return w.length >= 2; });
    limit = Math.max(1, Number(limit) || 20);
    var out = [];
    for (var i = 0; i < catalogAll.length && out.length < limit; i++) {
      var x = catalogAll[i];
      if (!x || !x.src) continue;
      if (words.length) {
        var hay = normCat((x.title || '') + ' ' + (x.artist || '') + ' ' + (x.album || '') + ' ' + ((x.tags || []).join(' ')));
        var ok = true;
        for (var w = 0; w < words.length; w++) {
          if (hay.indexOf(words[w]) === -1) { ok = false; break; }
        }
        if (!ok) continue;
      }
      out.push(catalogToResult(x));
    }
    return out;
  }
  function applyCatalog(list, persist) {
    catalogAll = (list || []).filter(function (c) { return c && c.src; });
    catalogAll.sort(function (a, b) {
      return String(a.artist || '').localeCompare(String(b.artist || ''), 'pt') || String(a.title || '').localeCompare(String(b.title || ''), 'pt');
    });
    for (var ci = 0; ci < catalogAll.length; ci++) {
      var c0 = catalogAll[ci], cKey = String(c0.id || ''), cachedCover = cKey && catalogArtworkCache[cKey];
      if (isOfficialCatalogArtwork(cachedCover)) c0.cover = cachedCover;
      else if (!isOfficialCatalogArtwork(c0.cover)) c0.cover = '';
    }
    if (persist) catalogCacheSave(catalogAll);
    var changed = false;
    /* links YouTube antigos guardados: aponta para a mesma faixa no catálogo */
    for (var w = 0; w < weblib.length; w++) {
      var wt = weblib[w] && weblib[w].track;
      if (!wt || wt.kind !== 'web' || !wt.ref) continue;
      var oldUrl = wt.ref.url || wt.ref.original_url || '';
      var hit = catalogMatchUrl(oldUrl) || catalogMatchTitle(wt.ref);
      if (hit) {
        wt.ref.url = hit.src;
        wt.ref.original_url = hit.src;
        wt.ref.source = 'catalog';
        wt.ref.uploader = hit.artist || wt.ref.uploader || '';
        wt.ref.duration = hit.duration || wt.ref.duration || 0;
        wt.ref.thumbnail = catalogCoverFor(hit);
        changed = true;
      } else if (wt.ref.source !== 'unavailable' || oldUrl || wt.ref.thumbnail) {
        wt.ref.url = '';
        wt.ref.original_url = '';
        wt.ref.source = 'unavailable';
        wt.ref.thumbnail = '';
        changed = true;
      }
    }
    if (changed) { webSave(); try { syncGlobals(); } catch (e) {} }
    ensureCatalogCovers(catalogAll);
    try { renderSheet(); } catch (e) {}
  }
  function loadCatalogFromServer(tries, announce) {
    if (catalogFetchP) return catalogFetchP;
    catalogFetchP = fetchJsonRetry(api('/api/catalog'), tries || 4, 20000).then(function (d) {
      var list = ((d && d.results) || []).filter(function (c) { return c && c.src; });
      if (!list.length) return;
      applyCatalog(list, true);
    }).catch(function () { return null; }).then(function () {
      catalogFetchP = null;
    });
    return catalogFetchP;
  }
  function loadBundledCatalog(done) {
    try {
      fetch('catalog.json').then(function (r) {
        if (!r.ok) throw new Error('HTTP ' + r.status);
        return r.json();
      }).then(function (d) {
        var list = (Array.isArray(d) ? d : ((d && d.results) || [])).filter(function (c) { return c && c.src; });
        if (list.length) applyCatalog(list, true);
        if (done) done();
      }).catch(function () { if (done) done(); });
    } catch (e) { if (done) done(); }
  }
  function loadCatalog() {
    var cached = catalogCacheRead();
    if (cached.length) {
      applyCatalog(cached, false);
      /* mostra já o catálogo guardado e actualiza em segundo plano (imune ao sleep) */
      loadCatalogFromServer(3, false);
      return;
    }
    /* app nativa: catálogo vai dentro do APK — arranca já sem esperar pela rede */
    if (API_BASE) {
      loadBundledCatalog(function () { loadCatalogFromServer(3, false); });
      return;
    }
    loadCatalogFromServer(4, false);
  }

  /* Procura e devolve apenas ficheiros existentes no catálogo. */
  function catalogLookup(title, artist, cb) {
    var q = (catalogTitleKey(title) + ' ' + (artist || '')).trim();
    if (!q) { cb(null); return; }
    function pick(rs) {
      for (var i = 0; i < rs.length; i++) {
        var r = rs[i];
        if (!r || r.source !== 'catalog' || !r.url) continue;
        if (!catalogMatchUrl(r.url)) {
          var remembered = {
            id: String(r.id || '').replace(/^toc_/, ''), title: r.title || '', artist: r.uploader || '',
            album: '', duration: Number(r.duration) || 0, cover: r.thumbnail || '', src: r.url, tags: []
          };
          catalogAll.push(remembered);
          ensureCatalogCovers([remembered]);
        }
        return r;
      }
      return null;
    }
    if (catalogAll.length) {
      var localHit = pick(searchCatalogLocal(q, 20));
      if (localHit) { cb(localHit); return; }
    }
    fetchJsonRetry(api('/api/search?q=' + encodeURIComponent(q)), 2, 15000).then(function (d) {
      cb(pick((d && d.results) || []));
    }).catch(function () { cb(null); });
  }

  /* ---------- busca real ---------- */
  function doRealSearch(q) {
    q = (q || '').trim();
    if (!q) return;
    lastQuery = q;
    function merge(a, b) {
      var out = [], seen = {};
      (a || []).concat(b || []).forEach(function (r) {
        if (!r) return;
        var k = String(r.id || r.url || ((r.title || '') + '|' + (r.uploader || '')));
        if (seen[k]) return;
        seen[k] = 1;
        out.push(r);
      });
      return out;
    }
    function show(results, msg) {
      webResults = results || [];
      if (!webResults.length) { toast(msg || ('Sem resultados para "' + q + '"')); return; }
      openSheet('web');
      try { if (sheetTab === 'web') renderSheet(); } catch (e) {}
      toast(msg || (webResults.length + ' resultados • toca para ouvir'));
    }
    /* catálogo já em cache: busca local instantânea, sem depender do Render */
    var local = catalogAll.length ? (searchCatalogLocal(q, 20) || []) : [];
    if (local.length) show(local, local.length + ' resultados do catálogo');
    else toast('A buscar "' + q + '"…');
    fetchJsonRetry(api('/api/search?q=' + encodeURIComponent(q)), catalogAll.length ? 2 : 4, 20000).then(function (d) {
      if (lastQuery !== q) return;
      var results = (d && d.results) || [];
      if (results.length && !catalogAll.length) loadCatalogFromServer(2, false);
      var merged = merge(local, results);
      if (!merged.length) { toast('Sem resultados para "' + q + '"'); return; }
      show(merged);
    }).catch(function () {
      if (lastQuery !== q) return;
      if (local.length) { show(local, local.length + ' resultados do catálogo'); return; }
      toast('Sem ligação — tenta outra vez daqui a pouco');
    });
  }
  function hookSearch() {
    try {
      var root = rootEl();
      if (!root) return;
      var input = root.querySelector('input[placeholder*="Procurar"]');
      if (input && !input.dataset.tocaHooked) {
        input.dataset.tocaHooked = '1';
        input.addEventListener('keydown', function (e) {
          if (e.key === 'Enter') { e.preventDefault(); doRealSearch(input.value); }
          e.stopPropagation();
        }, true);
      }
      /* botão PROCURAR do React tem onClick vazio — liga-o aqui */
      var btns = root.querySelectorAll('button');
      for (var i = 0; i < btns.length; i++) {
        var b = btns[i];
        if (b.dataset.tocaHooked) continue;
        if ((b.textContent || '').trim() !== 'PROCURAR') continue;
        b.dataset.tocaHooked = '1';
        b.addEventListener('click', function (e) {
          e.preventDefault();
          e.stopPropagation();
          var inp = root.querySelector('input[placeholder*="Procurar"]');
          doRealSearch(inp ? inp.value : '');
        }, true);
      }
    } catch (e) {}
  }

  /* ---------- guardar resultado web na biblioteca ---------- */
  function probeBlobDur(blob) {
    return new Promise(function (res) {
      try {
        var u = URL.createObjectURL(blob);
        var a = document.createElement('audio');
        var done = false;
        var fin = function (d) { if (done) return; done = true; try { URL.revokeObjectURL(u); } catch (e) {} res(d); };
        a.preload = 'metadata';
        a.onloadedmetadata = function () { fin(isFinite(a.duration) ? a.duration : 0); };
        a.onerror = function () { fin(0); };
        setTimeout(function () { fin(0); }, 5000);
        a.src = u;
      } catch (e) { res(0); }
    });
  }
  function saveWebToLib(r) {
    if (!r || !r.url) { toast('Sem URL para guardar'); return; }
    var catalogHit = catalogMatchUrl(r.url || r.original_url || '') || (r.source === 'catalog' ? catalogMatchTitle(r) : null);
    if (!catalogHit || !catalogHit.src) { toast('Só é possível guardar ficheiros do catálogo'); return; }
    toast('A descarregar…');
    fetch(api(catalogHit.src)).then(function (r2) {
      if (!r2.ok) throw new Error('http ' + r2.status);
      return r2.blob();
    }).then(function (blob) { doStore(blob, r.title || catalogHit.title || 'Faixa do catálogo'); })
      .catch(function () { toast('Falha ao descarregar'); });
    function doStore(blob, name) {
      probeBlobDur(blob).then(function (d) {
        if (d > 0 && d < 55) { toast('Cancelado: isto é um preview (' + fmt(d) + '), não a faixa completa'); return; }
        if (libHasTitle(name)) { toast('Já está na Biblioteca — sem duplicar'); return; }
        var lid = uid();
        idbPut({ lid: lid, name: name, type: blob.type || 'audio/mpeg', blob: blob }).then(function (ok) {
          if (!ok) { toast('Falha ao guardar'); return; }
          lib.push({ lid: lid, name: name, type: blob.type || 'audio/mpeg' });
          libURL[lid] = URL.createObjectURL(blob);
          try { coverBlobs[lid] = blob; } catch (e) {}
          try { if (r && r.thumbnail) { coverSearch[norm(name)] = r.thumbnail; saveCoverSearch(); } } catch (e) {}
          try { dedupeWeb(); } catch (e) {}
          renderSheet();
          try { syncGlobals(); renderLibPanel(); ensureCovers(); } catch (e) {}
          toast('"' + name + '" guardado na Biblioteca');
        });
      });
    }
  }

  /* ---------- importar ficheiros -> biblioteca ---------- */
  var fileInput = null;
  function importFiles() {
    if (!fileInput) {
      fileInput = document.createElement('input');
      fileInput.type = 'file';
      fileInput.accept = 'audio/*';
      fileInput.multiple = true;
      fileInput.style.display = 'none';
      document.body.appendChild(fileInput);
      fileInput.onchange = function () {
        var files = Array.prototype.slice.call(fileInput.files || []);
        fileInput.value = '';
        if (!files.length) return;
        var done = 0, failed = 0, dups = 0;
        files.forEach(function (f) {
          var lid = uid();
          var name = f.name.replace(/\.[^.]+$/, '');
          var type = f.type || 'audio/mpeg';
          /* SEM DUPLICADOS: mesmo nome na Biblioteca → ignora */
          if (libHasTitle(name)) {
            dups++;
            if (++done === files.length) finishImport();
            return;
          }
          /* promovida a offline: se já existia como web na Biblioteca, troca pela local */
          try {
            var nn = norm(name);
            for (var wi = weblib.length - 1; wi >= 0; wi--) {
              var wt = weblib[wi].track;
              if (wt && wt.kind === 'web' && wt.ref && norm(wt.ref.title) === nn) weblib.splice(wi, 1);
            }
            webSave();
          } catch (e) {}
          idbPut({ lid: lid, name: name, type: type, blob: f }).then(function (ok) {
            if (!ok) { failed++; if (++done === files.length) finishImport(); return; }
            /* certifica: só conta se ler de volta do disco com bytes reais */
            idbGet(lid).then(function (rec) {
              if (!rec || !rec.blob || !(rec.blob instanceof Blob) || rec.blob.size === 0) {
                failed++; if (++done === files.length) finishImport(); return;
              }
              lib.push({ lid: lid, name: name, type: type });
              libURL[lid] = URL.createObjectURL(f);
              try { coverBlobs[lid] = f; } catch (e) {}
              if (++done === files.length) finishImport();
              renderSheet();
            }).catch(function () {
              failed++;
              if (++done === files.length) finishImport();
            });
          }).catch(function () {
            failed++;
            if (++done === files.length) finishImport();
          });
        });
        /* sem cena: 1 aviso só, fecha painéis e vai direto à Biblioteca (é lá que toca) */
        function finishImport() {
          try { dedupeWeb(); } catch (e) {}
          try { syncGlobals(); } catch (e) {}
          try { renderLibPanel(); } catch (e) {}
          try { ensureCovers(); } catch (e) {}
          try { if (sheet) sheet.style.display = 'none'; } catch (e) {}
          try { closeModal(); } catch (e) {}
          var okN = files.length - failed - dups;
          if (dups && okN <= 0 && !failed) toast('Já está na Biblioteca — sem duplicar');
          else if (failed) toast('Falhou a guardar (' + failed + ') — tenta de novo');
          else toast(okN === 1 ? 'Música guardada • offline OK' : okN + ' músicas guardadas • offline OK');
          if (okN > 0) setTimeout(function () { try { clickNavView('biblioteca'); } catch (e) {} }, 350);
          else if (dups) setTimeout(function () { try { clickNavView('biblioteca'); } catch (e) {} }, 350);
        }
      };
    }
    fileInput.click();
  }
  function loadLib() {
    idbAll().then(function (rows) {
      lib = [];
      libURL = {};
      try { coverBlobs = {}; } catch (e) {}
      var loaded = 0, skipped = 0;
      (rows || []).forEach(function (r) {
        try {
          if (!r.blob || !(r.blob instanceof Blob) || r.blob.size === 0) { skipped++; return; }
          lib.push({ lid: r.lid, name: r.name, type: r.type });
          libURL[r.lid] = URL.createObjectURL(r.blob);
          try { coverBlobs[r.lid] = r.blob; } catch (e) {}
          loaded++;
        } catch (e) { skipped++; }
      });
      if (skipped) toast(loaded + ' ficheiros carregados, ' + skipped + ' ignorados');
      try { dedupeWeb(); } catch (e) {}
      renderSheet();
      try { syncGlobals(); } catch (e) {}
      try { ensureCovers(); } catch (e) {}
      try { libLoaded = true; } catch (eL) {}
      try { restoreUIState(); } catch (e) {}
    });
  }

  /* ---------- Biblioteca: remover vários (seleção múltipla) ----------
     A vista Biblioteca é do React (re-render ~8x/s): checkboxes reinjetados
     via MutationObserver, estado em bulkSel. Apaga no IndexedDB + limpa tudo. */
  var bulkOn = false, bulkSel = {}, bulkObsOn = false;
  function bulkIsLibH1() {
    try {
      var root = rootEl(); if (!root) return null;
      var hs = root.querySelectorAll('h1');
      for (var i = 0; i < hs.length; i++) {
        if ((hs[i].textContent || '').trim() === 'Biblioteca') return hs[i];
      }
    } catch (e) {}
    return null;
  }
  function bulkListEl(h1) {
    try {
      var el = h1;
      for (var d = 0; d < 7 && el; d++) {
        el = el.parentElement; if (!el) break;
        if (el.querySelectorAll('div.group').length >= 1) return el;
      }
    } catch (e) {}
    return null;
  }
  function bulkLidFor(row, ix) {
    try {
      var rows = window.tocLibRows || [];
      var t = row.textContent || '';
      var ok = function (c) { return c && c.lid && t.indexOf(String(c.title).slice(0, 24)) !== -1; };
      if (ok(rows[ix])) return rows[ix].lid;
      for (var i = 0; i < rows.length; i++) if (ok(rows[i])) return rows[i].lid;
    } catch (e) {}
    return null;
  }
  function bulkPaint() {
    try {
      var h1 = bulkIsLibH1();
      var bar = document.getElementById('toc-bulkbar');
      if (!h1) {
        if (bar && bar.parentElement) bar.parentElement.removeChild(bar);
        if (bulkOn) { bulkOn = false; bulkSel = {}; }
        return;
      }
      var list = bulkListEl(h1);
      if (!list) return;
      var n = Object.keys(bulkSel).length;
      var sig = (bulkOn ? '1' : '0') + ':' + n;
      if (!bar) {
        bar = document.createElement('div');
        bar.id = 'toc-bulkbar';
        bar.style.cssText = 'display:flex;gap:8px;align-items:center;margin:10px 0;';
        list.insertBefore(bar, list.firstChild);
      }
      if (bar.dataset.sig !== sig) {
        bar.dataset.sig = sig;
        bar.innerHTML = '';
        if (!bulkOn) {
          var b0 = document.createElement('button');
          b0.textContent = 'Selecionar vários';
          b0.style.cssText = 'background:#1a1a1a;border:1px solid #2a2a2a;color:#999;font-size:11px;font-weight:800;border-radius:999px;padding:8px 16px;cursor:pointer;';
          b0.onclick = function () { bulkOn = true; bulkSel = {}; try { bulkPaint(); } catch (e) {} };
          bar.appendChild(b0);
        } else {
          var cb = document.createElement('span');
          cb.textContent = n ? n + ' selecionado(s)' : 'Toca nas caixas para selecionar';
          cb.style.cssText = 'font-size:11px;color:#888;flex:1;';
          bar.appendChild(cb);
          var mk = function (label, css, fn) {
            var b = document.createElement('button');
            b.textContent = label; b.style.cssText = css; b.onclick = fn; bar.appendChild(b);
          };
          mk('Remover (' + n + ')', 'background:#a00;border:none;color:#fff;font-size:11px;font-weight:800;border-radius:999px;padding:8px 16px;cursor:pointer;opacity:' + (n ? '1' : '.4') + ';', function () { bulkDeleteSelected(); });
          mk('Cancelar', 'background:#1a1a1a;border:1px solid #2a2a2a;color:#999;font-size:11px;font-weight:800;border-radius:999px;padding:8px 16px;cursor:pointer;', function () { bulkOn = false; bulkSel = {}; try { bulkPaint(); } catch (e) {} });
        }
      }
      if (!bulkOn) {
        var olds = list.querySelectorAll('label[data-bulk-lab]');
        for (var r = 0; r < olds.length; r++) { try { olds[r].parentElement.removeChild(olds[r]); } catch (e) {} }
        return;
      }
      var rows = list.querySelectorAll('div.group');
      for (var k = 0; k < rows.length; k++) {
        (function (row, ix) {
          try {
            var lid = bulkLidFor(row, ix);
            if (!lid) return;
            var ex = row.querySelector('input[data-bulk]');
            if (ex) { ex.checked = !!bulkSel[lid]; return; }
            var lab = document.createElement('label');
            lab.setAttribute('data-bulk-lab', '1');
            lab.style.cssText = 'display:flex;align-items:center;flex-shrink:0;cursor:pointer;padding:6px 2px;';
            var cbx = document.createElement('input');
            cbx.type = 'checkbox'; cbx.setAttribute('data-bulk', '1'); cbx.checked = !!bulkSel[lid];
            var stop = function (ev) { try { ev.stopPropagation(); } catch (e) {} };
            lab.addEventListener('click', stop, true);
            cbx.addEventListener('click', stop, true);
            cbx.addEventListener('change', function (ev) {
              try { ev.stopPropagation(); } catch (e) {}
              try { if (cbx.checked) bulkSel[lid] = 1; else delete bulkSel[lid]; } catch (e) {}
              try { bulkPaint(); } catch (e) {}
            }, true);
            lab.appendChild(cbx);
            row.insertBefore(lab, row.firstChild);
          } catch (e) {}
        })(rows[k], k);
      }
    } catch (e) {}
  }
  function bulkWatch() {
    if (bulkObsOn) return; bulkObsOn = true;
    try {
      var deb = null;
      new MutationObserver(function () {
        if (deb) return;
        deb = setTimeout(function () { deb = null; try { bulkPaint(); } catch (e) {} }, 120);
      }).observe(document.documentElement, { childList: true, subtree: true });
    } catch (e) {}
  }
  function bulkDeleteSelected() {
    try {
      var ids = Object.keys(bulkSel || {});
      if (!ids.length) { toast('Seleciona pelo menos 1 ficheiro'); return; }
      if (!confirm('Remover ' + ids.length + ' ficheiro(s) da Biblioteca? Saem também das playlists e favoritos.')) return;
      var n = 0;
      (function next() {
        if (!ids.length) {
          bulkSel = {}; bulkOn = false;
          try { syncGlobals(); } catch (e) {}
          try { renderSheet(); } catch (e2) {}
          try { saveUIState(true); } catch (e3) {}
          try { bulkPaint(); } catch (e4) {}
          toast(n + ' removido(s) da Biblioteca');
          return;
        }
        var lid = ids.shift();
        idbDel(lid).then(function () {
          try { if (libURL[lid]) { try { URL.revokeObjectURL(libURL[lid]); } catch (x) {} delete libURL[lid]; } } catch (e) {}
          try { if (typeof coverBlobs !== 'undefined' && coverBlobs) delete coverBlobs[lid]; } catch (e) {}
          try { if (typeof durCache !== 'undefined' && durCache) delete durCache[lid]; } catch (e) {}
          try { lib = lib.filter(function (f) { return f && f.lid !== lid; }); } catch (e) {}
          try { var s = libFavSet(); if (s.has(lid)) { s.delete(lid); saveLibFavSet(s); } } catch (e) {}
          try { setTocFav('L:' + lid, false); } catch (e) {}
          try {
            for (var i = 0; i < playlists.length; i++) {
              var pl = playlists[i];
              if (pl && pl.tracks) pl.tracks = pl.tracks.filter(function (t) { return !(t && t.kind === 'local' && t.lid === lid); });
            }
            plsSave();
          } catch (e) {}
          try { if (SND && !SND.paused && currentKey === ('L:' + lid)) { try { SND.pause(); } catch (x) {} toast('A tocar foi removido'); } } catch (e) {}
          n++;
          next();
        });
      })();
    } catch (e) {}
  }

  /* ZERAR TUDO: apaga ficheiros, favoritos, playlists e histórico neste dispositivo */
  function nukeAll() {
    try {
      if (!confirm('ZERAR TUDO? Apaga ficheiros, favoritos, playlists e histórico neste dispositivo.')) return;
      if (!confirm('Última confirmação: apagar MESMO tudo?')) return;
      try { stopAudioNow(); } catch (e) {}
      try { if (SND) SND.pause(); } catch (e) {}
      try { ytStop(); } catch (e) {}
      idb().then(function (db) {
        try { if (db) db.transaction('files', 'readwrite').objectStore('files').clear(); } catch (e) {}
      });
      ['toc.favs', 'toc.libfavs', 'toc.weblib.v1', 'toca.weblib.v1', 'toc.uiState', 'toc.recent', 'toc.hist', 'toca.playlists.v1', 'toc.covers', 'toc.catalog.covers', 'toc.durs', 'toca.weblib.migrated'].forEach(function (k) {
        try { localStorage.removeItem(k); } catch (e) {}
      });
      try { lib = []; } catch (e) {}
      try { for (var u in libURL) { try { URL.revokeObjectURL(libURL[u]); } catch (x) {} } libURL = {}; } catch (e) {}
      try { weblib = []; } catch (e) {}
      try { playlists = []; plsSave(); } catch (e) {}
      bulkOn = false; bulkSel = {};
      try { syncGlobals(); } catch (e) {}
      try { renderSheet(); } catch (e) {}
      toast('Site zerado — a recarregar…');
      setTimeout(function () { try { location.reload(); } catch (e) {} }, 900);
    } catch (e) {}
  }

  /* ---------- modal ---------- */
  var modal = null, modalCb = null;
  function openModal(title, placeholder, def, cb) {
    closeModal();
    modalCb = cb;
    modal = document.createElement('div');
    modal.style.cssText = 'position:fixed;inset:0;z-index:9998;background:rgba(0,0,0,.7);display:flex;align-items:center;justify-content:center;padding:20px;backdrop-filter:blur(4px);';
    modal.innerHTML = '<div style="width:100%;max-width:380px;background:#141414;border:1px solid #2a2a2a;border-radius:20px;padding:22px;font-family:Inter,system-ui,sans-serif;">' +
      '<div style="font-weight:900;font-size:17px;margin-bottom:4px;">' + title + '</div>' +
      '<div style="font-size:12px;color:#888;margin-bottom:14px;">Guardada neste dispositivo</div>' +
      '<input id="tm-in" maxlength="40" placeholder="' + placeholder + '" value="' + (def || '').replace(/"/g, '&quot;') + '" style="width:100%;background:#0e0e0e;border:1px solid #2a2a2a;border-radius:12px;padding:11px 13px;color:#fff;font-size:14px;outline:none;">' +
      '<div style="display:flex;gap:10px;margin-top:16px;"><button id="tm-ok" style="flex:1;background:#ff5a1f;border:none;color:#fff;font-weight:800;border-radius:999px;padding:11px;cursor:pointer;">Guardar</button>' +
      '<button id="tm-no" style="flex:1;background:#1e1e1e;border:1px solid #2a2a2a;color:#aaa;border-radius:999px;padding:11px;cursor:pointer;">Cancelar</button></div></div>';
    document.body.appendChild(modal);
    var inp = modal.querySelector('#tm-in');
    setTimeout(function () { try { inp.focus(); inp.select(); } catch (e) {} }, 50);
    modal.querySelector('#tm-ok').onclick = function () { var v = (inp.value || '').trim(); closeModal(); if (modalCb) modalCb(v); };
    modal.querySelector('#tm-no').onclick = closeModal;
    modal.addEventListener('click', function (e) { if (e.target === modal) closeModal(); });
    inp.addEventListener('keydown', function (e) { if (e.key === 'Enter') modal.querySelector('#tm-ok').click(); e.stopPropagation(); }, true);
  }
  function closeModal() { try { if (modal) modal.remove(); } catch (e) {} modal = null; }
  /* confirma simples Sim/Não (sem escrever texto) */
  function confirmModal(title, sub, okLabel, cb) {
    closeModal();
    modal = document.createElement('div');
    modal.style.cssText = 'position:fixed;inset:0;z-index:9998;background:rgba(0,0,0,.7);display:flex;align-items:center;justify-content:center;padding:20px;backdrop-filter:blur(4px);';
    modal.innerHTML = '<div style="width:100%;max-width:340px;background:#141414;border:1px solid #2a2a2a;border-radius:20px;padding:22px;font-family:Inter,system-ui,sans-serif;text-align:center;">' +
      '<div style="font-weight:900;font-size:17px;">' + title + '</div>' +
      (sub ? '<div style="font-size:13px;color:#888;margin-top:6px;">' + sub + '</div>' : '') +
      '<div style="display:flex;gap:10px;margin-top:18px;"><button id="tm-yes" style="flex:1;background:#ff5a1f;border:none;color:#fff;font-weight:800;border-radius:999px;padding:11px;cursor:pointer;">' + (okLabel || 'Sim') + '</button>' +
      '<button id="tm-no" style="flex:1;background:#1e1e1e;border:1px solid #2a2a2a;color:#aaa;border-radius:999px;padding:11px;cursor:pointer;">Não</button></div></div>';
    document.body.appendChild(modal);
    modal.querySelector('#tm-yes').onclick = function () { closeModal(); if (cb) cb(true); };
    modal.querySelector('#tm-no').onclick = function () { closeModal(); if (cb) cb(false); };
    modal.addEventListener('click', function (e) { if (e.target === modal) { closeModal(); if (cb) cb(false); } });
  }
  function plHas(pl, track) {
    if (!pl || !track) return false;
    for (var i = 0; i < pl.tracks.length; i++) {
      if (trackSame(pl.tracks[i], track)) return true;
    }
    return false;
  }
  function plPushUnique(pl, track) {
    if (!pl || !track) return false;
    if (plHas(pl, track)) { toast('Já está em "' + pl.name + '" — sem duplicar'); return false; }
    pl.tracks.push(track);
    plsSave();
    return true;
  }
  function createPlaylistFlow() {
    openModal('Nova playlist', 'Nome da playlist…', '', function (v) {
      if (!v) return;
      playlists.push({ pid: uid(), name: v, tracks: [] });
      plsSave(); renderSheet(); openSheet('pls');
      toast('Playlist "' + v + '" criada — adiciona faixas com +');
    });
  }
  /* REGRA: música de playlist é da Biblioteca/offline.
     Exceção: web importada da app e nunca tocada (entra na Biblioteca ao 1º play, sem duplicar).
     Aqui NUNCA se escreve na Biblioteca — só na playlist, sem duplicar. */
  function libHasLid(lid) {
    for (var i = 0; i < lib.length; i++) if (lib[i].lid === lid) return true;
    return false;
  }
  function addToPlaylistFlow(track) {
    if (!track) return;
    if (track.kind === 'local' && !libHasLid(track.lid)) { toast('Ficheiro indisponível — importa primeiro'); return; }
    if (!playlists.length) {
      pendingAdd = track; createPlaylistFlow();
      var chk = setInterval(function () {
        if (playlists.length && pendingAdd) { clearInterval(chk); var p = playlists[playlists.length - 1]; if (plPushUnique(p, pendingAdd)) { renderSheet(); toast('Adicionada a "' + p.name + '"'); } pendingAdd = null; }
        else if (!pendingAdd) clearInterval(chk);
      }, 400);
      return;
    }
    closeModal();
    modalCb = null;
    modal = document.createElement('div');
    modal.style.cssText = 'position:fixed;inset:0;z-index:9998;background:rgba(0,0,0,.7);display:flex;align-items:center;justify-content:center;padding:20px;';
    var rows = playlists.map(function (p) {
      return '<button data-pid="' + p.pid + '" style="display:flex;width:100%;align-items:center;gap:10px;background:#0e0e0e;border:1px solid #232323;color:#fff;border-radius:12px;padding:11px 13px;margin-top:8px;cursor:pointer;font-size:14px;font-weight:600;"><span style="flex:1;text-align:left;">' + esc(p.name) + '</span><span style="color:#666;font-size:12px;">' + p.tracks.length + '</span><span style="color:#ff5a1f;font-weight:900;">+</span></button>';
    }).join('');
    modal.innerHTML = '<div style="width:100%;max-width:380px;background:#141414;border:1px solid #2a2a2a;border-radius:20px;padding:22px;font-family:Inter,system-ui,sans-serif;">' +
      '<div style="font-weight:900;font-size:17px;">Adicionar a…</div><div style="font-size:12px;color:#888;margin:2px 0 6px;">' + esc(trackName(track)) + '</div>' + rows +
      '<button id="tm-new" style="width:100%;margin-top:10px;background:transparent;border:1px dashed #ff5a1f;color:#ff5a1f;border-radius:12px;padding:10px;cursor:pointer;font-weight:800;">+ Nova playlist</button></div>';
    document.body.appendChild(modal);
    modal.addEventListener('click', function (e) {
      if (e.target === modal) { closeModal(); return; }
      var b = e.target.closest ? e.target.closest('[data-pid]') : null;
      if (b) {
        var p = plsGet(b.getAttribute('data-pid'));
        if (p) { if (plPushUnique(p, track)) { renderSheet(); toast('Adicionada a "' + p.name + '"'); } }
        closeModal(); return;
      }
      if (e.target.closest && e.target.closest('#tm-new')) { closeModal(); createPlaylistFlow(); }
    });
  }

  /* ---------- player próprio (fora do React): tempo real ---------- */
  var mbar = null;
  var CSS = 'font-family:Inter,system-ui,sans-serif;';
  function smBtn() { return 'width:30px;height:30px;border-radius:50%;background:#1e1e1e;border:1px solid #2a2a2a;color:#ccc;cursor:pointer;font-size:13px;flex-shrink:0;'; }
  function btn(a, id, label, title) { return '<button data-a="' + a + '" data-id="' + id + '" title="' + title + '" style="' + smBtn() + '">' + label + '</button>'; }
  function ensureBar() {
    if (mbar) return;
    mbar = document.createElement('div');
    mbar.id = 'toca-mybar';
    mbar.style.cssText = 'position:fixed;left:0;right:0;bottom:0;z-index:70;background:#0f0f0f;border-top:1px solid #1f1f1f;padding:10px 20px 8px;' + CSS;
    mbar.innerHTML =
      '<div style="display:grid;grid-template-columns:minmax(0,1fr) auto minmax(0,1fr);align-items:center;gap:12px;">' +
        '<div id="mb-open" style="grid-column:1;justify-self:start;min-width:0;width:100%;display:flex;align-items:center;gap:12px;overflow:hidden;cursor:pointer;">' +
          '<div id="mb-yt-slot" style="width:80px;height:45px;border-radius:6px;overflow:hidden;background:#000;flex-shrink:0;display:none;"></div>' +
          '<img id="mb-cover" style="width:44px;height:44px;border-radius:6px;object-fit:cover;background:#1a1a1a;flex-shrink:0;">' +
          '<div style="min-width:0;"><div id="mb-title" style="font-size:14px;font-weight:800;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">TOC</div>' +
          '<div id="mb-sub" style="font-size:12px;color:#8a8a8a;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">Pronto a tocar</div></div>' +
          '<span id="mb-expand" title="Abrir player" style="margin-left:auto;color:#777;font-size:13px;flex-shrink:0;padding-left:8px;pointer-events:none;">&#9650;</span>' +
        '</div>' +
        '<div style="grid-column:2;justify-self:center;display:flex;align-items:center;gap:6px;flex-shrink:0;">' +
          '<button id="mb-shuf" title="Aleatório" style="width:34px;height:34px;border-radius:50%;background:transparent;border:none;color:#666;font-size:15px;cursor:pointer;">&#8646;</button>' +
          '<button id="mb-prev" title="Anterior" style="width:38px;height:38px;border-radius:50%;background:transparent;border:none;color:#fff;font-size:17px;cursor:pointer;transition:all .15s;">&#9198;</button>' +
          '<button id="mb-play" title="Tocar/Pausar" style="width:46px;height:46px;border-radius:50%;background:#fff;border:none;color:#000;font-size:16px;font-weight:900;cursor:pointer;transition:all .15s;display:flex;align-items:center;justify-content:center;">&#9654;</button>' +
          '<button id="mb-next" title="Seguinte" style="width:38px;height:38px;border-radius:50%;background:transparent;border:none;color:#fff;font-size:17px;cursor:pointer;transition:all .15s;">&#9197;</button>' +
          '<button id="mb-rep" title="Repetir" style="width:34px;height:34px;border-radius:50%;background:transparent;border:none;color:#666;font-size:15px;cursor:pointer;">&#8635;</button>' +
        '</div>' +
        '<div style="grid-column:3;justify-self:end;width:150px;flex-shrink:0;display:none;align-items:center;gap:6px;justify-content:flex-end;" id="mb-right">' +
          '<span id="mb-vol" title="Volume" style="display:none;align-items:center;gap:6px;width:100%;"><span style="font-size:13px;color:#888;">&#128266;</span><span id="mb-volbar" style="display:block;flex:1;height:4px;background:#262626;border-radius:999px;cursor:pointer;position:relative;"><span id="mb-volfill" style="display:block;height:100%;width:80%;background:#fff;border-radius:999px;"></span></span></span>' +
        '</div>' +
      '</div>' +
      '<div style="display:flex;align-items:center;gap:10px;margin-top:6px;">' +
        '<span id="mb-cur" style="font-size:11px;color:#8a8a8a;font-family:monospace;min-width:34px;text-align:right;">0:00</span>' +
        '<div id="mb-seek" style="flex:1;height:4px;background:#3a3a3a;border-radius:2px;cursor:pointer;position:relative;"><div id="mb-fill" style="height:100%;width:0%;background:#fff;border-radius:2px;"></div></div>' +
        '<span id="mb-dur" style="font-size:11px;color:#8a8a8a;font-family:monospace;min-width:34px;">0:00</span>' +
      '</div>';
    document.body.appendChild(mbar);
    if (window.innerWidth >= 768) {
      try {
        mbar.querySelector('#mb-right').style.display = 'flex';
        mbar.querySelector('#mb-vol').style.display = 'flex';
      } catch (e) {}
    }
    mbar.querySelector('#mb-play').onclick = function () { toggleAll(); };
    try {
      var openNP = function (ev) { ev && ev.stopPropagation && ev.stopPropagation(); try { openNowPlayingView(); } catch (e) {} };
      var covEl = mbar.querySelector('#mb-cover'), titEl = mbar.querySelector('#mb-title'), subEl = mbar.querySelector('#mb-sub');
      var openCell = mbar.querySelector('#mb-open');if (openCell) { openCell.style.cursor = 'pointer'; openCell.onclick = openNP; } if (covEl) { covEl.style.cursor = 'pointer'; covEl.onclick = openNP; }
      if (titEl) { titEl.style.cursor = 'pointer'; titEl.onclick = openNP; }
      if (subEl) { subEl.style.cursor = 'pointer'; subEl.onclick = openNP; }
    } catch (e) {}
    mbar.querySelector('#mb-next').onclick = function () { engNext(); };
    mbar.querySelector('#mb-prev').onclick = function () { engPrev(); };
    mbar.querySelector('#mb-shuf').onclick = function () {
      shuffleOn = !shuffleOn;
      syncNativeModes();
      toast(shuffleOn ? 'Aleatório: ligado' : 'Aleatório: desligado');
      paintBar();
    };
    mbar.querySelector('#mb-rep').onclick = function () {
      repeatMode = repeatMode === 'one' ? 'all' : repeatMode === 'all' ? 'off' : 'one';
      syncNativeModes();
      toast(repeatMode === 'one' ? 'Repetir: esta faixa' : repeatMode === 'all' ? 'Repetir: todas' : 'Repetir: desligado');
      paintBar();
    };
    mbar.querySelector('#mb-seek').onclick = function (e) {
      var d = nowDur() || 0;
      if (!d) return;
      var r = this.getBoundingClientRect();
      var t = Math.min(d - 1, Math.max(0, ((e.clientX - r.left) / r.width)) * d);
      if (ytOn) { ytSeek(t); return; }
      try { SND.currentTime = t; } catch (x) {}
    };
    mbar.querySelector('#mb-volbar').onclick = function (e) {
      var r = this.getBoundingClientRect();
      try { SND.volume = Math.min(1, Math.max(0, ((e.clientX - r.left) / r.width))); paintBar(); } catch (x) {}
    };
  }
  /* Pré-visualiza a faixa seguinte/anterior na ordem real da fila nativa
     (sem shuffle: com shuffle a ordem é do ExoPlayer e o evento corrige). */
  function nativeStepPreview(dir) {
    try {
      if (dir > 0) {
        if (upNext.length) return { t: upNext[0], fromQueue: false };
        if (sheetQueue.length) {
          var n = sheetQi + 1;
          if (n >= sheetQueue.length) {
            if (repeatMode === 'off') return null;
            n = 0;
          }
          return { t: sheetQueue[n], index: n, fromQueue: true };
        }
        return null;
      }
      if (dir < 0) {
        if (activeQueued && sheetQueue.length && sheetQi >= 0 && sheetQi < sheetQueue.length) {
          return { t: sheetQueue[sheetQi], index: sheetQi, fromQueue: true };
        }
        if (sheetQueue.length) {
          var pIdx = sheetQi - 1;
          if (pIdx < 0) {
            if (repeatMode === 'off') return null;
            pIdx = sheetQueue.length - 1;
          }
          return { t: sheetQueue[pIdx], index: pIdx, fromQueue: true };
        }
      }
    } catch (e) {}
    return null;
  }
  /* UI imediata ao avançar/recuar: título, capa, duração e letra da própria
     faixa já no clique, sem esperar pelo evento do ExoPlayer. */
  function nativePreviewTrack(pv) {
    try {
      if (!pv || !pv.t) return;
      if (pv.fromQueue) { sheetQi = pv.index; activeQueued = null; }
      else {
        var ui = -1;
        for (var i = 0; i < upNext.length; i++) if (upNext[i] === pv.t || trackKey(upNext[i]) === trackKey(pv.t)) { ui = i; break; }
        if (ui >= 0) upNext.splice(ui, 1);
        activeQueued = pv.t;
      }
      var t = pv.t;
      var meta = nativeTrackMeta(t);
      var key = trackKey(t);
      var dur = Number(t.duration || (t.ref && t.ref.duration) || 0) || 0;
      currentKey = key;
      nativeState.mediaId = key;
      nativeState.ready = false;
      nativeState.duration = dur;
      nativeState.position = 0;
      window.__tocState.cur = 0;
      window.__tocState.dur = dur;
      window.__tocState.paused = false;
      nativeAwaitKey = key;
      nativeAwaitAt = Date.now();
      pushRecent(t);
      setNow(meta.title || 'TOC', meta.artist || '', meta.cover || '', t.kind === 'local', dur);
    } catch (e) {}
  }
  function engNext() {
    if (nativeAndroid && nativeState.active && nativeState.mediaId) {
      var plug = nativePlugin();
      if (plug && plug.next) {
        TOCForeground.setUserWantsPlay(true);
        /* já mostra a faixa seguinte (título/capa/letra) — o evento nativo confirma */
        if (!shuffleOn) { var pvN = nativeStepPreview(1); if (pvN) nativePreviewTrack(pvN); }
        try { Promise.resolve(plug.next()).catch(function () {}); } catch (eN) {}
        paintBar();
        return;
      }
    }
    sheetStep(1);
  }
  function engPrev() {
    if (nativeAndroid && nativeState.active && nativeState.mediaId) {
      var plug = nativePlugin();
      if (plug && plug.prev) {
        if (!shuffleOn && (nativeState.position || 0) > 3) {
          /* como na web: passados 3s, recomeça a faixa atual em vez de recuar */
          nativePendingPos = 0;
          try { TOCForeground.seek(0); } catch (eS) {}
          nativeState.position = 0;
          window.__tocState.cur = 0;
          try { updateLyricIndex(); } catch (eU) {}
          try { paintBar(); } catch (eP0) {}
          return;
        }
        if (!shuffleOn) { var pvP = nativeStepPreview(-1); if (pvP) nativePreviewTrack(pvP); }
        try { Promise.resolve(plug.prev()).catch(function () {}); } catch (eP) {}
        paintBar();
        return;
      }
    }
    sheetStep(-1);
  }
  function paintBar() {
    try {
      ensureBar();
      try {
        window.__tocNow = { title: now.title, artist: now.artist, cover: now.cover || '', duration: nowDur() || (window.__tocNow && window.__tocNow.duration) || 0 };
      } catch (eSync) {}
      syncReactPlayIcon();
      try {
        var gg = transport();
        if (gg) {
          if (gg.shuffle) gg.shuffle.style.color = shuffleOn ? ACCENT : '';
          if (gg.repeat) gg.repeat.style.color = repeatMode === 'off' ? '' : ACCENT;
        }
      } catch (e0c) {}
      var t = mbar.querySelector('#mb-title'), s = mbar.querySelector('#mb-sub'), c = mbar.querySelector('#mb-cover');
      if (t && t.textContent !== now.title) t.textContent = now.title;
      var sub = now.artist + ((SND.src || ytOn || (nativeAndroid && nativeState.active)) ? '' : ' • carrega play');
      if (s && s.textContent !== sub) s.textContent = sub;
      var cv = now.cover || '';
      if (c && cv && c.getAttribute('src') !== cv) c.setAttribute('src', cv);
      else if (c && !cv) c.removeAttribute('src');
      if (c) { c.style.display = ytOn ? 'none' : 'block'; c.style.cursor = 'pointer'; }
      var pb = mbar.querySelector('#mb-play');
      var want = nowPaused() ? '&#9654;' : '&#10073;&#10073;';
      if (pb && pb.dataset.ic !== want) { pb.dataset.ic = want; pb.innerHTML = want; }
      var sh = mbar.querySelector('#mb-shuf');
      if (sh) sh.style.color = shuffleOn ? ACCENT : '#666';
      var rp = mbar.querySelector('#mb-rep');
      if (rp) { rp.style.color = repeatMode === 'off' ? '#666' : ACCENT; rp.textContent = repeatMode === 'one' ? '⇥' : '↻'; }
      var dur = nowDur() || (window.__tocNow && window.__tocNow.duration) || 0, cur = nowCur() || 0;
      try {
        var st = window.__tocState;
        st.cur = cur; st.dur = dur; st.paused = nowPaused();
        window.__tocNow.duration = dur || window.__tocNow.duration || 0;
      } catch (e0) {}
      /* ecrã de bloqueio / controlos do sistema com progresso (2º plano) */
      try {
        if (!nativeAndroid && 'mediaSession' in navigator && navigator.mediaSession.setPositionState && dur > 0) {
          navigator.mediaSession.setPositionState({ duration: dur, playbackRate: 1, position: Math.min(cur, dur) });
        }
      } catch (eMS) {}
      var prevLyr = window.tocLyricIndex;
      try { updateLyricIndex(); } catch (eLyr) {}
      try { if (window.tocLyricIndex !== prevLyr) scrollLyricToIndex(); } catch (eLyr2) {}
      var ce = mbar.querySelector('#mb-cur'), du = mbar.querySelector('#mb-dur'), fi = mbar.querySelector('#mb-fill');
      if (ce && ce.textContent !== fmt(cur)) ce.textContent = fmt(cur);
      if (du && du.textContent !== fmt(dur)) du.textContent = fmt(dur);
      if (fi) fi.style.width = (dur > 0 ? Math.min(100, (cur / dur) * 100) : 0) + '%';
      var vf = mbar.querySelector('#mb-volfill');
      if (vf) vf.style.width = Math.round((SND.volume || 0) * 100) + '%';
      try { if (ytOn && ytPlayer && ytPlayer.setVolume) ytPlayer.setVolume(Math.round((SND.volume || 0.8) * 100)); } catch (eV) {}
      var nl = $('#ts-now');
      if (nl && sheet) { var l = now.title + (nowPaused() ? ' ❚❚' : ' ▶'); if (nl.textContent !== l) nl.textContent = l; }
      markPlayingCard();
      layout();
    } catch (e) {}
  }
  /* cartão em reprodução (.toc-playing) */
  function markPlayingCard() {
    try {
      var nt = norm(now.title);
      if (!nt || nowPaused()) nt = '';
      var cards = $all('#root div[class*="cursor-pointer"]');
      for (var i = 0; i < cards.length; i++) {
        var cd = cards[i];
        if (!cd.querySelector || !cd.querySelector('img')) continue;
        var on = nt && norm(cd.textContent).indexOf(nt) !== -1;
        if (on) { if (!cd.classList.contains('toc-playing')) cd.classList.add('toc-playing'); }
        else if (cd.classList.contains('toc-playing')) cd.classList.remove('toc-playing');
      }
    } catch (e) {}
  }
  /* LOGO: banner toc_slogan_5.png no header da sidebar, SEM o texto branco "TOC".
     O header é renderizado pelo bundle React (sem src), por isso força-se via DOM. */
  var LOGO_SRC = '/toc_slogan_5.png';
  var _logoLast = 0;
  function ensureHeaderLogo() {
    try {
      var nowT = Date.now();
      if (nowT - _logoLast < 2000) return;
      _logoLast = nowT;
      /* favicon do separador (cache agressiva: força png da pasta) */
      try {
        var head = document.head;
        var lk = head ? head.querySelector('link[rel="icon"]') : null;
        if (!lk) { lk = document.createElement('link'); lk.rel = 'icon'; head.appendChild(lk); }
        if (lk.getAttribute('href') !== LOGO_SRC) { lk.type = 'image/png'; lk.href = LOGO_SRC; }
      } catch (e) {}
      /* sidebar header (container mb-8): esconde círculo + texto branco + pulse, mostra só o banner */
      try {
        var root = rootEl();
        if (!root) return;
        var aside = root.querySelector('aside');
        if (!aside) return;
        var hdr = aside.querySelector('div[class*="mb-8"]');
        if (!hdr) return;
        var kids = hdr.children;
        for (var i = 0; i < kids.length; i++) {
          var k = kids[i];
          if (k && k.tagName !== 'IMG' && k.getAttribute && k.getAttribute('data-toc-logo') == null) {
            if (k.style.display !== 'none') k.style.display = 'none';
          }
        }
        var banner = hdr.querySelector('img[data-toc-logo]');
        if (!banner) {
          banner = document.createElement('img');
          banner.setAttribute('data-toc-logo', '1');
          banner.src = LOGO_SRC;
          banner.alt = 'TOC';
          hdr.appendChild(banner);
        }
        banner.style.display = 'block';
        banner.style.width = '100%';
        banner.style.maxWidth = '258px';
        banner.style.height = 'auto';
        banner.style.maxHeight = '88px';
        banner.style.objectFit = 'contain';
        banner.style.objectPosition = 'left center';
        banner.style.borderRadius = '8px';
      } catch (e) {}
      /* MOBILE: o aside é hidden md:flex (display:none) → mostra mini logo no header */
      try {
        var root2 = rootEl();
        if (root2) {
          var header = root2.querySelector('header');
          if (header) {
            var isMobile2 = window.innerWidth < 768;
            var mlogo = header.querySelector('img[data-toc-logo-mobile]');
            if (isMobile2) {
              if (!mlogo) {
                mlogo = document.createElement('img');
                mlogo.setAttribute('data-toc-logo-mobile', '1');
                mlogo.src = LOGO_SRC;
                mlogo.alt = 'TOC';
                header.insertBefore(mlogo, header.firstChild);
              }
              mlogo.style.display = 'block';
              mlogo.style.width = '38px';
              mlogo.style.height = '38px';
              mlogo.style.minWidth = '38px';
              mlogo.style.objectFit = 'contain';
              mlogo.style.borderRadius = '8px';
              mlogo.style.flexShrink = '0';
            } else if (mlogo) { mlogo.style.display = 'none'; }
          }
        }
      } catch (e) {}
    } catch (e) {}
  }
  /* barra docked: desktop em baixo, mobile acima da nav; FAB/sheet acompanham.
     A barra geral fica SEMPRE visível; o player próprio do overview esconde-se via CSS. */
  function layout() {
    try {
      try { if (mbar && mbar.style.display === 'none') mbar.style.display = ''; } catch (e) {}
      var isMobile = window.innerWidth < 768;
      var navH = 0;
      if (isMobile) {
        var nav = document.querySelector('#root nav[class*="md:hidden"]');
        if (nav) {
          var nr = nav.getBoundingClientRect();
          if (nr.height > 0 && nr.top > window.innerHeight - 240) navH = Math.round(nr.height);
        }
      }
      var barBottom = isMobile ? navH : 0;
      if (document.documentElement.style.getPropertyValue('--toc-bar-bottom') !== barBottom + 'px') {
        document.documentElement.style.setProperty('--toc-bar-bottom', barBottom + 'px');
      }
      var barH = mbar ? mbar.offsetHeight : 84;
      var dock = barBottom + barH;
      if (fab) fab.style.bottom = (dock + 12) + 'px';
      if (sheet) sheet.style.bottom = (dock + 8) + 'px';
    } catch (e) {}
  }
  /* Overview: título da música no cabeçalho (onde diz AGORA A TOCAR).
     O React só escreve esse texto estático no mount, por isso a cópia sobrevive. */
  function ensureNowPlayingTitle() {
    try {
      var root = rootEl();
      if (!root) return;
      var wrap = root.querySelector('div[class*="max-w-[560px]"][class*="mx-auto"]');
      if (!wrap) return;
      var all = wrap.querySelectorAll('div,span');
      var label = null;
      for (var i = 0; i < all.length; i++) {
        var s = all[i];
        if (s.getAttribute('data-toc-song') === '1' ||
            ((s.textContent || '').trim() === 'AGORA A TOCAR' && s.children.length === 0)) { label = s; break; }
      }
      if (!label) return;
      var title = (now && now.title) ? String(now.title).trim() : '';
      if (!title || title === 'TOC') {
        var h1 = wrap.querySelector('h1');
        title = h1 ? (h1.textContent || '').trim() : '';
      }
      if (!title) return;
      if (label.textContent !== title) label.textContent = title;
      label.setAttribute('data-toc-song', '1');
      try {
        label.style.fontSize = '15px';
        label.style.letterSpacing = '-0.01em';
        label.style.fontWeight = '900';
        label.style.color = '#fff';
        label.style.whiteSpace = 'nowrap';
        label.style.overflow = 'hidden';
        label.style.textOverflow = 'ellipsis';
        label.style.maxWidth = '38vw';
        label.style.display = 'block';
      } catch (e) {}
      if (wrap.getAttribute('data-toc-titlemoved') !== '1') wrap.setAttribute('data-toc-titlemoved', '1');
    } catch (e) {}
  }
  window.addEventListener('resize', function () { try { layout(); } catch (e) {} });
  setInterval(function () { try { layout(); } catch (e) {} }, 1500);
  setInterval(function () { try { paintBar(); } catch (e) {} try { ensureHeaderLogo(); } catch (e2) {} try { ensureNowPlayingTitle(); } catch (e3) {} }, 500);

  /* ---------- painel (sheet): biblioteca, playlists, resultados ---------- */
  var fab = null, sheet = null, sheetTab = 'lib';
  function ensureUI() {
    /* FAB ♪ branco REMOVIDO (pedido): a folha abre-se pela pesquisa/nav.
       O import fica no lado DIREITO (não tapa o cartão da música da barra). */
    if (!document.getElementById('toc-import-fab')) {
      var imfab = document.createElement('button');
      imfab.id = 'toc-import-fab';
      imfab.title = 'Importar ficheiros';
      imfab.innerHTML = '&#8681;';
      imfab.style.cssText = 'position:fixed;right:14px;bottom:calc(112px + env(safe-area-inset-bottom, 0px));z-index:76;width:48px;height:48px;border-radius:50%;background:#ff5a1f;color:#fff;font-size:20px;border:none;display:none;align-items:center;justify-content:center;cursor:pointer;box-shadow:0 4px 14px rgba(255,90,31,.45);' + CSS;
      imfab.onclick = function () { try { importFiles(); } catch (e) {} };
      document.body.appendChild(imfab);
    }
    syncImportFab();
    if (!sheet) {
      sheet = document.createElement('div');
      sheet.id = 'toc-sheet';
      sheet.style.cssText = 'position:fixed;left:12px;right:12px;bottom:108px;z-index:80;max-width:660px;margin-left:auto;margin-right:auto;max-height:68vh;display:none;overflow-y:auto;background:rgba(14,14,14,.98);border:1px solid #2a2a2a;border-radius:8px;padding:18px;box-shadow:0 8px 24px rgba(0,0,0,.6);scroll-behavior:smooth;-webkit-overflow-scrolling:touch;overscroll-behavior:contain;scrollbar-width:thin;scrollbar-color:#ff5a1f #1a1a1a;' + CSS;
      document.body.appendChild(sheet);
      sheet.addEventListener('click', onSheetClick);
      sheet.addEventListener('contextmenu', function (e) {
        try {
          var el = e.target && e.target.closest ? e.target.closest('[data-wr],[data-libtr],[data-plx],[data-pdtr]') : null;
          if (!el) return;
          e.preventDefault();
          e.stopPropagation();
          showRowMenu(e.clientX, e.clientY, el);
        } catch (err) {}
      });
    }
    ensureBar();
  }
  /* mostra/esconde o FAB de importar conforme o ecrã — sem depender do CSS/cache do SW */
  function syncImportFab() {
    try {
      var el = document.getElementById('toc-import-fab');
      if (!el) return;
      var mob = false;
      try { mob = !!(window.matchMedia && matchMedia('(max-width: 767px)').matches); } catch (eM) { mob = false; }
      if (!mob) mob = window.innerWidth <= 767;
      el.style.display = mob ? 'flex' : 'none';
    } catch (e) {}
  }
  function openSheet(tab) { ensureUI(); if (tab) sheetTab = tab; sheet.style.display = 'block'; renderSheet(); }
  function tabBtn(id, label) {
    var on = sheetTab === id;
    return '<button data-a="tab" data-id="' + id + '" style="flex:1;border-radius:999px;padding:8px;font-size:12px;font-weight:800;cursor:pointer;' +
      (on ? 'background:#ff5a1f;border:none;color:#fff;' : 'background:#1a1a1a;border:1px solid #2a2a2a;color:#999;') + '">' + label + '</button>';
  }
  function row(title, sub, btns) {
    return '<div style="display:flex;align-items:center;gap:8px;background:#161616;border:1px solid #222;border-radius:12px;padding:9px 11px;margin-top:8px;">' +
      '<div style="flex:1;min-width:0;"><div style="font-size:13px;font-weight:700;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">' + title + '</div>' +
      '<div style="font-size:10px;color:#666;">' + sub + '</div></div>' + btns.join('') + '</div>';
  }
  function renderSheet() {
    if (!sheet) return;
    var h = '<div style="display:flex;align-items:center;gap:10px;margin-bottom:10px;">' +
      '<div style="flex:1;min-width:0;"><div style="font-weight:900;font-size:15px;">A MINHA MÚSICA</div>' +
      '<div id="ts-now" style="font-size:12px;color:#999;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">' + esc(now.title) + '</div></div>' +
      '<button data-a="close" style="width:32px;height:32px;border-radius:50%;background:#1a1a1a;border:1px solid #2a2a2a;color:#888;cursor:pointer;">&times;</button></div>';
    h += webResults.length ? '<div style="display:flex;gap:6px;margin-bottom:10px;">' + tabBtn('web', 'Resultados (' + webResults.length + ')') + '</div>' : '';
    if (sheetTab === 'web') {
      h += '<div style="font-size:11px;color:#666;margin-bottom:8px;">Busca real • "' + esc(lastQuery) + '" • 1 clique toca e guarda na Biblioteca • sem duplicar</div>';
      h += webResults.length ? webResults.map(function (r, ix) {
        var badge = r.source === 'youtube'
          ? '<span style="color:#ff5a1f;font-weight:800;">YouTube</span>'
          : (r.source === 'catalog' || r.kind === 'catalog' ? '<span style="color:#4ade80;font-weight:800;">TOC</span>' : '');
        return '<div data-wr="' + ix + '" data-a="play-web" data-id="' + ix + '" title="Tocar" style="display:flex;align-items:center;gap:8px;background:#161616;border:1px solid #222;border-radius:12px;padding:8px 10px;margin-top:8px;cursor:pointer;">' +
          (r.thumbnail ? '<img src="' + r.thumbnail.replace(/"/g, '') + '" loading="lazy" style="width:42px;height:42px;border-radius:8px;object-fit:cover;flex-shrink:0;" onerror="this.style.display=\'none\'">' : '') +
          '<div style="flex:1;min-width:0;"><div style="font-size:13px;font-weight:700;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">' + esc(r.title) + '</div>' +
          '<div style="font-size:10px;color:#666;">' + (badge ? badge + ' • ' : '') + esc(r.uploader || '') + ' • ' + esc(r.duration_str || '') + '</div></div>' +
          btn('play-web', ix, '&#9654;', 'Tocar') +
          '<button data-a="save-web" data-id="' + ix + '" title="Adicionar à biblioteca" style="height:30px;border-radius:999px;background:#1e1e1e;border:1px solid #ff5a1f88;color:#ff5a1f;cursor:pointer;font-size:11px;font-weight:800;padding:0 10px;flex-shrink:0;">&#8681; Biblioteca</button>' +
          btn('menu-web', ix, '⋯', 'Mais opções') + '</div>';
      }).join('') : '<div style="color:#666;font-size:13px;padding:12px 0;">Usa a busca em cima (lupa) para resultados reais.</div>';
    } else if (sheetTab === 'lib') {
      h += '<div style="font-size:11px;color:#666;margin-bottom:8px;">Guardados neste dispositivo • tocam offline</div>';
      h += lib.length ? lib.map(function (f) {
        return '<div data-libtr="' + f.lid + '" data-a="play-local" data-id="' + f.lid + '" title="Tocar" style="cursor:pointer;">' + row(esc(f.name), 'LOCAL • OFFLINE', [
          btn('play-local', f.lid, '&#9654;', 'Tocar'),
          btn('add-track', 'L:' + f.lid, '+', 'Adicionar a playlist'),
          btn('menu-lib', f.lid, '⋯', 'Mais opções'),
          btn('del-local', f.lid, '&times;', 'Remover')
        ]) + '</div>';
      }).join('') : '<div style="color:#666;font-size:13px;padding:12px 0;">Ainda sem ficheiros — carrega IMPORTAR.</div>';
    } else if (sheetTab === 'pls') {
      h += playlists.length ? playlists.map(function (p) {
        var open = openPid === p.pid;
        var s = '<div style="background:#161616;border:1px solid #232323;border-radius:14px;padding:11px 12px;margin-top:8px;">' +
          '<div style="display:flex;align-items:center;gap:8px;"><div style="flex:1;min-width:0;font-weight:800;font-size:14px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">' + esc(p.name) + ' <span style="color:#666;font-weight:400;font-size:12px;">• ' + p.tracks.length + '</span></div>' +
          '<button data-a="play-pl" data-id="' + p.pid + '" title="Tocar" style="' + smBtn() + '">&#9654;</button>' +
          '<button data-a="open-pl" data-id="' + p.pid + '" title="Ver faixas" style="' + smBtn() + '">' + (open ? '&#9650;' : '&#9660;') + '</button>' +
          '<button data-a="ren-pl" data-id="' + p.pid + '" title="Renomear" style="' + smBtn() + '">✎</button>' +
          '<button data-a="del-pl" data-id="' + p.pid + '" title="Apagar" style="' + smBtn() + '">&times;</button></div>';
        if (open) {
          s += p.tracks.length ? p.tracks.map(function (t, ix) {
            return '<div data-plx="' + p.pid + ':' + ix + '" style="display:flex;align-items:center;gap:8px;margin-top:8px;padding-left:6px;"><div style="flex:1;min-width:0;font-size:13px;color:#bbb;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">' + esc(trackName(t)) + '</div>' +
              '<button data-a="play-ix" data-id="' + p.pid + '" data-ix="' + ix + '" style="' + smBtn() + '">&#9654;</button>' +
              '<button data-a="menu-ix" data-id="' + p.pid + '" data-ix="' + ix + '" title="Mais opções" style="' + smBtn() + '">⋯</button>' +
              '<button data-a="rm-ix" data-id="' + p.pid + '" data-ix="' + ix + '" style="' + smBtn() + '">&times;</button></div>';
          }).join('') : '<div style="color:#555;font-size:12px;margin-top:8px;">Vazia — adiciona com + nas faixas.</div>';
        }
        return s + '</div>';
      }).join('') : '<div style="color:#666;font-size:13px;padding:12px 0;">Sem playlists — carrega + PLAYLIST.</div>';
    } else if (sheetTab === 'pldetail' && PD) {
      var pdcov = PD.cover || ((PD.queue[0] && PD.queue[0].ref && PD.queue[0].ref.thumbnail) || '');
      h += '<div style="border-radius:16px;overflow:hidden;margin-bottom:6px;background:linear-gradient(135deg,#ff5a1f,#7a2a00);padding:18px;display:flex;gap:14px;align-items:center;">' +
        '<div style="width:84px;height:84px;border-radius:14px;background:rgba(0,0,0,.35);display:flex;align-items:center;justify-content:center;font-size:40px;font-weight:900;color:#fff;flex-shrink:0;overflow:hidden;">' +
          (pdcov ? '<img src="' + pdcov.replace(/"/g, '') + '" style="width:100%;height:100%;object-fit:cover;" onerror="this.remove()">' : esc((PD.name || '?').charAt(0))) + '</div>' +
        '<div style="flex:1;min-width:0;"><div style="display:flex;align-items:center;gap:8px;">' +
          '<button data-a="tab" data-id="pls" style="width:28px;height:28px;border-radius:50%;background:rgba(0,0,0,.4);border:1px solid rgba(255,255,255,.25);color:#fff;cursor:pointer;flex-shrink:0;">&#8592;</button>' +
          '<div style="font-weight:900;font-size:20px;color:#fff;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">' + esc(PD.name) + '</div></div>' +
        '<div style="font-size:12px;color:rgba(255,255,255,.8);margin-top:3px;">' + esc(PD.artist || '') + ' • ' + PD.queue.length + ' faixas • toca para escolher</div>' +
        '<button data-a="play-pd-all" style="margin-top:10px;background:#fff;border:none;color:#000;font-weight:900;font-size:12px;border-radius:999px;padding:9px 20px;cursor:pointer;">&#9654; TOCAR TUDO</button></div></div>';
      h += PD.queue.map(function (t, ix) {
        var th = (t.ref && t.ref.thumbnail) || '';
        return '<div data-pdtr="' + ix + '" data-a="play-pd" data-ix="' + ix + '" style="display:flex;align-items:center;gap:10px;background:#161616;border:1px solid #222;border-radius:12px;padding:9px 11px;margin-top:8px;cursor:pointer;">' +
          (th ? '<img src="' + th.replace(/"/g, '') + '" loading="lazy" style="width:44px;height:44px;border-radius:9px;object-fit:cover;flex-shrink:0;" onerror="this.remove()">' :
            '<div style="width:44px;height:44px;border-radius:9px;background:#1e1e1e;border:1px solid #2a2a2a;color:#ff5a1f;font-weight:900;display:flex;align-items:center;justify-content:center;flex-shrink:0;">' + (ix + 1) + '</div>') +
          '<div style="flex:1;min-width:0;"><div style="font-size:14px;font-weight:700;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">' + esc(trackName(t).split(' — ')[0]) + '</div>' +
          '<div style="font-size:11px;color:#777;">' + esc(trackName(t).split(' — ').slice(1).join(' — ') || PD.artist || '') + '</div></div>' +
          '<button data-a="play-pd" data-ix="' + ix + '" title="Tocar" style="' + smBtn() + ';width:36px;height:36px;background:#ff5a1f;border:none;color:#fff;">&#9654;</button>' +
          btn('add-pd', ix, '+', 'Adicionar a playlist') + btn('menu-pd', ix, '⋯', 'Mais opções') + '</div>';
      }).join('');
    } else {
      h += '<div style="color:#666;font-size:13px;padding:12px 0;">Sem faixas guardadas — usa a procura ou IMPORTAR.</div>';
    }
    sheet.innerHTML = h;
    syncGlobals();
  }
  /* ---------- expõe dados reais ao React (cartões/contagens vivos) ---------- */
  function syncGlobals() {
    try {
      window.tocLibRows = lib.map(function (f) {
        return { lid: f.lid, id: 'L:' + f.lid, title: f.name, artist: 'Ficheiro local', duration: (typeof durCache !== 'undefined' && durCache[f.lid]) || 0, cover: coverFor(f.lid, f.name), offline: true, local: true };
      });
      /* Offline = SÓ ficheiros importados (IndexedDB). Nunca web tocadas. */
      window.tocOffRows = lib.map(function (f) {
        return { lid: f.lid, id: 'L:' + f.lid, title: f.name, artist: 'Ficheiro local', duration: (typeof durCache !== 'undefined' && durCache[f.lid]) || 0, cover: coverFor(f.lid, f.name), offline: true, local: true };
      });
      /* web tocadas entram na Biblioteca (React), sem duplicar as já offline */
      try {
        for (var wi = 0; wi < weblib.length; wi++) {
          var wt = (weblib[wi] || {}).track;
          if (!wt || wt.kind !== 'web' || !wt.ref) continue;
          if (libHasTitle(wt.ref.title)) continue;
          var seenL = false;
          for (var si = 0; si < window.tocLibRows.length; si++) {
            if (norm(window.tocLibRows[si].title) === norm(wt.ref.title)) { seenL = true; break; }
          }
          if (seenL) continue;
          window.tocLibRows.push({
            lid: null, wid: wi, id: 'W:' + wi, title: wt.ref.title || 'Web',
            artist: wt.ref.uploader || '', duration: Number(wt.ref.duration) || 0, cover: wt.ref.thumbnail || '',
            offline: false, local: false
          });
        }
      } catch (e) {}
      window.tocLibCount = lib.length;
      var userCards = playlists.map(function (p) {
        var th = (p.tracks[0] && p.tracks[0].ref && p.tracks[0].ref.thumbnail) || '';
        return { id: 'U:' + p.pid, name: p.name, count: p.tracks.length, cover: th || '', color: 'from-[#ff5a1f] to-[#7a2a00]', user: true };
      });
      window.tocPlCards = userCards;
      window.tocPlCount = window.tocPlCards.length;
      /* FAVORITOS = só likes: web com fav:true + ficheiros locais com like. Tocadas vão à Biblioteca. */
      window.tocFavRows = [];
      for (var i = 0; i < weblib.length; i++) {
        var w = weblib[i] || {};
        var t = w.track;
        if (!t || w.fav !== true) continue;
        if (t.kind === 'local') {
          var ln = trackName(t);
          window.tocFavRows.push({ lid: t.lid, wid: null, id: 'L:' + t.lid, title: ln, artist: 'Biblioteca', duration: 0, cover: coverFor(t.lid, ln) });
        } else {
          window.tocFavRows.push({ wid: i, id: 'W:' + i, title: (t.ref && t.ref.title) || 'Web', artist: (t.ref && t.ref.uploader) || '', duration: Number(t.ref && t.ref.duration) || 0, cover: (t.ref && t.ref.thumbnail) || '' });
        }
      }
      try {
        var lfavs = libFavSet();
        for (var li = 0; li < lib.length; li++) {
          if (lfavs.has(lib[li].lid)) {
            window.tocFavRows.push({ lid: lib[li].lid, wid: null, id: 'L:' + lib[li].lid, title: lib[li].name, artist: 'Ficheiro local', duration: (typeof durCache !== 'undefined' && durCache[lib[li].lid]) || 0, cover: coverFor(lib[li].lid, lib[li].name) });
          }
        }
      } catch (e) {}
    } catch (e) {}
  }
  var _clickView = '', _clickViewAt = 0;
  document.addEventListener('click', function () {
    if (autoClick) return;
    try { _clickView = detectViewId(); _clickViewAt = Date.now(); } catch (e) {}
  }, true);
  function clickContextView() {
    try {
      if (_clickView && Date.now() - _clickViewAt < 900) return _clickView;
    } catch (e) {}
    try { return detectViewId(); } catch (e) { return ''; }
  }
  function rowToTrack(r) {
    if (!r) return null;
    if (r.lid) return { kind: 'local', lid: r.lid };
    if (r.wid != null) {
      var w = weblib[r.wid];
      if (w && w.track) return w.track;
    }
    return null;
  }
  function queueFromRows(rows, matchKind, matchVal, name) {
    var q = [], qi = -1;
    for (var i = 0; i < (rows || []).length; i++) {
      var tr = rowToTrack(rows[i]);
      if (!tr) continue;
      if (qi < 0) {
        if (matchKind === 'local' && tr.kind === 'local' && tr.lid === matchVal) qi = q.length;
        else if (matchKind === 'web' && rows[i].wid === matchVal) qi = q.length;
      }
      q.push(tr);
    }
    return { q: q, qi: qi, name: name };
  }
  function queueFromLibRows(matchKind, matchVal) { return queueFromRows(window.tocLibRows, matchKind, matchVal, 'Biblioteca'); }
  function queueFromFavRows(matchKind, matchVal) { return queueFromRows(window.tocFavRows, matchKind, matchVal, 'Favoritos'); }
  function queueFromOffRows(matchKind, matchVal) { return queueFromRows(window.tocOffRows, matchKind, matchVal, 'Offline'); }
  function queueFromRecent(matchKind, matchVal) {
    var rows = [];
    try { rows = resolveRecent(); } catch (e) {}
    return queueFromRows(rows, matchKind, matchVal, 'Tocados recentemente');
  }
  function pickContextQueue(kind, val) {
    var view = clickContextView();
    var tries;
    if (view === 'favoritos') tries = [queueFromFavRows, queueFromLibRows, queueFromRecent];
    else if (view === 'offline') tries = [queueFromOffRows, queueFromLibRows, queueFromRecent, queueFromFavRows];
    else if (view === 'inicio') tries = [queueFromRecent, queueFromLibRows, queueFromFavRows];
    else tries = [queueFromLibRows, queueFromFavRows, queueFromRecent];
    for (var i = 0; i < tries.length; i++) {
      var b = null;
      try { b = tries[i](kind, val); } catch (e) {}
      if (b && b.q.length && b.qi >= 0) return b;
    }
    return null;
  }
  window.tocPlayLocal = function (lid) {
    var b = pickContextQueue('local', lid);
    if (!b) {
      var qi = -1;
      var q = lib.map(function (f, i) { if (f.lid === lid) qi = i; return { kind: 'local', lid: f.lid }; });
      if (qi === -1) { toast('Ficheiro indisponível'); return; }
      b = { q: q, qi: qi, name: 'Biblioteca' };
    }
    playItem({ kind: 'local', lid: lid }, b.q, b.qi, b.name);
    openNowPlayingView();
  };
  window.tocPlayAllLocal = function (shuffle) {
    var q = [];
    var rows = window.tocLibRows || [];
    for (var i = 0; i < rows.length; i++) {
      var tr = rowToTrack(rows[i]);
      if (tr) q.push(tr);
    }
    if (!q.length) q = lib.map(function (f) { return { kind: 'local', lid: f.lid }; });
    if (!q.length) { toast('Biblioteca vazia — procura uma música e toca para a guardar'); return; }
    var qi = (shuffle || shuffleOn) ? Math.floor(Math.random() * q.length) : 0;
    playItem(q[qi], q, qi, 'Biblioteca TOC');
    openNowPlayingView();
  };
  window.tocPlayFav = function (wix) {
    var w = weblib[wix];
    if (!w || !w.track) { toast('Resultado expirado'); return; }
    var b = pickContextQueue('web', wix);
    if (!b) {
      var q = [], qi = -1;
      for (var i = 0; i < weblib.length; i++) {
        var wt = weblib[i] && weblib[i].track;
        if (!wt) continue;
        if (i === wix) qi = q.length;
        q.push(wt);
      }
      b = { q: q, qi: qi < 0 ? 0 : qi, name: 'Biblioteca' };
    }
    playItem(w.track, b.q, b.qi, b.name);
    openNowPlayingView();
  };
  window.tocPlayPlIx = function (pid, ix) {
    var p = plsGet(pid);
    if (!p || !p.tracks[ix]) { toast('Faixa indisponível'); return; }
    playItem(p.tracks[ix], p.tracks.slice(), ix, p.name);
    openNowPlayingView();
  };
  function openPlCard(ix) {
    try {
      var p = playlists[ix];
      if (!p) { toast('Playlist indisponível'); return; }
      openPlByPid(p.pid);
    } catch (e) {}
  }
  /* REGRA: playlist mostra SÓ as músicas dentro dela (p.tracks) — nunca tudo */
  function openPlByPid(pid) {
    try {
      var p = plsGet(pid);
      if (!p) { toast('Playlist indisponível'); return; }
      PD = { name: p.name, artist: '', cover: '', queue: p.tracks.slice(), user: true, pid: pid };
      openSheet('pldetail');
    } catch (e) {}
  }
  window.tocOpenPlaylist = openPlByPid;
  function mkTrack(ref) {
    if (ref[0] === 'W') {
      var r = webResults[+ref.slice(2)];
      if (!r) return null;
      return { kind: 'web', ref: { title: r.title, uploader: r.uploader, thumbnail: r.thumbnail, url: r.url, original_url: r.original_url, source: r.source, duration: r.duration || 0 } };
    }
    return { kind: 'local', lid: ref.slice(2) };
  }
  function onSheetClick(e) {
    var b = e.target.closest ? e.target.closest('[data-a]') : null;
    if (!b) return;
    var a = b.getAttribute('data-a'), id = b.getAttribute('data-id');
    if (a === 'close') { sheet.style.display = 'none'; }
    else if (a === 'nuke') { nukeAll(); }
    else if (a === 'tab') { sheetTab = id; renderSheet(); }
    else if (a === 'import') importFiles();
    else if (a === 'newpl') createPlaylistFlow();
    else if (a === 'play-web') {
      var wq = webResults.map(function (r) { return { kind: 'web', ref: { title: r.title, uploader: r.uploader, thumbnail: r.thumbnail, url: r.url, original_url: r.original_url, source: r.source, duration: r.duration || 0 } }; });
      playItem(wq[+id], wq, +id, 'Resultados: ' + lastQuery);
      openNowPlayingView();
    }
    else if (a === 'play-local') {
      var qi = -1;
      var q = lib.map(function (f, i) { if (f.lid === id) qi = i; return { kind: 'local', lid: f.lid }; });
      playItem({ kind: 'local', lid: id }, q, qi, 'Biblioteca local');
      openNowPlayingView();
    }
    else if (a === 'del-local') { removeLocalFlow(id); }
    else if (a === 'add-track') { var nt = mkTrack(id); if (nt) addToPlaylistFlow(nt); else toast('Resultado expirado — busca de novo'); }
    else if (a === 'save-web') { var wr = webResults[+id]; if (wr) saveWebToLib(wr); else toast('Resultado expirado'); }
    else if (a === 'menu-web') {
      var mwr = +id, mr = webResults[mwr];
      if (!mr) { toast('Resultado expirado'); return; }
      menuAtBtn(b, trackMenuItems(mkTrack('W:' + mwr) || { kind: 'web', ref: mr }, { wr: mwr }));
    }
    else if (a === 'menu-lib') { menuAtBtn(b, trackMenuItems({ kind: 'local', lid: id }, { lid: id })); }
    else if (a === 'menu-ix') {
      var mpl = plsGet(id), mtr = mpl && mpl.tracks[+b.getAttribute('data-ix')];
      if (mtr) menuAtBtn(b, trackMenuItems(mtr, mtr.kind === 'local' ? { lid: mtr.lid } : {}));
    }
    else if (a === 'menu-pd' && PD) {
      var mpt = PD.queue[+id];
      if (mpt) menuAtBtn(b, trackMenuItems(mpt, mpt.kind === 'local' ? { lid: mpt.lid } : {}));
    }
    else if (a === 'play-pl') { var p = plsGet(id); if (p && p.tracks.length) { playItem(p.tracks[0], p.tracks, 0, p.name); openNowPlayingView(); } else toast('Playlist vazia'); }
    else if (a === 'play-pd' && PD) {
      var pqi = +(b.getAttribute('data-ix') || id || 0);
      playItem(PD.queue[pqi], PD.queue, pqi, PD.name);
      openNowPlayingView();
    }
    else if (a === 'play-pd-all' && PD) { playItem(PD.queue[0], PD.queue, 0, PD.name); openNowPlayingView(); }
    else if (a === 'add-pd' && PD) {
      var aqi = +(b.getAttribute('data-ix') || id || 0);
      if (PD.queue[aqi]) addToPlaylistFlow(PD.queue[aqi]);
    }
    else if (a === 'open-pl') { openPid = openPid === id ? null : id; renderSheet(); }
    else if (a === 'ren-pl') { var p2 = plsGet(id); if (p2) openModal('Renomear playlist', 'Nome…', p2.name, function (v) { if (v) { p2.name = v; plsSave(); renderSheet(); try { syncGlobals(); } catch (x) {} } }); }
    else if (a === 'del-pl') { playlists = playlists.filter(function (p) { return p.pid !== id; }); plsSave(); renderSheet(); try { syncGlobals(); } catch (x) {} toast('Playlist apagada'); }
    else if (a === 'play-ix') { var p3 = plsGet(id); if (p3) { playItem(p3.tracks[+b.getAttribute('data-ix')], p3.tracks, +b.getAttribute('data-ix'), p3.name); openNowPlayingView(); } }
    else if (a === 'rm-ix') { var p4 = plsGet(id); if (p4) { p4.tracks.splice(+b.getAttribute('data-ix'), 1); plsSave(); renderSheet(); } }
  }

  /* ---------- ganchos na UI React: TODO o transporte passa pelo motor ---------- */
  document.addEventListener('click', function (e) {
    try {
      if (autoClick) return;
      var root0 = rootEl();
      if (!root0) return;
      var gg = transport();
      if (!gg) return;
      var elb = e.target.closest ? e.target.closest('button') : null;
      if (!elb) return;
      if (elb === gg.play) {
        /* não stopPropagation: o React também alterna o ícone (m) — fica em espelho */
        toggleAll();
        reactM = !reactM;
        e.preventDefault();
        return;
      }
      if (elb === gg.next) { e.preventDefault(); e.stopPropagation(); engNext(); return; }
      if (elb === gg.prev) { e.preventDefault(); e.stopPropagation(); engPrev(); return; }
      if (elb === gg.shuffle) {
        e.preventDefault(); e.stopPropagation();
        shuffleOn = !shuffleOn;
        syncNativeModes();
        toast(shuffleOn ? 'Aleatório: ligado' : 'Aleatório: desligado');
        paintBar();
        return;
      }
      if (elb === gg.repeat) {
        e.preventDefault(); e.stopPropagation();
        repeatMode = repeatMode === 'one' ? 'all' : repeatMode === 'all' ? 'off' : 'one';
        syncNativeModes();
        toast(repeatMode === 'one' ? 'Repetir: esta faixa' : repeatMode === 'all' ? 'Repetir: todas' : 'Repetir: desligado');
        paintBar();
        return;
      }
    } catch (err) {}
  }, true);
  function hookImportButton() {
    try {
      var btns = $all('button');
      for (var i = 0; i < btns.length; i++) {
        var b = btns[i];
        if (b.dataset.tocaHooked) continue;
        if ((b.textContent || '').toUpperCase().indexOf('IMPORTAR') !== -1) {
          b.dataset.tocaHooked = '1';
          b.addEventListener('click', function (e) { e.preventDefault(); e.stopPropagation(); importFiles(); }, true);
        }
      }
    } catch (e) {}
  }
  function hookSidebarNav() {
    try {
      var root = rootEl();
      if (!root) return;
      var btns = root.querySelectorAll('button, a, div[role="button"], div[class*="cursor-pointer"]');
      for (var i = 0; i < btns.length; i++) {
        var b = btns[i];
        if (b.dataset.tocaNav) continue;
        var txt = (b.textContent || '').trim();
        if (txt === 'Procurar' || txt === 'Buscar') {
          b.dataset.tocaNav = '1';
          b.addEventListener('click', function (e) {
            e.preventDefault();
            e.stopPropagation();
            var inp = root.querySelector('input[placeholder*="Procurar"]');
            if (inp) { inp.focus(); }
          }, true);
        } else if (txt === 'Criar nova playlist') {
          b.dataset.tocaNav = '1';
          b.addEventListener('click', function (e) {
            e.preventDefault();
            e.stopPropagation();
            createPlaylistFlow();
          }, true);
        } else if (txt === 'Ficheiros Locais') {
          b.dataset.tocaNav = '1';
          b.addEventListener('click', function (e) {
            e.preventDefault();
            e.stopPropagation();
            openSheet('lib');
          }, true);
        } else if (txt === 'Biblioteca') {
          b.dataset.tocaNav = '1';
          b.addEventListener('click', function () {
            try { syncLibView(); } catch (e) {}
            setTimeout(function () { try { syncLibView(); } catch (e) {} }, 50);
            setTimeout(function () { try { syncLibView(); } catch (e) {} }, 300);
          }, false);
        }
      }
    } catch (e) {}
  }
  document.addEventListener('click', function (e) {
    try {
      var el = e.target && e.target.closest ? e.target.closest('button') : null;
      var root = rootEl();
      if (!el || !root || !root.contains(el)) return;
      var txt = (el.textContent || '').toUpperCase();
      if (txt.indexOf('IMPORTAR') !== -1) { if (!el.dataset.tocaHooked) { e.preventDefault(); e.stopPropagation(); importFiles(); } return; }
      if (txt.indexOf('PROCURAR') !== -1) {
        try {
          var inp = root.querySelector('input[placeholder*="Procurar"]');
          if (inp && inp.value.trim()) { doRealSearch(inp.value); }
        } catch (x) {}
        return;
      }
      if (txt.indexOf('CRIAR NOVA PLAYLIST') !== -1) { createPlaylistFlow(); return; }
    } catch (err) {}
  }, false);
  document.addEventListener('click', function (e) {
    try {
      var target = e.target && e.target.closest ? e.target.closest('[data-toc-play]') : null;
      if (!target) return;
      var lid = target.getAttribute('data-toc-play');
      if (!lid || !libURL[lid]) return;
      e.preventDefault();
      e.stopPropagation();
      var q = lib.map(function (f) { return { kind: 'local', lid: f.lid }; });
      var qi = -1;
      for (var i = 0; i < q.length; i++) if (q[i].lid === lid) qi = i;
      playItem({ kind: 'local', lid: lid }, q, qi, 'Biblioteca');
      openNowPlayingView();
    } catch (err) {}
  }, true);

  /* ---------- clique em cartão: os cartões "Tocados/Para você" são reais (tocSort) e o
     React trata do clique (tocPlayLocal/tocPlayFav). Não intercetar por título: colidiria
     com faixas reais (ex.: "Mockingbird"). ---------- */
  document.addEventListener('click', function (e) {
    return;
  }, true);

  /* ---------- fila (Spotify "Adicionar à fila") ---------- */
  function enqueueTrack(t, silent) {
    if (!t) return false;
    var cur = activeQueued || ((sheetQueue.length && sheetQi >= 0 && sheetQi < sheetQueue.length) ? sheetQueue[sheetQi] : null);
    if (cur && trackEq(cur, t)) { if (!silent) toast('Já está a tocar'); return false; }
    for (var i = 0; i < upNext.length; i++) {
      if (trackEq(upNext[i], t)) { if (!silent) toast('Já está na fila'); return false; }
    }
    upNext.push(t);
    nativeSyncQueue();
    if (!silent) toast('Na fila (a seguir): ' + trackName(t));
    return true;
  }
  function webRemove(t) {
    var k = webKey(t);
    if (!k) return -1;
    for (var i = 0; i < weblib.length; i++) {
      if (webKey(weblib[i].track) === k) { weblib.splice(i, 1); webSave(); return i; }
    }
    return -1;
  }
  function isFavTrack(t) {
    if (!t) return false;
    if (t.kind === 'local') return libFavSet().has(t.lid);
    var ix = weblibHas(t);
    return ix >= 0 && weblib[ix].fav === true;
  }
  function toggleFavTrack(t) {
    if (!t) return;
    if (t.kind === 'local') {
      var set = libFavSet();
      if (set.has(t.lid)) { set.delete(t.lid); toast('Removido dos favoritos • fica na Biblioteca'); }
      else { set.add(t.lid); toast('Adicionado aos favoritos'); }
      saveLibFavSet(set);
      setTocFav('L:' + t.lid, set.has(t.lid));
      try { syncGlobals(); } catch (e) {}
      renderSheet();
      try { renderLibPanel(); } catch (e2) {}
      return;
    }
    /* web: like = vai aos Favoritos; tirar o like = sai dos Favoritos mas FICA na Biblioteca */
    var ix = weblibHas(t);
    if (ix < 0) ix = webAdd(t, true);
    else { weblib[ix].fav = !(weblib[ix].fav === true); webSave(); }
    setTocFav('W:' + ix, !!(weblib[ix] && weblib[ix].fav === true));
    try { syncGlobals(); } catch (e) {}
    renderSheet();
    try { renderLibPanel(); } catch (e2) {}
    toast(weblib[ix] && weblib[ix].fav === true ? 'Adicionado aos favoritos' : 'Removido dos favoritos • fica na Biblioteca');
  }
  function playPlByPid(pid) {
    var p = plsGet(pid);
    if (!p || !p.tracks.length) { toast('Playlist vazia'); return; }
    playItem(p.tracks[0], p.tracks.slice(), 0, p.name);
    openNowPlayingView();
  }
  function enqueuePlByPid(pid) {
    var p = plsGet(pid);
    var tracks = p ? p.tracks.slice() : [];
    if (!tracks.length) { toast('Playlist vazia'); return; }
    var n = 0;
    tracks.forEach(function (t) { if (enqueueTrack(t, true)) n++; });
    if (n) toast(n === 1 ? 'Na fila (a seguir): 1 música' : 'Na fila (a seguir): ' + n + ' músicas');
    else toast('Já está na fila');
  }

  /* ---------- menu de contexto estilo Spotify ---------- */
  var cmenu = null;
  function killMenu() { try { if (cmenu) cmenu.remove(); } catch (e) {} cmenu = null; }
  function showMenu(x, y, items) {
    killMenu();
    if (!items || !items.length) return;
    cmenu = document.createElement('div');
    cmenu.id = 'toca-cmenu';
    var mh = items.length * 36 + 12;
    cmenu.style.cssText = 'position:fixed;left:' + Math.min(x, window.innerWidth - 220) + 'px;top:' + Math.min(y, window.innerHeight - mh) + 'px;z-index:9999;background:#161616;border:1px solid #2a2a2a;border-radius:12px;padding:6px;min-width:200px;box-shadow:0 8px 30px rgba(0,0,0,.65);font:600 13px Inter,system-ui,sans-serif;';
    cmenu.innerHTML = items.map(function (it, i) {
      if (it.sep) return '<div style="height:1px;background:#2a2a2a;margin:5px 8px;"></div>';
      return '<button data-m="' + i + '" style="display:block;width:100%;text-align:left;background:transparent;border:none;color:#ddd;border-radius:8px;padding:9px 12px;cursor:pointer;font:inherit;white-space:nowrap;">' + it.label + '</button>';
    }).join('');
    document.body.appendChild(cmenu);
    cmenu.addEventListener('click', function (ev) {
      ev.stopPropagation();
      var b = ev.target.closest ? ev.target.closest('[data-m]') : null;
      if (!b) return;
      var it = items[+b.getAttribute('data-m')];
      killMenu();
      if (it && it.run) { try { it.run(); } catch (e) {} }
    });
  }
  function removeLocalFlow(id) {
    if (!id) return;
    var delName = '';
    for (var i = 0; i < lib.length; i++) if (lib[i].lid === id) delName = lib[i].name;
    if (!delName) { toast('Ficheiro indisponível'); return; }
    confirmModal('Remover da Biblioteca?', '&ldquo;' + esc(delName) + '&rdquo; sai da lista. Música baixa-se fácil.', 'Sim, remover', function (yes) {
      if (!yes) return;
      idbDel(id).then(function () {
        lib = lib.filter(function (f) { return f.lid !== id; });
        try { URL.revokeObjectURL(libURL[id]); } catch (x) {}
        delete libURL[id];
        try { if (coverURL[id]) URL.revokeObjectURL(coverURL[id]); } catch (x) {}
        try { delete coverURL[id]; delete coverBlobs[id]; } catch (x) {}
        playlists.forEach(function (p) { p.tracks = p.tracks.filter(function (t) { return !(t.kind === 'local' && t.lid === id); }); });
        weblib = weblib.filter(function (w) { var t = (w || {}).track; return !(t && t.kind === 'local' && t.lid === id); });
        webSave();
        plsSave(); renderSheet(); syncGlobals(); renderLibPanel();
        toast('"' + delName + '" removido');
      });
    });
  }
  function trackMenuItems(t, opts) {
    opts = opts || {};
    var items = [];
    items.push({ label: '▶  Tocar', run: function () { playItem(t, null); openNowPlayingView(); } });
    items.push({ label: '⇉  Adicionar à fila', run: function () { enqueueTrack(t); } });
    items.push({ label: '+  Adicionar a playlist', run: function () { addToPlaylistFlow(t); } });
    if (opts.wr != null) items.push({ label: '⇩  Adicionar à biblioteca', run: function () { saveWebToLib(webResults[opts.wr]); } });
    items.push({ sep: true });
    items.push({
      label: isFavTrack(t) ? '♡  Remover dos favoritos' : '♥  Favoritar',
      run: function () { toggleFavTrack(t); }
    });
    items.push({ sep: true });
    if (opts.lid) items.push({ label: '×  Remover da biblioteca', run: function () { removeLocalFlow(opts.lid); } });
    else if (t && t.kind === 'web') items.push({ label: '×  Remover da biblioteca', run: function () {
      var ix = weblibHas(t);
      if (ix >= 0) {
        var nm = trackName(t);
        weblib.splice(ix, 1); webSave();
        try { syncGlobals(); } catch (x) {}
        try { renderLibPanel(); } catch (y) {}
        renderSheet();
        toast('"' + nm + '" removida da Biblioteca');
      } else toast('Já não está na Biblioteca');
    } });
    return items;
  }
  function menuAtBtn(btnEl, items) {
    if (!btnEl || !btnEl.getBoundingClientRect) { showMenu(window.innerWidth / 2, window.innerHeight / 2, items); return; }
    var r = btnEl.getBoundingClientRect();
    showMenu(r.left, r.bottom + 4, items);
  }
  function showRowMenu(x, y, el) {
    if (el.hasAttribute('data-wr')) {
      var ix = +el.getAttribute('data-wr');
      var wr = webResults[ix];
      if (!wr) return;
      showMenu(x, y, trackMenuItems(mkTrack('W:' + ix) || { kind: 'web', ref: wr }, { wr: ix }));
      return;
    }
    if (el.hasAttribute('data-libtr')) {
      var lid = el.getAttribute('data-libtr');
      showMenu(x, y, trackMenuItems({ kind: 'local', lid: lid }, { lid: lid }));
      return;
    }
    if (el.hasAttribute('data-plx')) {
      var pr = (el.getAttribute('data-plx') || '').split(':');
      var pl = plsGet(pr[0]);
      var ptr = pl && pl.tracks[+pr[1]];
      if (ptr) showMenu(x, y, trackMenuItems(ptr, ptr.kind === 'local' ? { lid: ptr.lid } : {}));
      return;
    }
    if (el.hasAttribute('data-pdtr') && PD) {
      var pdt = PD.queue[+el.getAttribute('data-pdtr')];
      if (pdt) showMenu(x, y, trackMenuItems(pdt, pdt.kind === 'local' ? { lid: pdt.lid } : {}));
    }
  }
  function showLibRowMenu(x, y, row) {
    if (!row) return;
    if (row.kind === 'pl') {
      var rp = plsGet(row.pid);
      showMenu(x, y, plMenuItems(rp) || [
        { label: '⋯  Abrir playlist', run: function () { openPlByPid(row.pid); } }
      ]);
      return;
    }
    if (row.kind === 'web') {
      var wt = weblib[row.wid] && weblib[row.wid].track;
      if (wt) showMenu(x, y, trackMenuItems(wt, {}));
      return;
    }
    showMenu(x, y, trackMenuItems({ kind: 'local', lid: row.lid }, { lid: row.lid }));
  }
  function libRowAt(e) {
    if (!libPanel) return null;
    var b = e.target && e.target.closest ? e.target.closest('.lrow') : null;
    if (!b || !libPanel.contains(b)) return null;
    var a = b.getAttribute('data-lib-a'), id = b.getAttribute('data-id');
    if (a === 'pl') return { kind: 'pl', pid: id };
    if (a === 'play') return { kind: 'tr', lid: id };
    if (a === 'playweb') return { kind: 'web', wid: +id };
    return null;
  }
  function reactRowAtCard(card) {
    try {
      if (!card || !card.textContent) return null;
      var txt = card.textContent;
      var rows = window.tocLibRows || [];
      /* 1º: match exato por título — inclui Online (wid, lid null) e Offline (lid) */
      for (var i = 0; i < rows.length; i++) {
        var r = rows[i];
        if (r && r.title && txt.indexOf(r.title) !== -1) {
          if (r.lid) return { kind: 'tr', lid: r.lid, title: r.title };
          if (r.wid != null) return { kind: 'web', wid: r.wid, title: r.title };
        }
      }
      /* 2º: weblib direto (caso tocLibRows ainda não sincronizou) */
      try {
        for (var w = 0; w < weblib.length; w++) {
          var wt = (weblib[w] || {}).track;
          var wtitle = wt && wt.ref && wt.ref.title;
          if (wtitle && txt.indexOf(wtitle) !== -1) return { kind: 'web', wid: w, title: wtitle };
        }
      } catch (e2) {}
      /* 3º: lib direta por nome */
      try {
        for (var l = 0; l < lib.length; l++) {
          if (lib[l].name && txt.indexOf(lib[l].name) !== -1) return { kind: 'tr', lid: lib[l].lid, title: lib[l].name };
        }
      } catch (e3) {}
      var favs = window.tocFavRows || [];
      for (var j = 0; j < favs.length; j++) {
        if (favs[j].title && txt.indexOf(favs[j].title) !== -1) {
          if (favs[j].lid) return { kind: 'tr', lid: favs[j].lid };
          if (favs[j].wid != null) return { kind: 'web', wid: favs[j].wid };
        }
      }
    } catch (err) {}
    return null;
  }
  function isHeartBtnEl(b) {
    try {
      if (!b || !b.querySelector) return false;
      var svg = b.querySelector('svg');
      if (!svg) return false;
      var cls = svg.getAttribute('class') || '';
      return cls.indexOf('heart') !== -1;
    } catch (err) { return false; }
  }
  /* Botão "..." do React (MINHAS MÚSICAS, Favoritos, etc): é um <button> com svg Ve
     dentro de div.group.cursor-pointer com img. O coração também é button+svg mas filtra-se acima. */
  function isEllipsisBtn(el) {
    try {
      var b = el && el.closest ? el.closest('button') : null;
      if (!b) return false;
      var root0 = rootEl();
      if (!root0 || !root0.contains(b)) return false;
      if (b.getAttribute('data-a') || b.getAttribute('data-lib-a')) return false;
      if (b.closest && b.closest('#toc-libview, #toca-mybar, #toca-cmenu, #toc-lyr-sync')) return false;
      if (isHeartBtnEl(b)) return false;
      var card = b.closest ? b.closest('div[class*="cursor-pointer"]') : null;
      if (!card || !root0.contains(card)) return false;
      if (!card.contains(b)) return false;
      if (!card.querySelector || !card.querySelector('img')) return false;
      /* qualquer outro button+svg dentro da fila = "...". Também cobre "..." em texto. */
      if (b.querySelector('svg')) return true;
      var t = ((b.textContent || '').trim());
      if (t === '...' || t === '···' || t.indexOf('···') !== -1) return true;
      /* último botão da fila sem svg? Assume "..." para não ficar sem menu */
      return true;
    } catch (err) { return false; }
  }
  function resolveRowTrack(row) {
    try {
      if (!row) return null;
      if (row.kind === 'tr') return { kind: 'local', lid: row.lid };
      var w = weblib[row.wid];
      if (w && w.track) return w.track;
      /* fallback: reconstrói pelo título para o menu nunca vir vazio */
      if (row.title) return { kind: 'web', ref: { title: row.title, uploader: '', thumbnail: '', url: '', original_url: '', source: 'youtube', duration: 0 } };
    } catch (e) {}
    return null;
  }
  document.addEventListener('click', function (e) {
    try {
      if (autoClick) return;
      if (!isEllipsisBtn(e.target)) return;
      e.preventDefault();
      if (typeof e.stopPropagation === 'function') e.stopPropagation();
      if (typeof e.stopImmediatePropagation === 'function') e.stopImmediatePropagation();
      var b = e.target.closest('button');
      var card = b.closest('div[class*="cursor-pointer"]');
      var row = reactRowAtCard(card);
      if (!row) { toast('Faixa não encontrada — recarrega (Ctrl+F5)'); return; }
      var t = resolveRowTrack(row);
      if (!t) { toast('Faixa indisponível'); return; }
      var items = trackMenuItems(t, row.kind === 'tr' ? { lid: row.lid } : {});
      var r = b.getBoundingClientRect();
      setTimeout(function () { showMenu(r.left, r.bottom + 4, items); }, 0);
    } catch (err) {}
  }, true);
  /* LIKE = Favoritos em tempo real. O bridge espelha JÁ para lib/weblib+tocFavRows
     E deixa o React tratar também (sem stop): ele acende o coração na hora via o
     próprio estado e grava toc.favs (a vigia de 1s converge o resto). O C do React
     já faz stopPropagation, por isso a fila nunca toca por engano. */
  document.addEventListener('click', function (e) {
    try {
      if (autoClick) return;
      var b = e.target && e.target.closest ? e.target.closest('button') : null;
      if (!b || !isHeartBtnEl(b)) return;
      if (b.getAttribute('data-a') || b.getAttribute('data-lib-a')) return;
      if (b.closest('#toc-libview, #toca-mybar, #toca-cmenu')) return;
      var root0 = rootEl();
      if (!root0 || !root0.contains(b)) return;
      var card = b.closest('div[class*="cursor-pointer"]');
      if (!card) return;
      var row = reactRowAtCard(card);
      if (!row) return;
      if (row.kind === 'tr') {
        var set = libFavSet();
        if (set.has(row.lid)) { set.delete(row.lid); toast('Removido dos favoritos • fica na Biblioteca'); }
        else { set.add(row.lid); toast('Adicionado aos favoritos'); }
        saveLibFavSet(set);
        setTocFav('L:' + row.lid, set.has(row.lid));
      } else {
        var wt = (weblib[row.wid] || {}).track;
        if (!wt) return;
        var ix = weblibHas(wt);
        if (ix < 0) ix = webAdd(wt, true);
        else { weblib[ix].fav = !(weblib[ix].fav === true); webSave(); }
        setTocFav('W:' + ix, !!(weblib[ix] && weblib[ix].fav === true));
        toast(weblib[ix] && weblib[ix].fav === true ? 'Adicionado aos favoritos' : 'Removido dos favoritos • fica na Biblioteca');
      }
      try { syncGlobals(); } catch (x) {}
      try { renderLibPanel(); } catch (y) {}
    } catch (err) {}
  }, true);
  document.addEventListener('contextmenu', function (e) {
    try {
      var lr = libRowAt(e);
      if (lr) {
        e.preventDefault();
        e.stopPropagation();
        showLibRowMenu(e.clientX, e.clientY, lr);
        return;
      }
      if (isEllipsisBtn(e.target)) {
        var eb = e.target.closest('button');
        var ecard = eb.closest('div[class*="cursor-pointer"]');
        var erow = reactRowAtCard(ecard);
        if (erow) {
          e.preventDefault();
          e.stopPropagation();
          var et = resolveRowTrack(erow);
          if (et) showMenu(e.clientX, e.clientY, trackMenuItems(et, erow.kind === 'tr' ? { lid: erow.lid } : {}));
        }
        return;
      }
      var card = e.target && e.target.closest ? e.target.closest('div[class*="cursor-pointer"]') : null;
      if (!card || !card.querySelector || !card.querySelector('img')) return;
      var root0 = rootEl();
      if (!root0 || !root0.contains(card)) return;
      var rrow = reactRowAtCard(card);
      if (rrow) {
        e.preventDefault();
        e.stopPropagation();
        var rt = resolveRowTrack(rrow);
        if (rt) showMenu(e.clientX, e.clientY, trackMenuItems(rt, rrow.kind === 'tr' ? { lid: rrow.lid } : {}));
        return;
      }
    } catch (err) {}
  }, true);
  var lpTimer = null, lpX = 0, lpY = 0;
  document.addEventListener('touchstart', function (e) {
    try {
      killMenu();
      if (!e.touches || e.touches.length !== 1) return;
      var t0 = e.touches[0];
      lpX = t0.clientX; lpY = t0.clientY;
      var lr = libRowAt(e);
      if (lr) {
        clearTimeout(lpTimer);
        lpTimer = setTimeout(function () { showLibRowMenu(lpX, lpY, lr); }, 550);
        return;
      }
      var card = e.target && e.target.closest ? e.target.closest('div[class*="cursor-pointer"]') : null;
      if (!card || !card.querySelector('img')) return;
      var root0 = rootEl();
      if (!root0 || !root0.contains(card)) return;
      /* cartão real (Tocados/Para você) → menu real */
      var trow = reactRowAtCard(card);
      if (trow) {
        clearTimeout(lpTimer);
        lpTimer = setTimeout(function () {
          var tt = resolveRowTrack(trow);
          if (tt) showMenu(lpX, lpY, trackMenuItems(tt, trow.kind === 'tr' ? { lid: trow.lid } : {}));
        }, 550);
        return;
      }
    } catch (err) {}
  }, { capture: true, passive: true });
  ['touchend', 'touchmove', 'touchcancel'].forEach(function (ev) {
    document.addEventListener(ev, function () { clearTimeout(lpTimer); }, { capture: true, passive: true });
  });
  /* Favoritos em tempo real: o coração do React grava toc.favs sem avisar o bridge.
     Vigia a chave e espelha para lib/weblib + tocFavRows (o React re-renderiza ~120ms). */
  var _favRaw = null;
  function syncFavsLive() {
    try {
      var raw = null;
      try { raw = localStorage.getItem('toc.favs'); } catch (e) {}
      if (raw === _favRaw) return;
      _favRaw = raw;
      try { syncFavsFromReact(); } catch (e) {}
      try { syncGlobals(); } catch (e2) {}
      try { renderLibPanel(); } catch (e3) {}
    } catch (e) {}
  }
  try { _favRaw = localStorage.getItem('toc.favs'); } catch (e) {}
  setInterval(function () { try { syncFavsLive(); } catch (e) {} }, 1000);
  document.addEventListener('click', function () { killMenu(); setTimeout(function () { try { syncFavsLive(); } catch (e) {} }, 250); }, true);
  document.addEventListener('scroll', function () { killMenu(); }, { capture: true, passive: true });

  /* ---------- VER TUDO → vista Biblioteca ---------- */
  function hookVerTudo() {
    try {
      var btns = $all('button');
      for (var i = 0; i < btns.length; i++) {
        var b = btns[i];
        if (b.dataset.tocaVt) continue;
        if ((b.textContent || '').trim() !== 'VER TUDO') continue;
        b.dataset.tocaVt = '1';
        b.addEventListener('click', function (e) {
          e.preventDefault();
          e.stopPropagation();
          var root0 = rootEl();
          var nav = null;
          if (root0) {
            var all = root0.querySelectorAll('button');
            for (var k = 0; k < all.length; k++) {
              if ((all[k].textContent || '').trim() === 'Biblioteca') { nav = all[k]; break; }
            }
          }
          if (nav) nav.click();
          else openSheet('lib');
        }, true);
      }
    } catch (e) {}
  }

  /* ---------- aviso quando a biblioteca/offline está vazia ---------- */
  function emptyHints() {
    try {
      var root = rootEl();
      if (!root) return;
      var h1s = $all('h1', root);
      for (var i = 0; i < h1s.length; i++) {
        var h1 = h1s[i];
        var txt = (h1.textContent || '').trim();
        var isLib = txt === 'MINHAS MUSICAS', isOff = txt === 'Offline';
        if (!isLib && !isOff) continue;
        var key = isOff ? 'toc-hint-off' : 'toc-hint-lib';
        var ex = document.getElementById(key);
        /* Biblioteca conta local + web (tocLibRows); Offline só locais */
        var n = isLib ? (window.tocLibRows || []).length : (window.tocLibCount || 0);
        if (n > 0) {
          if (ex) ex.remove();
          if (isLib) {
            var sub = h1.nextElementSibling;
            if (sub && /músicas/.test(sub.textContent || '')) {
              sub.textContent = (n === 1 ? '1 música' : n + ' músicas') + ' • Biblioteca';
            }
          }
          continue;
        }
        if (ex) continue;
        if (!h1.parentElement) continue;
        var hint = document.createElement('div');
        hint.id = key;
        hint.style.cssText = 'margin-top:10px;font-size:13px;color:#8a8a8a;background:#111;border:1px solid #1f1f1f;border-radius:12px;padding:12px 14px;';
        hint.textContent = isOff
          ? 'Sem ficheiros offline — carrega IMPORTAR (⏎ na sidebar / botão ⇓).'
          : 'Biblioteca vazia — usa a lupa para procurar uma música; quando a tocares fica guardada aqui.';
        h1.parentElement.appendChild(hint);
      }
    } catch (e) {}
  }
  function delPlFlow(pid) {
    var p = plsGet(pid);
    if (!p) { toast('Playlist indisponível'); return; }
    confirmModal('Remover playlist?', '&ldquo;' + esc(p.name) + '&rdquo; sai da lista (as músicas ficam na Biblioteca).', 'Sim, remover', function (yes) {
      if (!yes) return;
      playlists = playlists.filter(function (x) { return x.pid !== pid; });
      plsSave();
      try { renderSheet(); } catch (e) {}
      try { syncGlobals(); } catch (e) {}
      toast('Playlist "' + p.name + '" removida');
    });
  }
  function renPlFlow(pid) {
    var p = plsGet(pid);
    if (!p) { toast('Playlist indisponível'); return; }
    openModal('Renomear playlist', 'Nome…', p.name, function (v) {
      if (!v) return;
      p.name = v;
      plsSave();
      try { renderSheet(); } catch (e) {}
      try { syncGlobals(); } catch (e) {}
    });
  }
  function plMenuItems(p) {
    if (!p) return [];
    return [
      { label: '▶  Tocar', run: function () { playPlByPid(p.pid); } },
      { label: '⇉  Adicionar à fila', run: function () { enqueuePlByPid(p.pid); } },
      { label: '⋯  Abrir playlist', run: function () { openPlByPid(p.pid); } },
      { label: '✎  Renomear', run: function () { renPlFlow(p.pid); } },
      { sep: true },
      { label: '×  Remover playlist', run: function () { delPlFlow(p.pid); } }
    ];
  }
  function resolvePlCard(card, grid) {
    if (!card) return null;
    var idx = grid ? Array.prototype.indexOf.call(grid.children, card) : -1;
    var p = idx >= 0 ? playlists[idx] : null;
    if (p) return p;
    var txt = norm(card.textContent || '');
    for (var i = 0; i < playlists.length; i++) {
      var pn = norm(playlists[i].name);
      if (pn && txt.indexOf(pn) !== -1) {
        var want = playlists[i].tracks.length + ' musicas';
        if (txt.indexOf(want) !== -1) return playlists[i];
        if (!p) p = playlists[i];
      }
    }
    return p || null;
  }
  function findPlGrid() {
    try {
      var plH1 = null;
      $all('h1').forEach(function (h) { if ((h.textContent || '').trim() === 'Playlists') plH1 = h; });
      if (!plH1) return null;
      var sib = plH1;
      while (sib && sib.parentElement) {
        sib = sib.parentElement;
        var g = sib.querySelector('div[class*="grid-cols-1"]');
        if (g && g.querySelector('div.cursor-pointer, div[class*="rounded-[22px]"]')) return g;
        if (g) return g;
      }
    } catch (e) {}
    return null;
  }
  function plCardFromEvent(e) {
    try {
      var t = e.target;
      if (!t || !t.closest) return null;
      var grid = findPlGrid();
      if (!grid) return null;
      var card = t.closest('div.cursor-pointer, div[class*="rounded-[22px]"]');
      if (card && grid.contains(card)) return { card: card, grid: grid };
      /* fallback: sobe até filho direto do grid */
      var n = t;
      while (n && n !== grid) {
        if (n.parentElement === grid) return { card: n, grid: grid };
        n = n.parentElement;
      }
    } catch (e2) {}
    return null;
  }
  function injectPlDelBtn(card) {
    try {
      if (!card || card.querySelector(':scope > button[data-pl-x]')) return;
      var xb = document.createElement('button');
      xb.setAttribute('data-pl-x', '1');
      xb.title = 'Remover playlist';
      xb.textContent = '×';
      xb.style.cssText = 'position:absolute;top:10px;right:10px;z-index:5;width:30px;height:30px;border-radius:999px;border:1px solid #333;background:rgba(10,10,10,.85);color:#ff6a33;font-size:18px;font-weight:700;line-height:1;cursor:pointer;opacity:0;pointer-events:none;transition:opacity .15s;box-shadow:0 4px 14px rgba(0,0,0,.5);';
      if (!card.style.position) card.style.position = 'relative';
      card.appendChild(xb);
      if (!card.dataset.plHover) {
        card.dataset.plHover = '1';
        card.addEventListener('mouseenter', function () { xb.style.opacity = '1'; xb.style.pointerEvents = 'auto'; });
        card.addEventListener('mouseleave', function () { xb.style.opacity = '0'; xb.style.pointerEvents = 'none'; });
      }
    } catch (e) {}
  }
  function hookPlaylistCards() {
    try {
      var grid = findPlGrid();
      if (!grid) return;
      var cards = Array.prototype.slice.call(grid.children);
      cards.forEach(injectPlDelBtn);
    } catch (e) {}
  }
  /* Delegação em document — sobrevive aos re-renders React (120ms) */
  document.addEventListener('click', function (e) {
    try {
      if (autoClick) return;
      var hit = plCardFromEvent(e);
      if (!hit) return;
      var t = e.target;
      if (t && t.closest && t.closest('[data-pl-x]')) {
        e.preventDefault(); e.stopPropagation();
        if (typeof e.stopImmediatePropagation === 'function') e.stopImmediatePropagation();
        var px = resolvePlCard(hit.card, hit.grid);
        if (px) delPlFlow(px.pid);
        return;
      }
      var p = resolvePlCard(hit.card, hit.grid);
      if (!p) return;
      var isPlay = false;
      if (t && t.closest) {
        var pb = t.closest('div.bg-white, button.bg-white');
        if (pb && hit.card.contains(pb)) isPlay = true;
        if (!isPlay) {
          var rf = t.closest('div.rounded-full');
          if (rf && hit.card.contains(rf) && /bg-white/.test(String(rf.className || ''))) isPlay = true;
        }
      }
      e.preventDefault(); e.stopPropagation();
      if (typeof e.stopImmediatePropagation === 'function') e.stopImmediatePropagation();
      if (isPlay) playPlByPid(p.pid);
      else openPlByPid(p.pid);
    } catch (err) {}
  }, true);
  document.addEventListener('contextmenu', function (e) {
    try {
      if (autoClick) return;
      var hit = plCardFromEvent(e);
      if (!hit) return;
      var p = resolvePlCard(hit.card, hit.grid);
      if (!p) return;
      e.preventDefault(); e.stopPropagation();
      if (typeof e.stopImmediatePropagation === 'function') e.stopImmediatePropagation();
      showMenu(e.clientX, e.clientY, plMenuItems(p));
    } catch (err) {}
  }, true);

  /* ---------- vista Biblioteca (mockup: contagens + abas + lista RECENTES/DURAÇÃO) ---------- */
  var libTab = 'todas';
  var libExpanded = false;
  var libOpenPl = null; /* pid da playlist expandida (mostra as músicas dentro) */
  var libPanel = null;
  var libReactSec = null;
  var LIB_PAGE = 8;
  var durCache = {};
  try { durCache = JSON.parse(localStorage.getItem('toc.durs') || '{}'); } catch (e) { durCache = {}; }
  function saveDurCache() { try { localStorage.setItem('toc.durs', JSON.stringify(durCache)); } catch (e) {} }
  function libFavSet() {
    try { return new Set(JSON.parse(localStorage.getItem('toc.libfavs') || '[]')); } catch (e) { return new Set(); }
  }
  function saveLibFavSet(set) {
    try { localStorage.setItem('toc.libfavs', JSON.stringify(Array.prototype.slice.call(set))); } catch (e) {}
  }
  /* badge fantasma: toc.favs só conta o que rende linha (L: com ficheiro, W: com fav).
     Corre a cada sync: o "1" sem música desaparece sozinho ao abrir o site. */
  function favReconcile() {
    try {
      var raw = localStorage.getItem('toc.favs');
      if (raw == null) return;
      var a = JSON.parse(raw);
      if (!Array.isArray(a) || !a.length) return;
      var keep = a.filter(function (x) {
        if (typeof x !== 'string' || !x) return false;
        if (x.indexOf('L:') === 0) {
          if (!libLoaded) return true;
          try { for (var i = 0; i < lib.length; i++) if (lib[i].lid === x.slice(2)) return true; } catch (e) {}
          return false;
        }
        if (x.indexOf('W:') === 0) {
          var wi = parseInt(x.slice(2), 10);
          try { return !!(weblib[wi] && weblib[wi].fav === true); } catch (e) { return false; }
        }
        return true;
      });
      if (keep.length !== a.length) localStorage.setItem('toc.favs', JSON.stringify(keep));
    } catch (e) {}
  }
  /* fonte de verdade do badge/lista React = toc.favs — TODOS os toggles do bridge escrevem aqui */
  function setTocFav(id, on) {
    try {
      var a = JSON.parse(localStorage.getItem('toc.favs') || '[]');
      if (!Array.isArray(a)) a = [];
      var ix = a.indexOf(id);
      if (on && ix < 0) a.push(id);
      if (!on && ix >= 0) a.splice(ix, 1);
      localStorage.setItem('toc.favs', JSON.stringify(a));
    } catch (e) {}
  }
  /* React grava likes em toc.favs (ids "L:lid" / "W:n").
     toc.favs é a fonte de verdade: add/remove espelha para libFavSet/weblib.
     NUNCA repõe ids que o utilizador tirou no coração. */
  function syncFavsFromReact() {
    try {
      var raw = localStorage.getItem('toc.favs');
      if (raw == null) return;
      var arr = JSON.parse(raw);
      if (!Array.isArray(arr)) arr = [];
      var inFav = {};
      var i, id;
      for (i = 0; i < arr.length; i++) {
        id = arr[i];
        if (typeof id === 'string') inFav[id] = 1;
      }
      var set = libFavSet();
      var changed = false;
      for (i = 0; i < arr.length; i++) {
        id = arr[i];
        if (typeof id === 'string' && id.indexOf('L:') === 0) {
          var lid = id.slice(2);
          if (lid && !set.has(lid) && (libURL[lid] || lib.some(function (f) { return f.lid === lid; }))) {
            set.add(lid); changed = true;
          }
        } else if (typeof id === 'string' && id.indexOf('W:') === 0) {
          var wi = parseInt(id.slice(2), 10);
          if (weblib[wi] && weblib[wi].fav !== true) { weblib[wi].fav = true; webSave(); }
        }
      }
      /* coração tirado no React → sai dos favoritos do bridge */
      var lids = Array.prototype.slice.call(set);
      for (i = 0; i < lids.length; i++) {
        if (!inFav['L:' + lids[i]]) { set.delete(lids[i]); changed = true; }
      }
      for (i = 0; i < weblib.length; i++) {
        if (weblib[i] && weblib[i].fav === true && !inFav['W:' + i]) {
          weblib[i].fav = false; webSave();
        }
      }
      try { favReconcile(); } catch (eR) {}
      if (changed) saveLibFavSet(set);
    } catch (e) {}
  }
  function probeDur(lid) {
    if (durCache[lid]) return;
    var url = libURL[lid];
    if (!url) return;
    try {
      var a = document.createElement('audio');
      a.preload = 'metadata';
      a.onloadedmetadata = function () {
        durCache[lid] = Math.floor(a.duration) || 0;
        saveDurCache();
        try { a.src = ''; } catch (e) {}
        if (libPanel && libPanel.style.display !== 'none') renderLibPanel();
      };
      a.src = url;
    } catch (e) {}
  }
  function escH(s) {
    return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
  function letterAvatar(title) {
    var ch = escH((title || '?').trim().charAt(0).toUpperCase() || '?');
    return '<div style="width:44px;height:44px;border-radius:8px;background:#1f1f1f;border:1px solid #262626;display:flex;align-items:center;justify-content:center;font-weight:800;font-size:16px;color:#ff5a1f;flex-shrink:0;">' + ch + '</div>';
  }
  function libPlaylistsRows() {
    var out = [];
    playlists.forEach(function (p, i) {
      out.push({ kind: 'pl', pid: p.pid, name: p.name, sub: 'por você • ' + p.tracks.length + ' músicas', count: p.tracks.length });
    });
    return out;
  }
  function libTrackRows(favs) {
    var rows = (window.tocLibRows || []).slice();
    var out = rows.map(function (r) {
      probeDur(r.lid);
      return {
        kind: 'tr', lid: r.lid, title: r.title, artist: r.artist || 'Ficheiro local',
        dur: durCache[r.lid] || 0, fav: favs.has(r.lid), cover: r.cover
      };
    });
    /* BIBLIOTECA ÚNICA: junta as da web (clicadas) sem duplicar por título */
    try {
      var seen = {};
      out.forEach(function (r) { seen[norm(r.title)] = 1; });
      for (var i = 0; i < weblib.length; i++) {
        var t = (weblib[i] || {}).track;
        if (!t || t.kind !== 'web' || !t.ref) continue;
        var nt = norm(t.ref.title);
        if (!nt || seen[nt]) continue;
        seen[nt] = 1;
        out.push({
          kind: 'web', wid: i, lid: '', title: t.ref.title || 'Web',
          artist: t.ref.uploader || '', dur: Number(t.ref.duration) || 0, fav: weblib[i].fav === true, cover: t.ref.thumbnail || ''
        });
      }
    } catch (e) {}
    return out;
  }
  function ensureLibStyle() {
    if (document.getElementById('toc-libview-css')) return;
    var st = document.createElement('style');
    st.id = 'toc-libview-css';
    st.textContent =
      '#toc-libview{font-family:Inter,system-ui,sans-serif;color:#fff;padding:6px 2px 48px;}' +
      '#toc-libview .lrow{display:flex;align-items:center;gap:14px;background:#161616;border:1px solid #222;border-radius:12px;padding:10px 14px;margin-top:8px;cursor:pointer;transition:border-color .15s,background .15s;}' +
      '#toc-libview .lrow:hover{border-color:#2d2d2d;background:#1a1a1a;}' +
      '#toc-libview .lcv{position:relative;width:44px;height:44px;flex-shrink:0;}' +
      '#toc-libview .lcv img{width:44px;height:44px;border-radius:8px;object-fit:cover;}' +
      '#toc-libview .lplay{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;background:rgba(0,0,0,.55);border-radius:8px;opacity:0;transition:opacity .15s;font-size:16px;color:#fff;}' +
      '#toc-libview .lrow:hover .lplay{opacity:1;}' +
      '#toc-libview .lfav{background:none;border:none;cursor:pointer;font-size:17px;line-height:1;padding:4px 6px;color:#666;}' +
      '#toc-libview .lfav.on{color:#ff5a1f;}' +
      '#toc-libview .ldur{font-size:12px;color:#666;font-family:monospace;width:44px;text-align:right;flex-shrink:0;}' +
      '#toc-libview .ltab{background:none;border:none;color:#888;font:700 13px Inter,system-ui,sans-serif;padding:10px 2px;margin-right:22px;cursor:pointer;border-bottom:2px solid transparent;}' +
      '#toc-libview .ltab.on{color:#fff;border-bottom-color:#ff5a1f;}' +
      '#toc-libview .lmore{display:block;margin:18px auto 0;background:transparent;border:1px solid #2a2a2a;color:#9a9a9a;border-radius:999px;padding:9px 22px;font:700 12px Inter,system-ui,sans-serif;cursor:pointer;}' +
      '#toc-libview .lmore:hover{border-color:#444;color:#fff;}' +
      '#toc-libview .lempty{color:#666;font-size:13px;padding:28px 4px;text-align:center;}' +
      '#toc-libview .lhead{display:flex;align-items:center;justify-content:space-between;margin-top:22px;padding:0 4px;font-size:11px;letter-spacing:.14em;font-weight:700;color:#666;}';
    document.head.appendChild(st);
  }
  var libSig = '';
  function renderLibPanel() {
    if (!libPanel) return;
    ensureLibStyle();
    var favs = libFavSet();
    var tracks = libTrackRows(favs);
    var pls = libPlaylistsRows();
    var nTr = tracks.length, nPl = pls.length, nOff = lib.length;
    var list = [];
    if (libTab === 'todas') { list = pls.concat(tracks); }
    else if (libTab === 'playlists') { list = pls; }
    else if (libTab === 'favoritos') { list = tracks.filter(function (t) { return t.fav; }); }
    else if (libTab === 'offline') { list = tracks.filter(function (t) { return t.kind === 'tr'; }); }
    else { list = tracks; } /* musicas — local + web, sem duplicar */
    var sig = libTab + ';' + libExpanded + ';' + (libOpenPl || '') + ';' + nTr + ';' + nPl + ';' + nOff + ';' + list.map(function (it) {
      if (it.kind === 'pl') {
        var pp = plsGet(it.pid);
        var det = pp ? pp.tracks.map(function (t) { return trackKey(t) || norm(trackName(t)); }).join(',') : '';
        return 'p' + it.pid + ':' + it.count + ':' + (libOpenPl === it.pid ? 'o' + det : 'c');
      }
      if (it.kind === 'web') return 'w' + it.wid + ':' + it.title + ':' + (it.cover || '');
      return 't' + it.lid + ':' + it.dur + ':' + (it.fav ? 1 : 0) + ':' + it.title + ':' + (it.cover || '');
    }).join('|');
    if (sig === libSig) return;
    libSig = sig;
    var h = '';
    h += '<h1 style="font-size:34px;font-weight:900;letter-spacing:-0.03em;line-height:1;margin:4px 0 0;">Biblioteca</h1>';
    h += '<div style="font-size:13px;color:#6a6a6a;margin-top:8px;">' + nTr + ' músicas • ' + nPl + ' playlists • ' + nOff + ' offline</div>';
    h += '<div style="display:flex;align-items:center;margin-top:18px;border-bottom:1px solid #1c1c1c;">';
    [['todas', 'Todas'], ['musicas', 'Músicas'], ['playlists', 'Playlists'], ['offline', 'Offline'], ['favoritos', 'Favoritos']].forEach(function (t) {
      h += '<button class="ltab' + (libTab === t[0] ? ' on' : '') + '" data-lib-a="tab" data-id="' + t[0] + '">' + t[1] + '</button>';
    });
    h += '</div>';
    h += '<div class="lhead"><span>&#9776;&nbsp; RECENTES</span><span>&#9201;&nbsp; DURAÇÃO</span></div>';
    if (!list.length) {
      h += '<div class="lempty">' +
        (libTab === 'favoritos' ? 'Ainda sem favoritos — toca no coração de uma faixa.' :
          libTab === 'playlists' ? 'Sem playlists — cria uma no painel ♪.' :
            'Ainda vazia — busca em cima e clica numa música, ou abre ♪ e carrega IMPORTAR.') +
        '</div>';
    } else {
      var lim = libExpanded ? list.length : Math.min(LIB_PAGE, list.length);
      for (var i = 0; i < lim; i++) {
        var it = list[i];
        if (it.kind === 'pl') {
          var isOpen = libOpenPl === it.pid;
          var pobj = plsGet(it.pid);
          h += '<div class="lrow" data-lib-a="pl" data-id="' + it.pid + '" title="Ver músicas">' +
            letterAvatar(it.name) +
            '<div style="flex:1;min-width:0;"><div style="font-size:14px;font-weight:700;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">' + escH(it.name) + '</div>' +
            '<div style="font-size:12px;color:#6f6f6f;margin-top:2px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">' + escH(it.sub) + '</div></div>' +
            '<span style="font-size:14px;color:#888;flex-shrink:0;">' + (isOpen ? '&#9650;' : '&#9660;') + '</span></div>';
          if (isOpen) {
            if (pobj && pobj.tracks.length) {
              h += pobj.tracks.map(function (t, tix) {
                var tnm = trackName(t).split(' — ');
                var tt = tnm[0] || '?', ta = tnm.slice(1).join(' — ') || (t.kind === 'local' ? 'Ficheiro local' : 'WEB');
                var th = (t.ref && t.ref.thumbnail) || (t.kind === 'local' ? (function () { try { for (var li = 0; li < lib.length; li++) if (lib[li].lid === t.lid) return coverFor(t.lid, lib[li].name); } catch (e) {} return ''; })() : '');
                var av = (th && th !== 'toc_slogan_5.png')
                  ? '<img src="' + escH(th) + '" alt="" loading="lazy">'
                  : '<div style="width:34px;height:34px;border-radius:7px;background:#1f1f1f;border:1px solid #262626;display:flex;align-items:center;justify-content:center;font-weight:800;font-size:13px;color:#ff5a1f;flex-shrink:0;">' + (tix + 1) + '</div>';
                return '<div class="lrow" data-lib-a="plplay" data-id="' + it.pid + '" data-ix="' + tix + '" style="margin-left:26px;" title="Tocar">' +
                  '<div class="lcv" style="width:34px;height:34px;">' + av + '</div>' +
                  '<div style="flex:1;min-width:0;"><div style="font-size:13px;font-weight:700;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">' + escH(tt) + '</div>' +
                  '<div style="font-size:11px;color:#6f6f6f;margin-top:2px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">' + escH(ta) + '</div></div>' +
                  '<button data-lib-a="plrm" data-id="' + it.pid + '" data-ix="' + tix + '" title="Tirar da playlist" style="background:none;border:none;cursor:pointer;font-size:16px;line-height:1;padding:4px 6px;color:#666;">&times;</button></div>';
              }).join('');
            } else {
              h += '<div style="margin-left:26px;color:#555;font-size:12px;margin-top:8px;">Vazia — adiciona com + nas faixas.</div>';
            }
          }
        } else if (it.kind === 'web') {
          var cvw = it.cover && it.cover !== 'toc_slogan_5.png'
            ? '<img src="' + escH(it.cover) + '" alt="" loading="lazy">'
            : letterAvatar(it.title);
          h += '<div class="lrow" data-lib-a="playweb" data-id="' + it.wid + '">' +
            '<div class="lcv">' + cvw + '<span class="lplay">&#9654;</span></div>' +
            '<div style="flex:1;min-width:0;"><div style="font-size:14px;font-weight:700;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">' + escH(it.title) + '</div>' +
            '<div style="font-size:12px;color:#6f6f6f;margin-top:2px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">' + escH(it.artist) + ' • WEB</div></div>' +
            '<button class="lfav' + (it.fav ? ' on' : '') + '" data-lib-a="' + (it.fav ? 'unfavweb' : 'favweb') + '" data-id="' + it.wid + '" title="Favorito">' + (it.fav ? '&#9829;' : '&#9825;') + '</button>' +
            '<span class="ldur">&#8212;</span></div>';
        } else {
          var cv = it.cover && it.cover !== 'toc_slogan_5.png'
            ? '<img src="' + escH(it.cover) + '" alt="" loading="lazy">'
            : letterAvatar(it.title);
          h += '<div class="lrow" data-lib-a="play" data-id="' + escH(it.lid) + '">' +
            '<div class="lcv">' + cv + '<span class="lplay">&#9654;</span></div>' +
            '<div style="flex:1;min-width:0;"><div style="font-size:14px;font-weight:700;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">' + escH(it.title) + '</div>' +
            '<div style="font-size:12px;color:#6f6f6f;margin-top:2px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">' + escH(it.artist) + '</div></div>' +
            '<button class="lfav' + (it.fav ? ' on' : '') + '" data-lib-a="fav" data-id="' + escH(it.lid) + '" title="Favorito">' + (it.fav ? '&#9829;' : '&#9825;') + '</button>' +
            '<span class="ldur">' + (it.dur > 0 ? fmt(it.dur) : '&#8212;') + '</span></div>';
        }
      }
      if (!libExpanded && list.length > LIB_PAGE) {
        h += '<button class="lmore" data-lib-a="more">Mostrar mais ' + (list.length - LIB_PAGE) + ' &#8964;</button>';
      }
    }
    libPanel.innerHTML = h;
  }
  function ensureLibPanel(container) {
    ensureLibStyle();
    if (!libPanel) {
      libPanel = document.createElement('div');
      libPanel.id = 'toc-libview';
      libPanel.addEventListener('click', function (e) {
        try {
          var b = e.target.closest ? e.target.closest('[data-lib-a]') : null;
          if (!b || !libPanel.contains(b)) return;
          var a = b.getAttribute('data-lib-a'), id = b.getAttribute('data-id');
          if (a === 'fav') {
            e.preventDefault();
            e.stopPropagation();
            var set = libFavSet();
            if (set.has(id)) set.delete(id); else set.add(id);
            saveLibFavSet(set);
            setTocFav('L:' + id, set.has(id));
            renderLibPanel();
            return;
          }
          if (a === 'tab') { libTab = id; libExpanded = false; libOpenPl = null; renderLibPanel(); return; }
          if (a === 'more') { libExpanded = true; renderLibPanel(); return; }
          if (a === 'pl') { libOpenPl = (libOpenPl === id) ? null : id; renderLibPanel(); return; }
          if (a === 'plplay') {
            window.tocPlayPlIx(id, +(b.getAttribute('data-ix') || 0));
            return;
          }
          if (a === 'plrm') {
            e.preventDefault();
            e.stopPropagation();
            var prm = plsGet(id);
            if (prm) { prm.tracks.splice(+b.getAttribute('data-ix'), 1); plsSave(); try { syncGlobals(); } catch (x) {} renderLibPanel(); toast('Tirada da playlist'); }
            return;
          }
          if (a === 'play') { window.tocPlayLocal(id); return; }
          if (a === 'playweb') {
            e.preventDefault();
            window.tocPlayFav(+id);
            return;
          }
          if (a === 'favweb' || a === 'unfavweb') {
            e.preventDefault();
            e.stopPropagation();
            var w = weblib[+id];
            if (w && w.track) {
              w.fav = (a === 'favweb');
              webSave();
              setTocFav('W:' + (+id), w.fav === true);
              try { syncGlobals(); } catch (x) {}
              renderLibPanel();
              toast(w.fav ? 'Adicionado aos favoritos' : 'Removido dos favoritos • fica na Biblioteca');
            }
            return;
          }
        } catch (err) {}
      });
    }
    if (container && libPanel.parentElement !== container) container.appendChild(libPanel);
    libPanel.style.display = 'block';
  }
  function syncLibView() {
    try {
      /* NÃO esconder a secção React — ela renderiza tocLibRows (local + web).
         Overlay anterior deixava a Biblioteca a preto quando libPanel falhava. */
      if (libReactSec) { libReactSec.style.display = ''; libReactSec = null; }
      if (libPanel) libPanel.style.display = 'none';
      var root = rootEl();
      if (!root) return;
      var h1 = null;
      $all('h1', root).forEach(function (h) {
        if ((h.textContent || '').trim() === 'MINHAS MUSICAS') h1 = h;
      });
      if (h1 && h1.parentElement) h1.parentElement.style.display = '';
      var sec = h1;
      while (sec) { if (sec.style && sec.style.display === 'none') sec.style.display = ''; sec = sec.parentElement; }
    } catch (e) {}
  }

  /* ---------- vigia: hooks na UI React (leitura) ---------- */
  function runHooks() {
    try {
      hookImportButton();
      /* FAB importar: recriar se desapareceu + visibilidade por JS (mobile) */
      try { if (!document.getElementById('toc-import-fab')) ensureUI(); syncImportFab(); } catch (eF) {}
      hookSidebarNav();
      hookSearch();
      hookPlaylistCards();
      hookVerTudo();
      syncFavsFromReact();
      syncGlobals();
      try { bulkPaint(); } catch (eBulk) {}
      emptyHints();
      syncLibView();
      paintCovers();
      ensureCovers();
    } catch (e) {}
  }
  setInterval(runHooks, 800);

  /* ---------- F5: permanecer exatamente onde estava (vista + faixa + tempo + volume) ---------- */
  var _uiSaveLast = 0;
  function detectViewId() {
    try {
      var root = rootEl();
      if (!root) return '';
      /* a play view troca o rótulo "AGORA A TOCAR" pelo título da faixa
         (ensureNowPlayingTitle); a capa grande é o marcador que sobrevive. */
      if (root.querySelector('[data-toc-song="1"]') ||
          root.querySelector('div[class*="md:w-[420px]"]') ||
          root.querySelector('div[class*="w-[300px]"][class*="h-[300px]"]')) return 'nowplaying';
      if (root.textContent.indexOf('AGORA A TOCAR') !== -1) return 'nowplaying';
      var btns = root.querySelectorAll('button');
      for (var i = 0; i < btns.length; i++) {
        var cls = btns[i].className || '';
        if (cls.indexOf('bg-[#ff5a1f]') === -1) continue;
        var t = norm(btns[i].textContent || '');
        if (t.indexOf('inicio') !== -1) return 'inicio';
        if (t.indexOf('biblioteca') !== -1) return 'biblioteca';
        if (t.indexOf('favorito') !== -1) return 'favoritos';
        if (t.indexOf('offline') !== -1) return 'offline';
        if (t.indexOf('playlist') !== -1) return 'playlists';
      }
    } catch (e) {}
    return '';
  }
  function collectScrolls() {
    var out = [];
    try {
      var els = document.querySelectorAll('#root [class*="overflow-y-auto"]');
      for (var i = 0; i < els.length && i < 8; i++) out.push(Math.round(els[i].scrollTop || 0));
    } catch (e) {}
    return out;
  }
  function applyScrolls(arr) {
    try {
      if (!arr || !arr.length) return;
      var els = document.querySelectorAll('#root [class*="overflow-y-auto"]');
      for (var i = 0; i < arr.length && i < els.length; i++) {
        try { els[i].scrollTop = arr[i]; } catch (e) {}
      }
    } catch (e) {}
  }
  function saveUIState(force) {
    try {
      if (!force && Date.now() - _uiSaveLast < 2000) return;
      _uiSaveLast = Date.now();
      var q = (sheetQueue || []).slice(0, 200);
      if (!q.length && !_restored) return; /* restore ainda não correu: não apaga toc.uiState */
      var st = {
        v: 1, view: detectViewId(), q: q, qi: sheetQi, qn: sheetName || '',
        nq: (upNext || []).slice(0, 60),
        cur: nowCur() || 0, paused: nowPaused(),
        vol: (SND && typeof SND.volume === 'number') ? SND.volume : 0.8,
        shuf: !!shuffleOn, rep: repeatMode || 'off', scr: collectScrolls(), at: Date.now()
      };
      try { localStorage.setItem('toc.uiState', JSON.stringify(st)); }
      catch (e2) {
        /* quota: guarda só a faixa atual em vez da fila toda */
        try {
          var t0 = (sheetQueue.length && sheetQi >= 0 && sheetQi < sheetQueue.length) ? sheetQueue[sheetQi] : null;
          st.q = t0 ? [t0] : []; st.qi = 0;
          localStorage.setItem('toc.uiState', JSON.stringify(st));
        } catch (e3) {}
      }
    } catch (e) {}
  }
  function clickNavView(id) {
    try {
      if (!id || id === 'nowplaying') return false;
      var want = { inicio: 'inicio', biblioteca: 'biblioteca', favoritos: 'favoritos', offline: 'offline', playlists: 'playlists' }[id];
      if (!want) return false;
      var root = rootEl();
      if (!root) return false;
      var btns = root.querySelectorAll('button');
      for (var i = 0; i < btns.length; i++) {
        if (norm(btns[i].textContent || '') === want) {
          autoClick = true;
          try { btns[i].click(); } finally { autoClick = false; }
          return true;
        }
      }
    } catch (e) {}
    return false;
  }
  function seekWhenReady(seekTo) {
    var s = Math.max(0, seekTo || 0);
    function doSeek() {
      try {
        var d = SND.duration || 0;
        if (d > 0) SND.currentTime = Math.min(s, Math.max(0, d - 0.5));
        else if (s > 0) SND.currentTime = s;
      } catch (e) {}
      try { paintBar(); } catch (e2) {}
    }
    try {
      if (SND.readyState >= 1 && SND.src) doSeek();
      else SND.addEventListener('loadedmetadata', doSeek, { once: true });
    } catch (e) { setTimeout(doSeek, 800); }
  }
  var _restored = false, _restoreTries = 0;
  function restoreUIState() {
    if (_restored) return;
    try {
      var root = rootEl();
      if (!root || !root.hasChildNodes()) {
        if (++_restoreTries < 12) setTimeout(restoreUIState, 700);
        return;
      }
      var raw = null;
      try { raw = localStorage.getItem('toc.uiState'); } catch (e) {}
      if (!raw) { _restored = true; return; }
      var st = JSON.parse(raw);
      if (!st || !st.q || !st.q.length) {
        _restored = true;
        if (st && st.view && st.view !== 'nowplaying') setTimeout(function () { clickNavView(st.view); }, 300);
        return;
      }
      try { shuffleOn = !!st.shuf; } catch (e) {}
      try { if (st.rep && !(seqFixFirst && st.rep === 'one')) repeatMode = st.rep; } catch (e) {}
      try { if (typeof st.vol === 'number') SND.volume = Math.min(1, Math.max(0, st.vol)); } catch (e) {}
      try {
        var nqIn = Array.isArray(st.nq) ? st.nq : [];
        var nq = [];
        for (var ni = 0; ni < nqIn.length; ni++) {
          var nt = nqIn[ni];
          if (!nt) continue;
          if (nt.kind === 'local') {
            for (var nj = 0; nj < lib.length; nj++) if (lib[nj].lid === nt.lid) { nq.push({ kind: 'local', lid: nt.lid }); break; }
          } else if (nt.kind === 'web' && nt.ref && nt.ref.title) {
            nq.push({ kind: 'web', ref: { title: nt.ref.title, uploader: nt.ref.uploader || '', thumbnail: nt.ref.thumbnail || '', url: nt.ref.url || '', original_url: nt.ref.original_url || '', source: nt.ref.source || 'youtube', duration: nt.ref.duration || 0 } });
          }
        }
        upNext = nq;
      } catch (eN) {}
      /* valida: locais só entram se a lib (IndexedDB) já carregou; senão retry */
      var q = [], pendingLocal = false;
      for (var i = 0; i < st.q.length; i++) {
        var it = st.q[i];
        if (!it) continue;
        if (it.kind === 'local') {
          var ok = false;
          for (var j = 0; j < lib.length; j++) if (lib[j].lid === it.lid) { ok = true; break; }
          if (ok) q.push({ kind: 'local', lid: it.lid });
          else if (!lib.length) pendingLocal = true;
        } else if (it.kind === 'web' && it.ref && it.ref.title) {
          q.push({ kind: 'web', ref: { title: it.ref.title, uploader: it.ref.uploader || '', thumbnail: it.ref.thumbnail || '', url: it.ref.url || '', original_url: it.ref.original_url || '', source: it.ref.source || 'youtube', duration: it.ref.duration || 0 } });
        }
      }
      if (!q.length) {
        if (pendingLocal && ++_restoreTries < 12) { setTimeout(restoreUIState, 700); return; }
        _restored = true;
        if (st.view && st.view !== 'nowplaying') clickNavView(st.view);
        return;
      }
      _restored = true; /* a partir daqui o restore compromete-se (resolveStream usa este flag) */
      var nqi = Math.min(Math.max(0, st.qi | 0), q.length - 1);
      var t = q[nqi];
      mode = 'sheet';
      setQueue(q, nqi, st.qn || '', t);
      if (nativeAndroid) {
        /* Arranque da app no APK: a sessão nativa manda; se o serviço já não
           tiver nada, reenvia a fila em pausa na posição guardada. */
        var nMeta = nativeTrackMeta(t);
        var nDur = 0;
        try {
          if (t.kind === 'local') nDur = (typeof durCache !== 'undefined' && durCache[t.lid]) || 0;
          else if (t.ref) nDur = Number(t.ref.duration) || 0;
        } catch (eND) {}
        TOCForeground.setUserWantsPlay(false);
        playReq = false;
        try { ytStop(); } catch (eY0) {}
        setNow(nMeta.title || 'TOC', nMeta.artist || '', nMeta.cover || '', t.kind === 'local', nDur);
        try { document.title = now.title + ' — TOC'; } catch (eDT) {}
        var nCur = Math.max(0, Number(st.cur) || 0);
        assignSrc('', trackKey(t));
        nativePendingPos = -1;
        nativeAwaitKey = '';
        nativeState.position = nCur;
        nativeState.duration = nDur;
        window.__tocState.cur = nCur;
        window.__tocState.dur = nDur;
        window.__tocState.paused = true;
        try { renderSheet(); syncGlobals(); } catch (eRS) {}
        restoreNativeSession(t, st, trackKey(t));
        try { paintBar(); } catch (eNP) {}
        if (st.view && st.view !== 'nowplaying') {
          setTimeout(function () { clickNavView(st.view); }, 400);
          if (st.scr && st.scr.length) setTimeout(function () { applyScrolls(st.scr); }, 900);
        } else if (st.view === 'nowplaying') {
          setTimeout(function () { try { openNowPlayingView(); } catch (e) {} }, 600);
        } else if (st.scr && st.scr.length) {
          setTimeout(function () { applyScrolls(st.scr); }, 900);
        }
        if (st.view !== 'nowplaying') { try { saveUIState(true); } catch (eS0) {} }
        return;
      }
      /* no APK (Capacitor) o autoplay é permitido: retoma onde estava; no
         browser continua em pausa como sempre. O <audio> em pausa é retomado
         pelo bgKeepAlive (2s) depois do seekWhenReady colar na posição. */
      var resumeN = !!window.TOC_NATIVE && st.paused === false;
      TOCForeground.setUserWantsPlay(resumeN);
      if (t.kind === 'local') {
        var url = libURL[t.lid];
        if (!url) { if (st.view) clickNavView(st.view); return; }
        var nm = t.lid;
        for (var k = 0; k < lib.length; k++) if (lib[k].lid === t.lid) nm = lib[k].name;
        var pa = splitArtistTitle(nm);
        setNow(pa.title || nm, pa.artist || '', coverFor(t.lid, nm), true, (typeof durCache !== 'undefined' && durCache[t.lid]) || 0);
        assignSrc(url, trackKey(t));
        try { SND.pause(); } catch (e) {}
        seekWhenReady(st.cur);
        try { document.title = now.title + ' — TOC'; } catch (e2) {}
        try { renderSheet(); syncGlobals(); } catch (e3) {}
      } else {
        var ref = t.ref, wkey = trackKey(t), myGen = playGen;
        setNow(ref.title || 'Resultado', ref.uploader || '', ref.thumbnail || '', false, ref.duration || 0);
        try { document.title = now.title + ' — TOC'; } catch (e) {}
        function restoreCatalogTrack(hit) {
          if (!hit || myGen !== playGen || _restored !== true || trackKey(t) !== wantKey()) return;
          var src = String(hit.src || hit.url || '').trim();
          if (!src) return;
          ref.url = src;
          ref.original_url = src;
          ref.source = 'catalog';
          ref.uploader = hit.artist || hit.uploader || ref.uploader || '';
          ref.thumbnail = hit.cover || hit.thumbnail || catalogCoverFor(hit) || '';
          assignSrc(src, wkey);
          try { SND.pause(); } catch (e) {}
          seekWhenReady(st.cur);
        }
        var exact = catalogMatchUrl(ref.url || ref.original_url || '');
        var named = exact || catalogMatchTitle(ref);
        if (named) restoreCatalogTrack(named);
        else catalogLookup(ref.title, ref.uploader, restoreCatalogTrack);
        try { renderSheet(); syncGlobals(); } catch (e) {}
      }
      try { paintBar(); } catch (e) {}
      if (st.view && st.view !== 'nowplaying') {
        setTimeout(function () { clickNavView(st.view); }, 400);
        if (st.scr && st.scr.length) setTimeout(function () { applyScrolls(st.scr); }, 900);
      } else if (st.view === 'nowplaying') {
        setTimeout(function () { try { openNowPlayingView(); } catch (e) {} }, 600);
      } else if (st.scr && st.scr.length) {
        setTimeout(function () { applyScrolls(st.scr); }, 900);
      }
      /* grava já o estado "em pausa" para o próximo F5 não tentar autoplay.
         na play view não: a vista ainda vai mudar (openNowPlayingView) e
         gravar "inicio" por cima estragava o restauro. O save periódico trata. */
      if (st.view !== 'nowplaying') { try { saveUIState(true); } catch (eS) {} }
    } catch (e) { _restored = true; }
  }
  setInterval(function () { try { saveUIState(false); } catch (e) {} }, 2000);
  window.addEventListener('pagehide', function () { try { saveUIState(true); } catch (e) {} });
  window.addEventListener('beforeunload', function () { try { saveUIState(true); } catch (e) {} });
  /* watchdog de 2s: em 2º plano (ou ao voltar) com intenção de tocar, se o áudio
     parou por decisão do browser, retoma — a música nunca fica morta (como uma app). */
  function bgKeepAlive() {
    try {
      if (nativeAndroid) return;
      if (!playReq) return;
      if (ytOn) {
        if (playReq && ytPlayer && ytPlayer.playVideo) {
          var psY = -1;
          try { psY = ytPlayer.getPlayerState ? ytPlayer.getPlayerState() : -1; } catch (ePSY) {}
          if (psY !== 1 && psY !== 3) {
            ytBgTries = 0;
            try { ytPlayer.playVideo(); } catch (e) {}
          }
        }
        return;
      }
      if (SND.src && SND.paused && Date.now() - lastStopT > 1200) {
        setupIOSAudioSession();
        var p = SND.play();
        if (p && p.catch) p.catch(function () {});
      }
    } catch (e) {}
  }
  setInterval(bgKeepAlive, 2000);
  window.addEventListener('pageshow', function () {
    try { setupIOSAudioSession(); setTimeout(bgKeepAlive, 400); } catch (e) {}
  });
  /* ciclo de vida da página: NUNCA muda userWantsPlay; o shim de página impede
     que este evento chegue ao player, mas se chegar só garante o adaptador. */
  document.addEventListener('visibilitychange', function () {
    try {
      setupIOSAudioSession();
      TOCForeground.ensure();
      paintBar();
      if (ytOn) startYtClock();
      setTimeout(bgKeepAlive, 300);
    } catch (e) {}
  });

  /* ---------- arranque ---------- */
  /* WIPE TOTAL one-time (pedido): apaga IndexedDB + chaves e recarrega limpo.
     Corre ANTES de carregar qualquer coisa; com flag para não repetir. */
  (function bootWipe() {
    try {
      var done = null;
      try { done = localStorage.getItem('toc.wiped.v3'); } catch (e) {}
      if (done) return;
      try { localStorage.setItem('toc.wiped.v3', '1'); } catch (e) {}
      try {
        var ov = document.createElement('div');
        ov.style.cssText = 'position:fixed;inset:0;z-index:99999;background:#0a0a0a;color:#fff;display:flex;align-items:center;justify-content:center;font-family:Inter,system-ui,sans-serif;font-weight:800;font-size:16px;';
        ov.textContent = 'A carregar…';
        document.documentElement.appendChild(ov);
      } catch (e) {}
      ['toc.favs', 'toc.libfavs', 'toc.weblib.v1', 'toca.weblib.v1', 'toc.uiState', 'toc.recent', 'toc.hist', 'toca.playlists.v1', 'toc.covers', 'toc.durs', 'toca.weblib.migrated'].forEach(function (k) {
        try { localStorage.removeItem(k); } catch (e) {}
      });
      var reloaded = false;
      var go = function () { if (reloaded) return; reloaded = true; try { location.reload(); } catch (e) {} };
      try {
        var rq = indexedDB.deleteDatabase('toca');
        rq.onsuccess = go; rq.onerror = go; rq.onblocked = go;
      } catch (e) { go(); return; }
      setTimeout(go, 2500);
    } catch (e) {}
  })();
  plsLoad();
  webLoad();
  loadRecent();
  ensureUI();
  ensureBar();
  try { bulkWatch(); } catch (e) {}
  loadLib();
  loadCatalog();
  syncFavsFromReact();
  syncGlobals();
  runHooks();
  /* IndexedDB é async — volta a migrar L: quando os blobs já estão prontos */
  setTimeout(function () { try { syncFavsFromReact(); syncGlobals(); } catch (e) {} }, 600);
  setTimeout(function () { try { syncFavsFromReact(); syncGlobals(); } catch (e) {} }, 2000);
  /* F5: repõe vista + faixa + posição (loadLib também tenta ao acabar o IndexedDB) */
  setTimeout(function () { try { restoreUIState(); } catch (e) {} }, 1500);
  setTimeout(function () { try { restoreUIState(); } catch (e) {} }, 3500);
  paintBar();
  window.tocAPI = {
    getLib: function () { return lib.slice(); },
    getLibURL: function (lid) { return libURL[lid] || ''; },
    addTrack: function (item) {
      return idbPut({ lid: item.lid, name: item.name, type: item.type || 'audio/mpeg', blob: item.blob }).then(function (ok) {
        if (!ok) return false;
        lib.push({ lid: item.lid, name: item.name, type: item.type });
        libURL[item.lid] = URL.createObjectURL(item.blob);
        try { coverBlobs[item.lid] = item.blob; } catch (e) {}
        renderSheet();
        try { ensureCovers(); } catch (e) {}
        return true;
      });
    },
    removeTrack: function (lid) {
      return idbDel(lid).then(function () {
        if (nativeAndroid) {
          try { var p = nativePlugin(); if (p && p.deleteLocal) p.deleteLocal({ lid: lid }).catch(function () {}); delete nativeLocalUris[lid]; } catch (eNL) {}
        }
        lib = lib.filter(function (f) { return f.lid !== lid; });
        try { URL.revokeObjectURL(libURL[lid]); } catch (x) {}
        delete libURL[lid];
        try { if (coverURL[lid]) URL.revokeObjectURL(coverURL[lid]); } catch (x) {}
        try { delete coverURL[lid]; delete coverBlobs[lid]; } catch (x) {}
        playlists.forEach(function (p) { p.tracks = p.tracks.filter(function (t) { return !(t.kind === 'local' && t.lid === lid); }); });
        plsSave();
        renderSheet();
        return true;
      });
    },
    importFile: function (file) {
      return new Promise(function (resolve) {
        var lid = uid();
        var name = file.name.replace(/\.[^.]+$/, '');
        var type = file.type || 'audio/mpeg';
        idbPut({ lid: lid, name: name, type: type, blob: file }).then(function (ok) {
          if (!ok) { resolve(null); return; }
          lib.push({ lid: lid, name: name, type: type });
          libURL[lid] = URL.createObjectURL(file);
          try { coverBlobs[lid] = file; } catch (e) {}
          renderSheet();
          try { ensureCovers(); } catch (e) {}
          resolve({ lid: lid, name: name });
        }).catch(function () { resolve(null); });
      });
    }
  };
  window.__tocQueueInfo = function () {
    return {
      q: sheetQueue.map(trackKey), qi: sheetQi, qn: sheetName,
      up: upNext.map(trackKey), active: activeQueued ? trackKey(activeQueued) : '',
      rep: repeatMode, view: detectViewId()
    };
  };
  try {
    if (!nativeAndroid && 'mediaSession' in navigator) {
      navigator.mediaSession.setActionHandler('play', function () { TOCForeground.setUserWantsPlay(true); setupIOSAudioSession(); try { if (ytOn) { ytPaused = false; ytPlayer.playVideo(); } else SND.play().catch(function () {}); } catch (e) {} paintBar(); });
      navigator.mediaSession.setActionHandler('pause', function () { TOCForeground.setUserWantsPlay(false); try { if (ytOn) { ytPaused = true; ytPlayer.pauseVideo(); } else SND.pause(); } catch (e) {} paintBar(); });
      navigator.mediaSession.setActionHandler('previoustrack', function () { engPrev(); });
      navigator.mediaSession.setActionHandler('nexttrack', function () { engNext(); });
      try {
        navigator.mediaSession.setActionHandler('seekto', function (d) {
          try {
            if (!d || typeof d.seekTime !== 'number') return;
            if (ytOn) ytSeek(d.seekTime);
            else if (SND.duration) SND.currentTime = Math.min(SND.duration - 1, Math.max(0, d.seekTime));
            paintBar();
          } catch (e) {}
        });
      } catch (e) {}
    }
  } catch (e) {}

  /* botões nativos (notificação / fones / lockscreen) → mesmo caminho
     dos handlers da media session; o plugin TocMedia chama isto via JS.
     state() é a sonda do watchdog nativo (Handler no serviço a cada 3s). */
  window.__tocMedia = {
    play: function () {
      TOCForeground.setUserWantsPlay(true);
      setupIOSAudioSession();
      try { if (ytOn) { ytPaused = false; ytPlayer.playVideo(); } else SND.play().catch(function () {}); } catch (e) {}
      paintBar();
    },
    pause: function () {
      TOCForeground.setUserWantsPlay(false);
      try { if (ytOn) { ytPaused = true; ytPlayer.pauseVideo(); } else SND.pause(); } catch (e) {}
      paintBar();
    },
    next: function () { engNext(); },
    prev: function () { engPrev(); },
    state: function () {
      return {
        paused: !!nowPaused(),
        userWantsPlay: TOCForeground.getUserWantsPlay(),
        platform: TOCForeground.platform
      };
    }
  };
})();
