'use strict';

/**
 * Layer 3: Weighted Template-with-Gaps Decoder over the span lattice.
 * Decodes all complete valid reference hypotheses across the rolling 12s window,
 * independent of utterance boundaries or clause order.
 */
const { BOOK_BY_NUM, isValidBibleRef, isValidBibleChapter } = require('./lexicon');

const BRIDGE_WORDS = new Set(['it', 'he', 'she', 'says', 'said', 'writes', 'wrote', 'tells', 'us', 'in', 'at', 'of', 'the']);

// General clock-time prepositions: "at/by/around/until/from 3:15" is a clock time unless directly preceded by a book
const CLOCK_TIME_PREPS = new Set(['at', 'by', 'around', 'until', 'from', 'before', 'after']);

// Article/preposition cues that signal a genuine book mention for unambiguous books ("the Psalms", "in Romans", "from Genesis")
const BOOK_MENTION_PREPS = new Set(['the', 'in', 'from', 'of']);

// Ordinary non-Bible counted nouns/units after a bare "<Book/confusion> <NUM>" (e.g. "Sam's 3 kids", "Sam's 119 dollars", "Mark 5 miles")
// Intentionally excludes "seconds"/"minutes" right after a valid <Book> <NUM> (Parakeet trailing mishear on "Psalms 119")
const NON_BIBLE_UNIT_NOUNS = new Set([
  'kids', 'children', 'child', 'sons', 'daughters', 'brothers', 'sisters', 'friends', 'people', 'guests', 'members', 'students',
  'dollars', 'dollar', 'bucks', 'cents', 'euros', 'pounds', 'rupees', 'percent',
  'years', 'year', 'months', 'month', 'weeks', 'week', 'days', 'day', 'hours', 'hour',
  'miles', 'mile', 'feet', 'foot', 'inches', 'meters', 'yards', 'kg', 'lbs',
  'boxes', 'box', 'chairs', 'tables', 'bags', 'bottles', 'cups', 'pots', 'cars', 'buses', 'phones', 'tickets', 'emails', 'messages',
  'points', 'laps', 'goals', 'times', 'items', 'pages', 'rooms', 'flights', 'gates', 'tracks', 'songs', 'grades', 'out',
]);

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
function decodeLattice(tokens, tags, { bibleStore, contextState, provisional, weights, now }) {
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
  const contextEvents = []; // Typed events: CHAPTER_REF | BOOK_MENTION (consumed by hysteresis)
  const rejections = []; // Permanent rejection trace for "Why not?" diagnostics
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
        let foundOrdVerse = false;
        for (const vr of numOrRanges) {
          if (vr.start < bTag.end) continue;
          const hasVsKw = kwVerses.some((k) => k.end === vr.start);
          if (!hasVsKw) continue;
          const vsStart = vr.start - 1;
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
      const hasChKw = kwChapters.some((k) => k.end === chNum.start);
      const chStart = hasChKw ? chNum.start - 1 : chNum.start;
      const gap1 = chStart - bTag.end;
      const dt1 = Math.max(0, chNum.t0 - bTag.t1);
      if (gap1 > maxGap || dt1 > maxLatentGapSec) continue;
      if (gap1 > 0 && !hasChKw) continue; // verbal bridges ("In Job it says in chapter 1") require "chapter"
      if (!isValidBibleChapter(bibleStore, b.num, chNum.value)) continue;

      let foundVerse = false;
      for (const vr of numOrRanges) {
        if (vr.start < chNum.end) continue;
        // A number immediately preceded by KW_CHAPTER (e.g. repeated "chapter 1 | chapter 1 verse 7") is a chapter, never a verse!
        if (kwChapters.some((k) => k.end === vr.start)) continue;
        const hasVsKw = kwVerses.some((k) => k.end === vr.start);
        const vsStart = hasVsKw ? vr.start - 1 : vr.start;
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
        foundVerse = true;
        matchedSlotForBook = true;
        hypotheses.push({
          template: 'explicit_book_ch_vs',
          bookNum: b.num,
          book: b.name,
          chapter: chNum.value,
          verse: vr.verse,
          verseEnd: vEnd,
          verseList: vr.verseList || null,
          startIdx: bTag.start,
          endIdx: vr.end,
          numSpanKey: `${chNum.start}:${vr.end}`,
          t0: bTag.t0,
          t1: vr.t1,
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
      const hasArticleOrPrep = Boolean(
        prevTokBeforeBook &&
        BOOK_MENTION_PREPS.has(prevTokBeforeBook) &&
        !isAmbiguousBook &&
        !bTag.isConfusion
      );
      const allowedBookOnly =
        (!bTag.isLatent && !bTag.requiresSlot && !bTag.isConfusion && (cueBefore || isStandaloneNum || hasArticleOrPrep)) ||
        (cueStrength >= 2 && cueAdjacent && !bTag.isFunctionWordSpan);
      if (allowedBookOnly) {
        contextEvents.push({
          kind: 'BOOK_MENTION',
          bookNum: b.num,
          book: b.name,
          chapter: b.singleChapter ? 1 : null,
          t1: bTag.t1,
          cueStrength: isStandaloneNum ? 2 : (hasArticleOrPrep ? Math.max(cueStrength, 1) : cueStrength),
          hasCue: cueBefore || hasArticleOrPrep,
          isStandaloneNumbered: isStandaloneNum,
        });
      } else {
        const reason = bTag.isLatent || bTag.requiresSlot || bTag.isConfusion ? 'latent_or_requires_slot_book_mention' : 'book_mention_no_cue';
        addRejection({ ref: `${b.name} (book)`, span: spanText(bTag.start, bTag.end), template: 'BOOK_MENTION', rejectedBy: reason, t1: bTag.t1, score: bTag.score });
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
        if (!chNum || !isValidBibleChapter(bibleStore, cb.num, chNum.value)) continue;
        let foundV = false;
        for (const vr of numOrRanges) {
          if (vr.start < chNum.end) continue;
          if (kwChapters.some((k) => k.end === vr.start)) continue;
          const hasVsKw = kwVerses.some((k) => k.end === vr.start);
          const vsStart = hasVsKw ? vr.start - 1 : vr.start;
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

      // B2b. Repeated chapter confirmation ("16 starting at verse 1") when provisional or active chapter matches
      const knownCh = (provisional && provisional.bookNum === cb.num && provisional.chapter) || contextState.chapter;
      if (knownCh) {
        for (const chNum of nums) {
          if (chNum.value !== knownCh) continue;
          for (const vr of numOrRanges) {
            if (vr.start <= chNum.end) continue;
            const hasVsKw = kwVerses.some((k) => k.end === vr.start);
            if (!hasVsKw) continue;
            const gap2 = (vr.start - 1) - chNum.end;
            if (gap2 > 3 || vr.t0 - chNum.t1 > 4.0) continue;
            if (!isValidBibleRef(bibleStore, cb.num, chNum.value, vr.verse)) continue;
            const vEnd = vr.verseEnd && isValidBibleRef(bibleStore, cb.num, chNum.value, vr.verseEnd) ? vr.verseEnd : undefined;
            hypotheses.push({
              template: 'context_ch_vs',
              bookNum: cb.num,
              book: cb.name,
              chapter: chNum.value,
              verse: vr.verse,
              verseEnd: vEnd,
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
              isContextAnchor: false, // promotes provisional Psalms 16 to anchor!
            });
          }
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
      // B6. Typed NAV events: "next verse" / "previous verse"
      if (contextState.chapter && contextState.verse) {
        for (const nv of tags.filter((t) => t.type === 'NEXT_VERSE')) {
          const nextV = contextState.verse + 1;
          if (isValidBibleRef(bibleStore, cb.num, contextState.chapter, nextV)) {
            hypotheses.push({
              kind: 'NAV',
              template: 'context_next_verse',
              bookNum: cb.num,
              book: cb.name,
              chapter: contextState.chapter,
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
        if (contextState.verse > 1) {
          for (const pv of tags.filter((t) => t.type === 'PREV_VERSE')) {
            const prevV = contextState.verse - 1;
            if (isValidBibleRef(bibleStore, cb.num, contextState.chapter, prevV)) {
              hypotheses.push({
                template: 'context_prev_verse',
                bookNum: cb.num,
                book: cb.name,
                chapter: contextState.chapter,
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
    // Helper: find NUM immediately preceding a post-positional KW_CHAPTER (0..1 token gap)
    const postChPairs = [];
    for (const kwC of postChKws) {
      const chNum = nums.find((x) => x.end <= kwC.start && kwC.start - x.end <= 1);
      if (chNum) postChPairs.push({ chNum, kwC, start: chNum.start, end: kwC.end, t0: chNum.t0, t1: kwC.t1, chapter: chNum.value });
    }
    // Helper: find NUM or NUM_RANGE immediately preceding a post-positional KW_VERSE (0..1 token gap)
    const postVsPairs = [];
    for (const kwV of postVsKws) {
      const vr =
        numOrRanges.find((x) => x.end <= kwV.start && kwV.start - x.end <= 1 && x.isRange) ||
        numOrRanges.find((x) => x.end <= kwV.start && kwV.start - x.end <= 1);
      if (vr) postVsPairs.push({ vr, kwV, start: vr.start, end: kwV.end, t0: vr.t0, t1: kwV.t1, verse: vr.verse, verseEnd: vr.verseEnd });
    }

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
        for (const vsP of postVsPairs) {
          if (vsP.start < chP.end) continue;
          const gap2 = vsP.start - chP.end;
          if (gap2 > 3) continue;
          if (!isValidBibleRef(bibleStore, b.num, chP.chapter, vsP.verse)) continue;
          const vEnd = vsP.verseEnd && isValidBibleRef(bibleStore, b.num, chP.chapter, vsP.verseEnd) ? vsP.verseEnd : undefined;
          matchedFull = true;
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
            hasCue: true,
            fillerCount: gap1 + gap2,
            timeGapSec: Math.max(0, vsP.t0 - bTag.t1),
            englishness: 1.0,
            isContextAnchor: false,
          });
        }

        if (!matchedFull) {
          contextEvents.push({
            type: 'CHAPTER_REF',
            bookNum: b.num,
            book: b.name,
            chapter: chP.chapter,
            startIdx: bTag.start,
            endIdx: chP.end,
            t0: bTag.t0,
            t1: chP.t1,
            cueStrength: 1.0,
            hasCue: true,
            isLatentBook: Boolean(bTag.isLatent),
            englishness: 1.0,
          });
        }
      }

      // C2. Pre-book chapter (e.g. "23 സങ്കീർത്തനം 1 വാക്യം" / "ഇരുപത്തിമൂന്നാം സങ്കീർത്തനം ഒന്നാം വാക്യം")
      const preCh = nums.find((x) => x.end === bTag.start && (x.isOrd || x.value >= 4 || b.num === 19));
      if (preCh && isValidBibleChapter(bibleStore, b.num, preCh.value)) {
        for (const vsP of postVsPairs) {
          if (vsP.start < bTag.end || vsP.start - bTag.end > 3) continue;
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

    // C4. Context-dependent post-positional templates when an anchor book is active
    if (contextState && contextState.bookNum) {
      const cb = BOOK_BY_NUM.get(contextState.bookNum);
      if (cb) {
        // <NUM> KW_CHAPTER + <NUM|RANGE> KW_VERSE (or bare <NUM> KW_CHAPTER -> CHAPTER_REF)
        for (const chP of postChPairs) {
          if (hypotheses.some((h) => h.startIdx <= chP.start && h.endIdx >= chP.end)) continue;
          if (!isValidBibleChapter(bibleStore, cb.num, chP.chapter)) continue;
          let matchedFull = false;
          for (const vsP of postVsPairs) {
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
  }

  return { hypotheses, contextEvents, rejections };
}

module.exports = { decodeLattice };
