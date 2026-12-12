'use strict';

/**
 * Layer 2: Span-based (1-3 tokens) Tagger -> Lattice.
 * Keeps all plausible interpretations alive with scores, penalties, and dual-pass P1+P2 fusion.
 */
const {
  BOOK_BY_NUM,
  BOOK_INDEX,
  EXACT_BOOK_BY_KEY,
  ML_EXACT_BOOK_BY_KEY,
  ML_MULTIWORD_BOOKS,
  NUMBERED_FAMILIES,
  CONFUSIONS,
  FUNCTION_WORDS,
  doubleMetaphone,
  jaroWinkler,
} = require('./lexicon');
const { ML_CHAPTER_WORDS, ML_VERSE_WORDS, hasMalayalamScript } = require('./malayalam');

const CUE_PHRASES = [
  'open your bibles to', 'open your bible to', 'turn with me to', 'gospel according to',
  'let us look at from', "let's look at from", 'look at from', 'let us look at', "let's look at",
  'let us read from', "let's read from", 'turn to', 'open to', 'go back to', 'switch to',
  'book of', 'gospel of', 'epistle of', 'epistle to', 'letter to', 'letter of',
  'read from', 'reading from', 'look at', 'look in', 'found in', 'written in',
  'says in', 'talk from', 'talking from', 'look up from',
];

const NEVER_BOOK_SINGLE = new Set([
  'the', 'and', 'for', 'are', 'but', 'not', 'you', 'all', 'can', 'had', 'her', 'was',
  'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten',
  'our', 'out', 'that', 'have', 'with', 'this', 'from', 'they', 'were', 'been',
  'said', 'says', 'saying', 'over', 'last', 'years', 'year', 'your', 'will', 'shall',
  'into', 'unto', 'them', 'when', 'what', 'there', 'their', 'which', 'about', 'would',
  'could', 'should', 'these', 'those', 'also', 'just', 'only', 'same', 'more',
  'most', 'very', 'much', 'many', 'such', 'here', 'then', 'than', 'who', 'him', 'his',
  'she', 'has', 'did', 'does', 'doing', 'being', 'told', 'going', 'know', 'think',
  'like', 'want', 'make', 'look', 'come', 'came', 'take', 'took', 'see', 'saw',
  'time', 'times', 'day', 'days', 'part', 'work', 'word', 'words', 'lord', 'god',
  'jesus', 'christ', 'holy', 'spirit', 'church', 'bible', 'scripture', 'chapter',
  'verse', 'verses', 'book', 'books', 'gospel', 'letter', 'epistle', 'turn', 'open',
  'read', 'reading', 'friend', 'people', 'person', 'name', 'first', 'second', 'third',
  'next', 'back', 'through', 'thru', 'until', 'after', 'before', 'because', 'world',
  'loved', 'life', 'good', 'great', 'right', 'left', 'down', 'away', 'really', 'still',
  'every', 'never', 'always', 'today', 'tonight', 'morning', 'evening', 'brother',
  'sister', 'pastor', 'father', 'mother', 'son', 'daughter', 'man', 'men', 'woman',
  'women', 'child', 'children', 'heart', 'mind', 'soul', 'truth', 'grace', 'faith',
  'hope', 'love', 'peace', 'joy', 'power', 'glory', 'heaven', 'earth', 'house',
  'home', 'place', 'hand', 'hands', 'eyes', 'face', 'voice', 'hear', 'heard', 'speak',
  'spoke', 'spoken', 'written', 'writes', 'wrote', 'tells', 'give', 'gave', 'given',
  'keep', 'kept', 'find', 'found', 'call', 'called', 'start', 'begin', 'started',
  'number', 'hundred', 'thousand', 'million', 'thats', 'whats', 'its', 'hes', 'shes',
  'dont', 'cant', 'wont', 'isnt', 'arent', 'heres', 'theres', 'whos', 'lets',
]);

function cleanAlpha(s) {
  return String(s || '').toLowerCase().replace(/['’]s\b/g, 's').replace(/[^a-z]/g, '');
}

function isAllFunctionWords(slice) {
  return slice.every((t) => FUNCTION_WORDS.has(t.text));
}

const _spanCache = new Map();

function tagBookSpan(slice, prefixNum, weights, allowLatent) {
  const rawJoined = slice.map((t) => t.text).join(' ').toLowerCase();
  const cacheKey = `${prefixNum}:${allowLatent ? 1 : 0}:${rawJoined}`;
  if (_spanCache.has(cacheKey)) return _spanCache.get(cacheKey);
  const res = _tagBookSpanUncached(slice, rawJoined, prefixNum, weights, allowLatent);
  if (_spanCache.size > 4096) _spanCache.clear();
  _spanCache.set(cacheKey, res);
  return res;
}

function _tagBookSpanUncached(slice, rawJoined, prefixNum, weights, allowLatent) {
  const alphaJoined = slice.map((t) => cleanAlpha(t.text)).join('');
  const allFn = isAllFunctionWords(slice);
  const spanPenalty = Math.pow(weights.spanLengthFactor ?? 0.88, Math.max(0, slice.length - 1));
  const out = [];

  // 1. Multi-word exact "song of solomon" / "song of songs" & Malayalam multi-word books (e.g. അപ്പൊസ്തലന്മാരുടെ പ്രവൃത്തികൾ)
  if (prefixNum === 0 && (rawJoined === 'song of solomon' || rawJoined === 'song of songs')) {
    out.push({ book: BOOK_BY_NUM.get(22), score: 1.0, isLatent: false, isFunctionWordSpan: false });
    return out;
  }
  if (prefixNum === 0 && slice.length >= 2 && ML_MULTIWORD_BOOKS.has(rawJoined)) {
    out.push({ book: ML_MULTIWORD_BOOKS.get(rawJoined), score: 1.0, isLatent: false, isFunctionWordSpan: false, isMalayalamAlias: true });
    return out;
  }

  // 1b. Exact Malayalam Unicode or Manglish book alias (single token with optional prefixNum)
  if (slice.length === 1) {
    const mlExact = ML_EXACT_BOOK_BY_KEY.get(`${prefixNum}:${rawJoined}`);
    if (mlExact) {
      const isScript = hasMalayalamScript(rawJoined);
      out.push({ book: mlExact, score: 1.0, isLatent: false, isFunctionWordSpan: false, isMalayalamAlias: true, isMalayalamScript: isScript });
      return out;
    }
  }

  // 2. Exact match in catalog (single word with optional prefixNum)
  if (slice.length === 1 && alphaJoined.length >= 3) {
    const exact = EXACT_BOOK_BY_KEY.get(`${prefixNum}:${alphaJoined}`);
    if (exact) {
      const latent = Boolean(exact.guarded && allFn);
      out.push({ book: exact, score: 1.0, isLatent: latent, isFunctionWordSpan: allFn });
      return out;
    }
    // Bare numbered-book family ("corinthians", "peter", "timothy", "kings", etc.)
    if (prefixNum === 0 && NUMBERED_FAMILIES.has(alphaJoined)) {
      out.push({
        familyBase: alphaJoined,
        books: NUMBERED_FAMILIES.get(alphaJoined),
        score: 0.92,
        isLatent: true,
        isFunctionWordSpan: false,
      });
      return out;
    }
  }

  if (!allowLatent) return out;

  // 3. Data-driven confusion table (1-2 token spans: "as there" -> Esther, "sams" -> Psalms, "root" -> Ruth, etc.)
  // Evidence-based promotion: requires >=3 independent sessions OR (>=2 sessions AND >=2 speakers), and !neverPromote
  const confHit = CONFUSIONS.books[rawJoined];
  if (confHit) {
    const isPromoted = isConfusionPromoted(confHit);
    const effLatent = isPromoted ? Boolean(allFn) : Boolean(confHit.latent || allFn);
    const effReqSlot = isPromoted ? Boolean(confHit.requiresSlot) : true;
    if (confHit.requiresOrd && confHit.requiresOrd !== prefixNum) {
      // skip if ordinal doesn't match
    } else if (confHit.familyBase && prefixNum > 0) {
      const fam = NUMBERED_FAMILIES.get(confHit.familyBase) || [];
      const b = fam.find((x) => x.prefixNum === prefixNum);
      if (b) {
        out.push({
          book: b,
          score: confHit.weight,
          isLatent: effLatent,
          requiresSlot: effReqSlot,
          isConfusion: true,
          isFunctionWordSpan: allFn,
        });
      }
    } else if (!confHit.requiresOrd || confHit.requiresOrd === prefixNum) {
      const b = BOOK_BY_NUM.get(confHit.bookNum);
      if (b && (prefixNum === 0 || b.prefixNum === prefixNum)) {
        out.push({
          book: b,
          score: confHit.weight,
          isLatent: effLatent,
          requiresSlot: effReqSlot,
          isConfusion: true,
          isFunctionWordSpan: allFn,
        });
      }
    }
    return out;
  }

  // 4. Joined-span phonetic + Jaro-Winkler match (1-2 tokens)
  if (slice.length <= 2 && alphaJoined.length >= 4) {
    if (slice.length === 1 && NEVER_BOOK_SINGLE.has(alphaJoined)) return out;
    if (slice.length === 2 && allFn && !CONFUSIONS.books[rawJoined]) return out;

    const [m1, m2] = doubleMetaphone(alphaJoined);
    const codes = new Set([m1, m2].filter(Boolean));
    let best = null;
    for (const cand of BOOK_INDEX) {
      if (cand.prefixNum !== prefixNum) continue;
      if (Math.abs(cand.target.length - alphaJoined.length) > 3) continue;
      let phoneticHit = false;
      for (const c of codes) {
        if (cand.codes.has(c)) {
          phoneticHit = true;
          break;
        }
      }
      const jw = jaroWinkler(alphaJoined, cand.target);
      if ((phoneticHit && jw >= 0.72) || jw >= 0.89) {
        let sc = (phoneticHit ? Math.max(jw, 0.82) : jw) * spanPenalty;
        if (allFn) sc = Math.max(0.2, sc - (weights.functionWordBookPenalty ?? 0.45));
        if (!best || sc > best.score) {
          best = { book: cand.book, score: sc, isLatent: true, isFunctionWordSpan: allFn };
        }
      }
    }
    if (best) out.push(best);
  }

  return out;
}

/**
 * Tag all 1-3 token spans in the rolling window and fuse Pass-1 alternatives.
 */
function tagWindow(tokens, p1Alts, weights) {
  const tags = []; // { type, start, end, t0, t1, englishness, ...payload }
  const n = tokens.length;
  const lowEngThresh = weights.lowEnglishnessThreshold ?? 0.45;

  // Build quick lookup of P1 exact book hits by time span for dual-pass fusion
  const p1BookHints = [];
  for (const alt of p1Alts || []) {
    if ((alt.englishness ?? 1) < lowEngThresh) continue;
    const atoks = alt.tokens || [];
    for (let j = 0; j < atoks.length; j++) {
      let pref = 0;
      let wordTok = atoks[j];
      if ((atoks[j].text === '1' || atoks[j].text === '2' || atoks[j].text === '3') && atoks[j + 1]) {
        pref = Number(atoks[j].text);
        wordTok = atoks[j + 1];
      }
      const clean = cleanAlpha(wordTok.text);
      if (clean.length >= 3) {
        const b = EXACT_BOOK_BY_KEY.get(`${pref}:${clean}`);
        if (b && !b.guarded) {
          p1BookHints.push({ book: b, t0: alt.t0, t1: alt.t1 });
        } else if (b && b.guarded && !FUNCTION_WORDS.has(clean)) {
          p1BookHints.push({ book: b, t0: alt.t0, t1: alt.t1 });
        }
      }
    }
  }

  for (let i = 0; i < n; i++) {
    const tok = tokens[i];
    const t0 = tok.t0;
    const t1 = tok.t1;
    const eng = tok.englishness ?? 1.0;
    const allowLatent = eng >= lowEngThresh;

    // Keywords
    if (tok.text === 'chapter' || tok.text === 'ch') {
      tags.push({ type: 'KW_CHAPTER', start: i, end: i + 1, t0, t1, weight: 1.0 });
    } else if (ML_CHAPTER_WORDS.has(tok.text)) {
      tags.push({ type: 'KW_CHAPTER', start: i, end: i + 1, t0, t1, weight: 1.0, isPostpositional: true });
    } else if (tok.text === 'verse' || tok.text === 'verses' || tok.text === 'v') {
      tags.push({ type: 'KW_VERSE', start: i, end: i + 1, t0, t1, weight: 1.0 });
    } else if (ML_VERSE_WORDS.has(tok.text)) {
      tags.push({ type: 'KW_VERSE', start: i, end: i + 1, t0, t1, weight: 1.0, isPostpositional: true });
    } else if (allowLatent && CONFUSIONS.keywords[tok.text]) {
      const kw = CONFUSIONS.keywords[tok.text];
      tags.push({ type: kw.tag, start: i, end: i + 1, t0, t1, weight: kw.weight });
    }

    if (tok.text === 'to' || tok.text === 'through' || tok.text === 'thru') {
      // Tag as KW_RANGE only when preceded by a verse/number token OR at utterance start (continuation after early endpoint)
      const prevTok = i > 0 ? tokens[i - 1] : null;
      const precededByNum = Boolean(prevTok && /^\d{1,3}(?::\d{1,3})?$/.test(prevTok.text));
      const isUtteranceStart = !prevTok || (tok.t0 - prevTok.t1 >= 0.25);
      if (precededByNum || isUtteranceStart) {
        tags.push({ type: 'KW_RANGE', start: i, end: i + 1, t0, t1, precededByNum, isUtteranceStart });
      }
    }
    if (tok.text === 'and') {
      tags.push({ type: 'KW_LIST', start: i, end: i + 1, t0, t1 });
    }
    if (tok.text === 'from' || tok.text === 'of' || tok.text === 'in') {
      tags.push({ type: 'KW_FROM_OF', start: i, end: i + 1, t0, t1 });
    }
    if (tok.text === 'next' && tokens[i + 1]?.text === 'verse') {
      tags.push({ type: 'NEXT_VERSE', start: i, end: i + 2, t0, t1: tokens[i + 1].t1 });
    }
    if (tok.text === 'previous' && tokens[i + 1]?.text === 'verse') {
      tags.push({ type: 'PREV_VERSE', start: i, end: i + 2, t0, t1: tokens[i + 1].t1 });
    }

    // Numbers / CH:VS / Ranges
    const colonM = /^(\d{1,3}):(\d{1,3})(?:-(\d{1,3}))?$/.exec(tok.text);
    if (colonM) {
      tags.push({
        type: 'CH_VS',
        start: i,
        end: i + 1,
        t0,
        t1,
        chapter: Number(colonM[1]),
        verse: Number(colonM[2]),
        verseEnd: colonM[3] ? Number(colonM[3]) : undefined,
      });
    } else {
      const rangeM = /^(\d{1,3})-(\d{1,3})$/.exec(tok.text);
      if (rangeM) {
        const a = Number(rangeM[1]);
        const b = Number(rangeM[2]);
        tags.push({ type: 'NUM_RANGE', start: i, end: i + 1, t0, t1, n1: a, n2: b });
        // Also allow Whisper hyphenated shorthand "1-2" -> ch 1, vs 2
        tags.push({ type: 'CH_VS', start: i, end: i + 1, t0, t1, chapter: a, verse: b, isHyphenChVs: true });
      } else if (/^\d{1,4}$/.test(tok.text)) {
        const val = Number(tok.text);
        if (val >= 1 && val <= 176) {
          tags.push({ type: 'NUM', start: i, end: i + 1, t0, t1, value: val, isOrd: tok.isOrd });
        }
        // Fused-digit candidates (e.g. "96" -> 9:6, "1332" -> 13:32)
        if (tok.text.length >= 2 && tok.text.length <= 4) {
          const splits = tok.text.length === 4 ? [2] : tok.text.length === 3 ? [2, 1] : [1];
          for (const pos of splits) {
            const cStr = tok.text.slice(0, pos);
            const vStr = tok.text.slice(pos);
            if (!vStr.startsWith('0')) {
              tags.push({
                type: 'CH_VS',
                start: i,
                end: i + 1,
                t0,
                t1,
                chapter: Number(cStr),
                verse: Number(vStr),
                isFused: true,
              });
            }
          }
        }
      }
    }

    // Multi-token numeric range & list spans:
    //  - Explicit ranges: "1 to 3", "1 through 3", "1 to verse 3" -> NUM_RANGE(n1, n2)
    //  - Number lists: "4, 5 and 6", "4 and 5", "4 and 6", "4, 6, 8":
    //      * Strictly consecutive (e.g. 4, 5, 6 or 4, 5) -> NUM_RANGE(first, last)
    //      * Non-consecutive (e.g. 4 and 6 or 4, 6, 8) -> NUM_LIST([4, 6, ...])
    if (/^\d{1,3}$/.test(tok.text)) {
      const n1 = Number(tok.text);
      const tNext = tokens[i + 1]?.text;
      if ((tNext === 'to' || tNext === 'through' || tNext === 'thru' || tNext === 'മുതൽ' || tNext === 'muthal') && tokens[i + 2]) {
        if (/^\d{1,3}$/.test(tokens[i + 2].text)) {
          const n2 = Number(tokens[i + 2].text);
          if (n2 > n1) {
            const hasVare = tokens[i + 3]?.text === 'വരെ' || tokens[i + 3]?.text === 'vare';
            const endIdx = hasVare ? i + 4 : i + 3;
            tags.push({ type: 'NUM_RANGE', start: i, end: endIdx, t0, t1: tokens[endIdx - 1].t1, n1, n2 });
          }
        } else if (
          (tokens[i + 2].text === 'verse' || tokens[i + 2].text === 'verses') &&
          /^\d{1,3}$/.test(tokens[i + 3]?.text || '')
        ) {
          const n2 = Number(tokens[i + 3].text);
          if (n2 > n1) {
            tags.push({ type: 'NUM_RANGE', start: i, end: i + 4, t0, t1: tokens[i + 3].t1, n1, n2 });
          }
        }
      } else {
        // Scan a run of numbers separated by optional "and" (punctuation commas are already stripped by normalize)
        // Guard: start at the first number of a run, OR after a preceding chapter number when followed by "and" (e.g. "james 4 7 and 8")
        const prevIsNum = i > 0 && /^\d{1,3}$/.test(tokens[i - 1].text);
        const nextIsAndNum = i + 2 < n && tokens[i + 1].text === 'and' && /^\d{1,3}$/.test(tokens[i + 2].text);
        if (!prevIsNum || nextIsAndNum) {
          const runNums = [n1];
          let pos = i + 1;
          let sawAnd = false;
          while (pos < n && runNums.length < 8) {
            if (tokens[pos].text === 'and' && pos + 1 < n && /^\d{1,3}$/.test(tokens[pos + 1].text)) {
              const nv = Number(tokens[pos + 1].text);
              if (nv > runNums[runNums.length - 1] && nv <= 176) {
                sawAnd = true;
                runNums.push(nv);
                pos += 2;
                continue;
              }
              break;
            }
            if (/^\d{1,3}$/.test(tokens[pos].text)) {
              const nv = Number(tokens[pos].text);
              if (nv > runNums[runNums.length - 1] && nv <= 176) {
                runNums.push(nv);
                pos += 1;
                continue;
              }
            }
            break;
          }
          // Emit list/range only when >= 2 numbers AND either "and" was present or >= 3 numbers (so "chapter 5 7" stays ch+vs!)
          if (runNums.length >= 2 && (sawAnd || runNums.length >= 3)) {
            const isConsecutive = runNums.every((v, idx) => idx === 0 || v === runNums[idx - 1] + 1);
            if (isConsecutive) {
              tags.push({
                type: 'NUM_RANGE',
                start: i,
                end: pos,
                t0,
                t1: tokens[pos - 1].t1,
                n1: runNums[0],
                n2: runNums[runNums.length - 1],
              });
            } else {
              tags.push({
                type: 'NUM_LIST',
                start: i,
                end: pos,
                t0,
                t1: tokens[pos - 1].t1,
                values: runNums,
              });
            }
          }
        }
      }
    }

    // Cue phrases (1-4 tokens)
    for (let len = 4; len >= 2; len--) {
      if (i + len > n) continue;
      const phrase = tokens.slice(i, i + len).map((x) => x.text).join(' ');
      if (CUE_PHRASES.includes(phrase)) {
        tags.push({ type: 'CUE', start: i, end: i + len, t0, t1: tokens[i + len - 1].t1, phrase });
        break;
      }
    }

    // Book spans:
    //  a) Numbered prefix: "1/2/3" + 1-token book ("1 kings", "first corinthians", "second timothy")
    if ((tok.text === '1' || tok.text === '2' || tok.text === '3') && i + 1 < n) {
      const pref = Number(tok.text);
      const hits = tagBookSpan([tokens[i + 1]], pref, weights, allowLatent);
      for (const h of hits) {
        const dualAgree = p1BookHints.some((p) => p.book.num === h.book?.num && p.t1 >= t0 - 0.5 && p.t0 <= tokens[i + 1].t1 + 0.5);
        tags.push({
          type: 'BOOK',
          start: i,
          end: i + 2,
          t0,
          t1: tokens[i + 1].t1,
          englishness: eng,
          dualPassAgree: dualAgree,
          ...h,
        });
      }
    }

    //  b) Unnumbered 1..3 token spans ("esther", "as there", "song of solomon", "sams", "root")
    for (let len = 1; len <= 3 && i + len <= n; len++) {
      if (len === 3 && tokens[i].text !== 'song') continue;
      const slice = tokens.slice(i, i + len);
      const hits = tagBookSpan(slice, 0, weights, allowLatent);
      for (const h of hits) {
        if (h.familyBase) {
          tags.push({
            type: 'BOOK_FAMILY',
            start: i,
            end: i + len,
            t0,
            t1: slice[len - 1].t1,
            englishness: eng,
            ...h,
          });
        } else {
          const dualAgree = p1BookHints.some((p) => p.book.num === h.book.num && p.t1 >= t0 - 0.5 && p.t0 <= slice[len - 1].t1 + 0.5);
          tags.push({
            type: 'BOOK',
            start: i,
            end: i + len,
            t0,
            t1: slice[len - 1].t1,
            englishness: eng,
            dualPassAgree: dualAgree,
            ...h,
          });
        }
      }
    }
  }

  // Dual-pass P1-only book injection: if Pass-1 heard a clean book name in a span where Pass-2 misheard it
  for (const hint of p1BookHints) {
    // Find token index overlapping hint time
    const idx = tokens.findIndex((t) => t.t1 >= hint.t0 - 0.3 && t.t0 <= hint.t1 + 0.3);
    if (idx === -1) continue;
    const alreadyHas = tags.some((tg) => tg.type === 'BOOK' && tg.book?.num === hint.book.num && Math.abs(tg.t0 - hint.t0) <= 1.5);
    if (!alreadyHas) {
      tags.push({
        type: 'BOOK',
        start: idx,
        end: Math.min(n, idx + 1),
        t0: hint.t0,
        t1: hint.t1,
        englishness: tokens[idx].englishness ?? 1.0,
        book: hint.book,
        score: 0.82,
        isLatent: true, // P1-only book requires a numeric slot to activate!
        isFunctionWordSpan: false,
        dualPassAgree: false,
        fromP1Alt: true,
      });
    }
  }

  return tags;
}

function isConfusionPromoted(entry) {
  if (!entry || entry.neverPromote || entry.provisional) return false;
  const sessCount = Array.isArray(entry.sessions) ? entry.sessions.length : (entry.count || 0);
  const spkCount = Array.isArray(entry.speakers) ? entry.speakers.length : 1;
  return sessCount >= 3 || (sessCount >= 2 && spkCount >= 2);
}

module.exports = { tagWindow, CUE_PHRASES, isConfusionPromoted };
