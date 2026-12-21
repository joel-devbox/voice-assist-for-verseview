'use strict';

/**
 * Layer 4: Joint Scorer & Margin Decider.
 * Scores all decoded hypotheses over the rolling lattice using weights.json,
 * resolves competing interpretations covering overlapping numeric spans,
 * and decides emit / ambiguous / hold.
 */

function scoreHypothesisWithBreakdown(h, weights) {
  const b = {
    book: h.isContextAnchor ? 0 : Math.round((weights.slotBook ?? 1.4) * (h.bookEvidence || 0) * 1000) / 1000,
    contextPrior: h.isContextAnchor ? (weights.contextAnchorPrior ?? 1.05) : 0,
    chapter: weights.slotChapter ?? 1.0,
    verse: weights.slotVerse ?? 1.0,
    template: 0,
    cue: h.hasCue ? (weights.cueBonus ?? 0.55) : 0,
    dualPass: h.dualPassAgree ? (weights.dualPassAgreementBonus ?? 0.25) : 0,
    range: (h.verseEnd && h.verseEnd > h.verse) || (Array.isArray(h.verseList) && h.verseList.length > 1) ? 0.12 : 0,
    fillerPenalty: -Math.round((weights.bridgePenaltyPerToken ?? 0.14) * (h.fillerCount || 0) * 1000) / 1000,
    timeGapPenalty: -Math.round((weights.timeGapPenaltyPerSec ?? 0.035) * (h.timeGapSec || 0) * 1000) / 1000,
    fnWordPenalty: h.isFunctionWordSpan ? -(weights.functionWordBookPenalty ?? 0.45) : 0,
    staleAnchorPenalty: h.anchorAgeSec > (weights.staleAnchorGraceSec ?? 45)
      ? -Math.round(Math.min(weights.staleAnchorMaxPenalty ?? 0.6, (weights.staleAnchorPenaltyPerSec ?? 0.02) * (h.anchorAgeSec - (weights.staleAnchorGraceSec ?? 45))) * 1000) / 1000
      : 0,
    ambiguousAnchorPenalty: h.anchorAmbiguous ? -(weights.ambiguousAnchorPenalty ?? 0.5) : 0,
    lowEngPenalty:
      (h.englishness ?? 1.0) < (weights.lowEnglishnessThreshold ?? 0.45)
        ? -(h.hasLocalEnglishSupport
          ? (weights.lowEnglishnessExplicitReducedPenalty ?? 0.3)
          : (weights.lowEnglishnessPenalty ?? 1.5))
        : 0,
  };

  if (h.template === 'explicit_ch_vs' || h.template === 'explicit_book_ch_vs' || h.template === 'explicit_single_ch') {
    b.template = weights.templateExplicit ?? 0.65;
  } else if (h.template === 'explicit_inverted') {
    b.template = weights.templateInverted ?? 0.60;
  } else if (h.template === 'context_ch_vs' || h.template === 'context_inverted') {
    b.template = Math.round(((weights.templateContext ?? 0.45) + 0.08) * 1000) / 1000;
  } else {
    b.template = weights.templateContext ?? 0.45;
  }

  const total = Math.round(
    (b.book + b.contextPrior + b.chapter + b.verse + b.template + b.cue + b.dualPass + b.range +
      b.fillerPenalty + b.timeGapPenalty + b.fnWordPenalty + b.staleAnchorPenalty + b.ambiguousAnchorPenalty + b.lowEngPenalty) * 1000
  ) / 1000;

  return { score: total, breakdown: b };
}

function scoreHypothesis(h, weights) {
  return scoreHypothesisWithBreakdown(h, weights).score;
}

/**
 * Weighted Interval Scheduling (exact DP):
 * Finds the subset of non-overlapping hypotheses maximizing total score over [startIdx, endIdx).
 * Also returns rejected hypotheses with their score breakdown & rejection reason.
 */
function selectWinnersWithTrace(hypotheses, weights, { explicitOnly = false } = {}) {
  const floor = weights.emitFloor ?? 2.35;
  const margin = weights.marginThreshold ?? 0.18;

  const scored = [];
  const rejected = [];
  for (const h of hypotheses) {
    const { score, breakdown } = scoreHypothesisWithBreakdown(h, weights);
    const refLabel = `${h.book} ${h.chapter}:${h.verse}${h.verseEnd ? '-' + h.verseEnd : ''}`;
    if (explicitOnly && (h.isContextAnchor || h.isLatentBook)) {
      rejected.push({ ref: refLabel, template: h.template, score, scoreBreakdown: breakdown, rejectedBy: 'explicit_only_filtered', t1: h.t1 });
      continue;
    }
    if (score >= floor) {
      scored.push({ ...h, score, scoreBreakdown: breakdown });
    } else {
      rejected.push({ ref: refLabel, template: h.template, score, scoreBreakdown: breakdown, rejectedBy: 'below_threshold', t1: h.t1 });
    }
  }
  if (scored.length === 0) return { winners: [], rejected };

  // Never let an old-book context hypothesis beat an overlapping explicit new-book hypothesis
  const explicitHyps = scored.filter((h) => !h.isContextAnchor && !h.isLatentBook);
  if (explicitHyps.length > 0) {
    const kept = [];
    for (const h of scored) {
      if (
        h.isContextAnchor &&
        explicitHyps.some((e) => e.bookNum !== h.bookNum && e.startIdx < h.endIdx && h.startIdx < e.endIdx)
      ) {
        rejected.push({ ...h, rejectedBy: 'overlapped_by_explicit_book' });
      } else {
        kept.push(h);
      }
    }
    scored.length = 0;
    scored.push(...kept);
  }

  // Sort by endIdx ascending, then longer span first (startIdx ascending), then score descending
  scored.sort((a, b) => a.endIdx - b.endIdx || a.startIdx - b.startIdx || b.score - a.score);

  const n = scored.length;
  const p = new Array(n).fill(-1);
  for (let j = 0; j < n; j++) {
    for (let k = j - 1; k >= 0; k--) {
      if (scored[k].endIdx <= scored[j].startIdx) {
        p[j] = k;
        break;
      }
    }
  }

  const dp = new Array(n).fill(0);
  const take = new Array(n).fill(false);
  for (let j = 0; j < n; j++) {
    const incl = scored[j].score + (p[j] >= 0 ? dp[p[j]] : 0);
    const excl = j > 0 ? dp[j - 1] : 0;
    if (incl > excl) {
      dp[j] = incl;
      take[j] = true;
    } else {
      dp[j] = excl;
      take[j] = false;
    }
  }

  const chosenSet = new Set();
  const chosen = [];
  let idx = n - 1;
  while (idx >= 0) {
    if (take[idx]) {
      chosen.push(scored[idx]);
      chosenSet.add(scored[idx]);
      idx = p[idx];
    } else {
      idx--;
    }
  }
  chosen.reverse();

  for (const s of scored) {
    if (!chosenSet.has(s)) {
      const refLabel = `${s.book} ${s.chapter}:${s.verse}${s.verseEnd ? '-' + s.verseEnd : ''}`;
      rejected.push({ ref: refLabel, template: s.template, score: s.score, scoreBreakdown: s.scoreBreakdown, rejectedBy: 'overlapped_by_higher_score', t1: s.t1 });
    }
  }

  const winners = chosen.map((cand) => {
    const rival = scored.find(
      (o) =>
        o !== cand &&
        o.numSpanKey === cand.numSpanKey &&
        (o.bookNum !== cand.bookNum || o.chapter !== cand.chapter || o.verse !== cand.verse)
    );
    const lowMargin = Boolean(rival && cand.score - rival.score < margin);
    let confidence = Math.min(0.98, Math.max(0.65, 0.55 + (cand.score - floor) * 0.25));
    // Calibrate confidence ceilings so non-explicit / fuzzy / ambiguous hits never display 90-98%.
    if (cand.isContextAnchor || cand.template === 'context_ch_vs' || cand.template === 'context_verse' || cand.template === 'context_next_verse' || cand.template === 'context_prev_verse') {
      confidence = Math.min(confidence, 0.85);
    }
    if (cand.isLatentBook || cand.isFuzzyMl || cand.isFuzzyMlNum || cand.isConfusionBook) {
      confidence = Math.min(confidence, 0.82);
    }
    if (lowMargin) {
      confidence = Math.min(confidence, 0.72);
    }
    return {
      ...cand,
      confidence: Math.round(confidence * 100) / 100,
      lowMargin,
      rival: lowMargin ? rival : null,
    };
  });

  return { winners, rejected };
}

function selectWinners(hypotheses, weights, opts = {}) {
  return selectWinnersWithTrace(hypotheses, weights, opts).winners;
}

module.exports = { scoreHypothesis, scoreHypothesisWithBreakdown, selectWinners, selectWinnersWithTrace };
