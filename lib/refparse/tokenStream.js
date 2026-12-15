'use strict';

/**
 * Layer 1: Rolling 12s / ~45-token time-stamped TokenStream with:
 *  - P2-replaces-P1 span logic (no duplicate tokens)
 *  - Dual-pass fusion: keeps Pass-1 alternative tokens attached to the same time span
 *  - Emit ledger: tracks emitted references by token span + time so later extensions
 *    ("John 3:16" -> "to 18") upgrade the same card cleanly within ledgerUpgradeSeconds.
 */
const { tokenizeUtterance } = require('./normalize');
const { estimateEnglishness } = require('./lexicon');
const { hasMalayalamScript } = require('./malayalam');

class TokenStream {
  constructor(weights) {
    this.windowSeconds = weights.windowSeconds ?? 12.0;
    this.maxTokens = weights.maxWindowTokens ?? 45;
    this.ledgerUpgradeSeconds = weights.ledgerUpgradeSeconds ?? 10.0;
    this.reset();
  }

  reset() {
    this.seqId = 0;
    this.tokens = []; // { id, text, raw, isOrd, t0, t1, src: 'P1'|'P2', englishness }
    this.p1Alts = []; // { t0, t1, tokens: [{text, raw, isOrd}] } for dual-pass book fusion
    this.ledger = []; // FINAL-only emit ledger: { refKey, bookNum, chapter, verse, verseEnd, tEmit, lastTokId }
    this.provisionalLedger = []; // Separate Pass-1 provisional list (NEVER pollutes final ledger!)
  }

  /**
   * Push an incoming ASR utterance (partial or final).
   * When P2 final arrives, replaces overlapping P1 tokens and preserves P1 rawText as dual-pass alt.
   */
  push({ type = 'final', text = '', rawText = null, tStart = 0, tEnd = 0, language = 'en' }) {
    const isFinal = type === 'final';
    const src = isFinal ? 'P2' : 'P1';
    const t0 = Number(tStart ?? tEnd ?? 0);
    const t1 = Number(tEnd ?? tStart ?? t0);

    const normToks = tokenizeUtterance(text);
    const uttTexts = normToks.map((x) => x.text);
    // Score Malayalam-script tokens as native script ONLY when language === 'ml' (per-token, never forcing
    // the whole window to 1.0 in 'en' mode so a stray Malayalam character cannot disable the guard in English mode).
    const scoreTokens = (toks) => {
      if (!toks.length) return 1.0;
      if (language !== 'ml') return estimateEnglishness(toks);
      let nativeOrEng = 0;
      for (const tok of toks) {
        if (hasMalayalamScript(tok)) nativeOrEng++;
        else if (estimateEnglishness([tok]) >= 0.5) nativeOrEng++;
      }
      return nativeOrEng / toks.length;
    };
    const uttEng = scoreTokens(uttTexts);
    // Open Item #2: Rolling-window englishness (9s) with immediate switch handling:
    //  - Clearly English/native utterance (>= 0.55) activates immediately on ML -> EN switch
    //  - Clearly non-English run (< 0.45, >= 4 tokens) suppresses immediately on EN -> ML switch
    //  - Short/ambiguous utterances (1-3 tokens) inherit the rolling 9s window englishness
    const engWinSec = this.englishnessWindowSec ?? 9.0;
    const recentTexts = this.tokens
      .filter((tok) => tok.t1 >= t0 - engWinSec)
      .map((tok) => tok.text);
    const rollingEng = scoreTokens([...recentTexts, ...uttTexts]);
    let englishness;
    if (uttEng >= 0.55) {
      englishness = Math.max(uttEng, rollingEng);
    } else if (uttEng < 0.45 && uttTexts.length >= 4) {
      englishness = uttEng;
    } else {
      englishness = rollingEng;
    }

    // If P1 rawText was provided alongside P2 final, store P1 tokens as dual-pass alternatives
    if (isFinal && rawText && rawText.trim()) {
      const p1Toks = tokenizeUtterance(rawText);
      if (p1Toks.length > 0) {
        this.p1Alts.push({ t0, t1, tokens: p1Toks, englishness: estimateEnglishness(p1Toks.map((x) => x.text)) });
      }
    }

    // Remove overlapping P1 tokens when a new P1 partial or P2 final arrives for this span
    this.tokens = this.tokens.filter((tok) => {
      if (tok.src !== 'P1') return true;
      return tok.t1 < t0 - 0.15;
    });

    const dur = Math.max(0.05, t1 - t0);
    const n = normToks.length;
    for (let i = 0; i < n; i++) {
      const frac0 = i / Math.max(1, n);
      const frac1 = (i + 1) / Math.max(1, n);
      this.tokens.push({
        id: ++this.seqId,
        text: normToks[i].text,
        raw: normToks[i].raw,
        isOrd: normToks[i].isOrd,
        isPossessive: Boolean(normToks[i].isPossessive),
        t0: t0 + frac0 * dur,
        t1: t0 + frac1 * dur,
        src,
        englishness,
      });
    }

    // Prune rolling window by time and max token count
    const cutoff = t1 - this.windowSeconds;
    this.tokens = this.tokens.filter((tok) => tok.t1 >= cutoff);
    if (this.tokens.length > this.maxTokens) {
      this.tokens = this.tokens.slice(this.tokens.length - this.maxTokens);
    }
    this.p1Alts = this.p1Alts.filter((a) => a.t1 >= cutoff);
    this.ledger = this.ledger.filter((e) => t1 - e.tEmit <= 25.0);
    this.provisionalLedger = this.provisionalLedger.filter((e) => t1 - e.tEmit <= 15.0);

    return { englishness, addedCount: n };
  }

  getTokens() {
    return this.tokens;
  }

  getP1Alts() {
    return this.p1Alts;
  }

  /**
   * Separate provisional vs final ledger:
   *  - Pass-1 provisionals ONLY check/write provisionalLedger and NEVER enter the final emit ledger.
   *  - Pass-2 finals:
   *      * smartDedupe=true (default): suppress a repeat ONLY if it is currently live in VerseVIEW
   *        or is already the top card in the operator queue; otherwise show it again!
   *      * smartDedupe=false: suppress exact repeats within 20s.
   */
  shouldEmit({
    bookNum,
    chapter,
    verse,
    verseEnd,
    isFinal,
    now,
    lastTokId,
    smartDedupe = true,
    liveRefKey = null,
    topQueueRefKey = null,
  }) {
    const refKey = `${bookNum}:${chapter}:${verse}${verseEnd ? '-' + verseEnd : ''}`;

    if (!isFinal) {
      const dupProv = this.provisionalLedger.some((p) => p.refKey === refKey && now - p.tEmit <= 10.0);
      if (dupProv) return { emit: false, upgrade: false };
      this.provisionalLedger.push({ refKey, bookNum, chapter, verse, verseEnd: verseEnd || null, tEmit: now, lastTokId });
      return { emit: true, upgrade: false };
    }

    // Final event: clear resolved provisional entries in this time window
    this.provisionalLedger = this.provisionalLedger.filter((p) => Math.abs(now - p.tEmit) > 8.0);

    // Check range upgrade on same book:chapter:verse within 10s
    for (let i = this.ledger.length - 1; i >= 0; i--) {
      const prev = this.ledger[i];
      if (now - prev.tEmit > 20.0) continue;
      if (
        verseEnd &&
        prev.bookNum === bookNum &&
        prev.chapter === chapter &&
        prev.verse === verse &&
        !prev.verseEnd &&
        now - prev.tEmit <= this.ledgerUpgradeSeconds
      ) {
        prev.verseEnd = verseEnd;
        prev.refKey = refKey;
        prev.tEmit = now;
        prev.lastTokId = lastTokId;
        return { emit: true, upgrade: true };
      }
    }

    if (smartDedupe) {
      if (refKey === liveRefKey || refKey === topQueueRefKey) {
        return { emit: false, upgrade: false };
      }
    } else {
      const recentDup = this.ledger.some((prev) => prev.refKey === refKey && now - prev.tEmit <= 20.0);
      if (recentDup) return { emit: false, upgrade: false };
    }

    this.ledger.push({
      refKey,
      bookNum,
      chapter,
      verse,
      verseEnd: verseEnd || null,
      tEmit: now,
      lastTokId,
    });
    return { emit: true, upgrade: false };
  }
}

module.exports = { TokenStream };
