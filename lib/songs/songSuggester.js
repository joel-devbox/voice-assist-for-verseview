'use strict';

/**
 * Unscheduled song suggester for experimental Worship mode.
 *
 * Uses a consonant 4-gram inverted index over the VerseVIEW Malayalam song library (~4,862 songs, ~18.6k slides).
 * Built lazily only when Worship mode starts (~600 ms one-off, <1 ms per utterance, zero CPU when Worship is off).
 *
 * Guardrails prevent false flags during preaching, prayer, and tongues:
 *  - skips worship interjections (Hallelujah, Amen, Sthothram, prayer prompts)
 *  - drops ultra-common 4-grams (>5% of slides)
 *  - requires >= 10 distinct matched 4-grams on a single slide, score >= 0.22,
 *    #1/#2 library ratio >= 1.85, and 3 consecutive utterances within 20 s
 *  - strictly suggestion-only (never auto-presents to VerseVIEW)
 */

const { toManglish } = require('../manglish');
const { skeleton, splitSlides, stripLabel, isWorshipInterjection } = require('./songText');

const CLICHE_PHRASES = [
  'en yeshuve nanni',
  'hallelujah sthothram',
  'aaraadhana yeshuve',
  'en daivame nanni',
  'sthothram yeshuve',
  'hallelujah amen',
];
const CLICHE_4GRAMS = new Set();
for (const phrase of CLICHE_PHRASES) {
  const sk = skeleton(phrase);
  for (let i = 0; i + 4 <= sk.length; i++) {
    CLICHE_4GRAMS.add(sk.slice(i, i + 4));
  }
}

const SONG_CHANGE_CUE_RE = /(?:oru\s+paattu\s+koodi|adutha\s+paattu|aa\s+paattu\s+paadaam|ഒരു\s*പാട്ട്\s*കൂടി|അടുത്ത\s*പാട്ട്|ആ\s*പാട്ട്\s*പാടാം)/i;

const DEFAULTS = {
  windowSec: 22,
  decaySec: 12,
  minUttGrams: 3,
  minWindowGrams: 8,
  minScore: 0.22,
  minRatio: 1.85,
  minMatchedGrams: 10,
  streakNeeded: 3,
  maxStreakGapSec: 20,
  cooldownSec: 60,
  maxDfRatio: 0.05,
};

function grams4(sk) {
  const m = new Map();
  for (let i = 0; i + 4 <= sk.length; i++) {
    const g = sk.slice(i, i + 4);
    m.set(g, (m.get(g) || 0) + 1);
  }
  return m;
}

function mergeMax(maps) {
  const out = new Map();
  for (const m of maps) {
    for (const [g, c] of m) {
      if ((out.get(g) || 0) < c) out.set(g, c);
    }
  }
  return out;
}

function buildLibraryIndex(songs, maxDfRatio = DEFAULTS.maxDfRatio) {
  const slides = [];
  const postings = new Map();
  const df = new Map();

  for (const song of songs || []) {
    if (!song || (!song.lyrics2 && !song.lyrics)) continue;
    const rawSlides = splitSlides(song.lyrics2 || song.lyrics);
    const title = toManglish(song.name || song.title || '').trim();
    const firstSlideLines = String(rawSlides[0] || '')
      .split(/<BR>/i)
      .map(stripLabel)
      .filter(Boolean)
      .slice(0, 2)
      .map((l) => (/[\u0D00-\u0D7F]/.test(l) ? toManglish(l) : l));
    for (let slIdx = 0; slIdx < rawSlides.length; slIdx++) {
      const text = String(rawSlides[slIdx] || '').replace(/<BR>/gi, ' ').trim();
      if (!text) continue;
      const g4 = new Set(grams4(skeleton(text)).keys());
      if (g4.size < 6) continue;
      const idx = slides.length;
      slides.push({
        songId: song.id,
        number: song.subcat != null ? String(song.subcat) : '',
        title,
        slide: slIdx,
        previewLines: firstSlideLines,
        grams: g4,
        mass: 0,
      });
      for (const g of g4) {
        df.set(g, (df.get(g) || 0) + 1);
        let arr = postings.get(g);
        if (!arr) {
          arr = [];
          postings.set(g, arr);
        }
        arr.push(idx);
      }
    }
  }

  const N = slides.length;
  const idf = new Map();
  const maxDf = N >= 40 ? Math.floor(N * maxDfRatio) : N;
  for (const [g, c] of df) {
    if (c <= maxDf) {
      const baseIdf = Math.log(1 + N / c);
      idf.set(g, CLICHE_4GRAMS.has(g) ? baseIdf * 0.25 : baseIdf);
    } else {
      postings.delete(g);
    }
  }
  for (const sl of slides) {
    let m = 0;
    for (const g of sl.grams) {
      const w = idf.get(g);
      if (w) m += w;
    }
    sl.mass = m;
  }
  return { slides, postings, idf };
}

class SongSuggester {
  constructor(songsOrIndex, cfg = {}) {
    this.cfg = { ...DEFAULTS, ...cfg };
    this.index = Array.isArray(songsOrIndex)
      ? buildLibraryIndex(songsOrIndex, this.cfg.maxDfRatio)
      : songsOrIndex || { slides: [], postings: new Map(), idf: new Map() };
    this.reset();
  }

  reset() {
    this.history = [];
    this.cand = null;
    this.lastSuggested = new Map();
    this.changeCueUntil = -Infinity;
  }

  /**
   * Observe one finished utterance (array of Malayalam engine transcripts or a single string).
   * Returns { songId, number, title, slide, confidence, ratio, hits, streak } or null.
   */
  observe(texts, t, { excludeSongIds = null } = {}) {
    const c = this.cfg;
    const { slides, postings, idf } = this.index;
    if (!slides.length) return null;

    const list = (Array.isArray(texts) ? texts : [texts]).filter((x) => x && String(x).trim());
    this.history = this.history.filter((h) => t - h.t <= c.windowSec);
    if (list.some((x) => SONG_CHANGE_CUE_RE.test(String(x)) || SONG_CHANGE_CUE_RE.test(toManglish(String(x))))) {
      this.changeCueUntil = t + 10.0;
    }
    if (!list.length || list.every((x) => isWorshipInterjection(x))) return null;

    const gMap = mergeMax(list.map((x) => grams4(skeleton(x))));
    if (gMap.size < c.minUttGrams) return null;
    this.history.push({ t, grams: gMap });

    const win = new Map();
    for (const h of this.history) {
      const w = Math.exp(-(t - h.t) / c.decaySec);
      for (const [g, n] of h.grams) win.set(g, (win.get(g) || 0) + n * w);
    }
    if (win.size < c.minWindowGrams) return null;

    let heardMass = 0;
    const slideOverlap = new Map();
    const slideHitCount = new Map();
    const slideNonClicheCount = new Map();
    for (const [g, wt] of win) {
      const iw = idf.get(g);
      if (!iw) continue;
      heardMass += iw * wt;
      const plist = postings.get(g);
      if (!plist) continue;
      const capped = Math.min(wt, 1.5);
      const nonCliche = CLICHE_4GRAMS.has(g) ? 0 : 1;
      for (let i = 0; i < plist.length; i++) {
        const idx = plist[i];
        slideOverlap.set(idx, (slideOverlap.get(idx) || 0) + iw * capped);
        slideHitCount.set(idx, (slideHitCount.get(idx) || 0) + 1);
        if (nonCliche) slideNonClicheCount.set(idx, (slideNonClicheCount.get(idx) || 0) + 1);
      }
    }
    if (heardMass <= 0) return null;

    const songBest = new Map();
    for (const [idx, ov] of slideOverlap) {
      const hits = slideHitCount.get(idx);
      if (hits < c.minMatchedGrams) continue;
      const nonClicheHits = slideNonClicheCount.get(idx) || 0;
      if (nonClicheHits < 4 && hits < c.minMatchedGrams + 4) continue;
      const sl = slides[idx];
      if (sl.mass <= 0) continue;
      const prec = ov / heardMass;
      const rec = ov / sl.mass;
      const rawSc = 0.5 * prec + 0.5 * Math.sqrt(prec * rec);
      // Weight Pallavi / Slide 0 slightly higher for medley entry without penalizing later stanzas
      const slideWeight = sl.slide === 0 ? 1.12 : 1.0;
      const sc = rawSc * slideWeight;
      const prev = songBest.get(sl.songId);
      if (!prev || sc > prev.score) {
        songBest.set(sl.songId, {
          songId: sl.songId,
          number: sl.number,
          title: sl.title,
          slide: sl.slide,
          previewLines: sl.previewLines || [],
          score: sc,
          hits,
        });
      }
    }

    let top1 = null;
    let top2 = null;
    for (const entry of songBest.values()) {
      if (!top1 || entry.score > top1.score) {
        top2 = top1;
        top1 = entry;
      } else if (!top2 || entry.score > top2.score) {
        top2 = entry;
      }
    }
    const cueActive = t <= this.changeCueUntil;
    const minScore = cueActive ? Math.min(0.18, c.minScore) : c.minScore;
    const streakNeeded = cueActive ? Math.min(2, c.streakNeeded) : c.streakNeeded;
    if (!top1 || top1.score < minScore) {
      this.cand = null;
      return null;
    }
    if (excludeSongIds && excludeSongIds.has(String(top1.songId))) {
      this.cand = null;
      return null;
    }
    const ratio = top2 && top2.score > 0 ? top1.score / top2.score : 9.9;
    if (ratio < c.minRatio) {
      this.cand = null;
      return null;
    }

    if (this.cand && this.cand.songId === top1.songId && t - this.cand.lastT <= c.maxStreakGapSec) {
      this.cand.streak++;
      this.cand.lastT = t;
    } else {
      this.cand = { songId: top1.songId, streak: 1, lastT: t };
    }
    if (this.cand.streak >= streakNeeded) {
      const prevT = this.lastSuggested.get(top1.songId);
      if (prevT === undefined || t - prevT >= c.cooldownSec) {
        this.lastSuggested.set(top1.songId, t);
        return {
          songId: top1.songId,
          number: top1.number,
          title: top1.title,
          slide: top1.slide,
          previewLines: top1.previewLines || [],
          confidence: Math.round(top1.score * 100) / 100,
          ratio: Math.round(ratio * 100) / 100,
          hits: top1.hits,
          streak: this.cand.streak,
        };
      }
    }
    return null;
  }
}

module.exports = { SongSuggester, buildLibraryIndex, DEFAULTS };
