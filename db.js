/* TOC — camada de base de dados local (SQLite embutido no Node, zero servidor). */
const fs = require('fs');
const path = require('path');

const SCHEMA = `
CREATE TABLE IF NOT EXISTS tracks (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL DEFAULT '',
  artist TEXT NOT NULL DEFAULT '',
  album TEXT NOT NULL DEFAULT '',
  duration INTEGER NOT NULL DEFAULT 0,
  cover TEXT NOT NULL DEFAULT '',
  audio_path TEXT NOT NULL,
  tags TEXT NOT NULL DEFAULT '[]',
  hash TEXT NOT NULL DEFAULT '',
  size INTEGER NOT NULL DEFAULT 0,
  mtime INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE UNIQUE INDEX IF NOT EXISTS tracks_hash_uq ON tracks(hash) WHERE hash <> '';
CREATE INDEX IF NOT EXISTS tracks_artist_title ON tracks(artist COLLATE NOCASE, title COLLATE NOCASE);
CREATE INDEX IF NOT EXISTS tracks_album ON tracks(album COLLATE NOCASE);

CREATE VIRTUAL TABLE IF NOT EXISTS tracks_fts USING fts5(
  title, artist, album, tags,
  content='tracks', content_rowid='rowid',
  tokenize='unicode61 remove_diacritics 2'
);

CREATE TRIGGER IF NOT EXISTS tracks_ai AFTER INSERT ON tracks BEGIN
  INSERT INTO tracks_fts(rowid, title, artist, album, tags)
  VALUES (new.rowid, new.title, new.artist, new.album, new.tags);
END;

CREATE TRIGGER IF NOT EXISTS tracks_ad AFTER DELETE ON tracks BEGIN
  INSERT INTO tracks_fts(tracks_fts, rowid, title, artist, album, tags)
  VALUES ('delete', old.rowid, old.title, old.artist, old.album, old.tags);
END;

CREATE TRIGGER IF NOT EXISTS tracks_au AFTER UPDATE ON tracks BEGIN
  INSERT INTO tracks_fts(tracks_fts, rowid, title, artist, album, tags)
  VALUES ('delete', old.rowid, old.title, old.artist, old.album, old.tags);
  INSERT INTO tracks_fts(rowid, title, artist, album, tags)
  VALUES (new.rowid, new.title, new.artist, new.album, new.tags);
END;
`;

function parseTags(v) {
  if (Array.isArray(v)) return v;
  if (!v) return [];
  try {
    const a = JSON.parse(v);
    return Array.isArray(a) ? a : [];
  } catch (e) {
    return String(v).split(/[,;]/).map((s) => s.trim()).filter(Boolean);
  }
}

function mapRow(r) {
  if (!r) return null;
  return {
    id: String(r.id || ''),
    title: r.title || 'Sem título',
    artist: r.artist || '',
    album: r.album || '',
    duration: Number(r.duration) || 0,
    cover: r.cover || '',
    audio_path: r.audio_path || '',
    tags: parseTags(r.tags),
    hash: r.hash || '',
    size: Number(r.size) || 0,
    mtime: Number(r.mtime) || 0,
  };
}

/* Query FTS5: cada palavra vira prefixo ("pal"*), ligadas por AND. */
function ftsQuery(q) {
  const tokens = String(q || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
  return tokens.map((t) => '"' + t.replace(/"/g, '""') + '"*').join(' AND ');
}

function openDb(file) {
  const { DatabaseSync } = require('node:sqlite');
  const dir = path.dirname(file);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA synchronous = NORMAL;');
  db.exec('PRAGMA temp_store = MEMORY;');
  db.exec(SCHEMA);

  try {
    const fc = db.prepare('SELECT count(*) AS n FROM tracks_fts').get().n;
    const tc = db.prepare('SELECT count(*) AS n FROM tracks').get().n;
    if (fc !== tc) db.exec("INSERT INTO tracks_fts(tracks_fts) VALUES('rebuild');");
  } catch (e) {
    console.error('[db] fts rebuild:', e.message);
  }

  const stmts = {
    count: db.prepare('SELECT count(*) AS n FROM tracks'),
    byHash: db.prepare('SELECT * FROM tracks WHERE hash = ? AND hash <> \'\' LIMIT 1'),
    byId: db.prepare('SELECT * FROM tracks WHERE id = ? LIMIT 1'),
    all: db.prepare('SELECT * FROM tracks ORDER BY artist COLLATE NOCASE, title COLLATE NOCASE LIMIT ? OFFSET ?'),
    search: db.prepare(
      'SELECT t.* FROM tracks_fts f JOIN tracks t ON t.rowid = f.rowid ' +
      'WHERE tracks_fts MATCH ? ORDER BY ' +
      'CASE WHEN lower(t.title) = lower(?) THEN 0 WHEN lower(t.artist) = lower(?) THEN 1 ELSE 2 END, ' +
      'f.rank, t.artist COLLATE NOCASE, t.title COLLATE NOCASE LIMIT ? OFFSET ?'
    ),
    insert: db.prepare(
      'INSERT INTO tracks (id,title,artist,album,duration,cover,audio_path,tags,hash,size,mtime) ' +
      'VALUES (?,?,?,?,?,?,?,?,?,?,?)'
    ),
    update: db.prepare(
      'UPDATE tracks SET title=?, artist=?, album=?, duration=?, cover=?, audio_path=?, tags=?, size=?, mtime=? WHERE id=?'
    ),
    setHash: db.prepare('UPDATE tracks SET hash=?, size=?, mtime=? WHERE id=?'),
  };

  function normalize(t) {
    return {
      id: String(t.id || ''),
      title: String(t.title || 'Sem título'),
      artist: String(t.artist || ''),
      album: String(t.album || ''),
      duration: Math.max(0, Math.round(Number(t.duration) || 0)),
      cover: String(t.cover || ''),
      audio_path: String(t.audio_path || ''),
      tags: parseTags(t.tags),
      hash: String(t.hash || ''),
      size: Math.max(0, Number(t.size) || 0),
      mtime: Math.max(0, Number(t.mtime) || 0),
    };
  }

  const api = {
    file,
    count() {
      return stmts.count.get().n;
    },
    byHash(hash) {
      return mapRow(stmts.byHash.get(String(hash || '')));
    },
    byId(id) {
      return mapRow(stmts.byId.get(String(id || '')));
    },
    list(limit, offset) {
      limit = Math.max(1, Math.min(Number(limit) || 100, 5000));
      offset = Math.max(0, Number(offset) || 0);
      return stmts.all.all(limit, offset).map(mapRow);
    },
    search(q, limit, offset) {
      limit = Math.max(1, Math.min(Number(limit) || 40, 500));
      offset = Math.max(0, Number(offset) || 0);
      const fq = ftsQuery(q);
      if (!fq) return this.list(limit, offset);
      try {
        return stmts.search.all(fq, String(q || '').trim(), String(q || '').trim(), limit, offset).map(mapRow);
      } catch (e) {
        console.error('[db] search:', e.message);
        return [];
      }
    },
    insert(track) {
      const t = normalize(track);
      if (!t.id) throw new Error('track sem id');
      stmts.insert.run(
        t.id, t.title, t.artist, t.album, t.duration, t.cover,
        t.audio_path, JSON.stringify(t.tags), t.hash, t.size, t.mtime
      );
      return t;
    },
    update(track) {
      const t = normalize(track);
      stmts.update.run(
        t.title, t.artist, t.album, t.duration, t.cover, t.audio_path,
        JSON.stringify(t.tags), t.size, t.mtime, t.id
      );
      return t;
    },
    setHash(id, hash, size, mtime) {
      stmts.setHash.run(String(hash || ''), Number(size) || 0, Number(mtime) || 0, String(id));
    },
    upsert(track) {
      const t = normalize(track);
      if (t.hash) {
        const existing = api.byHash(t.hash);
        if (existing && existing.id !== t.id) return { track: existing, action: 'duplicate' };
      }
      const existing = t.id ? api.byId(t.id) : null;
      if (existing) {
        api.update(t);
        return { track: t, action: 'updated' };
      }
      api.insert(t);
      return { track: t, action: 'inserted' };
    },
    close() {
      try { db.close(); } catch (e) {}
    },
  };
  return api;
}

module.exports = { openDb, ftsQuery };
