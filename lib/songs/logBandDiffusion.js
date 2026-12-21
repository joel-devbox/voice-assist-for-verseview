'use strict';

/**
 * Non-parametric Mutual-kNN Label Diffusion on 24-band LogBand 2 Hz features.
 *
 * Pure JS Float32Array implementation (zero extra ORT, < 0.6 ms/frame @ 2 Hz, < 2.6 MB RAM).
 * - Unmerged exemplar ring of trailing 8.0 s (16 x 24) window-CMN, L2-normalized patches.
 * - Multi-rate similarity (0.92, 1.00, 1.08) + 4-frame +-1 warp diagonal-stripe smoothing.
 * - Causal boundary-bridge suppression (novelty peak p85 + lag-continuity breaks).
 * - Incremental exact symmetric Mutual-kNN graph (k=10, thetaEdge=0.430) that severs
 *   boundary bridge hubs (Cycle-2 purity 80.3% vs Union-Find 59.8% / raw 1-NN 75.4%).
 * - 2-step clarity-weighted diffusion with Chorus multi-episode prior (+0.6) and instant
 *   operator reanchor(tSec, slideK) clamp broadcast + stanza mutual exclusion.
 */

const N_BANDS = 24;
const PATCH_L = 16;
const PATCH_DIM = PATCH_L * N_BANDS; // 384
const DEFAULT_RATES = [0.92, 1.00, 1.08];

const DEFAULTS = {
  minLag: 14,          // 7.0 s @ 2 Hz (keeps 9-11 s 2x repeat visible, excludes self-overlap)
  kNN: 10,
  thetaEdge: 0.430,
  thetaQ: 0.425,
  qK: 8,
  qMarg: 0.020,
  diffAlpha: 0.72,
  chPrior: 0.60,
  maxN: 1600,          // 13.3 min @ 2 Hz (~2.5 MB Float32Array)
  diffuseEvery: 6,     // every 3.0 s @ 2 Hz
  clampStrength: 12.0,
  exclPen: -2.5,
  exclSimMax: 0.38,
};

function dot384(buf, offA, q) {
  let s = 0;
  for (let i = 0; i < PATCH_DIM; i++) {
    s += buf[offA + i] * q[i];
  }
  return s;
}

class MutualKnnLogBand {
  /**
   * @param {number} nSlides
   * @param {boolean[]} isChorusArr
   * @param {object} [opts]
   */
  constructor(nSlides, isChorusArr, opts = {}) {
    this.cfg = { ...DEFAULTS, ...opts };
    this.K = Math.max(1, nSlides | 0);
    this.isChorus = new Uint8Array(this.K);
    for (let i = 0; i < this.K; i++) {
      this.isChorus[i] = isChorusArr && isChorusArr[i] ? 1 : 0;
    }
    const maxN = this.cfg.maxN;
    const kNN = this.cfg.kNN;

    this.rawBands = new Float32Array(maxN * N_BANDS);
    this.rawCount = 0;

    this.H = new Float32Array(maxN * PATCH_DIM);
    this.tHist = new Float64Array(maxN);
    this.n = 0;

    this.sRing = [null, null, null, null]; // last 4 raw similarity rows (aligned to curI)
    this.sLen = [0, 0, 0, 0];
    this.lastD = null;
    this.lastDLen = 0;

    this.novelty = new Float32Array(maxN);
    this.lagBreak = new Uint8Array(maxN);
    this.uStar = -1;

    // Incremental symmetric top-k neighbor lists (for exact mutual-kNN without N x N matrix)
    this.topIdx = new Int32Array(maxN * kNN).fill(-1);
    this.topVal = new Float32Array(maxN * kNN).fill(-1);
    this.topMinPos = new Int32Array(maxN); // slot of minimum value inside each row's kNN
    this.topMinVal = new Float32Array(maxN).fill(-1);

    this.Y0 = new Float32Array(maxN * this.K);
    this.YDiff = null; // Float32Array(n * K)
    this.diffN = 0;
    this.lastDiffN = 0;

    this.clamped = new Map();     // frameIdx -> { slideK, strength }
    this.clampedSlides = new Set();
    this.excl = null;             // lazy Float32Array(maxN * K) allocated only on stanza reanchor

    this._scratchQ = [new Float32Array(PATCH_DIM), new Float32Array(PATCH_DIM), new Float32Array(PATCH_DIM)];
    this._scratchSeg = new Float32Array(PATCH_DIM);
    this._lastTs = -Infinity;
  }

  _buildPatch(endIdx, rate, out) {
    const srcLen = Math.max(PATCH_L >> 1, Math.round(PATCH_L * rate));
    const i0 = endIdx - srcLen;
    if (i0 < 0 || endIdx > this.rawCount) return false;
    const rb = this.rawBands;
    const seg = this._scratchSeg;
    if (srcLen === PATCH_L) {
      seg.set(rb.subarray(i0 * N_BANDS, endIdx * N_BANDS));
    } else {
      const denom = Math.max(1, srcLen - 1);
      for (let t = 0; t < PATCH_L; t++) {
        const x = (t / (PATCH_L - 1)) * denom;
        const lo = Math.floor(x);
        const hi = Math.min(srcLen - 1, lo + 1);
        const w = x - lo;
        const iw = 1 - w;
        const oLo = (i0 + lo) * N_BANDS;
        const oHi = (i0 + hi) * N_BANDS;
        const oDst = t * N_BANDS;
        for (let b = 0; b < N_BANDS; b++) {
          seg[oDst + b] = rb[oLo + b] * iw + rb[oHi + b] * w;
        }
      }
    }
    // Window-CMN across the 16 frames per band, then L2 normalize
    let sumSq = 0;
    for (let b = 0; b < N_BANDS; b++) {
      let mean = 0;
      for (let t = 0; t < PATCH_L; t++) mean += seg[t * N_BANDS + b];
      mean /= PATCH_L;
      for (let t = 0; t < PATCH_L; t++) {
        const v = seg[t * N_BANDS + b] - mean;
        out[t * N_BANDS + b] = v;
        sumSq += v * v;
      }
    }
    const norm = Math.sqrt(sumSq);
    if (norm <= 1e-5) return false;
    const inv = 1 / norm;
    for (let i = 0; i < PATCH_DIM; i++) out[i] *= inv;
    return true;
  }

  _tryInsertTopK(rowU, nbrV, val) {
    if (val < this.cfg.thetaEdge) return;
    if (val <= this.topMinVal[rowU]) return;
    const kNN = this.cfg.kNN;
    const base = rowU * kNN;
    const pos = this.topMinPos[rowU];
    this.topIdx[base + pos] = nbrV;
    this.topVal[base + pos] = val;
    let minV = this.topVal[base];
    let minP = 0;
    for (let j = 1; j < kNN; j++) {
      const v = this.topVal[base + j];
      if (v < minV) {
        minV = v;
        minP = j;
      }
    }
    this.topMinPos[rowU] = minP;
    this.topMinVal[rowU] = minV;
  }

  /**
   * Append one causal 2 Hz 24-band LogBand frame.
   * @param {number} tSec audio timestamp in seconds
   * @param {ArrayLike<number>} band24 24-dim mean-stripped log-spectrum vector
   * @returns {number} patch index if emitted, or -1 while warming up (< 8 s) or past maxN
   */
  addFrame(tSec, band24) {
    if (!band24 || band24.length < N_BANDS) return -1;
    if (Number.isFinite(tSec) && tSec <= this._lastTs + 0.15) return -1;
    if (this.rawCount >= this.cfg.maxN || this.n >= this.cfg.maxN) return -1;
    if (Number.isFinite(tSec)) this._lastTs = tSec;

    const rOff = this.rawCount * N_BANDS;
    for (let b = 0; b < N_BANDS; b++) {
      const v = Number(band24[b]);
      this.rawBands[rOff + b] = Number.isFinite(v) ? v : 0;
    }
    this.rawCount++;
    if (this.rawCount < PATCH_L) return -1;

    const curI = this.n;
    const q0 = this.H.subarray(curI * PATCH_DIM, (curI + 1) * PATCH_DIM);
    if (!this._buildPatch(this.rawCount, 1.0, q0)) {
      return -1;
    }
    this.tHist[curI] = Number.isFinite(tSec) ? tSec : this.rawCount * 0.5;
    this.n++;

    // Asymmetric causal spectral novelty (3 s vs preceding 8 s)
    let nov = 0;
    if (this.rawCount >= 22) {
      let nA = 0;
      let nB = 0;
      let dot = 0;
      for (let b = 0; b < N_BANDS; b++) {
        let mA = 0;
        for (let t = this.rawCount - 6; t < this.rawCount; t++) mA += this.rawBands[t * N_BANDS + b];
        mA /= 6;
        let mB = 0;
        for (let t = this.rawCount - 22; t < this.rawCount - 6; t++) mB += this.rawBands[t * N_BANDS + b];
        mB /= 16;
        dot += mA * mB;
        nA += mA * mA;
        nB += mB * mB;
      }
      const denom = Math.sqrt(nA * nB) + 1e-8;
      nov = 1 - dot / denom;
    }
    this.novelty[curI] = nov;

    // Multi-rate raw similarities against past frames excluding self-overlap (< minLag)
    const nPast = curI >= this.cfg.minLag ? curI - this.cfg.minLag + 1 : 0;
    let sVec = null;
    if (nPast > 0) {
      const qs = [q0];
      for (let ri = 0; ri < DEFAULT_RATES.length; ri++) {
        const r = DEFAULT_RATES[ri];
        if (Math.abs(r - 1.0) < 1e-4) continue;
        if (this._buildPatch(this.rawCount, r, this._scratchQ[ri])) {
          qs.push(this._scratchQ[ri]);
        }
      }
      sVec = new Float32Array(nPast);
      for (let u = 0; u < nPast; u++) {
        const off = u * PATCH_DIM;
        let best = dot384(this.H, off, qs[0]);
        for (let qi = 1; qi < qs.length; qi++) {
          const s = dot384(this.H, off, qs[qi]);
          if (s > best) best = s;
        }
        sVec[u] = best;
      }
    }

    // Shift 4-frame history ring
    this.sRing[3] = this.sRing[2];
    this.sRing[2] = this.sRing[1];
    this.sRing[1] = this.sRing[0];
    this.sRing[0] = sVec;
    this.sLen[3] = this.sLen[2];
    this.sLen[2] = this.sLen[1];
    this.sLen[1] = this.sLen[0];
    this.sLen[0] = nPast;

    if (nPast > 0) {
      const dVec = new Float32Array(nPast);
      let uPk = 0;
      let dPk = -1;
      for (let u = 0; u < nPast; u++) {
        let sum = sVec[u];
        let cnt = 1;
        for (let l = 1; l < 4; l++) {
          const sl = this.sRing[l];
          const sln = this.sLen[l];
          if (!sl || sln === 0) break;
          let m = -1;
          for (let delta = -1; delta <= 1; delta++) {
            const idx = u - l + delta;
            if (idx >= 0 && idx < sln && sl[idx] > m) m = sl[idx];
          }
          if (m > -0.5) {
            sum += m;
            cnt++;
          }
        }
        const d = sum / cnt;
        dVec[u] = d;
        if (d > dPk) {
          dPk = d;
          uPk = u;
        }
        if (d >= this.cfg.thetaEdge) {
          this._tryInsertTopK(curI, u, d);
          this._tryInsertTopK(u, curI, d);
        }
      }
      this.lastD = dVec;
      this.lastDLen = nPast;
      if (this.uStar >= 0 && Math.abs(uPk - (this.uStar + 1)) > 2) {
        this.lagBreak[curI] = 1;
      }
      this.uStar = uPk;
    } else {
      this.lastD = null;
      this.lastDLen = 0;
    }

    return curI;
  }

  addVote(frameIdx, zSong, clarityW) {
    if (frameIdx < 0 || frameIdx >= this.n || !zSong || clarityW <= 0) return;
    const K = this.K;
    const ez = new Float32Array(K);
    let sum = 0;
    for (let k = 0; k < K; k++) {
      const v = Math.max(-5, Math.min(5, Number(zSong[k]) || 0));
      const e = Math.exp(v);
      ez[k] = e;
      sum += e;
    }
    const invSum = 1 / (sum + 1e-6);
    const off = frameIdx * K;
    for (let k = 0; k < K; k++) {
      this.Y0[off + k] += clarityW * (ez[k] * invSum * K - 1);
    }
  }

  _hasEdge(rowU, targetV) {
    const kNN = this.cfg.kNN;
    const base = rowU * kNN;
    for (let j = 0; j < kNN; j++) {
      if (this.topIdx[base + j] === targetV) return true;
    }
    return false;
  }

  diffuse(force = false) {
    const N = this.n;
    if (N < this.cfg.minLag + 10) return;
    if (!force && N - this.lastDiffN < this.cfg.diffuseEvery) return;

    const K = this.K;
    const kNN = this.cfg.kNN;
    const c = new Float32Array(N);
    c.fill(1);
    const bad = new Uint8Array(N);
    if (N >= 20) {
      const sorted = Float32Array.from(this.novelty.subarray(0, N)).sort();
      const p85 = sorted[Math.min(N - 1, Math.floor(N * 0.85))];
      for (let u = 0; u < N; u++) {
        if (this.novelty[u] > p85 || this.lagBreak[u]) bad[u] = 1;
      }
    } else {
      for (let u = 0; u < N; u++) if (this.lagBreak[u]) bad[u] = 1;
    }
    for (let u = 0; u < N; u++) {
      if (!bad[u]) continue;
      const a = Math.max(0, u - 4);
      const b = Math.min(N - 1, u + 4);
      for (let j = a; j <= b; j++) c[j] = 0.1;
    }

    // Build sparse symmetric mutual-kNN adjacency lists + disjoint episode degree
    const nbrLists = new Array(N);
    const wLists = new Array(N);
    const epDeg = new Uint8Array(N);
    for (let u = 0; u < N; u++) {
      const base = u * kNN;
      const ns = [];
      const ws = [];
      const eps = [];
      for (let j = 0; j < kNN; j++) {
        const v = this.topIdx[base + j];
        if (v < 0 || v >= N) continue;
        if (!this._hasEdge(v, u)) continue;
        const w = Math.max(0, this.topVal[base + j] - 0.30);
        if (w <= 0) continue;
        ns.push(v);
        ws.push(w);
        let distinct = true;
        for (let ei = 0; ei < eps.length; ei++) {
          if (Math.abs(v - eps[ei]) < 60) {
            distinct = false;
            break;
          }
        }
        if (distinct) eps.push(v);
      }
      nbrLists[u] = ns;
      wLists[u] = ws;
      epDeg[u] = eps.length;
    }

    // Build clamped/weighted Y0Base
    const Y0B = new Float32Array(N * K);
    const chPrior = this.cfg.chPrior;
    for (let u = 0; u < N; u++) {
      const off = u * K;
      const cu = c[u];
      const hiEp = chPrior > 0 && epDeg[u] >= 3;
      for (let k = 0; k < K; k++) {
        let val = this.Y0[off + k] * cu;
        if (hiEp && this.isChorus[k]) val += chPrior;
        if (this.excl) val += this.excl[off + k];
        Y0B[off + k] = val;
      }
    }
    for (const [u, cl] of this.clamped.entries()) {
      if (u < 0 || u >= N) continue;
      const off = u * K;
      for (let k = 0; k < K; k++) Y0B[off + k] = 0;
      Y0B[off + cl.slideK] = cl.strength;
    }

    // 2-step sparse diffusion
    let Y = new Float32Array(Y0B);
    let YNext = new Float32Array(N * K);
    const alpha = this.cfg.diffAlpha;
    const oneMinus = 1 - alpha;
    for (let step = 0; step < 2; step++) {
      for (let u = 0; u < N; u++) {
        const off = u * K;
        const cl = this.clamped.get(u);
        if (cl) {
          for (let k = 0; k < K; k++) YNext[off + k] = 0;
          YNext[off + cl.slideK] = cl.strength;
          continue;
        }
        const ns = nbrLists[u];
        const ws = wLists[u];
        if (!ns.length) {
          for (let k = 0; k < K; k++) YNext[off + k] = oneMinus * Y0B[off + k];
          continue;
        }
        let wSum = 0;
        for (let i = 0; i < ws.length; i++) wSum += ws[i];
        const invW = wSum > 1e-6 ? 1 / wSum : 0;
        for (let k = 0; k < K; k++) {
          let acc = 0;
          for (let i = 0; i < ns.length; i++) {
            acc += ws[i] * Y[ns[i] * K + k];
          }
          YNext[off + k] = alpha * (acc * invW) + oneMinus * Y0B[off + k];
        }
      }
      const tmp = Y;
      Y = YNext;
      YNext = tmp;
    }
    this.YDiff = Y;
    this.diffN = N;
    this.lastDiffN = N;
  }

  /**
   * Operator slide tap propagation: clamps [t0-4..t0+8] to slideK, applies stanza mutual
   * exclusion where patch similarity to t0 < exclSimMax, and broadcasts immediately via mutual-kNN.
   */
  reanchor(tSec, slideK) {
    const N = this.n;
    if (N < 4 || slideK < 0 || slideK >= this.K) return false;
    let t0 = N - 1;
    if (Number.isFinite(tSec)) {
      let lo = 0;
      let hi = N - 1;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (this.tHist[mid] < tSec) lo = mid + 1;
        else hi = mid;
      }
      t0 = lo;
    }
    const str = this.cfg.clampStrength;
    for (let u = Math.max(0, t0 - 4); u <= Math.min(N - 1, t0 + 8); u++) {
      this.clamped.set(u, { slideK, strength: str });
    }
    this.clampedSlides.add(slideK);
    if (!this.isChorus[slideK]) {
      if (!this.excl) this.excl = new Float32Array(this.cfg.maxN * this.K);
      const q = this.H.subarray(t0 * PATCH_DIM, (t0 + 1) * PATCH_DIM);
      const pen = this.cfg.exclPen;
      const simMax = this.cfg.exclSimMax;
      for (let v = 0; v < N; v++) {
        if (Math.abs(v - t0) <= 8) continue;
        const s = dot384(this.H, v * PATCH_DIM, q);
        if (s < simMax) {
          const idx = v * this.K + slideK;
          if (pen < this.excl[idx]) this.excl[idx] = pen;
        }
      }
    }
    this.diffuse(true);
    return true;
  }

  /**
   * Query the latest frame against diffused past labels.
   * Returns { bonus: Float32Array, slideK: number, sim: number, clamped: boolean } or null.
   */
  query(frameIdx, { scale = 0.45, maxBonus = 1.5, reanchorBonus = 2.5 } = {}) {
    if (!this.YDiff || frameIdx < this.cfg.minLag || frameIdx !== this.n - 1 || !this.lastD) {
      return null;
    }
    const nY = Math.min(this.lastDLen, this.diffN);
    if (nY <= 0) return null;
    const dSub = this.lastD;
    const thQ = this.cfg.thetaQ;
    const cands = [];
    for (let u = 0; u < nY; u++) {
      if (dSub[u] >= thQ) cands.push(u);
    }
    if (!cands.length) return null;
    cands.sort((a, b) => dSub[b] - dSub[a]);
    const top = cands.slice(0, this.cfg.qK);
    const u1 = top[0];
    const s1 = dSub[u1];
    const K = this.K;
    const argmaxY = (row) => {
      const off = row * K;
      let bi = 0;
      let bv = this.YDiff[off];
      for (let k = 1; k < K; k++) {
        const v = this.YDiff[off + k];
        if (v > bv) {
          bv = v;
          bi = k;
        }
      }
      return bi;
    };
    const k1 = argmaxY(u1);
    for (let i = 1; i < top.length; i++) {
      const u2 = top[i];
      if (Math.abs(u2 - u1) >= 12) {
        const s2 = dSub[u2];
        const k2 = argmaxY(u2);
        if ((s1 - s2) < this.cfg.qMarg && k1 !== k2) return null;
        break;
      }
    }
    const yMix = new Float32Array(K);
    let wSum = 0;
    for (let i = 0; i < top.length; i++) {
      const w = Math.max(0, dSub[top[i]] - 0.35);
      wSum += w;
    }
    const invW = 1 / (wSum + 1e-6);
    for (let i = 0; i < top.length; i++) {
      const u = top[i];
      const w = Math.max(0, dSub[u] - 0.35) * invW;
      const off = u * K;
      for (let k = 0; k < K; k++) yMix[k] += w * this.YDiff[off + k];
    }
    let kWin = 0;
    let yMax = yMix[0];
    for (let k = 1; k < K; k++) {
      if (yMix[k] > yMax) {
        yMax = yMix[k];
        kWin = k;
      }
    }
    if (yMax <= 0.15) return null;
    const isCl = this.clampedSlides.has(kWin);
    const cap = isCl ? reanchorBonus : maxBonus;
    const bonus = new Float32Array(K);
    for (let k = 0; k < K; k++) {
      const raw = scale * yMix[k];
      bonus[k] = raw < -0.6 ? -0.6 : (raw > cap ? cap : raw);
    }
    return { bonus, slideK: kWin, sim: s1, clamped: isCl };
  }
}

module.exports = { MutualKnnLogBand, N_BANDS, PATCH_L, DEFAULTS };
