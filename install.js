(() => {
  /* Igual à notificação de instalação da APlaca (VENDE/mobile/install.js):
     banner fixo no telemóvel com botão Instalar → APK Android oficial.
     Se a app já estiver instalada (nativa ou PWA), nunca pede para instalar
     outra vez: sugere antes abrir/usar a app instalada. */
  if (window.TOC_NATIVE) return;

  const INSTALLED_KEY = 'toc.app.installed.v2';
  const APK_URL = '/download/android';
  const ANDROID_PACKAGE = 'ao.toc.app';
  const ANDROID_OPEN_URL = 'intent://open/#Intent;scheme=toc;package=ao.toc.app;end';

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

  function readInstalled() {
    try {
      const v = localStorage.getItem(INSTALLED_KEY);
      return v === 'native' || v === 'pwa' ? v : null;
    } catch (e) {
      return null;
    }
  }

  function markInstalled(kind) {
    try {
      localStorage.setItem(INSTALLED_KEY, kind === 'native' ? 'native' : 'pwa');
    } catch (e) {}
  }

  /* Aberta como app instalada (PWA standalone): não mostra nada; guarda o
     estado para tentar sugerir a app quando o utilizador voltar ao browser. */
  if (isStandaloneDisplay()) {
    markInstalled('pwa');
    return;
  }

  const isMobile = window.matchMedia('(max-width: 720px)').matches;
  if (!isMobile) return;

  const isAndroid = /android/i.test(navigator.userAgent);
  const isIOS = /iphone|ipad|ipod/i.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const isSafari = /^((?!chrome|android|crios|fxios).)*safari/i.test(navigator.userAgent);

  let deferredPrompt = null;
  let banner = null;
  let manualTimer = null;
  let installedKind = null;
  let detectionDone = false;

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
        },
      });
      return;
    }
    show({
      ariaLabel: 'Abrir app TOC',
      text: isIOS
        ? 'Já tens a TOC instalada — abre a app no ecrã principal.'
        : 'Já tens a TOC instalada — usa a app no teu telemóvel.',
    });
  }

  function showAndroidApkInstall() {
    if (installedKind) { showInstalledSuggestion(); return; }
    show({
      ariaLabel: 'Instalar TOC',
      text: 'Instala a app TOC no teu telemóvel',
      action: 'Instalar',
      onAction: (btn, copy) => {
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
      },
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
        /* Se o appinstalled já disparou, não apagar a sugestão da app instalada. */
        if (!installedKind) hide();
      },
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

  function detectInstalledKind() {
    const stored = readInstalled();
    return new Promise((resolve) => {
      let settled = false;
      let timer = null;
      function finish(kind) {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        resolve(kind || null);
      }
      timer = setTimeout(() => finish(stored), 1500);
      try {
        if (typeof navigator.getInstalledRelatedApps !== 'function') {
          finish(stored);
          return;
        }
        Promise.resolve(navigator.getInstalledRelatedApps())
          .then((apps) => {
            let kind = null;
            if (Array.isArray(apps) && apps.length) {
              for (let i = 0; i < apps.length; i++) {
                const app = apps[i] || {};
                if (app.platform === 'play' || app.id === ANDROID_PACKAGE) {
                  kind = 'native';
                  break;
                }
              }
              if (!kind) kind = 'pwa';
            }
            if (kind) {
              markInstalled(kind);
              finish(kind);
            } else {
              finish(stored);
            }
          })
          .catch(() => finish(stored));
      } catch (e) {
        finish(stored);
      }
    });
  }

  const detected = detectInstalledKind();
  const startedAt = Date.now();

  function scheduleAfter(fn, delay) {
    clearManualTimer();
    manualTimer = setTimeout(fn, Math.max(0, delay - (Date.now() - startedAt)));
  }

  window.addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault();
    if (isAndroid) return;
    if (installedKind) { deferredPrompt = null; return; }
    deferredPrompt = event;
    if (!detectionDone) return;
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

  detected.then((kind) => {
    detectionDone = true;
    if (kind) installedKind = kind;
    if (installedKind) {
      deferredPrompt = null;
      clearManualTimer();
      showInstalledSuggestion();
      return;
    }
    if (isAndroid) {
      scheduleAfter(showAndroidApkInstall, 1800);
    } else if (deferredPrompt) {
      showDeferredInstallPrompt();
    } else if (isIOS && isSafari) {
      scheduleAfter(() => {
        showManualInstall('Instala o TOC: toca em Partilhar e em "Adicionar ao ecrã principal".');
      }, 2500);
    } else {
      scheduleAfter(() => {
        showManualInstall('Instala o TOC: abre o menu do browser e escolhe "Instalar app" ou "Adicionar ao ecrã principal".');
      }, 3000);
    }
  });
})();
