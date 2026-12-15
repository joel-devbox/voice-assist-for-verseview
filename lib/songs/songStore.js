'use strict';

/**
 * Read-only access to VerseVIEW's song database (vvdata\songs\songs.db, table `sm`).
 * The file is copied to the local cache first, like the Bible databases, so VerseVIEW's own lock never matters.
 */

const { DatabaseSync } = require('node:sqlite');
const fs = require('node:fs');
const path = require('node:path');

function findSongsDb() {
  const appData = process.env.APPDATA || '';
  for (const dir of ['VerseVIEW11', 'VerseVIEW10', 'VerseVIEW']) {
    const p = path.join(appData, dir, 'vvdata', 'songs', 'songs.db');
    if (fs.existsSync(p)) return p;
  }
  return null;
}

let db = null;

function open() {
  if (db) return db;
  const src = process.env.VV_SONGS_DB || findSongsDb();
  if (!src || !fs.existsSync(src)) return null;
  const cacheDir = process.env.LOCALAPPDATA ? require('./../appPaths').cacheDir() : path.dirname(src);
  const dst = path.join(cacheDir, 'songs.db');
  try {
    if (!fs.existsSync(dst) || fs.statSync(dst).size !== fs.statSync(src).size) fs.copyFileSync(src, dst);
  } catch (err) {
    if (!fs.existsSync(dst)) return null;
  }
  db = new DatabaseSync(dst, { readOnly: true });
  return db;
}

const COLS = 'id, name, title2, cat, subcat, lyrics, lyrics2, slideseq';

function rowToSong(r) {
  return r ? { id: r.id, name: r.name, title: r.title2 || r.name, cat: r.cat, subcat: r.subcat, lyrics: r.lyrics || '', lyrics2: r.lyrics2 || '', slideseq: r.slideseq || '' } : null;
}

function getSong(id) {
  const d = open();
  return d ? rowToSong(d.prepare(`SELECT ${COLS} FROM sm WHERE id = ?`).get(Number(id))) : null;
}

/** The songbook number the operators use (the `subcat` column); optionally limited to a category. */
function getSongByNumber(number, cat = 'VV Malayalam 2021') {
  const d = open();
  return d ? rowToSong(d.prepare(`SELECT ${COLS} FROM sm WHERE subcat = ? AND cat = ? LIMIT 1`).get(String(number), cat)) : null;
}

/** Songs of a category (e.g. 'VV Malayalam 2021'), optionally only those with at least `minSlides` slides. */
function songsInCategory(cat, { minSlides = 0, limit = 100000 } = {}) {
  const d = open();
  if (!d) return [];
  const rows = d.prepare(`SELECT ${COLS} FROM sm WHERE cat = ? LIMIT ?`).all(cat, limit).map(rowToSong);
  return minSlides ? rows.filter((s) => s.lyrics.split('<slide>').length - 1 >= minSlides) : rows;
}

function searchSongs(text, limit = 20) {
  const d = open();
  if (!d) return [];
  const like = `%${String(text || '').replace(/[%_]/g, '')}%`;
  return d.prepare(`SELECT ${COLS} FROM sm WHERE name LIKE ? OR title2 LIKE ? OR subcat = ? LIMIT ?`).all(like, like, String(text || ''), limit).map(rowToSong);
}

module.exports = { getSong, getSongByNumber, songsInCategory, searchSongs, open };
