/* TOC — servidor + API do catálogo próprio. Zero deps. */
const http = require('http');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { execFile } = require('child_process');
const { loadEnv } = require('./env');

const ROOT = __dirname;
loadEnv(path.join(ROOT, '.env'));
const PORT = Number(process.env.PORT) || 3001;
const TOC_DB_FILE = path.resolve(ROOT, process.env.TOC_DB || 'toc.db');
const YTDLP = path.join(ROOT, 'bin', process.platform === 'win32' ? 'yt-dlp.exe' : 'yt-dlp');
const YOUTUBE_API_KEY = String(process.env.YOUTUBE_API_KEY || '').trim();

/* ---------- helpers API (cópia da estrutura toca_web) ---------- */
function secondsToTime(s) {
  s = parseInt(s || 0, 10) || 0;
  return s ? Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0') : '--:--';
}
function wantsGzip(req) {
  return !req || !req.headers || !req.headers.range ? /gzip/i.test(String((req && req.headers && req.headers['accept-encoding']) || '')) : false;
}
function sendRaw(res, code, buf, type, req, cache) {
  const useGzip = wantsGzip(req) && buf.length > 1024;
  const out = useGzip ? zlib.gzipSync(buf) : buf;
  const headers = {
    'Content-Type': type || 'text/plain; charset=utf-8',
    'Content-Length': out.length,
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'Permissions-Policy': 'media=(self)',
  };
  if (useGzip) headers['Content-Encoding'] = 'gzip';
  if (cache) headers['Cache-Control'] = cache;
  res.writeHead(code, headers);
  res.end(out);
}
function json(res, obj, status, req) {
  const body = Buffer.from(JSON.stringify(obj));
  const useGzip = wantsGzip(req) && body.length > 1024;
  const out = useGzip ? zlib.gzipSync(body) : body;
  const headers = { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': out.length, 'Access-Control-Allow-Origin': '*' };
  if (useGzip) headers['Content-Encoding'] = 'gzip';
  res.writeHead(status || 200, headers);
  res.end(out);
}
function ytDlpBin() { try { if (fs.existsSync(YTDLP)) return YTDLP; } catch (e) {} return 'yt-dlp'; }
/* datacenter (Render): web/tv default é bloqueado; android_vr costuma passar — 2 clientes, timeout curto p/ caber no proxy */
const YT_CLIENTS = ['android_vr', 'mweb'];
const YT_MS = 14000;
function ytClientArgs(client) {
  return ['--extractor-args', 'youtube:player_client=' + client];
}
function ytRun(args, timeoutMs) {
  return new Promise((resolve) => {
    execFile(ytDlpBin(), args, { timeout: timeoutMs || YT_MS, maxBuffer: 8 * 1024 * 1024, windowsHide: true }, (err, stdout) => {
      if (err) { console.error('[yt-dlp]', err.message); return resolve({ ok: false, lines: [] }); }
      resolve({ ok: true, lines: String(stdout || '').split('\n').map((l) => l.trim()).filter(Boolean) });
    });
  });
}
async function ytResolve(args, timeoutMs) {
  for (const c of YT_CLIENTS) {
    const r = await ytRun(ytClientArgs(c).concat(args), timeoutMs || YT_MS);
    if (r.ok && r.lines.length) return r.lines[0] || '';
  }
  return '';
}
/* ---------- Catálogo próprio (Supabase + fallback catalog.json) ---------- */
const CATALOG_FILE = path.join(ROOT, 'catalog', 'catalog.json');
const SUPABASE_URL = String(process.env.SUPABASE_URL || '').replace(/\/+$/, '');
const SUPABASE_ANON_KEY = String(process.env.SUPABASE_ANON_KEY || '').trim();
const SUPABASE_BUCKET = String(process.env.SUPABASE_BUCKET || 'toc-audio').trim();
const TOC_AUDIO_BASE = String(process.env.TOC_AUDIO_BASE || '').replace(/\/+$/, '');
const TOC_CATALOG_LIMIT = Math.max(1, Math.min(Number(process.env.TOC_CATALOG_LIMIT) || 500, 5000));
let TOC_CATALOG = [];
let TOC_CATALOG_SOURCE = 'json';
let catalogReady = Promise.resolve();
let TOC_DB = null;      /* SQLite local (toc.db) quando existe */
let TOC_USE_DB = false;

function audioBase() {
  if (TOC_AUDIO_BASE) return TOC_AUDIO_BASE;
  if (!SUPABASE_URL) return '';
  return SUPABASE_URL + '/storage/v1/object/public/' + encodeURIComponent(SUPABASE_BUCKET);
}
function audioUrl(p) {
  const s = String(p || '').trim();
  if (!s) return '';
  if (/^https?:\/\//i.test(s)) return s;
  const base = audioBase();
  if (!base) return s;
  return base + '/' + s.split('/').filter(Boolean).map(encodeURIComponent).join('/');
}
function mapDbTrack(r) {
  return {
    id: String(r.id || ''),
    title: r.title || 'Sem título',
    artist: r.artist || '',
    album: r.album || '',
    duration: Number(r.duration) || 0,
    cover: r.cover || '',
    src: audioUrl(r.audio_path),
    tags: Array.isArray(r.tags) ? r.tags : [],
  };
}
/* Faixa vinda da DB local: o áudio é servido por /catalog/audio/<id> (Range fica no servidor). */
function dbTrack(r) {
  return {
    id: String(r.id || ''),
    title: r.title || 'Sem título',
    artist: r.artist || '',
    album: r.album || '',
    duration: Number(r.duration) || 0,
    cover: r.cover || '',
    src: '/catalog/audio/' + encodeURIComponent(r.id),
    tags: Array.isArray(r.tags) ? r.tags : [],
  };
}
function sbConfigured() { return !!(SUPABASE_URL && SUPABASE_ANON_KEY); }
async function sbGet(pathname) {
  const r = await fetch(SUPABASE_URL + pathname, {
    headers: { apikey: SUPABASE_ANON_KEY, Authorization: 'Bearer ' + SUPABASE_ANON_KEY },
    signal: AbortSignal.timeout(12000),
  });
  if (!r.ok) throw new Error('Supabase ' + r.status + ': ' + (await r.text()).slice(0, 180));
  return r;
}
async function fetchDbCatalog() {
  const out = [];
  const page = Math.min(1000, TOC_CATALOG_LIMIT);
  const select = 'select=id,title,artist,album,duration,cover,audio_path,tags';
  for (let offset = 0; offset < TOC_CATALOG_LIMIT; offset += page) {
    const limit = Math.min(page, TOC_CATALOG_LIMIT - offset);
    const r = await sbGet('/rest/v1/tracks?' + select + '&order=artist.asc,title.asc&limit=' + limit + '&offset=' + offset);
    const rows = await r.json();
    out.push(...rows.map(mapDbTrack));
    if (rows.length < limit) break;
  }
  return out;
}
async function searchDbCatalog(q, limit) {
  const r = await fetch(SUPABASE_URL + '/rest/v1/rpc/search_tracks', {
    method: 'POST',
    headers: { apikey: SUPABASE_ANON_KEY, Authorization: 'Bearer ' + SUPABASE_ANON_KEY, 'Content-Type': 'application/json' },
    body: JSON.stringify({ q: String(q || '').trim(), max_rows: limit }),
    signal: AbortSignal.timeout(12000),
  });
  if (!r.ok) throw new Error('Supabase RPC ' + r.status + ': ' + (await r.text()).slice(0, 180));
  const rows = await r.json();
  return Array.isArray(rows) ? rows.map(mapDbTrack) : [];
}
function loadCatalogJson() {
  try {
    if (!fs.existsSync(CATALOG_FILE)) return [];
    return JSON.parse(fs.readFileSync(CATALOG_FILE, 'utf8')) || [];
  } catch (e) {
    console.error('[catalog] json erro:', e.message);
    return [];
  }
}
function loadCatalog() {
  const json = loadCatalogJson();
  TOC_CATALOG = json;
  TOC_CATALOG_SOURCE = 'json';
  console.log('[catalog] json:', json.length, 'faixas');

  /* 1º: base de dados local SQLite (milhares/milhões de faixas sem carregar tudo em memória) */
  try {
    if (fs.existsSync(TOC_DB_FILE)) {
      const { openDb } = require('./db');
      TOC_DB = openDb(TOC_DB_FILE);
      const n = TOC_DB.count();
      if (n > 0) {
        TOC_USE_DB = true;
        TOC_CATALOG_SOURCE = 'sqlite';
        console.log('[catalog] SQLite:', n, 'faixas ->', TOC_DB_FILE);
        return Promise.resolve();
      }
      console.log('[catalog] SQLite vazio — a usar catalog.json');
    }
  } catch (e) {
    TOC_DB = null;
    TOC_USE_DB = false;
    console.error('[catalog] SQLite indisponível:', e.message, '— fallback json/supabase');
  }

  if (!sbConfigured()) {
    console.log('[catalog] Supabase não configurado — modo local');
    return Promise.resolve();
  }
  return fetchDbCatalog().then((rows) => {
    if (rows.length) {
      TOC_CATALOG = rows;
      TOC_CATALOG_SOURCE = 'supabase';
      console.log('[catalog] Supabase:', rows.length, 'faixas');
    } else {
      console.warn('[catalog] Supabase vazio — a usar catalog.json');
    }
  }).catch((e) => console.error('[catalog] Supabase indisponível:', e.message, '— fallback json'));
}
catalogReady = loadCatalog();
function normCat(s) {
  return String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
}
function catalogHits(q, limit) {
  const words = normCat(q).split(' ').filter((w) => w.length >= 2);
  return TOC_CATALOG.filter((x) => {
    if (!words.length) return true;
    const hay = normCat((x.title || '') + ' ' + (x.artist || '') + ' ' + (x.album || '') + ' ' + ((x.tags || []).join(' ')));
    return words.every((w) => hay.includes(w));
  }).slice(0, limit);
}
async function searchOwnCatalog(q, limit, offset) {
  await catalogReady;
  limit = Math.max(1, Number(limit) || 40);
  offset = Math.max(0, Number(offset) || 0);
  if (TOC_USE_DB && TOC_DB) {
    try { return TOC_DB.search(q, limit, offset).map(dbTrack); }
    catch (e) { console.error('[catalog] busca SQLite:', e.message); }
  }
  if (TOC_CATALOG_SOURCE === 'supabase') {
    try { return await searchDbCatalog(q, limit); }
    catch (e) { console.error('[catalog] busca Supabase:', e.message); }
  }
  return catalogHits(q, offset + limit).slice(offset);
}

/* todas as linhas de output (p/ listar durações de vários resultados) */
async function ytResolveLines(args, timeoutMs) {
  for (const c of YT_CLIENTS) {
    const r = await ytRun(ytClientArgs(c).concat(args), timeoutMs || YT_MS);
    if (r.ok && r.lines.length) return r.lines;
  }
  return [];
}
/* fallback quando yt-dlp é bloqueado no datacenter: instâncias Invidious públicas */
const INV_HOSTS = ['invidious.f5.si', 'yt.chocolatemoo53.com', 'invidious.tiekoetter.com', 'inv.nadeko.net'];
async function invideoStream(videoId) {
  if (!/^[A-Za-z0-9_-]{6,}$/.test(videoId || '')) return '';
  const jobs = INV_HOSTS.map(async (host) => {
    try {
      const r = await fetch('https://' + host + '/api/v1/videos/' + videoId, { signal: AbortSignal.timeout(9000) });
      if (!r.ok) return '';
      const d = await r.json();
      const audios = (d.adaptiveFormats || []).filter((f) => /^audio\//.test(f.type || '') && f.url);
      if (!audios.length) return '';
      audios.sort((a, b) => (Number(b.bitrate) || 0) - (Number(a.bitrate) || 0));
      return audios[0].url || '';
    } catch (e) { return ''; /* instância morta — tenta as restantes em paralelo */ }
  });
  const results = await Promise.allSettled(jobs);
  for (const r of results) if (r.status === 'fulfilled' && r.value) return r.value;
  return '';
}
function ytIdFromUrl(u) {
  const m = /[?&]v=([A-Za-z0-9_-]{6,})/.exec(u || '') || /youtu\.be\/([A-Za-z0-9_-]{6,})/.exec(u || '');
  return m ? m[1] : '';
}
/* Innertube: tenta vários clients (ANDROID_VR e IOS passam onde yt-dlp/WEB levam bot-check) */
const IT_CLIENTS = [
  { name: 'ANDROID_VR', ver: '1.60.19', ua: 'com.google.android.apps.youtube.vr.oculus/1.60.19 (Linux; U; Android 12; VR)', extra: { androidSdkVersion: 30 } },
  { name: 'IOS', ver: '19.09.3', ua: 'com.google.ios.youtube/19.09.3 (iPhone14,3; U; CPU OS 17_5 like Mac OS X)', extra: { deviceMake: 'Apple', deviceModel: 'iPhone14,3', osName: 'iOS', osVersion: '17.5.1' } },
  { name: 'TVHTML5', ver: '7.20250312.18.00', ua: 'Mozilla/5.0 (ChromiumStylePlatform) Cobalt/Version', extra: {} },
  { name: 'MWEB', ver: '2.20250918.00.00', ua: 'Mozilla/5.0 (iPad; CPU OS 16_7_10 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.5 Mobile/15E148 Safari/604.1', extra: {} },
];
/* hosts alternativos do Innertube — www.youtube.com pode bloquear /player no datacenter */
const IT_HOSTS = [
  'https://www.youtube.com/youtubei/v1/player',
  'https://youtubei.googleapis.com/youtubei/v1/player',
  'https://www.youtube-nocookie.com/youtubei/v1/player',
];
/* cache: videoId → stream_url (URL googlevideo vive ~6h) */
const ytStreamCache = new Map();
function pickAudioUrl(j) {
  if (!j || !j.streamingData) return '';
  const audios = (j.streamingData.adaptiveFormats || []).filter((f) => /^audio\//.test(f.mimeType || '') && f.url);
  if (audios.length) {
    const mp4 = audios.filter((f) => (f.mimeType || '').includes('mp4')).sort((a, b) => (b.bitrate || 0) - (a.bitrate || 0));
    const p = mp4[0] || audios.sort((a, b) => (b.bitrate || 0) - (a.bitrate || 0))[0];
    if (p && p.url) return p.url;
  }
  const muxed = (j.streamingData.formats || []).filter((f) => f.url && /audio|mp4/.test(f.mimeType || ''));
  return muxed.length ? muxed[0].url : '';
}
async function innertubeTryClient(host, c, videoId) {
  const body = JSON.stringify({
    context: { client: Object.assign({ clientName: c.name, clientVersion: c.ver, hl: 'en', gl: 'US' }, c.extra) },
    videoId, contentCheckOk: true, racyCheckOk: true,
  });
  try {
    const r = await fetch(host + '?key=AIzaSyA8eiZmM1FaDVjRy-df2KTyQ_vz_yYM39w', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'User-Agent': c.ua, 'X-Goog-Api-Format-Version': '2', Origin: 'https://www.youtube.com' },
      body, signal: AbortSignal.timeout(5000),
    });
    if (!r.ok) { console.error('[innertube]', c.name, host, r.status); return ''; }
    const j = await r.json();
    const url = pickAudioUrl(j);
    if (!url) console.error('[innertube]', c.name, 'sem url', j.playabilityStatus && j.playabilityStatus.status);
    return url;
  } catch (e) { console.error('[innertube]', c.name, e.message); return ''; }
}
async function innertubeStream(videoId) {
  if (!/^[A-Za-z0-9_-]{6,}$/.test(videoId || '')) return '';
  const hit = ytStreamCache.get(videoId);
  /* URL googlevideo expira (~6h): renovar ao fim de 45 min para não servir links mortos */
  if (hit && (Date.now() - hit.t) < 45 * 60 * 1000) return hit.url;
  if (hit) ytStreamCache.delete(videoId);
  /* host+client em paralelo — 1º URL válida ganha */
  const jobs = [];
  for (const host of IT_HOSTS) for (const c of IT_CLIENTS) jobs.push(innertubeTryClient(host, c, videoId));
  const results = await Promise.allSettled(jobs);
  for (const r of results) {
    if (r.status === 'fulfilled' && r.value) {
      ytStreamCache.set(videoId, { url: r.value, t: Date.now() });
      if (ytStreamCache.size > 200) ytStreamCache.delete(ytStreamCache.keys().next().value);
      return r.value;
    }
  }
  return '';
}
/* innertube primeiro (rápido, paralelo); se o YouTube bloquear por bot (LOGIN_REQUIRED),
   fallback yt-dlp (respeita HTTP(S)_PROXY do sistema; no Render costuma falhar — só tenta) */
async function resolveYoutubeStream(videoId) {
  if (!videoId) return '';
  const it = await innertubeStream(videoId);
  if (it) return it;
  const r = await ytRun(
    ytClientArgs('android_vr').concat(['-g', '--no-playlist', '--no-warnings', '--retries', '2', '--socket-timeout', '8',
      'https://www.youtube.com/watch?v=' + videoId]),
    30000
  );
  const line = (r.lines || []).find((l) => /^https:\/\//.test(l) && !/m3u8|manifest/i.test(l));
  if (line) return line;
  /* O fallback já existia mas não era chamado: no Render, se Innertube e yt-dlp
     forem bloqueados, tenta obter o áudio numa instância Invidious disponível. */
  try { return await invideoStream(videoId); } catch (e) { return ''; }
}
/* busca Innertube WEB: não extrai player (passa no datacenter onde yt-dlp search leva 403) */
async function innertubeSearch(q, limit) {
  try {
    const body = JSON.stringify({
      context: { client: { clientName: 'WEB', clientVersion: '2.20250918.00.00', hl: 'pt', gl: 'PT' } },
      query: String(q || '').trim(),
      params: 'EgIQAQ%3D%3D',
    });
    const r = await fetch('https://www.youtube.com/youtubei/v1/search?key=AIzaSyAO_FJ2SlqU8Q4STEHLGCilw_Y9_11qcW8', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
      },
      body, signal: AbortSignal.timeout(4500),
    });
    if (!r.ok) return [];
    const j = await r.json();
    const out = [];
    const seen = new Set();
    const max = Math.min(Math.max(limit || 6, 1), 12);
    (function walk(o) {
      if (!o || typeof o !== 'object' || out.length >= max) return;
      if (Array.isArray(o)) { for (const x of o) walk(x); return; }
      const v = o.videoRenderer;
      if (v && v.videoId && !seen.has(v.videoId)) {
        seen.add(v.videoId);
        const title = (v.title && (v.title.simpleText || (v.title.runs || []).map((r) => r.text).join(''))) || '';
        const owner = (v.ownerText && (v.ownerText.runs || []).map((r) => r.text).join('')) || (v.longBylineText && (v.longBylineText.runs || []).map((r) => r.text).join('')) || '';
        let dur = 0;
        const lt = v.lengthText && v.lengthText.simpleText;
        if (lt) {
          const p = String(lt).split(':').map(Number);
          if (p.length === 3) dur = p[0] * 3600 + p[1] * 60 + p[2];
          else if (p.length === 2) dur = p[0] * 60 + p[1];
        }
        if (dur && (dur < 30 || dur > 1500)) return;
        out.push({ id: v.videoId, title: title || 'Sem título', uploader: owner || 'YouTube', dur: Math.round(dur) || 0 });
      }
      for (const k of Object.keys(o)) walk(o[k]);
    })(j);
    return out;
  } catch (e) { console.error('[innertube-search]', e.message); return []; }
}
/* escolhe o vídeo YouTube cuja duração mais se aproxima da esperada; max 2 candidatos (budget Render) */
async function pickYoutubeByDuration(query, expectDur) {
  try {
    const cands = await innertubeSearch(query, 5);
    if (!cands.length) return '';
    cands.sort((a, b) => {
      const da = a.dur > 0 ? Math.abs(a.dur - expectDur) : 1e9;
      const db = b.dur > 0 ? Math.abs(b.dur - expectDur) : 1e9;
      return da - db;
    });
    for (const c of cands.slice(0, 2)) {
      const s = await resolveYoutubeStream(c.id);
      if (s) return s;
    }
  } catch (e) { console.error('[yt-pick]', e.message); }
  return '';
}
async function searchDeezer(q, limit) {
  try {
    const r = await fetch('https://api.deezer.com/search?q=' + encodeURIComponent(q) + '&limit=' + (limit || 10), { signal: AbortSignal.timeout(5000) });
    if (!r.ok) return [];
    const d = await r.json();
    return (d.data || []).filter((x) => x.preview).map((x) => ({
      id: 'dz_' + x.id, title: x.title || 'Sem título', uploader: (x.artist || {}).name || 'Desconhecido',
      duration: x.duration || 0, duration_str: secondsToTime(x.duration),
      thumbnail: ((x.album || {}).cover_medium || (x.album || {}).cover || ''),
      url: x.preview, original_url: x.link || x.preview,
      source: 'deezer_preview', source_label: 'Preview', is_preview: true,
    }));
  } catch (e) { console.error('[Deezer]', e.message); return []; }
}
/* ---------- fontes rápidas + licenciadas (funcionam no datacenter Render) ---------- */
/* Jamendo: faixas COMPLETAS, licenciadas, CDN rápido.
   JAMENDO_CLIENT_ID no ambiente Render; fallback público (projetos open-source). */
const JAMENDO_ID = process.env.JAMENDO_CLIENT_ID || 'b0b12923';
let jamendoWarned = false;
async function searchJamendo(q, limit) {
  if (!JAMENDO_ID) {
    if (!jamendoWarned) { jamendoWarned = true; console.error('[Jamendo] sem JAMENDO_CLIENT_ID — fonte desligada'); }
    return [];
  }
  try {
    const p = new URLSearchParams({
      client_id: JAMENDO_ID, format: 'json', limit: String(Math.min(Math.max(limit || 6, 1), 12)),
      search: String(q || '').trim(), include: 'musicinfo',
    });
    const r = await fetch('https://api.jamendo.com/v3.0/tracks/?' + p.toString(), { signal: AbortSignal.timeout(5000) });
    if (!r.ok) return [];
    const d = await r.json();
    const qraw = String(q || '').trim();
    return ((d && d.results) || []).filter((x) => x && (x.audio || x.audiodownload)).map((x) => {
      const dur = Math.round(Number(x.duration) || 0);
      if (dur && (dur < 30 || dur > 1500)) return null;
      if (!queryWordHit(x.name, x.artist_name, qraw)) return null; /* false friends fora */
      return {
        id: 'jm_' + x.id, title: x.name || 'Sem título', uploader: x.artist_name || 'Desconhecido',
        duration: dur, duration_str: secondsToTime(dur),
        thumbnail: x.album_image || x.image || '',
        url: x.audio || x.audiodownload, original_url: x.shareurl || x.audio,
        source: 'jamendo', source_label: 'Completa', allow_offline: false, is_preview: false,
      };
    }).filter(Boolean);
  } catch (e) { console.error('[Jamendo]', e.message); return []; }
}
/* iTunes Search: previews 30s licenciados, sem chave, nunca bloqueado no datacenter */
async function searchItunes(q, limit) {
  try {
    const p = new URLSearchParams({ term: String(q || '').trim(), media: 'music', entity: 'song', limit: String(Math.min(Math.max(limit || 8, 1), 12)) });
    const r = await fetch('https://itunes.apple.com/search?' + p.toString(), { signal: AbortSignal.timeout(5000) });
    if (!r.ok) return [];
    const d = await r.json();
    return ((d && d.results) || []).filter((x) => x && x.previewUrl).map((x) => {
      const dur = Math.round((Number(x.trackTimeMillis) || 0) / 1000);
      return {
        id: 'it_' + x.trackId, title: x.trackName || 'Sem título', uploader: x.artistName || 'Desconhecido',
        duration: dur, duration_str: secondsToTime(dur),
        thumbnail: String(x.artwork100 || '').replace('100x100', '600x600'),
        url: x.previewUrl, original_url: x.trackViewUrl || x.previewUrl,
        source: 'itunes_preview', source_label: 'Preview', is_preview: true,
      };
    });
  } catch (e) { console.error('[iTunes]', e.message); return []; }
}
/* cache busca: query → resultados (10min, max 200) — evita repetir chamadas lentas */
const searchCache = new Map();
function searchCacheGet(q) {
  const hit = searchCache.get(String(q || '').toLowerCase());
  if (hit && Date.now() - hit.t < 10 * 60 * 1000) return hit.results;
  searchCache.delete(String(q || '').toLowerCase());
  return null;
}
function searchCacheSet(q, results) {
  searchCache.set(String(q || '').toLowerCase(), { t: Date.now(), results });
  if (searchCache.size > 200) searchCache.delete(searchCache.keys().next().value);
}
const artworkCache = new Map();
async function catalogArtwork(title, artist, album) {
  title = String(title || '').trim();
  artist = String(artist || '').trim();
  album = String(album || '').trim();
  if (!title || !artist) return '';
  const key = normCat(title + '|' + artist + '|' + album);
  const cached = artworkCache.get(key);
  if (cached && cached.until > Date.now()) return cached.url;
  let image = '';
  try {
    const query = 'track:"' + title.replace(/["\\]/g, ' ') + '" artist:"' + artist.replace(/["\\]/g, ' ') + '"';
    const params = new URLSearchParams({ q: query, limit: '25' });
    let r = null;
    try { r = await fetch('https://api.deezer.com/search?' + params.toString(), { signal: AbortSignal.timeout(6000) }); } catch (eD) {}
    if (r && r.ok) {
      const data = await r.json();
      const candidates = (data && data.data) || [];
      let best = null;
      for (const row of candidates) {
        const ts = titleSimScore(title, row.title || '');
        const as = artistSimScore(artist, row.artist && row.artist.name || '');
        const als = album ? titleSimScore(album, row.album && row.album.title || '') : 0;
        if (ts < 0.58 || as < 0.72) continue;
        const score = ts * 0.68 + as * 0.28 + als * 0.04;
        if (!best || score > best.score) best = { row, score };
      }
      if (best) {
        const a = best.row.album || {};
        image = a.cover_xl || a.cover_big || a.cover_medium || '';
      }
    }
    if (!image) {
      const term = [artist, title, album].filter(Boolean).join(' ');
      const ip = new URLSearchParams({ term, media: 'music', entity: 'song', limit: '25' });
      const ir = await fetch('https://itunes.apple.com/search?' + ip.toString(), { signal: AbortSignal.timeout(6000) });
      if (ir.ok) {
        const idata = await ir.json();
        let bestTrack = null;
        for (const row of (idata && idata.results) || []) {
          const ts = titleSimScore(title, row.trackName || '');
          const as = artistSimScore(artist, row.artistName || '');
          const als = album ? titleSimScore(album, row.collectionName || '') : 0;
          if (ts < 0.58 || as < 0.72) continue;
          const score = ts * 0.68 + as * 0.28 + als * 0.04;
          if (!bestTrack || score > bestTrack.score) bestTrack = { row, score };
        }
        if (bestTrack) {
          image = bestTrack.row.artworkUrl600 || bestTrack.row.artworkUrl100 || bestTrack.row.artworkUrl60 || '';
          image = image.replace(/\/(\d+)x\1bb\./i, '/600x600bb.');
        }
      }
    }
  } catch (e) { /* artwork is optional; playback stays independent */ }
  if (!/^https:\/\/(?:[a-z0-9-]+\.)?(?:dzcdn\.net|mzstatic\.com)\//i.test(image)) image = '';
  artworkCache.set(key, { url: image, until: Date.now() + (image ? 7 * 24 * 60 * 60 * 1000 : 10 * 60 * 1000) });
  if (artworkCache.size > 2000) artworkCache.delete(artworkCache.keys().next().value);
  return image;
}
async function catalogAudioSource(input) {
  await catalogReady;
  const raw = String(input || '').trim();
  if (!raw) return '';
  if (/youtube\.com|youtu\.be|youtube-nocookie\.com|googlevideo\.com/i.test(raw)) return '';
  let rows = TOC_CATALOG;
  if (TOC_USE_DB && TOC_DB) {
    try { rows = TOC_DB.list(5000, 0).map(dbTrack).concat(TOC_CATALOG); }
    catch (e) { console.error('[catalog] lista para validar áudio:', e.message); }
  }
  for (const row of rows) {
    const src = String(row && row.src || '').trim();
    if (!src) continue;
    if (raw === src) return src;
    try {
      const a = new URL(raw, 'https://toc.local');
      const b = new URL(src, 'https://toc.local');
      if (a.pathname !== b.pathname || a.search !== b.search) continue;
      if (src.startsWith('/') || a.origin === b.origin) return src;
    } catch (e) {}
  }
  return '';
}
/* similaridade título+artista: o lookup de áudio NUNCA pode trocar a música
   (capa certa + áudio errado). Exige título parecido, senão devolve vazio. */
function nrmSim(s) {
  return String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
}
function titleSimScore(want, got) {
  const x = nrmSim(want), y = nrmSim(got);
  if (!x || !y) return 0;
  if (x === y) return 1;
  if (x.includes(y) || y.includes(x)) return Math.min(x.length, y.length) / Math.max(x.length, y.length);
  const xs = new Set(x.split(' '));
  const yw = y.split(' ').filter(Boolean);
  if (!yw.length) return 0;
  let hit = 0;
  for (const w of yw) if (xs.has(w)) hit++;
  return hit / yw.length;
}
function artistSimScore(want, got) {
  const x = nrmSim(want), y = nrmSim(got);
  if (!x || !y) return 0.5; /* sem artista p/ comparar → não chumba nem aprova */
  if (x === y || x.includes(y) || y.includes(x)) return 1;
  const xs = new Set(x.split(' '));
  const yw = y.split(' ').filter(Boolean);
  if (!yw.length) return 0.5;
  let hit = 0;
  for (const w of yw) if (xs.has(w)) hit++;
  return hit / yw.length;
}
/* escolhe o candidato que é MESMO a música pedida; abaixo de 0.55 = outra música → null */
function pickBestAudio(cands, title, artist) {
  const scored = (cands || []).filter((c) => c && c.url).map((c) => {
    const ts = titleSimScore(title, c.title);
    const as = artistSimScore(artist, c.uploader);
    return { c, ts, score: ts * 0.7 + as * 0.3 };
  }).filter((s) => s.ts >= 0.55).sort((a, b) => b.score - a.score);
  return scored.length ? scored[0].c : null;
}
/* anti-false-friends: título ou artista tem de conter palavra da busca (ex.: "nga"
   albanês/filipino/vietnamita não passa quando se procura o rapper NGA) */
function queryWordHit(title, artist, q) {
  const hay = ' ' + nrmSim(String(title || '') + ' ' + String(artist || '')) + ' ';
  const words = nrmSim(q).split(' ').filter((w) => w.length >= 3);
  if (!words.length) return true;
  return words.some((w) => hay.includes(' ' + w) || hay.includes(' ' + w + ' ') || hay.includes(w));
}
/* SÓ música MP3: exclui audiobooks/palestras (faixas 30s–25min; fora disso é falatório) */
function archLen(f) {
  const l = parseFloat((f && (f.length || f['playtime'])) || '');
  return isFinite(l) ? l : 0;
}
async function pickArchiveAudio(identifier) {
  try {
    const r = await fetch('https://archive.org/metadata/' + encodeURIComponent(identifier), { signal: AbortSignal.timeout(8000) });
    if (!r.ok) return null;
    const files = (await r.json()).files || [];
    const mp3 = files.filter((f) => /\.mp3$/i.test(f.name || '') && !/\.(part|torrent)$/i.test(f.name || ''));
    if (!mp3.length) return null;
    const inRange = mp3.filter((f) => { const l = archLen(f); return !l || (l >= 30 && l <= 1500); });
    const pool = inRange.length ? inRange : mp3.filter((f) => !archLen(f));
    if (!pool.length) return null; /* só restam sem duração conhecida? fora — provavelmente falatório longo */
    pool.sort((a, b) => (parseInt(b.size) || 0) - (parseInt(a.size) || 0));
    return 'https://archive.org/download/' + encodeURIComponent(identifier) + '/' + encodeURIComponent(pool[0].name);
  } catch (e) { return null; }
}
/* título tem de conter palavra relevante da busca (mata "nga"=albanês, audiobooks c/ hash) */
function archTitleHit(title, q) {
  const nrm = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
  const t = ' ' + nrm(title) + ' ';
  const words = nrm(q).split(' ').filter((w) => w.length >= 4);
  if (!words.length) return true;
  return words.some((w) => t.includes(' ' + w));
}
/* YouTube: só música (30s–25min; fora disso é podcast/compilação). Traz duração real
   e o vídeo exato — o play abre no IFrame oficial no browser do utilizador. */
function isoDurationSeconds(iso) {
  const m = /^P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?$/.exec(String(iso || ''));
  if (!m) return 0;
  return Math.round((+m[1] || 0) * 86400 + (+m[2] || 0) * 3600 + (+m[3] || 0) * 60 + (+m[4] || 0));
}
function ytSearchResult(videoId, title, uploader, dur) {
  return {
    id: 'yt_' + videoId, title: title || 'Sem título', uploader: uploader || 'YouTube',
    duration: dur || 0, duration_str: secondsToTime(dur),
    thumbnail: 'https://i.ytimg.com/vi/' + videoId + '/hqdefault.jpg',
    url: 'https://www.youtube.com/watch?v=' + videoId, original_url: 'https://www.youtube.com/watch?v=' + videoId,
    source: 'youtube', source_label: 'YouTube', is_preview: false,
  };
}
/* caminho oficial: YouTube Data API v3 (precisa de YOUTUBE_API_KEY no ambiente) */
async function searchYoutubeApi(q, limit) {
  if (!YOUTUBE_API_KEY) return [];
  try {
    const max = Math.min(Math.max(limit || 10, 1), 25);
    const p = new URLSearchParams({
      part: 'snippet', type: 'video', videoCategoryId: '10', maxResults: String(max),
      q: String(q || '').trim(), key: YOUTUBE_API_KEY,
      fields: 'items(id/videoId,snippet(title,channelTitle))',
    });
    const r = await fetch('https://www.googleapis.com/youtube/v3/search?' + p.toString(), { signal: AbortSignal.timeout(4000) });
    if (!r.ok) { console.error('[youtube-api] search', r.status); return []; }
    const d = await r.json();
    const items = (d && d.items) || [];
    const ids = items.map((x) => x && x.id && x.id.videoId).filter(Boolean);
    if (!ids.length) return [];
    const durs = {};
    try {
      const vp = new URLSearchParams({
        part: 'contentDetails', id: ids.join(','), key: YOUTUBE_API_KEY,
        fields: 'items(id,contentDetails/duration)',
      });
      const vr = await fetch('https://www.googleapis.com/youtube/v3/videos?' + vp.toString(), { signal: AbortSignal.timeout(3000) });
      if (vr.ok) {
        const vd = await vr.json();
        for (const it of (vd && vd.items) || []) {
          const sec = isoDurationSeconds(it && it.contentDetails && it.contentDetails.duration);
          if (it && it.id && sec) durs[it.id] = sec;
        }
      }
    } catch (e) { /* duração é opcional */ }
    return items.map((x) => {
      const vid = x && x.id && x.id.videoId;
      if (!vid) return null;
      const dur = durs[vid] || 0;
      if (dur && (dur < 30 || dur > 1500)) return null;
      const sn = x.snippet || {};
      return ytSearchResult(vid, sn.title, sn.channelTitle, dur);
    }).filter(Boolean);
  } catch (e) { console.error('[youtube-api]', e.message); return []; }
}
async function searchYoutube(q, limit) {
  try {
    if (YOUTUBE_API_KEY) {
      const official = await searchYoutubeApi(q, limit || 10);
      if (official.length) return official;
    }
    const hits = await innertubeSearch(q, limit || 10);
    return hits.map((h) => ytSearchResult(h.id, h.title, h.uploader, h.dur || 0));
  } catch (e) { console.error('[YouTube]', e.message); return []; }
}
async function searchArchive(q, limit) {
  try {
    const clean = String(q || '').replace(/["()[\]{}:^~*?\\]/g, ' ').trim();
    if (!clean) return [];
    const p = new URLSearchParams();
    p.set('q', '(title:(' + clean + ') OR creator:(' + clean + ')) AND mediatype:audio AND (licenseurl:*creativecommons* OR licenseurl:*publicdomain*) AND -collection:librivoxaudio AND -collection:audio_bookspoetry AND -collection:audio_books AND -subject:"audiobook" AND -subject:"poetry" AND -subject:"sermon" AND -subject:"lecture" AND -subject:"podcast" AND -subject:"interview"');
    ['identifier', 'title', 'creator', 'date', 'licenseurl'].forEach((f) => p.append('fl[]', f));
    p.set('sort[]', 'downloads desc'); p.set('rows', String((limit || 4) * 3)); p.set('page', '1'); p.set('output', 'json');
    const r = await fetch('https://archive.org/advancedsearch.php?' + p.toString(), { signal: AbortSignal.timeout(5000) });
    if (!r.ok) return [];
    const docs = ((((await r.json()).response) || {}).docs || []).filter((x) => archTitleHit(x.title || x.identifier || '', clean));
    const urls = await Promise.all(docs.slice(0, limit || 4).map((x) => pickArchiveAudio(x.identifier || '')));
    const out = [];
    docs.slice(0, limit || 4).forEach((x, i) => {
      if (!x.identifier || !urls[i]) return;
      let creator = x.creator || 'Internet Archive';
      if (Array.isArray(creator)) creator = creator.filter(Boolean).join(', ') || 'Internet Archive';
      out.push({
        id: 'ia_' + x.identifier, title: x.title || x.identifier, uploader: creator,
        duration: 0, duration_str: 'Completa',
        thumbnail: 'https://archive.org/services/img/' + encodeURIComponent(x.identifier),
        url: urls[i], stream_url: urls[i], original_url: 'https://archive.org/details/' + encodeURIComponent(x.identifier),
        source: 'internet_archive', source_label: 'Livre', allow_offline: true, is_preview: false,
      });
    });
    return out;
  } catch (e) { console.error('[Archive]', e.message); return []; }
}

/* ---------- letras sincronizadas (LRCLIB) ---------- */
const lyricCache = new Map();
function parseLrc(lrc) {
  if (!lrc) return null;
  const out = [];
  for (const line of String(lrc).split(/\r?\n/)) {
    /* uma linha pode ter vários timestamps: [00:12.00][01:03.00]refrão → uma entrada por timestamp */
    const tags = [...line.matchAll(/\[(\d{1,2}):(\d{2})(?:\.(\d{1,3}))?\]/g)];
    if (!tags.length) continue;
    const last = tags[tags.length - 1];
    const text = line.slice(last.index + last[0].length).trim();
    if (!text) continue;
    for (const m of tags) {
      const t = (+m[1]) * 60 + (+m[2]) + (m[3] ? +('0.' + m[3]) : 0);
      out.push({ t: Math.round(t * 100) / 100, text });
    }
  }
  out.sort((a, b) => a.t - b.t); /* garante ordem crescente (exigida pelo índice) */
  if (!out.length) return null;
  /* iniciador de voz: ignora etiqueta fantasma [00:00.00] no arranque (senão acende aos 0:02) */
  while (out.length > 1 && out[0].t < 1.0) out.shift();
  if (out.length && out[0].t < 1.0) out[0] = { t: 1.0, text: out[0].text };
  return out;
}
/* comparação de tamanho: |áudio − letra| em 2–30s = mesma música com intro/outro
   diferente (típico de vídeos) → desloca tudo Δ (positivo atrasa, negativo adianta).
   Acima de 30s = outra versão (live/radio/edit) → rejeita, nunca karaoke falso. */
const USE_AUTO_SHIFT = true;
function shiftLyrics(lines, letterDur, audioDur) {
  if (!USE_AUTO_SHIFT || !lines || !letterDur || !audioDur) return { lines, shift: 0 };
  const delta = Math.round((audioDur - letterDur) * 100) / 100;
  if (Math.abs(delta) < 2 || Math.abs(delta) > 30) return { lines, shift: 0 };
  /* Δ negativo (áudio mais curto: intro cortada) → linhas que caem <0s não existem no áudio */
  const moved = lines
    .map(l => ({ t: Math.round((l.t + delta) * 100) / 100, text: l.text }))
    .filter(l => l.t >= 0);
  if (!moved.length) return { lines, shift: 0 };
  return { lines: moved, shift: delta };
}
/* duração muito diferente = outra versão (live/radio/edit) → letra sincronizada mente sempre */
function durMismatch(recDur, audioDur) {
  if (!recDur || !audioDur) return false;
  return Math.abs(recDur - audioDur) > 30;
}
async function fetchLyrics(track, artist, dur) {
  const key = (track + '|' + artist + '|' + (dur || 0)).toLowerCase();
  if (lyricCache.has(key)) return lyricCache.get(key);
  let lines = null;
  let approx = false;
  let shift = 0;
  const UA = { 'User-Agent': 'TOC/1.0 (música local; toc@local)', 'Accept': 'application/json' };
  const cleanArtist = String(artist || '').replace(/^Ficheiro local$/i, '').replace(/•.*$/i, '').trim();
  /* limpa etiquetas de YouTube/Deezer que partem a procura: "Título (Official Video) - Lyrics"
     → o titleSim compara com o nome canónico ("mockingbird official video" vs "mockingbird" = 0.4) */
  const cleanTag = (s) => String(s || '')
    .replace(/\((official|official hd|official audio|official video|lyric|lyrics|with lyrics|video|audio|hd|hq|music video)[^)]*\)/gi, ' ')
    .replace(/\[(official|official hd|official audio|official video|lyric|lyrics|with lyrics|video|audio|hd|hq|music video)[^\]]*\]/gi, ' ')
    .replace(/^\s*[-–—]+\s+/, '')
    .replace(/\s+[-–—]+\s*(official|lyric|lyrics|video|audio|hd|hq|remaster\w*|edit|single|radio\s*edit|live)\b[\s\S]*$/i, '')
    .replace(/\s+/g, ' ').trim();
  track = cleanTag(track) || String(track || '').trim();
  try {
    if (cleanArtist) {
      /* 1º: versão CANÓNICA (sem duração) — a mais popular/oficial; evita saltar p/ masters
         vizinhos quando o áudio só tem mais intro/outro que o álbum */
      let r = await fetch('https://lrclib.net/api/get?' + new URLSearchParams({ track_name: track, artist_name: cleanArtist }), { headers: UA, signal: AbortSignal.timeout(8000) });
      if (r.ok) {
        const d = await r.json();
        lines = parseLrc(d && d.syncedLyrics);
        if (lines) {
          const recDur = d.duration || 0;
          if (durMismatch(recDur, dur)) {
            /* outra versão — não karaoke falso; plain em baixo se existir */
            lines = null;
          } else {
            const s = shiftLyrics(lines, recDur, dur);
            lines = s.lines; shift = s.shift;
          }
        }
        if (!lines && d && d.plainLyrics) {
          const ls = String(d.plainLyrics).split(/\r?\n/).map(x => x.trim()).filter(Boolean);
          if (ls.length) { lines = ls.map((text, i) => ({ t: Math.round(i * 3.5 * 100) / 100, text })); approx = true; }
        }
      }
    }
    if (!lines || approx) {
      /* busca: valida Título+Artista — nunca aceita o 1º resultado só por duração */
      const nrm = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
      const titleSim = (a, b) => {
        const x = nrm(a), y = nrm(b);
        if (!x || !y) return 0;
        if (x === y) return 1;
        if (x.includes(y) || y.includes(x)) return Math.min(x.length, y.length) / Math.max(x.length, y.length);
        const ws = new Set(x.split(' '));
        const wb = y.split(' ');
        if (!wb.length) return 0;
        let hit = 0;
        for (const w of wb) if (ws.has(w)) hit++;
        return hit / wb.length;
      };
      const artistSim = (a, b) => {
        const x = nrm(a), y = nrm(b);
        if (!x || !y) return 1; /* sem artista pedido/resultado → não bloqueia */
        if (x === y || x.includes(y) || y.includes(x)) return 1;
        const xa = new Set(x.split(' '));
        let hit = 0;
        for (const w of y.split(' ')) if (xa.has(w)) hit++;
        return hit / Math.max(1, y.split(' ').length);
      };
      const queries = [((track + ' ' + cleanArtist).trim()), track];
      for (const qq of queries) {
        if (!qq) continue;
        const r = await fetch('https://lrclib.net/api/search?' + new URLSearchParams({ q: qq }), { headers: UA, signal: AbortSignal.timeout(8000) });
        if (!r.ok) continue;
        const arr = await r.json();
        if (!Array.isArray(arr) || !arr.length) continue;
        const want = dur > 0 ? Math.round(dur) : 0;
        const scored = arr.filter(x => x && (x.syncedLyrics || x.plainLyrics)).map(x => {
          const ts = titleSim(track, x.trackName || x.name || '');
          if (ts < 0.55) return null;
          let as = cleanArtist ? artistSim(cleanArtist, x.artistName || '') : (ts >= 0.85 ? 1 : 0.5);
          /* artista do filename tipo "01"/"Various"/juízo fraco nunca bloqueia um título bom */
          as = Math.max(as, 0.35);
          const durDiff = want ? Math.abs((x.duration || 0) - want) : -1;
          const durScore = durDiff < 0 ? 18 : Math.min(70, durDiff * 2);
          const score = (1 - ts) * 45 + (1 - as) * 30 + durScore + (x.syncedLyrics ? 0 : 40);
          return { x, ts, as, score };
        }).filter(Boolean)
          .sort((a, b) => (a.score - b.score) || (b.ts - a.ts) || (b.as - a.as));
        if (!scored.length) continue;
        const best = scored[0].x;
        const sl = parseLrc(best.syncedLyrics);
        if (sl && !durMismatch(best.duration || 0, dur)) {
          const s = shiftLyrics(sl, best.duration || 0, dur);
          lines = s.lines; shift = s.shift; approx = false; break;
        }
        /* sync rejeitado por duração: só plain estático (nunca karaoke a preto) */
        if (!approx && best.plainLyrics) {
          const ls = String(best.plainLyrics).split(/\r?\n/).map(x => x.trim()).filter(Boolean);
          if (ls.length) { lines = ls.map((text, i) => ({ t: Math.round(i * 3.5 * 100) / 100, text })); approx = true; }
        }
      }
    }
  } catch (e) { console.error('[lyrics-lrclib]', e.message); }
  if (!lines && cleanArtist) {
    /* fallback final: sem timestamps reais => index * 3.5s (pedido), estático no player */
    try {
      const r = await fetch('https://api.lyrics.ovh/v1/' + encodeURIComponent(cleanArtist) + '/' + encodeURIComponent(track), { signal: AbortSignal.timeout(10000) });
      if (r.ok) {
        const d = await r.json();
        const ls = String((d && d.lyrics) || '').split(/\r?\n/).map((x) => x.trim()).filter(Boolean);
        if (ls.length) { lines = ls.map((text, i) => ({ t: Math.round(i * 3.5 * 100) / 100, text })); approx = true; }
      }
    } catch (e) { console.error('[lyrics-ovh]', e.message); }
  }
  const out = { lines: lines || null, approx, shift };
  lyricCache.set(key, out);
  return out;
}

let appVersionCache = null; /* { t, data } — última release Android publicada */
async function handleApi(req, res, url, p) {
  if (p === '/api/app-version') {
    if (appVersionCache && Date.now() - appVersionCache.t < 5 * 60 * 1000) return json(res, appVersionCache.data, 200, req);
    try {
      const r = await fetch('https://github.com/kaka8Rq5Lp/Toc/releases/latest/download/version.json', {
        headers: { 'User-Agent': 'TOC-version-check' },
        signal: AbortSignal.timeout(10000)
      });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const data = await r.json();
      if (!data || (!data.versionCode && !data.versionName)) throw new Error('version.json inválido');
      appVersionCache = { t: Date.now(), data };
      return json(res, data, 200, req);
    } catch (e) {
      if (appVersionCache) return json(res, appVersionCache.data, 200, req);
      return json(res, { error: 'Versão indisponível: ' + e.message }, 502, req);
    }
  }
  if (p === '/api/catalog') {
    await catalogReady;
    const q = (url.searchParams.get('q') || '').trim();
    const limit = Math.max(0, Number(url.searchParams.get('limit')) || 0);
    const offset = Math.max(0, Number(url.searchParams.get('offset')) || 0);
    const total = TOC_USE_DB && TOC_DB ? TOC_DB.count() : TOC_CATALOG.length;
    let results;
    if (q) results = await searchOwnCatalog(q, limit || 40, offset);
    else if (TOC_USE_DB && TOC_DB) results = TOC_DB.list(limit || 5000, offset).map(dbTrack);
    else results = limit ? TOC_CATALOG.slice(offset, offset + limit) : TOC_CATALOG.slice(offset);
    return json(res, { results, source: TOC_CATALOG_SOURCE, total, limit, offset }, 200, req);
  }
  if (p === '/api/catalog/search') {
    const q = (url.searchParams.get('q') || '').trim();
    const limit = Math.max(1, Math.min(Number(url.searchParams.get('limit')) || 40, 200));
    const offset = Math.max(0, Number(url.searchParams.get('offset')) || 0);
    const out = await searchOwnCatalog(q, limit, offset);
    return json(res, { results: out, source: TOC_CATALOG_SOURCE, limit, offset }, 200, req);
  }
  if (p === '/api/catalog/artwork') {
    const title = (url.searchParams.get('title') || '').trim();
    const artist = (url.searchParams.get('artist') || '').trim();
    const album = (url.searchParams.get('album') || '').trim();
    if (!title || !artist) return json(res, { url: '' }, 200, req);
    return json(res, { url: await catalogArtwork(title, artist, album) }, 200, req);
  }
  if (p === '/api/search') {
    const q = (url.searchParams.get('q') || '').trim();
    if (!q) return json(res, { error: 'Query vazia' }, 400);
    const cacheKey = q + '|catalog';
    const cached = searchCacheGet(cacheKey);
    if (cached) return json(res, { results: cached, cached: true }, 200, req);
    const catRows = await searchOwnCatalog(q, 20);
    const catHits = catRows.map(x => ({
      id: 'toc_' + x.id,
      title: x.title || 'Sem título',
      uploader: x.artist || '',
      duration: Number(x.duration) || 0,
      duration_str: x.duration ? secondsToTime(x.duration) : (x.duration_str || '--:--'),
      thumbnail: x.cover || '',
      url: x.src || '',
      original_url: x.src || '',
      source: 'catalog',
      source_label: 'TOC',
      kind: 'catalog',
      is_preview: false
    }));
    searchCacheSet(cacheKey, catHits);
    return json(res, { results: catHits }, 200, req);
  }
  if (p === '/api/lyrics') {
    const track = (url.searchParams.get('track') || '').trim();
    const artist = (url.searchParams.get('artist') || '').trim();
    const dur = Number(url.searchParams.get('dur') || 0);
    if (!track) return json(res, { error: 'Track vazia' }, 400, req);
    const out = await fetchLyrics(track, artist, dur);
    return json(res, out, 200, req);
  }
  if (p === '/api/stream') {
    const original = url.searchParams.get('url') || '';
    const title = url.searchParams.get('title') || '';
    const artist = url.searchParams.get('artist') || '';
    const dur = Number(url.searchParams.get('dur') || 0);
    const fresh = url.searchParams.get('fresh') === '1';
    if (!original && !title) return json(res, { error: 'URL vazio' }, 400);
    const ok = (streamUrl) => json(res, { url: original, stream_url: streamUrl, title, uploader: artist, duration: 0, duration_str: '--:--', thumbnail: '' });
    /* CATÁLOGO PRÓPRIO: só toca o que está na biblioteca local. */
    if (original && (isDirectLicensed(original) || isAudioUrl(original) ||
        original.startsWith('/catalog/audio/') || original.startsWith('/audio/'))) return ok(original);
    /* YouTube no APK: devolve um stream de áudio direto para o player do serviço Android;
       o iframe oficial permanece apenas no caminho do browser. */
    const isYt = /youtube\.com|youtu\.be/i.test(original);
    if (isYt) {
      const vid = ytIdFromUrl(original);
      if (!vid) return ok('');
      if (fresh) { try { ytStreamCache.delete(vid); } catch (e) {} }
      let direct = '';
      try { direct = await resolveYoutubeStream(vid); } catch (e) { direct = ''; }
      if (!direct) {
        const q = (title + ' ' + artist).trim();
        if (q) { try { direct = await pickYoutubeByDuration(q, dur); } catch (e) { direct = ''; } }
      }
      return ok(direct || '');
    }
    /* URL desconhecida/sem ficheiro: não há fallback externo (nada de resultados aleatórios) */
    return ok(/^https?:\/\//i.test(original) ? original : '');
  }
  if (p === '/api/proxy-audio') {
    const target = url.searchParams.get('url') || '';
    if (!target) return json(res, { error: 'URL vazio' }, 400);
    try {
      const headers = { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36', Referer: 'https://www.youtube.com/', Origin: 'https://www.youtube.com' };
      if (req.headers.range) headers.Range = req.headers.range;
      const up = await fetch(target, { headers });
      if (!up.ok && up.status !== 206) return json(res, { error: 'Upstream ' + up.status }, 502);
      const rh = { 'Accept-Ranges': 'bytes', 'Cache-Control': 'public, max-age=86400', 'Access-Control-Allow-Origin': '*' };
      ['content-type', 'content-length', 'content-range'].forEach((h) => { const v = up.headers.get(h); if (v) rh[h === 'content-type' ? 'Content-Type' : h === 'content-length' ? 'Content-Length' : 'Content-Range'] = v; });
      res.writeHead(up.status, rh);
      if (up.body) for await (const chunk of up.body) { if (res.destroyed) break; res.write(chunk); }
      if (!res.destroyed) res.end();
    } catch (e) { console.error('[proxy]', e.message); if (!res.headersSent) json(res, { error: String(e) }, 502); else res.destroy(); }
    return;
  }
  return false; // não é API
}

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.webp': 'image/webp',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.m4a': 'audio/mp4',
};

const IMMUTABLE = new Set(['bundle.js', 'styles.css', 'links.js', 'player-bridge.js', 'toc_slogan_5.png']);
const MEDIA_EXT = new Set(['.mp3', '.wav', '.ogg', '.m4a', '.mp4', '.webm', '.aac', '.flac']);

function send(res, code, body, type, req, cache) {
  const buf = Buffer.isBuffer(body) ? body : Buffer.from(body);
  sendRaw(res, code, buf, type, req, cache);
}

/* HTTP Range: essencial para MP3 grandes (seek/streaming no browser, sobretudo iOS) */
function parseRange(header, size) {
  const m = /^bytes=(\d*)-(\d*)$/.exec(String(header || '').trim());
  if (!m) return null;
  let start = m[1] === '' ? null : parseInt(m[1], 10);
  let end = m[2] === '' ? null : parseInt(m[2], 10);
  if (start == null && end == null) return null;
  if (start == null) {
    const n = Math.min(end, size);
    start = size - n;
    end = size - 1;
  } else if (end == null || end >= size) {
    end = size - 1;
  }
  if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start >= size || end < start) return { invalid: true };
  return { start, end };
}
function streamFile(req, res, file, st, ext, cache) {
  const headers = {
    'Content-Type': TYPES[ext] || 'application/octet-stream',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'Permissions-Policy': 'media=(self)',
    'Accept-Ranges': 'bytes',
    'Cache-Control': cache || 'public, max-age=86400',
  };
  const r = req.headers.range ? parseRange(req.headers.range, st.size) : null;
  if (r && r.invalid) {
    headers['Content-Range'] = 'bytes */' + st.size;
    res.writeHead(416, headers);
    return res.end();
  }
  if (r) {
    headers['Content-Range'] = 'bytes ' + r.start + '-' + r.end + '/' + st.size;
    headers['Content-Length'] = r.end - r.start + 1;
    res.writeHead(206, headers);
    if (req.method === 'HEAD') return res.end();
    const s = fs.createReadStream(file, { start: r.start, end: r.end });
    s.on('error', () => { try { res.destroy(); } catch (e) {} });
    return s.pipe(res);
  }
  headers['Content-Length'] = st.size;
  res.writeHead(200, headers);
  if (req.method === 'HEAD') return res.end();
  const s = fs.createReadStream(file);
  s.on('error', () => { try { res.destroy(); } catch (e) {} });
  s.pipe(res);
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://x');
    const p = decodeURIComponent(url.pathname);

    // Healthcheck Render
    if (p === '/healthz' || p === '/health') return send(res, 200, 'ok', 'text/plain; charset=utf-8');

    // Digital Asset Links: o Chrome Android usa para confirmar a app nativa instalada
    if (p === '/.well-known/assetlinks.json') {
      const links = [{
        relation: ['delegate_permission/common.handle_all_urls'],
        target: {
          namespace: 'android_app',
          package_name: 'ao.toc.app',
          sha256_cert_fingerprints: [
            '4C:E4:56:31:0B:04:04:AE:35:A6:C0:95:98:74:E1:BC:BF:4A:8B:0A:65:9B:27:89:2C:5A:9C:E1:80:3A:CD:CE'
          ]
        }
      }];
      return send(res, 200, JSON.stringify(links), 'application/json; charset=utf-8', req, 'public, max-age=3600');
    }

    // APK Android mais recente (mesmo esquema da APlaca: /download/android -> GitHub Releases)
    if (p === '/download/android') {
      res.writeHead(302, { Location: 'https://github.com/kaka8Rq5Lp/Toc/releases/latest/download/Toc.apk', 'Cache-Control': 'no-store' });
      return res.end();
    }

    // API real (busca/stream/proxy) — estrutura copiada do toca_web
    if (p.startsWith('/api/')) {
      try { const handled = await handleApi(req, res, url, p); if (handled !== false) return; }
      catch (e) { console.error('[api]', e); return json(res, { error: String(e) }, 500); }
      return json(res, { error: 'Rota API desconhecida' }, 404);
    }

    // Áudio indexado na DB local: /catalog/audio/<id> (Range/seek; nunca expõe caminhos)
    if (p.startsWith('/catalog/audio/')) {
      await catalogReady;
      const raw = p.slice('/catalog/audio/'.length);
      const id = raw.replace(/\.[a-z0-9]{1,5}$/i, '');
      const track = TOC_USE_DB && TOC_DB ? TOC_DB.byId(id) : null;
      if (track && track.audio_path) {
        if (/^https?:\/\//i.test(track.audio_path)) {
          res.writeHead(302, { Location: track.audio_path });
          return res.end();
        }
        return fs.stat(track.audio_path, (err, st) => {
          if (err || !st.isFile()) return send(res, 404, 'not found', 'text/plain; charset=utf-8', req);
          streamFile(req, res, track.audio_path, st, path.extname(track.audio_path).toLowerCase(), 'public, max-age=86400');
        });
      }
      /* não está na DB -> segue para ficheiro estático normal */
    }

    // Resolve ficheiro
    let rel = p === '/' ? 'index.html' : p.replace(/^\/+/, '');
    rel = path.normalize(rel).replace(/^(\.\.(\/|\\|$))+/, '');
    let file = path.join(ROOT, rel);

    const notFoundOrSpa = () => {
      /* áudio/media em falta NUNCA deve cair no index.html (o player recebia HTML) */
      const extP = path.extname(p).toLowerCase();
      const isMediaPath = MEDIA_EXT.has(extP) || p.startsWith('/catalog/');
      const wantsHtml = /text\/html/i.test(String(req.headers.accept || '')) && !path.extname(p) && !isMediaPath;
      if (!wantsHtml) return send(res, 404, 'not found', 'text/plain; charset=utf-8', req);
      fs.readFile(path.join(ROOT, 'index.html'), (err3, idx) => {
        if (err3) return send(res, 404, 'not found', 'text/plain; charset=utf-8', req);
        sendRaw(res, 200, idx, 'text/html; charset=utf-8', req, 'no-cache');
      });
    };
    const serveStaticFile = (st) => {
      const ext = path.extname(file).toLowerCase();
      const base = path.basename(file);
      const cache = base === 'index.html' || ext === '.html' || base === 'sw.js' || ext === '.webmanifest'
        ? 'no-cache'
        : IMMUTABLE.has(base)
          ? 'public, max-age=31536000, immutable'
          : MEDIA_EXT.has(ext) ? 'public, max-age=86400' : 'public, max-age=3600';
      if (MEDIA_EXT.has(ext)) return streamFile(req, res, file, st, ext, cache);
      fs.readFile(file, (err2, data) => {
        if (err2) return notFoundOrSpa();
        sendRaw(res, 200, data, TYPES[ext] || 'application/octet-stream', req, cache);
      });
    };

    fs.stat(file, (err, st) => {
      if (!err && st.isDirectory()) {
        file = path.join(file, 'index.html');
        return fs.stat(file, (errD, stD) => {
          if (errD) return notFoundOrSpa();
          serveStaticFile(stD);
        });
      }
      if (err) return notFoundOrSpa();
      serveStaticFile(st);
    });
  } catch (e) {
    send(res, 500, 'error', 'text/plain; charset=utf-8', req);
  }
});

server.listen(PORT, '0.0.0.0', () => {
  console.log('TOC a ouvir em :' + PORT);
  /* Keepalive: o cron do GitHub Actions é instável (buracos de horas) e o Render
     free dorme aos 15 min sem tráfego. Self-ping inbound a /healthz a cada 10 min
     mantém-no acordado enquanto o processo está vivo; o workflow fica de backup. */
  const selfBase = String(process.env.RENDER_EXTERNAL_URL || 'https://toc-l8np.onrender.com').replace(/\/+$/, '');
  const selfUrl = selfBase + '/healthz';
  const ping = async () => {
    try {
      const r = await fetch(selfUrl, { signal: AbortSignal.timeout(30000) });
      if (!r.ok) console.error('[keepalive] ' + selfUrl + ' status ' + r.status);
    } catch (e) {
      console.error('[keepalive] ' + selfUrl + ' ' + (e && e.message ? e.message : e));
    }
  };
  setTimeout(ping, 60 * 1000);
  setInterval(ping, 10 * 60 * 1000);
});
