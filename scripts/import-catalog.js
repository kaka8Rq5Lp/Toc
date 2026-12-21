#!/usr/bin/env node
/* TOC — importa catalog/catalog.json para a base de dados SQLite local.
   Uso: node scripts/import-catalog.js [--db=toc.db] [--dry-run]
*/
const fs = require('fs');
const path = require('path');
const { openDb } = require('../db');
const { hashFile, readMeta, mergeMeta, cleanTitle, clean, stripArtistPrefix } = require('./lib/audio-meta');

const ROOT = path.resolve(__dirname, '..');
const args = process.argv.slice(2);
const DB_ARG = args.find((a) => a.startsWith('--db='));
const DB_FILE = path.resolve(ROOT, DB_ARG ? DB_ARG.slice('--db='.length) : (process.env.TOC_DB || 'toc.db'));
const DRY = args.includes('--dry-run');
const CATALOG = path.join(ROOT, 'catalog', 'catalog.json');
const COVERS = path.join(ROOT, 'catalog', 'covers');

function localPath(src) {
  const s = String(src || '').trim();
  if (!s || /^https?:\/\//i.test(s)) return '';
  const clean = decodeURIComponent(s.split('?')[0].split('#')[0]);
  return clean.startsWith('/') ? path.join(ROOT, clean.replace(/^\/+/, '')) : path.resolve(ROOT, clean);
}

async function main() {
  if (!fs.existsSync(CATALOG)) {
    console.error('[erro] catalog.json não encontrado: ' + CATALOG);
    process.exit(1);
  }
  const items = JSON.parse(fs.readFileSync(CATALOG, 'utf8'));
  if (!Array.isArray(items)) throw new Error('catalog.json inválido');

  const db = openDb(DB_FILE);
  console.log('[toc] DB: ' + DB_FILE);
  console.log('[toc] faixas no catalog.json: ' + items.length + (DRY ? ' [dry-run]' : ''));

  let inserted = 0, updated = 0, skipped = 0, missing = 0, dupes = 0;
  for (const it of items) {
    const file = localPath(it.src);
    if (!file) { skipped++; continue; }
    if (!fs.existsSync(file)) { missing++; console.warn('[falta] ' + file); continue; }
    const st = fs.statSync(file);
    const hash = await hashFile(file);
    const existing = db.byHash(hash);
    const rid = existing ? existing.id : String(it.id);
    const raw = await readMeta(file, { id: rid, coverDir: COVERS, quiet: true });
    const meta = mergeMeta(file, path.relative(ROOT, file), raw);
    const artist = clean(it.artist) || meta.artist || '';
    const title = stripArtistPrefix(cleanTitle(it.title) || meta.title || path.basename(file), artist);
    const row = {
      id: rid,
      title,
      artist,
      album: clean(it.album) || meta.album || '',
      duration: Number(it.duration) || meta.duration || 0,
      cover: it.cover || meta.cover || (existing && existing.cover) || '',
      audio_path: file,
      tags: Array.isArray(it.tags) ? it.tags : (meta.tags || []),
      hash,
      size: st.size,
      mtime: Math.round(st.mtimeMs),
    };
    if (existing) {
      if (existing.audio_path !== file || existing.hash !== hash) dupes++;
      if (!DRY) db.update({ ...existing, ...row, id: existing.id });
      updated++;
    } else {
      const idTaken = db.byId(row.id);
      if (idTaken) row.id = 'c_' + hash.slice(0, 12);
      if (!DRY) db.insert(row);
      inserted++;
    }
    if ((inserted + updated) % 25 === 0) console.log('  ... ' + (inserted + updated));
  }

  console.log('[toc] concluído: ' + inserted + ' novos, ' + updated + ' atualizados, ' +
    dupes + ' duplicados, ' + missing + ' em falta, ' + skipped + ' ignorados.');
  console.log('[toc] total na DB: ' + db.count());
  db.close();
}

main().catch((e) => { console.error('[erro] ' + e.message); process.exit(1); });
