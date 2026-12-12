'use strict';

/**
 * Bible lexicon, phonetic/edit-distance helpers, function-word set, and Englishness estimator.
 * Shares canonical BOOKS / doubleMetaphone / jaroWinkler / levenshtein with v1.
 */
const path = require('node:path');
const fs = require('node:fs');

const { BOOKS, BOOK_BY_NUM, doubleMetaphone, jaroWinkler } = require('../contextEngine');
const bibleStore = require('../bibleStore');
const {
  ML_BOOK_ALIASES,
  ML_NUMBERED_BASE_ALIASES,
  normalizeMalayalamChillu,
} = require('./malayalam');

const CONFUSIONS = JSON.parse(
  fs.readFileSync(path.join(__dirname, 'confusions.json'), 'utf8')
);

const MAX_CHAPTERS = [
  0,
  50, 40, 27, 36, 34, 24, 21, 4, 31, 24, 22, 25, 29, 36, 10, 13, 10, 42, 150, 31, 12, 8,
  66, 52, 5, 48, 12, 14, 3, 9, 1, 4, 7, 3, 3, 3, 2, 14, 4,
  28, 16, 24, 21, 28, 16, 16, 13, 6, 6, 4, 4, 5, 3, 6, 4, 3, 1, 13, 5, 5, 3, 5, 1, 1, 1, 22,
];

// High-frequency English function words (used for function-word book penalty & Englishness score)
const FUNCTION_WORDS = new Set([
  'a', 'an', 'the', 'and', 'or', 'but', 'if', 'as', 'at', 'by', 'for', 'from', 'in', 'into',
  'of', 'on', 'to', 'up', 'with', 'about', 'after', 'all', 'also', 'am', 'are', 'be', 'been',
  'being', 'can', 'could', 'did', 'do', 'does', 'doing', 'for', 'get', 'got', 'had', 'has',
  'have', 'he', 'her', 'here', 'him', 'his', 'how', 'i', 'is', 'it', 'its', 'just', 'let',
  'lets', 'me', 'more', 'my', 'no', 'not', 'now', 'one', 'only', 'or', 'our', 'out', 'over',
  'said', 'say', 'says', 'see', 'she', 'should', 'so', 'some', 'such', 'than', 'that', 'their',
  'them', 'then', 'there', 'these', 'they', 'this', 'those', 'through', 'to', 'too', 'two',
  'um', 'uh', 'us', 'very', 'was', 'we', 'well', 'were', 'what', 'when', 'where', 'which',
  'who', 'will', 'with', 'would', 'you', 'your', 'yeah', 'yes', 'ok', 'okay',
]);

// Common sermon/English vocabulary for fast Englishness estimation (Malayalam gibberish guard)
const COMMON_ENGLISH = new Set([
  ...FUNCTION_WORDS,
  'god', 'lord', 'jesus', 'christ', 'holy', 'spirit', 'bible', 'bibles', 'scripture', 'church',
  'chapter', 'verse', 'verses', 'book', 'books', 'gospel', 'letter', 'epistle', 'turn', 'open',
  'read', 'reading', 'look', 'looking', 'talk', 'talking', 'speak', 'speaking', 'word', 'words',
  'today', 'morning', 'evening', 'tonight', 'brother', 'sister', 'brothers', 'sisters', 'pastor',
  'father', 'mother', 'son', 'daughter', 'man', 'men', 'woman', 'people', 'world', 'life', 'love',
  'loved', 'grace', 'faith', 'hope', 'peace', 'joy', 'truth', 'heart', 'mind', 'soul', 'power',
  'glory', 'heaven', 'earth', 'house', 'home', 'hand', 'time', 'day', 'days', 'year', 'years',
  'week', 'weeks', 'way', 'first', 'second', 'third', 'fourth', 'fifth', 'next', 'previous',
  'back', 'come', 'came', 'go', 'going', 'know', 'think', 'want', 'make', 'take', 'give', 'gave',
  'find', 'found', 'good', 'great', 'right', 'left', 'down', 'away', 'really', 'still', 'every',
  'never', 'always', 'because', 'before', 'until', 'again', 'many', 'much', 'same', 'other',
  'another', 'name', 'friend', 'new', 'old', 'older', 'check', 'jump', 'switch', 'sorry', 'wait',
  'please', 'thank', 'thanks', 'praise', 'amen', 'hallelujah', 'pray', 'prayer', 'blessing',
  'shepherd', 'shall', 'green', 'pastures', 'waters', 'righteousness', 'begotten', 'perish',
  'everlasting', 'condemn', 'saved', 'paul', 'david', 'moses', 'abraham', 'israel', 'priests',
  'death', 'approaching', 'similar', 'remind', 'underline', 'carefully', 'therefore', 'dear',
  'young', 'study', 'studying', 'mysterious', 'crowd', 'sea', 'teaching', 'family', 'means',
  'human', 'point', 'view', 'diagnosis', 'invalid', 'references', 'welcome', 'everyone',
  'zero', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve',
  'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen', 'twenty',
  'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety', 'hundred', 'thru',
]);

// Add all book names & aliases to common English vocabulary
for (const b of BOOKS) {
  for (const w of b.name.toLowerCase().split(/\s+/)) COMMON_ENGLISH.add(w);
  for (const a of b.aliases || []) {
    if (a.length >= 3) COMMON_ENGLISH.add(a.toLowerCase());
  }
}

// Precompute book phonetic index on joined lowercase names
const BOOK_INDEX = [];
const EXACT_BOOK_BY_KEY = new Map(); // `${prefixNum}:${clean}` -> book
const NUMBERED_FAMILIES = new Map(); // base -> [book1, book2, ...]

for (const b of BOOKS) {
  const prefix = b.prefixNum || 0;
  const base = (b.base || b.name.toLowerCase()).replace(/[^a-z]/g, '');
  if (prefix > 0) {
    if (!NUMBERED_FAMILIES.has(base)) NUMBERED_FAMILIES.set(base, []);
    NUMBERED_FAMILIES.get(base).push(b);
  }
  const forms = new Set([base, ...(b.aliases || [])]);
  for (const f of forms) {
    const clean = f.toLowerCase().replace(/[^a-z]/g, '');
    if (!clean || clean.length < 3) continue;
    const key = `${prefix}:${clean}`;
    if (!EXACT_BOOK_BY_KEY.has(key)) EXACT_BOOK_BY_KEY.set(key, b);
  }
  const targets = [base];
  if (b.num === 19) targets.push('psalm');
  if (b.num === 22) targets.push('songofsolomon', 'songofsongs');
  for (const tgt of targets) {
    const [p1, p2] = doubleMetaphone(tgt);
    const codes = new Set([p1, p2, ...(b.extraPhonetic || [])].filter(Boolean));
    BOOK_INDEX.push({ book: b, prefixNum: prefix, target: tgt, codes });
  }
}

// Build Malayalam Unicode & Manglish exact book alias lookup (all 66 books)
const ML_EXACT_BOOK_BY_KEY = new Map(); // `${prefixNum}:${normalizedAlias}` -> book
const ML_MULTIWORD_BOOKS = new Map();   // normalized multi-word phrase -> book

try {
  bibleStore.init();
} catch {
  // bibleStore optional in isolated environments
}

for (const b of BOOKS) {
  const aliases = new Set(ML_BOOK_ALIASES[b.num] || []);
  try {
    const names = bibleStore.getBookNames(b.num);
    if (names && names.malayalamBook) {
      aliases.add(normalizeMalayalamChillu(names.malayalamBook).trim());
    }
  } catch {
    // ignore
  }
  for (const rawAlias of aliases) {
    const norm = normalizeMalayalamChillu(rawAlias).toLowerCase().trim();
    if (!norm) continue;
    // Strip leading digit or "ഒന്ന്/രണ്ട്/മൂന്ന്/onnu/randu" for numbered books so prefixNum handles it cleanly
    const prefM = /^(1|2|3|ഒന്ന്|രണ്ട്|മൂന്ന്|onnu|randu|moonnu)\s+(.+)$/.exec(norm);
    if (prefM) {
      const pMap = { '1': 1, '2': 2, '3': 3, 'ഒന്ന്': 1, 'രണ്ട്': 2, 'മൂന്ന്': 3, onnu: 1, randu: 2, moonnu: 3 };
      const pNum = pMap[prefM[1]] || b.prefixNum || 0;
      const stem = prefM[2].trim();
      const key = `${pNum}:${stem}`;
      if (!ML_EXACT_BOOK_BY_KEY.has(key)) ML_EXACT_BOOK_BY_KEY.set(key, b);
    } else if (norm.includes(' ')) {
      if (!ML_MULTIWORD_BOOKS.has(norm)) ML_MULTIWORD_BOOKS.set(norm, b);
    } else {
      const key = `${b.prefixNum || 0}:${norm}`;
      if (!ML_EXACT_BOOK_BY_KEY.has(key)) ML_EXACT_BOOK_BY_KEY.set(key, b);
    }
  }
}
for (const [stemRaw, bookNums] of Object.entries(ML_NUMBERED_BASE_ALIASES)) {
  const stem = normalizeMalayalamChillu(stemRaw).toLowerCase().trim();
  bookNums.forEach((bNum, idx) => {
    const b = BOOK_BY_NUM.get(bNum);
    if (b) {
      const key = `${idx + 1}:${stem}`;
      if (!ML_EXACT_BOOK_BY_KEY.has(key)) ML_EXACT_BOOK_BY_KEY.set(key, b);
    }
  });
}

function estimateEnglishness(tokens) {
  if (!tokens || tokens.length === 0) return 1.0;
  let known = 0;
  for (const t of tokens) {
    const raw = String(t).toLowerCase();
    const clean = raw.replace(/[^a-z0-9]/g, '');
    if (!clean) {
      known++;
      continue;
    }
    if (
      /^\d+$/.test(clean) ||
      COMMON_ENGLISH.has(clean) ||
      Boolean(CONFUSIONS.books[raw]) ||
      Boolean(CONFUSIONS.books[clean]) ||
      Boolean(CONFUSIONS.keywords[raw]) ||
      Boolean(CONFUSIONS.keywords[clean])
    ) {
      known++;
    }
  }
  return known / tokens.length;
}

function isValidBibleRef(bibleStore, bookNum, chapter, verse) {
  if (!bookNum || !chapter || !verse || chapter < 1 || verse < 1) return false;
  if (bibleStore && typeof bibleStore.getVerse === 'function') {
    return Boolean(bibleStore.getVerse(bookNum, chapter, verse));
  }
  const maxCh = MAX_CHAPTERS[bookNum] || 0;
  return chapter <= maxCh && verse <= 176;
}

function isValidBibleChapter(bibleStore, bookNum, chapter) {
  if (!bookNum || !chapter || chapter < 1) return false;
  if (bibleStore && typeof bibleStore.getVerse === 'function') {
    return Boolean(bibleStore.getVerse(bookNum, chapter, 1));
  }
  return chapter <= (MAX_CHAPTERS[bookNum] || 0);
}

module.exports = {
  BOOKS,
  BOOK_BY_NUM,
  BOOK_INDEX,
  EXACT_BOOK_BY_KEY,
  ML_EXACT_BOOK_BY_KEY,
  ML_MULTIWORD_BOOKS,
  NUMBERED_FAMILIES,
  CONFUSIONS,
  FUNCTION_WORDS,
  COMMON_ENGLISH,
  MAX_CHAPTERS,
  doubleMetaphone,
  jaroWinkler,
  estimateEnglishness,
  isValidBibleRef,
  isValidBibleChapter,
};
