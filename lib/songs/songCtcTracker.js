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

const { MutualKnnLogBand } = require('./logBandDiffusion');

const DEFAULTS = {
  lockPeak: 2.45,
  lockSongMargin: 0.55,
  lockRawMin: 1.35,
  lockContPeak: 2.25,
  lockContRawMin: 1.25,
  lockStreak: 2,
  lockMinSec: 4.0,
  leakyLock: true,
  lockEvThresh: 3.5,
  lockEvTauSec: 6.0,
  onsetBlendW: 0.25,
  uvFreshTauSec: 2.5,
  holdPeak: 1.55,
  holdRawMin: 0.65,
  holdEmaAlpha: 1.0,
  holdSmallNMax: 24,
  exitAfterSec: 30.0,
  switchPeakBonus: 0.25,
  switchMarginBonus: 0.20,
  switchStreak: 2,
  switchMinSec: 4.0,
  decay: 0.55,
  pStay: 1.0,
  pNext: 1.60,
  pChorus: 1.50,
  pNextStanza: 1.40,
  pChorusAny: 0.30,
  pPrev: -0.90,
  pFar: -3.0,
  minDwellSec: 2.0,
  farConfirmSec: 4.0,
  farZBonus: 0.70,
  evGate: true,
  scaleTransByEvidence: false,
  visDwellSec: 6.0,
  readExit: true,
  readExitPeakVarDb: 10.0,
  readExitVarDb: -15.0,
  readExitMinBlankDelta: 0.10,
  readExitBpBlankMax: 0.85,
  readExitStreak: 2,
  lockBlockSpeechVarDb: -22.0,
  offSlideBaseline: true,
  offSlideCap: 0.35,
  offSlideShrinkK: 8.0,
  offSlideAlphaMax: 0.85,
  offSlideHistMax: 120,
  offSlideSnrSkipRaw: 1.80,
  bpGateMargin: 0.85,
  bpGateRatio: 1.20,
  bpBranchUvW: 0.20,
  uvBranchUvW: 0.80,
  blankMin: 0.76,
  blankMax: 0.985,
  bpBlankMin: 0.72,
  uvFallbackBpMin: 0.76,
  uvFallbackBpMax: 0.93,
  staleOnUvSec: 3.2,
  minUvBpBlankDelta: 0.015,
  cleanBpBlankMin: 0.86,
  cleanRawMin: 2.35,
  useLogBand: true,
  lbWeight: 1.0,
  lbScale: 0.45,
  lbMaxBonus: 1.5,
  lbReanchorBonus: 2.5,
  useUvSeqGuard: true,
  uvSpecGain: 0.45,
  shortSlideRefTok: 24,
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
    this.lastObsT = null;
    this.holdEma = 0;
    this.maxStanzaGroup = -1;
    this.visitedGroups = new Set();
    this.lockCand = null;      // { song, streak, firstT }
    this.lockEv = new Map();   // song -> { e, nStrong, nSoft, firstT }
    this.switchCand = null;    // { song, streak, firstT }
    this.farCand = null;       // { slotIdx, firstT }
    this.visPend = null;       // { group, isChorus, firstT }
    this.peakVarDb = -Infinity;
    this.readExitStreak = 0;
    this.offHist = new Map();  // `${song}:${k}` -> number[] (off-slide raw residuals)
    this.lb = null;            // MutualKnnLogBand instance for currently locked song
    this.lbPending = [];       // recent 2 Hz LogBand frames accumulated before lock so first seconds aren't lost
    this.lastUvSeqId = null;
  }

  /** Re-anchor tracker after manual Jump to Pallavi or operator slide override. */
  reanchor(songIdx, slideIdx, t = null) {
    const slotIdx = this.slotByKey.get(`${songIdx}:${slideIdx}`);
    if (slotIdx === undefined) return false;
    const sIds = this._songSlots(songIdx);
    const prevSong = this.cur ? this.cur.song : null;
    this.cur = { song: songIdx, slide: slideIdx, slotIdx };
    this.bel = new Float32Array(sIds.length);
    const pos = sIds.indexOf(slotIdx);
    if (pos >= 0) this.bel[pos] = 1.0;
    const tUse = (t !== null && Number.isFinite(t)) ? t : this.lastObsT;
    if (t !== null && Number.isFinite(t)) {
      this.lastGoodT = t;
      this.curEnteredT = t;
    }
    const sl = this.slots[slotIdx];
    this.visitedGroups.add(sl.group);
    if (!sl.isChorus && sl.group > this.maxStanzaGroup) this.maxStanzaGroup = sl.group;
    this.lockCand = null;
    this.lockEv.clear();
    this.switchCand = null;
    this.farCand = null;
    if (this.lb && prevSong === songIdx && pos >= 0 && tUse !== null && Number.isFinite(tUse)) {
      this.lb.reanchor(tUse, pos);
    } else if (prevSong !== songIdx && this.cfg.useLogBand) {
      this.lb = new MutualKnnLogBand(
        sIds.length,
        sIds.map((j) => this.slots[j].isChorus)
      );
    }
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
    const tuArr = new Array(S).fill(0);
    const tbArr = new Array(S).fill(0);
    const bT6Arr = new Array(S).fill(0);
    const onUArr = new Array(S).fill(0);
    const onBArr = new Array(S).fill(0);
    let hasTrk = false;
    let hasT6 = false;
    let hasOn = false;
    const seen = new Array(S).fill(false);
    for (const row of scores) {
      const slotIdx = this.slotByKey.get(`${row.song}:${row.slide}`);
      if (slotIdx === undefined) continue;
      const bias = Number.isFinite(row.bias) ? Number(row.bias) : 0;
      const tokLen = Number.isFinite(row.tokLen) && row.tokLen > 0 ? Number(row.tokLen) : null;
      const shortScale = (c.shortSlideRefTok > 0 && tokLen !== null && tokLen < c.shortSlideRefTok)
        ? Math.sqrt(Math.max(4, tokLen) / c.shortSlideRefTok)
        : 1.0;
      const adj = (val) => (shortScale < 1.0 && val > 0 ? val * shortScale : val);
      uArr[slotIdx] = adj(Number(row.uv) - bias);
      bArr[slotIdx] = adj(Number(row.bp) - bias);
      if (Number.isFinite(row.trkUv) && Number.isFinite(row.trkBp)) {
        const tBias = Number.isFinite(row.trkBias) ? Number(row.trkBias) : 0;
        tuArr[slotIdx] = adj(Number(row.trkUv) - tBias);
        tbArr[slotIdx] = adj(Number(row.trkBp) - tBias);
        hasTrk = true;
      }
      if (Number.isFinite(row.bpT6)) {
        bT6Arr[slotIdx] = adj(Number(row.bpT6) - bias);
        hasT6 = true;
      }
      if (Number.isFinite(row.onUv) && Number.isFinite(row.onBp)) {
        const oBias = Number.isFinite(row.onBias) ? Number(row.onBias) : 0;
        onUArr[slotIdx] = adj(Number(row.onUv) - oBias);
        onBArr[slotIdx] = adj(Number(row.onBp) - oBias);
        hasOn = true;
      }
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
    const rawComb = new Array(S);
    for (let i = 0; i < S; i++) {
      f[i] = seen[i] ? wU * uc[i] + (1 - wU) * bc[i] : -10;
      rawComb[i] = seen[i] ? wU * uArr[i] + (1 - wU) * bArr[i] : 0;
    }

    const dt = (this.lastObsT !== null && Number.isFinite(t) && t > this.lastObsT)
      ? Math.min(12.0, t - this.lastObsT)
      : 2.0;
    if (Number.isFinite(t)) this.lastObsT = t;
    const decayStep = Math.pow(c.decay, dt / 4.0);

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
    const varDb = meta && Number.isFinite(meta.varDb) ? Number(meta.varDb) : null;
    const uvAgeSec = meta && Number.isFinite(meta.uvAgeSec) ? Math.max(0, Number(meta.uvAgeSec)) : 0;
    const uvSeqId = meta && Number.isFinite(meta.uvSeqId) ? Number(meta.uvSeqId) : null;
    const uvCadence = Boolean(meta && meta.uvCadence === true);
    const usedUvr = Boolean(meta && meta.usedUvr !== false && Number.isFinite(meta.uvBlank) && Number.isFinite(meta.bpBlank));
    // Buffer new 2 Hz LogBand frames while unlocked so the locked song starts with its opening context
    const lb2In = c.useLogBand && meta && Array.isArray(meta.lb2) ? meta.lb2 : null;
    if (lb2In && lb2In.length && !this.cur) {
      for (const fr of lb2In) {
        if (Array.isArray(fr) && fr.length >= 25) this.lbPending.push(fr);
      }
      if (this.lbPending.length > 40) this.lbPending.splice(0, this.lbPending.length - 40);
    }
    if (this.cur && varDb !== null && varDb > this.peakVarDb) {
      this.peakVarDb = varDb;
    }
    // Dry-solo-to-speech reading-exit gate (e.g. #2364 -> Psalm 96): ALWAYS evaluated FIRST on raw
    // (uvBlank, bpBlank, varDb) before any uvBlank>0.985 BP fallback so Psalm 96 exits cleanly.
    if (c.readExit && this.cur && varDb !== null && usedUvr) {
      const isRead = (
        this.peakVarDb > c.readExitPeakVarDb &&
        varDb < c.readExitVarDb &&
        (uvBlank - bpBlank) >= c.readExitMinBlankDelta &&
        bpBlank < c.readExitBpBlankMax
      );
      this.readExitStreak = isRead ? this.readExitStreak + 1 : 0;
      if (this.readExitStreak >= c.readExitStreak) {
        this.reset();
        return { ...this._result(false, 'reading exit', 0, 0, 'U', 'varDb'), lost: true };
      }
    } else {
      this.readExitStreak = 0;
    }
    // Prevent re-locking onto dry spoken reading killed by UVR (raw check before BP fallback).
    const speechKilledByUvr = (
      c.readExit &&
      varDb !== null &&
      usedUvr &&
      varDb < c.lockBlockSpeechVarDb &&
      (uvBlank - bpBlank) >= c.readExitMinBlankDelta &&
      bpBlank < c.readExitBpBlankMax
    );

    // UVR vocal-stem collapse fallback: strictly when uvBlank > blankMax (0.985) and BP shows singing
    // inside [0.76, 0.93] (strictly above prayer ~0.655 and below silence >0.94), evaluate on BP alone
    // with zero regression on normal audio (#2798/#2364/0-FP).
    let useBpEff = useBp;
    let usedUvrEff = usedUvr;
    let uvBlankEff = uvBlank;
    let peakEff = peak;
    let rawBestEff = rawBest;
    let bestJEff = bestJ;
    let bestSongEff = bestSong;
    let songMarginEff = songMargin;
    let fEff = f;
    let rawCombEff = rawComb;
    let uArrEff = uArr;
    let tuArrEff = tuArr;
    let onUArrEff = onUArr;
    let uvMode = usedUvr ? 'U' : 'B';
    let bestBIdx = validIdx[0];
    let bestUIdx = validIdx[0];
    for (const j of validIdx) {
      if (bArr[j] > bArr[bestBIdx]) bestBIdx = j;
      if (uArr[j] > uArr[bestUIdx]) bestUIdx = j;
    }
    // Attenuated-UVR BP-dominant fallback (e.g. loopback/limiting drops vocal stem level while BP
    // stays strong and singing-like): require UVR non-disagreement (uc[bestBIdx] >= 0) so we never
    // override active UVR rejection, and keep bpBlank inside [0.85, 0.93] (strictly above prayer).
    const uvAttenBpDom = (
      usedUvr &&
      !speechKilledByUvr &&
      uvBlank > 0.92 &&
      bpBlank >= 0.85 &&
      bpBlank <= 0.93 &&
      bArr[bestBIdx] >= 1.25 &&
      uArr[bestUIdx] < 1.10 &&
      bMargin >= 0.65 &&
      bc[bestBIdx] >= 2.20 &&
      uc[bestBIdx] >= 0.0
    );
    if (
      (usedUvr && uvBlank > c.blankMax && !speechKilledByUvr && bpBlank >= c.uvFallbackBpMin && bpBlank <= c.uvFallbackBpMax) ||
      uvAttenBpDom
    ) {
      uvMode = 'Uc';
      usedUvrEff = false;
      useBpEff = true;
      uvBlankEff = bpBlank;
      uArrEff = bArr;
      tuArrEff = tbArr;
      onUArrEff = onBArr;
      fEff = bc;
      rawCombEff = bArr;
      bestJEff = validIdx[0];
      for (const j of validIdx) {
        if (fEff[j] > fEff[bestJEff]) bestJEff = j;
      }
      peakEff = fEff[bestJEff];
      rawBestEff = bArr[bestJEff];
      bestSongEff = this.slots[bestJEff].song;
      let ob = -Infinity;
      for (const j of validIdx) {
        if (this.slots[j].song !== bestSongEff && fEff[j] > ob) ob = fEff[j];
      }
      songMarginEff = Number.isFinite(ob) ? peakEff - ob : peakEff;
    } else if (usedUvrEff && uvAgeSec >= c.staleOnUvSec && hasOn) {
      // Zero out stale >= 3.2 s onset suffix onUv without attenuating song-level UVR weight on !useBp
      onUArrEff = onBArr;
    }

    // Stale-UVR double-counting guard: when async UVR unexpectedly repeats uvSeqId in heavy-band mode (!useBp),
    // freeze offHist/visitedGroups writes and avoid re-injecting stale trkUv.
    // Planned K=2 inter-UVR hops (uvCadence === true) keep fresh BP advancing normally.
    const uvSeqSameAny = Boolean(
      c.useUvSeqGuard &&
      usedUvr &&
      uvSeqId !== null &&
      this.lastUvSeqId !== null &&
      uvSeqId === this.lastUvSeqId
    );
    const uvSeqSame = Boolean(!useBpEff && usedUvrEff && uvSeqSameAny);
    const uvPending = Boolean(this.cur && !uvCadence && uvSeqSame);
    if (uvSeqId !== null) this.lastUvSeqId = uvSeqId;
    // Attenuate stale async UVR weight in solo mode (useBp) so a 2-4 s old UVR frame from the
    // previous slide never pulls a freshly switched solo slide backward (e.g. #2364 4->3C->4).
    const wUTrk = !usedUvrEff ? 0.0 : (
      (useBpEff && uvAgeSec > 0 && c.uvFreshTauSec > 0)
        ? wU * Math.exp(-uvAgeSec / c.uvFreshTauSec)
        : wU
    );

    // 2D singing-vs-speech gate: when UVR is active, reject spoken sermons (where uvBlank ~= bpBlank <= 0.85)
    // unless raw match score is unmistakably strong; keep heavy-band singing (delta >= 0.015) and clean solo (bpBlank >= 0.86).
    const singingOk = !usedUvrEff || (
      (uvBlankEff - bpBlank) >= c.minUvBpBlankDelta ||
      bpBlank >= c.cleanBpBlankMin ||
      rawBestEff >= c.cleanRawMin
    );
    let gateFail = 'none';
    if (uvBlankEff < c.blankMin) gateFail = 'uvBLo';
    else if (uvBlankEff > c.blankMax) gateFail = 'uvBHi';
    else if (bpBlank < c.bpBlankMin) gateFail = 'bpBLo';
    else if (!singingOk) gateFail = 'diff';
    else if (!this.cur && speechKilledByUvr) gateFail = 'varDb';
    const blkOk = uvBlankEff >= c.blankMin && uvBlankEff <= c.blankMax && bpBlank >= c.bpBlankMin && singingOk;

    if (!this.cur) {
      // Hold lock evidence steady on ANY repeated uvSeqId (K=2 cadence, heavy-band or solo)
      // so one lucky speech/noise UVR frame can never count twice toward lockEvThresh / lockMinSec.
      // Exception: planned K=2 uvCadence hops when already in BP-only fallback (!usedUvrEff), where
      // BP evidence is fresh and repeated UVR is excluded from scoring.
      if (uvSeqSameAny && !(uvCadence && useBpEff && !usedUvrEff)) {
        return this._result(false, 'looking', peakEff, rawBestEff, uvMode, gateFail);
      }
      // When UVR is active and NOT collapsed by quiet/reverb masking (either uvBlank <= blankMax,
      // or uvBlank > blankMax with varDb > -15 dB), reject a BP-only lock spike if UVR actively
      // scores the candidate below the median (uZ < 0) OR strips dry speech (uvB-bpB >= 0.10, bpB < 0.85, rawU < 0.70).
      const uvLiveForLock = Boolean(useBpEff && usedUvr && (uvBlank <= c.blankMax || (varDb !== null && varDb > -15.0)));
      const uvDisagreesWithBp = Boolean(
        uvLiveForLock && (
          uc[bestJEff] < 0.0 ||
          ((uvBlank - bpBlank) >= c.readExitMinBlankDelta && bpBlank < c.readExitBpBlankMax && uArr[bestJEff] < 0.70)
        )
      );
      const strongLock = !uvDisagreesWithBp && blkOk && peakEff >= c.lockPeak && songMarginEff >= c.lockSongMargin && rawBestEff >= c.lockRawMin;
      // After 2 consecutive strong hops, allow a slightly softer continuation hop (still strictly
      // above songMargin and lockContRawMin) to complete lockMinSec=4.0 s when 1-chunk UVR dips ~0.01-0.10
      // (e.g. Dec 20 #2523: 13.5 s 1.43, 15.5 s 1.42, 17.5 s 1.34; 0 extra FP across all negative clips).
      const contLock = Boolean(
        !uvDisagreesWithBp &&
        this.lockCand &&
        this.lockCand.streak >= c.lockStreak &&
        this.lockCand.song === bestSongEff &&
        blkOk &&
        peakEff >= c.lockContPeak &&
        songMarginEff >= c.lockSongMargin &&
        rawBestEff >= c.lockContRawMin
      );
      if (c.leakyLock) {
        // Hop-invariant leaky evidence integrator: resilient across 1.5-3.5 s adaptive hops
        // while keeping 0 extra FPs across all negative clips (requires >= 1 strong hit and >= 4.0 s span).
        const decE = Math.exp(-dt / c.lockEvTauSec);
        const softHit = !uvDisagreesWithBp && !strongLock && blkOk && peakEff >= c.lockContPeak && songMarginEff >= c.lockSongMargin && rawBestEff >= c.lockContRawMin;
        for (const [kSong, st] of this.lockEv.entries()) {
          if (!speechKilledByUvr && kSong === bestSongEff && strongLock) {
            this.lockEv.set(kSong, { e: decE * st.e + dt, nStrong: st.nStrong + 1, nSoft: st.nSoft, firstT: st.firstT });
          } else if (!speechKilledByUvr && kSong === bestSongEff && softHit && st.nStrong >= 1) {
            this.lockEv.set(kSong, { e: decE * st.e + 0.60 * dt, nStrong: st.nStrong, nSoft: st.nSoft + 1, firstT: st.firstT });
          } else {
            const e2 = Math.max(0, decE * st.e - 0.80 * dt);
            if (e2 <= 0.01) this.lockEv.delete(kSong);
            else this.lockEv.set(kSong, { ...st, e: e2 });
          }
        }
        if (!speechKilledByUvr && !this.lockEv.has(bestSongEff) && strongLock) {
          this.lockEv.set(bestSongEff, { e: dt, nStrong: 1, nSoft: 0, firstT: t });
        }
        const curEv = this.lockEv.get(bestSongEff);
        if (
          !speechKilledByUvr &&
          curEv &&
          curEv.e >= c.lockEvThresh &&
          (t - curEv.firstT) >= c.lockMinSec - 1e-6 &&
          curEv.nStrong >= 1 &&
          (curEv.nStrong + curEv.nSoft) >= c.lockStreak
        ) {
          this._lockSlot(bestJEff, fEff, t, peakEff);
          return this._result(true, 'ctc lock', peakEff, rawBestEff, uvMode, gateFail);
        }
      } else if (!speechKilledByUvr && (strongLock || contLock)) {
        this.lockCand = this.lockCand && this.lockCand.song === bestSongEff
          ? { song: bestSongEff, streak: this.lockCand.streak + 1, firstT: this.lockCand.firstT }
          : { song: bestSongEff, streak: 1, firstT: t };
        const elapsed = Number.isFinite(t) ? (t - this.lockCand.firstT) : 0;
        if (this.lockCand.streak >= c.lockStreak && elapsed >= c.lockMinSec - 1e-6) {
          this._lockSlot(bestJEff, fEff, t, peakEff);
          return this._result(true, 'ctc lock', peakEff, rawBestEff, uvMode, gateFail);
        }
      } else {
        this.lockCand = null;
      }
      return this._result(false, 'looking', peakEff, rawBestEff, uvMode, gateFail);
    }

    const curSong = this.cur.song;
    const sIds = this._songSlots(curSong).filter((j) => seen[j]);
    let curMax = -Infinity;
    let curRawBest = 0;
    for (const j of sIds) {
      if (fEff[j] > curMax) {
        curMax = fEff[j];
        curRawBest = Math.max(uArrEff[j], bArr[j]);
      }
    }
    // Small-N hold rescue (e.g. twoLines=false with ~15 slides): 1-2 Pallavi siblings inflate
    // full-set RMS and self-compress peak z below holdPeak. Use bottom-70% RMS ONLY while already
    // locked (never for lock acquisition), preserving 0/165 negative FP and N>24 behavior.
    if (c.holdSmallNMax > 0 && validIdx.length >= 6 && validIdx.length <= c.holdSmallNMax) {
      const botSd = (arr, med) => {
        const dev = validIdx.map((i) => arr[i] - med).sort((a, b) => Math.abs(a) - Math.abs(b));
        const keep = dev.slice(0, Math.max(3, Math.floor(dev.length * 0.7)));
        return Math.sqrt(keep.reduce((a, b) => a + b * b, 0) / keep.length) + 1e-6;
      };
      const uMedHold = median(validIdx.map((i) => uArrEff[i]));
      const uSdHold = botSd(uArrEff, uMedHold);
      const bSdHold = botSd(bArr, bMed);
      const wUHold = usedUvrEff ? wU : 0.0;
      for (const j of sIds) {
        const zH = wUHold * ((uArrEff[j] - uMedHold) / uSdHold) + (1 - wUHold) * ((bArr[j] - bMed) / bSdHold);
        if (zH > curMax) {
          curMax = zH;
          curRawBest = Math.max(uArrEff[j], bArr[j]);
        }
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

    // Cross-song switch when another scheduled song clearly dominates for switchStreak hops & switchMinSec
    if (
      blkOk &&
      bestSongEff !== curSong &&
      peakEff >= c.lockPeak + c.switchPeakBonus &&
      songMarginEff >= c.lockSongMargin + c.switchMarginBonus &&
      rawBestEff >= c.lockRawMin
    ) {
      this.switchCand = this.switchCand && this.switchCand.song === bestSongEff
        ? { song: bestSongEff, streak: this.switchCand.streak + 1, firstT: this.switchCand.firstT }
        : { song: bestSongEff, streak: 1, firstT: t };
      const elapsedS = Number.isFinite(t) ? (t - this.switchCand.firstT) : 0;
      if (this.switchCand.streak >= c.switchStreak && elapsedS >= c.switchMinSec - 1e-6) {
        this._lockSlot(bestJEff, fEff, t, peakEff);
        return this._result(true, 'ctc song switch', peakEff, rawBestEff, uvMode, gateFail);
      }
    } else {
      this.switchCand = null;
    }

    if (t - this.lastGoodT >= c.exitAfterSec) {
      this.reset();
      return { ...this._result(false, 'lost', Math.max(0, curMax), curRawBest, uvMode, gateFail), lost: true };
    }

    // Commit visitedGroups/maxStanzaGroup only after real dwell with positive evidence so transient
    // clapping hops cannot skip stanzas permanently (GAP C). Freeze on stale uvPending ticks.
    if (c.evGate && this.visPend && !uvPending) {
      const pg = this.visPend;
      if (
        this.slots[this.cur.slotIdx].group === pg.group &&
        (t - pg.firstT) >= c.visDwellSec &&
        curRawBest >= c.holdRawMin * 1.1
      ) {
        this.visitedGroups.add(pg.group);
        if (!pg.isChorus && pg.group > this.maxStanzaGroup) this.maxStanzaGroup = pg.group;
        this.visPend = null;
      }
    }

    if (rawOk && sIds.length) {
      const allSongIds = this._songSlots(curSong);
      const M = allSongIds.length;
      if (!this.bel || this.bel.length !== M) {
        this.bel = new Float32Array(M);
      }
      const kCur = allSongIds.indexOf(this.cur.slotIdx);
      const emSong = new Float32Array(M);
      const vf = new Array(M);
      if (uvPending && hasTrk) {
        // Fresh BP only (no stale trkUv double-counting while async UVR is still in flight)
        for (let k = 0; k < M; k++) vf[k] = tbArr[allSongIds[k]];
      } else if (!useBpEff && hasTrk) {
        for (let k = 0; k < M; k++) {
          const id = allSongIds[k];
          vf[k] = wUTrk * tuArrEff[id] + (1 - wUTrk) * tbArr[id];
        }
      } else if (useBpEff && hasT6) {
        for (let k = 0; k < M; k++) {
          const id = allSongIds[k];
          vf[k] = wUTrk * uArrEff[id] + (1 - wUTrk) * (0.5 * bArr[id] + 0.5 * bT6Arr[id]);
        }
      } else {
        for (let k = 0; k < M; k++) vf[k] = rawCombEff[allSongIds[k]];
      }
      if (hasOn && c.onsetBlendW > 0) {
        for (let k = 0; k < M; k++) {
          const id = allSongIds[k];
          vf[k] += uvPending
            ? c.onsetBlendW * onBArr[id]
            : c.onsetBlendW * (wUTrk * onUArrEff[id] + (1 - wUTrk) * onBArr[id]);
        }
      }
      if (c.offSlideBaseline && M >= 2) {
        // SNR-aware capped off-slide baseline: tracks each slide's relative residual only when NOT
        // active and only in low/mid-SNR heavy-band singing, removing persistent bias (e.g. #2798:3)
        // without suppressing an active chorus. Freeze writes on stale uvPending ticks.
        if (!uvPending && curRawBest < c.offSlideSnrSkipRaw) {
          for (let k = 0; k < M; k++) {
            if (k === kCur || !seen[allSongIds[k]]) continue;
            const key = `${curSong}:${useBpEff ? 'bp' : 'uv'}:${k}`;
            let lst = this.offHist.get(key);
            if (!lst) {
              lst = [];
              this.offHist.set(key, lst);
            }
            lst.push(vf[k]);
            if (lst.length > c.offSlideHistMax) lst.shift();
          }
        }
        const bls = [];
        for (let k = 0; k < M; k++) {
          const lst = this.offHist.get(`${curSong}:${useBpEff ? 'bp' : 'uv'}:${k}`);
          if (lst && lst.length >= 4) bls.push({ k, val: median(lst), n: lst.length });
        }
        const medBl = bls.length ? median(bls.map((x) => x.val)) : 0;
        const adj = vf.slice();
        for (const item of bls) {
          const alpha = Math.min(c.offSlideAlphaMax, item.n / (item.n + c.offSlideShrinkK));
          const delta = Math.max(-c.offSlideCap, Math.min(c.offSlideCap, alpha * (item.val - medBl)));
          adj[item.k] = vf[item.k] - delta;
        }
        const aMed = median(adj);
        const aSd = Math.sqrt(adj.reduce((a, b) => a + (b - aMed) * (b - aMed), 0) / M) + 1e-6;
        for (let k = 0; k < M; k++) emSong[k] = seen[allSongIds[k]] ? (adj[k] - aMed) / aSd : -10;
      } else {
        for (let k = 0; k < M; k++) emSong[k] = fEff[allSongIds[k]];
      }

      // Damp emission gain on heavy-band uvPending ticks so noisy BP cannot corrupt belief mid-UVR
      if (uvPending) {
        for (let k = 0; k < M; k++) emSong[k] *= c.uvSpecGain;
      }

      // Mutual-kNN LogBand 2 Hz diffusion (pure acoustic repetition reinforcement; zero effect on lock/FP)
      if (c.useLogBand && this.lb && lb2In && lb2In.length) {
        let lastFi = -1;
        for (const fr of lb2In) {
          if (Array.isArray(fr) && fr.length >= 25) {
            const fi = this.lb.addFrame(Number(fr[0]), fr.slice(1, 25));
            if (fi >= 0) lastFi = fi;
          }
        }
        if (lastFi >= 0) {
          // Vote pure CTC evidence BEFORE adding LogBand bonus (prevents echo chambers!)
          const clarity = Math.max(0, curRawBest - c.holdRawMin);
          if (clarity > 0 && !uvPending) this.lb.addVote(lastFi, emSong, clarity);
          this.lb.diffuse();
          const qRes = this.lb.query(lastFi, {
            scale: c.lbScale,
            maxBonus: c.lbMaxBonus,
            reanchorBonus: c.lbReanchorBonus,
          });
          if (qRes && qRes.bonus) {
            for (let k = 0; k < M; k++) emSong[k] += c.lbWeight * qRes.bonus[k];
          }
        }
      }

      const gT = c.scaleTransByEvidence ? Math.min(1.0, Math.max(0.20, (curRawBest - 0.35) / 0.85)) : 1.0;
      const nextBel = new Float32Array(M);
      for (let kj = 0; kj < M; kj++) {
        const gj = allSongIds[kj];
        let bestPrev = -Infinity;
        for (let ki = 0; ki < M; ki++) {
          const gi = allSongIds[ki];
          const { en, ec, es } = this._nextExpected(curSong, gi);
          let trans = c.pFar;
          if (gi === gj) trans = c.pStay;
          else if (en.has(gj)) trans = c.pStay + gT * (c.pNext - c.pStay);
          else if (ec.has(gj)) trans = c.pStay + gT * (c.pChorus - c.pStay);
          else if (es.has(gj)) trans = c.pStay + gT * (c.pNextStanza - c.pStay);
          else if (this.slots[gj].isChorus && this.slots[gj].firstOfGroup) trans = c.pChorusAny;
          else if (gj === gi - 1) trans = c.pPrev;
          const v = decayStep * this.bel[ki] + trans;
          if (v > bestPrev) bestPrev = v;
        }
        nextBel[kj] = bestPrev + emSong[kj];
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
        const { en, ec, es } = this._nextExpected(curSong, this.cur.slotIdx);
        const isExpected = en.has(jTop) || ec.has(jTop) || es.has(jTop);
        let commit = false;
        let reason = 'ctc slide';
        if (isExpected) {
          commit = true;
          this.farCand = null;
        } else {
          this.farCand = this.farCand && this.farCand.slotIdx === jTop
            ? this.farCand
            : { slotIdx: jTop, firstT: t };
          const farElapsed = Number.isFinite(t) ? (t - this.farCand.firstT) : 0;
          const zDiff = kCur >= 0 ? (emSong[kTop] - emSong[kCur]) : 0;
          if (zDiff >= c.farZBonus + 0.8 || (farElapsed >= c.farConfirmSec - 1e-6 && zDiff >= 0)) {
            commit = true;
            reason = 'ctc slide';
            this.farCand = null;
          }
        }
        if (commit) {
          const sl = this.slots[jTop];
          this.cur = { song: sl.song, slide: sl.slide, slotIdx: jTop };
          this.curEnteredT = t;
          if (c.evGate) {
            this.visPend = { group: sl.group, isChorus: sl.isChorus, firstT: t };
          } else {
            this.visitedGroups.add(sl.group);
            if (!sl.isChorus && sl.group > this.maxStanzaGroup) this.maxStanzaGroup = sl.group;
          }
          return this._result(true, reason, curMax, curRawBest, uvMode, gateFail);
        }
      } else {
        this.farCand = null;
      }
    }
    return this._result(false, rawOk ? 'same slide' : 'holding', Math.max(0, curMax), curRawBest, uvMode, gateFail);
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
    this.lockEv.clear();
    this.switchCand = null;
    this.farCand = null;
    this.visPend = { group: sl.group, isChorus: sl.isChorus, firstT: t };
    this.peakVarDb = -Infinity;
    this.readExitStreak = 0;
    if (this.cfg.useLogBand) {
      this.lb = new MutualKnnLogBand(
        sIds.length,
        sIds.map((j) => this.slots[j].isChorus)
      );
      for (const fr of this.lbPending) {
        if (Array.isArray(fr) && fr.length >= 25) {
          this.lb.addFrame(Number(fr[0]), fr.slice(1, 25));
        }
      }
      this.lbPending = [];
    } else {
      this.lb = null;
    }
  }

  _result(switched, reason, zPeak, rawBest = 0, uvMode = 'B', gateFail = 'none') {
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
        uvMode,
        gateFail,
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
      uvMode,
      gateFail,
      preempted: false,
      refrainGroup: null,
    };
  }
}

module.exports = { SongCtcTracker, DEFAULTS, calibrateCtcConfidence };
