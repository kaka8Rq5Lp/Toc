#!/usr/bin/env node
/* TOC — publica a app via Cloudflare Tunnel (grátis, sem abrir portas).
   Uso:
     npm run db:tunnel              -> arranca servidor + túnel? (não; arranca só o túnel)
     node scripts/tunnel.js --download-only
   Pré-requisito: o servidor já a correr (npm start) noutro terminal.
*/
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const BIN = path.join(ROOT, 'bin');
const isWin = process.platform === 'win32';
const EXE = path.join(BIN, isWin ? 'cloudflared.exe' : 'cloudflared');
const PORT = Number(process.env.PORT) || 3001;
const URL_TCP = 'http://127.0.0.1:' + PORT;

function asset() {
  if (isWin) return 'cloudflared-windows-amd64.exe';
  if (process.platform === 'darwin') return 'cloudflared-darwin-amd64.tgz';
  return 'cloudflared-linux-amd64';
}

async function download() {
  if (fs.existsSync(EXE)) {
    console.log('[tunnel] cloudflared já existe: ' + EXE);
    return;
  }
  if (!fs.existsSync(BIN)) fs.mkdirSync(BIN, { recursive: true });
  const url = 'https://github.com/cloudflare/cloudflared/releases/latest/download/' + asset();
  console.log('[tunnel] a descarregar ' + url);
  const r = await fetch(url, { redirect: 'follow' });
  if (!r.ok) throw new Error('HTTP ' + r.status);
  const buf = Buffer.from(await r.arrayBuffer());
  fs.writeFileSync(EXE, buf);
  if (!isWin) fs.chmodSync(EXE, 0o755);
  console.log('[tunnel] guardado em ' + EXE + ' (' + Math.round(buf.length / 1048576) + ' MB)');
}

async function main() {
  const downloadOnly = process.argv.includes('--download-only');
  await download();
  if (downloadOnly) return;

  console.log('[tunnel] a expor ' + URL_TCP + ' ...');
  console.log('[tunnel] (o URL público aparece abaixo; Ctrl+C para fechar)');
  const child = spawn(EXE, ['tunnel', '--url', URL_TCP, '--no-autoupdate'], {
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  const scan = (chunk) => {
    const text = chunk.toString();
    process.stdout.write(text);
    const m = /https:\/\/(?!api\.)[a-z0-9-]+\.trycloudflare\.com/i.exec(text);
    if (m) console.log('\n[tunnel] PÚBLICO: ' + m[0] + '\n');
    if (/failed to request quick Tunnel/i.test(text)) {
      console.error('\n[tunnel] falhou (DNS/API Cloudflare). Tenta outra vez ou usa outro túnel.\n');
    }
  };
  child.stdout.on('data', scan);
  child.stderr.on('data', scan);
  child.on('exit', (code) => process.exit(code == null ? 0 : code));
  process.on('SIGINT', () => { try { child.kill(); } catch (e) {} process.exit(0); });
}

main().catch((e) => { console.error('[tunnel] erro: ' + e.message); process.exit(1); });
