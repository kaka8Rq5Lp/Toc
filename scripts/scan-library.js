#!/usr/bin/env node
/* TOC — indexa pastas de música na base de dados SQLite local.
   Uso:
     node scripts/scan-library.js "D:\Musica" "C:\outra pasta"
     node scripts/scan-library.js --db=toc.db --dry-run "D:\Musica"
   Sem pastas: indexa catalog/audio.
*/
const fs = require('fs');
const path = require('path');
const { openDb } = require('../db');
const { AUDIO_EXTS, hashFile, readMeta, mergeMeta } = require('./lib/audio-meta');

const ROOT = path.resolve(__dirname, '..');
const args = process.argv.slice(2);
const DB_ARG = args.find((a) => a.startsWith('--db='));
const DB_FILE = path.resolve(ROOT, DB_ARG ? DB_ARG.slice('--db='.length) : (process.env.TOC_DB || 'toc.db'));
const DRY = args.includes('--dry-run');
const QUIET = args.includes('--quiet');
const REFRESH = args.includes('--refresh');
const COVERS = path.join(ROOT, 'catalog', 'covers');
const SKIP_DIRS = new Set(['node_modules', '.git', '$RECYCLE.BIN', 'System Volume Information']);

const dirs = args.filter((a) => !a.startsWith('--'));
if (!dirs.length) dirs.push(path.join(ROOT, 'catalog', 'audio'));

function walk(dir, base, out, seen) {
  let real;
  try { real = fs.realpathSync(dir); } catch (e) { return; }
  if (seen.has(real)) return;
  seen.add(real);
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return; }
  for (const e of entries) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (SKIP_DIRS.has(e.name)) continue;
      walk(full, base, out, seen);
    } else if (e.isFile() && AUDIO_EXTS.has(path.extname(e.name).toLowerCase())) {
      out.push({ file: full, rel: path.relative(base, full) });
    }
  }
}

function newId(hash, db) {
  const base = 'h_' + hash.slice(0, 12);
  let id = base;
  let n = 12;
  while (db.byId(id)) {
    n += 4;
    if (n > hash.length) { id = base + '_' + Date.now().toString(36); break; }
    id = 'h_' + hash.slice(0, n);
  }
  return id;
}

async function main() {
  const files = [];
  const seen = new Set();
  for (const d of dirs) {
    if (!fs.existsSync(d)) { console.warn('[ignorado] não existe: ' + d); continue; }
    const before = files.length;
    const base = path.resolve(d);
    walk(base, base, files, seen);
    console.log('[scan] ' + base + ' -> ' + (files.length - before) + ' ficheiros');
  }
  if (!files.length) { console.log('[toc] nenhum ficheiro de áudio encontrado.'); return; }

  const db = openDb(DB_FILE);
  console.log('[toc] DB: ' + DB_FILE);
  console.log('[toc] ficheiros: ' + files.length + (DRY ? ' [dry-run]' : ''));

  let inserted = 0, updated = 0, dupes = 0, errors = 0;
  let i = 0;
  for (const item of files) {
    i++;
    const file = item.file;
    try {
      const st = fs.statSync(file);
      const hash = await hashFile(file);
      const existing = db.byHash(hash);
      if (existing && existing.audio_path === file && !REFRESH) {
        dupes++;
        if (!QUIET && dupes <= 10) console.log('[dup] ' + file + ' == ' + existing.id);
        continue;
      }
      const id = existing ? existing.id : newId(hash, db);
      const raw = await readMeta(file, { id, coverDir: COVERS, quiet: true });
      const meta = mergeMeta(file, item.rel, raw);
      if (existing) {
        if (!REFRESH && existing.audio_path !== file) {
          dupes++;
          if (!QUIET && dupes <= 10) console.log('[dup] ' + file + ' == ' + existing.id);
          continue;
        }
        const row = {
          ...existing,
          ...meta,
          id: existing.id,
          title: meta.title || existing.title,
          artist: meta.artist || existing.artist,
          album: meta.album || existing.album,
          cover: meta.cover || existing.cover,
          duration: meta.duration || existing.duration,
          tags: (meta.tags && meta.tags.length) ? meta.tags : existing.tags,
          audio_path: existing.audio_path || file,
          hash,
          size: st.size,
          mtime: Math.round(st.mtimeMs),
        };
        if (!DRY) db.update(row);
        updated++;
        if (!QUIET && updated % 25 === 0) console.log('  ~ ' + updated + ' atualizados');
        continue;
      }
      const row = {
        id,
        ...meta,
        audio_path: file,
        hash,
        size: st.size,
        mtime: Math.round(st.mtimeMs),
      };
      if (!DRY) db.insert(row);
      inserted++;
      if (!QUIET || inserted % 25 === 0) {
        console.log('[' + i + '/' + files.length + '] + ' + (row.artist ? row.artist + ' - ' : '') + row.title);
      }
    } catch (e) {
      errors++;
      console.error('[erro] ' + file + ': ' + e.message);
    }
  }

  console.log('[toc] concluído: ' + inserted + ' novos, ' + updated + ' atualizados, ' + dupes + ' duplicados, ' +
    errors + ' erros. Total na DB: ' + db.count());
  db.close();
}

main().catch((e) => { console.error('[erro] ' + e.message); process.exit(1); });
