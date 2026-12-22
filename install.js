(() => {
  /* Igual à notificação de instalação da APlaca (VENDE/mobile/install.js):
     banner fixo no telemóvel com botão Instalar → APK Android oficial.
     Não aparece na app nativa nem quando já está instalada em standalone. */
  if (window.TOC_NATIVE) return;
  const standalone = window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;
  if (standalone) return;
  const isMobile = window.matchMedia('(max-width: 720px)').matches;
  if (!isMobile) return;

  const APK_URL = '/download/android';
  const isAndroid = /android/i.test(navigator.userAgent);
  let deferredPrompt = null;
  let banner = null;
  let manualTimer = null;

  function hide() {
    if (banner) { banner.remove(); banner = null; }
  }

  function show({ text, action, onAction }) {
    if (banner) return;
    banner = document.createElement('div');
    banner.className = 'install-banner';
    banner.setAttribute('role', 'dialog');
    banner.setAttribute('aria-label', 'Instalar TOC');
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

  function showManualInstructions(text) {
    if (deferredPrompt) return;
    show({ text });
  }

  if (isAndroid) {
    // Android: oferece o APK nativo directamente em vez do prompt PWA.
    window.addEventListener('beforeinstallprompt', (event) => {
      event.preventDefault();
    });
    manualTimer = setTimeout(() => {
      show({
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
    }, 1800);
  } else {
    window.addEventListener('beforeinstallprompt', (event) => {
      event.preventDefault();
      deferredPrompt = event;
      if (manualTimer) { clearTimeout(manualTimer); manualTimer = null; }
      hide();
      show({
        text: 'Instala a app TOC no teu telemóvel',
        action: 'Instalar',
        onAction: async () => {
          if (!deferredPrompt) return;
          deferredPrompt.prompt();
          try { await deferredPrompt.userChoice; } catch {}
          deferredPrompt = null;
          hide();
        },
      });
    });

    const isIOS = /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    const isSafari = /^((?!chrome|android|crios|fxios).)*safari/i.test(navigator.userAgent);

    if (isIOS && isSafari) {
      manualTimer = setTimeout(() => {
        showManualInstructions('Instala o TOC: toca em Partilhar e em "Adicionar ao ecrã principal".');
      }, 2500);
    } else {
      manualTimer = setTimeout(() => {
        showManualInstructions('Instala o TOC: abre o menu do browser e escolhe "Instalar app" ou "Adicionar ao ecrã principal".');
      }, 3000);
    }
  }

  window.addEventListener('appinstalled', hide);
})();
