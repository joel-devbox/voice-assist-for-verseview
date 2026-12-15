'use strict';

/**
 * Worship song follower: tells which slide of a scheduled song is being sung.
 *
 * Input: the recogniser text of each utterance (Malayalam script from either engine, Manglish or English).
 * Output: the most likely slide (the unit VerseVIEW presents) and whether to switch to it.
 *
 * Singing is recognised badly, so each utterance is only weak evidence. Slides are scored by overlap of consonant
 * 3-grams over the last few seconds, slides are not assumed to come in order (chorus repeats, back-and-forth between
 * stanzas), and a switch needs a margin over the current slide that persists (or one very strong observation).
 */

const { skeleton, gramCounts, mergeMax, splitSlides, splitInTwoLines, stripLabel } = require('./songText');

const DEFAULTS = {
  windowSec: 9,           // evidence older than this is dropped
  decaySec: 4,            // older observations count less
  minGrams: 5,            // fewer distinct grams than this in the window is too little to decide
  startFloor: 0.05,       // a first lock needs at least this score (and must beat the background)
  strongStart: 0.30,      // ... or, with a clear margin, one observation at this score locks immediately
  switchFloor: 0.05,      // a switch target needs at least this score
  switchMargin: 0.04,     // ... and this much more than the current slide
  strongSwitch: 0.35,     // an observation this good, with strongMargin over the current slide, switches at once
  strongMargin: 0.12,
  songSwitchFloor: 0.08,  // changing to another song needs more
  lostFloor: 0.12,
  lostAfterSec: 20,
  priorNext: 1.15,
  priorChorus: 1.10,
  priorNextGroup: 1.10,
  priorOtherSong: 0.85,
  priorFar: 0.92,
  bgMargin: 0.0,         // the best scheduled slide must also beat the best of the background songs by this much
  backgroundMax: 1500,    // background slides kept
};

// Without background songs the floors are the only protection against chance matches, so they must be higher.
const NO_BACKGROUND = { startFloor: 0.22, strongStart: 0.4, switchFloor: 0.2, switchMargin: 0.07, strongSwitch: 0.5, strongMargin: 0.2, songSwitchFloor: 0.3 };

function buildSongProfile(song, { twoLines = true } = {}) {
  const logical = splitSlides(song.lyrics);
  const slidesA = twoLines ? splitInTwoLines(logical) : logical.map((text, group) => ({ text, group }));
  let slidesB = null;
  if (song.lyrics2) {
    const l2 = splitSlides(song.lyrics2);
    const b = twoLines ? splitInTwoLines(l2) : l2.map((text, group) => ({ text, group }));
    if (b.length === slidesA.length) slidesB = b;
  }
  const slides = slidesA.map((s, index) => {
    const lines = s.text.split(/<BR>/i).map(stripLabel).filter(Boolean);
    const sets = [gramCounts(skeleton(lines.join(' ')))];
    if (slidesB) sets.push(gramCounts(skeleton(slidesB[index].text.split(/<BR>/i).map(stripLabel).filter(Boolean).join(' '))));
    const raw = logical[s.group] || '';
    return {
      index,
      group: s.group,
      isChorus: !/^\s*\d/.test(raw),
      lines,
      grams: mergeMax(sets),
      firstOfGroup: index === 0 || slidesA[index - 1].group !== s.group,
    };
  });
  return { id: song.id ?? null, title: song.title || song.name || '', itemId: song.itemId ?? null, slides };
}

class SongFollower {
  /**
   * @param {Array<{id,title,name,lyrics,lyrics2,itemId}>} songs scheduled songs, in schedule order
   * @param {{twoLines?:boolean}} [opts] plus any key of DEFAULTS
   */
  constructor(songs, opts = {}) {
    this.cfg = { ...DEFAULTS, ...(opts.background && opts.background.length ? {} : NO_BACKGROUND), ...opts };
    this.profiles = songs.map((s) => buildSongProfile(s, { twoLines: opts.twoLines !== false }));
    // Background: other songs of the library. They calibrate "how well does ordinary singing match by chance" and
    // give grams a realistic idf; a scheduled slide only counts when it beats them.
    this.background = [];
    for (const song of opts.background || []) {
      for (const sl of buildSongProfile(song, { twoLines: opts.twoLines !== false }).slides) {
        if (sl.grams.size >= 4 && this.background.length < this.cfg.backgroundMax) this.background.push(sl);
      }
    }
    this.idf = new Map();
    let total = 0;
    const df = new Map();
    for (const p of this.profiles) {
      for (const s of p.slides) {
        total++;
        for (const g of s.grams.keys()) df.set(g, (df.get(g) || 0) + 1);
      }
    }
    for (const s of this.background) {
      total++;
      for (const g of s.grams.keys()) df.set(g, (df.get(g) || 0) + 1);
    }
    for (const [g, n] of df) this.idf.set(g, Math.log(1 + total / n));
    this.defaultIdf = Math.log(1 + total);
    this.reset();
  }

  reset() {
    this.cur = null;         // { song, slide }
    this.history = [];       // [{ t, grams }]
    this.candidate = null;   // { song, slide, streak }
    this.startCandidate = null;
    this.lastGoodT = null;
    this.lastT = 0;
  }

  _w(g) {
    return this.idf.get(g) ?? this.defaultIdf;
  }

  _windowGrams(now) {
    const c = this.cfg;
    const m = new Map();
    for (const h of this.history) {
      const w = Math.exp(-(now - h.t) / c.decaySec);
      for (const [g, n] of h.grams) m.set(g, (m.get(g) || 0) + n * w);
    }
    return m;
  }

  _score(heard, slide, heardMass) {
    if (heardMass <= 0) return 0;
    let overlap = 0;
    let slideMass = 0;
    for (const [g, n] of slide.grams) slideMass += this._w(g) * n;
    for (const [g, hn] of heard) {
      const sn = slide.grams.get(g);
      if (sn) overlap += this._w(g) * Math.min(hn, sn);
    }
    if (overlap <= 0 || slideMass <= 0) return 0;
    const precision = overlap / heardMass;
    const cosine = overlap / Math.sqrt(heardMass * slideMass);
    return 0.5 * precision + 0.5 * cosine;
  }

  _bgBest(heard, heardMass) {
    let best = 0;
    for (const s of this.background) {
      const sc = this._score(heard, s, heardMass);
      if (sc > best) best = sc;
    }
    return best;
  }

  _prior(si, sl) {
    const c = this.cfg;
    if (!this.cur) return 1;
    if (si !== this.cur.song) return c.priorOtherSong;
    const slides = this.profiles[si].slides;
    const from = this.cur.slide;
    if (sl === from) return 1;
    if (sl === from + 1) return c.priorNext;
    if (slides[sl].isChorus && slides[sl].firstOfGroup) return c.priorChorus;
    if (slides[sl].firstOfGroup && slides[from] && slides[sl].group === slides[from].group + 1) return c.priorNextGroup;
    if (sl === from - 1) return 1;
    return c.priorFar;
  }

  /**
   * Feed one utterance. `texts` is a string or an array of strings (the same audio from several engines).
   * Returns { switched, song, slide, group, isChorus, confidence, reason } (song/slide null until locked).
   */
  observe(texts, t) {
    const c = this.cfg;
    const list = (Array.isArray(texts) ? texts : [texts]).filter((x) => x && String(x).trim());
    this.lastT = t;
    if (list.length) {
      const grams = mergeMax(list.map((x) => gramCounts(skeleton(x))));
      if (grams.size) this.history.push({ t, grams });
    }
    this.history = this.history.filter((h) => t - h.t <= c.windowSec);
    const heard = this._windowGrams(t);
    if (heard.size < c.minGrams) return this._result(false, 'too little speech', 0);
    let heardMass = 0;
    for (const [g, n] of heard) heardMass += this._w(g) * n;

    let best = null;
    let second = null;
    let curScore = 0;
    this.profiles.forEach((p, si) => {
      p.slides.forEach((s, sl) => {
        const sc = this._score(heard, s, heardMass) * this._prior(si, sl);
        if (this.cur && this.cur.song === si && this.cur.slide === sl) curScore = sc;
        if (!best || sc > best.score) {
          second = best;
          best = { song: si, slide: sl, score: sc };
        } else if (!second || sc > second.score) {
          second = { song: si, slide: sl, score: sc };
        }
      });
    });
    if (!best) return this._result(false, 'no slides', 0);

    if (best.score >= c.lostFloor) this.lastGoodT = t;

    const bg = this.background.length && best.score >= Math.min(c.startFloor, c.switchFloor) ? this._bgBest(heard, heardMass) + c.bgMargin : 0;

    if (!this.cur) {
      const margin = best.score - (second ? second.score : 0);
      const same = this.startCandidate && this.startCandidate.song === best.song && this.startCandidate.slide === best.slide;
      this.startCandidate = best.score >= c.startFloor && best.score > bg ? { song: best.song, slide: best.slide, streak: same ? this.startCandidate.streak + 1 : 1 } : null;
      if (this.startCandidate && ((best.score >= c.strongStart && margin >= 0.05) || this.startCandidate.streak >= 2)) {
        return this._lock(best, 'first lock');
      }
      return this._result(false, 'looking', best.score);
    }

    if (best.song === this.cur.song && best.slide === this.cur.slide) {
      this.candidate = null;
      return this._result(false, 'same slide', best.score);
    }

    const otherSong = best.song !== this.cur.song;
    const floor = otherSong ? c.songSwitchFloor : c.switchFloor;
    const margin = best.score - curScore;
    if (best.score >= floor && best.score > bg && margin >= c.switchMargin) {
      const same = this.candidate && this.candidate.song === best.song && this.candidate.slide === best.slide;
      this.candidate = { song: best.song, slide: best.slide, streak: same ? this.candidate.streak + 1 : 1 };
      const strong = !otherSong && best.score >= c.strongSwitch && margin >= c.strongMargin;
      if (strong || this.candidate.streak >= 2) return this._lock(best, strong ? 'strong switch' : 'confirmed switch');
      return this._result(false, 'candidate', best.score);
    }
    this.candidate = null;
    if (this.lastGoodT !== null && t - this.lastGoodT > c.lostAfterSec) return this._result(false, 'lost', best.score);
    return this._result(false, 'holding', best.score);
  }

  _lock(best, reason) {
    const prev = this.cur;
    this.cur = { song: best.song, slide: best.slide };
    this.candidate = null;
    this.startCandidate = null;
    // evidence for the old slide must not vote again: keep only the newest observation
    if (this.history.length > 1) this.history = this.history.slice(-1);
    return this._result(!prev || prev.song !== best.song || prev.slide !== best.slide, reason, best.score);
  }

  _result(switched, reason, confidence) {
    if (!this.cur) return { switched: false, song: null, slide: null, group: null, isChorus: null, confidence, reason };
    const p = this.profiles[this.cur.song];
    const s = p.slides[this.cur.slide];
    return {
      switched,
      song: this.cur.song,
      songId: p.id,
      itemId: p.itemId,
      title: p.title,
      slide: this.cur.slide,
      group: s.group,
      isChorus: s.isChorus,
      confidence,
      reason,
    };
  }
}

module.exports = { SongFollower, buildSongProfile, DEFAULTS };
