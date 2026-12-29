'use strict';

/**
 * Runtime, language-agnostic Bible Quote Matcher (char n-gram IDF inverted index).
 *
 * - Built strictly at runtime from the user's local BibleStore (kjv.db / municode.db);
 *   never shipped as a prebuilt artifact.
 * - Lazy-initialized on first query so it consumes 0 MB RAM when disabled.
 * - Context-scoped mode (active book/chapter): high precision, can confirm verse.
 * - Whole-Bible fallback: preview-only, NEVER Auto-Present; requires >= 6 words,
 *   rare n-gram sequences, and a clear margin over the 2nd-best match.
 */

const { cleanMalayalamUnicode, hasMalayalamScript, parseMalayalamNumber } = require('./malayalam');

const GRAM_LEN = 4;
const MAX_DF_RATIO = 0.025; // Drop ultra-common n-grams (>2.5% of Bible verses: "the lord said", etc.)
const MAX_QUERY_GRAMS = 48;

const EN_STOP_WORDS = new Set([
  'the', 'and', 'that', 'have', 'for', 'not', 'with', 'you', 'this', 'but', 'his', 'from',
  'they', 'say', 'her', 'she', 'will', 'one', 'all', 'would', 'there', 'their', 'what',
  'out', 'about', 'who', 'get', 'which', 'when', 'make', 'can', 'like', 'time', 'just',
  'him', 'know', 'take', 'into', 'your', 'some', 'could', 'them', 'see', 'other', 'than',
  'then', 'now', 'look', 'only', 'come', 'its', 'over', 'also', 'back', 'after', 'use',
  'two', 'how', 'our', 'work', 'well', 'way', 'even', 'new', 'want', 'because', 'any',
  'these', 'give', 'day', 'most', 'unto', 'shall', 'thy', 'thee', 'thou', 'hath', 'ye',
  'said', 'lord', 'god', 'jesus', 'christ', 'upon', 'came', 'were', 'was', 'are', 'been',
  'being', 'have', 'had', 'has', 'did', 'does', 'doing', 'saying', 'saith', 'behold',
]);

const ML_STOP_WORDS = new Set([
  'അവൻ', 'അവർ', 'അത്', 'ഇത്', 'എന്ന്', 'എന്നു', 'എന്റെ', 'നിന്റെ', 'തന്റെ', 'നമ്മുടെ',
  'നിങ്ങൾ', 'നാം', 'ഞാൻ', 'അവന്റെ', 'അവരുടെ', 'ഒരു', 'ഈ', 'ആ', 'തന്നെ', 'മാത്രം',
  'എന്നാൽ', 'എങ്കിലും', 'അപ്പോൾ', 'പിന്നെ', 'ഇങ്ങനെ', 'അങ്ങനെ', 'കൂടെ', 'വേണ്ടി',
  'കൊണ്ട്', 'നിന്ന്', 'മുതൽ', 'വരെ', 'ആയി', 'ഉണ്ട്', 'ഇല്ല', 'ആണ്', 'അല്ല',
  'പറഞ്ഞു', 'കർത്താവ്', 'ദൈവം', 'യേശു', 'ക്രിസ്തു', 'നമ്മൾ', 'എന്താണ്', 'ചെയ്യും',
  'വായിക്കുന്നു', 'പറയുന്നു', 'അതുകൊണ്ട്', 'എല്ലാവരും', 'ഇവിടെ', 'അവിടെ',
]);

const STRUCTURE_WORDS = new Set([
  'chapter', 'chapters', 'verse', 'verses', 'psalm', 'psalms', 'book',
  'അധ്യായം', 'അദ്ധ്യായം', 'അധ്യായത്തിൽ', 'അധ്യായത്തിന്റെ', 'വാക്യം', 'വാക്യങ്ങൾ', 'വാക്യമാണ്', 'വാക്യംാണ്',
  'വചനം', 'വചനത്തിൽ', 'വചനങ്ങളിൽ', 'മുതൽ', 'മുതലുള്ള', 'വരെ', 'വരെയുള്ള', 'പുസ്തകം', 'പുസ്തകത്തിൽ',
]);

function isNumberOrStructureWord(w) {
  if (/^\d+(?:st|nd|rd|th)?$/.test(w)) return true;
  if (STRUCTURE_WORDS.has(w)) return true;
  if (parseMalayalamNumber(w) !== null) return true;
  return false;
}
function normalizeForQuote(raw) {
  let s = cleanMalayalamUnicode(String(raw || ''));
  s = s.toLowerCase();
  // Keep Unicode letters and spaces
  s = s.replace(/[^\p{L}\p{M}\s]/gu, ' ').replace(/\s+/g, ' ').trim();
  return s;
}

function extractWords(normText, isMl) {
  if (!normText) return { all: [], content: [] };
  const stops = isMl ? ML_STOP_WORDS : EN_STOP_WORDS;
  const minLen = isMl ? 3 : 3;
  const all = normText.split(' ').filter(Boolean);
  const content = [];
  const seen = new Set();
  for (const w of all) {
    if (w.length < minLen) continue;
    if (stops.has(w)) continue;
    if (seen.has(w)) continue;
    seen.add(w);
    content.push(w);
  }
  return { all, content };
}

function extractWordGrams(word) {
  const grams = [];
  const chars = Array.from(word);
  if (chars.length < 3) return grams;
  if (chars.length <= GRAM_LEN) {
    grams.push(word);
    return grams;
  }
  for (let i = 0; i <= chars.length - GRAM_LEN; i++) {
    grams.push(chars.slice(i, i + GRAM_LEN).join(''));
  }
  return grams;
}

class LanguageQuoteIndex {
  constructor(lang) {
    this.lang = lang; // 'en' | 'ml'
    this.vBook = null;   // Uint8Array(N)
    this.vCh = null;     // Uint8Array(N)
    this.vVs = null;     // Uint8Array(N)
    this.vGrams = null;  // Uint16Array(N)
    this.numVerses = 0;
    this.gramMeta = new Map(); // gram -> { off, len, idf }
    this.flatPostings = null;  // single contiguous Int32Array
    this.byBook = new Map();   // bookNum -> { start, end }
    this.byChapter = new Map();// "bookNum:chapter" -> { start, end }
    this._scores = null;
    this._wordMask = null;
    this.built = false;
    this.buildMs = 0;
  }

  build(bibleStore) {
    if (this.built) return;
    const t0 = performance.now();
    const isMl = this.lang === 'ml';

    // Pass 1: count valid verses and document frequency (df) per gram (zero posting arrays!)
    const dfMap = new Map();
    const validKeys = [];
    for (const [key, entry] of bibleStore.verseMap.entries()) {
      const text = isMl ? entry.ml : entry.en;
      if (!text || text.length < 8) continue;
      const norm = normalizeForQuote(text);
      const { content } = extractWords(norm, isMl);
      if (content.length < 2) continue;
      const uniqueGrams = new Set();
      for (const w of content) {
        for (const g of extractWordGrams(w)) uniqueGrams.add(g);
      }
      if (uniqueGrams.size === 0) continue;
      validKeys.push(key);
      for (const g of uniqueGrams) {
        dfMap.set(g, (dfMap.get(g) || 0) + 1);
      }
    }

    const N = validKeys.length;
    this.numVerses = N;
    if (N === 0) { this.built = true; return; }

    this.vBook = new Uint8Array(N);
    this.vCh = new Uint8Array(N);
    this.vVs = new Uint8Array(N);
    this.vGrams = new Uint16Array(N);

    const maxDf = Math.max(50, Math.floor(N * (isMl ? MAX_DF_RATIO : 0.06)));
    let totalPostings = 0;
    const writeCursor = new Map();
    for (const [g, df] of dfMap.entries()) {
      if (df > maxDf) continue;
      const idf = Math.log((N + 1) / (df + 1)) + 1.0;
      this.gramMeta.set(g, { off: totalPostings, len: df, idf });
      writeCursor.set(g, totalPostings);
      totalPostings += df;
    }
    dfMap.clear();

    // Pass 2: fill single contiguous Int32Array (CSR format -> ~5-15 MB total!)
    this.flatPostings = new Int32Array(totalPostings);
    for (let idx = 0; idx < N; idx++) {
      const key = validKeys[idx];
      const parts = key.split(':');
      const b = Number(parts[0]);
      const c = Number(parts[1]);
      const v = Number(parts[2]);
      this.vBook[idx] = b;
      this.vCh[idx] = c;
      this.vVs[idx] = v;

      if (!this.byBook.has(b)) this.byBook.set(b, { start: idx, end: idx + 1 });
      else this.byBook.get(b).end = idx + 1;
      const ck = `${b}:${c}`;
      if (!this.byChapter.has(ck)) this.byChapter.set(ck, { start: idx, end: idx + 1 });
      else this.byChapter.get(ck).end = idx + 1;

      const entry = bibleStore.verseMap.get(key);
      const norm = normalizeForQuote(isMl ? entry.ml : entry.en);
      const { content } = extractWords(norm, isMl);
      const uniqueGrams = new Set();
      for (const w of content) {
        for (const g of extractWordGrams(w)) uniqueGrams.add(g);
      }
      this.vGrams[idx] = uniqueGrams.size;
      for (const g of uniqueGrams) {
        const cur = writeCursor.get(g);
        if (cur !== undefined) {
          this.flatPostings[cur] = idx;
          writeCursor.set(g, cur + 1);
        }
      }
    }
    writeCursor.clear();

    this._scores = new Float32Array(N);
    this._wordMask = new Uint32Array(N);
    this.built = true;
    this.buildMs = Math.round((performance.now() - t0) * 10) / 10;
  }

  search(rawText, { contextBookNum = null, contextChapter = null, contextVerse = null, strictFallback = false } = {}) {
    if (!this.built || this.numVerses === 0) return null;
    const isMl = this.lang === 'ml';
    const norm = normalizeForQuote(rawText);
    const { all, content } = extractWords(norm, isMl);
    if (content.length < 2) return null;

    const gramInfo = [];
    const seenGram = new Set();
    const maxWords = Math.min(content.length, 30);
    for (let wi = 0; wi < maxWords; wi++) {
      for (const g of extractWordGrams(content[wi])) {
        if (seenGram.has(g)) continue;
        const meta = this.gramMeta.get(g);
        if (!meta) continue;
        seenGram.add(g);
        gramInfo.push({ meta, wi });
      }
    }
    if (gramInfo.length < 3) return null;

    gramInfo.sort((a, b) => a.meta.len - b.meta.len);
    const qGrams = gramInfo.slice(0, MAX_QUERY_GRAMS);

    if (contextBookNum) {
      const ctxMatch = this._scoreSubset(qGrams, contextBookNum, contextChapter, content.length, contextVerse);
      if (ctxMatch) return ctxMatch;
    }

    // 2. Whole-Bible fallback: STRICTLY preview-only, NEVER Auto-Present
    //    Exclude ordinal-only / number-only / scripture-structure-only utterances
    const lexicalContent = content.filter((w) => !isNumberOrStructureWord(w));
    if (all.length < 6 || lexicalContent.length < 3) return null;
    const lexSet = new Set(lexicalContent);
    const lexGrams = gramInfo.filter((g) => lexSet.has(content[g.wi])).slice(0, MAX_QUERY_GRAMS);
    if (lexGrams.length < 3) return null;
    return this._scoreWholeBible(lexGrams, isMl, strictFallback);
  }

  _isAdj(idA, idB) {
    return this.vBook[idA] === this.vBook[idB] && this.vCh[idA] === this.vCh[idB] && Math.abs(this.vVs[idA] - this.vVs[idB]) <= 1;
  }

  _scoreSubset(qGrams, bookNum, chapter, contentWordCount, contextVerse = null) {
    const span = chapter ? this.byChapter.get(`${bookNum}:${chapter}`) : this.byBook.get(bookNum);
    if (!span) return null;

    const minId = span.start;
    const maxId = span.end - 1;
    const scores = this._scores;
    const wordMask = this._wordMask;
    const fp = this.flatPostings;
    const touched = [];

    for (const q of qGrams) {
      const start = q.meta.off;
      const end = start + q.meta.len;
      let lo = start;
      let hi = end;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (fp[mid] < minId) lo = mid + 1;
        else hi = mid;
      }
      const bit = 1 << (q.wi & 31);
      const wIdf = q.meta.idf;
      for (let k = lo; k < end; k++) {
        const id = fp[k];
        if (id > maxId) break;
        if (this.vBook[id] !== bookNum || (chapter && this.vCh[id] !== chapter)) continue;
        if (scores[id] === 0) touched.push(id);
        scores[id] += wIdf;
        wordMask[id] |= bit;
      }
    }

    let bestId = -1;
    let bestScore = 0;
    let bestWords = 0;
    let secondScore = 0;

    for (const id of touched) {
      const wCount = _popcnt32(wordMask[id]);
      const normScore = scores[id] / Math.sqrt(Math.max(4, this.vGrams[id]) * Math.max(4, qGrams.length));
      const combined = normScore * (1 + 0.12 * Math.min(wCount, 6));
      if (combined > bestScore) {
        if (bestId !== -1 && !this._isAdj(bestId, id)) {
          secondScore = Math.max(secondScore, bestScore);
        }
        bestScore = combined;
        bestId = id;
        bestWords = wCount;
      } else if (bestId !== -1 && !this._isAdj(bestId, id) && combined > secondScore) {
        secondScore = combined;
      }
    }

    for (const id of touched) {
      scores[id] = 0;
      wordMask[id] = 0;
    }

    if (bestId < 0) return null;
    const minWords = chapter ? 2 : 3;
    const minScore = chapter ? 1.55 : 2.15;
    const ratio = secondScore > 0 ? bestScore / secondScore : 9.9;
    const minRatio = chapter ? 1.25 : 1.35;
    if (bestWords < minWords || bestScore < minScore || ratio < minRatio) return null;

    // Far jump guard inside active chapter: jumping outside [contextVerse-3 .. contextVerse+8]
    // requires stronger lexical evidence so weak 2-word accidental overlaps never confirm wrong verses.
    if (chapter && Number.isFinite(contextVerse) && contextVerse > 0) {
      const v = this.vVs[bestId];
      const isFarJump = v < contextVerse - 3 || v > contextVerse + 8;
      if (isFarJump && (bestWords < 3 || bestScore < 1.90)) return null;
    }

    const conf = Math.min(0.92, Math.max(0.72, 0.65 + (bestScore - minScore) * 0.12));
    return {
      bookNum: this.vBook[bestId],
      chapter: this.vCh[bestId],
      verse: this.vVs[bestId],
      scope: chapter ? 'context_chapter' : 'context_book',
      cardType: 'quoted',
      previewOnly: false,
      autoPresentAllowed: Boolean(chapter && conf >= 0.85),
      confidence: Number(conf.toFixed(3)),
      score: Number(bestScore.toFixed(3)),
      marginRatio: Number(ratio.toFixed(2)),
      matchedWords: bestWords,
      contentWordCount,
    };
  }

  _scoreWholeBible(qGrams, isMl, strictFallback = false) {
    const scores = this._scores;
    const wordMask = this._wordMask;
    const fp = this.flatPostings;
    const touched = [];

    for (const q of qGrams) {
      const start = q.meta.off;
      const end = start + q.meta.len;
      const bit = 1 << (q.wi & 31);
      const wIdf = q.meta.idf;
      for (let k = start; k < end; k++) {
        const id = fp[k];
        if (scores[id] === 0) touched.push(id);
        scores[id] += wIdf;
        wordMask[id] |= bit;
      }
    }

    let bestId = -1;
    let bestScore = 0;
    let bestRaw = 0;
    let bestWords = 0;
    let secondScore = 0;

    for (const id of touched) {
      const wCount = _popcnt32(wordMask[id]);
      if (wCount < 3) continue;
      const normScore = scores[id] / Math.sqrt(Math.max(5, this.vGrams[id]) * Math.max(5, qGrams.length));
      const combined = normScore * (1 + 0.1 * Math.min(wCount, 6));
      if (combined > bestScore) {
        if (bestId !== -1 && !this._isAdj(bestId, id)) {
          secondScore = Math.max(secondScore, bestScore);
        }
        bestScore = combined;
        bestRaw = scores[id];
        bestId = id;
        bestWords = wCount;
      } else if (bestId !== -1 && !this._isAdj(bestId, id) && combined > secondScore) {
        secondScore = combined;
      }
    }

    for (const id of touched) {
      scores[id] = 0;
      wordMask[id] = 0;
    }

    if (bestId < 0) return null;
    const strictEn = !isMl && strictFallback;
    const minWords = strictEn ? 4 : 3;
    const minScore = isMl ? 2.45 : (strictEn ? 2.45 : 2.15);
    const minRawIdf = isMl ? 36.0 : (strictEn ? 30.0 : 20.0);
    const ratio = secondScore > 0 ? bestScore / secondScore : 9.9;
    if (bestWords < minWords || bestScore < minScore || bestRaw < minRawIdf || ratio < 1.32) return null;

    return {
      bookNum: this.vBook[bestId],
      chapter: this.vCh[bestId],
      verse: this.vVs[bestId],
      scope: 'whole_bible',
      cardType: 'quoted',
      previewOnly: true,
      autoPresentAllowed: false,
      confidence: Number(Math.min(0.76, 0.55 + (bestScore - minScore) * 0.08).toFixed(3)),
      score: Number(bestScore.toFixed(3)),
      marginRatio: Number(ratio.toFixed(2)),
      matchedWords: bestWords,
    };
  }
}

function _popcnt32(x) {
  let n = x | 0;
  n = n - ((n >>> 1) & 0x55555555);
  n = (n & 0x33333333) + ((n >>> 2) & 0x33333333);
  return (((n + (n >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24;
}

function _isAdjacent(a, b) {
  return a.bookNum === b.bookNum && a.chapter === b.chapter && Math.abs(a.verse - b.verse) <= 1;
}

class BibleQuoteMatcher {
  constructor(bibleStore) {
    this.bibleStore = bibleStore;
    this.indices = {
      en: new LanguageQuoteIndex('en'),
      ml: new LanguageQuoteIndex('ml'),
    };
  }

  ensureBuilt(lang) {
    const key = lang === 'ml' ? 'ml' : 'en';
    const idx = this.indices[key];
    if (!idx.built && this.bibleStore && this.bibleStore.verseMap && this.bibleStore.verseMap.size > 0) {
      idx.build(this.bibleStore);
    }
    return idx;
  }

  match(rawText, { language = null, contextBookNum = null, contextChapter = null, contextVerse = null, strictFallback = false } = {}) {
    if (!rawText || typeof rawText !== 'string') return null;
    const lang = language || (hasMalayalamScript(rawText) ? 'ml' : 'en');
    const idx = this.ensureBuilt(lang);
    if (!idx.built) return null;
    const t0 = performance.now();
    const hit = idx.search(rawText, { contextBookNum, contextChapter, contextVerse, strictFallback });
    if (!hit) return null;
    const ms = Math.round((performance.now() - t0) * 100) / 100;
    const names = this.bibleStore.getBookNames(hit.bookNum);
    return {
      ...hit,
      book: names.englishBook || names.english || names.en,
      bookMl: names.malayalamBook || names.malayalam || names.ml,
      elapsedMs: ms,
    };
  }

  getStats() {
    const bytesOf = (idx) => (idx.flatPostings ? idx.flatPostings.byteLength : 0) + (idx.numVerses * 13);
    return {
      en: { built: this.indices.en.built, verses: this.indices.en.numVerses, grams: this.indices.en.gramMeta.size, indexMb: +(bytesOf(this.indices.en) / 1048576).toFixed(1), buildMs: this.indices.en.buildMs },
      ml: { built: this.indices.ml.built, verses: this.indices.ml.numVerses, grams: this.indices.ml.gramMeta.size, indexMb: +(bytesOf(this.indices.ml) / 1048576).toFixed(1), buildMs: this.indices.ml.buildMs },
    };
  }
}

module.exports = {
  BibleQuoteMatcher,
  LanguageQuoteIndex,
  normalizeForQuote,
};
