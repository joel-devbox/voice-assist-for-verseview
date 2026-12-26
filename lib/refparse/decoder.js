'use strict';

/**
 * Layer 3: Weighted Template-with-Gaps Decoder over the span lattice.
 * Decodes all complete valid reference hypotheses across the rolling 12s window,
 * independent of utterance boundaries or clause order.
 */
const { BOOK_BY_NUM, COMMON_ENGLISH, EXACT_BOOK_BY_KEY, isValidBibleRef, isValidBibleChapter } = require('./lexicon');

const NON_REF_EN_EXCLUDED = new Set([
  'chapter', 'chapters', 'verse', 'verses', 'v', 'ch', 'number', 'numbers', 'psalm', 'psalms',
]);
const EXPLICIT_REDUCED_ENG_TEMPLATES = new Set([
  'explicit_ch_vs', 'explicit_book_ch_vs', 'explicit_single_ch', 'explicit_inverted',
]);

function isNonRefEnglishWord(raw) {
  const w = String(raw || '').toLowerCase().replace(/[^a-z']/g, '');
  if (w.length < 2) return false;
  if (NON_REF_EN_EXCLUDED.has(w)) return false;
  if (EXACT_BOOK_BY_KEY.has(`0:${w}`)) return false;
  return COMMON_ENGLISH.has(w);
}

const BRIDGE_WORDS = new Set(['it', 'he', 'she', 'says', 'said', 'writes', 'wrote', 'tells', 'us', 'in', 'at', 'of', 'the']);

// General clock-time prepositions: "at/by/around/until/from 3:15" is a clock time unless directly preceded by a book
const CLOCK_TIME_PREPS = new Set(['at', 'by', 'around', 'until', 'from', 'before', 'after']);

// Article/preposition cues that signal a genuine book mention for unambiguous books ("the Psalms", "in Romans", "from Genesis")
const BOOK_MENTION_PREPS = new Set(['the', 'in', 'from', 'of']);
// Post-positional Malayalam book-noun cues ("വെളിപ്പാട് പുസ്തകത്തിന്", "ഉല്പത്തി പുസ്തകത്തിൽ", "രൂത്തിന്റെ പുസ്തകം")
const ML_BOOK_NOUN_CUES = new Set([
  'പുസ്തകം', 'പുസ്തകത്തിൽ', 'പുസ്തകത്തിന്', 'പുസ്തകത്തിനു', 'പുസ്തകത്തിന്റെ', 'പുസ്തകത്തിലെ',
  'സുവിശേഷം', 'സുവിശേഷത്തിൽ', 'സുവിശേഷത്തിന്', 'ലേഖനം', 'ലേഖനത്തിൽ', 'പ്രവചനം', 'പ്രവചനത്തിൽ',
]);
// Malayalam "turn to" / reading-switch cues (SOV: often appear after the reference)
const ML_STRONG_SWITCH_CUES = new Set([
  'വായിക്കാം', 'വായിക്കുന്നു', 'തുറക്കാം', 'തുറക്കുക', 'നോക്കാം', 'നോക്കിക്കേ', 'എടുക്കാം', 'എടുക്കുക',
]);
const ML_DIRECTIONAL_SWITCH_VERBS = new Set(['പോകാം', 'വരാം']);
const ML_WEAK_CUES = new Set(['പറയുന്നു', 'കാണുന്നു']);

function getMlCueStrength(tokens, spanStart, spanEnd) {
  const lo = Math.max(0, spanStart - 3);
  const hi = Math.min(tokens.length, spanEnd + 4);
  let best = 0;
  for (let i = lo; i < hi; i++) {
    const t = tokens[i].text;
    if (ML_STRONG_SWITCH_CUES.has(t)) return 2;
    if (ML_DIRECTIONAL_SWITCH_VERBS.has(t)) {
      const prev = i > 0 ? tokens[i - 1].text : '';
      if (prev.endsWith('ലേക്ക്') || prev.endsWith('ിലേക്ക്') || i >= spanEnd) return 2;
    }
    if (ML_WEAK_CUES.has(t)) best = Math.max(best, 1);
  }
  return best;
}

// Ordinary non-Bible counted nouns/units after a bare "<Book/confusion> <NUM>" (e.g. "Sam's 3 kids", "Sam's 119 dollars", "Mark 5 miles")
// Intentionally excludes "seconds"/"minutes" right after a valid <Book> <NUM> (Parakeet trailing mishear on "Psalms 119")
const NON_BIBLE_UNIT_NOUNS = new Set([
  'kids', 'children', 'child', 'sons', 'daughters', 'brothers', 'sisters', 'friends', 'people', 'guests', 'members', 'students',
  'dollars', 'dollar', 'bucks', 'cents', 'euros', 'pounds', 'rupees', 'percent',
  'years', 'year', 'months', 'month', 'weeks', 'week', 'days', 'day', 'hours', 'hour',
  'miles', 'mile', 'feet', 'foot', 'inches', 'meters', 'yards', 'kg', 'lbs',
  'boxes', 'box', 'chairs', 'tables', 'bags', 'bottles', 'cups', 'pots', 'cars', 'buses', 'phones', 'tickets', 'emails', 'messages',
  'points', 'laps', 'goals', 'times', 'items', 'pages', 'rooms', 'flights', 'gates', 'tracks', 'songs', 'grades', 'out',
  'part', 'parts',
]);

const ML_NON_BIBLE_UNITS = new Set([
  'മണി', 'മണിക്ക്', 'രൂപ', 'കിലോ', 'വർഷം', 'കുട്ടികൾ', 'ദിവസം', 'ആഴ്ച', 'മാസം', 'ശതമാനം', 'പേർ', 'മണിക്കൂർ',
  'പ്രാവശ്യം', 'പ്രവിശ്യം', 'തവണ',
  'വനിത', 'വനിതകൾ', 'വനിതകളെ', 'സ്ത്രീ', 'സ്ത്രീകൾ', 'പുരുഷൻ', 'പുരുഷന്മാർ', 'ആൾ', 'ആളുകൾ', 'മനുഷ്യൻ', 'വ്യക്തി',
  'സഹോദരൻ', 'സഹോദരങ്ങൾ', 'സഹോദരി', 'കാര്യം', 'രാത്രി', 'ദൂതൻ',
  'ഭാഗം', 'ഭാഗത്ത്', 'ഭാഗത്തെ', 'ഭാഗത്തു', 'ഭാഗത്തിൽ', 'bhaagam', 'bhagam',
]);
function isMlUnitWord(tok) {
  if (!tok) return false;
  if (ML_NON_BIBLE_UNITS.has(tok)) return true;
  return /^(?:പ്രാവശ്യ|പ്രവിശ്യ|തവണ|വർഷ|ദിവസ|ആഴ്ച|മാസ|മണിക്കൂർ|വനിത|സ്ത്രീ|പുരുഷ|വ്യക്തി|സഹോദര|സഹോദരി|മനുഷ്യ|ആള|കുട്ടി|കാര്യ|രാത്രി|ദൂത|ഭാഗ)/.test(tok);
}

// Ambiguous book names that are also common personal names or ordinary English words
const AMBIGUOUS_BOOK_NUMS = new Set([
  4,  // Numbers
  7,  // Judges
  8,  // Ruth
  11, 12, // 1/2 Kings
  17, // Esther
  18, // Job
  22, // Song of Solomon
  27, // Daniel
  29, // Joel
  30, // Amos
  41, // Mark
  42, // Luke
  43, // John
  44, // Acts
  54, 55, // 1/2 Timothy
  56, // Titus
  59, // James
  65, // Jude
]);

function isCleanBridge(tokens, start, end) {
  for (let k = start; k < end; k++) {
    if (!BRIDGE_WORDS.has(tokens[k]?.text)) return false;
  }
  return true;
}

const STRONG_CUE_PHRASES = new Set([
  'open your bibles to', 'open your bible to', 'turn with me to', 'gospel according to',
  'turn to', 'open to', 'go back to', 'switch to', 'book of', 'gospel of',
  'let us read from', "let's read from", 'read from', 'reading from',
]);

const CLAUSE_BREAK_WORDS = new Set(['where', 'when', 'that', 'who', 'which', 'because', 'while', 'although', 'since', 'but']);

function getCueInfo(cues, startIdx, t0, tokens, books) {
  let strength = 0; // 0 = none, 1 = weak, 2 = strong
  let adjacent = false;
  for (const c of cues) {
    if (c.end <= startIdx && startIdx - c.end <= 4 && t0 - c.t1 <= 4.0) {
      // Do not let a cue leak across a clause break or across an earlier non-latent book
      let blocked = false;
      for (let k = c.end; k < startIdx; k++) {
        if (CLAUSE_BREAK_WORDS.has(tokens[k]?.text)) {
          blocked = true;
          break;
        }
      }
      if (!blocked && books) {
        blocked = books.some((ob) => !ob.isLatent && ob.start >= c.end && ob.end <= startIdx);
      }
      if (blocked) continue;
      const s = STRONG_CUE_PHRASES.has(c.phrase) ? 2 : 1;
      if (s > strength) {
        strength = s;
        adjacent = c.end === startIdx;
      } else if (s === strength && c.end === startIdx) {
        adjacent = true;
      }
    }
  }
  return { strength, adjacent };
}

function resolveBookCandidates(bookTags, familyTags, contextState, provisional) {
  const out = [...bookTags];
  // Resolve bare numbered-book families ("Corinthians") from active/provisional context
  const activeBookNum = (provisional && provisional.bookNum) || (contextState && contextState.bookNum) || null;
  const activeBook = activeBookNum ? BOOK_BY_NUM.get(activeBookNum) : null;
  for (const ft of familyTags) {
    if (activeBook && activeBook.prefixNum && ft.books.some((b) => b.num === activeBook.num)) {
      out.push({
        ...ft,
        type: 'BOOK',
        book: activeBook,
        score: ft.score,
        isLatent: false,
      });
    }
  }
  return out;
}

/**
 * Generate all candidate hypotheses (explicit book, latent book, and context-anchor)
 * plus book-only context updates.
 */
function decodeLattice(tokens, tags, { bibleStore, contextState, provisional, weights, now, lastEmit = null }) {
  const maxGap = weights.maxFillerGap ?? 4;
  const maxLatentGapSec = weights.latentBookMaxGapSec ?? 8.0;

  const cues = tags.filter((t) => t.type === 'CUE');
  const rawBooks = tags.filter((t) => t.type === 'BOOK');
  const familyTags = tags.filter((t) => t.type === 'BOOK_FAMILY');
  const books = resolveBookCandidates(rawBooks, familyTags, contextState, provisional);

  const chVsTags = tags.filter((t) => t.type === 'CH_VS');
  const kwChapters = tags.filter((t) => t.type === 'KW_CHAPTER');
  const kwVerses = tags.filter((t) => t.type === 'KW_VERSE');
  const kwFromOfs = tags.filter((t) => t.type === 'KW_FROM_OF');
  const nums = tags.filter((t) => t.type === 'NUM');
  const numRanges = tags.filter((t) => t.type === 'NUM_RANGE');
  const numLists = tags.filter((t) => t.type === 'NUM_LIST');
  const numOrRanges = [
    ...numRanges.map((r) => ({ ...r, verse: r.n1, verseEnd: r.n2, isRange: true })),
    ...numLists.map((l) => ({ ...l, verse: l.values[0], verseEnd: undefined, verseList: l.values, isList: true })),
    ...nums.map((x) => ({ ...x, verse: x.value, verseEnd: undefined, isRange: false })),
  ];

  const hypotheses = [];
  const contextEvents = []; // Typed events: CHAPTER_REF | BOOK_MENTION | INVALID_CHAPTER_BLOCK (consumed by hysteresis)
  const rejections = []; // Permanent rejection trace for "Why not?" diagnostics
  const invalidChapterNumIndices = new Set();
  const isChapterBeforeVerseKw = (numTag) =>
    !numTag.isRange &&
    !numTag.isList &&
    kwVerses.some((k) => k.start === numTag.end && numOrRanges.some((x) => x.start === k.end));
  // A number that is itself a verse ("verse 6") or the verse of a bare "ch vs" pair ("John 14 6") can never be a
  // restated chapter. A number after "chapter N" ("chapter 3 | 13 verse 4") is a fresh chapter and stays eligible.
  const isFreeChapterNum = (x) =>
    !kwVerses.some((k) => k.end === x.start) &&
    !nums.some((y) => y.end === x.start && !kwChapters.some((k) => k.end === y.start));
  const spanText = (s, e) => tokens.slice(Math.max(0, s), Math.min(tokens.length, e)).map((t) => t.text).join(' ');
  const addRejection = (rec) => {
    if (rejections.length < 40) rejections.push(rec);
  };

  // -------------------------------------------------------------------------
  // A. Explicit & Latent-Book Templates
  // -------------------------------------------------------------------------
  for (const bTag of books) {
    const b = bTag.book;
    const { strength: cueStrength, adjacent: cueAdjacent } = getCueInfo(cues, bTag.start, bTag.t0, tokens, books);
    const cueBefore = cueStrength > 0;
    let matchedSlotForBook = false;
    let matchedChapterForBook = false;

    // A0. Ordinal + [chapter of]? + BOOK -> CHAPTER_REF (and direct FULL_REF if followed by [KW_VERSE] NUM|RANGE)
    //     Examples: "twenty-third Psalms ... verse one and two", "the 23rd Psalm verse 4",
    //               "the first chapter of Ruth verse 16", "the third chapter of John"
    //     Guard: ordinals 1..3 directly before numbered-book families (e.g. "first John") stay as book prefix unless "chapter of" sits between them.
    let bookOrdCh = null;
    if (!b.prefixNum && !bTag.isLatent && !bTag.requiresSlot) {
      let ordCh = null;
      let ordStart = bTag.start;
      // Case A0a: ORD KW_CHAPTER KW_FROM_OF BOOK (allows 1..3 even before John!)
      const fromOfBefore = kwFromOfs.find((f) => f.end === bTag.start);
      const chKwBefore = fromOfBefore ? kwChapters.find((k) => k.end === fromOfBefore.start) : null;
      const ordBeforeChKw = chKwBefore ? nums.find((x) => x.end === chKwBefore.start && x.isOrd) : null;
      if (ordBeforeChKw && isValidBibleChapter(bibleStore, b.num, ordBeforeChKw.value)) {
        ordCh = ordBeforeChKw;
        ordStart = ordBeforeChKw.start;
      } else {
        // Case A0b: ORD BOOK (directly adjacent; for John=43 require ord >= 4 so "first/second/third John" stays 1/2/3 John)
        const ordDirect = nums.find((x) => x.end === bTag.start && x.isOrd);
        if (ordDirect && (ordDirect.value >= 4 || b.num !== 43) && isValidBibleChapter(bibleStore, b.num, ordDirect.value)) {
          ordCh = ordDirect;
          ordStart = ordDirect.start;
        }
      }
      if (ordCh) {
        bookOrdCh = ordCh;
        let foundOrdVerse = false;
        for (const vr of numOrRanges) {
          if (vr.start < bTag.end) continue;
          const hasVsKw = kwVerses.some((k) => k.end === vr.start);
          const isBareOrdRange =
            !hasVsKw &&
            vr.start === bTag.end &&
            (vr.isRange || vr.isList) &&
            !isMlUnitWord(tokens[vr.end]?.text || '') &&
            !kwChapters.some((k) => k.isPostpositional && k.start === vr.end);
          if (!hasVsKw && !isBareOrdRange) continue;
          const vsStart = hasVsKw ? vr.start - 1 : vr.start;
          const gap2 = vsStart - bTag.end;
          const dt2 = Math.max(0, vr.t0 - bTag.t1);
          if (gap2 > maxGap || dt2 > 5.0) continue;
          if (!isValidBibleRef(bibleStore, b.num, ordCh.value, vr.verse)) continue;
          const vEnd = vr.verseEnd && isValidBibleRef(bibleStore, b.num, ordCh.value, vr.verseEnd) ? vr.verseEnd : undefined;
          foundOrdVerse = true;
          matchedSlotForBook = true;
          matchedChapterForBook = true;
          hypotheses.push({
            template: 'explicit_book_ch_vs',
            bookNum: b.num,
            book: b.name,
            chapter: ordCh.value,
            verse: vr.verse,
            verseEnd: vEnd,
            verseList: vr.verseList || null,
            startIdx: ordStart,
            endIdx: vr.end,
            numSpanKey: `${ordStart}:${vr.end}`,
            t0: ordCh.t0,
            t1: vr.t1,
            bookEvidence: bTag.score,
            isLatentBook: false,
            isFunctionWordSpan: false,
            dualPassAgree: Boolean(bTag.dualPassAgree),
            hasCue: true,
            fillerCount: gap2,
            timeGapSec: dt2,
            englishness: bTag.englishness ?? 1.0,
            isContextAnchor: false,
          });
        }
        if (!foundOrdVerse) {
          matchedChapterForBook = true;
          contextEvents.push({
            kind: 'CHAPTER_REF',
            bookNum: b.num,
            book: b.name,
            chapter: ordCh.value,
            t1: bTag.t1,
            cueStrength: Math.max(cueStrength, 2),
            hasCue: true,
            isStandaloneNumbered: false,
          });
        }
      }
    }

    // A1. BOOK ..(gap).. CH_VS (e.g. "John 3:16", "Corinthians 2.1", "Isaiah 96", "Mark 1332")
    for (const cv of chVsTags) {
      if (cv.start < bTag.end) continue;
      const gap = cv.start - bTag.end;
      const dt = Math.max(0, cv.t0 - bTag.t1);
      if (gap > maxGap || dt > maxLatentGapSec) continue;
      // Fused digits (e.g. "Isaiah 96") must be immediately adjacent to a non-latent book
      if (cv.isFused) {
        if (gap > 0 || bTag.isLatent || bTag.isFunctionWordSpan) continue;
        const rawNum = Number(tokens[cv.start]?.text);
        if (isValidBibleChapter(bibleStore, b.num, rawNum)) continue;
      } else if (gap > 0 && !isCleanBridge(tokens, bTag.end, cv.start)) {
        continue;
      }
      if (!isValidBibleRef(bibleStore, b.num, cv.chapter, cv.verse)) continue;
      const vEnd = cv.verseEnd && isValidBibleRef(bibleStore, b.num, cv.chapter, cv.verseEnd) ? cv.verseEnd : undefined;
      matchedSlotForBook = true;
      hypotheses.push({
        template: 'explicit_ch_vs',
        bookNum: b.num,
        book: b.name,
        chapter: cv.chapter,
        verse: cv.verse,
        verseEnd: vEnd,
        startIdx: bTag.start,
        endIdx: cv.end,
        numSpanKey: `${cv.start}:${cv.end}`,
        t0: bTag.t0,
        t1: cv.t1,
        bookEvidence: bTag.score,
        isLatentBook: Boolean(bTag.isLatent),
        isFunctionWordSpan: Boolean(bTag.isFunctionWordSpan),
        dualPassAgree: Boolean(bTag.dualPassAgree),
        hasCue: cueBefore,
        fillerCount: gap,
        timeGapSec: dt,
        englishness: bTag.englishness ?? 1.0,
        isContextAnchor: false,
      });
    }

    // A2. Single-chapter BOOK ..(gap).. [KW_VERSE] NUM|NUM_RANGE (e.g. "3 John verse 2", "Jude 4-6")
    if (b.singleChapter) {
      for (const vr of numOrRanges) {
        if (vr.start < bTag.end) continue;
        const gap = vr.start - bTag.end;
        const dt = Math.max(0, vr.t0 - bTag.t1);
        if (gap > 2 || dt > maxLatentGapSec) continue;
        // Require a verse keyword or direct adjacency when the single-chapter book matched only via latent/fuzzy/Pass-1 evidence.
        const hasSingleChVsKw = kwVerses.some((k) => k.start >= bTag.end && k.end <= vr.start);
        if (bTag.isLatent && !hasSingleChVsKw && gap > 0) continue;
        if (!isValidBibleRef(bibleStore, b.num, 1, vr.verse)) continue;
        const vEnd = vr.verseEnd && isValidBibleRef(bibleStore, b.num, 1, vr.verseEnd) ? vr.verseEnd : undefined;
        matchedSlotForBook = true;
        hypotheses.push({
          template: 'explicit_single_ch',
          bookNum: b.num,
          book: b.name,
          chapter: 1,
          verse: vr.verse,
          verseEnd: vEnd,
          startIdx: bTag.start,
          endIdx: vr.end,
          numSpanKey: `${vr.start}:${vr.end}`,
          t0: bTag.t0,
          t1: vr.t1,
          bookEvidence: bTag.score,
          isLatentBook: Boolean(bTag.isLatent),
          isFunctionWordSpan: Boolean(bTag.isFunctionWordSpan),
          dualPassAgree: Boolean(bTag.dualPassAgree),
          hasCue: cueBefore,
          fillerCount: Math.max(0, gap - 1),
          timeGapSec: dt,
          englishness: bTag.englishness ?? 1.0,
          isContextAnchor: false,
        });
      }
    }

    // A3. BOOK ..(gap).. [KW_CHAPTER] NUM(ch) ..(gap).. [KW_VERSE] NUM|NUM_RANGE(vs)
    const isAmbiguousBook = AMBIGUOUS_BOOK_NUMS.has(b.num);
    const isAnchorBook = Boolean(contextState && contextState.bookNum === b.num);
    for (const chNum of nums) {
      if (chNum.start < bTag.end) continue;
      // Never jump across a later non-latent BOOK tag to grab its chapter
      if (books.some((ob) => !ob.isLatent && ob.start >= bTag.end && ob.end <= chNum.start)) continue;
      const hasChKw = kwChapters.some((k) => !k.isPostpositional && k.end === chNum.start);
      const effOrdCh = bookOrdCh || (
        bTag.end - bTag.start >= 2
          ? nums.find((x) => x.start === bTag.start && x.end < bTag.end && x.isOrd && isValidBibleChapter(bibleStore, b.num, x.value))
          : null
      );
      if (effOrdCh && effOrdCh.value >= 4 && !hasChKw && !isChapterBeforeVerseKw(chNum)) continue;
      const chStart = hasChKw ? chNum.start - 1 : chNum.start;
      const gap1 = chStart - bTag.end;
      const dt1 = Math.max(0, chNum.t0 - bTag.t1);
      if (gap1 > maxGap || dt1 > maxLatentGapSec) continue;
      if (gap1 > 0 && !hasChKw) continue; // verbal bridges ("In Job it says in chapter 1") require "chapter"
      if (!isValidBibleChapter(bibleStore, b.num, chNum.value)) {
        invalidChapterNumIndices.add(chNum.start);
        if (!matchedChapterForBook && !bTag.isLatent && !bTag.requiresSlot && (cueBefore || hasChKw)) {
          matchedChapterForBook = true;
          contextEvents.push({
            kind: 'INVALID_CHAPTER_BLOCK',
            bookNum: b.num,
            book: b.name,
            chapter: null,
            invalidChapter: chNum.value,
            t1: chNum.t1,
            cueStrength: Math.max(cueStrength, 1),
            hasCue: cueBefore,
            isStandaloneNumbered: false,
          });
        }
        addRejection({ ref: `${b.name} ${chNum.value}`, span: spanText(bTag.start, chNum.end), template: 'CHAPTER_REF', rejectedBy: 'invalid_chapter_for_book', t1: chNum.t1, endIdx: chNum.end, score: bTag.score });
        continue;
      }

      let foundVerse = false;
      for (const vr of numOrRanges) {
        if (vr.start < chNum.end) continue;
        // Never span across a later non-latent BOOK tag (e.g. "Turn to Psalm 5 | Psalm 46 verse 1")
        if (books.some((ob) => !ob.isLatent && ob.start >= bTag.end && ob.end <= vr.start)) continue;
        // A number immediately preceded by KW_CHAPTER (e.g. repeated "chapter 1 | chapter 1 verse 7")
        // OR immediately followed by a post-positional KW_CHAPTER (e.g. Malayalam "9 അധ്യായം") is a chapter, never a verse!
        if (kwChapters.some((k) => k.end === vr.start || (k.isPostpositional && k.start === vr.end))) continue;
        const hasVsKw = kwVerses.some((k) => k.end === vr.start);
        // A bare number directly followed by KW_VERSE + NUM (e.g. "2 verse 38", "13 verse 4") is a chapter, never a verse!
        if (!hasVsKw && isChapterBeforeVerseKw(vr)) continue;
        // Never jump over a different chapter number immediately before KW_VERSE (e.g. "John chapter 3 | 13 verse 4" -> John 13:4, never 3:4)
        const vsStart = hasVsKw ? vr.start - 1 : vr.start;
        if (hasVsKw && nums.some((x) => x.end === vsStart && x.start !== chNum.start && x.value !== chNum.value)) continue;
        const gap2 = vsStart - chNum.end;
        const dt2 = Math.max(0, vr.t0 - chNum.t1);
        if (gap2 > 2 || dt2 > 5.0) continue;
        // Guard: "Numbers 6 to 11" (a range word between two bare numbers without chapter/verse keywords) is a range, not ch:vs!
        const betweenTok = tokens[chNum.end]?.text;
        if (!hasChKw && !hasVsKw && (betweenTok === 'to' || betweenTok === 'through' || betweenTok === 'thru')) {
          addRejection({ ref: `${b.name} ${chNum.value}:${vr.verse}`, span: spanText(bTag.start, vr.end), template: 'explicit_book_ch_vs', rejectedBy: 'range_not_ch_vs', t1: vr.t1, score: bTag.score });
          continue;
        }
        // Ambiguous-book guard: requires cue, chapter/verse keyword, direct spoken CH VS (gap1=0, gap2=0), or active anchor on that book
        if (isAmbiguousBook && !cueBefore && !hasChKw && !hasVsKw && !isAnchorBook && (gap1 > 0 || gap2 > 0)) {
          addRejection({ ref: `${b.name} ${chNum.value}:${vr.verse}`, span: spanText(bTag.start, vr.end), template: 'explicit_book_ch_vs', rejectedBy: 'ambiguous_book_no_cue', t1: vr.t1, score: bTag.score });
          continue;
        }
        // Skip "and" before "verse" without counting as filler
        const adjGap2 = gap2 === 1 && betweenTok === 'and' && hasVsKw ? 0 : gap2;
        if (adjGap2 > 1 && !hasVsKw) continue;
        if (!isValidBibleRef(bibleStore, b.num, chNum.value, vr.verse)) continue;
        const vEnd = vr.verseEnd && isValidBibleRef(bibleStore, b.num, chNum.value, vr.verseEnd) ? vr.verseEnd : undefined;
        // Malayalam "<book> ഒന്ന് രണ്ട് മൂന്ന്" (three bare numbers right after the book) is chapter 1, verses 2 and 3
        const extraVerse =
          !vr.isRange && !vr.isList && !hasVsKw && !hasChKw && gap1 === 0 && gap2 === 0 && /[\u0D00-\u0D7F]/.test(tokens[bTag.start]?.text || '')
            ? nums.find((x) => x.start === vr.end && x.value > vr.verse && isValidBibleRef(bibleStore, b.num, chNum.value, x.value))
            : null;
        foundVerse = true;
        matchedSlotForBook = true;
        hypotheses.push({
          template: 'explicit_book_ch_vs',
          bookNum: b.num,
          book: b.name,
          chapter: chNum.value,
          verse: vr.verse,
          verseEnd: vEnd,
          verseList: extraVerse ? [vr.verse, extraVerse.value] : vr.verseList || null,
          startIdx: bTag.start,
          endIdx: extraVerse ? extraVerse.end : vr.end,
          numSpanKey: `${chNum.start}:${extraVerse ? extraVerse.end : vr.end}`,
          t0: bTag.t0,
          t1: extraVerse ? extraVerse.t1 : vr.t1,
          bookEvidence: bTag.score,
          isLatentBook: Boolean(bTag.isLatent),
          isFunctionWordSpan: Boolean(bTag.isFunctionWordSpan),
          dualPassAgree: Boolean(bTag.dualPassAgree),
          hasCue: cueBefore,
          fillerCount: gap1 + adjGap2,
          timeGapSec: dt1 + dt2,
          englishness: bTag.englishness ?? 1.0,
          isContextAnchor: false,
        });
      }

      // Spoken hundreds without "hundred": e.g. "Psalm one nineteen" -> Psalms 119 (when 1 + N(10..76) is NOT a valid 1:N verse, or followed by KW_VERSE)
      if (
        chNum.value === 1 &&
        !hasChKw &&
        nums.some((x) => x.start === chNum.end && x.value >= 10 && x.value <= 76)
      ) {
        const nextN = nums.find((x) => x.start === chNum.end && x.value >= 10 && x.value <= 76);
        const fusedCh = 100 + nextN.value;
        const followedByVerseKw = kwVerses.some((k) => k.start === nextN.end);
        const invalidAs1vN = !isValidBibleRef(bibleStore, b.num, 1, nextN.value);
        if ((followedByVerseKw || invalidAs1vN) && isValidBibleChapter(bibleStore, b.num, fusedCh)) {
          const nextAfterFused = tokens[nextN.end]?.text;
          if (!NON_BIBLE_UNIT_NOUNS.has(nextAfterFused)) {
            const vrAfter = followedByVerseKw
              ? (numOrRanges.find((x) => x.start === nextN.end + 1 && (x.isRange || x.isList)) ||
                 numOrRanges.find((x) => x.start === nextN.end + 1))
              : null;
            if (vrAfter && isValidBibleRef(bibleStore, b.num, fusedCh, vrAfter.verse)) {
              const vEnd = vrAfter.verseEnd && isValidBibleRef(bibleStore, b.num, fusedCh, vrAfter.verseEnd) ? vrAfter.verseEnd : undefined;
              foundVerse = true;
              matchedSlotForBook = true;
              hypotheses.push({
                template: 'explicit_book_ch_vs',
                bookNum: b.num,
                book: b.name,
                chapter: fusedCh,
                verse: vrAfter.verse,
                verseEnd: vEnd,
                verseList: vrAfter.verseList || null,
                startIdx: bTag.start,
                endIdx: vrAfter.end,
                numSpanKey: `${chNum.start}:${vrAfter.end}`,
                t0: bTag.t0,
                t1: vrAfter.t1,
                bookEvidence: bTag.score,
                isLatentBook: Boolean(bTag.isLatent),
                isFunctionWordSpan: Boolean(bTag.isFunctionWordSpan),
                dualPassAgree: Boolean(bTag.dualPassAgree),
                hasCue: cueBefore,
                fillerCount: gap1,
                timeGapSec: dt1,
                englishness: bTag.englishness ?? 1.0,
                isContextAnchor: false,
              });
            } else if (!vrAfter) {
              matchedChapterForBook = true;
              contextEvents.push({
                kind: 'CHAPTER_REF',
                bookNum: b.num,
                book: b.name,
                chapter: fusedCh,
                t1: nextN.t1,
                cueStrength: Math.max(cueStrength, 1),
                hasCue: cueBefore,
                isStandaloneNumbered: false,
              });
            }
          }
        }
      }

      // Typed CHAPTER_REF event (e.g. "Turn to John chapter 3", "Open your Bibles to Psalm 23", "Sam's 119")
      if (!foundVerse && !matchedChapterForBook) {
        const nextTokAfterCh = tokens[chNum.end]?.text;
        const unitsBlocklistActive = !(weights && weights.disableUnitsBlocklist);
        const blockedByUnit = unitsBlocklistActive && !hasChKw && NON_BIBLE_UNIT_NOUNS.has(nextTokAfterCh);
        const recentBookPrior = Boolean(
          (contextState && contextState.bookNum === b.num) ||
          (provisional && provisional.bookNum === b.num)
        );
        const allowedBookForCh = (!bTag.isLatent && !bTag.requiresSlot) || recentBookPrior;
        // Open Item #3: uncued confusion or ambiguous-book CHAPTER_REF sets only a PROVISIONAL anchor
        // (units blocklist is backup only; provisional anchor never overwrites active state without a confirming verse)
        const provisionalOnly = !cueBefore && !hasChKw && !recentBookPrior && (Boolean(bTag.isConfusion) || isAmbiguousBook);
        if (blockedByUnit) {
          addRejection({ ref: `${b.name} ${chNum.value}`, span: spanText(bTag.start, chNum.end + 1), template: 'CHAPTER_REF', rejectedBy: 'non_bible_unit_after_num', t1: chNum.t1, endIdx: chNum.end + 1, score: bTag.score });
        } else if (allowedBookForCh && (cueBefore || hasChKw || gap1 === 0)) {
          matchedChapterForBook = true;
          contextEvents.push({
            kind: 'CHAPTER_REF',
            bookNum: b.num,
            book: b.name,
            chapter: chNum.value,
            t1: chNum.t1,
            cueStrength: hasChKw ? Math.max(cueStrength, 1) : (recentBookPrior ? Math.max(cueStrength, 1) : cueStrength),
            hasCue: cueBefore,
            provisionalOnly,
            isStandaloneNumbered: false,
          });
        } else {
          const reason = !allowedBookForCh ? 'latent_or_requires_slot_chapter_only' : 'chapter_ref_no_cue';
          addRejection({ ref: `${b.name} ${chNum.value}`, span: spanText(bTag.start, chNum.end), template: 'CHAPTER_REF', rejectedBy: reason, t1: chNum.t1, endIdx: chNum.end, score: bTag.score });
        }
      }
    }

    // A4. Inverted order:
    //     a) BOOK ..(gap).. KW_VERSE NUM|RANGE(vs) KW_FROM_OF KW_CHAPTER NUM(ch)
    //        e.g. "Let's look at from | As there | Um verse 2 and 3 from chapter 1" -> Esther 1:2-3!
    //     b) KW_VERSE NUM|RANGE(vs) KW_FROM_OF BOOK [KW_CHAPTER] NUM(ch)
    //        e.g. "verse 2 of Genesis chapter 1", "verse 12 from Samsung 119"
    for (const kwV of kwVerses) {
      const vr = numOrRanges.find((x) => x.start === kwV.end && x.isRange) ||
        numOrRanges.find((x) => x.start === kwV.end);
      if (!vr) continue;
      const fromOf = kwFromOfs.find((f) => f.start === vr.end);
      if (!fromOf) continue;

      // (a) BOOK before KW_VERSE ... FROM CHAPTER CH
      if (bTag.end <= kwV.start) {
        const gap = kwV.start - bTag.end;
        const dt = Math.max(0, kwV.t0 - bTag.t1);
        const chKw = kwChapters.find((k) => k.start === fromOf.end);
        const chNum = chKw ? nums.find((x) => x.start === chKw.end) : null;
        if (chNum && gap <= maxGap && dt <= maxLatentGapSec && isValidBibleRef(bibleStore, b.num, chNum.value, vr.verse)) {
          const vEnd = vr.verseEnd && isValidBibleRef(bibleStore, b.num, chNum.value, vr.verseEnd) ? vr.verseEnd : undefined;
          matchedSlotForBook = true;
          hypotheses.push({
            template: 'explicit_inverted',
            bookNum: b.num,
            book: b.name,
            chapter: chNum.value,
            verse: vr.verse,
            verseEnd: vEnd,
            startIdx: bTag.start,
            endIdx: chNum.end,
            numSpanKey: `${kwV.start}:${chNum.end}`,
            t0: bTag.t0,
            t1: chNum.t1,
            bookEvidence: bTag.score,
            isLatentBook: Boolean(bTag.isLatent),
            isFunctionWordSpan: Boolean(bTag.isFunctionWordSpan),
            dualPassAgree: Boolean(bTag.dualPassAgree),
            hasCue: cueBefore,
            fillerCount: gap,
            timeGapSec: dt,
            englishness: bTag.englishness ?? 1.0,
            isContextAnchor: false,
          });
        }
      }

      // (b) KW_VERSE NUM FROM BOOK [CHAPTER] CH
      if (bTag.start === fromOf.end) {
        const chKw = kwChapters.find((k) => k.start === bTag.end);
        const chIdx = chKw ? chKw.end : bTag.end;
        const chNum = nums.find((x) => x.start === chIdx);
        if (chNum && isValidBibleRef(bibleStore, b.num, chNum.value, vr.verse)) {
          const vEnd = vr.verseEnd && isValidBibleRef(bibleStore, b.num, chNum.value, vr.verseEnd) ? vr.verseEnd : undefined;
          matchedSlotForBook = true;
          hypotheses.push({
            template: 'explicit_inverted',
            bookNum: b.num,
            book: b.name,
            chapter: chNum.value,
            verse: vr.verse,
            verseEnd: vEnd,
            startIdx: kwV.start,
            endIdx: chNum.end,
            numSpanKey: `${kwV.start}:${chNum.end}`,
            t0: kwV.t0,
            t1: chNum.t1,
            bookEvidence: bTag.score,
            isLatentBook: Boolean(bTag.isLatent),
            isFunctionWordSpan: Boolean(bTag.isFunctionWordSpan),
            dualPassAgree: Boolean(bTag.dualPassAgree),
            hasCue: true,
            fillerCount: 0,
            timeGapSec: 0,
            englishness: bTag.englishness ?? 1.0,
            isContextAnchor: false,
          });
        }
      }
    }

    // Typed BOOK_MENTION event (never overwrites a known chapter for the same book)
    if (!matchedSlotForBook && !matchedChapterForBook) {
      const isStandaloneNum = Boolean(b.prefixNum && !bTag.isLatent && tokens.length - bTag.start <= 3);
      const prevTokBeforeBook = bTag.start > 0 ? tokens[bTag.start - 1]?.text : null;
      const nextTokAfterBook = bTag.end < tokens.length ? tokens[bTag.end]?.text : null;
      const hasMlBookNounCue = Boolean(
        nextTokAfterBook &&
        ML_BOOK_NOUN_CUES.has(nextTokAfterBook) &&
        !bTag.isLatent &&
        !bTag.requiresSlot &&
        !bTag.isConfusion
      );
      const hasArticleOrPrep = Boolean(
        prevTokBeforeBook &&
        BOOK_MENTION_PREPS.has(prevTokBeforeBook) &&
        !isAmbiguousBook &&
        !bTag.isConfusion
      );
      const allowedBookOnly =
        (!bTag.isLatent && !bTag.requiresSlot && !bTag.isConfusion && (cueBefore || isStandaloneNum || hasArticleOrPrep || hasMlBookNounCue)) ||
        (cueStrength >= 2 && cueAdjacent && !bTag.isFunctionWordSpan);
      if (allowedBookOnly) {
        contextEvents.push({
          kind: 'BOOK_MENTION',
          bookNum: b.num,
          book: b.name,
          chapter: b.singleChapter ? 1 : null,
          t1: bTag.t1,
          cueStrength: (isStandaloneNum || hasMlBookNounCue) ? 2 : (hasArticleOrPrep ? Math.max(cueStrength, 1) : cueStrength),
          hasCue: cueBefore || hasArticleOrPrep || hasMlBookNounCue,
          isStandaloneNumbered: isStandaloneNum,
        });
      } else {
        const reason = bTag.isLatent || bTag.requiresSlot || bTag.isConfusion ? 'latent_or_requires_slot_book_mention' : 'book_mention_no_cue';
        addRejection({ ref: `${b.name} (book)`, span: spanText(bTag.start, bTag.end), template: 'BOOK_MENTION', rejectedBy: reason, t1: bTag.t1, score: bTag.score });
        if (!bTag.isLatent && !bTag.requiresSlot && !bTag.isConfusion && (!isAmbiguousBook || bTag.isMalayalamScript)) {
          contextEvents.push({
            kind: 'BOOK_MENTION',
            bookNum: b.num,
            book: b.name,
            chapter: b.singleChapter ? 1 : null,
            t1: bTag.t1,
            cueStrength: 0,
            hasCue: false,
            forPendingBindOnly: true,
          });
        }
      }
    }
  }

  // -------------------------------------------------------------------------
  // B. Context-Anchor Templates (when contextState.bookNum is active)
  // -------------------------------------------------------------------------
  if (contextState && contextState.bookNum) {
    const cb = BOOK_BY_NUM.get(contextState.bookNum);
    if (cb) {
      // B1. Context CH:VS — general clock-time guard:
      // "at/by/around/until/from/before/after N:NN" is a clock time unless a book directly precedes it
      for (const cv of chVsTags) {
        if (cv.isFused || cv.isHyphenChVs) continue;
        const prevW = tokens[cv.start - 1]?.text;
        const bookDirectlyBefore = books.some((bTag) => bTag.end === cv.start);
        if (!bookDirectlyBefore && CLOCK_TIME_PREPS.has(prevW)) {
          addRejection({ ref: `${cb.name} ${cv.chapter}:${cv.verse}`, span: spanText(Math.max(0, cv.start - 1), cv.end), template: 'context_ch_vs', rejectedBy: 'clock_time_prep', t1: cv.t1, score: 0.5 });
          continue;
        }
        if (!isValidBibleRef(bibleStore, cb.num, cv.chapter, cv.verse)) continue;
        const vEnd = cv.verseEnd && isValidBibleRef(bibleStore, cb.num, cv.chapter, cv.verseEnd) ? cv.verseEnd : undefined;
        hypotheses.push({
          template: 'context_ch_vs',
          bookNum: cb.num,
          book: cb.name,
          chapter: cv.chapter,
          verse: cv.verse,
          verseEnd: vEnd,
          startIdx: cv.start,
          endIdx: cv.end,
          numSpanKey: `${cv.start}:${cv.end}`,
          t0: cv.t0,
          t1: cv.t1,
          bookEvidence: 0,
          isLatentBook: false,
          isFunctionWordSpan: false,
          dualPassAgree: false,
          hasCue: false,
          fillerCount: 0,
          timeGapSec: 0,
          englishness: tokens[cv.start]?.englishness ?? 1.0,
          isContextAnchor: true,
        });
      }

      // B2. Context KW_CHAPTER NUM(ch) [KW_VERSE] NUM|RANGE(vs)
      for (const chKw of kwChapters) {
        const chNum = nums.find((x) => x.start === chKw.end);
        if (!chNum || invalidChapterNumIndices.has(chNum.start) || !isValidBibleChapter(bibleStore, cb.num, chNum.value)) continue;
        let foundV = false;
        for (const vr of numOrRanges) {
          if (vr.start < chNum.end) continue;
          if (invalidChapterNumIndices.has(vr.start)) continue;
          if (kwChapters.some((k) => k.end === vr.start)) continue;
          const hasVsKw = kwVerses.some((k) => k.end === vr.start);
          if (!hasVsKw && isChapterBeforeVerseKw(vr)) continue;
          const vsStart = hasVsKw ? vr.start - 1 : vr.start;
          if (hasVsKw && nums.some((x) => x.end === vsStart && x.start !== chNum.start && x.value !== chNum.value)) continue;
          const gap2 = vsStart - chNum.end;
          if (gap2 > 1 || vr.t0 - chNum.t1 > 4.0) continue;
          if (!isValidBibleRef(bibleStore, cb.num, chNum.value, vr.verse)) continue;
          const vEnd = vr.verseEnd && isValidBibleRef(bibleStore, cb.num, chNum.value, vr.verseEnd) ? vr.verseEnd : undefined;
          foundV = true;
          hypotheses.push({
            template: 'context_ch_vs',
            bookNum: cb.num,
            book: cb.name,
            chapter: chNum.value,
            verse: vr.verse,
            verseEnd: vEnd,
            verseList: vr.verseList || null,
            startIdx: chKw.start,
            endIdx: vr.end,
            numSpanKey: `${chNum.start}:${vr.end}`,
            t0: chKw.t0,
            t1: vr.t1,
            bookEvidence: 0,
            isLatentBook: false,
            isFunctionWordSpan: false,
            dualPassAgree: false,
            hasCue: false,
            fillerCount: gap2,
            timeGapSec: Math.max(0, vr.t0 - chNum.t1),
            englishness: tokens[chKw.start]?.englishness ?? 1.0,
            isContextAnchor: true,
          });
        }
        if (!foundV) {
          contextEvents.push({
            kind: 'CHAPTER_REF',
            bookNum: cb.num,
            book: cb.name,
            chapter: chNum.value,
            t1: chNum.t1,
            cueStrength: 1,
            hasCue: false,
            isContextAnchor: true,
            isStandaloneNumbered: false,
          });
        }
      }

      // B2b. Restated or new chapter:verse pair ("2 verse 38", "13 verse 4", or "16 starting at verse 1" when chapter matches)
      const knownCh = (provisional && provisional.bookNum === cb.num && provisional.chapter) || contextState.chapter;
      for (const chNum of nums) {
        if (invalidChapterNumIndices.has(chNum.start)) continue;
        if (!isValidBibleChapter(bibleStore, cb.num, chNum.value)) continue;
        // Skip if a different non-latent book sits right before chNum
        if (books.some((ob) => !ob.isLatent && ob.book.num !== cb.num && ob.end <= chNum.start && chNum.start - ob.end <= 2)) continue;
        const matchesKnownCh = Boolean(knownCh && chNum.value === knownCh);
        // A different chapter N (not the active one) must be a free-standing number.
        if (!matchesKnownCh && !isFreeChapterNum(chNum)) continue;
        for (const vr of numOrRanges) {
          if (vr.start <= chNum.end) continue;
          const hasVsKw = kwVerses.some((k) => k.end === vr.start);
          if (!hasVsKw) continue;
          const gap2 = (vr.start - 1) - chNum.end;
          // For a direct "N verse M" (gap2 === 0), allow ANY valid chapter N of the active book (e.g. "John chapter 3 | 13 verse 4" -> John 13:4).
          // For wider filler gaps ("16 starting at verse 1"), require matching knownCh.
          if (gap2 > 0 && (!matchesKnownCh || gap2 > 3)) continue;
          if (vr.t0 - chNum.t1 > 4.0) continue;
          if (!isValidBibleRef(bibleStore, cb.num, chNum.value, vr.verse)) continue;
          const vEnd = vr.verseEnd && isValidBibleRef(bibleStore, cb.num, chNum.value, vr.verseEnd) ? vr.verseEnd : undefined;
          hypotheses.push({
            template: 'context_ch_vs',
            bookNum: cb.num,
            book: cb.name,
            chapter: chNum.value,
            verse: vr.verse,
            verseEnd: vEnd,
            verseList: vr.verseList || null,
            startIdx: chNum.start,
            endIdx: vr.end,
            numSpanKey: `${chNum.start}:${vr.end}`,
            t0: chNum.t0,
            t1: vr.t1,
            bookEvidence: 0.85,
            isLatentBook: false,
            isFunctionWordSpan: false,
            dualPassAgree: false,
            hasCue: false,
            fillerCount: gap2,
            timeGapSec: Math.max(0, vr.t0 - chNum.t1),
            englishness: tokens[chNum.start]?.englishness ?? 1.0,
            isContextAnchor: !matchesKnownCh,
          });
        }
      }

      // B3. Context inverted: KW_VERSE NUM|RANGE(vs) KW_FROM_OF KW_CHAPTER NUM(ch)
      for (const kwV of kwVerses) {
        const vr = numOrRanges.find((x) => x.start === kwV.end && x.isRange) ||
          numOrRanges.find((x) => x.start === kwV.end);
        if (!vr) continue;
        const fromOf = kwFromOfs.find((f) => f.start === vr.end);
        if (!fromOf) continue;
        const chKw = kwChapters.find((k) => k.start === fromOf.end);
        const chNum = chKw ? nums.find((x) => x.start === chKw.end) : null;
        if (chNum && isValidBibleRef(bibleStore, cb.num, chNum.value, vr.verse)) {
          const vEnd = vr.verseEnd && isValidBibleRef(bibleStore, cb.num, chNum.value, vr.verseEnd) ? vr.verseEnd : undefined;
          hypotheses.push({
            template: 'context_inverted',
            bookNum: cb.num,
            book: cb.name,
            chapter: chNum.value,
            verse: vr.verse,
            verseEnd: vEnd,
            startIdx: kwV.start,
            endIdx: chNum.end,
            numSpanKey: `${kwV.start}:${chNum.end}`,
            t0: kwV.t0,
            t1: chNum.t1,
            bookEvidence: 0,
            isLatentBook: false,
            isFunctionWordSpan: false,
            dualPassAgree: false,
            hasCue: false,
            fillerCount: 0,
            timeGapSec: 0,
            englishness: tokens[kwV.start]?.englishness ?? 1.0,
            isContextAnchor: true,
          });
        }
      }

      // B4. Context bare KW_VERSE NUM|RANGE|LIST(vs)
      for (const kwV of kwVerses) {
        // Don't double-emit if this KW_VERSE is part of an inverted "verse X from chapter Y"
        const vr =
          numOrRanges.find((x) => x.start === kwV.end && x.isRange) ||
          numOrRanges.find((x) => x.start === kwV.end && x.isList) ||
          numOrRanges.find((x) => x.start === kwV.end);
        if (!vr) continue;
        if (kwFromOfs.some((f) => f.start === vr.end)) continue;
        // If KW_VERSE is directly preceded by a valid, recent chapter number ("N verse M"), B2b/A3 handles it as CH:VS — never also emit bare context_verse!
        // A chapter said long before (> 4 s, same limit as B2b) is not a restated chapter, so the bare verse stays valid.
        if (nums.some((x) => x.end === kwV.start && vr.t0 - x.t1 <= 4.0 && isFreeChapterNum(x) && !invalidChapterNumIndices.has(x.start) && isValidBibleChapter(bibleStore, cb.num, x.value))) {
          continue;
        }
        // "chapter 53 verse 5" / "8 verse 26" where N is not a chapter of the active book: N was meant as a chapter,
        // so the verse must not fall back onto the old chapter. A number that is itself a verse ("verse 20 verse 21") is excluded.
        if (nums.some((x) => x.end === kwV.start && vr.t0 - x.t1 <= 4.0 && !kwVerses.some((k) => k.end === x.start) && !isValidBibleChapter(bibleStore, cb.num, x.value))) {
          continue;
        }

        // Check immediate "and verse <V>" continuation after provisional ref (<= 3s)
        const isImmAnd =
          kwV.start > 0 &&
          tokens[kwV.start - 1]?.text === 'and' &&
          provisional &&
          provisional.bookNum &&
          provisional.chapter &&
          now - provisional.startedAt <= 3.0;
        const targetBookNum = isImmAnd ? provisional.bookNum : cb.num;
        const targetBook = BOOK_BY_NUM.get(targetBookNum);
        const targetCh = isImmAnd
          ? provisional.chapter
          : (contextState.chapter || (targetBook && targetBook.singleChapter ? 1 : null));
        if (!targetBook) continue;
        if (!targetCh) {
          const vLabel = vr.verseEnd ? `${vr.verse}-${vr.verseEnd}` : String(vr.verse);
          addRejection({ ref: `${targetBook.name} ?:${vLabel}`, span: spanText(kwV.start, vr.end), template: 'context_verse', rejectedBy: 'book_known_chapter_unknown', t1: vr.t1, endIdx: vr.end, score: 0 });
          continue;
        }
        if (!isValidBibleRef(bibleStore, targetBookNum, targetCh, vr.verse)) continue;
        const vEnd = vr.verseEnd && isValidBibleRef(bibleStore, targetBookNum, targetCh, vr.verseEnd) ? vr.verseEnd : undefined;
        hypotheses.push({
          template: 'context_verse',
          bookNum: targetBookNum,
          book: targetBook.name,
          chapter: targetCh,
          verse: vr.verse,
          verseEnd: vEnd,
          verseList: vr.verseList || null,
          startIdx: kwV.start,
          endIdx: vr.end,
          numSpanKey: `${kwV.start}:${vr.end}`,
          t0: kwV.t0,
          t1: vr.t1,
          bookEvidence: 0,
          isLatentBook: false,
          isFunctionWordSpan: false,
          dualPassAgree: false,
          hasCue: false,
          fillerCount: 0,
          timeGapSec: 0,
          englishness: tokens[kwV.start]?.englishness ?? 1.0,
          isContextAnchor: true,
        });
      }

      // B5. Range upgrade continuation: "to 18" / "through verse 18" within 6s of last verse
      if (contextState.chapter && contextState.verse && contextState.lastUpdatedAt !== null && now - contextState.lastUpdatedAt <= 6.0) {
        const rangeKws = tags.filter((t) => t.type === 'KW_RANGE' && t.t0 >= contextState.lastUpdatedAt - 0.5);
        for (const rk of rangeKws) {
          const nextNum = nums.find((x) => x.start === rk.end || (kwVerses.some((k) => k.start === rk.end && k.end === x.start)));
          if (nextNum && nextNum.value > contextState.verse && nextNum.value - contextState.verse <= 30) {
            if (isValidBibleRef(bibleStore, cb.num, contextState.chapter, nextNum.value)) {
              hypotheses.push({
                template: 'context_range_upgrade',
                bookNum: cb.num,
                book: cb.name,
                chapter: contextState.chapter,
                verse: contextState.verse,
                verseEnd: nextNum.value,
                startIdx: rk.start,
                endIdx: nextNum.end,
                numSpanKey: `${rk.start}:${nextNum.end}`,
                t0: rk.t0,
                t1: nextNum.t1,
                bookEvidence: 0,
                isLatentBook: false,
                isFunctionWordSpan: false,
                dualPassAgree: false,
                hasCue: false,
                fillerCount: 0,
                timeGapSec: 0,
                englishness: 1.0,
                isContextAnchor: true,
              });
            }
          }
        }
      }
      // B6. Typed NAV events: "next verse" / "previous verse". They follow the most recently shown reference when it
      // is newer than the anchor (a new book is only provisional until it repeats), including the end of a verse range.
      const navLast = Boolean(
        lastEmit && lastEmit.bookNum && lastEmit.chapter && lastEmit.verse && Number.isFinite(now) &&
        now - lastEmit.tEmit <= 45 && lastEmit.tEmit >= (contextState.lastUpdatedAt ?? 0)
      );
      const navBook = navLast ? BOOK_BY_NUM.get(lastEmit.bookNum) : cb;
      const navCh = navLast ? lastEmit.chapter : contextState.chapter;
      const navVs = navLast ? lastEmit.verseEnd || lastEmit.verse : contextState.verse;
      const navPrevBase = navLast ? lastEmit.verse : contextState.verse;
      if (navBook && navCh && navVs) {
        for (const nv of tags.filter((t) => t.type === 'NEXT_VERSE' && !nums.some((x) => x.start === t.end))) {
          const nextV = navVs + 1;
          if (isValidBibleRef(bibleStore, navBook.num, navCh, nextV)) {
            hypotheses.push({
              kind: 'NAV',
              template: 'context_next_verse',
              bookNum: navBook.num,
              book: navBook.name,
              chapter: navCh,
              verse: nextV,
              verseEnd: undefined,
              startIdx: nv.start,
              endIdx: nv.end,
              numSpanKey: `${nv.start}:${nv.end}`,
              t0: nv.t0,
              t1: nv.t1,
              bookEvidence: 0,
              isLatentBook: false,
              isFunctionWordSpan: false,
              dualPassAgree: false,
              hasCue: false,
              fillerCount: 0,
              timeGapSec: 0,
              englishness: 1.0,
              isContextAnchor: true,
            });
          }
        }
        if (navPrevBase > 1) {
          for (const pv of tags.filter((t) => t.type === 'PREV_VERSE' && !nums.some((x) => x.start === t.end))) {
            const prevV = navPrevBase - 1;
            if (isValidBibleRef(bibleStore, navBook.num, navCh, prevV)) {
              hypotheses.push({
                template: 'context_prev_verse',
                bookNum: navBook.num,
                book: navBook.name,
                chapter: navCh,
                verse: prevV,
                verseEnd: undefined,
                startIdx: pv.start,
                endIdx: pv.end,
                numSpanKey: `${pv.start}:${pv.end}`,
                t0: pv.t0,
                t1: pv.t1,
                bookEvidence: 0,
                isLatentBook: false,
                isFunctionWordSpan: false,
                dualPassAgree: false,
                hasCue: false,
                fillerCount: 0,
                timeGapSec: 0,
                englishness: 1.0,
                isContextAnchor: true,
              });
            }
          }
        }
      }
    }
  } else {
    // No active book anchor — check if a fresh provisional CHAPTER_REF (e.g. uncued "Sam's 119") can resolve a bare "verse N"
    const provActive = Boolean(provisional && provisional.bookNum && provisional.chapter && now - (provisional.startedAt ?? now) <= 30.0);
    const provBook = provActive ? BOOK_BY_NUM.get(provisional.bookNum) : null;
    for (const kwV of kwVerses) {
      const vr =
        numOrRanges.find((x) => x.start === kwV.end && x.isRange) ||
        numOrRanges.find((x) => x.start === kwV.end && x.isList) ||
        numOrRanges.find((x) => x.start === kwV.end);
      if (!vr) continue;
      if (kwFromOfs.some((f) => f.start === vr.end)) continue;
      if (provBook && isValidBibleRef(bibleStore, provBook.num, provisional.chapter, vr.verse)) {
        const vEnd = vr.verseEnd && isValidBibleRef(bibleStore, provBook.num, provisional.chapter, vr.verseEnd) ? vr.verseEnd : undefined;
        hypotheses.push({
          template: 'context_verse',
          bookNum: provBook.num,
          book: provBook.name,
          chapter: provisional.chapter,
          verse: vr.verse,
          verseEnd: vEnd,
          verseList: vr.verseList || null,
          startIdx: kwV.start,
          endIdx: vr.end,
          numSpanKey: `${kwV.start}:${vr.end}`,
          t0: kwV.t0,
          t1: vr.t1,
          bookEvidence: 0,
          isLatentBook: false,
          isFunctionWordSpan: false,
          dualPassAgree: false,
          hasCue: false,
          fillerCount: 0,
          timeGapSec: 0,
          englishness: tokens[kwV.start]?.englishness ?? 1.0,
          isContextAnchor: true,
          fromProvisional: true,
        });
      } else if (!hypotheses.some((h) => h.startIdx <= kwV.start && h.endIdx >= vr.end)) {
        const vLabel = vr.verseEnd ? `${vr.verse}-${vr.verseEnd}` : String(vr.verse);
        addRejection({ ref: `?:${vLabel}`, span: spanText(kwV.start, vr.end), template: 'context_verse', rejectedBy: 'no_book_anchor', t1: vr.t1, endIdx: vr.end, score: 0 });
      }
    }
  }

  // =========================================================================
  // C. Post-positional (Malayalam / Manglish word-order) templates
  //    Number precedes its keyword: "<NUM> അധ്യായം", "<NUM> വാക്യം", "<NUM> മുതൽ <NUM> വരെ വാക്യം"
  //    Runs ONLY when post-positional keywords are present (zero impact on English path).
  // =========================================================================
  const postChKws = kwChapters.filter((k) => k.isPostpositional);
  const postVsKws = kwVerses.filter((k) => k.isPostpositional);
  if (postChKws.length > 0 || postVsKws.length > 0) {
    // Helper: find NUM immediately preceding a post-positional KW_CHAPTER (exact adjacent preferred, else 1-token gap)
    const postChPairs = [];
    for (const kwC of postChKws) {
      const chNum =
        nums.find((x) => x.end === kwC.start) ||
        nums.find((x) => x.end === kwC.start - 1);
      if (chNum) postChPairs.push({ chNum, kwC, start: chNum.start, end: kwC.end, t0: chNum.t0, t1: kwC.t1, chapter: chNum.value });
    }
    // Helper: find NUM or NUM_RANGE immediately preceding a post-positional KW_VERSE (exact adjacent preferred, else 1-token gap)
    const postVsPairs = [];
    for (const kwV of postVsKws) {
      let vr =
        numOrRanges.find((x) => x.end === kwV.start && x.isRange) ||
        numOrRanges.find((x) => x.end === kwV.start) ||
        numOrRanges.find((x) => x.end === kwV.start - 1 && x.isRange) ||
        numOrRanges.find((x) => x.end === kwV.start - 1);
      // "അധ്യായം അതിന്റെ രണ്ട് മൂന്ന് വാക്യങ്ങൾ": two consecutive bare numbers after the chapter pointer are verses 2-3
      if (vr && !vr.isRange && !vr.isList && vr.end === kwV.start) {
        const prev = nums.find((x) => x.end === vr.start && x.value + 1 === vr.verse && !x.isOrd);
        if (prev && (tokens[prev.start - 1]?.text === 'അതിന്റെ' || kwChapters.some((k) => k.isPostpositional && k.end === prev.start))) {
          vr = { ...vr, start: prev.start, verse: prev.value, verseEnd: vr.verse, isRange: true };
        }
      }
      if (vr) postVsPairs.push({ vr, kwV, start: vr.start, end: kwV.end, t0: vr.t0, t1: kwV.t1, verse: vr.verse, verseEnd: vr.verseEnd });
    }

    // Verse(s) said right after "<ordinal> അധ്യായം" with no verse keyword: a range/list ("2 മുതൽ 3", "രണ്ടും മൂന്നും")
    // or up to two bare numbers ("ഒന്നാം അധ്യായം രണ്ട് മൂന്ന്" = chapter 1, verses 2 and 3).
    const bareVersesAfter = (endIdx) => {
      const rl = numOrRanges.find((x) => x.start === endIdx && (x.isRange || x.isList));
      if (rl) return { verse: rl.verse, verseEnd: rl.verseEnd, verseList: rl.verseList || null, end: rl.end, t1: rl.t1 };
      const a = nums.find((x) => x.start === endIdx);
      if (!a || kwChapters.some((k) => (!k.isPostpositional && k.end === a.start) || (k.isPostpositional && k.start === a.end))) return null;
      // "ഇരുപത്തെട്ട് മുതൽ ..." is the start of a range whose end may come in the next utterance
      if (['മുതൽ', 'വരെ', 'muthal', 'vare', 'to', 'through'].includes(tokens[a.end]?.text)) return null;
      const b2 = nums.find((x) => x.start === a.end && x.value > a.value);
      if (b2 && !kwChapters.some((k) => k.isPostpositional && k.start === b2.end)) {
        return { verse: a.value, verseEnd: undefined, verseList: [a.value, b2.value], end: b2.end, t1: b2.t1 };
      }
      return { verse: a.value, verseEnd: undefined, verseList: null, end: a.end, t1: a.t1 };
    };

    // C1. BOOK + <NUM> KW_CHAPTER + <NUM|RANGE> KW_VERSE (or BOOK + <NUM> KW_CHAPTER -> CHAPTER_REF)
    for (const bTag of books) {
      const b = bTag.book;
      if (!b) continue;
      for (const chP of postChPairs) {
        if (chP.start < bTag.end) continue;
        const gap1 = chP.start - bTag.end;
        if (gap1 > 3) continue;
        if (!isValidBibleChapter(bibleStore, b.num, chP.chapter)) continue;

        let matchedFull = false;
        const ordBv = chP.chNum.isOrd ? bareVersesAfter(chP.end) : null; if (process.env.DBG) console.error("DBG ordBv", chP.chNum.isOrd, JSON.stringify(ordBv));
        const ordBvAfterTok = ordBv ? (tokens[ordBv.end]?.text || '') : '';
        if (ordBv && !isMlUnitWord(ordBvAfterTok) && isValidBibleRef(bibleStore, b.num, chP.chapter, ordBv.verse)) {
          const vsKw = postVsKws.find((k) => k.start === ordBv.end);
          const endIdx = vsKw ? vsKw.end : ordBv.end;
          const vEnd = ordBv.verseEnd && isValidBibleRef(bibleStore, b.num, chP.chapter, ordBv.verseEnd) ? ordBv.verseEnd : undefined;
          matchedFull = true;
          const mlCueStr = getMlCueStrength(tokens, bTag.start, endIdx);
          hypotheses.push({
            template: 'book_ch_vs',
            bookNum: b.num,
            book: b.name,
            chapter: chP.chapter,
            verse: ordBv.verse,
            verseEnd: vEnd,
            verseList: ordBv.verseList,
            startIdx: bTag.start,
            endIdx,
            numSpanKey: `${chP.start}:${endIdx}`,
            t0: bTag.t0,
            t1: ordBv.t1,
            bookEvidence: bTag.score,
            isLatentBook: Boolean(bTag.isLatent),
            isFunctionWordSpan: Boolean(bTag.isFunctionWordSpan),
            dualPassAgree: Boolean(bTag.dualPassAgree),
            hasCue: mlCueStr >= 2,
            fillerCount: gap1,
            timeGapSec: Math.max(0, ordBv.t1 - bTag.t1),
            englishness: 1.0,
            isContextAnchor: false,
          });
        }
        for (const vsP of matchedFull ? [] : postVsPairs) {
          if (vsP.start < chP.end) continue;
          const gap2 = vsP.start - chP.end;
          if (gap2 > 3) continue;
          if (!isValidBibleRef(bibleStore, b.num, chP.chapter, vsP.verse)) continue;
          const vEnd = vsP.verseEnd && isValidBibleRef(bibleStore, b.num, chP.chapter, vsP.verseEnd) ? vsP.verseEnd : undefined;
          matchedFull = true;
          const mlCueStr = getMlCueStrength(tokens, bTag.start, vsP.end);
          hypotheses.push({
            template: 'book_ch_vs',
            bookNum: b.num,
            book: b.name,
            chapter: chP.chapter,
            verse: vsP.verse,
            verseEnd: vEnd,
            startIdx: bTag.start,
            endIdx: vsP.end,
            numSpanKey: `${chP.start}:${vsP.end}`,
            t0: bTag.t0,
            t1: vsP.t1,
            bookEvidence: bTag.score,
            isLatentBook: Boolean(bTag.isLatent),
            isFunctionWordSpan: Boolean(bTag.isFunctionWordSpan),
            dualPassAgree: Boolean(bTag.dualPassAgree),
            hasCue: mlCueStr >= 2,
            fillerCount: gap1 + gap2,
            timeGapSec: Math.max(0, vsP.t0 - bTag.t1),
            englishness: 1.0,
            isContextAnchor: false,
          });
        }

        if (!matchedFull) {
          // Also allow BOOK + <NUM> KW_CHAPTER(post) + <NUM_RANGE> without trailing വാക്യം (e.g. "28 മുതൽ 30 വരെ")
          for (const nr of numRanges) {
            if (nr.start < chP.end || nr.start - chP.end > 2) continue;
            if (!isValidBibleRef(bibleStore, b.num, chP.chapter, nr.n1)) continue;
            const vEnd = isValidBibleRef(bibleStore, b.num, chP.chapter, nr.n2) ? nr.n2 : undefined;
            matchedFull = true;
            const mlCueStr = getMlCueStrength(tokens, bTag.start, nr.end);
            hypotheses.push({
              template: 'book_ch_vs',
              bookNum: b.num,
              book: b.name,
              chapter: chP.chapter,
              verse: nr.n1,
              verseEnd: vEnd,
              startIdx: bTag.start,
              endIdx: nr.end,
              numSpanKey: `${chP.start}:${nr.end}`,
              t0: bTag.t0,
              t1: nr.t1,
              bookEvidence: bTag.score,
              isLatentBook: Boolean(bTag.isLatent),
              isFunctionWordSpan: Boolean(bTag.isFunctionWordSpan),
              dualPassAgree: Boolean(bTag.dualPassAgree),
              hasCue: mlCueStr >= 2,
              fillerCount: gap1 + (nr.start - chP.end),
              timeGapSec: Math.max(0, nr.t0 - bTag.t1),
              englishness: 1.0,
              isContextAnchor: false,
            });
          }
        }

        if (!matchedFull) {
          // "<NUM> അധ്യായം അതിന്റെ <verse | verse list | range>" with no verse keyword ("its 1 and 5")
          for (const vr of numOrRanges) {
            if (vr.start - 1 !== chP.end || tokens[vr.start - 1]?.text !== 'അതിന്റെ') continue;
            if (!isValidBibleRef(bibleStore, b.num, chP.chapter, vr.verse)) continue;
            const vEnd = vr.verseEnd && isValidBibleRef(bibleStore, b.num, chP.chapter, vr.verseEnd) ? vr.verseEnd : undefined;
            matchedFull = true;
            const mlCueStr = getMlCueStrength(tokens, bTag.start, vr.end);
            hypotheses.push({
              template: 'book_ch_vs',
              bookNum: b.num,
              book: b.name,
              chapter: chP.chapter,
              verse: vr.verse,
              verseEnd: vEnd,
              verseList: vr.verseList || null,
              startIdx: bTag.start,
              endIdx: vr.end,
              numSpanKey: `${chP.start}:${vr.end}`,
              t0: bTag.t0,
              t1: vr.t1,
              bookEvidence: bTag.score,
              isLatentBook: Boolean(bTag.isLatent),
              isFunctionWordSpan: Boolean(bTag.isFunctionWordSpan),
              dualPassAgree: Boolean(bTag.dualPassAgree),
              hasCue: mlCueStr >= 2,
              fillerCount: gap1 + 1,
              timeGapSec: Math.max(0, vr.t0 - bTag.t1),
              englishness: 1.0,
              isContextAnchor: false,
            });
          }
        }

        if (!matchedFull) {
          const mlCueStr = getMlCueStrength(tokens, bTag.start, chP.end);
          contextEvents.push({
            kind: 'CHAPTER_REF',
            type: 'CHAPTER_REF',
            bookNum: b.num,
            book: b.name,
            chapter: chP.chapter,
            startIdx: bTag.start,
            endIdx: chP.end,
            t0: bTag.t0,
            t1: chP.t1,
            cueStrength: mlCueStr >= 2 ? 2 : 1,
            hasCue: mlCueStr >= 2,
            isLatentBook: Boolean(bTag.isLatent),
            englishness: 1.0,
          });
        }
      }

      // C1d. Reversed order: BOOK + <verses> വാക്യം from|നിന്ന് <chapter> അധ്യായം ("Luke രണ്ടും മൂന്നും വാക്യങ്ങൾ from അഞ്ചാം അധ്യായം").
      // Needs an explicit bridge word so two separate statements are never fused.
      for (const vsP of postVsPairs) {
        if (vsP.start < bTag.end || vsP.start - bTag.end > 2) continue;
        for (const chP of postChPairs) {
          if (chP.start < vsP.end || chP.start - vsP.end > 2) continue;
          const bridge = tokens.slice(vsP.end, chP.start);
          if (bridge.length === 0 || !bridge.every((t) => ['from', 'of', 'നിന്ന്'].includes(t.text))) continue;
          if (!isValidBibleChapter(bibleStore, b.num, chP.chapter) || !isValidBibleRef(bibleStore, b.num, chP.chapter, vsP.verse)) continue;
          const list = vsP.vr.verseList;
          const lastV = list ? list[list.length - 1] : vsP.verseEnd;
          const vEnd = lastV && lastV > vsP.verse && isValidBibleRef(bibleStore, b.num, chP.chapter, lastV) ? lastV : undefined;
          hypotheses.push({
            template: 'book_ch_vs',
            bookNum: b.num,
            book: b.name,
            chapter: chP.chapter,
            verse: vsP.verse,
            verseEnd: vEnd,
            startIdx: bTag.start,
            endIdx: chP.end,
            numSpanKey: `${vsP.start}:${chP.end}`,
            t0: bTag.t0,
            t1: chP.t1,
            bookEvidence: bTag.score,
            isLatentBook: Boolean(bTag.isLatent),
            isFunctionWordSpan: Boolean(bTag.isFunctionWordSpan),
            dualPassAgree: Boolean(bTag.dualPassAgree),
            hasCue: getMlCueStrength(tokens, bTag.start, chP.end) >= 2,
            fillerCount: vsP.start - bTag.end + bridge.length,
            timeGapSec: Math.max(0, chP.t0 - bTag.t1),
            englishness: 1.0,
            isContextAnchor: false,
          });
        }
      }

      // C2. Pre-book chapter (e.g. "23 സങ്കീർത്തനം 1 വാക്യം" / "ഇരുപത്തിമൂന്നാം സങ്കീർത്തനം ഒന്നാം വാക്യം")
      const preCh = nums.find((x) => x.end === bTag.start && (x.isOrd || x.value >= 4 || b.num === 19));
      if (preCh && isValidBibleChapter(bibleStore, b.num, preCh.value)) {
        for (const vsP of postVsPairs) {
          if (vsP.start < bTag.end || vsP.start - bTag.end > 3) continue;
          // A chapter stated after the book ("മത്തായി ഒന്നാം അധ്യായം | 2 വാക്യം") is that book's chapter; the number
          // before the book belongs to an earlier reference and must not be reused as its chapter.
          if (postChPairs.some((c) => c.start >= bTag.end && c.end <= vsP.start)) continue;
          if (bTag.t0 - preCh.t1 > 1.5) continue;
          if (!isValidBibleRef(bibleStore, b.num, preCh.value, vsP.verse)) continue;
          const vEnd = vsP.verseEnd && isValidBibleRef(bibleStore, b.num, preCh.value, vsP.verseEnd) ? vsP.verseEnd : undefined;
          hypotheses.push({
            template: 'book_ch_vs',
            bookNum: b.num,
            book: b.name,
            chapter: preCh.value,
            verse: vsP.verse,
            verseEnd: vEnd,
            startIdx: preCh.start,
            endIdx: vsP.end,
            numSpanKey: `${preCh.start}:${vsP.end}`,
            t0: preCh.t0,
            t1: vsP.t1,
            bookEvidence: bTag.score,
            isLatentBook: false,
            isFunctionWordSpan: false,
            dualPassAgree: Boolean(bTag.dualPassAgree),
            hasCue: true,
            fillerCount: vsP.start - bTag.end,
            timeGapSec: Math.max(0, vsP.t0 - preCh.t1),
            englishness: 1.0,
            isContextAnchor: false,
          });
        }
      }

      // C3. BOOK + <NUM|RANGE> KW_VERSE for single-chapter books (e.g. "യൂദാ 14 വാക്യം")
      if (b.singleChapter) {
        for (const vsP of postVsPairs) {
          if (vsP.start < bTag.end || vsP.start - bTag.end > 3) continue;
          if (!isValidBibleRef(bibleStore, b.num, 1, vsP.verse)) continue;
          const vEnd = vsP.verseEnd && isValidBibleRef(bibleStore, b.num, 1, vsP.verseEnd) ? vsP.verseEnd : undefined;
          hypotheses.push({
            template: 'book_ch_vs',
            bookNum: b.num,
            book: b.name,
            chapter: 1,
            verse: vsP.verse,
            verseEnd: vEnd,
            startIdx: bTag.start,
            endIdx: vsP.end,
            numSpanKey: `${vsP.start}:${vsP.end}`,
            t0: bTag.t0,
            t1: vsP.t1,
            bookEvidence: bTag.score,
            isLatentBook: false,
            isFunctionWordSpan: false,
            dualPassAgree: Boolean(bTag.dualPassAgree),
            hasCue: true,
            fillerCount: vsP.start - bTag.end,
            timeGapSec: Math.max(0, vsP.t0 - bTag.t1),
            englishness: 1.0,
            isContextAnchor: false,
          });
        }
      }
    }

    // C3b. Malayalam: a fresh, explicit new book + chapter ("യോഹന്നാൻ മൂന്നാം അധ്യായം") followed within seconds by a bare verse
    // ("പതിനാറാം വാക്യം") means that new chapter, not the older anchor. Malayalam cards are never auto-presented, so
    // following the speaker immediately is safe, and the anchor then switches to the new book.
    const mlProv =
      provisional && provisional.bookNum && provisional.chapter && provisional.bookNum !== contextState?.bookNum &&
      Number.isFinite(now) && now - (provisional.startedAt ?? now) <= 12
        ? provisional
        : null;
    const mlProvBook = mlProv ? BOOK_BY_NUM.get(mlProv.bookNum) : null;
    if (mlProvBook) {
      for (const vsP of postVsPairs) {
        if (hypotheses.some((h) => h.startIdx <= vsP.start && h.endIdx >= vsP.end)) continue;
        // the verse must come from a later utterance than the one that named the book and chapter
        if (vsP.t0 - (mlProv.startedAt ?? 0) < 0.5) continue;
        if (!isValidBibleRef(bibleStore, mlProvBook.num, mlProv.chapter, vsP.verse)) continue;
        const vEnd = vsP.verseEnd && isValidBibleRef(bibleStore, mlProvBook.num, mlProv.chapter, vsP.verseEnd) ? vsP.verseEnd : undefined;
        hypotheses.push({
          template: 'context_verse',
          bookNum: mlProvBook.num,
          book: mlProvBook.name,
          chapter: mlProv.chapter,
          verse: vsP.verse,
          verseEnd: vEnd,
          startIdx: vsP.start,
          endIdx: vsP.end,
          numSpanKey: `${vsP.start}:${vsP.end}`,
          t0: vsP.t0,
          t1: vsP.t1,
          bookEvidence: 0,
          isLatentBook: false,
          isFunctionWordSpan: false,
          dualPassAgree: false,
          hasCue: false,
          fillerCount: 0,
          timeGapSec: 0,
          englishness: 1.0,
          isContextAnchor: true,
          fromProvisional: true,
        });
      }
    }

    // C4. Context-dependent post-positional templates when an anchor book is active
    if (contextState && contextState.bookNum) {
      const cb = BOOK_BY_NUM.get(contextState.bookNum);
      if (cb) {
        // <NUM> KW_CHAPTER + <NUM|RANGE> KW_VERSE (or bare <NUM> KW_CHAPTER -> CHAPTER_REF)
        for (const chP of postChPairs) {
          if (hypotheses.some((h) => !h.isContextAnchor && h.startIdx <= chP.start && h.endIdx >= chP.end)) continue;
          if (!isValidBibleChapter(bibleStore, cb.num, chP.chapter)) continue;
          let matchedFull = false;
          const ordBv = chP.chNum.isOrd ? bareVersesAfter(chP.end) : null; if (process.env.DBG) console.error("DBG ordBv", chP.chNum.isOrd, JSON.stringify(ordBv));
          const ordBvAfterTok = ordBv ? (tokens[ordBv.end]?.text || '') : '';
          if (ordBv && !isMlUnitWord(ordBvAfterTok) && isValidBibleRef(bibleStore, cb.num, chP.chapter, ordBv.verse)) {
            const vsKw = postVsKws.find((k) => k.start === ordBv.end);
            const endIdx = vsKw ? vsKw.end : ordBv.end;
            const vEnd = ordBv.verseEnd && isValidBibleRef(bibleStore, cb.num, chP.chapter, ordBv.verseEnd) ? ordBv.verseEnd : undefined;
            matchedFull = true;
            hypotheses.push({
              template: 'context_ch_vs',
              bookNum: cb.num,
              book: cb.name,
              chapter: chP.chapter,
              verse: ordBv.verse,
              verseEnd: vEnd,
              verseList: ordBv.verseList,
              startIdx: chP.start,
              endIdx,
              numSpanKey: `${chP.start}:${endIdx}`,
              t0: chP.t0,
              t1: ordBv.t1,
              bookEvidence: 0,
              isLatentBook: false,
              isFunctionWordSpan: false,
              dualPassAgree: false,
              hasCue: true,
              fillerCount: 0,
              timeGapSec: 0,
              englishness: 1.0,
              isContextAnchor: true,
            });
          }
          for (const vsP of matchedFull ? [] : postVsPairs) {
            if (vsP.start < chP.end || vsP.start - chP.end > 3) continue;
            if (!isValidBibleRef(bibleStore, cb.num, chP.chapter, vsP.verse)) continue;
            const vEnd = vsP.verseEnd && isValidBibleRef(bibleStore, cb.num, chP.chapter, vsP.verseEnd) ? vsP.verseEnd : undefined;
            matchedFull = true;
            hypotheses.push({
              template: 'context_ch_vs',
              bookNum: cb.num,
              book: cb.name,
              chapter: chP.chapter,
              verse: vsP.verse,
              verseEnd: vEnd,
              startIdx: chP.start,
              endIdx: vsP.end,
              numSpanKey: `${chP.start}:${vsP.end}`,
              t0: chP.t0,
              t1: vsP.t1,
              bookEvidence: 0,
              isLatentBook: false,
              isFunctionWordSpan: false,
              dualPassAgree: false,
              hasCue: true,
              fillerCount: vsP.start - chP.end,
              timeGapSec: 0,
              englishness: 1.0,
              isContextAnchor: true,
            });
          }
          if (!matchedFull && !contextEvents.some((e) => e.type === 'CHAPTER_REF' && e.startIdx <= chP.start && e.endIdx >= chP.end)) {
            contextEvents.push({
              type: 'CHAPTER_REF',
              bookNum: cb.num,
              book: cb.name,
              chapter: chP.chapter,
              startIdx: chP.start,
              endIdx: chP.end,
              t0: chP.t0,
              t1: chP.t1,
              cueStrength: 0.9,
              hasCue: true,
              isLatentBook: false,
              englishness: 1.0,
            });
          }
        }

        // Bare <NUM|RANGE> KW_VERSE against active chapter
        const targetCh = contextState.chapter || (cb.singleChapter ? 1 : null);
        if (targetCh) {
          for (const vsP of postVsPairs) {
            if (hypotheses.some((h) => h.startIdx <= vsP.start && h.endIdx >= vsP.end)) continue;
            if (!isValidBibleRef(bibleStore, cb.num, targetCh, vsP.verse)) continue;
            const vEnd = vsP.verseEnd && isValidBibleRef(bibleStore, cb.num, targetCh, vsP.verseEnd) ? vsP.verseEnd : undefined;
            hypotheses.push({
              template: 'context_verse',
              bookNum: cb.num,
              book: cb.name,
              chapter: targetCh,
              verse: vsP.verse,
              verseEnd: vEnd,
              startIdx: vsP.start,
              endIdx: vsP.end,
              numSpanKey: `${vsP.start}:${vsP.end}`,
              t0: vsP.t0,
              t1: vsP.t1,
              bookEvidence: 0,
              isLatentBook: false,
              isFunctionWordSpan: false,
              dualPassAgree: false,
              hasCue: false,
              fillerCount: 0,
              timeGapSec: 0,
              englishness: 1.0,
              isContextAnchor: true,
            });
          }
        }
      }
    }

  // C4b. Right-to-left Malayalam order ("ഏഴാം അധ്യായം ഒന്ന് മുതൽ മൂന്ന് വരെ അപ്പൊസ്തലപ്രവൃത്തികൾ")
  // Same-utterance: bind explicit chapter+verse before a trailing BOOK tag;
  // Cross-utterance: buffer explicit-marker {chapter, verse} as PENDING_CH_VS for up to 6s in ContextEngine.
  const rtlRangePairs = numRanges
    .filter((nr) => tokens.slice(nr.start, nr.end).some((t) => ['തൊട്ട്', 'മുതൽ', 'വരെ'].includes(t.text)))
    .map((nr) => ({ start: nr.start, end: nr.end, t0: nr.t0, t1: nr.t1, verse: nr.n1, verseEnd: nr.n2 }));
  const rtlVsCandidates = postVsPairs.length > 0 ? postVsPairs : rtlRangePairs;
  if (postChPairs.length > 0 && rtlVsCandidates.length > 0) {
    for (const chP of postChPairs) {
      const vsP = rtlVsCandidates.find((v) => v.start >= chP.end && v.start - chP.end <= 4);
      if (!vsP) continue;
      if (hypotheses.some((h) => h.startIdx <= chP.start && h.endIdx >= vsP.end)) continue;
      const trailBook = books.find(
        (b) => !b.isLatent && !b.requiresSlot && !b.isConfusion && b.start >= vsP.end && b.t0 - vsP.t1 <= 4.0
      );
      if (trailBook && isValidBibleRef(bibleStore, trailBook.book.num, chP.chapter, vsP.verse)) {
        const vEnd = vsP.verseEnd && isValidBibleRef(bibleStore, trailBook.book.num, chP.chapter, vsP.verseEnd) ? vsP.verseEnd : undefined;
        hypotheses.push({
          template: 'book_ch_vs',
          bookNum: trailBook.book.num,
          book: trailBook.book.name,
          chapter: chP.chapter,
          verse: vsP.verse,
          verseEnd: vEnd,
          startIdx: chP.start,
          endIdx: trailBook.end,
          numSpanKey: `${chP.start}:${vsP.end}`,
          t0: chP.t0,
          t1: trailBook.t1,
          bookEvidence: trailBook.score,
          isLatentBook: false,
          isFunctionWordSpan: Boolean(trailBook.isFunctionWordSpan),
          dualPassAgree: Boolean(trailBook.dualPassAgree),
          hasCue: true,
          fillerCount: Math.max(0, trailBook.start - vsP.end),
          timeGapSec: 0,
          englishness: trailBook.englishness ?? 1.0,
          isFuzzyMl: Boolean(trailBook.isFuzzyMl),
          isContextAnchor: false,
        });
      } else if (!contextState || !contextState.bookNum) {
        contextEvents.push({
          kind: 'PENDING_CH_VS',
          chapter: chP.chapter,
          verse: vsP.verse,
          verseEnd: vsP.verseEnd,
          t0: chP.t0,
          t1: vsP.t1,
          hasExplicitMarker: true,
        });
      }
    }
  }
  }

  // C2c. Active book + "<chapter> <n1> തൊട്ട്/മുതൽ <n2> വരെ" with no chapter or verse keyword
  // ("ഇരുപത്തഞ്ച് നാല് തൊട്ട് ആറ് വരെ" = chapter 25, verses 4-6).
  if (contextState && contextState.bookNum) {
    const cb2 = BOOK_BY_NUM.get(contextState.bookNum);
    for (const nr of numRanges) {
      if (!cb2 || !tokens.slice(nr.start, nr.end).some((t) => ['തൊട്ട്', 'മുതൽ', 'വരെ'].includes(t.text))) continue;
      const chNum = nums.find((x) => x.end === nr.start && !x.isOrd);
      if (!chNum || !isFreeChapterNum(chNum) || !isValidBibleChapter(bibleStore, cb2.num, chNum.value)) continue;
      if (!isValidBibleRef(bibleStore, cb2.num, chNum.value, nr.n1)) continue;
      if (hypotheses.some((h) => h.startIdx <= chNum.start && h.endIdx >= nr.end)) continue;
      const vEnd = isValidBibleRef(bibleStore, cb2.num, chNum.value, nr.n2) ? nr.n2 : undefined;
      hypotheses.push({
        template: 'context_ch_vs',
        bookNum: cb2.num,
        book: cb2.name,
        chapter: chNum.value,
        verse: nr.n1,
        verseEnd: vEnd,
        startIdx: chNum.start,
        endIdx: nr.end,
        numSpanKey: `${chNum.start}:${nr.end}`,
        t0: chNum.t0,
        t1: nr.t1,
        bookEvidence: 0,
        isLatentBook: false,
        isFunctionWordSpan: false,
        dualPassAgree: false,
        hasCue: true,
        fillerCount: 0,
        timeGapSec: 0,
        englishness: 1.0,
        isContextAnchor: true,
      });
    }
  }

  // C2b. "<ordinal chapter> BOOK-ന്റെ <verse>" with no verse keyword ("പത്തൊമ്പതാം സങ്കീർത്തനത്തിന്റെ നാല്" = Psalm 19:4).
  // Only with an ordinal chapter and a possessive book word, so a stray number after a book is not read as a verse.
  for (const bTag of books) {
    const b = bTag.book;
    if (!b || bTag.isLatent) continue;
    const preCh = nums.find((x) => x.end === bTag.start && x.isOrd);
    if (!preCh || !isValidBibleChapter(bibleStore, b.num, preCh.value)) continue;
    const bookRaw = String(tokens[bTag.end - 1]?.raw || tokens[bTag.end - 1]?.text || '');
    if (!/(ന്റെ|ൻ്റെ|ൻറെ|ിറെ)$/.test(bookRaw)) continue;
    for (const vr of numOrRanges) {
      if (vr.start !== bTag.end || vr.isOrd) continue;
      if (kwVerses.some((k) => k.start === vr.end)) continue; // a verse keyword follows: handled by C2
      if (!isValidBibleRef(bibleStore, b.num, preCh.value, vr.verse)) continue;
      if (hypotheses.some((h) => !h.isContextAnchor && h.startIdx <= preCh.start && h.endIdx >= vr.end)) continue;
      const vEnd = vr.verseEnd && isValidBibleRef(bibleStore, b.num, preCh.value, vr.verseEnd) ? vr.verseEnd : undefined;
      hypotheses.push({
        template: 'book_ch_vs',
        bookNum: b.num,
        book: b.name,
        chapter: preCh.value,
        verse: vr.verse,
        verseEnd: vEnd,
        startIdx: preCh.start,
        endIdx: vr.end,
        numSpanKey: `${preCh.start}:${vr.end}`,
        t0: preCh.t0,
        t1: vr.t1,
        bookEvidence: bTag.score,
        isLatentBook: false,
        isFunctionWordSpan: false,
        dualPassAgree: Boolean(bTag.dualPassAgree),
        hasCue: true,
        fillerCount: 0,
        timeGapSec: Math.max(0, vr.t0 - preCh.t1),
        englishness: 1.0,
        isContextAnchor: false,
      });
    }
  }

  // C5. Spoken Malayalam possessive CH-ന്റെ VS shorthand (e.g. "രണ്ടിന്റെ പന്ത്രണ്ട്" -> 2:12, "ഒന്നിന്റെ അഞ്ചാമത്തെ വാക്യം" -> 1:5)
  const possNums = nums.filter((x) => x.isPossessive);
  if (possNums.length > 0) {
    for (const chN of possNums) {
      for (const vr of numOrRanges) {
        if (vr.start < chN.end || vr.start - chN.end > 1) continue;
        const afterTok = tokens[vr.end]?.text || '';
        if (isMlUnitWord(afterTok)) continue;

        // Check explicit preceding book (within 3 tokens) OR active book context with scripture cue
        const explicitBook = books
          .filter((b) => !b.isLatent && !b.requiresSlot && b.end <= chN.start && chN.start - b.end <= 3)
          .sort((a, b) => b.end - b.start - (a.end - a.start))[0]; // "ഒന്നാം യോഹന്നാൻ" (1 John) beats the bare "യോഹന്നാൻ"
        const hasVerseCueAfter =
          vr.isOrd ||
          kwVerses.some((k) => k.start >= vr.end && k.start <= vr.end + 2) ||
          tokens.slice(vr.end, vr.end + 2).some((t) => t.text === 'മുതൽ' || t.text === 'വരെ');

        if (explicitBook && isValidBibleRef(bibleStore, explicitBook.book.num, chN.value, vr.verse)) {
          if (hypotheses.some((h) => h.startIdx <= explicitBook.start && h.endIdx >= vr.end)) continue;
          const vEnd = vr.verseEnd && isValidBibleRef(bibleStore, explicitBook.book.num, chN.value, vr.verseEnd) ? vr.verseEnd : undefined;
          const mlCueStr = getMlCueStrength(tokens, explicitBook.start, vr.end);
          hypotheses.push({
            template: 'explicit_book_ch_vs',
            bookNum: explicitBook.book.num,
            book: explicitBook.book.name,
            chapter: chN.value,
            verse: vr.verse,
            verseEnd: vEnd,
            startIdx: explicitBook.start,
            endIdx: vr.end,
            numSpanKey: `${chN.start}:${vr.end}`,
            t0: explicitBook.t0,
            t1: vr.t1,
            bookEvidence: explicitBook.score,
            isLatentBook: false,
            isFunctionWordSpan: false,
            dualPassAgree: Boolean(explicitBook.dualPassAgree),
            hasCue: mlCueStr >= 2,
            fillerCount: chN.start - explicitBook.end,
            timeGapSec: Math.max(0, vr.t0 - explicitBook.t1),
            englishness: explicitBook.englishness ?? 1.0,
            isContextAnchor: false,
          });
        } else if (!explicitBook && hasVerseCueAfter && contextState && contextState.bookNum) {
          const cb = BOOK_BY_NUM.get(contextState.bookNum);
          if (cb && isValidBibleRef(bibleStore, cb.num, chN.value, vr.verse)) {
            if (hypotheses.some((h) => h.startIdx <= chN.start && h.endIdx >= vr.end)) continue;
            const vEnd = vr.verseEnd && isValidBibleRef(bibleStore, cb.num, chN.value, vr.verseEnd) ? vr.verseEnd : undefined;
            hypotheses.push({
              template: 'context_ch_vs',
              bookNum: cb.num,
              book: cb.name,
              chapter: chN.value,
              verse: vr.verse,
              verseEnd: vEnd,
              startIdx: chN.start,
              endIdx: vr.end,
              numSpanKey: `${chN.start}:${vr.end}`,
              t0: chN.t0,
              t1: vr.t1,
              bookEvidence: 0,
              isLatentBook: false,
              isFunctionWordSpan: false,
              dualPassAgree: false,
              hasCue: true,
              fillerCount: vr.start - chN.end,
              timeGapSec: 0,
              englishness: 1.0,
              isContextAnchor: true,
            });
          }
        }
      }
    }
  }

  // C6. Clear active book on an unknown Malayalam book mention ("... പുസ്തകം / ലേഖനം" where no Bible book was identified)
  //     Prevents a later bare "verse N" from attaching to a stale previous book (zero wrong-book cards invariant).
  const ML_UNKNOWN_BOOK_NOUNS = new Set([
    'പുസ്തകം', 'പുസ്തകത്തിൽ', 'പുസ്തകത്തിന്', 'പുസ്തകത്തിനു', 'പുസ്തകത്തിന്റെ', 'പുസ്തകത്തിലെ',
    'ലേഖനം', 'ലേഖനത്തിൽ', 'ലേഖനത്തിന്', 'ലേഖനത്തിന്റെ',
  ]);
  for (let i = 0; i < tokens.length; i++) {
    if (!ML_UNKNOWN_BOOK_NOUNS.has(tokens[i].text)) continue;
    const hasKnownBookBefore = books.some(
      (b) => !b.isLatent && !b.requiresSlot && b.end >= Math.max(0, i - 2) && b.end <= i + 1 && (tokens[i].t0 - b.t1) <= 1.5
    );
    if (!hasKnownBookBefore) {
      contextEvents.push({
        kind: 'CLEAR_CONTEXT',
        t1: tokens[i].t1,
        cueStrength: 2,
      });
    }
  }

  // Local-span englishness exemption check (reduces lowEngPenalty for clean explicit English refs
  // surrounded by non-English speech ONLY when supported by an English cue or >= 2 non-reference English tokens within +/-3 tokens).
  for (const h of hypotheses) {
    if (
      !EXPLICIT_REDUCED_ENG_TEMPLATES.has(h.template) ||
      h.isContextAnchor ||
      h.isLatentBook ||
      h.isFunctionWordSpan
    ) {
      continue;
    }
    const cleanBookTag = books.some(
      (b) =>
        b.book.num === h.bookNum &&
        b.start >= h.startIdx &&
        b.end <= h.endIdx &&
        !b.isLatent &&
        !b.isConfusion &&
        !b.requiresSlot &&
        !b.isFunctionWordSpan
    );
    if (!cleanBookTag) continue;
    let supported = Boolean(h.hasCue);
    if (!supported) {
      let enNeighbors = 0;
      const leftLo = Math.max(0, h.startIdx - 3);
      for (let k = leftLo; k < h.startIdx; k++) {
        if (isNonRefEnglishWord(tokens[k]?.text)) enNeighbors++;
      }
      const rightHi = Math.min(tokens.length, h.endIdx + 3);
      for (let k = h.endIdx; k < rightHi; k++) {
        if (isNonRefEnglishWord(tokens[k]?.text)) enNeighbors++;
      }
      if (enNeighbors >= 2) supported = true;
    }
    if (supported) {
      h.hasLocalEnglishSupport = true;
    }
  }

  // An uncued reference that leans on a stale anchor ("Verse one." a minute after the last ref) is scored down
  // so it becomes an operator card instead of Auto-Presenting against the wrong chapter.
  // The same applies when the latest emitted card was an uncued full reference to a *different* book than the anchor
  // ("Matthew 28:19." | "John 14:6." | "Verse 7."): the bare verse could belong to either, so it is never Auto-Presented.
  const anchorStamp = contextState && contextState.lastUpdatedAt;
  const ambiguityWindowSec = weights.ambiguousAnchorWindowSec ?? 15;
  for (const h of hypotheses) {
    if (h.hasCue) continue;
    if (h.template !== 'context_verse' && h.template !== 'context_ch_vs' && h.template !== 'context_inverted') continue;
    if (anchorStamp !== null && anchorStamp !== undefined && Number.isFinite(now)) {
      h.anchorAgeSec = Math.max(0, now - anchorStamp);
    }
    if (lastEmit && lastEmit.bookNum !== h.bookNum && Number.isFinite(now) && now - lastEmit.tEmit <= ambiguityWindowSec) {
      h.anchorAmbiguous = true;
    }
  }

  return { hypotheses, contextEvents, rejections };
}

module.exports = { decodeLattice };
