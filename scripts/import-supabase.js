#!/usr/bin/env node
/* TOC — importa catalog/catalog.json + MP3 para o Supabase (Storage + tabela tracks).
   Uso: node scripts/import-supabase.js [--skip-upload] [--skip-existing] [--dry-run] [--only=c_001]
*/
const fs = require('fs');
const path = require('path');
const { loadEnv } = require('../env');

const ROOT = path.resolve(__dirname, '..');
loadEnv(path.join(ROOT, '.env'));
loadEnv(path.join(ROOT, '.env.local'));

const SUPABASE_URL = String(process.env.SUPABASE_URL || '').replace(/\/+$/, '');
const SERVICE_KEY = String(process.env.SUPABASE_SERVICE_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
const BUCKET = String(process.env.SUPABASE_BUCKET || 'toc-audio').trim();
const TOC_AUDIO_BASE = String(process.env.TOC_AUDIO_BASE || '').replace(/\/+$/, '');
const PUBLIC_BASE = TOC_AUDIO_BASE || (SUPABASE_URL ? SUPABASE_URL + '/storage/v1/object/public/' + encodeURIComponent(BUCKET) : '');
const CATALOG_FILE = path.join(ROOT, 'catalog', 'catalog.json');
const AUDIO_DIR = path.join(ROOT, 'catalog', 'audio');

const args = process.argv.slice(2);
const SKIP_UPLOAD = args.includes('--skip-upload') || args.includes('--no-upload');
const SKIP_EXISTING = args.includes('--skip-existing');
const DRY_RUN = args.includes('--dry-run');
const ONLY_ARG = args.find((a) => a.startsWith('--only='));
const ONLY = ONLY_ARG ? ONLY_ARG.slice('--only='.length).trim() : '';
const MAX_MB_ARG = args.find((a) => a.startsWith('--max-mb='));
const MAX_MB = MAX_MB_ARG ? Number(MAX_MB_ARG.slice('--max-mb='.length)) || 0 : 0;
const CONCURRENCY = Math.max(1, Math.min(Number(process.env.IMPORT_CONCURRENCY) || 2, 4));
const UPLOAD_TIMEOUT = 5 * 60 * 1000;

const MIME = {
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.ogg': 'audio/ogg',
  '.oga': 'audio/ogg',
  '.wav': 'audio/wav',
  '.flac': 'audio/flac',
};

function fail(msg) {
  console.error('[erro] ' + msg);
  process.exit(1);
}

if (!SUPABASE_URL) fail('SUPABASE_URL não definido (.env).');
if (!SERVICE_KEY) fail('SUPABASE_SERVICE_KEY não definido (.env). Só a service_role pode importar.');
if (!SKIP_UPLOAD && SERVICE_KEY === process.env.SUPABASE_ANON_KEY) fail('Usaste a anon key; o upload precisa da service_role.');

function apiHeaders(extra) {
  return Object.assign({
    apikey: SERVICE_KEY,
    Authorization: 'Bearer ' + SERVICE_KEY,
  }, extra || {});
}

async function request(url, options, label) {
  let lastErr;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const r = await fetch(url, Object.assign({}, options, { signal: AbortSignal.timeout(UPLOAD_TIMEOUT) }));
      if (r.ok) return r;
      const body = (await r.text()).slice(0, 400);
      if ((r.status === 429 || r.status >= 500) && attempt < 3) {
        lastErr = new Error(label + ' HTTP ' + r.status + ': ' + body);
        await new Promise((res) => setTimeout(res, 1500 * attempt));
        continue;
      }
      throw new Error(label + ' HTTP ' + r.status + ': ' + body);
    } catch (e) {
      lastErr = e;
      if (attempt < 3) {
        await new Promise((res) => setTimeout(res, 1500 * attempt));
        continue;
      }
      throw e;
    }
  }
  throw lastErr;
}

async function ensureBucket() {
  if (DRY_RUN) return;
  const r = await fetch(SUPABASE_URL + '/storage/v1/bucket', {
    method: 'POST',
    headers: apiHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ id: BUCKET, name: BUCKET, public: true }),
    signal: AbortSignal.timeout(15000),
  });
  if (r.ok || r.status === 409) return;
  const body = (await r.text()).slice(0, 300);
  if (/already exists|duplicate/i.test(body)) return;
  throw new Error('criar bucket HTTP ' + r.status + ': ' + body);
}

function fileNameFromSrc(src) {
  const clean = String(src || '').split('?')[0].split('#')[0];
  return decodeURIComponent(path.basename(clean));
}

function fileSize(file) {
  return fs.statSync(file).size;
}

async function objectExists(filename) {
  if (!PUBLIC_BASE) return false;
  try {
    const r = await fetch(PUBLIC_BASE + '/' + encodeURIComponent(filename), { method: 'HEAD', signal: AbortSignal.timeout(15000) });
    return r.ok;
  } catch (e) {
    return false;
  }
}

async function uploadFile(file, filename) {
  const ext = path.extname(filename).toLowerCase();
  const buf = fs.readFileSync(file);
  await request(SUPABASE_URL + '/storage/v1/object/' + encodeURIComponent(BUCKET) + '/' + encodeURIComponent(filename), {
    method: 'POST',
    headers: apiHeaders({ 'Content-Type': MIME[ext] || 'application/octet-stream', 'x-upsert': 'true' }),
    body: buf,
  }, 'upload ' + filename);
}

async function insertRows(rows) {
  if (!rows.length || DRY_RUN) return;
  try {
    await request(SUPABASE_URL + '/rest/v1/tracks?on_conflict=id', {
      method: 'POST',
      headers: apiHeaders({ 'Content-Type': 'application/json', Prefer: 'resolution=merge-duplicates,return=minimal' }),
      body: JSON.stringify(rows),
    }, 'insert tracks');
    return;
  } catch (e) {
    console.warn('[aviso] lote falhou (' + e.message + '); a tentar uma a uma…');
  }
  for (const row of rows) {
    try {
      await request(SUPABASE_URL + '/rest/v1/tracks?on_conflict=id', {
        method: 'POST',
        headers: apiHeaders({ 'Content-Type': 'application/json', Prefer: 'resolution=merge-duplicates,return=minimal' }),
        body: JSON.stringify(row),
      }, 'insert ' + row.id);
    } catch (e) {
      console.error('[erro] ' + row.id + ': ' + e.message);
      failed++;
    }
  }
}

async function pool(items, worker, concurrency) {
  let next = 0;
  await Promise.all(Array.from({ length: concurrency }, async () => {
    for (;;) {
      const i = next++;
      if (i >= items.length) return;
      await worker(items[i], i);
    }
  }));
}

let failed = 0;

async function main() {
  if (!fs.existsSync(CATALOG_FILE)) fail('catalog.json não encontrado.');
  const catalog = JSON.parse(fs.readFileSync(CATALOG_FILE, 'utf8'));
  const tracks = (Array.isArray(catalog) ? catalog : []).filter((t) => t && t.id && t.src);
  if (ONLY) tracks.splice(0, tracks.length, ...tracks.filter((t) => String(t.id) === ONLY));
  if (!tracks.length) fail('Nenhuma faixa para importar.');

  console.log('[toc] Supabase: ' + SUPABASE_URL);
  console.log('[toc] bucket: ' + BUCKET + (SKIP_UPLOAD ? ' (upload ignorado)' : '') + (DRY_RUN ? ' [dry-run]' : ''));
  console.log('[toc] faixas: ' + tracks.length + ' | concorrência: ' + CONCURRENCY);

  const big = tracks.filter((t) => {
    if (/^https?:\/\//i.test(String(t.src || ''))) return false;
    try {
      const f = path.join(AUDIO_DIR, fileNameFromSrc(t.src));
      return fs.existsSync(f) && fileSize(f) > 50 * 1048576;
    } catch (e) { return false; }
  });
  if (big.length && !MAX_MB && !SKIP_UPLOAD) {
    console.warn('[aviso] ' + big.length + ' ficheiro(s) > 50 MB. O plano Free do Supabase limita uploads a 50 MB.');
    console.warn('[aviso] Usa --max-mb=50 para importar só os restantes, ou TOC_AUDIO_BASE (R2/GitHub Releases) para o áudio.');
  }

  if (!SKIP_UPLOAD && !DRY_RUN) await ensureBucket();

  const rows = [];
  let uploaded = 0;
  let skipped = 0;
  let tooBig = 0;
  let bytes = 0;

  await pool(tracks, async (t, i) => {
    const remoteSrc = /^https?:\/\//i.test(String(t.src || ''));
    const filename = remoteSrc ? String(t.src) : fileNameFromSrc(t.src);
    const file = path.join(AUDIO_DIR, filename);
    const label = '[' + (i + 1) + '/' + tracks.length + '] ' + t.id + ' ' + (remoteSrc ? 'URL remota' : filename);
    if (remoteSrc) {
      rows.push({
        id: String(t.id),
        title: t.title || 'Sem título',
        artist: t.artist || '',
        album: t.album || '',
        duration: Number(t.duration) || 0,
        cover: t.cover || '',
        audio_path: filename,
        tags: Array.isArray(t.tags) ? t.tags : [],
      });
      console.log(label + ' — mantido');
      return;
    }
    if (!fs.existsSync(file)) {
      console.error('[erro] MP3 em falta: ' + file);
      failed++;
      return;
    }
    const size = fileSize(file);
    if (MAX_MB && size > MAX_MB * 1048576) {
      tooBig++;
      console.warn(label + ' — ignorado (' + Math.round(size / 1048576 * 10) / 10 + ' MB > --max-mb=' + MAX_MB + ')');
      return;
    }
    try {
      if (!SKIP_UPLOAD) {
        if (SKIP_EXISTING && await objectExists(filename)) {
          skipped++;
          console.log(label + ' — já existe (' + Math.round(size / 1048576 * 10) / 10 + ' MB)');
        } else {
          const t0 = Date.now();
          await uploadFile(file, filename);
          uploaded++;
          bytes += size;
          console.log(label + ' — enviado (' + Math.round(size / 1048576 * 10) / 10 + ' MB, ' + Math.round((Date.now() - t0) / 1000) + 's)');
        }
      }
      rows.push({
        id: String(t.id),
        title: t.title || 'Sem título',
        artist: t.artist || '',
        album: t.album || '',
        duration: Number(t.duration) || 0,
        cover: t.cover || '',
        audio_path: filename,
        tags: Array.isArray(t.tags) ? t.tags : [],
      });
    } catch (e) {
      console.error('[erro] ' + label + ': ' + e.message);
      failed++;
    }
  }, CONCURRENCY);

  for (let i = 0; i < rows.length; i += 25) {
    await insertRows(rows.slice(i, i + 25));
  }

  console.log('[toc] concluído: ' + uploaded + ' enviados, ' + skipped + ' já existentes, ' +
    Math.round(bytes / 1048576 * 10) / 10 + ' MB, ' + rows.length + ' linhas na DB, ' +
    tooBig + ' ignorados por tamanho, ' + failed + ' falhas.');
  if (failed) process.exitCode = 1;
}

main().catch((e) => fail(e.message));
