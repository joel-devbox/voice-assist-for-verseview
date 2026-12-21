'use strict';

/**
 * Dual-Gate Semi-Markov HMM worship song tracker driven directly by closed-set
 * PMI-Viterbi CTC scores from service/worship_ctc.py.
 *
 * Design:
 *  - Clean solo singing (sharp bandpass peak, e.g. #2364): weights bandpass 80% / UVR 20%.
 *  - Heavy-band congregational singing (clapping/reverb, e.g. #2523, #2798): weights UVR 85% / BP 15%.
 *  - Lock gate: requires 2 consecutive hops above (lockPeak, lockSongMargin) with
 *    acoustic blank probability inside [blankMin, blankMax] (rejects dense spoken prayer
 *    ~0.65-0.70 and silent/instrumental intros ~0.97).
 *  - Within-song HMM: Malayalam Pentecostal progression prior (next slide in group,
 *    stanza_last -> Pallavi/Chorus, Pallavi -> next unvisited stanza) with minDwellSec.
 *  - Hold / Exit: smoothed song evidence refreshes lastGoodT; exits to IDLE cleanly
 *    during extended vamps/readings/silence after exitAfterSec.
 */

const DEFAULTS = {
  lockPeak: 2.45,
  lockSongMargin: 0.55,
  lockRawMin: 1.35,
  lockStreak: 2,
  holdPeak: 1.55,
  holdRawMin: 0.40,
  holdEmaAlpha: 1.0,
  exitAfterSec: 28.0,
  switchPeakBonus: 0.25,
  switchMarginBonus: 0.20,
  switchStreak: 2,
  decay: 0.60,
  pStay: 0.80,
  pNext: 2.0,
  pChorus: 2.0,
  pNextStanza: 1.80,
  pChorusAny: 0.70,
  pPrev: -0.60,
  pFar: -2.0,
  minDwellSec: 6.0,
  bpGateMargin: 0.85,
  bpGateRatio: 1.20,
  bpBranchUvW: 0.20,
  uvBranchUvW: 0.80,
  blankMin: 0.76,
  blankMax: 0.985,
  bpBlankMin: 0.72,
  minUvBpBlankDelta: 0.015,
  cleanBpBlankMin: 0.86,
  cleanRawMin: 2.35,
};

/**
 * Empirically calibrated confidence (0.15..0.98) mapped from raw score-minus-bias
 * (primary signal) with mild z-score adjustment.
 * Across 20 real church recordings (448 positive + 313 negative hops):
 *   raw >= 2.0 -> 100.0% song accuracy, 1.5..2.0 -> 89.5%, 1.0..1.5 -> 75.0%.
 */
function calibrateCtcConfidence(rawBest, zPeak) {
  const r = Math.max(0, Number.isFinite(rawBest) ? rawBest : 0);
  const z = Math.max(0, Number.isFinite(zPeak) ? zPeak : 0);
  let base;
  if (r >= 2.5) base = 0.94 + Math.min(0.04, (r - 2.5) * 0.02);
  else if (r >= 2.0) base = 0.88 + (r - 2.0) * 0.12;
  else if (r >= 1.5) base = 0.76 + (r - 1.5) * 0.24;
  else if (r >= 1.0) base = 0.58 + (r - 1.0) * 0.36;
  else base = 0.25 + r * 0.33;
  const zAdj = z < 1.5 ? -0.10 : (z >= 3.5 ? 0.02 : 0);
  return Math.max(0.15, Math.min(0.98, Math.round((base + zAdj) * 100) / 100));
}

function median(arr) {
  if (!arr.length) return 0;
  const s = arr.slice().sort((a, b) => a - b);
  const mid = s.length >> 1;
  return (s.length & 1) ? s[mid] : 0.5 * (s[mid - 1] + s[mid]);
}

function topMargin(arr) {
  if (arr.length < 2) return 0;
  let a = -Infinity;
  let b = -Infinity;
  for (let i = 0; i < arr.length; i++) {
    const v = arr[i];
    if (v >= a) {
      b = a;
      a = v;
    } else if (v > b) {
      b = v;
    }
  }
  return a - b;
}

class SongCtcTracker {
  /**
   * @param {Array<{songId,itemId,title,slides:Array<{index,group,isChorus}>}>} songs
   * @param {object} [opts]
   */
  constructor(songs, opts = {}) {
    this.cfg = { ...DEFAULTS, ...opts };
    this.profiles = songs || [];
    this.slots = [];       // flat index across all slides with CTC scores
    this.slotByKey = new Map();
    this.profiles.forEach((p, si) => {
      (p.slides || []).forEach((sl, sli) => {
        const key = `${si}:${sl.index != null ? sl.index : sli}`;
        const slot = {
          song: si,
          slide: sl.index != null ? sl.index : sli,
          group: sl.group != null ? sl.group : 0,
          isChorus: Boolean(sl.isChorus),
          firstOfGroup: false,
          lastOfGroup: false,
        };
        this.slotByKey.set(key, this.slots.length);
        this.slots.push(slot);
      });
    });
    for (let i = 0; i < this.slots.length; i++) {
      const cur = this.slots[i];
      cur.firstOfGroup = i === 0 || this.slots[i - 1].song !== cur.song || this.slots[i - 1].group !== cur.group;
      cur.lastOfGroup = i === this.slots.length - 1 || this.slots[i + 1].song !== cur.song || this.slots[i + 1].group !== cur.group;
    }
    this.reset();
  }

  reset() {
    this.cur = null;           // { song, slide, slotIdx }
    this.bel = null;           // Float32Array for current song's slides
    this.lastGoodT = -Infinity;
    this.curEnteredT = -Infinity;
    this.holdEma = 0;
    this.maxStanzaGroup = -1;
    this.visitedGroups = new Set();
    this.lockCand = null;      // { song, streak }
    this.switchCand = null;    // { song, streak }
  }

  /** Re-anchor tracker after manual Jump to Pallavi or operator slide override. */
  reanchor(songIdx, slideIdx, t = null) {
    const slotIdx = this.slotByKey.get(`${songIdx}:${slideIdx}`);
    if (slotIdx === undefined) return false;
    const sIds = this._songSlots(songIdx);
    this.cur = { song: songIdx, slide: slideIdx, slotIdx };
    this.bel = new Float32Array(sIds.length);
    const pos = sIds.indexOf(slotIdx);
    if (pos >= 0) this.bel[pos] = 1.0;
    if (t !== null && Number.isFinite(t)) {
      this.lastGoodT = t;
      this.curEnteredT = t;
    }
    const sl = this.slots[slotIdx];
    this.visitedGroups.add(sl.group);
    if (!sl.isChorus && sl.group > this.maxStanzaGroup) this.maxStanzaGroup = sl.group;
    this.lockCand = null;
    this.switchCand = null;
    return true;
  }

  _songSlots(songIdx) {
    const out = [];
    for (let i = 0; i < this.slots.length; i++) {
      if (this.slots[i].song === songIdx) out.push(i);
    }
    return out;
  }

  _nextExpected(songIdx, slotIdx) {
    const sIds = this._songSlots(songIdx);
    const cur = this.slots[slotIdx];
    const en = new Set();
    const ec = new Set();
    const es = new Set();
    if (!cur.lastOfGroup && slotIdx + 1 < this.slots.length && this.slots[slotIdx + 1].song === songIdx) {
      en.add(slotIdx + 1);
    } else if (!cur.isChorus) {
      const chs = sIds.filter((j) => this.slots[j].isChorus && this.slots[j].firstOfGroup);
      if (chs.length) {
        for (const j of chs) ec.add(j);
      } else if (slotIdx + 1 < this.slots.length && this.slots[slotIdx + 1].song === songIdx) {
        en.add(slotIdx + 1);
      }
    } else {
      // When locked on Chorus before any stanza is visited, advance forward to cur.group + 1
      // instead of jumping backward to a pre-chorus stanza at group 0 (e.g. #2364 slide=0 dip).
      const targetGrp = this.maxStanzaGroup >= 0 ? this.maxStanzaGroup + 1 : cur.group + 1;
      const nxt = sIds.filter(
        (j) => !this.slots[j].isChorus && this.slots[j].firstOfGroup && this.slots[j].group === targetGrp
      );
      if (nxt.length) {
        for (const j of nxt) es.add(j);
      } else {
        const fwd = sIds.filter(
          (j) => !this.slots[j].isChorus && this.slots[j].firstOfGroup && this.slots[j].group > cur.group && !this.visitedGroups.has(this.slots[j].group)
        );
        const unv = fwd.length
          ? fwd
          : sIds.filter(
            (j) => !this.slots[j].isChorus && this.slots[j].firstOfGroup && !this.visitedGroups.has(this.slots[j].group)
          );
        if (unv.length) es.add(unv[0]);
        else if (slotIdx + 1 < this.slots.length && this.slots[slotIdx + 1].song === songIdx) en.add(slotIdx + 1);
      }
    }
    return { en, ec, es };
  }

  /**
   * Observe one dual-branch CTC score vector from Python.
   * @param {Array<{song,slide,uv,bp,bias}>} scores
   * @param {{uvBlank?:number,bpBlank?:number,usedUvr?:boolean}} meta
   * @param {number} t audio timestamp in seconds
   */
  observe(scores, meta, t) {
    const c = this.cfg;
    const S = this.slots.length;
    if (!S || !Array.isArray(scores) || !scores.length) {
      return this._result(false, this.cur ? 'holding' : 'looking', 0);
    }

    const uArr = new Array(S).fill(0);
    const bArr = new Array(S).fill(0);
    const seen = new Array(S).fill(false);
    for (const row of scores) {
      const slotIdx = this.slotByKey.get(`${row.song}:${row.slide}`);
      if (slotIdx === undefined) continue;
      const bias = Number.isFinite(row.bias) ? Number(row.bias) : 0;
      uArr[slotIdx] = Number(row.uv) - bias;
      bArr[slotIdx] = Number(row.bp) - bias;
      seen[slotIdx] = true;
    }
    const validIdx = [];
    for (let i = 0; i < S; i++) if (seen[i]) validIdx.push(i);
    if (validIdx.length < 2) {
      return this._result(false, this.cur ? 'holding' : 'looking', 0);
    }

    const uMed = median(validIdx.map((i) => uArr[i]));
    const bMed = median(validIdx.map((i) => bArr[i]));
    const uRaw = validIdx.map((i) => uArr[i] - uMed);
    const bRaw = validIdx.map((i) => bArr[i] - bMed);
    const uSd = Math.sqrt(uRaw.reduce((a, b) => a + b * b, 0) / validIdx.length) + 1e-6;
    const bSd = Math.sqrt(bRaw.reduce((a, b) => a + b * b, 0) / validIdx.length) + 1e-6;
    const uc = new Array(S).fill(-10);
    const bc = new Array(S).fill(-10);
    for (const i of validIdx) {
      uc[i] = (uArr[i] - uMed) / uSd;
      bc[i] = (bArr[i] - bMed) / bSd;
    }
    const uMargin = topMargin(validIdx.map((i) => uc[i]));
    const bMargin = topMargin(validIdx.map((i) => bc[i]));
    const useBp = bMargin > c.bpGateMargin && bMargin > uMargin * c.bpGateRatio;
    const wU = useBp ? c.bpBranchUvW : c.uvBranchUvW;
    const f = new Array(S);
    for (let i = 0; i < S; i++) {
      f[i] = seen[i] ? wU * uc[i] + (1 - wU) * bc[i] : -10;
    }

    let bestJ = validIdx[0];
    for (const j of validIdx) {
      if (f[j] > f[bestJ]) bestJ = j;
    }
    const peak = f[bestJ];
    const rawBest = Math.max(uArr[bestJ], bArr[bestJ]);
    const bestSong = this.slots[bestJ].song;
    let otherSongBest = -Infinity;
    for (const j of validIdx) {
      if (this.slots[j].song !== bestSong && f[j] > otherSongBest) otherSongBest = f[j];
    }
    const songMargin = Number.isFinite(otherSongBest) ? peak - otherSongBest : peak;

    const uvBlank = meta && Number.isFinite(meta.uvBlank) ? Number(meta.uvBlank) : 0.90;
    const bpBlank = meta && Number.isFinite(meta.bpBlank) ? Number(meta.bpBlank) : 0.85;
    const usedUvr = Boolean(meta && meta.usedUvr !== false && Number.isFinite(meta.uvBlank) && Number.isFinite(meta.bpBlank));
    // 2D singing-vs-speech gate: when UVR is active, reject spoken sermons (where uvBlank ~= bpBlank <= 0.85)
    // unless raw match score is unmistakably strong; keep heavy-band singing (delta >= 0.015) and clean solo (bpBlank >= 0.86).
    const singingOk = !usedUvr || (
      (uvBlank - bpBlank) >= c.minUvBpBlankDelta ||
      bpBlank >= c.cleanBpBlankMin ||
      rawBest >= c.cleanRawMin
    );
    const blkOk = uvBlank >= c.blankMin && uvBlank <= c.blankMax && bpBlank >= c.bpBlankMin && singingOk;

    if (!this.cur) {
      if (blkOk && peak >= c.lockPeak && songMargin >= c.lockSongMargin && rawBest >= c.lockRawMin) {
        this.lockCand = this.lockCand && this.lockCand.song === bestSong
          ? { song: bestSong, streak: this.lockCand.streak + 1 }
          : { song: bestSong, streak: 1 };
        if (this.lockCand.streak >= c.lockStreak) {
          this._lockSlot(bestJ, f, t, peak);
          return this._result(true, 'ctc lock', peak, rawBest);
        }
      } else {
        this.lockCand = null;
      }
      return this._result(false, 'looking', peak, rawBest);
    }

    const curSong = this.cur.song;
    const sIds = this._songSlots(curSong).filter((j) => seen[j]);
    let curMax = -Infinity;
    let curRawBest = 0;
    for (const j of sIds) {
      if (f[j] > curMax) {
        curMax = f[j];
        curRawBest = Math.max(uArr[j], bArr[j]);
      }
    }
    const rawOk = blkOk && curMax >= c.holdPeak && curRawBest >= c.holdRawMin;
    if (curMax > -Infinity) {
      this.holdEma = c.holdEmaAlpha * curMax + (1 - c.holdEmaAlpha) * this.holdEma;
    }
    // Refresh exit timer only when singing evidence is genuinely holding (blocks lone vamp spikes)
    if (rawOk && this.holdEma >= c.holdPeak * 0.95) {
      this.lastGoodT = t;
    }

    // Cross-song switch when another scheduled song clearly dominates for switchStreak consecutive hops
    if (
      blkOk &&
      bestSong !== curSong &&
      peak >= c.lockPeak + c.switchPeakBonus &&
      songMargin >= c.lockSongMargin + c.switchMarginBonus &&
      rawBest >= c.lockRawMin
    ) {
      this.switchCand = this.switchCand && this.switchCand.song === bestSong
        ? { song: bestSong, streak: this.switchCand.streak + 1 }
        : { song: bestSong, streak: 1 };
      if (this.switchCand.streak >= c.switchStreak) {
        this._lockSlot(bestJ, f, t, peak);
        return this._result(true, 'ctc song switch', peak, rawBest);
      }
    } else {
      this.switchCand = null;
    }

    if (t - this.lastGoodT >= c.exitAfterSec) {
      this.reset();
      return { ...this._result(false, 'lost', Math.max(0, curMax), curRawBest), lost: true };
    }

    if (rawOk && sIds.length) {
      const allSongIds = this._songSlots(curSong);
      const M = allSongIds.length;
      if (!this.bel || this.bel.length !== M) {
        this.bel = new Float32Array(M);
      }
      const nextBel = new Float32Array(M);
      for (let kj = 0; kj < M; kj++) {
        const gj = allSongIds[kj];
        let bestPrev = -Infinity;
        for (let ki = 0; ki < M; ki++) {
          const gi = allSongIds[ki];
          const { en, ec, es } = this._nextExpected(curSong, gi);
          let trans = c.pFar;
          if (gi === gj) trans = c.pStay;
          else if (en.has(gj)) trans = c.pNext;
          else if (ec.has(gj)) trans = c.pChorus;
          else if (es.has(gj)) trans = c.pNextStanza;
          else if (this.slots[gj].isChorus && this.slots[gj].firstOfGroup) trans = c.pChorusAny;
          else if (gj === gi - 1) trans = c.pPrev;
          const v = c.decay * this.bel[ki] + trans;
          if (v > bestPrev) bestPrev = v;
        }
        nextBel[kj] = bestPrev + f[gj];
      }
      let maxB = -Infinity;
      let kTop = 0;
      for (let k = 0; k < M; k++) {
        if (nextBel[k] > maxB) {
          maxB = nextBel[k];
          kTop = k;
        }
      }
      for (let k = 0; k < M; k++) nextBel[k] -= maxB;
      this.bel = nextBel;
      const jTop = allSongIds[kTop];
      if (jTop !== this.cur.slotIdx && t - this.curEnteredT >= c.minDwellSec) {
        const sl = this.slots[jTop];
        this.cur = { song: sl.song, slide: sl.slide, slotIdx: jTop };
        this.curEnteredT = t;
        this.visitedGroups.add(sl.group);
        if (!sl.isChorus && sl.group > this.maxStanzaGroup) this.maxStanzaGroup = sl.group;
        return this._result(true, 'ctc slide', curMax, curRawBest);
      }
    }
    return this._result(false, rawOk ? 'same slide' : 'holding', Math.max(0, curMax), curRawBest);
  }

  _lockSlot(slotIdx, f, t, peak) {
    const sl = this.slots[slotIdx];
    const sIds = this._songSlots(sl.song);
    const bel = new Float32Array(sIds.length);
    let maxB = -Infinity;
    for (let k = 0; k < sIds.length; k++) {
      bel[k] = f[sIds[k]];
      if (bel[k] > maxB) maxB = bel[k];
    }
    for (let k = 0; k < sIds.length; k++) bel[k] -= maxB;
    this.cur = { song: sl.song, slide: sl.slide, slotIdx };
    this.bel = bel;
    this.lastGoodT = t;
    this.curEnteredT = t;
    this.holdEma = peak;
    this.maxStanzaGroup = -1;
    this.visitedGroups = new Set([sl.group]);
    if (!sl.isChorus) this.maxStanzaGroup = sl.group;
    this.lockCand = null;
    this.switchCand = null;
  }

  _result(switched, reason, zPeak, rawBest = 0) {
    const normConf = calibrateCtcConfidence(rawBest, zPeak);
    if (!this.cur) {
      return {
        switched: false,
        song: null,
        slide: null,
        group: null,
        isChorus: null,
        confidence: normConf,
        reason,
        preempted: false,
        refrainGroup: null,
      };
    }
    const p = this.profiles[this.cur.song];
    const sl = this.slots[this.cur.slotIdx];
    return {
      switched,
      song: this.cur.song,
      songId: p.id != null ? p.id : p.songId,
      itemId: p.itemId != null ? p.itemId : null,
      title: p.title || '',
      slide: sl.slide,
      group: sl.group,
      isChorus: sl.isChorus,
      confidence: normConf,
      reason,
      preempted: false,
      refrainGroup: null,
    };
  }
}

module.exports = { SongCtcTracker, DEFAULTS, calibrateCtcConfidence };
