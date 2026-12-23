(() => {
  /* Instalação/atualização da TOC:
     - Browser (telemóvel): se a app nativa estiver instalada sugere abrir a app;
       se não estiver (ou foi desinstalada) pede a instalação do APK. No Android,
       uma cache antiga nunca substitui a deteção atual da app.
     - App nativa (Capacitor): compara a versão instalada com a última release
       publicada e pede atualização quando há uma versão nova.
     - Web: avisa sobre releases Android e sobre novas versões do service worker. */
  const INSTALLED_KEY = 'toc.app.installed.v3';
  const LEGACY_INSTALLED_KEYS = ['toc.app.installed.v2'];
  const INSTALLED_TTL_MS = 7 * 24 * 60 * 60 * 1000; /* cache de deteção: só fallback */
  const APK_URL = '/download/android';
  const ANDROID_PACKAGE = 'ao.toc.app';
  const ANDROID_OPEN_URL = 'intent://open/#Intent;scheme=toc;package=ao.toc.app;S.browser_fallback_url=' +
    encodeURIComponent(location.origin + APK_URL) + ';end';
  const API_BASE = String(window.TOC_API_BASE || '').replace(/\/+$/, '');
  const VERSION_URL = API_BASE + '/api/app-version';
  const RELEASES_API = 'https://api.github.com/repos/kaka8Rq5Lp/Toc/releases/latest';

  /* ---------- util: versões / rede ---------- */
  function toInt(v) {
    const n = parseInt(v, 10);
    return Number.isFinite(n) ? n : 0;
  }
  function semver(s) {
    return String(s || '').replace(/^v/i, '').split(/[.\-+_]/).map(toInt);
  }
  function cmpSemver(a, b) {
    const x = semver(a), y = semver(b);
    const n = Math.max(x.length, y.length);
    for (let i = 0; i < n; i++) {
      const d = (x[i] || 0) - (y[i] || 0);
      if (d) return d > 0 ? 1 : -1;
    }
    return 0;
  }
  function isNewerVersion(latest, own) {
    if (!latest || !own) return false;
    if (latest.code && own.code) return latest.code > own.code;
    return cmpSemver(latest.name, own.name) > 0;
  }
  function fetchJson(url, ms) {
    return new Promise((resolve, reject) => {
      let done = false;
      const timer = setTimeout(() => { if (!done) { done = true; reject(new Error('timeout')); } }, ms || 8000);
      try {
        fetch(url, { cache: 'no-store' }).then((r) => {
          if (!r.ok) throw new Error('HTTP ' + r.status);
          return r.json();
        }).then((d) => { if (!done) { done = true; clearTimeout(timer); resolve(d); } })
          .catch((e) => { if (!done) { done = true; clearTimeout(timer); reject(e); } });
      } catch (e) { if (!done) { done = true; clearTimeout(timer); reject(e); } }
    });
  }
  function normalizeVersion(d) {
    if (!d || typeof d !== 'object') return null;
    const code = toInt(d.versionCode);
    const name = String(d.versionName || '').replace(/^v/i, '').trim();
    const apkUrl = String(d.apkUrl || '').trim() || APK_URL;
    if (!code && !name) return null;
    return { code: code, name: name, apkUrl: apkUrl };
  }
  /* fallback (servidor ainda sem /api/app-version): API pública das releases */
  function fetchLatestFromReleasesApi() {
    return fetchJson(RELEASES_API, 9000).then((r) => {
      const assets = Array.isArray(r && r.assets) ? r.assets : [];
      const apk = assets.find((a) => a && /^Toc\.apk$/i.test(String(a.name || '')));
      const tag = String((r && r.tag_name) || '');
      const m = /^android-v(\d+)\.(\d+)\.(\d+)$/.exec(tag);
      if (!m) throw new Error('tag android inválida');
      return { code: 0, name: m[1] + '.' + m[2] + '.' + m[3], apkUrl: (apk && apk.browser_download_url) || APK_URL };
    });
  }
  function fetchLatestVersion() {
    return fetchJson(VERSION_URL, 8000).then(normalizeVersion)
      .then((v) => v || fetchLatestFromReleasesApi())
      .catch(() => fetchLatestFromReleasesApi());
  }

  /* ---------- banner de atualização (app nativa / web) ---------- */
  function showUpdateBanner(opts) {
    opts = opts || {};
    const id = String(opts.id || opts.name || 'update');
    try { if (sessionStorage.getItem('toc.update.dismissed') === id) return false; } catch (e) {}
    if (document.getElementById('toc-update-banner')) return false;
    const el = document.createElement('div');
    el.id = 'toc-update-banner';
    el.className = 'app-update-banner';
    el.setAttribute('role', 'dialog');
    el.setAttribute('aria-label', opts.title || 'Atualizar TOC');
    const icon = document.createElement('img');
    icon.src = 'icon-192.png';
    icon.alt = '';
    icon.className = 'app-update-banner-icon';
    const text = document.createElement('p');
    text.className = 'app-update-banner-text';
    text.textContent = opts.text || '';
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'app-update-banner-button';
    btn.textContent = opts.action || 'Atualizar';
    btn.addEventListener('click', () => {
      if (opts.onAction) opts.onAction(btn, text);
    });
    const close = document.createElement('button');
    close.type = 'button';
    close.className = 'app-update-banner-close';
    close.setAttribute('aria-label', 'Fechar');
    close.textContent = '×';
    close.addEventListener('click', () => {
      try { sessionStorage.setItem('toc.update.dismissed', id); } catch (e) {}
      el.remove();
      if (opts.onClose) opts.onClose();
    });
    el.append(icon, text);
    if (opts.action) el.append(btn);
    el.append(close);
    (function mount() {
      try {
        if (!document.body) { setTimeout(mount, 200); return; }
        document.body.append(el);
      } catch (e) { setTimeout(mount, 200); }
    })();
    return true;
  }

  function downloadApk(url, btn, text) {
    const link = document.createElement('a');
    link.href = url || APK_URL;
    link.download = 'Toc.apk';
    link.rel = 'noopener';
    document.body.append(link);
    link.click();
    link.remove();
    if (btn) {
      btn.textContent = 'A descarregar…';
      btn.disabled = true;
    }
    if (text) text.textContent = 'A descarregar a nova versão… abre a notificação de descarga e toca em Instalar.';
  }

  /* ---------- app nativa: verificar atualização da release ---------- */
  function initNativeUpdate() {
    function getOwnInfo() {
      return new Promise((resolve) => {
        let done = false;
        const fin = (x) => { if (!done) { done = true; resolve(x || null); } };
        setTimeout(() => fin(null), 2500);
        try {
          const App = window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.App;
          if (App && App.getInfo) { Promise.resolve(App.getInfo()).then(fin).catch(() => fin(null)); return; }
          fin(null);
        } catch (e) { fin(null); }
      });
    }
    let checking = false, lastCheck = 0;
    function check() {
      if (checking) return;
      const now = Date.now();
      if (lastCheck && now - lastCheck < 60 * 1000) return;
      checking = true;
      lastCheck = now;
      Promise.all([getOwnInfo(), fetchLatestVersion().catch(() => null)]).then(([info, latest]) => {
        checking = false;
        if (!info || !latest) return;
        const own = { code: toInt(info.build), name: String(info.version || '').replace(/^v/i, '') };
        if (!isNewerVersion(latest, own)) return;
        const versionTxt = latest.name ? (' (v' + latest.name + ')') : '';
        const ownTxt = own.name ? (' — tens a v' + own.name) : '';
        setTimeout(() => {
          showUpdateBanner({
            id: (latest.code ? latest.code + '|' : '') + (latest.name || ''),
            title: 'Atualizar TOC',
            text: 'Nova versão da TOC disponível' + versionTxt + ownTxt + '. Toca em Atualizar para instalar.',
            action: 'Atualizar',
            onAction: (btn, text) => downloadApk(latest.apkUrl, btn, text)
          });
        }, 1200);
      });
    }
    function start() { setTimeout(check, 1200); }
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true });
    else start();
    document.addEventListener('visibilitychange', () => { if (!document.hidden) check(); });
  }

  /* ---------- web/PWA: pedir atualização quando o SW novo assume controlo ---------- */
  function initWebUpdateWatcher() {
    try {
      if (!('serviceWorker' in navigator)) return;
      if (location.protocol.indexOf('http') !== 0) return;
      let hadController = !!navigator.serviceWorker.controller;
      navigator.serviceWorker.addEventListener('controllerchange', () => {
        if (!hadController) { hadController = true; return; } /* 1ª instalação: não é update */
        showUpdateBanner({
          id: 'web-' + Date.now(),
          title: 'Atualizar TOC',
          text: 'Nova versão do TOC disponível. Atualiza para continuares na versão mais recente.',
          action: 'Atualizar',
          onAction: () => { try { location.reload(); } catch (e) {} }
        });
      });
      let lastSwCheck = 0;
      function refreshSw() {
        const now = Date.now();
        if (now - lastSwCheck < 60 * 1000) return;
        lastSwCheck = now;
        try {
          navigator.serviceWorker.getRegistration().then((reg) => {
            if (reg && reg.update) reg.update().catch(() => {});
          }).catch(() => {});
        } catch (e) {}
      }
      document.addEventListener('visibilitychange', () => { if (!document.hidden) refreshSw(); });
      window.addEventListener('pageshow', refreshSw);
    } catch (e) {}
  }

  /* ================= APP NATIVA ================= */
  if (window.TOC_NATIVE) {
    initNativeUpdate();
    return;
  }

  initWebUpdateWatcher();

  /* ================= BROWSER / PWA ================= */
  function isStandaloneDisplay() {
    try {
      if (window.navigator.standalone === true) return true;
      return ['standalone', 'fullscreen', 'minimal-ui'].some((mode) =>
        window.matchMedia('(display-mode: ' + mode + ')').matches
      );
    } catch (e) {
      return false;
    }
  }

  function clearInstalled() {
    try {
      localStorage.removeItem(INSTALLED_KEY);
      LEGACY_INSTALLED_KEYS.forEach((k) => localStorage.removeItem(k));
    } catch (e) {}
  }

  function readInstalled() {
    try {
      LEGACY_INSTALLED_KEYS.forEach((k) => localStorage.removeItem(k));
      const raw = localStorage.getItem(INSTALLED_KEY);
      if (!raw) return null;
      let obj = null;
      try { obj = JSON.parse(raw); } catch (e) { obj = null; }
      if (!obj || (obj.kind !== 'native' && obj.kind !== 'pwa')) { clearInstalled(); return null; }
      if (!obj.at || Date.now() - obj.at > INSTALLED_TTL_MS) { clearInstalled(); return null; }
      return obj.kind;
    } catch (e) {
      return null;
    }
  }

  function markInstalled(kind) {
    try {
      localStorage.setItem(INSTALLED_KEY, JSON.stringify({ kind: kind === 'native' ? 'native' : 'pwa', at: Date.now() }));
    } catch (e) {}
  }

  /* PWA aberta em standalone: não mostra banner de instalação. */
  if (isStandaloneDisplay()) {
    markInstalled('pwa');
    return;
  }

  if (!window.matchMedia('(max-width: 720px)').matches) return;

  const isAndroid = /android/i.test(navigator.userAgent);
  const isIOS = /iphone|ipad|ipod/i.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const isSafari = /^((?!chrome|android|crios|fxios).)*safari/i.test(navigator.userAgent);

  let deferredPrompt = null;
  let banner = null;
  let manualTimer = null;
  let installedKind;
  let installedDetectionSource = 'none';
  let detectedOnce = false;
  let webReleaseNoticeActive = false;
  let webReleaseDownloadStarted = false;
  let initialDetectionPromise = null;

  const WEB_RELEASE_NOTICE_KEY = 'toc.web.release.notice.v1';

  function hide() {
    if (banner) { banner.remove(); banner = null; }
  }

  function show({ text, action, onAction, ariaLabel }) {
    hide();
    banner = document.createElement('div');
    banner.className = 'install-banner';
    banner.setAttribute('role', 'dialog');
    banner.setAttribute('aria-label', ariaLabel || 'Instalar TOC');
    const icon = document.createElement('img');
    icon.src = '/icon-192.png';
    icon.alt = '';
    icon.className = 'install-banner-icon';
    const copy = document.createElement('p');
    copy.className = 'install-banner-text';
    copy.textContent = text;
    banner.append(icon, copy);
    if (action && onAction) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'install-banner-button';
      btn.textContent = action;
      btn.addEventListener('click', () => onAction(btn, copy));
      banner.append(btn);
    }
    const close = document.createElement('button');
    close.type = 'button';
    close.className = 'install-banner-close';
    close.setAttribute('aria-label', 'Fechar');
    close.textContent = '×';
    close.addEventListener('click', hide);
    banner.append(close);
    document.body.append(banner);
  }

  function showInstalledSuggestion() {
    if (!installedKind) return;
    if (isAndroid && installedKind === 'native') {
      show({
        ariaLabel: 'Abrir app TOC',
        text: 'Já tens a TOC instalada — usa a app no teu telemóvel.',
        action: 'Abrir app',
        onAction: () => {
          try { window.location.href = ANDROID_OPEN_URL; } catch (e) {}
        }
      });
      return;
    }
    show({
      ariaLabel: 'Abrir app TOC',
      text: isIOS
        ? 'Já tens a TOC instalada — abre a app no ecrã principal.'
        : 'Já tens a TOC instalada — usa a app no teu telemóvel.'
    });
  }

  function showCurrentInstallState() {
    if (webReleaseNoticeActive) return;
    if (installedKind) { showInstalledSuggestion(); return; }
    if (isAndroid) { scheduleAfter(showAndroidApkInstall, 1800); return; }
    if (deferredPrompt) { showDeferredInstallPrompt(); return; }
    if (isIOS && isSafari) {
      scheduleAfter(() => showManualInstall('Instala o TOC: toca em Partilhar e em "Adicionar ao ecrã principal".'), 2500);
    } else {
      scheduleAfter(() => showManualInstall('Instala o TOC: abre o menu do browser e escolhe "Instalar app" ou "Adicionar ao ecrã principal".'), 3000);
    }
  }

  function showAndroidApkInstall() {
    if (installedKind) { showInstalledSuggestion(); return; }
    const confirmedNotInstalled = installedDetectionSource === 'api';
    show({
      ariaLabel: 'Instalar TOC',
      text: confirmedNotInstalled
        ? 'A app TOC não está instalada. Instala a versão mais recente no teu telemóvel.'
        : 'Abre a app TOC; se foi removida, instala a versão mais recente.',
      action: confirmedNotInstalled ? 'Instalar' : 'Abrir / instalar',
      onAction: (btn, copy) => {
        if (!confirmedNotInstalled) {
          try { window.location.href = ANDROID_OPEN_URL; } catch (e) {}
          return;
        }
        const link = document.createElement('a');
        link.href = APK_URL;
        link.download = 'Toc.apk';
        link.rel = 'noopener';
        document.body.append(link);
        link.click();
        link.remove();
        btn.textContent = 'A descarregar…';
        btn.disabled = true;
        copy.textContent = 'A descarregar o TOC… abre a notificação de descarga e toca em Instalar.';
      }
    });
  }

  function showDeferredInstallPrompt() {
    if (installedKind || isAndroid || !deferredPrompt) return;
    clearManualTimer();
    show({
      ariaLabel: 'Instalar TOC',
      text: 'Instala a app TOC no teu telemóvel',
      action: 'Instalar',
      onAction: async () => {
        const promptEvent = deferredPrompt;
        if (!promptEvent) return;
        deferredPrompt = null;
        try {
          promptEvent.prompt();
          await promptEvent.userChoice;
        } catch (e) {}
        if (!installedKind) hide();
      }
    });
  }

  function showManualInstall(text) {
    if (installedKind) { showInstalledSuggestion(); return; }
    if (deferredPrompt) { showDeferredInstallPrompt(); return; }
    show({ ariaLabel: 'Instalar TOC', text });
  }

  function clearManualTimer() {
    if (manualTimer) { clearTimeout(manualTimer); manualTimer = null; }
  }

  /* Deteção real: lista vazia = não instalada. No Android, se a API não consegue
     confirmar, não reutiliza a marca antiga: mostra a opção de instalar. */
  function detectInstalledKind() {
    return new Promise((resolve) => {
      let settled = false, timer = null;
      function fallbackKind() {
        /* No Android a cache não prova que o APK continua instalado: pode ter
           sido removido desde a última visita. Em caso de dúvida, pede instalação. */
        if (isAndroid) { clearInstalled(); return null; }
        return readInstalled();
      }
      function done(kind, source) {
        if (settled) return;
        settled = true;
        if (timer) { clearTimeout(timer); timer = null; }
        resolve({ kind: kind === 'native' || kind === 'pwa' ? kind : null, source: source || 'none' });
      }
      if (typeof navigator.getInstalledRelatedApps !== 'function') {
        done(fallbackKind(), 'fallback');
        return;
      }
      timer = setTimeout(() => done(fallbackKind(), 'timeout'), 2000);
      try {
        Promise.resolve(navigator.getInstalledRelatedApps()).then((apps) => {
          const list = Array.isArray(apps) ? apps : [];
          if (!list.length) {
            clearInstalled();
            done(null, 'api');
            return;
          }
          let kind = null;
          for (let i = 0; i < list.length; i++) {
            const app = list[i] || {};
            if (app.platform === 'play' || app.id === ANDROID_PACKAGE) { kind = 'native'; break; }
          }
          if (!kind) kind = 'pwa';
          markInstalled(kind);
          done(kind, 'api');
        }).catch(() => done(fallbackKind(), 'error'));
      } catch (e) {
        done(fallbackKind(), 'error');
      }
    });
  }

  const startedAt = Date.now();

  function scheduleAfter(fn, delay) {
    clearManualTimer();
    manualTimer = setTimeout(fn, Math.max(0, delay - (Date.now() - startedAt)));
  }

  function applyDetected(kind, source) {
    const previousKind = installedKind;
    if (kind === installedKind && source === installedDetectionSource) {
      if (webReleaseNoticeActive && webReleaseDownloadStarted && installedKind === 'native') {
        switchWebReleaseBannerToOpenApp();
      }
      return;
    }
    installedKind = kind || null;
    installedDetectionSource = source || 'none';
    clearManualTimer();
    hide();
    if (webReleaseNoticeActive && installedKind === 'native' && previousKind !== 'native') {
      switchWebReleaseBannerToOpenApp();
    }
    showCurrentInstallState();
  }

  function switchWebReleaseBannerToOpenApp() {
    const el = document.getElementById('toc-update-banner');
    if (!el) return;
    const copy = el.querySelector('.app-update-banner-text');
    if (copy) copy.textContent = 'A app TOC está instalada — usa a app no teu telemóvel.';
    const oldButton = el.querySelector('.app-update-banner-button');
    if (!oldButton) return;
    const button = oldButton.cloneNode(true);
    button.textContent = 'Abrir app';
    button.disabled = false;
    button.addEventListener('click', () => {
      try { window.location.href = ANDROID_OPEN_URL; } catch (e) {}
    });
    oldButton.replaceWith(button);
  }

  let detecting = false, lastDetectAt = 0;
  function refreshDetection() {
    if (detecting) return;
    if (!window.matchMedia('(max-width: 720px)').matches) return;
    detecting = true;
    const pending = initialDetectionPromise || detectInstalledKind();
    initialDetectionPromise = null;
    pending.then((r) => {
      detecting = false;
      lastDetectAt = Date.now();
      detectedOnce = true;
      applyDetected(r.kind, r.source);
    });
  }

  function initWebAndroidReleaseNotice() {
    if (!isAndroid) return;
    const detectionPromise = detectInstalledKind();
    initialDetectionPromise = detectionPromise;
    refreshDetection();
    Promise.all([fetchLatestVersion().catch(() => null), detectionPromise]).then(([latest, detection]) => {
      if (!latest) return;
      const releaseId = (latest.code ? latest.code + '|' : '') + (latest.name || '');
      if (!releaseId) return;
      try { if (localStorage.getItem(WEB_RELEASE_NOTICE_KEY) === releaseId) return; } catch (e) {}

      const hasNativeApp = detection && detection.kind === 'native';
      const hasWebApp = detection && detection.kind === 'pwa';
      const confirmedNotInstalled = detection && detection.source === 'api' && !detection.kind;
      const versionTxt = latest.name ? ' v' + latest.name : '';
      const text = hasNativeApp
        ? 'Foi publicada uma atualização da TOC' + versionTxt + '. Já tens a app instalada — descarrega e instala a atualização por cima.'
        : hasWebApp
          ? 'Foi publicada a versão Android' + versionTxt + '. Já tens a TOC instalada como app Web — abre-a no ecrã principal para a usar.'
          : confirmedNotInstalled
            ? 'Foi publicada uma atualização da TOC' + versionTxt + '. A app não está instalada — instala-a para usar a versão mais recente.'
            : 'Foi publicada uma atualização da TOC' + versionTxt + '. Abre a app; se foi removida, instala a versão mais recente.';
      webReleaseNoticeActive = true;
      hide();
      const shown = showUpdateBanner({
        id: 'web-android-' + releaseId,
        title: 'Atualização da TOC',
        text: text,
        action: hasNativeApp ? 'Atualizar app' : hasWebApp ? 'Recarregar site' : confirmedNotInstalled ? 'Instalar app' : 'Abrir / instalar',
        onAction: (btn, copy) => {
          if (hasWebApp) { try { location.reload(); } catch (e) {} return; }
          if (confirmedNotInstalled || hasNativeApp) {
            if (hasNativeApp) webReleaseDownloadStarted = true;
            downloadApk(latest.apkUrl, btn, copy);
            return;
          }
          try { window.location.href = ANDROID_OPEN_URL; } catch (e) {}
        },
        onClose: () => {
          webReleaseNoticeActive = false;
          showCurrentInstallState();
        }
      });
      if (shown) {
        try { localStorage.setItem(WEB_RELEASE_NOTICE_KEY, releaseId); } catch (e) {}
      } else {
        webReleaseNoticeActive = false;
      }
    }).catch(() => {}).finally(() => {
      if (!webReleaseNoticeActive) showCurrentInstallState();
    });
  }
  function revalidate() {
    if (detecting) return;
    if (Date.now() - lastDetectAt < 4000) return;
    refreshDetection();
  }

  if (isAndroid) initWebAndroidReleaseNotice();
  else refreshDetection();
  document.addEventListener('visibilitychange', () => { if (!document.hidden) revalidate(); });
  window.addEventListener('pageshow', revalidate);
  window.addEventListener('focus', revalidate);

  window.addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault();
    if (isAndroid) return;
    if (installedKind) { deferredPrompt = null; return; }
    deferredPrompt = event;
    if (!detectedOnce) return;
    clearManualTimer();
    showDeferredInstallPrompt();
  });

  window.addEventListener('appinstalled', () => {
    installedKind = 'pwa';
    markInstalled('pwa');
    deferredPrompt = null;
    clearManualTimer();
    showInstalledSuggestion();
  });
})();
