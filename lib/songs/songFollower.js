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

const { skeleton, gramCounts, mergeMax, splitSlides, splitInTwoLines, stripLabel, isWorshipInterjection, detectChorusGroups } = require('./songText');

const DEFAULTS = {
  windowSec: 7,           // evidence older than this is dropped
  decaySec: 3,            // older observations count less
  minGrams: 5,            // fewer distinct grams than this in the window is too little to decide
  minNewGrams: 2,         // empty/1-char utterances must not trigger switches from stale history
  minStrongGrams: 4,      // minimum new distinct grams in an utterance to allow single-utterance strong switch/correction
  minStartGrams: 8,       // minimum window grams to allow single-utterance first lock
  minPreemptGrams: 5,     // minimum new distinct grams in an utterance to trigger tail preemption
  startFloor: 0.05,       // a first lock needs at least this score (and must beat the background)
  strongStart: 0.40,      // ... or, with a clear margin, one observation at this score locks immediately
  switchFloor: 0.05,      // a switch target needs at least this score
  withinSongFloor: 0.16,  // within-song switches require this minimum score (instead of background veto)
  switchMargin: 0.04,     // ... and this much more than the current slide
  strongSwitch: 0.24,     // an expected-transition observation this good switches at once
  strongMargin: 0.08,
  strongSwitchFar: 0.45,  // unexpected far jumps need stronger single-utterance evidence
  strongMarginFar: 0.18,
  songSwitchFloor: 0.35,  // abandoning the locked song needs strong evidence for another one ...
  songSwitchMargin: 0.18, // ... that clearly beats the locked song ...
  songSwitchStreak: 4,    // ... in several utterances in a row ...
  songSwitchCurCeil: 0.20, // ... while nothing of the locked song is heard any more (the crowd may still be singing it)
  cue: true,              // the leader sings the first line of another verse/chorus as a cue: move there ahead of the crowd
  cueFloor: 0.50,         // that line must match the start of the other slide this well ...
  cueMargin: 0.15,
  cueUnique: 0.10,        // ... and clearly better than any other verse start (some verses open alike)
  cueMinGrams: 6,         // a cue is a real line start, not a one-word fragment        // ... and clearly better than the slide that is showing
  offSongFloor: 0.06,     // while locked, an utterance matching no scheduled slide at all (leader talking) is ignored
  lostBgFloor: 0.28,      // letting go of a locked song needs an unscheduled song that matches this well ...
  lostBgMargin: 0.06,     // ... and clearly better than any scheduled slide
  lostFloor: 0.12,
  lostAfterSec: 20,
  priorNext: 1.15,
  priorChorus: 1.10,
  priorNextGroup: 1.10,
  priorOtherSong: 0.85,
  priorFar: 0.92,
  bgMargin: 0.0,          // the best scheduled slide must also beat the best of the background songs by this much
  backgroundMax: 1500,    // background slides kept (the worship session uses 12000: a bigger library stops false locks on unscheduled singing)
  preempt: true,          // advance speculatively when singers reach the tail line of a slide
  preemptTailFloor: 0.30, // minimum score on the slide's last line to trigger preemption
  preemptTailRatio: 1.25, // last line must score at least this * first line score
  preemptGraceSec: 4.0,   // avoid snapping back to the previous slide while its ending syllables ring out
  preemptCorrectFloor: 0.26,
  preemptCorrectMargin: 0.08,
  preemptCorrectFarFloor: 0.42,
  preemptCorrectFarMargin: 0.16,
  preemptCorrectMinGrams: 8,
};

// Without background songs the floors are the only protection against chance matches, so they must be higher.
const NO_BACKGROUND = {
  startFloor: 0.22,
  strongStart: 0.4,
  switchFloor: 0.2,
  withinSongFloor: 0.20,
  switchMargin: 0.07,
  strongSwitch: 0.35,
  strongMargin: 0.12,
  strongSwitchFar: 0.50,
  strongMarginFar: 0.20,
  songSwitchFloor: 0.3,
};

function buildSongProfile(song, { twoLines = true } = {}) {
  const logical = splitSlides(song.lyrics);
  const slidesA = twoLines ? splitInTwoLines(logical) : logical.map((text, group) => ({ text, group }));
  let slidesB = null;
  if (song.lyrics2) {
    const l2 = splitSlides(song.lyrics2);
    const b = twoLines ? splitInTwoLines(l2) : l2.map((text, group) => ({ text, group }));
    if (b.length === slidesA.length) slidesB = b;
  }
  const chorusGroups = detectChorusGroups(logical);
  const slides = slidesA.map((s, index) => {
    const rawLines = s.text.split(/<BR>/i).map(stripLabel).filter(Boolean);
    const lines = rawLines;
    const rawLines2 = slidesB ? slidesB[index].text.split(/<BR>/i).map(stripLabel).filter(Boolean) : [];
    const sets = [gramCounts(skeleton(lines.join(' ')))];
    const headSets = [gramCounts(skeleton(lines[0] || ''))];
    const tailSets = [gramCounts(skeleton(lines[lines.length - 1] || ''))];
    if (slidesB) {
      sets.push(gramCounts(skeleton(rawLines2.join(' '))));
      headSets.push(gramCounts(skeleton(rawLines2[0] || '')));
      tailSets.push(gramCounts(skeleton(rawLines2[rawLines2.length - 1] || '')));
    }
    return {
      index,
      group: s.group,
      isChorus: chorusGroups.has(s.group),
      lines,
      mlText: rawLines.join(' '),
      manglishText: rawLines2.join(' '),
      grams: mergeMax(sets),
      headGrams: mergeMax(headSets),
      tailGrams: mergeMax(tailSets),
      firstOfGroup: index === 0 || slidesA[index - 1].group !== s.group,
      lastOfGroup: index === slidesA.length - 1 || slidesA[index + 1].group !== s.group,
    };
  });
  return { id: song.id ?? null, title: song.title || song.name || '', itemId: song.itemId ?? null, slides };
}

const ML_NONFINITE_END_RE = /(?:ുമ്പോൾ|ുമ്പോ|ആയി|ായി|ഇട്ട്|ിട്ട്|ട്ട്|ത്തു|എങ്കിൽ|ങ്കിൽ|ആൽ|ാൽ|ഉം|ും)[.,;!?]*$/;
const MANGLISH_NONFINITE_END_RE = /(?:umbol|umpol|umpo|aayi|ayi|ittu|ttu|enkil|engil|aal|al|um)[.,;!?]*$/i;
const ML_CONT_START_RE = /^(?:\d+\s*)?(?:എങ്കിലും|പക്ഷേ|അപ്പോൾ|അതിനാൽ|എന്നാൽ|ആയതിനാൽ|പിന്നെ|അങ്ങനെ)\b/;
const MANGLISH_CONT_START_RE = /^(?:\d+\s*)?(?:enkilum|pakshe|appol|athinaal|athinal|ennal|ennaal|aayathinaal|pinne|angane)\b/i;

function isSplitVersePair(cur, next) {
  if (!cur || !next || cur.isChorus || next.isChorus) return false;
  if (Math.abs((cur.lines?.length || 0) - (next.lines?.length || 0)) > 1) return false;
  const curLastMl = (cur.mlText || '').trim();
  const curLastEn = (cur.manglishText || cur.mlText || '').trim();
  const nextFirstMl = (next.mlText || '').trim();
  const nextFirstEn = (next.manglishText || next.mlText || '').trim();
  const nonFiniteEnd = ML_NONFINITE_END_RE.test(curLastMl) || MANGLISH_NONFINITE_END_RE.test(curLastEn);
  const contStart = ML_CONT_START_RE.test(nextFirstMl) || MANGLISH_CONT_START_RE.test(nextFirstEn);
  return nonFiniteEnd && contStart;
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
    for (let bi = 0; bi < (opts.background || []).length; bi++) {
      const song = opts.background[bi];
      for (const sl of buildSongProfile(song, { twoLines: opts.twoLines !== false }).slides) {
        if (sl.grams.size >= 4 && this.background.length < this.cfg.backgroundMax) this.background.push({ ...sl, songIdx: bi });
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
    this.unmatchedSince = null; // since when a library song, not a scheduled one, explains what is heard better
    this.unmatchedSong = null;
    this.lastT = 0;
    this.preempted = null;   // { from, to, at }
    this._lastSongForPattern = null;
    this.groupHistory = [];
    this.refrainGroup = null;
    this.visitedGroups = new Set();
    this.maxStanzaGroup = -1;
    this.uttsOnCurSlide = 0;
    this.learnedRepeat2x = false;
    this.slideSeenTail = false;
    this.slidePassCount = 1;
  }

  _recordConfirmedGroup(songIdx, group) {
    if (this._lastSongForPattern !== songIdx) {
      this._lastSongForPattern = songIdx;
      this.groupHistory = [];
      this.refrainGroup = null;
      this.visitedGroups = new Set();
      this.maxStanzaGroup = -1;
      this.learnedRepeat2x = false;
    }
    this.visitedGroups.add(group);
    if (this.groupHistory.length === 0 || this.groupHistory[this.groupHistory.length - 1] !== group) {
      this.groupHistory.push(group);
      // Learn refrain dynamically: any group repeated after visiting at least one other group (e.g. 0,1,0 or 0,1,2,1)
      if (this.refrainGroup === null && this.groupHistory.length >= 3) {
        const prevIdx = this.groupHistory.slice(0, -1).lastIndexOf(group);
        if (prevIdx >= 0 && this.groupHistory.length - 1 - prevIdx >= 2) {
          this.refrainGroup = group;
        }
      }
    }
    if (group !== this.refrainGroup && group > this.maxStanzaGroup) {
      this.maxStanzaGroup = group;
    }
  }

  _predictNextSlide(songIdx, slideIdx) {
    const slides = this.profiles[songIdx].slides;
    const cur = slides[slideIdx];
    if (!cur) return null;
    if (!cur.lastOfGroup && slideIdx + 1 < slides.length) return slideIdx + 1;
    // Split-verse Part A -> Part B guard: if this stanza ends on a non-finite form and the next slide opens with a
    // continuation word, advance to Part B instead of jumping back to the Chorus prematurely.
    if (slideIdx + 1 < slides.length && isSplitVersePair(cur, slides[slideIdx + 1])) {
      return slideIdx + 1;
    }
    // Malayalam worship standard: when a song has a marked Chorus (Pallavi), return to it after every stanza
    // unless a different repeating refrain group has been learned dynamically.
    const defaultChorus = slides.find((s) => s.isChorus);
    const effectiveRefrain = this.refrainGroup !== null ? this.refrainGroup : (defaultChorus ? defaultChorus.group : null);
    if (effectiveRefrain !== null) {
      if (cur.group !== effectiveRefrain) {
        const refSlide = slides.findIndex((s) => s.group === effectiveRefrain);
        return refSlide >= 0 ? refSlide : null;
      }
      const nextSlide = slides.findIndex((s) => s.group === this.maxStanzaGroup + 1);
      if (nextSlide >= 0) return nextSlide;
      const unvisited = slides.findIndex((s) => s.group !== effectiveRefrain && !this.visitedGroups.has(s.group));
      return unvisited >= 0 ? unvisited : null;
    }
    return slideIdx + 1 < slides.length ? slideIdx + 1 : null;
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

  /** The first line of another group of the locked song that this utterance matches clearly; null if none. */
  _cueSlide(grams) {
    const slides = this.profiles[this.cur.song].slides;
    let mass = 0;
    for (const [g, n] of grams) mass += this._w(g) * n;
    const curObj = slides[this.cur.slide];
    const curHead = curObj.headGrams.size ? this._score(grams, { grams: curObj.headGrams }, mass) : 0;
    const curAll = this._score(grams, curObj, mass);
    let pick = null;
    let pickScore = 0;
    let secondScore = 0;
    for (const s of slides) {
      if (s.index === this.cur.slide || !s.firstOfGroup || !s.headGrams.size || s.group === curObj.group) continue;
      const sc = this._score(grams, { grams: s.headGrams }, mass);
      if (sc > pickScore) { secondScore = pickScore; pickScore = sc; pick = s.index; } else if (sc > secondScore) secondScore = sc;
    }
    if (pick === null || pickScore < this.cfg.cueFloor) return null;
    if (pickScore - Math.max(curHead, curAll) < this.cfg.cueMargin) return null;
    // verses that open with the same words are ambiguous: a cue must point at one of them
    if (pickScore - secondScore < this.cfg.cueUnique) return null;
    return pick;
  }

  /** Best score of one utterance's grams against every scheduled slide. */
  _bestSingle(grams) {
    let mass = 0;
    for (const [g, n] of grams) mass += this._w(g) * n;
    let best = 0;
    for (const p of this.profiles) {
      for (const s of p.slides) {
        const sc = this._score(grams, s, mass);
        if (sc > best) best = sc;
      }
    }
    return best;
  }

  _bgBestInfo(heard, heardMass) {
    let score = 0;
    let songIdx = null;
    for (const s of this.background) {
      const sc = this._score(heard, s, heardMass);
      if (sc > score) {
        score = sc;
        songIdx = s.songIdx;
      }
    }
    return { score, songIdx };
  }

  _bgBest(heard, heardMass) {
    return this._bgBestInfo(heard, heardMass).score;
  }

  _isRefrainStart(slides, sl) {
    if (!slides[sl] || !slides[sl].firstOfGroup) return false;
    if (this.refrainGroup !== null) return slides[sl].group === this.refrainGroup;
    return slides[sl].isChorus;
  }

  _prior(si, sl) {
    const c = this.cfg;
    if (!this.cur) return 1;
    if (si !== this.cur.song) return c.priorOtherSong;
    const slides = this.profiles[si].slides;
    const from = this.cur.slide;
    if (sl === from) return 1;
    if (sl === from + 1) return c.priorNext;
    if (this._isRefrainStart(slides, sl)) return c.priorChorus;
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
    if (this.cur && list.length && list.every((x) => isWorshipInterjection(x))) {
      const slidesCur = this.profiles[this.cur.song].slides;
      const curSlideObj = slidesCur[this.cur.slide];
      const prevPreemptObj = this.preempted ? slidesCur[this.preempted.from] : null;
      const probe = mergeMax(list.map((x) => gramCounts(skeleton(x))));
      let probeMass = 0;
      for (const [g, n] of probe) probeMass += this._w(g) * n;
      const matchesTail = (obj) => Boolean(
        probe.size > 0 && obj && obj.tailGrams.size && this._score(probe, { grams: obj.tailGrams }, probeMass) >= 0.6
      );
      if (!matchesTail(curSlideObj) && !matchesTail(prevPreemptObj)) {
        this.history = this.history.filter((h) => t - h.t <= c.windowSec);
        return this._result(false, 'interjection', 0);
      }
    }
    let newGrams = null;
    if (list.length) {
      const perEngine = list.map((x) => gramCounts(skeleton(x))).filter((m) => m.size > 0);
      if (perEngine.length === 1) {
        newGrams = perEngine[0];
      } else if (perEngine.length > 1) {
        // Don't let a deaf/noisy engine dilute a clean engine's precision (overlap / heardMass):
        // keep only engines that score within 70% of the strongest engine on the scheduled set.
        const scored = perEngine.map((g) => ({ g, s: this._bestSingle(g) }));
        const top = Math.max(...scored.map((e) => e.s));
        const kept = top > 0 ? scored.filter((e) => e.s >= top * 0.70 && e.s > 0).map((e) => e.g) : perEngine;
        newGrams = mergeMax(kept.length ? kept : perEngine);
      } else {
        newGrams = new Map();
      }
      // The leader talking over the song (prayer, greeting, announcements) says nothing about the song; it must not
      // dilute the evidence of the people who are still singing it.
      if (this.cur && newGrams.size >= 3 && this._bestSingle(newGrams) < c.offSongFloor) {
        this.history = this.history.filter((h) => t - h.t <= c.windowSec);
        return this._result(false, 'off-song speech', 0);
      }
      if (newGrams.size) this.history.push({ t, grams: newGrams });
    }
    this.history = this.history.filter((h) => t - h.t <= c.windowSec);
    if (!newGrams || newGrams.size < c.minNewGrams) {
      return this._result(false, this.cur ? 'holding' : 'looking', 0);
    }
    const heard = this._windowGrams(t);
    if (heard.size < c.minGrams) return this._result(false, 'too little speech', 0);
    let heardMass = 0;
    for (const [g, n] of heard) heardMass += this._w(g) * n;

    let best = null;
    let second = null;
    let curScore = 0;
    let curSongBest = 0;
    this.profiles.forEach((p, si) => {
      p.slides.forEach((s, sl) => {
        const sc = this._score(heard, s, heardMass) * this._prior(si, sl);
        if (this.cur && this.cur.song === si && this.cur.slide === sl) curScore = sc;
        if (this.cur && this.cur.song === si && sc > curSongBest) curSongBest = sc;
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
    this.lastCurSongBest = curSongBest;

    const otherSong = Boolean(this.cur && best.song !== this.cur.song);
    const needBg = !this.cur || otherSong;
    const bg = needBg && this.background.length && best.score >= Math.min(c.startFloor, c.switchFloor)
      ? this._bgBest(heard, heardMass) + c.bgMargin
      : 0;

    // Locked, but a library song that is not scheduled matches clearly better than any scheduled slide for a long
    // time: the singers moved on to an unscheduled song, so let go instead of presenting wrong slides. Silence, talking
    // and prayer match nothing and never count.
    if (this.cur && this.background.length) {
      const bgInfo = heard.size >= 8 && newGrams.size >= 4
        ? this._bgBestInfo(heard, heardMass)
        : { score: 0, songIdx: null };
      const bgMatch = bgInfo.score >= Math.max(c.lostBgFloor, best.score + c.lostBgMargin);
      if (bgMatch) {
        // Require the SAME unscheduled background song to keep winning so random reverb gibberish
        // bouncing across unrelated library songs never drops a valid live lock.
        if (this.unmatchedSince === null || this.unmatchedSong !== bgInfo.songIdx) {
          this.unmatchedSince = t;
          this.unmatchedSong = bgInfo.songIdx;
        }
      } else if (best.score >= c.lostFloor) {
        this.unmatchedSince = null;
        this.unmatchedSong = null;
      }
      if (this.unmatchedSince !== null && t - this.unmatchedSince >= c.lostAfterSec) {
        this.cur = null;
        this.preempted = null;
        this.candidate = null;
        this.startCandidate = null;
        this.unmatchedSince = null;
        this.unmatchedSong = null;
        this.history = this.history.slice(-1);
        return { ...this._result(false, 'lost', best.score), lost: true };
      }
    }

    if (!this.cur) {
      const margin = best.score - (second ? second.score : 0);
      const same = this.startCandidate && this.startCandidate.song === best.song && this.startCandidate.slide === best.slide;
      this.startCandidate = best.score >= c.startFloor && best.score > bg ? { song: best.song, slide: best.slide, streak: same ? this.startCandidate.streak + 1 : 1 } : null;
      const strongStartOk = best.score >= c.strongStart && margin >= 0.05 && newGrams.size >= c.minStrongGrams && heard.size >= c.minStartGrams;
      if (this.startCandidate && (strongStartOk || this.startCandidate.streak >= 2)) {
        this.preempted = null;
        this.uttsOnCurSlide = 1;
        this._recordConfirmedGroup(best.song, this.profiles[best.song].slides[best.slide].group);
        return this._lock(best, 'first lock');
      }
      return this._result(false, 'looking', best.score);
    }

    const slidesCur = this.profiles[this.cur.song].slides;
    const withinFloor = Math.max(c.switchFloor, c.withinSongFloor ?? c.switchFloor);

    if (this.preempted) {
      if (!otherSong && best.slide === this.cur.slide && best.score >= withinFloor) {
        this.preempted = null;
        this.uttsOnCurSlide = 1;
        this.candidate = null;
        this._recordConfirmedGroup(best.song, slidesCur[best.slide].group);
        return this._result(false, 'preempt confirmed', best.score);
      }
      if (!otherSong && best.slide !== this.cur.slide) {
        const isBackToFrom = best.slide === this.preempted.from;
        if (isBackToFrom && t - this.preempted.at < c.preemptGraceSec) {
          return this._result(false, 'preempt grace', best.score);
        }
        const isLikelyAlt = isBackToFrom
          || best.slide === this.preempted.from + 1
          || this._isRefrainStart(slidesCur, best.slide);
        const needScore = isLikelyAlt ? c.preemptCorrectFloor : c.preemptCorrectFarFloor;
        const needMargin = isLikelyAlt ? c.preemptCorrectMargin : c.preemptCorrectFarMargin;
        const margin = best.score - curScore;
        if (best.score >= withinFloor && margin >= c.switchMargin) {
          const same = this.candidate && this.candidate.song === best.song && this.candidate.slide === best.slide;
          this.candidate = { song: best.song, slide: best.slide, streak: same ? this.candidate.streak + 1 : 1 };
          if ((newGrams.size >= c.minStrongGrams && best.score >= needScore && margin >= needMargin && heard.size >= c.preemptCorrectMinGrams) || this.candidate.streak >= 2) {
            if (isBackToFrom) {
              // Congregation repeated the same slide a 2nd time: learn 2x repeat cadence for this song
              this.learnedRepeat2x = true;
            }
            this.preempted = null;
            this.uttsOnCurSlide = 1;
            this._recordConfirmedGroup(best.song, slidesCur[best.slide].group);
            const resLock = this._lock(best, 'preempt correction');
            if (isBackToFrom) this.slidePassCount = 2;
            return resLock;
          }
        }
      } else if (otherSong && best.score >= c.songSwitchFloor && best.score > bg && best.score - curScore >= c.songSwitchMargin) {
        const margin = best.score - curScore;
        // abandoning a song is counted per song: the best slide of the new song may wobble between utterances
        const same = this.candidate && this.candidate.song === best.song && (otherSong || this.candidate.slide === best.slide);
        this.candidate = { song: best.song, slide: best.slide, streak: same ? this.candidate.streak + 1 : 1 };
        const songConfirmed = this.candidate.streak >= c.songSwitchStreak && curSongBest <= c.songSwitchCurCeil;
        if (songConfirmed) {
          this.preempted = null;
          this.uttsOnCurSlide = 1;
          this._recordConfirmedGroup(best.song, this.profiles[best.song].slides[best.slide].group);
          return this._lock(best, 'confirmed switch');
        }
      }
      return this._result(false, 'preempt waiting', best.score);
    }

    // A leader's cue: the first line of a different verse/chorus of this song, sung or spoken on its own, tells the crowd
    // what comes next. Move there as a preemption; if the singing carries on with the old slide, the usual
    // preemption correction brings it back.
    if (c.cue && newGrams.size >= c.cueMinGrams) {
      const cueSlide = this._cueSlide(newGrams);
      if (cueSlide !== null) {
        this.preempted = { from: this.cur.slide, to: cueSlide, at: t };
        this.cur = { song: this.cur.song, slide: cueSlide };
        this.history = [];
        this.candidate = null;
        this.uttsOnCurSlide = 0;
        return this._result(true, 'cue', best.score);
      }
    }

    if (best.song === this.cur.song && best.slide === this.cur.slide) {
      this.candidate = null;
      this.uttsOnCurSlide++;
      if (c.preempt && newGrams.size >= c.minPreemptGrams) {
        const curSlideObj = slidesCur[this.cur.slide];
        let newMass = 0;
        for (const [g, n] of newGrams) newMass += this._w(g) * n;
        const tailSc = curSlideObj.tailGrams.size ? this._score(newGrams, { grams: curSlideObj.tailGrams }, newMass) : 0;
        const headSc = curSlideObj.headGrams.size ? this._score(newGrams, { grams: curSlideObj.headGrams }, newMass) : 0;
        let atTail = curSlideObj.lines.length >= 2
          ? tailSc >= c.preemptTailFloor && tailSc > headSc * c.preemptTailRatio
          : this.uttsOnCurSlide >= 2 && best.score >= 0.25;
        let preemptScore = tailSc;
        // On 2-line slides, singers often finish both lines inside one 5 s utterance; check the second half of the utterance.
        if (!atTail && curSlideObj.lines.length === 2 && curSlideObj.tailGrams.size) {
          const halfGrams = mergeMax(list.map((x) => gramCounts(skeleton(x.slice(Math.floor(x.length * 0.45))))));
          if (halfGrams.size >= 4) {
            let halfMass = 0;
            for (const [g, n] of halfGrams) halfMass += this._w(g) * n;
            const halfTailSc = this._score(halfGrams, { grams: curSlideObj.tailGrams }, halfMass);
            const halfHeadSc = curSlideObj.headGrams.size ? this._score(halfGrams, { grams: curSlideObj.headGrams }, halfMass) : 0;
            if (halfTailSc >= c.preemptTailFloor && halfTailSc > halfHeadSc * c.preemptTailRatio) {
              atTail = true;
              preemptScore = halfTailSc;
            }
          }
        }
        // Track pass count on the current slide: if we saw the tail and now hear the head again, they started Pass 2
        if (this.slideSeenTail && headSc >= c.preemptTailFloor && headSc > tailSc) {
          this.slidePassCount++;
          this.slideSeenTail = false;
          this.learnedRepeat2x = true;
        }
        if (atTail) {
          if (this.learnedRepeat2x && this.slidePassCount < 2) {
            this.slideSeenTail = true;
            return this._result(false, 'repeat 2x hold', preemptScore);
          }
          const nextSl = this._predictNextSlide(this.cur.song, this.cur.slide);
          if (nextSl !== null && nextSl !== this.cur.slide) {
            this.preempted = { from: this.cur.slide, to: nextSl, at: t };
            this.cur = { song: this.cur.song, slide: nextSl };
            this.history = [];
            this.candidate = null;
            this.uttsOnCurSlide = 0;
            this.slideSeenTail = false;
            this.slidePassCount = 1;
            return this._result(true, 'preempt', preemptScore);
          }
        }
      }
      return this._result(false, 'same slide', best.score);
    }

    const floor = otherSong ? c.songSwitchFloor : withinFloor;
    const margin = best.score - curScore;
    const minMargin = otherSong ? c.songSwitchMargin : c.switchMargin;
    const passBg = otherSong ? best.score > bg : true;
    if (best.score >= floor && passBg && margin >= minMargin) {
      const same = this.candidate && this.candidate.song === best.song && (otherSong || this.candidate.slide === best.slide);
      this.candidate = { song: best.song, slide: best.slide, streak: same ? this.candidate.streak + 1 : 1 };
      const slides = this.profiles[best.song].slides;
      const from = this.cur.slide;
      const isExpected = !otherSong && (
        best.slide === from + 1
        || this._isRefrainStart(slides, best.slide)
        || (slides[best.slide].firstOfGroup && slides[from] && slides[best.slide].group === slides[from].group + 1)
      );
      const swFloor = isExpected ? c.strongSwitch : c.strongSwitchFar;
      const swMargin = isExpected ? c.strongMargin : c.strongMarginFar;
      const strong = !otherSong && newGrams.size >= c.minStrongGrams && best.score >= swFloor && margin >= swMargin;
      const confirmed = otherSong
        ? (this.candidate.streak >= c.songSwitchStreak && curSongBest <= c.songSwitchCurCeil)
        : this.candidate.streak >= 2;
      if (strong || confirmed) {
        this.preempted = null;
        this.uttsOnCurSlide = 1;
        this._recordConfirmedGroup(best.song, slides[best.slide].group);
        return this._lock(best, strong ? 'strong switch' : 'confirmed switch');
      }
      return this._result(false, 'candidate', best.score);
    }
    this.candidate = null;
    if (this.lastGoodT !== null && t - this.lastGoodT > c.lostAfterSec) return this._result(false, 'lost', best.score);
    return this._result(false, 'holding', best.score);
  }

  _lock(best, reason) {
    const prev = this.cur;
    const changed = !prev || prev.song !== best.song || prev.slide !== best.slide;
    this.cur = { song: best.song, slide: best.slide };
    this.candidate = null;
    this.startCandidate = null;
    if (changed) {
      this.slideSeenTail = false;
      this.slidePassCount = 1;
    }
    // evidence for the old slide must not vote again: keep only the newest observation
    if (this.history.length > 1) this.history = this.history.slice(-1);
    return this._result(changed, reason, best.score);
  }

  _result(switched, reason, confidence) {
    if (!this.cur) {
      return {
        switched: false,
        song: null,
        slide: null,
        group: null,
        isChorus: null,
        confidence,
        reason,
        preempted: false,
        refrainGroup: this.refrainGroup,
      };
    }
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
      preempted: Boolean(this.preempted),
      refrainGroup: this.refrainGroup,
    };
  }
}

module.exports = { SongFollower, buildSongProfile, DEFAULTS };
