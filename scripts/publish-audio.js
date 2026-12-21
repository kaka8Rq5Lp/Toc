#!/usr/bin/env node
/* TOC — gera catalog.json a partir dos MP3, com metadados e URLs absolutas de um GitHub Release.
   Uso:
     node scripts/publish-audio.js --base=https://github.com/USER/REPO/releases/download/TAG
     node scripts/publish-audio.js --base=... --out=catalog/catalog.new.json --manifest=saida.json
*/
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { cleanTitle, stripArtistPrefix, fromFilename, clean } = require('./lib/audio-meta');

const ROOT = path.resolve(__dirname, '..');
const AUDIO_DIR = path.join(ROOT, 'catalog', 'audio');
const COVERS_DIR = path.join(ROOT, 'catalog', 'covers');
const args = process.argv.slice(2);
const arg = (name) => {
  const hit = args.find((a) => a.startsWith('--' + name + '='));
  return hit ? hit.slice(name.length + 3) : '';
};

const BASE = arg('base').replace(/\/+$/, '');
const OUT = path.resolve(ROOT, arg('out') || path.join('catalog', 'catalog.json'));
const MANIFEST = arg('manifest') ? path.resolve(ROOT, arg('manifest')) : '';
const COVERS_OUT = arg('covers-out') ? path.resolve(ROOT, arg('covers-out')) : '';

if (!BASE) {
  console.error('[erro] falta --base=https://github.com/.../releases/download/TAG');
  process.exit(1);
}

const GENERIC_TAGS = new Set(['music', 'unknown', 'outros', 'other', 'música']);

function hashFile(file) {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash('sha1');
    const s = fs.createReadStream(file);
    s.on('data', (c) => h.update(c));
    s.on('error', reject);
    s.on('end', () => resolve(h.digest('hex')));
  });
}

function idFromName(name) {
  const m = /^(c_\d+)_/.exec(name);
  if (m) return m[1];
  return 'c_' + name.replace(/\.[^.]+$/, '').replace(/[^a-z0-9]+/gi, '_').slice(0, 32);
}

function slugOf(name) {
  return name.replace(/^c_\d+_/, '').replace(/\.[^.]+$/, '');
}

/* Nomes tipo "allen-halloween-..." pertencem ao próprio artista. */
function fixArtist(entry, name) {
  const slug = slugOf(name);
  let artist = clean(entry.artist);
  let title = cleanTitle(entry.title) || fromFilename(name).title;
  if (/^allen-halloween[-_]/i.test(slug)) {
    artist = 'Allen Halloween';
  } else if (/^allen[-_]/i.test(slug)) {
    artist = 'Allen';
  }
  const m = /^(allen(?:\s+halloween)?)\s*[-–—:]\s*(.+)$/i.exec(title);
  if (m) {
    if (/^allen/i.test(artist) || !artist || /kappa|producer|remakes|channel|music/i.test(artist)) {
      artist = clean(m[1]);
    }
    title = cleanTitle(m[2]);
  }
  if (artist) title = stripArtistPrefix(title, artist);
  return { artist, title };
}

function coverExt(format) {
  const f = String(format || '').toLowerCase();
  if (f.includes('png')) return '.png';
  if (f.includes('webp')) return '.webp';
  return '.jpg';
}

async function main() {
  if (!fs.existsSync(AUDIO_DIR)) {
    console.error('[erro] pasta não encontrada: ' + AUDIO_DIR);
    process.exit(1);
  }
  const mm = await import('music-metadata');
  const names = fs.readdirSync(AUDIO_DIR).filter((n) => /\.(mp3|m4a|aac|ogg|oga|opus|wav|flac)$/i.test(n)).sort();
  if (!names.length) {
    console.error('[erro] nenhum áudio em ' + AUDIO_DIR);
    process.exit(1);
  }
  if (COVERS_OUT) fs.mkdirSync(COVERS_OUT, { recursive: true });

  const byHash = new Map();
  const assets = [];
  const catalog = [];
  let dupes = 0;
  let skipped = 0;

  for (const name of names) {
    const file = path.join(AUDIO_DIR, name);
    if (/-temp\.[a-z0-9]+$/i.test(name)) {
      skipped++;
      console.log('[skip] temp: ' + name);
      continue;
    }
    const hash = await hashFile(file);
    if (byHash.has(hash)) {
      dupes++;
      console.log('[dup] ' + name + ' == ' + byHash.get(hash));
      continue;
    }
    byHash.set(hash, name);

    let common = {};
    let format = {};
    try {
      const parsed = await mm.parseFile(file, { duration: true, skipCovers: false });
      common = parsed.common || {};
      format = parsed.format || {};
    } catch (e) {
      console.warn('[meta] ' + name + ': ' + e.message);
    }

    const fb = fromFilename(name);
    let title = cleanTitle(common.title) || fb.title || clean(name.replace(/\.[^.]+$/, ''));
    let artist = clean(common.artist) || clean(common.albumartist) || fb.artist || '';
    const fixed = fixArtist({ title, artist }, name);
    title = fixed.title || title;
    artist = fixed.artist;

    let cover = '';
    const pic = (common.picture || [])[0];
    if (pic && pic.data && COVERS_OUT) {
      const ext = coverExt(pic.format);
      const coverName = idFromName(name) + ext;
      fs.writeFileSync(path.join(COVERS_OUT, coverName), Buffer.from(pic.data));
      cover = BASE + '/' + encodeURIComponent(coverName);
      assets.push({ file: path.join(COVERS_OUT, coverName), name: coverName });
    }

    const tags = (Array.isArray(common.genre) ? common.genre : [])
      .map((t) => clean(t))
      .filter((t) => t && !GENERIC_TAGS.has(t.toLowerCase()));

    catalog.push({
      id: idFromName(name),
      title: title || 'Sem título',
      artist,
      album: clean(common.album) || '',
      duration: Math.round(Number(format.duration) || 0),
      src: BASE + '/' + encodeURIComponent(name),
      cover,
      tags,
    });
    assets.unshift({ file, name });
  }

  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, JSON.stringify(catalog, null, 2) + '\n');
  if (MANIFEST) fs.writeFileSync(MANIFEST, JSON.stringify(assets, null, 2) + '\n');

  const withDur = catalog.filter((c) => c.duration > 0).length;
  const withCover = catalog.filter((c) => c.cover).length;
  console.log('[toc] catálogo: ' + catalog.length + ' faixas (' + withDur + ' com duração, ' + withCover + ' com capa)');
  console.log('[toc] duplicados: ' + dupes + ' | ignorados: ' + skipped);
  console.log('[toc] escrito: ' + OUT + (MANIFEST ? ' | assets: ' + MANIFEST : ''));
}

main().catch((e) => { console.error('[erro] ' + e.message); process.exit(1); });
