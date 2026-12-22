#!/usr/bin/env node
/* Empacota o site TOC em www/ para a app nativa (Capacitor), igual à APlaca:
   o APK leva o site inteiro dentro e só a API/YouTube vão à rede. */
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const WWW = path.join(ROOT, 'www');

const FILES = [
  'index.html',
  'styles.css',
  'bundle.js',
  'links.js',
  'install.js',
  'player-bridge.js',
  'manifest.webmanifest',
  'icon-192.png',
  'icon-512.png',
  'icon-maskable-512.png',
  'apple-touch-icon.png',
  'apple-touch-icon-120x120.png',
  'apple-touch-icon-152x152.png',
  'apple-touch-icon-167x167.png',
  'toc_slogan_5.png'
];

fs.rmSync(WWW, { recursive: true, force: true });
fs.mkdirSync(WWW, { recursive: true });

for (const name of FILES) {
  const src = path.join(ROOT, name);
  if (!fs.existsSync(src)) {
    console.warn('build-www: em falta, ignorado: ' + name);
    continue;
  }
  fs.copyFileSync(src, path.join(WWW, name));
}

const catalog = path.join(ROOT, 'catalog', 'catalog.json');
if (fs.existsSync(catalog)) fs.copyFileSync(catalog, path.join(WWW, 'catalog.json'));

const splash = path.join(ROOT, 'splash');
if (fs.existsSync(splash)) fs.cpSync(splash, path.join(WWW, 'splash'), { recursive: true });

console.log('www pronto (' + fs.readdirSync(WWW).length + ' itens)');
