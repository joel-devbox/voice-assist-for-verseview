const { DatabaseSync } = require('node:sqlite');
const fs = require('node:fs');
const path = require('node:path');
const { BOOK_NAMES, isValidChapterVerse } = require('./bibleStructure');

function detectVerseViewDataDir() {
  const appData = process.env.APPDATA || '';
  const localAppData = process.env.LOCALAPPDATA || '';
  const candidates = [
    path.join(appData, 'VerseVIEW11', 'vvdata'),
    path.join(appData, 'VerseVIEW10', 'vvdata'),
    path.join(appData, 'VerseVIEW', 'vvdata'),
    path.join(localAppData, 'VerseVIEW11', 'vvdata'),
    path.join(localAppData, 'VerseVIEW10', 'vvdata'),
  ];
  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, 'bible', 'version.json'))) {
      // Check if config.json redirects to a custom appDataFolder
      try {
        const cfgPath = path.join(dir, 'config', 'config.json');
        if (fs.existsSync(cfgPath)) {
          const parsed = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
          const cfg = Array.isArray(parsed.configuration) ? parsed.configuration[0] : null;
          if (cfg && cfg.appDataFolder && fs.existsSync(path.join(cfg.appDataFolder, 'bible', 'version.json'))) {
            return cfg.appDataFolder;
          }
        }
      } catch {
        // fall back to dir
      }
      return dir;
    }
  }
  return path.join(appData, 'VerseVIEW10', 'vvdata');
}

const VV_DATA_DIR = detectVerseViewDataDir();
const VV_BIBLE_DIR = path.join(VV_DATA_DIR, 'bible');
const VV_CONFIG_PATH = path.join(VV_DATA_DIR, 'config', 'config.json');

const BUNDLED_DATA_DIR = path.join(__dirname, '..', 'data');
// Store SQLite cache on fast local SSD (%LOCALAPPDATA%) so launches never stall on cloud/network drives
const CACHE_DIR = process.env.LOCALAPPDATA
  ? require('./appPaths').cacheDir()
  : BUNDLED_DATA_DIR;

function isEnglishVersion(v) {
  if (!v) return false;
  const name = String(v.name || '').toLowerCase();
  const file = String(v.file || '').toLowerCase();
  return file === 'kjv.db' || /\b(english|kjv|nkjv|niv|esv|nlt|nasb|asv|amp|web|csb|rsv)\b/.test(name);
}

function resolveVersionEntry(versions, rawVal) {
  if (rawVal === undefined || rawVal === null || rawVal === '') return null;
  const idx = Number(rawVal);
  if (Number.isInteger(idx) && idx >= 0 && idx < versions.length) {
    return versions[idx];
  }
  const low = String(rawVal).toLowerCase().trim();
  return versions.find((v) => String(v.name || '').toLowerCase() === low || String(v.file || '').toLowerCase() === low) || null;
}

class BibleStore {
  constructor() {
    this.dbs = {};
    this.versions = [];
    this.primaryVersionName = 'English (KJV)';
    this.secondaryVersionName = null;
    this.englishBooks = [];
    this.malayalamBooks = []; // Secondary Bible book names (Malayalam, Tamil, Hindi, Spanish, etc. — auto-detected from VerseVIEW config)
    this.verseMap = new Map(); // "bookNum:chNum:verseNum" -> { en, ml }
    this.hasLoadedDb = false;
    this.initialized = false;
  }

  _readVerseViewConfig() {
    try {
      if (!fs.existsSync(VV_CONFIG_PATH)) return null;
      const parsed = JSON.parse(fs.readFileSync(VV_CONFIG_PATH, 'utf8'));
      return Array.isArray(parsed.configuration) ? parsed.configuration[0] : null;
    } catch {
      return null;
    }
  }

  init() {
    if (this.initialized) return;
    fs.mkdirSync(CACHE_DIR, { recursive: true });

    const versionJsonPath = path.join(VV_BIBLE_DIR, 'version.json');
    if (fs.existsSync(versionJsonPath)) {
      try {
        const raw = fs.readFileSync(versionJsonPath, 'utf8');
        const parsed = JSON.parse(raw);
        this.versions = parsed.version || [];
      } catch {
        this.versions = [];
      }
    }

    // Auto-detect Primary (English) and Secondary Bible from VerseVIEW's own config.json
    const vvCfg = this._readVerseViewConfig();
    const onlyPrimary = Boolean(vvCfg && (vvCfg.singleVersion === true || vvCfg.BibleDisplayOnlyPrimary === true));
    const cfgV1 = vvCfg ? resolveVersionEntry(this.versions, vvCfg.version1) : null;
    const cfgV2 = vvCfg ? resolveVersionEntry(this.versions, vvCfg.version2) : null;

    let primaryVer = null;
    if (isEnglishVersion(cfgV1)) primaryVer = cfgV1;
    else if (isEnglishVersion(cfgV2)) primaryVer = cfgV2;
    else primaryVer = this.versions.find((v) => v.file === 'kjv.db') || this.versions.find(isEnglishVersion) || cfgV1 || null;

    let secondaryVer = null;
    if (!onlyPrimary) {
      if (cfgV2 && (!primaryVer || cfgV2.file !== primaryVer.file)) secondaryVer = cfgV2;
      else if (cfgV1 && (!primaryVer || cfgV1.file !== primaryVer.file)) secondaryVer = cfgV1;
      else if (!vvCfg) secondaryVer = this.versions.find((v) => v.file === 'municode.db') || null;
    }

    const primaryFile = (primaryVer && primaryVer.file) || 'kjv.db';
    const secondaryFile = secondaryVer && secondaryVer.file ? secondaryVer.file : (!vvCfg && !this.versions.length ? 'municode.db' : null);

    this.primaryVersionName = (primaryVer && primaryVer.name) || 'English (KJV)';
    this.secondaryVersionName = (secondaryVer && secondaryVer.name) || null;

    if (primaryVer && Array.isArray(primaryVer.booknames)) {
      this.englishBooks = primaryVer.booknames.map((b) => b.trim());
    }
    if (secondaryVer && Array.isArray(secondaryVer.booknames)) {
      this.malayalamBooks = secondaryVer.booknames.map((b) => b.trim());
    }

    this.dbs.en = this._openCachedDb(primaryFile);
    this.dbs.ml = secondaryFile ? this._openCachedDb(secondaryFile) : null;

    // Fallback book names from DB configuration table if version.json was missing
    if (this.englishBooks.length === 0 && this.dbs.en) {
      this.englishBooks = this._readBookNamesFromDb(this.dbs.en);
    }
    if (this.malayalamBooks.length === 0 && this.dbs.ml) {
      this.malayalamBooks = this._readBookNamesFromDb(this.dbs.ml);
    }

    // Preload all verses into RAM for <1ms lookup
    if (this.dbs.en) {
      this.hasLoadedDb = true;
      for (const r of this.dbs.en.prepare('SELECT bookNum, chNum, verseNum, word FROM words').all()) {
        this.verseMap.set(`${r.bookNum}:${r.chNum}:${r.verseNum}`, { en: r.word, ml: '' });
      }
    }
    if (this.dbs.ml) {
      for (const r of this.dbs.ml.prepare('SELECT bookNum, chNum, verseNum, word FROM words').all()) {
        const k = `${r.bookNum}:${r.chNum}:${r.verseNum}`;
        const existing = this.verseMap.get(k);
        if (existing) existing.ml = r.word;
        else this.verseMap.set(k, { en: '', ml: r.word });
      }
    }

    this.initialized = true;
  }

  _openCachedDb(filename) {
    const vvSrc = path.join(VV_BIBLE_DIR, filename);
    const bundledSrc = path.join(BUNDLED_DATA_DIR, filename);
    const src = fs.existsSync(vvSrc) ? vvSrc : bundledSrc;
    const dst = path.join(CACHE_DIR, filename);

    if (fs.existsSync(src)) {
      try {
        const srcStat = fs.statSync(src);
        const needCopy =
          !fs.existsSync(dst) || fs.statSync(dst).size !== srcStat.size;
        if (needCopy) {
          fs.copyFileSync(src, dst);
        }
      } catch (err) {
        if (!fs.existsSync(dst)) {
          console.warn(`[BibleStore] Could not copy ${filename}: ${err.message}`);
          return null;
        }
      }
    }

    if (!fs.existsSync(dst)) {
      console.warn(`[BibleStore] Database not found: ${dst}`);
      return null;
    }

    return new DatabaseSync(dst, { readOnly: true });
  }

  _readBookNamesFromDb(db) {
    try {
      const row = db.prepare('SELECT booknames FROM configuration LIMIT 1').get();
      if (!row || !row.booknames) return [];
      const arr = JSON.parse(`[${row.booknames}]`);
      return arr.map((b) => String(b).trim());
    } catch {
      return [];
    }
  }

  getBookNames(bookNum) {
    const idx = bookNum - 1;
    let en = this.englishBooks[idx] || BOOK_NAMES[idx] || `Book ${bookNum}`;
    // Use singular "Psalm" for chapter/verse display even if a fallback DB table has "Psalms"
    if (bookNum === 19 && /^psalms$/i.test(en)) en = 'Psalm';
    return {
      bookNum,
      englishBook: en,
      malayalamBook: this.malayalamBooks[idx] || '',
    };
  }

  getVerse(bookNum, chNum, verseNum) {
    this.init();
    const entry = this.verseMap.get(`${bookNum}:${chNum}:${verseNum}`);
    if (!entry) {
      // Structural fallback when no local VerseVIEW SQLite DB is installed (e.g. CI runners)
      if (!this.hasLoadedDb && isValidChapterVerse(bookNum, chNum, verseNum)) {
        const names = this.getBookNames(bookNum);
        return {
          ...names,
          chNum,
          verseNum,
          reference: `${names.englishBook} ${chNum}:${verseNum}`,
          malayalamReference: '',
          englishText: '',
          malayalamText: '',
        };
      }
      return null;
    }
    const names = this.getBookNames(bookNum);
    return {
      ...names,
      chNum,
      verseNum,
      reference: `${names.englishBook} ${chNum}:${verseNum}`,
      malayalamReference: names.malayalamBook
        ? `${names.malayalamBook} ${chNum}:${verseNum}`
        : '',
      englishText: entry.en,
      malayalamText: entry.ml,
    };
  }

  searchByText(query, limit = 5) {
    this.init();
    const cleaned = (query || '').trim();
    if (cleaned.length < 18 || cleaned.split(/\s+/).length < 4) return [];

    // Choose DB based on presence of Malayalam Unicode characters (\u0D00-\u0D7F)
    const isMalayalam = /[\u0D00-\u0D7F]/.test(cleaned);
    const primaryDb = isMalayalam ? this.dbs.ml : this.dbs.en;
    if (!primaryDb) return [];

    // Try exact substring match first
    const rows = primaryDb
      .prepare(
        'SELECT bookNum, chNum, verseNum FROM words WHERE word LIKE ? LIMIT ?'
      )
      .all(`%${cleaned}%`, limit);

    if (rows.length > 0) {
      return rows
        .map((r) => this.getVerse(r.bookNum, r.chNum, r.verseNum))
        .filter(Boolean);
    }

    const STOP_WORDS = new Set([
      'the', 'and', 'for', 'are', 'but', 'not', 'you', 'all', 'can', 'had', 'her', 'was', 'one', 'our', 'out',
      'that', 'have', 'with', 'this', 'from', 'they', 'were', 'been', 'said', 'over', 'last', 'years', 'your',
      'will', 'shall', 'into', 'unto', 'them', 'when', 'what', 'there', 'their', 'which', 'about', 'would',
      'could', 'should', 'these', 'those', 'also', 'just', 'only', 'some', 'more', 'very', 'much', 'many',
      'such', 'here', 'then', 'than', 'who', 'him', 'his', 'she', 'has', 'did', 'does', 'doing', 'being',
      'losing', 'told', 'going', 'know', 'think', 'like', 'want', 'make', 'look', 'come', 'take', 'see',
    ]);

    // Fallback: sliding 4-content-word window to avoid false positives on casual speech
    const tokens = cleaned
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s\u0D00-\u0D7F]/gu, ' ')
      .split(/\s+/)
      .filter((t) => t.length >= 4 && !STOP_WORDS.has(t));

    if (tokens.length < 4) return [];

    for (let i = Math.max(0, tokens.length - 4); i >= 0; i--) {
      const win = tokens.slice(i, i + 4);
      if (win.length < 4) continue;
      const where = win.map(() => 'word LIKE ?').join(' AND ');
      const params = [...win.map((t) => `%${t}%`), limit];
      const winRows = primaryDb
        .prepare(`SELECT bookNum, chNum, verseNum FROM words WHERE ${where} LIMIT ?`)
        .all(...params);
      if (winRows.length > 0) {
        return winRows
          .map((r) => this.getVerse(r.bookNum, r.chNum, r.verseNum))
          .filter(Boolean);
      }
    }

    return [];
  }
}

module.exports = new BibleStore();
