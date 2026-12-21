/* TOC — leitura de metadados/capa e hash de ficheiros de áudio. */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const AUDIO_EXTS = new Set(['.mp3', '.m4a', '.aac', '.ogg', '.oga', '.opus', '.wav', '.flac']);
const COVER_NAMES = ['cover', 'folder', 'front', 'album', 'artwork', 'capa'];
const GENERIC_DIRS = /^(music|musicas|músicas|downloads|toca_downloads|audio|varios ficheiros|minhas pastas|novo|dist|public|catalog|albums?|álbuns?|cd\s*\d*|disk\s*\d*|unknown|sem artista|various artists|compilations?)$/i;
const PROMO_RE = /\s*[\[(]\s*(official\s*)?(music\s*)?(video|audio|lyrics?|visualizer|clipe|videoclipe|explicit|hd|hq|4k|remaster(ed)?)\s*[\])]/gi;
const URL_RE = /\b(?:https?:\/\/|www\.)\S+/gi;

let mmPromise = null;
function mm() {
  if (!mmPromise) mmPromise = import('music-metadata');
  return mmPromise;
}

function hashFile(file) {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash('sha1');
    const s = fs.createReadStream(file);
    s.on('data', (c) => h.update(c));
    s.on('error', reject);
    s.on('end', () => resolve(h.digest('hex')));
  });
}

function clean(s) {
  return String(s || '').replace(/\s+/g, ' ').trim();
}

const TAIL_PROMO = /(?:\s*[-–—|]\s*)?\s+(?:(?:official|oficial)\s*)?(?:music\s*)?(?:video|vídeo|audio|áudio|lyrics?|letra|lyric\s*video|visualizer|visualiser|clipe|videoclipe|explicit|hd|hq|4k)\s*$/gi;

function cleanTitle(s) {
  let t = clean(s);
  t = t.replace(URL_RE, ' ');
  t = t.replace(PROMO_RE, ' ');
  for (let i = 0; i < 4; i++) t = t.replace(TAIL_PROMO, ' ');
  t = t.replace(/\s+lyrics?\b/gi, ' ');
  t = t.replace(/\s*[|]\s*[^|]{0,60}(promove|és músico|es musico|samba sa muzik|facebook).*$/i, ' ');
  return clean(t);
}

/* "Glass Animals - Heat Waves" + artista "Glass Animals" -> "Heat Waves" */
function stripArtistPrefix(title, artist) {
  let t = clean(title);
  const a = clean(artist);
  if (!t || !a) return t;
  const esc = a.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp('^' + esc + '\\s*[-–—:|]\\s*', 'i');
  for (let i = 0; i < 3; i++) t = t.replace(re, '');
  return clean(t);
}

function fromFilename(file) {
  let base = path.basename(file, path.extname(file));
  base = base.replace(/^\s*\d{1,3}[\s._)-]+/, '').replace(/_/g, ' ').trim();
  const m = /^(.{1,80}?)\s+[-–—]\s+(.+)$/.exec(base);
  if (m) return { artist: clean(m[1]), title: cleanTitle(m[2]) };
  return { artist: '', title: cleanTitle(base) };
}

/* Artista/Álbum a partir de ...\Artista\Álbum\01 - Título.ext (ignora pastas genéricas). */
function fromPath(rel) {
  const parts = String(rel || '').split(/[\\/]+/).filter(Boolean);
  const dirs = parts.slice(0, -1).map((d) => clean(d)).filter((d) => d && !GENERIC_DIRS.test(d));
  let artist = '';
  let album = '';
  if (dirs.length >= 2) {
    album = dirs[dirs.length - 1];
    artist = dirs[dirs.length - 2];
  } else if (dirs.length === 1) {
    const d = dirs[0];
    const m = /^(.{1,80}?)\s+[-–—]\s+(.+)$/.exec(d);
    if (m) { artist = clean(m[1]); album = clean(m[2]); }
    else artist = d;
  }
  /* "Artista - Álbum" na pasta do artista */
  if (artist && !album) {
    const m = /^(.{1,80}?)\s+[-–—]\s+(.+)$/.exec(artist);
    if (m) { artist = clean(m[1]); album = clean(m[2]); }
  }
  return { artist: clean(artist), album: clean(album) };
}

function coverExt(format) {
  const f = String(format || '').toLowerCase();
  if (f.includes('png')) return '.png';
  if (f.includes('webp')) return '.webp';
  return '.jpg';
}

function writeCover(data, ext, id, coverDir) {
  if (!coverDir) return '';
  if (!fs.existsSync(coverDir)) fs.mkdirSync(coverDir, { recursive: true });
  const name = id + (ext || '.jpg');
  fs.writeFileSync(path.join(coverDir, name), Buffer.from(data));
  return '/catalog/covers/' + name;
}

function folderCover(file) {
  try {
    const dir = path.dirname(file);
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    for (const e of entries) {
      if (!e.isFile()) continue;
      const ext = path.extname(e.name).toLowerCase();
      if (!['.jpg', '.jpeg', '.png', '.webp'].includes(ext)) continue;
      if (COVER_NAMES.includes(path.basename(e.name, ext).toLowerCase())) return path.join(dir, e.name);
    }
  } catch (e) {}
  return '';
}

/* Devolve SÓ metadados dos tags; o fallback (nome/pasta) é decidido por quem chama. */
async function readMeta(file, opts) {
  const options = opts || {};
  let parsed = null;
  try {
    const meta = await mm();
    parsed = await meta.parseFile(file, { duration: true, skipCovers: false });
  } catch (e) {
    if (!options.quiet) console.warn('[meta] ' + path.basename(file) + ': ' + e.message);
  }
  const common = (parsed && parsed.common) || {};
  const format = (parsed && parsed.format) || {};
  const genre = Array.isArray(common.genre) ? common.genre.filter(Boolean) : (common.genre ? [common.genre] : []);

  let cover = '';
  const pic = (common.picture || [])[0];
  if (pic && pic.data) {
    cover = writeCover(pic.data, coverExt(pic.format), options.id, options.coverDir);
  } else if (options.coverDir && options.id) {
    const fc = folderCover(file);
    if (fc) {
      try { cover = writeCover(fs.readFileSync(fc), path.extname(fc).toLowerCase(), options.id, options.coverDir); } catch (e) {}
    }
  }

  return {
    title: cleanTitle(common.title),
    artist: clean(common.artist) || clean(common.albumartist),
    album: clean(common.album),
    duration: Math.round(Number(format.duration) || 0),
    cover,
    tags: genre,
  };
}

function mergeMeta(file, rel, meta) {
  const fb = fromFilename(file);
  const fp = fromPath(rel);
  const artist = clean(meta.artist) || fp.artist || fb.artist || '';
  let title = cleanTitle(meta.title) || fb.title || clean(path.basename(file));
  title = stripArtistPrefix(title, artist);
  return {
    title,
    artist,
    album: clean(meta.album) || fp.album || '',
    duration: Math.round(Number(meta.duration) || 0),
    cover: meta.cover || '',
    tags: meta.tags || [],
  };
}

module.exports = {
  AUDIO_EXTS, hashFile, readMeta, mergeMeta, fromFilename, fromPath,
  clean, cleanTitle, stripArtistPrefix,
};
