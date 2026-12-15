'use strict';

/**
 * Rolling Slot-Filling Reference Parser (v2) — 4-layer pipeline:
 *   [1] TokenStream -> [2] Tagger -> [3] Decoder -> [4] Scorer/Decider
 */
const fs = require('node:fs');
const path = require('node:path');

const { TokenStream } = require('./tokenStream');
const { tagWindow } = require('./tagger');
const { decodeLattice } = require('./decoder');
const { selectWinnersWithTrace } = require('./scorer');

const DEFAULT_WEIGHTS = JSON.parse(
  fs.readFileSync(path.join(__dirname, 'weights.json'), 'utf8')
);

class RefParseV2 {
  constructor({ bibleStore = null, weights = null } = {}) {
    this.bibleStore = bibleStore;
    this.weights = { ...DEFAULT_WEIGHTS, ...(weights || {}) };
    this.stream = new TokenStream(this.weights);
  }

  reset() {
    this.stream.reset();
  }

  /**
   * Process an incoming ASR event over the rolling 12s TokenStream.
   * Returns { winners, bookOnlyUpdates, parseMs }.
   */
  processEvent({
    type = 'final',
    text = '',
    rawText = null,
    tStart = 0,
    tEnd = 0,
    contextState,
    provisional,
    explicitOnly = false,
    smartDedupe = true,
    liveRefKey = null,
    topQueueRefKey = null,
    language = 'en',
  }) {
    const t0 = performance.now();
    const isFinal = type === 'final';
    const now = Number(tEnd ?? tStart ?? 0);
    const uttT0 = Number(tStart ?? tEnd ?? 0);
    const prevSeqId = this.stream.seqId;

    this.stream.push({ type, text, rawText, tStart, tEnd, language });
    const tokens = this.stream.getTokens();
    const p1Alts = this.stream.getP1Alts();
    const lastTokId = tokens.length ? tokens[tokens.length - 1].id : 0;

    const tags = tagWindow(tokens, p1Alts, this.weights);
    const ledger = this.stream.ledger;
    const { hypotheses, contextEvents, rejections: decRejections } = decodeLattice(tokens, tags, {
      bibleStore: this.bibleStore,
      contextState,
      provisional,
      weights: this.weights,
      now,
      lastEmit: ledger.length ? ledger[ledger.length - 1] : null,
    });

    // Only consider hypotheses whose numeric end is fresh (within last 2.5s) before DP interval scheduling
    const freshHypotheses = hypotheses.filter((h) => now - h.t1 <= 2.5);
    const { winners: rawWinners, rejected: scoreRejections } = selectWinnersWithTrace(freshHypotheses, this.weights, { explicitOnly });

    // Filter through separate provisional vs final ledger (expanding non-consecutive NUM_LIST into separate refs)
    const winners = [];
    const dedupeRejections = [];
    for (const w of rawWinners) {
      const itemsToEmit =
        Array.isArray(w.verseList) && w.verseList.length > 1
          ? w.verseList.map((v) => ({ ...w, verse: v, verseEnd: undefined, verseList: null }))
          : [w];
      for (const item of itemsToEmit) {
        const decision = this.stream.shouldEmit({
          bookNum: item.bookNum,
          chapter: item.chapter,
          verse: item.verse,
          verseEnd: item.verseEnd,
          isFinal,
          now,
          lastTokId,
          smartDedupe,
          liveRefKey,
          topQueueRefKey,
        });
        if (decision.emit) {
          winners.push({
            kind: item.kind || 'FULL_REF',
            ...item,
            isUpgrade: decision.upgrade,
          });
        } else {
          dedupeRejections.push({
            ref: `${item.book} ${item.chapter}:${item.verse}${item.verseEnd ? '-' + item.verseEnd : ''}`,
            template: item.template,
            score: item.score,
            scoreBreakdown: item.scoreBreakdown || null,
            rejectedBy: smartDedupe ? 'smart_dedupe_suppressed' : 'dedupe_20s_suppressed',
            t1: item.t1,
          });
        }
      }
    }

    // Fresh typed context events (CHAPTER_REF / BOOK_MENTION):
    //  - Prefer explicit-book CHAPTER_REF over context-anchor CHAPTER_REF
    //  - Prefer CHAPTER_REF over BOOK_MENTION for the same book
    const freshCtx = contextEvents.filter((u) => (u.t1 >= (tStart ?? now) - 0.1) || (now - u.t1 <= 1.5));
    const hasExplicitChapter = freshCtx.some((ev) => ev.kind === 'CHAPTER_REF' && !ev.isContextAnchor);
    const typedContextEvents = freshCtx.filter((ev) => {
      if (hasExplicitChapter && ev.isContextAnchor) return false;
      if (ev.kind === 'BOOK_MENTION' && freshCtx.some((o) => o.kind === 'CHAPTER_REF' && o.bookNum === ev.bookNum)) {
        return false;
      }
      return true;
    });

    // Build top-3 rejection trace ONLY for candidates overlapping the new utterance's tokens
    const hasNewTokens = this.stream.seqId > prevSeqId;
    const freshRejections = hasNewTokens
      ? [...(decRejections || []), ...scoreRejections, ...dedupeRejections].filter((r) => {
          if (r.endIdx != null && tokens[r.endIdx - 1]) {
            return tokens[r.endIdx - 1].id > prevSeqId;
          }
          return r.t1 != null && r.t1 >= uttT0 - 0.05;
        })
      : [];
    // Dedupe identical (ref, rejectedBy) entries, sort by score descending, round score to 2 decimals
    const seenRej = new Set();
    const topRejected = [];
    freshRejections
      .sort((a, b) => (b.score ?? -1) - (a.score ?? -1))
      .forEach((r) => {
        const k = `${r.ref}|${r.rejectedBy}`;
        if (seenRej.has(k) || topRejected.length >= 3) return;
        seenRej.add(k);
        topRejected.push({
          ref: r.ref,
          span: r.span || null,
          template: r.template,
          score: r.score != null ? Math.round(r.score * 100) / 100 : null,
          scoreBreakdown: r.scoreBreakdown || null,
          rejectedBy: r.rejectedBy,
        });
      });

    return {
      winners,
      contextEvents: typedContextEvents,
      trace: {
        normalizedTokens: tokens.filter((tk) => now - tk.t1 <= 2.5).map((tk) => tk.text),
        topRejected,
      },
      parseMs: performance.now() - t0,
    };
  }
}

module.exports = { RefParseV2, DEFAULT_WEIGHTS };
