'use strict';

/**
 * Context Engine v2 — ASR-agnostic Bible reference & reading-follower engine.
 *
 * Input event:  { type: 'partial'|'final', text: string, tStart?: number, tEnd?: number }
 * Output event: {
 *   type: 'candidate'|'confirmed',
 *   ref: { book: string, bookNum: number, chapter: number, verse: number, verseEnd?: number },
 *   confidence: number,
 *   reason: string,
 *   evidenceText: string,
 *   verseData?: object
 * }
 */

// ---------------------------------------------------------------------------
// 1. Canonical 66-book Protestant catalog
// ---------------------------------------------------------------------------

const BOOKS = [
  { num: 1, name: 'Genesis', aliases: ['gen', 'ge', 'gn'], guarded: true },
  { num: 2, name: 'Exodus', aliases: ['ex', 'exod', 'exo'] },
  { num: 3, name: 'Leviticus', aliases: ['lev', 'le', 'lv'] },
  { num: 4, name: 'Numbers', aliases: ['num', 'nu', 'nm', 'nb'], guarded: true },
  { num: 5, name: 'Deuteronomy', aliases: ['deut', 'deu', 'dt'] },
  { num: 6, name: 'Joshua', aliases: ['josh', 'jos', 'jsh'], guarded: true },
  { num: 7, name: 'Judges', aliases: ['judg', 'jdg', 'jg', 'jdgs'], guarded: true },
  { num: 8, name: 'Ruth', aliases: ['rth', 'ru'], guarded: true },
  { num: 9, name: '1 Samuel', prefixNum: 1, base: 'samuel', aliases: ['sam', 'sa', 'sm'], guarded: true },
  { num: 10, name: '2 Samuel', prefixNum: 2, base: 'samuel', aliases: ['sam', 'sa', 'sm'], guarded: true },
  { num: 11, name: '1 Kings', prefixNum: 1, base: 'kings', aliases: ['kgs', 'ki', 'kin', 'king'], guarded: true },
  { num: 12, name: '2 Kings', prefixNum: 2, base: 'kings', aliases: ['kgs', 'ki', 'kin', 'king'], guarded: true },
  { num: 13, name: '1 Chronicles', prefixNum: 1, base: 'chronicles', aliases: ['chron', 'chr', 'ch', 'chronicle'] },
  { num: 14, name: '2 Chronicles', prefixNum: 2, base: 'chronicles', aliases: ['chron', 'chr', 'ch', 'chronicle'] },
  { num: 15, name: 'Ezra', aliases: ['ezr', 'ez'], guarded: true },
  { num: 16, name: 'Nehemiah', aliases: ['neh', 'ne'] },
  { num: 17, name: 'Esther', aliases: ['est', 'esth', 'es'], guarded: true },
  { num: 18, name: 'Job', aliases: ['jb'], guarded: true },
  { num: 19, name: 'Psalms', aliases: ['psalm', 'ps', 'psa', 'psm', 'pss', 'samsung'], extraPhonetic: ['SM', 'SMS', 'SLM', 'SLMS'], guarded: true },
  { num: 20, name: 'Proverbs', aliases: ['prov', 'pro', 'prv', 'pr', 'proverb'], guarded: true },
  { num: 21, name: 'Ecclesiastes', aliases: ['eccl', 'eccles', 'ecc', 'ec'] },
  { num: 22, name: 'Song of Solomon', multiWord: ['song of solomon', 'song of songs', 'songs of solomon'], aliases: ['sos', 'sng', 'song', 'canticles'], guarded: true },
  { num: 23, name: 'Isaiah', aliases: ['isa', 'is'] },
  { num: 24, name: 'Jeremiah', aliases: ['jer', 'je', 'jr'] },
  { num: 25, name: 'Lamentations', aliases: ['lam', 'la'] },
  { num: 26, name: 'Ezekiel', aliases: ['ezek', 'eze', 'ezk'] },
  { num: 27, name: 'Daniel', aliases: ['dan', 'da', 'dn'], guarded: true },
  { num: 28, name: 'Hosea', aliases: ['hos', 'ho'] },
  { num: 29, name: 'Joel', aliases: ['jl'], guarded: true },
  { num: 30, name: 'Amos', aliases: ['am'], guarded: true },
  { num: 31, name: 'Obadiah', aliases: ['obad', 'ob'], singleChapter: true },
  { num: 32, name: 'Jonah', aliases: ['jon', 'jnh'], guarded: true },
  { num: 33, name: 'Micah', aliases: ['mic', 'mc'], guarded: true },
  { num: 34, name: 'Nahum', aliases: ['nah', 'na'] },
  { num: 35, name: 'Habakkuk', aliases: ['hab', 'hb'] },
  { num: 36, name: 'Zephaniah', aliases: ['zeph', 'zep', 'zp'] },
  { num: 37, name: 'Haggai', aliases: ['hag', 'hg'] },
  { num: 38, name: 'Zechariah', aliases: ['zech', 'zec', 'zc'] },
  { num: 39, name: 'Malachi', aliases: ['mal', 'ml'] },
  { num: 40, name: 'Matthew', aliases: ['matt', 'mat', 'mt'], guarded: true },
  { num: 41, name: 'Mark', aliases: ['mk', 'mrk', 'mr'], guarded: true },
  { num: 42, name: 'Luke', aliases: ['lk', 'luk', 'lu'], guarded: true },
  { num: 43, name: 'John', aliases: ['jn', 'jhn', 'joh'], guarded: true },
  { num: 44, name: 'Acts', aliases: ['act', 'ac'], guarded: true },
  { num: 45, name: 'Romans', aliases: ['rom', 'ro', 'rm', 'roman'] },
  { num: 46, name: '1 Corinthians', prefixNum: 1, base: 'corinthians', aliases: ['cor', 'co', 'corinthian'] },
  { num: 47, name: '2 Corinthians', prefixNum: 2, base: 'corinthians', aliases: ['cor', 'co', 'corinthian'] },
  { num: 48, name: 'Galatians', aliases: ['gal', 'ga', 'galatian'] },
  { num: 49, name: 'Ephesians', aliases: ['eph', 'ephes', 'ephesian'] },
  { num: 50, name: 'Philippians', aliases: ['phil', 'php', 'pp', 'philip', 'philippian'] },
  { num: 51, name: 'Colossians', aliases: ['col', 'co', 'colossian'] },
  { num: 52, name: '1 Thessalonians', prefixNum: 1, base: 'thessalonians', aliases: ['thess', 'thes', 'th', 'thessalonian'] },
  { num: 53, name: '2 Thessalonians', prefixNum: 2, base: 'thessalonians', aliases: ['thess', 'thes', 'th', 'thessalonian'] },
  { num: 54, name: '1 Timothy', prefixNum: 1, base: 'timothy', aliases: ['tim', 'ti'], guarded: true },
  { num: 55, name: '2 Timothy', prefixNum: 2, base: 'timothy', aliases: ['tim', 'ti'], guarded: true },
  { num: 56, name: 'Titus', aliases: ['tit', 'ti'], guarded: true },
  { num: 57, name: 'Philemon', aliases: ['phlm', 'phm', 'philem'], singleChapter: true },
  { num: 58, name: 'Hebrews', aliases: ['heb', 'hebrew'] },
  { num: 59, name: 'James', aliases: ['jas', 'jm', 'jam'], guarded: true },
  { num: 60, name: '1 Peter', prefixNum: 1, base: 'peter', aliases: ['pet', 'pe', 'pt'], guarded: true },
  { num: 61, name: '2 Peter', prefixNum: 2, base: 'peter', aliases: ['pet', 'pe', 'pt'], guarded: true },
  { num: 62, name: '1 John', prefixNum: 1, base: 'john', aliases: ['jn', 'jhn', 'joh'], guarded: true },
  { num: 63, name: '2 John', prefixNum: 2, base: 'john', aliases: ['jn', 'jhn', 'joh'], singleChapter: true, guarded: true },
  { num: 64, name: '3 John', prefixNum: 3, base: 'john', aliases: ['jn', 'jhn', 'joh'], singleChapter: true, guarded: true },
  { num: 65, name: 'Jude', aliases: ['jud', 'jd'], singleChapter: true, guarded: true },
  { num: 66, name: 'Revelation', aliases: ['rev', 're', 'rv', 'revelations', 'relation'], guarded: true },
];

const BOOK_BY_NUM = new Map(BOOKS.map((b) => [b.num, b]));

// Max chapters per book (for validation when bibleStore isn't attached)
const MAX_CHAPTERS = [
  0,
  50, 40, 27, 36, 34, 24, 21, 4, 31, 24, 22, 25, 29, 36, 10, 13, 10, 42, 150, 31, 12, 8,
  66, 52, 5, 48, 12, 14, 3, 9, 1, 4, 7, 3, 3, 3, 2, 14, 4,
  28, 16, 24, 21, 28, 16, 16, 13, 6, 6, 4, 4, 5, 3, 6, 4, 3, 1, 13, 5, 5, 3, 5, 1, 1, 1, 22,
];

// Words that must NEVER fuzzy-match a book name
const NEVER_FUZZY_BOOK = new Set([
  'the', 'and', 'for', 'are', 'but', 'not', 'you', 'all', 'can', 'had', 'her', 'was',
  'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten',
  'our', 'out', 'that', 'have', 'with', 'this', 'from', 'they', 'were', 'been',
  'said', 'says', 'saying', 'over', 'last', 'years', 'year', 'your', 'will', 'shall',
  'into', 'unto', 'them', 'when', 'what', 'there', 'their', 'which', 'about', 'would',
  'could', 'should', 'these', 'those', 'also', 'just', 'only', 'some', 'same', 'more',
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
  'spoke', 'spoken', 'written', 'writes', 'wrote', 'says', 'tells', 'told', 'give',
  'gave', 'given', 'keep', 'kept', 'find', 'found', 'call', 'called', 'start', 'begin',
  'started', 'number', 'hundred', 'thousand', 'million', 'losing', 'winning', 'around',
  'thats', 'whats', 'its', 'hes', 'shes', 'theyre', 'youre', 'dont', 'cant', 'wont',
  'isnt', 'arent', 'wasnt', 'werent', 'heres', 'theres', 'whos', 'lets',
]);

// ---------------------------------------------------------------------------
// 2. Phonetic (Double Metaphone) & Edit Distance (Jaro-Winkler / Levenshtein)
// ---------------------------------------------------------------------------

function doubleMetaphone(input) {
  const s = String(input || '').toUpperCase().replace(/[^A-Z]/g, '');
  if (!s) return ['', ''];
  const len = s.length;
  let primary = '';
  let secondary = '';
  let pos = 0;

  const isVowel = (ch) => 'AEIOUY'.includes(ch);
  const at = (i) => (i >= 0 && i < len ? s[i] : '');
  const sub = (i, n) => s.slice(i, i + n);
  const add = (p, sec = p) => {
    primary += p;
    secondary += sec;
  };

  // Skip silent initial letters
  if (['GN', 'KN', 'PN', 'WR', 'PS'].includes(sub(0, 2))) {
    pos += 1;
  }
  if (at(0) === 'X') {
    add('S');
    pos += 1;
  }

  while (pos < len && primary.length < 6) {
    const ch = at(pos);
    switch (ch) {
      case 'A': case 'E': case 'I': case 'O': case 'U': case 'Y':
        if (pos === 0) add('A');
        pos += 1;
        break;
      case 'B':
        add('P');
        pos += at(pos + 1) === 'B' ? 2 : 1;
        break;
      case 'C':
        if (sub(pos, 2) === 'CH') {
          add('X', 'K');
          pos += 2;
        } else if (['CE', 'CI', 'CY'].includes(sub(pos, 2))) {
          add('S');
          pos += 1;
        } else {
          add('K');
          pos += ['CK', 'CC', 'CG', 'CQ'].includes(sub(pos, 2)) ? 2 : 1;
        }
        break;
      case 'D':
        if (['DGE', 'DGI', 'DGY'].includes(sub(pos, 3))) {
          add('J');
          pos += 2;
        } else {
          add('T');
          pos += ['DT', 'DD'].includes(sub(pos, 2)) ? 2 : 1;
        }
        break;
      case 'F':
        add('F');
        pos += at(pos + 1) === 'F' ? 2 : 1;
        break;
      case 'G':
        if (at(pos + 1) === 'H') {
          if (pos > 0 && !isVowel(at(pos - 1))) {
            add('K');
          } else if (pos === 0) {
            add(at(pos + 2) === 'I' ? 'J' : 'K');
          }
          pos += 2;
        } else if (['GE', 'GI', 'GY'].includes(sub(pos, 2))) {
          add('J', 'K');
          pos += 1;
        } else {
          add('K');
          pos += at(pos + 1) === 'G' ? 2 : 1;
        }
        break;
      case 'H':
        if ((pos === 0 || isVowel(at(pos - 1))) && isVowel(at(pos + 1))) {
          add('H');
          pos += 2;
        } else {
          pos += 1;
        }
        break;
      case 'J':
        add('J', 'H');
        pos += at(pos + 1) === 'J' ? 2 : 1;
        break;
      case 'K':
        add('K');
        pos += at(pos + 1) === 'K' ? 2 : 1;
        break;
      case 'L':
        // Handle silent L in -ALM (psalm, calm)
        if (at(pos - 1) === 'A' && at(pos + 1) === 'M') {
          add('L', '');
        } else {
          add('L');
        }
        pos += at(pos + 1) === 'L' ? 2 : 1;
        break;
      case 'M':
        add('M');
        pos += at(pos + 1) === 'M' ? 2 : 1;
        break;
      case 'N':
        add('N');
        pos += at(pos + 1) === 'N' ? 2 : 1;
        break;
      case 'P':
        if (at(pos + 1) === 'H') {
          add('F');
          pos += 2;
        } else {
          add('P');
          pos += ['PP', 'PB'].includes(sub(pos, 2)) ? 2 : 1;
        }
        break;
      case 'Q':
        add('K');
        pos += at(pos + 1) === 'Q' ? 2 : 1;
        break;
      case 'R':
        add('R');
        pos += at(pos + 1) === 'R' ? 2 : 1;
        break;
      case 'S':
        if (sub(pos, 2) === 'SH') {
          add('X');
          pos += 2;
        } else if (['SIO', 'SIA'].includes(sub(pos, 3))) {
          add('S', 'X');
          pos += 3;
        } else {
          add('S');
          pos += ['SS', 'SZ'].includes(sub(pos, 2)) ? 2 : 1;
        }
        break;
      case 'T':
        if (['TIO', 'TIA'].includes(sub(pos, 3))) {
          add('X');
          pos += 3;
        } else if (sub(pos, 2) === 'TH') {
          add('0', 'T');
          pos += 2;
        } else {
          add('T');
          pos += ['TT', 'TD'].includes(sub(pos, 2)) ? 2 : 1;
        }
        break;
      case 'V':
        add('F');
        pos += at(pos + 1) === 'V' ? 2 : 1;
        break;
      case 'W':
        if (isVowel(at(pos + 1))) add('A', 'F');
        pos += 1;
        break;
      case 'X':
        add('KS');
        pos += at(pos + 1) === 'X' ? 2 : 1;
        break;
      case 'Z':
        add('S');
        pos += at(pos + 1) === 'Z' ? 2 : 1;
        break;
      default:
        pos += 1;
    }
  }
  return [primary, secondary];
}

function jaroWinkler(s1, s2) {
  if (s1 === s2) return 1.0;
  const len1 = s1.length;
  const len2 = s2.length;
  if (len1 === 0 || len2 === 0) return 0.0;

  const matchDist = Math.max(0, Math.floor(Math.max(len1, len2) / 2) - 1);
  const s1Matches = new Array(len1).fill(false);
  const s2Matches = new Array(len2).fill(false);

  let matches = 0;
  for (let i = 0; i < len1; i++) {
    const start = Math.max(0, i - matchDist);
    const end = Math.min(i + matchDist + 1, len2);
    for (let j = start; j < end; j++) {
      if (s2Matches[j] || s1[i] !== s2[j]) continue;
      s1Matches[i] = true;
      s2Matches[j] = true;
      matches++;
      break;
    }
  }
  if (matches === 0) return 0.0;

  let t = 0;
  let k = 0;
  for (let i = 0; i < len1; i++) {
    if (!s1Matches[i]) continue;
    while (!s2Matches[k]) k++;
    if (s1[i] !== s2[k]) t++;
    k++;
  }
  const transpositions = t / 2;
  const jaro =
    (matches / len1 + matches / len2 + (matches - transpositions) / matches) / 3;

  let prefix = 0;
  for (let i = 0; i < Math.min(4, len1, len2); i++) {
    if (s1[i] === s2[i]) prefix++;
    else break;
  }
  return jaro + prefix * 0.1 * (1 - jaro);
}

function levenshtein(a, b) {
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;
  let prev = new Array(n + 1);
  let curr = new Array(n + 1);
  for (let j = 0; j <= n; j++) prev[j] = j;
  for (let i = 1; i <= m; i++) {
    curr[0] = i;
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
    }
    [prev, curr] = [curr, prev];
  }
  return prev[n];
}

// Build fast lookup tables for book recognition
const EXACT_BOOK_MAP = new Map(); // key: `${prefixNum}:${word}` -> book
const FUZZY_CANDIDATES = []; // { book, prefixNum, target, codes: Set<string> }

for (const b of BOOKS) {
  const prefix = b.prefixNum || 0;
  const base = (b.base || b.name.toLowerCase()).replace(/[^a-z]/g, '');
  const forms = new Set([base, ...(b.aliases || [])]);
  for (const f of forms) {
    const clean = f.toLowerCase().replace(/[^a-z]/g, '');
    // Skip 2-letter written abbreviations ('is', 'am', 're', 'ex', 'ho', etc.) that collide with spoken English
    if (!clean || clean.length < 3) continue;
    const key = `${prefix}:${clean}`;
    if (!EXACT_BOOK_MAP.has(key)) EXACT_BOOK_MAP.set(key, b);
  }

  // Phonetic index on full base name (and plural/singular if Psalms)
  const phoneticTargets = [base];
  if (b.num === 19) phoneticTargets.push('psalm');
  if (b.num === 66) phoneticTargets.push('revelations');
  for (const tgt of phoneticTargets) {
    const [p1, p2] = doubleMetaphone(tgt);
    const codes = new Set([p1, p2, ...(b.extraPhonetic || [])].filter(Boolean));
    FUZZY_CANDIDATES.push({ book: b, prefixNum: prefix, target: tgt, codes });
  }
}

function matchBookToken(rawWord, prefixNum = 0) {
  // Clean possessives like "sam's" -> "sams"
  const clean = String(rawWord || '')
    .toLowerCase()
    .replace(/['’]s\b/g, 's')
    .replace(/[^a-z]/g, '');
  if (!clean || clean.length < 2) return null;

  // 1. Exact match (canonical or standard abbreviation)
  const exactKey = `${prefixNum}:${clean}`;
  if (EXACT_BOOK_MAP.has(exactKey)) {
    const book = EXACT_BOOK_MAP.get(exactKey);
    // Require prefixNum match for numbered books (handled by key)
    // Short 2-letter aliases are always guarded
    const isShortAlias = clean.length <= 2;
    return {
      book,
      isFuzzy: false,
      guarded: Boolean(book.guarded || isShortAlias),
      score: 1.0,
    };
  }

  // 2. Fuzzy / phonetic match (only for words >= 4 chars, not in stop/common list)
  if (clean.length < 4 || NEVER_FUZZY_BOOK.has(clean)) return null;

  const [m1, m2] = doubleMetaphone(clean);
  const inputCodes = new Set([m1, m2].filter(Boolean));

  let best = null;
  for (const cand of FUZZY_CANDIDATES) {
    if (cand.prefixNum !== prefixNum) continue;
    if (Math.abs(cand.target.length - clean.length) > 3) continue;

    let phoneticHit = false;
    for (const c of inputCodes) {
      if (cand.codes.has(c)) {
        phoneticHit = true;
        break;
      }
    }

    const jw = jaroWinkler(clean, cand.target);
    const lev = levenshtein(clean, cand.target);

    // Accept if:
    //  - strong phonetic match AND reasonable edit similarity (e.g. sams -> psalms, salms -> psalms, korinthians -> corinthians)
    //  - OR very high Jaro-Winkler / tiny Levenshtein distance
    const maxLev = cand.target.length >= 8 ? 2 : cand.target.length >= 5 ? 1 : 0;
    const accepted =
      (phoneticHit && (jw >= 0.68 || lev <= 2)) ||
      (jw >= 0.88 && lev <= maxLev);

    if (accepted) {
      const score = phoneticHit ? Math.max(jw, 0.85) : jw;
      if (!best || score > best.score) {
        best = {
          book: cand.book,
          isFuzzy: true,
          guarded: true, // All fuzzy matches require a reference cue!
          score,
        };
      }
    }
  }
  return best;
}

// ---------------------------------------------------------------------------
// 3. Text & Number Normalisation
// ---------------------------------------------------------------------------

const UNITS = {
  zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9,
  ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15,
  sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19,
  first: 1, second: 2, third: 3, fourth: 4, fifth: 5, sixth: 6, seventh: 7, eighth: 8, ninth: 9,
  tenth: 10, eleventh: 11, twelfth: 12, thirteenth: 13, fourteenth: 14, fifteenth: 15,
  sixteenth: 16, seventeenth: 17, eighteenth: 18, nineteenth: 19,
};

const TENS = {
  twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90,
  twentieth: 20, thirtieth: 30, fortieth: 40, fiftieth: 50, sixtieth: 60, seventieth: 70, eightieth: 80, ninetieth: 90,
};

const ORDINAL_SUFFIX_RE = /^(\d+)(?:st|nd|rd|th)$/i;
const FILLER_WORDS = new Set(['um', 'uh', 'uhh', 'umm', 'erm', 'hmm', 'ah', 'ahh']);

function normalizeForParsing(rawText) {
  let s = String(rawText || '').toLowerCase();
  // Normalize dashes/en-dashes/em-dashes
  s = s.replace(/[–—]/g, '-');
  // Keep colons inside numbers (e.g. 1:10), keep hyphens between letters/numbers, keep apostrophe for "sam's"
  // Separate punctuation like commas, periods, semicolons, quotes, parens, question/exclamation marks
  s = s.replace(/[.,;!?()"[\]{}]/g, ' ');
  // Normalize hyphenated number words like "twenty-third" or "twenty-three" -> "twenty third"
  s = s.replace(/\b(twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety)-([a-z]+)\b/g, '$1 $2');
  // Normalize "3-5" or "3 - 5" keeping hyphen as range marker
  s = s.replace(/(\d)\s*-\s*(\d)/g, '$1-$2');

  const rawTokens = s.split(/\s+/).filter(Boolean);
  const filtered = rawTokens.filter((t) => !FILLER_WORDS.has(t));

  // Convert number words to digits (handling hundreds and tens+units)
  const out = [];
  let i = 0;
  while (i < filtered.length) {
    const tok = filtered[i];

    // Ordinal digits like "23rd", "1st", "2nd", "3rd"
    const ordMatch = ORDINAL_SUFFIX_RE.exec(tok);
    if (ordMatch) {
      out.push(ordMatch[1]);
      i++;
      continue;
    }

    // "hundred" or "[1-9] hundred [and] [tens/units]"
    if (
      (UNITS[tok] >= 1 && UNITS[tok] <= 9 && filtered[i + 1] === 'hundred') ||
      tok === 'hundred'
    ) {
      let val = tok === 'hundred' ? 100 : UNITS[tok] * 100;
      i += tok === 'hundred' ? 1 : 2;
      if (filtered[i] === 'and') i++;
      if (TENS[filtered[i]] !== undefined) {
        val += TENS[filtered[i]];
        i++;
        if (UNITS[filtered[i]] >= 1 && UNITS[filtered[i]] <= 9) {
          val += UNITS[filtered[i]];
          i++;
        }
      } else if (UNITS[filtered[i]] !== undefined) {
        val += UNITS[filtered[i]];
        i++;
      } else if (/^\d{1,2}$/.test(filtered[i] || '')) {
        val += Number(filtered[i]);
        i++;
      }
      out.push(String(val));
      continue;
    }

    // Tens + optional unit (1..9)
    if (TENS[tok] !== undefined) {
      let val = TENS[tok];
      const next = filtered[i + 1];
      if (next && UNITS[next] >= 1 && UNITS[next] <= 9) {
        val += UNITS[next];
        i += 2;
      } else {
        i += 1;
      }
      out.push(String(val));
      continue;
    }

    // Standalone unit/teen/ordinal word
    if (UNITS[tok] !== undefined) {
      out.push(String(UNITS[tok]));
      i++;
      continue;
    }

    out.push(tok);
    i++;
  }

  // Reorder "23 psalm" / "23rd psalm" -> "psalm 23"
  for (let k = 0; k < out.length - 1; k++) {
    if (/^\d{1,3}$/.test(out[k]) && (out[k + 1] === 'psalm' || out[k + 1] === 'psalms')) {
      const num = out[k];
      out[k] = out[k + 1];
      out[k + 1] = num;
    }
  }

  // Normalize ASR phonetic mishears for "verse" when followed by a number/range:
  //   "worth 1" / "worst 1" / "worse 1" / "inverse 15" -> "verse 1" / "verse 15"
  //   Short standalone soft-V mishears: "we're 75" / "where's 75" / "where 75" -> "verse 75"
  //   "chapter 5 for 6" / "chapter 5 was 6" / "chapter 5 were 6" -> "chapter 5 verse 6"
  const POST_CHAPTER_VERSE_MISHEARS = new Set(['for', 'was', 'were', 'words', 'worse', 'worth', 'worst']);
  const SHORT_SOFT_V_MISHEARS = new Set(["we're", "where's", 'where', 'were']);
  const VERSE_NUM_HOMOPHONES = { fire: '5', won: '1', too: '2', ate: '8' };
  for (let k = 0; k < out.length - 1; k++) {
    const nextTok = out[k + 1] || '';
    const nextIsNum = /^\d+(?::\d+)?(?:-\d+)?$/.test(nextTok) || Boolean(VERSE_NUM_HOMOPHONES[nextTok]);
    if (nextIsNum && (out[k] === 'worth' || out[k] === 'worst' || out[k] === 'worse' || out[k] === 'inverse')) {
      out[k] = 'verse';
    } else if (nextIsNum && out.length <= 3 && k === 0 && SHORT_SOFT_V_MISHEARS.has(out[k])) {
      out[k] = 'verse';
    } else if (
      nextIsNum &&
      POST_CHAPTER_VERSE_MISHEARS.has(out[k]) &&
      k >= 2 &&
      (out[k - 2] === 'chapter' || out[k - 2] === 'ch') &&
      /^\d{1,3}$/.test(out[k - 1] || '')
    ) {
      out[k] = 'verse';
    }
  }

  // Normalize ASR number homophones immediately after "verse"/"verses"/"chapter":
  //   "verse fire" -> "verse 5", "verse won" -> "verse 1", "verse for" -> "verse 4"
  for (let k = 0; k < out.length - 1; k++) {
    if (out[k] === 'verse' || out[k] === 'verses' || out[k] === 'chapter' || out[k] === 'ch') {
      const next = out[k + 1];
      if (VERSE_NUM_HOMOPHONES[next]) {
        out[k + 1] = VERSE_NUM_HOMOPHONES[next];
      } else if ((out[k] === 'verse' || out[k] === 'verses') && (next === 'for' || next === 'fore')) {
        out[k + 1] = '4';
      }
    }
  }

  // Collapse repeated "verses verse" -> "verses"
  for (let k = out.length - 2; k >= 0; k--) {
    if (
      (out[k] === 'verse' || out[k] === 'verses') &&
      (out[k + 1] === 'verse' || out[k + 1] === 'verses')
    ) {
      out.splice(k + 1, 1);
    }
  }

  // Normalize ranges:
  //   "4 through 7" / "4 thru 7" / "4 to 7" -> "4-7"
  //   "1 to verse 3" / "1 through verse 3" -> "1-3"
  //   "verse(s) 6 and 7" -> "verse(s) 6-7"
  //   "verse(s) 1 2 and 3" -> "verse(s) 1-3"
  const merged = [];
  for (let k = 0; k < out.length; k++) {
    if (
      /^\d+(?::\d+)?$/.test(out[k]) &&
      (out[k + 1] === 'through' || out[k + 1] === 'thru' || out[k + 1] === 'to') &&
      (out[k + 2] === 'verse' || out[k + 2] === 'verses') &&
      /^\d+$/.test(out[k + 3] || '')
    ) {
      merged.push(`${out[k]}-${out[k + 3]}`);
      k += 3;
    } else if (
      /^\d+(?::\d+)?$/.test(out[k]) &&
      (out[k + 1] === 'through' || out[k + 1] === 'thru' || out[k + 1] === 'to') &&
      /^\d+$/.test(out[k + 2] || '')
    ) {
      merged.push(`${out[k]}-${out[k + 2]}`);
      k += 2;
    } else if (
      (merged[merged.length - 1] === 'verse' || merged[merged.length - 1] === 'verses') &&
      /^\d+$/.test(out[k]) &&
      /^\d+$/.test(out[k + 1] || '') &&
      out[k + 2] === 'and' &&
      /^\d+$/.test(out[k + 3] || '')
    ) {
      merged.push(`${out[k]}-${out[k + 3]}`);
      k += 3;
    } else if (
      (merged[merged.length - 1] === 'verse' || merged[merged.length - 1] === 'verses') &&
      /^\d+$/.test(out[k]) &&
      out[k + 1] === 'and' &&
      /^\d+$/.test(out[k + 2] || '')
    ) {
      merged.push(`${out[k]}-${out[k + 2]}`);
      k += 2;
    } else {
      merged.push(out[k]);
    }
  }

  return merged;
}

// ---------------------------------------------------------------------------
// 4. Cue detection helpers
// ---------------------------------------------------------------------------

const PRECEDING_CUE_PHRASES = [
  'book of', 'gospel of', 'gospel according to',
  'epistle of', 'epistle to', 'letter to', 'letter of',
  'turn to', 'turn with me to', 'open to', 'open your bibles to',
  'open your bible to', 'read from', 'reading from', 'go to', 'look at',
  'look in', 'found in', 'written in', 'says in', 'in the', 'from the',
];

function hasPrecedingCue(tokens, bookIdx) {
  const start = Math.max(0, bookIdx - 5);
  const before = tokens.slice(start, bookIdx).join(' ');
  for (const phrase of PRECEDING_CUE_PHRASES) {
    if (before.endsWith(phrase) || before.includes(phrase)) {
      // "in the" alone is too weak for guarded personal names unless followed by "book of" or similar
      if (phrase === 'in the' || phrase === 'from the') {
        continue;
      }
      return true;
    }
  }
  // Check exact "in <book>" only if preceded by Bible context? No, "in mark" could be casual,
  // whereas "in psalm 23" has a following number cue! So "in" alone is not enough for guarded books.
  return false;
}

// ---------------------------------------------------------------------------
// 5. Reading Follower helpers
// ---------------------------------------------------------------------------

const READING_STOP_WORDS = new Set([
  'the', 'and', 'for', 'are', 'but', 'not', 'you', 'all', 'can', 'had', 'her', 'was',
  'one', 'our', 'out', 'that', 'have', 'with', 'this', 'from', 'they', 'were', 'been',
  'said', 'your', 'will', 'shall', 'into', 'unto', 'them', 'when', 'what', 'there',
  'their', 'which', 'about', 'would', 'could', 'should', 'these', 'those', 'also',
  'just', 'only', 'some', 'more', 'very', 'much', 'many', 'such', 'here', 'then',
  'than', 'who', 'him', 'his', 'she', 'has', 'did', 'does', 'thy', 'thee', 'thou',
  'ye', 'hath', 'doth', 'art', 'upon', 'also', 'even', 'now', 'let', 'may', 'might',
  'because', 'before', 'after', 'every', 'over', 'under', 'again', 'come', 'came',
]);

function tokenizeForReading(text) {
  const words = String(text || '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter(Boolean);
  const content = [];
  for (const w of words) {
    if (w.length >= 3 && !READING_STOP_WORDS.has(w)) {
      content.push(w);
    }
  }
  const bigrams = new Set();
  for (let i = 0; i < words.length - 1; i++) {
    if (words[i].length >= 2 && words[i + 1].length >= 2) {
      bigrams.add(`${words[i]} ${words[i + 1]}`);
    }
  }
  return { words, content, contentSet: new Set(content), bigrams };
}

// ---------------------------------------------------------------------------
// 6. ContextEngine class
// ---------------------------------------------------------------------------

const STRONG_SWITCH_RE =
  /\b(turn to|turn with me to|open to|open your bibles? to|let'?s read|let us read|our text|focus your attention on|come with me to|go back to|back to|switch to|book of|gospel of|gospel according to|today we look at|today i'?ll be reading from)\b/i;

const ASIDE_CUE_RE =
  /\b(as it says in|as god said|as paul said|as peter said|as jesus said|compare|like in|for example|places like|find that in|spoken of in|quoted|quote you|complained to|said to the|also read in|we know from|couple good examples|similar letter)\b/i;

class ContextEngine {
  constructor(options = {}) {
    this.bibleStore = options.bibleStore || null;
    this.language = options.language || 'en';
    this.windowSeconds = options.windowSeconds ?? 25;
    this.decayMinutes = options.decayMinutes ?? 8;
    this.dedupeSeconds = options.dedupeSeconds ?? 20;
    this.provisionalSeconds = options.provisionalSeconds ?? 20;
    this.followReading = options.followReading ?? true;
    this.quoteMatcherEnabled = Boolean(options.quoteMatcher ?? false); // off by default; runtime-built from local DBs
    this.mlAutoPresent = Boolean(options.mlAutoPresent ?? false); // Malayalam Auto-Present off by default until human labels confirmed
    this._quoteMatcher = null;
    this._lastQuoteUtt = null;  // 2-utterance (~10s) rolling window for split quotes
    this._lastQuoteUttByLang = Object.create(null);
    this._lastQuoteEmit = null; // adjacent-verse range merge within 15s
    this._recentMlFlags = [];   // rolling last-8 ml-service finals (1=ML script present, 0=EN-only)
    this.smartDedupe = options.smartDedupe ?? true; // suppress repeat ONLY if live in VerseVIEW or top card in queue
    this.liveRefKey = null;
    this.topQueueRefKey = null;
    // v2 is the default parser for both dev and release builds (VV_RELEASE=1); v1 remains behind VV_PARSER=v1 for one release.
    this.parserMode = options.parserMode || process.env.VV_PARSER || 'v2'; // 'v2' | 'v1' | 'shadow'
    this.v2Weights = options.weights || null;
    this._v2Parser = null;
    this._v2AltParser = null;
    this._v2Alt2Parser = null;
    this._v2MixedParser = null;
    this._lastFullExplicitEmit = null;
    this.shadowDiffs = [];
    if (this.parserMode === 'v2' || this.parserMode === 'shadow') {
      this._ensureV2();
    }

    this.state = {
      book: null,
      bookNum: null,
      chapter: null,
      verse: null,
      lastUpdatedAt: null,
    };
    this._chapterOwnerBookNum = null; // tracks which book set state.chapter (runtime cross-book invariant)
    this.invariantViolations = [];
    this.assertInvariants = options.assertInvariants ?? (process.env.VV_RELEASE !== '1');
    this.pinned = null; // { book, bookNum, chapter } when operator pins anchor passage
    this.provisional = null; // { book, bookNum, chapter, verse, startedAt, hits } for hysteresis
    this.anchorHitCounts = new Map(); // `${bookNum}:${chapter}` -> hit count (dominant sermon passage)
    this._pendingBooklessRef = null; // { chapter, verse, verseEnd, tEnd } 6s right-to-left binding buffer

    // Rolling window of finalized utterances: [{ text, tokens, tStart, tEnd }]
    this.window = [];
    // Dedupe map: key -> { type: 'candidate'|'confirmed', at: number }
    this.recentEmits = new Map();
    // Chapter verse cache for reading follower: `${bookNum}:${chapter}` -> [{ verseNum, text, ... }]
    this.chapterCache = new Map();
  }

  reset() {
    this.state = { book: null, bookNum: null, chapter: null, verse: null, lastUpdatedAt: null };
    this._chapterOwnerBookNum = null;
    this.invariantViolations = [];
    this.pinned = null;
    this.provisional = null;
    this.anchorHitCounts.clear();
    this.window = [];
    this.recentEmits.clear();
    this.liveRefKey = null;
    this.topQueueRefKey = null;
    if (this._v2Parser) this._v2Parser.reset();
    if (this._v2AltParser) this._v2AltParser.reset();
    if (this._v2Alt2Parser) this._v2Alt2Parser.reset();
    if (this._v2MixedParser) this._v2MixedParser.reset();
    this._lastFullExplicitEmit = null;
    this._pendingBooklessRef = null;
    this._lastWholeBibleQuote = null;
    this._recentMlFlags = [];
    this.lastReturnToAnchorHint = null;
    this.shadowDiffs = [];
  }

  setLiveRef({ bookNum, chNum, chapter, verseNum, verse, verseEnd } = {}) {
    const ch = chNum ?? chapter;
    const vs = verseNum ?? verse;
    if (!bookNum || !ch || !vs) {
      this.liveRefKey = null;
      return;
    }
    this.liveRefKey = `${bookNum}:${ch}:${vs}${verseEnd ? '-' + verseEnd : ''}`;
  }

  _ensureV2() {
    if (!this._v2Parser) {
      const { RefParseV2 } = require('./refparse');
      this._v2Parser = new RefParseV2({ bibleStore: this.bibleStore, weights: this.v2Weights });
    }
    return this._v2Parser;
  }

  _ensureV2Alt() {
    if (!this._v2AltParser) {
      const { RefParseV2 } = require('./refparse');
      this._v2AltParser = new RefParseV2({ bibleStore: this.bibleStore, weights: this.v2Weights });
    }
    return this._v2AltParser;
  }

  _ensureV2Alt2() {
    if (!this._v2Alt2Parser) {
      const { RefParseV2 } = require('./refparse');
      this._v2Alt2Parser = new RefParseV2({ bibleStore: this.bibleStore, weights: this.v2Weights });
    }
    return this._v2Alt2Parser;
  }

  _ensureV2Mixed() {
    if (!this._v2MixedParser) {
      const { RefParseV2 } = require('./refparse');
      this._v2MixedParser = new RefParseV2({ bibleStore: this.bibleStore, weights: this.v2Weights });
    }
    return this._v2MixedParser;
  }

  _ensureQuoteMatcher() {
    if (!this._quoteMatcher) {
      const { BibleQuoteMatcher } = require('./refparse/quoteMatcher');
      this._quoteMatcher = new BibleQuoteMatcher(this.bibleStore);
    }
    return this._quoteMatcher;
  }

  _processV2(input) {
    const type = input.type || 'final';
    const isFinal = type === 'final';
    const explicitOnly = Boolean(input.explicitOnly);
    const rawText = String(input.text || '').trim();
    const now = input.tEnd ?? input.tStart ?? Date.now() / 1000;
    if (!rawText) return [];

    const v2 = this._ensureV2();
    const { hasMalayalamScript } = require('./refparse/malayalam');
    const effectiveLang =
      input.utteranceLang ||
      (input.language && input.language !== 'ml-service' ? input.language : null) ||
      (this.language === 'ml-service' ? (hasMalayalamScript(rawText) ? 'ml' : 'en') : (this.language || 'en'));
    const runV2 = (parserInst, txt, langForRun, rawFallback) =>
      parserInst.processEvent({
        type,
        text: txt,
        rawText: rawFallback || null,
        tStart: input.tStart ?? now,
        tEnd: now,
        contextState: this.state,
        language: langForRun,
        provisional: this.provisional,
        explicitOnly,
        smartDedupe: this.smartDedupe,
        liveRefKey: this.liveRefKey,
        topQueueRefKey: this.topQueueRefKey,
      });

    let { winners, contextEvents, trace } = runV2(v2, rawText, effectiveLang, input.rawText);
    // Option A ("ml-service"): run alternate-language transcript in its own RefParseV2 TokenStream
    // so Malayalam altText tokens never sit between adjacent cross-utterance English spans
    // (e.g. "Romans chapter 12." followed by "Verse 1.").
    // altText2 is a second Malayalam engine's transcript (SraVaani); it gets its own stream for the same reason.
    const altInputs = [
      { text: typeof input.altText === 'string' ? input.altText.trim() : '', lang: input.altLang, ensure: () => this._ensureV2Alt() },
      { text: typeof input.altText2 === 'string' ? input.altText2.trim() : '', lang: input.altLang2, ensure: () => this._ensureV2Alt2() },
    ].filter((a) => a.text);
    const hasMlAlt = this.language === 'ml-service' && altInputs.some((a) => hasMalayalamScript(a.text));
    // During Malayalam speech in ml-service mode, Parakeet often produces English phonetic gibberish
    // (e.g. "TURNED TO THE ROMAN", "THEY JOB"). Never let a bare EN BOOK_MENTION hijack the active anchor;
    // keep it provisional-only so a genuine English follow-up within seconds still resolves while gibberish expires cleanly.
    if (hasMlAlt && contextEvents && contextEvents.length > 0) {
      contextEvents = contextEvents.map((cev) => (cev.kind === 'BOOK_MENTION' ? { ...cev, provisionalOnly: true } : cev));
    }
    if (altInputs.length && isFinal) {
      const seenKeys = new Set(winners.map((w) => `${w.bookNum}:${w.chapter}:${w.verse}:${w.verseEnd || ''}`));
      for (const alt of altInputs) {
        const altLang = alt.lang || (hasMalayalamScript(alt.text) ? 'ml' : 'en');
        const altRes = runV2(alt.ensure(), alt.text, altLang, null);
        for (const aw of altRes.winners || []) {
          const k = `${aw.bookNum}:${aw.chapter}:${aw.verse}:${aw.verseEnd || ''}`;
          if (!seenKeys.has(k)) {
            winners.push({ ...aw, _fromLang: altLang });
            seenKeys.add(k);
          }
        }
        if ((!contextEvents || contextEvents.length === 0) && altRes.contextEvents && altRes.contextEvents.length > 0) {
          contextEvents = altRes.contextEvents;
        }
      }
      // Same-utterance mixed-language fallback (e.g. EN "Turn to Romans" + ML "എട്ടാം അധ്യായം ഇരുപത്തെട്ടാം വാക്യം"):
      // run statelessly on a reset scratch parser so neither EN nor ML TokenStream is polluted.
      // Only accept non-latent matches so English phonetic gibberish ("But money marks") + short ML noise ("vn vn v") cannot fuse.
      for (const alt of altInputs) {
        if (winners.length > 0) break;
        const altLang = alt.lang || (hasMalayalamScript(alt.text) ? 'ml' : 'en');
        const v2Mix = this._ensureV2Mixed();
        v2Mix.reset();
        const mixRes = runV2(v2Mix, `${rawText} ${alt.text}`, altLang, null);
        for (const mw of mixRes.winners || []) {
          if (mw.isLatentBook) continue;
          winners.push({ ...mw, _fromLang: altLang });
        }
        if ((!contextEvents || contextEvents.length === 0) && mixRes.contextEvents && mixRes.contextEvents.length > 0) {
          contextEvents = mixRes.contextEvents;
        }
      }
    }
    this.lastTrace = trace || null;

    const events = [];
    // Dedupe overlapping singleton winners covered by a range on the same utterance (e.g. John 5:9 inside John 5:1-9)
    const rangeWinners = winners.filter((x) => x.verseEnd && x.verseEnd > x.verse);
    if (rangeWinners.length > 0) {
      winners = winners.filter((x) => {
        if (x.verseEnd && x.verseEnd > x.verse) return true;
        return !rangeWinners.some((r) => r.bookNum === x.bookNum && r.chapter === x.chapter && x.verse >= r.verse && x.verse <= r.verseEnd);
      });
    }
    const sameUttExplicitBooks = new Set(
      winners.filter((x) => !x.isContextAnchor && x.bookNum && x.chapter && x.verse).map((x) => x.bookNum)
    );
    for (const w of winners) {
      // Suppress stale-anchor context_verse / context_ch_vs when the same utterance already produced a full explicit ref for another book
      if (isFinal && (w.template === 'context_verse' || w.template === 'context_ch_vs') && sameUttExplicitBooks.size > 0 && !sameUttExplicitBooks.has(w.bookNum)) {
        continue;
      }
      // Overlap-tail duplicate suppression: a 0.4s carry overlap after a full explicit ref
      // (e.g. "Proverbs 3 verse 5" -> "Verse 5.") can re-decode the trailing verse number as a
      // bare context_verse and attach it to the older anchor. Suppress when verse matches the
      // just-emitted full explicit ref within 5s.
      if (
        isFinal &&
        w.template === 'context_verse' &&
        this._lastFullExplicitEmit &&
        now - this._lastFullExplicitEmit.tEnd <= 5.0 &&
        (w.verse === this._lastFullExplicitEmit.verse ||
          (this._lastFullExplicitEmit.verseEnd && w.verse === this._lastFullExplicitEmit.verseEnd))
      ) {
        continue;
      }
      const wLang = w._fromLang || effectiveLang;
      const isMlWinner = wLang === 'ml' || (hasMalayalamScript(rawText) && w.template === 'book_ch_vs');
      const isFullExplicitMl =
        !w.isContextAnchor &&
        !w.isLatentBook &&
        !w.isConfusionBook &&
        !w.isFuzzyMl &&
        !w.isFuzzyMlNum &&
        (w.template === 'book_ch_vs' || w.template === 'explicit_book_ch_vs' || w.template === 'explicit_ch_vs');
      const autoPresentAllowed = isMlWinner
        ? Boolean(this.mlAutoPresent && isFinal && isFullExplicitMl && (w.confidence ?? 0) >= 0.9)
        : (this.language === 'ml-service'
          ? Boolean(isFinal && !w.isContextAnchor && !w.lowMargin && !w.isLatentBook && w.template !== 'context_next_verse' && w.template !== 'context_prev_verse' && (w.confidence ?? 0) >= 0.85)
          : Boolean(isFinal));

      // An impossible reference (e.g. Psalm 25:25) is rejected by _emitEvent below and must not move the context first
      if (isFinal && this._isValidRef(w.bookNum, w.chapter, w.verse)) {
        if (!w.isContextAnchor && w.bookNum && w.chapter && w.verse) {
          this._pendingBooklessRef = null;
          this._lastFullExplicitEmit = {
            bookNum: w.bookNum,
            chapter: w.chapter,
            verse: w.verse,
            verseEnd: w.verseEnd || null,
            tEnd: now,
          };
        }
        if (!w.isContextAnchor || w.fromProvisional) {
          this._updateContext({
            book: w.book,
            bookNum: w.bookNum,
            chapter: w.chapter,
            verse: w.verse,
            evidenceText: rawText,
            now,
            forceSwitch: Boolean(w.hasCue || w.fromProvisional),
          });
        } else if (w.bookNum && this.state.bookNum && w.bookNum !== this.state.bookNum) {
          // a context card for another book (e.g. "next verse" after a just-shown reference): follow it, never graft its chapter onto the old anchor
          this._updateContext({ book: w.book, bookNum: w.bookNum, chapter: w.chapter, verse: w.verse, evidenceText: rawText, now, forceSwitch: true });
        } else {
          this.state.chapter = w.chapter;
          this.state.verse = w.verse;
          this.state.lastUpdatedAt = now;
          this._syncChapterOwner();
        }
      }
      const prevLen = events.length;
      this._emitEvent(events, {
        isFinal,
        bookNum: w.bookNum,
        chapter: w.chapter,
        verse: w.verse,
        verseEnd: w.verseEnd,
        confidence: w.confidence,
        reason: w.template,
        evidenceText: rawText,
        now,
      });
      for (let k = prevLen; k < events.length; k++) {
        events[k].autoPresentAllowed = autoPresentAllowed;
      }
    }

    // Expire stale 6s right-to-left pending buffer
    if (this._pendingBooklessRef && now - this._pendingBooklessRef.tEnd > 6.0) {
      this._pendingBooklessRef = null;
    }

    // Typed CHAPTER_REF / BOOK_MENTION / CLEAR_CONTEXT / PENDING_CH_VS events consumed by hysteresis
    if (isFinal && winners.length === 0 && contextEvents && contextEvents.length > 0) {
      for (const cev of contextEvents) {
        if (cev.kind === 'PENDING_CH_VS') {
          if (!this.state.bookNum && cev.hasExplicitMarker) {
            this._pendingBooklessRef = {
              chapter: cev.chapter,
              verse: cev.verse,
              verseEnd: cev.verseEnd || null,
              tEnd: now,
            };
          }
          continue;
        }
        if (cev.kind === 'CLEAR_CONTEXT') {
          this._pendingBooklessRef = null;
          if (!this.pinned) {
            this.state.book = null;
            this.state.bookNum = null;
            this.state.chapter = null;
            this.state.verse = null;
            this._chapterOwnerBookNum = null;
            this.provisional = null;
            if (this._v2Parser && this._v2Parser.stream) {
              this._v2Parser.stream.tokens = [];
            }
          }
          continue;
        }
        if (cev.kind === 'INVALID_CHAPTER_BLOCK') {
          this._pendingBooklessRef = null;
          if (!this.pinned) {
            this.state.book = cev.book;
            this.state.bookNum = cev.bookNum;
            this.state.chapter = null;
            this.state.verse = null;
            this.state.lastUpdatedAt = now;
            this._chapterOwnerBookNum = cev.bookNum;
            this.provisional = null;
            if (this._v2Parser && this._v2Parser.stream) {
              this._v2Parser.stream.tokens = [];
            }
          }
          continue;
        }
        // Right-to-left binding: if a bookless explicit {chapter, verse} was buffered within 6s, bind it to this book
        if (
          cev.kind === 'BOOK_MENTION' &&
          this._pendingBooklessRef &&
          now - this._pendingBooklessRef.tEnd <= 6.0 &&
          this._isValidRef(cev.bookNum, this._pendingBooklessRef.chapter, this._pendingBooklessRef.verse)
        ) {
          const p = this._pendingBooklessRef;
          this._pendingBooklessRef = null;
          const vEnd = p.verseEnd && this._isValidRef(cev.bookNum, p.chapter, p.verseEnd) ? p.verseEnd : undefined;
          this._updateContext({
            book: cev.book,
            bookNum: cev.bookNum,
            chapter: p.chapter,
            verse: p.verse,
            evidenceText: rawText,
            now,
            forceSwitch: Boolean(cev.hasCue),
          });
          const prevLen = events.length;
          this._emitEvent(events, {
            isFinal,
            bookNum: cev.bookNum,
            chapter: p.chapter,
            verse: p.verse,
            verseEnd: vEnd,
            confidence: 0.85,
            reason: 'right_to_left_bind',
            evidenceText: rawText,
            now,
          });
          for (let k = prevLen; k < events.length; k++) {
            events[k].autoPresentAllowed = false;
          }
          continue;
        }
        if (cev.forPendingBindOnly) {
          continue;
        }
        if (cev.kind === 'CHAPTER_REF') {
          this._pendingBooklessRef = null;
        }
        // A BOOK_MENTION never overwrites a known chapter for the same book
        if (cev.kind === 'BOOK_MENTION' && this.state.bookNum === cev.bookNum && this.state.chapter) {
          continue;
        }
        // Open Item #3: uncued confusion/ambiguous-book CHAPTER_REF sets only a PROVISIONAL anchor
        if (cev.provisionalOnly) {
          this.provisional = {
            book: cev.book,
            bookNum: cev.bookNum,
            chapter: cev.chapter ?? null,
            verse: null,
            startedAt: now,
            hits: 1,
          };
          continue;
        }
        const strongSwitch =
          cev.cueStrength >= 2 ||
          Boolean(cev.isStandaloneNumbered) ||
          (cev.kind === 'CHAPTER_REF' && !this.state.chapter);
        this._updateContext({
          book: cev.book,
          bookNum: cev.bookNum,
          chapter: cev.chapter ?? null,
          verse: null,
          evidenceText: rawText,
          now,
          forceSwitch: strongSwitch,
        });
      }
    }

    // Reading follower unchanged (consumes active {bookNum, chapter})
    if (!explicitOnly && this.followReading && events.length === 0 && this.state.bookNum && this.state.chapter) {
      this._runReadingFollower(rawText, { isFinal, now, events });
    }

    // Optional Bible quote matcher (off by default; whole-Bible matches are strictly preview-only / never Auto-Present)
    // In Malayalam + English mode the English engine's text for a Malayalam sentence is phonetic gibberish; matching it
    // against the English Bible produced false quote cards (about 16 per hour on a real service). When a Malayalam
    // engine heard Malayalam, quotes are matched on that text, against the Malayalam Bible.
    const mlAlts = this.language === 'ml-service'
      ? [...new Set([input.altText, input.altText2, rawText].map((t) => (typeof t === 'string' ? t.trim() : '')).filter((t) => t && hasMalayalamScript(t)))].sort((a, b) => b.length - a.length)
      : [];
    const mlAlt = mlAlts[0] || null;
    if (isFinal && this.language === 'ml-service') {
      this._recentMlFlags.push(mlAlts.length > 0 ? 1 : 0);
      if (this._recentMlFlags.length > 8) this._recentMlFlags.shift();
    }
    const inActiveMlSession = (
      this.language === 'ml-service' &&
      this._recentMlFlags.length >= 4 &&
      this._recentMlFlags.reduce((a, b) => a + b, 0) >= Math.ceil(this._recentMlFlags.length * 0.6)
    );
    const allowEnFallbackQuote = !(this.language === 'ml-service' && mlAlts.length === 0 && rawText.trim().split(/\s+/).filter(Boolean).length < 5);
    if (isFinal && !explicitOnly && this.quoteMatcherEnabled && events.length === 0) {
      const qm = this._ensureQuoteMatcher();
      const qCandidates = mlAlts.length > 0
        ? mlAlts.map((t, idx) => ({ text: t, lang: 'ml', bufKey: idx === 0 ? 'ml' : `ml_${idx}` }))
        : [{ text: rawText, lang: input.language || this.language || null, bufKey: (input.language || this.language || 'en') }];

      let hit = null;
      let usedEvidence = qCandidates[0].text;
      for (const qc of qCandidates) {
        const qOpts = {
          language: qc.lang === 'ml-service' ? null : qc.lang,
          contextBookNum: this.state.bookNum || null,
          contextChapter: this.state.chapter || null,
          contextVerse: this.state.verse || null,
          strictFallback: Boolean(mlAlts.length === 0 && inActiveMlSession),
        };
        let qcHit = null;
        if (!hit && (mlAlts.length > 0 || allowEnFallbackQuote)) {
          const singleHit = qm.match(qc.text, qOpts);
          if (singleHit) {
            hit = singleHit;
            qcHit = singleHit;
            usedEvidence = qc.text;
          }
        }
        const prevQuote = this._lastQuoteUttByLang[qc.bufKey] || null;
        // 2-utterance rolling window (~10s) for quotes split across the 5s cap (strictly same language/engine)
        if (!hit && prevQuote && now - prevQuote.tEnd <= 10.0) {
          const joined = `${prevQuote.text} ${qc.text}`;
          if (mlAlts.length > 0 || joined.trim().split(/\s+/).filter(Boolean).length >= 5) {
            const joinHit = qm.match(joined, qOpts);
            if (joinHit) {
              hit = joinHit;
              qcHit = joinHit;
              usedEvidence = joined;
            }
          }
        }
        const crossChapterWholeHit = Boolean(
          qcHit &&
          qcHit.scope === 'whole_bible' &&
          this.state.bookNum &&
          (qcHit.bookNum !== this.state.bookNum || qcHit.chapter !== this.state.chapter)
        );
        if (crossChapterWholeHit) {
          if (qc === qCandidates[0]) this._lastQuoteUtt = null;
          this._lastQuoteUttByLang[qc.bufKey] = null;
        } else {
          const entryQuote = { text: qc.text, tEnd: now, language: qc.lang };
          if (qc === qCandidates[0]) this._lastQuoteUtt = entryQuote;
          this._lastQuoteUttByLang[qc.bufKey] = entryQuote;
        }
      }

      if (hit) {
        const refKey = `${hit.bookNum}:${hit.chapter}:${hit.verse}`;
        const prevT = this.recentEmits.get(refKey);
        if (prevT === undefined || now - prevT >= this.dedupeSeconds) {
          this.recentEmits.set(refKey, now);

          // Merge neighbouring quoted verses within 15s into a single range card (e.g. Matthew 6:32-33)
          let verseStart = hit.verse;
          let verseEnd = null;
          let replacesRefKey = null;
          const prevQ = this._lastQuoteEmit;
          if (
            prevQ &&
            prevQ.bookNum === hit.bookNum &&
            prevQ.chapter === hit.chapter &&
            now - prevQ.tEmit <= 15.0 &&
            (hit.verse === prevQ.verseEnd + 1 || hit.verse === prevQ.verseStart - 1)
          ) {
            replacesRefKey = `${prevQ.bookNum}:${prevQ.chapter}:${prevQ.verseStart}${prevQ.verseEnd > prevQ.verseStart ? '-' + prevQ.verseEnd : ''}`;
            verseStart = Math.min(prevQ.verseStart, hit.verse);
            verseEnd = Math.max(prevQ.verseEnd, hit.verse);
          }

          this._lastQuoteEmit = {
            bookNum: hit.bookNum,
            chapter: hit.chapter,
            verseStart,
            verseEnd: verseEnd || verseStart,
            tEmit: now,
          };

          // 2-hit quote anchor for unannounced Bible readings: 2 distinct verses in the same chapter within 60s
          // promotes that chapter to the active reading context so subsequent verses & "adutha vaakyam" follow cleanly.
          if (hit.scope === 'whole_bible') {
            const prevWb = this._lastWholeBibleQuote;
            if (
              prevWb &&
              prevWb.bookNum === hit.bookNum &&
              prevWb.chapter === hit.chapter &&
              prevWb.verse !== verseStart &&
              now - prevWb.tEmit <= 60.0 &&
              !this.pinned
            ) {
              this._updateContext({
                book: hit.book,
                bookNum: hit.bookNum,
                chapter: hit.chapter,
                verse: verseEnd || verseStart,
                evidenceText: usedEvidence,
                now,
                forceSwitch: !this.state.bookNum,
              });
            }
            this._lastWholeBibleQuote = {
              bookNum: hit.bookNum,
              book: hit.book,
              chapter: hit.chapter,
              verse: verseStart,
              tEmit: now,
            };
          } else if (this.state.bookNum === hit.bookNum && this.state.chapter === hit.chapter) {
            this.state.verse = verseEnd || verseStart;
            this.state.lastUpdatedAt = now;
          }

          const verseData = this.bibleStore && typeof this.bibleStore.getVerse === 'function'
            ? this.bibleStore.getVerse(hit.bookNum, hit.chapter, verseStart)
            : null;
          events.push({
            type: hit.previewOnly ? 'candidate' : 'confirmed',
            cardType: 'quoted',
            previewOnly: Boolean(hit.previewOnly),
            autoPresentAllowed: Boolean(hit.autoPresentAllowed),
            ...(replacesRefKey ? { replacesRefKey } : {}),
            ref: {
              bookNum: hit.bookNum,
              book: hit.book,
              chapter: hit.chapter,
              verse: verseStart,
              verseEnd,
              verseList: null,
            },
            confidence: hit.confidence,
            reason: hit.scope === 'whole_bible' ? 'quoted_whole_bible' : 'quoted_in_context',
            evidenceText: usedEvidence,
            ...(verseData ? { verseData } : {}),
          });
        }
      }
    } else if (isFinal && this.quoteMatcherEnabled) {
      const qLang = mlAlt ? 'ml' : (input.language || this.language || null);
      const entryQuote = { text: mlAlt || rawText, tEnd: now, language: qLang };
      this._lastQuoteUtt = entryQuote;
      this._lastQuoteUttByLang[qLang || 'en'] = entryQuote;
    }

    // "thirichu varaam" ("let's return"): highlight Return to Anchor in UI; only emit a preview card if a passage noun is present.
    if (isFinal && !explicitOnly) {
      const returnSources = [rawText, ...mlAlts].filter(Boolean).join(' ');
      if (/(?:തിരിച്ചു\s*വരാം|തിരിച്ചു\s*പോകാം|thirichu\s*varaam)/i.test(returnSources)) {
        const anchor = this.getDominantAnchor();
        if (anchor && (anchor.bookNum !== this.state.bookNum || anchor.chapter !== this.state.chapter)) {
          this.lastReturnToAnchorHint = { ...anchor, at: Date.now() };
          const hasPassageNoun = /(?:ഭാഗത്തേക്ക്|ഭാഗത്തേക്കു|ഭാഗത്തിലേക്ക്|വാക്യത്തിലേക്ക്|വാക്യത്തിലേക്കു|അധ്യായത്തിലേക്ക്|അധ്യായത്തിലേക്കു|bhaagathekku|vaakyathilekku|adhyaayathilekku)/i.test(returnSources);
          if (hasPassageNoun && events.length === 0) {
            const prevLen = events.length;
            this._emitEvent(events, {
              isFinal,
              bookNum: anchor.bookNum,
              chapter: anchor.chapter,
              verse: anchor.verse || 1,
              confidence: 0.75,
              reason: 'return_to_anchor',
              evidenceText: returnSources,
              now,
            });
            for (let k = prevLen; k < events.length; k++) {
              events[k].autoPresentAllowed = false;
            }
          }
        }
      }
    }

    return events;
  }

  getDominantAnchor() {
    if (this.pinned && this.pinned.bookNum && this.pinned.chapter) {
      return {
        book: this.pinned.book,
        bookNum: this.pinned.bookNum,
        chapter: this.pinned.chapter,
        verse: 1,
      };
    }
    let bestKey = null;
    let bestCount = 0;
    for (const [k, cnt] of this.anchorHitCounts.entries()) {
      if (cnt > bestCount) {
        bestCount = cnt;
        bestKey = k;
      }
    }
    if (!bestKey || bestCount < 1) return null;
    const [bStr, cStr] = bestKey.split(':');
    const bookNum = Number(bStr);
    const chapter = Number(cStr);
    if (!bookNum || !chapter) return null;
    const book = this.bibleStore?.getBookNames ? this.bibleStore.getBookNames(bookNum)?.englishBook : null;
    return { book: book || `Book ${bookNum}`, bookNum, chapter, verse: 1 };
  }

  /**
   * Hysteresis context updater:
   *  - If pinned, only update verse inside the pinned anchor.
   *  - If no anchor yet, set anchor immediately.
   *  - If same book & chapter (or setting chapter for current anchor book), update anchor directly.
   *  - If different book/chapter:
   *      * Strong switch cue ("turn to", "open to", "book of", "go back to", etc.) without aside cue -> switch anchor immediately.
   *      * Aside / bare cross-reference -> store as provisional; promote to anchor only on 2nd hit within provisionalSeconds.
   */
  _updateContext({ book, bookNum, chapter, verse, evidenceText = '', now, forceSwitch = false }) {
    const st = this.state;
    if (this.provisional && now - this.provisional.startedAt > this.provisionalSeconds) {
      this.provisional = null;
    }

    if (this.pinned) {
      if (this.pinned.bookNum === bookNum && (!this.pinned.chapter || !chapter || this.pinned.chapter === chapter)) {
        if (chapter) st.chapter = chapter;
        if (verse !== undefined) st.verse = verse;
        st.lastUpdatedAt = now;
      }
      return;
    }

    // No anchor yet -> establish anchor immediately
    if (!st.bookNum) {
      st.book = book;
      st.bookNum = bookNum;
      st.chapter = chapter ?? null;
      st.verse = verse ?? null;
      st.lastUpdatedAt = now;
      this.provisional = null;
      if (chapter) {
        const k = `${bookNum}:${chapter}`;
        this.anchorHitCounts.set(k, (this.anchorHitCounts.get(k) || 0) + 1);
      }
      this._syncChapterOwner();
      return;
    }

    // Same book & same chapter (or filling in chapter on current book)
    if (st.bookNum === bookNum && (!chapter || !st.chapter || st.chapter === chapter)) {
      if (chapter) st.chapter = chapter;
      if (verse !== undefined) st.verse = verse;
      st.lastUpdatedAt = now;
      this.provisional = null;
      if (st.chapter) {
        const k = `${bookNum}:${st.chapter}`;
        this.anchorHitCounts.set(k, (this.anchorHitCounts.get(k) || 0) + 1);
      }
      this._syncChapterOwner();
      return;
    }

    // Different book or different chapter while an anchor already exists
    const isAside = ASIDE_CUE_RE.test(evidenceText);
    const anchorDecayed = this._isDecayed(now);
    const isStrongSwitch =
      (forceSwitch && !isAside) ||
      (STRONG_SWITCH_RE.test(evidenceText) && !isAside) ||
      (anchorDecayed && !isAside && Boolean(chapter));
    // Also snap back immediately if returning to an already-established dominant sermon passage (>=3 hits)
    const returningToDominant =
      Boolean(chapter) && (this.anchorHitCounts.get(`${bookNum}:${chapter}`) || 0) >= 3;

    if (isStrongSwitch || returningToDominant) {
      st.book = book;
      st.bookNum = bookNum;
      st.chapter = chapter ?? null;
      st.verse = verse ?? null;
      st.lastUpdatedAt = now;
      this.provisional = null;
      if (chapter) {
        const k = `${bookNum}:${chapter}`;
        this.anchorHitCounts.set(k, (this.anchorHitCounts.get(k) || 0) + 1);
      }
      this._syncChapterOwner();
      return;
    }

    // Provisional side-reference: promote on 2nd SEPARATE utterance (>=1.5s apart) within provisionalSeconds
    const dtProv = this.provisional ? now - this.provisional.startedAt : 0;
    if (
      !isAside &&
      this.provisional &&
      this.provisional.bookNum === bookNum &&
      (!chapter || !this.provisional.chapter || this.provisional.chapter === chapter) &&
      dtProv >= 1.5 &&
      dtProv <= this.provisionalSeconds
    ) {
      st.book = book;
      st.bookNum = bookNum;
      st.chapter = chapter ?? this.provisional.chapter ?? null;
      st.verse = verse ?? null;
      st.lastUpdatedAt = now;
      this.provisional = null;
      this._syncChapterOwner();
      return;
    }

    // First hit of a side-reference -> keep current anchor intact!
    if (!this.provisional || this.provisional.bookNum !== bookNum || dtProv > this.provisionalSeconds) {
      this.provisional = {
        book,
        bookNum,
        chapter: chapter ?? null,
        verse: verse ?? null,
        startedAt: now,
        hits: 1,
      };
    }
  }

  getPinned() {
    return this.pinned ? { ...this.pinned } : null;
  }

  getLastTrace() {
    return this.lastTrace || null;
  }

  getInvariantViolations() {
    return [...this.invariantViolations];
  }

  _recordInvariantViolation(kind, detail) {
    const entry = { kind, ...detail, trace: this.lastTrace || null };
    this.invariantViolations.push(entry);
    if (this.assertInvariants) {
      console.error('[INVARIANT VIOLATION]', JSON.stringify(entry));
    }
  }

  _syncChapterOwner() {
    if (!this.state.bookNum || this.state.chapter == null) {
      this._chapterOwnerBookNum = null;
    } else {
      this._chapterOwnerBookNum = this.state.bookNum;
    }
  }

  pinContext({ bookNum, chapter } = {}) {
    const bNum = Number(bookNum || this.state.bookNum);
    const ch = Number(chapter || this.state.chapter) || null;
    const book = BOOK_BY_NUM.get(bNum);
    if (!book) return null;
    this.pinned = { book: book.name, bookNum: book.num, chapter: ch };
    this.state = {
      book: book.name,
      bookNum: book.num,
      chapter: ch,
      verse: this.state.bookNum === book.num && this.state.chapter === ch ? this.state.verse : null,
      lastUpdatedAt: Date.now() / 1000,
    };
    return { ...this.pinned };
  }

  unpinContext() {
    this.pinned = null;
  }

  getState() {
    return { ...this.state };
  }

  setState({ bookNum, chapter, verse, now }) {
    const book = BOOK_BY_NUM.get(Number(bookNum));
    if (!book) return;
    this.state = {
      book: book.name,
      bookNum: book.num,
      chapter: chapter ? Number(chapter) : null,
      verse: verse ? Number(verse) : null,
      lastUpdatedAt: now ?? Date.now() / 1000,
    };
  }

  _isValidRef(bookNum, chapter, verse) {
    if (!bookNum || !chapter || !verse) return false;
    if (chapter < 1 || verse < 1) return false;
    if (this.bibleStore && typeof this.bibleStore.getVerse === 'function') {
      return Boolean(this.bibleStore.getVerse(bookNum, chapter, verse));
    }
    const maxCh = MAX_CHAPTERS[bookNum] || 0;
    return chapter <= maxCh && verse <= 176;
  }

  _isValidChapter(bookNum, chapter) {
    if (!bookNum || !chapter || chapter < 1) return false;
    if (this.bibleStore && typeof this.bibleStore.getVerse === 'function') {
      return Boolean(this.bibleStore.getVerse(bookNum, chapter, 1));
    }
    return chapter <= (MAX_CHAPTERS[bookNum] || 0);
  }

  _getChapterVerses(bookNum, chapter) {
    const key = `${bookNum}:${chapter}`;
    if (this.chapterCache.has(key)) return this.chapterCache.get(key);
    if (!this.bibleStore || !this.bibleStore.verseMap) return [];

    if (typeof this.bibleStore.init === 'function' && !this.bibleStore.initialized) {
      this.bibleStore.init();
    }

    const list = [];
    for (let v = 1; v <= 176; v++) {
      const entry = this.bibleStore.verseMap.get(`${bookNum}:${chapter}:${v}`);
      if (!entry) {
        if (v > 1) break;
        continue;
      }
      const tok = tokenizeForReading(entry.en || '');
      list.push({
        verseNum: v,
        text: entry.en || '',
        ...tok,
      });
    }
    this.chapterCache.set(key, list);
    return list;
  }

  _isDecayed(now) {
    if (!this.state.lastUpdatedAt) return false;
    return now - this.state.lastUpdatedAt > this.decayMinutes * 60;
  }

  _emitEvent(events, { isFinal, bookNum, chapter, verse, verseEnd, confidence, reason, evidenceText, now }) {
    const book = BOOK_BY_NUM.get(bookNum);
    if (!book) return;
    if (!this._isValidRef(bookNum, chapter, verse)) {
      this._recordInvariantViolation('invalid_ref_attempted', { bookNum, chapter, verse, reason, evidenceText });
      return;
    }
    if (verseEnd && (verseEnd <= verse || !this._isValidRef(bookNum, chapter, verseEnd))) {
      verseEnd = undefined;
    }
    // Runtime invariant: context-only emissions must never use a chapter owned by a different book
    if (
      (reason === 'context_verse' || reason === 'reading_follower') &&
      this._chapterOwnerBookNum != null &&
      this._chapterOwnerBookNum !== bookNum &&
      !(this.provisional && this.provisional.bookNum === bookNum && this.provisional.chapter === chapter)
    ) {
      this._recordInvariantViolation('cross_book_chapter_carryover', {
        emittedBookNum: bookNum,
        chapterOwnerBookNum: this._chapterOwnerBookNum,
        chapter,
        verse,
        reason,
        evidenceText,
      });
      return;
    }

    const eventType = isFinal ? 'confirmed' : 'candidate';
    const refKey = `${bookNum}:${chapter}:${verse}${verseEnd ? '-' + verseEnd : ''}`;
    const prev = this.recentEmits.get(refKey);

    if (this.smartDedupe && isFinal) {
      // Suppress repeat ONLY if currently live in VerseVIEW or already top card in queue
      if (refKey === this.liveRefKey || refKey === this.topQueueRefKey) {
        return;
      }
    } else if (prev && now - prev.at < this.dedupeSeconds) {
      // Allow promoting candidate -> confirmed on final text, otherwise suppress duplicate
      if (!(prev.type === 'candidate' && eventType === 'confirmed')) {
        return;
      }
    }

    this.recentEmits.set(refKey, { type: eventType, at: now });
    if (isFinal) {
      this.topQueueRefKey = refKey;
    }

    // Clean stale dedupe entries periodically
    if (this.recentEmits.size > 100) {
      for (const [k, v] of this.recentEmits) {
        if (now - v.at >= this.dedupeSeconds) this.recentEmits.delete(k);
      }
    }

    const ref = {
      book: book.name,
      bookNum,
      chapter,
      verse,
    };
    if (verseEnd) ref.verseEnd = verseEnd;

    let verseData = null;
    if (this.bibleStore && typeof this.bibleStore.getVerse === 'function') {
      verseData = this.bibleStore.getVerse(bookNum, chapter, verse);
    }

    events.push({
      type: eventType,
      ref,
      confidence: Math.round(confidence * 100) / 100,
      reason,
      evidenceText,
      ...(verseData ? { verseData } : {}),
    });
  }

  /**
   * Process an incoming transcript event.
   * @param {{ type?: 'partial'|'final', text: string, tStart?: number, tEnd?: number }} input
   * @returns {Array<object>} emitted reference events
   */
  process(input) {
    if (this.parserMode === 'v2') {
      return this._processV2(input);
    }

    const type = input.type || 'final';
    const isFinal = type === 'final';
    const explicitOnly = Boolean(input.explicitOnly);
    const rawText = String(input.text || '').trim();
    const now = input.tEnd ?? input.tStart ?? Date.now() / 1000;

    if (!rawText) return [];

    // Prune rolling window older than windowSeconds
    this.window = this.window.filter((item) => now - item.tEnd <= this.windowSeconds);

    const currentTokens = normalizeForParsing(rawText);

    // Combine tail of rolling window (last ~12 tokens) with current tokens to catch boundary splits
    const tailTokens = [];
    for (let i = Math.max(0, this.window.length - 3); i < this.window.length; i++) {
      tailTokens.push(...this.window[i].tokens);
    }
    const boundaryStart = Math.max(0, tailTokens.length - 12);
    const combinedTokens = [...tailTokens.slice(boundaryStart), ...currentTokens];
    const currentOffset = combinedTokens.length - currentTokens.length;

    const events = [];

    // Parse references from current tokens first; if nothing explicit found, also check boundary-spanning tokens
    const foundDirect = this._parseTokens(currentTokens, {
      isFinal,
      now,
      evidenceText: rawText,
      events,
      commitState: isFinal,
      explicitOnly,
    });

    if (!explicitOnly && !foundDirect && currentOffset > 0 && currentTokens.length > 0) {
      // Check for references that specifically span across the boundary (start < currentOffset && end >= currentOffset)
      this._parseTokens(combinedTokens, {
        isFinal,
        now,
        evidenceText: rawText,
        events,
        commitState: isFinal,
        mustSpanIndex: currentOffset,
        explicitOnly,
      });
    }

    // Reading follower: when {book, chapter} is active and no explicit/context ref was emitted
    if (
      !explicitOnly &&
      this.followReading &&
      events.length === 0 &&
      this.state.bookNum &&
      this.state.chapter
    ) {
      this._runReadingFollower(rawText, { isFinal, now, events });
    }

    // Append to rolling window on final
    if (isFinal) {
      this.window.push({
        text: rawText,
        tokens: currentTokens,
        tStart: input.tStart ?? now,
        tEnd: now,
      });
    }

    if (this.parserMode === 'shadow') {
      const v2 = this._ensureV2();
      const shadowRes = v2.processEvent({
        type,
        text: rawText,
        rawText: input.rawText || null,
        tStart: input.tStart ?? now,
        tEnd: now,
        contextState: { ...this.state },
        provisional: this.provisional ? { ...this.provisional } : null,
        explicitOnly,
      });
      const v1Refs = events.map((e) => `${e.ref.book} ${e.ref.chapter}:${e.ref.verse}${e.ref.verseEnd ? '-' + e.ref.verseEnd : ''}`);
      const v2Refs = shadowRes.winners.map((w) => `${w.book} ${w.chapter}:${w.verse}${w.verseEnd ? '-' + w.verseEnd : ''}`);
      if (JSON.stringify(v1Refs) !== JSON.stringify(v2Refs)) {
        this.shadowDiffs.push({ t: now, text: rawText, v1: v1Refs, v2: v2Refs, parseMs: shadowRes.parseMs });
      }
    }

    return events;
  }

  /**
   * Scan normalized tokens for Bible references and update state machine.
   * Returns true if any reference or context update was matched.
   */
  _parseTokens(tokens, { isFinal, now, evidenceText, events, commitState, mustSpanIndex = null, explicitOnly = false }) {
    let matchedAny = false;
    // Work on a local copy of state for partial hypotheses so partials don't corrupt finalized state
    const st = commitState ? this.state : { ...this.state };
    const decayed = this._isDecayed(now);
    const ctxPenalty = decayed ? 0.12 : 0;

    const spansBoundary = (startIdx, endIdx) =>
      mustSpanIndex === null || (startIdx < mustSpanIndex && endIdx >= mustSpanIndex);

    let i = 0;
    while (i < tokens.length) {
      // 0. Inverted phrasing:
      //    a) "verse(s) <V>[-<V2>] of|in|from <Book> [chapter] <C>" -> e.g. "verse 2 of Genesis chapter 1"
      //    b) "verse(s) <V>[-<V2>] of|in|from chapter <C>" (using active book context) -> e.g. "verse 16 to 17 from chapter 1"
      if (
        (tokens[i] === 'verse' || tokens[i] === 'verses') &&
        (tokens[i + 2] === 'of' || tokens[i + 2] === 'in' || tokens[i + 2] === 'from')
      ) {
        const vm = /^(\d{1,3})(?:-(\d{1,3}))?$/.exec(tokens[i + 1] || '');
        if (vm) {
          // 0b: "verse(s) <V>[-<V2>] from|of|in chapter <C>" with active st.bookNum
          if (
            !explicitOnly &&
            st.bookNum &&
            (tokens[i + 3] === 'chapter' || tokens[i + 3] === 'ch') &&
            /^\d{1,3}$/.test(tokens[i + 4] || '')
          ) {
            const ch = Number(tokens[i + 4]);
            const vs = Number(vm[1]);
            const vsEnd = vm[2] ? Number(vm[2]) : undefined;
            if (spansBoundary(i, i + 4) && this._isValidRef(st.bookNum, ch, vs)) {
              if (!this.pinned || !this.pinned.chapter || this.pinned.chapter === ch) {
                st.chapter = ch;
                st.verse = vs;
                st.lastUpdatedAt = now;
              }
              matchedAny = true;
              this._emitEvent(events, {
                isFinal,
                bookNum: st.bookNum,
                chapter: ch,
                verse: vs,
                verseEnd: vsEnd,
                confidence: Math.max(0.65, 0.88 - ctxPenalty),
                reason: 'context_chapter_verse',
                evidenceText,
                now,
              });
              i += 5;
              continue;
            }
          }

          let invBook = null;
          let invSpan = 0;
          const bIdx = i + 3;
          if (
            (tokens[bIdx] === '1' || tokens[bIdx] === '2' || tokens[bIdx] === '3') &&
            bIdx + 1 < tokens.length
          ) {
            const hit = matchBookToken(tokens[bIdx + 1], Number(tokens[bIdx]));
            if (hit) { invBook = hit; invSpan = 2; }
          }
          if (!invBook && bIdx < tokens.length) {
            const hit = matchBookToken(tokens[bIdx], 0);
            if (hit) { invBook = hit; invSpan = 1; }
          }
          if (invBook) {
            let chIdx = bIdx + invSpan;
            if (tokens[chIdx] === 'chapter' || tokens[chIdx] === 'ch') chIdx++;
            const chTok = tokens[chIdx] || '';
            if (/^\d{1,3}$/.test(chTok)) {
              const ch = Number(chTok);
              const vs = Number(vm[1]);
              const vsEnd = vm[2] ? Number(vm[2]) : undefined;
              if (spansBoundary(i, chIdx) && this._isValidRef(invBook.book.num, ch, vs)) {
                if (explicitOnly && invBook.isFuzzy) {
                  i = chIdx + 1;
                  continue;
                }
                if (commitState) {
                  this._updateContext({
                    book: invBook.book.name,
                    bookNum: invBook.book.num,
                    chapter: ch,
                    verse: vs,
                    evidenceText,
                    now,
                  });
                }
                matchedAny = true;
                this._emitEvent(events, {
                  isFinal,
                  bookNum: invBook.book.num,
                  chapter: ch,
                  verse: vs,
                  verseEnd: vsEnd,
                  confidence: invBook.isFuzzy ? 0.88 : 0.95,
                  reason: invBook.isFuzzy ? 'explicit_fuzzy' : 'explicit',
                  evidenceText,
                  now,
                });
                i = chIdx + 1;
                continue;
              }
            }
          }
        }
      }

      // 1. Check multi-word "song of solomon" / "song of songs"
      let bookHit = null;
      let bookSpan = 0;
      let bookStart = i;

      if (
        tokens[i] === 'song' &&
        tokens[i + 1] === 'of' &&
        (tokens[i + 2] === 'solomon' || tokens[i + 2] === 'songs')
      ) {
        bookHit = { book: BOOK_BY_NUM.get(22), isFuzzy: false, guarded: false, score: 1.0 };
        bookSpan = 3;
      } else if (
        (tokens[i] === '1' || tokens[i] === '2' || tokens[i] === '3') &&
        i + 1 < tokens.length
      ) {
        const pNum = Number(tokens[i]);
        const hit = matchBookToken(tokens[i + 1], pNum);
        if (hit) {
          bookHit = hit;
          bookSpan = 2;
        }
      }

      if (!bookHit) {
        const hit = matchBookToken(tokens[i], 0);
        if (hit) {
          bookHit = hit;
          bookSpan = 1;
        } else {
          // If a bare numbered-book base ("Corinthians", "Peter", "Timothy", "Kings") is spoken
          // while a numbered version of that book is active or provisional, resolve to it.
          const candNum =
            (this.provisional && this.provisional.bookNum) || st.bookNum || null;
          const candBook = candNum ? BOOK_BY_NUM.get(candNum) : null;
          if (candBook && candBook.prefixNum) {
            const numHit = matchBookToken(tokens[i], candBook.prefixNum);
            if (numHit && numHit.book.num === candBook.num) {
              bookHit = numHit;
              bookSpan = 1;
            }
          }
        }
      }

      if (bookHit) {
        const nextIdx = i + bookSpan;
        const parsedAfter = this._parseChapterVerseAfterBook(tokens, nextIdx, bookHit.book);
        const hasFollowingCue = parsedAfter !== null;
        const hasPrecCue = hasPrecedingCue(tokens, bookStart);

        // Collision guard: guarded books & all fuzzy matches require a preceding OR following cue.
        // Exception: numbered books (e.g. "First Kings" standalone or "First Kings is when Lord...")
        // are unambiguous Bible book names in spoken English.
        const isStandaloneNumberedBook =
          !bookHit.isFuzzy && Boolean(bookHit.book.prefixNum) && tokens.length <= 3;
        const hasNumberedSermonCue =
          !bookHit.isFuzzy &&
          bookHit.book.prefixNum &&
          (isStandaloneNumberedBook ||
            tokens[bookStart - 1] === 'in' ||
            tokens[bookStart - 1] === 'from' ||
            /\b(chapter|verse|verses|lord|god|jesus|bible|scripture|paul|peter|john)\b/i.test(evidenceText));
        if (bookHit.guarded && !hasFollowingCue && !hasPrecCue && !hasNumberedSermonCue) {
          i++;
          continue;
        }

        const endIdx = parsedAfter ? parsedAfter.nextIdx - 1 : nextIdx - 1;
        if (!spansBoundary(bookStart, endIdx)) {
          i = parsedAfter ? parsedAfter.nextIdx : nextIdx;
          continue;
        }

        if (parsedAfter && parsedAfter.chapter && parsedAfter.verse) {
          // Full explicit reference: BOOK CH:VS[-VS2]
          if (explicitOnly && bookHit.isFuzzy) {
            i = parsedAfter.nextIdx;
            continue;
          }
          if (commitState) {
            this._updateContext({
              book: bookHit.book.name,
              bookNum: bookHit.book.num,
              chapter: parsedAfter.chapter,
              verse: parsedAfter.verse,
              evidenceText,
              now,
            });
          }
          matchedAny = true;

          const conf = bookHit.isFuzzy ? 0.88 : 0.95;
          this._emitEvent(events, {
            isFinal,
            bookNum: bookHit.book.num,
            chapter: parsedAfter.chapter,
            verse: parsedAfter.verse,
            verseEnd: parsedAfter.verseEnd,
            confidence: conf,
            reason: bookHit.isFuzzy ? 'explicit_fuzzy' : 'explicit',
            evidenceText,
            now,
          });
          i = parsedAfter.nextIdx;
          continue;
        }

        if (parsedAfter && parsedAfter.chapter && !parsedAfter.verse) {
          // Book + Chapter only -> update via hysteresis
          if (this._isValidChapter(bookHit.book.num, parsedAfter.chapter)) {
            if (commitState) {
              this._updateContext({
                book: bookHit.book.name,
                bookNum: bookHit.book.num,
                chapter: parsedAfter.chapter,
                verse: null,
                evidenceText,
                now,
              });
            }
            matchedAny = true;
            i = parsedAfter.nextIdx;
            continue;
          }
        }

        if (hasPrecCue || hasNumberedSermonCue) {
          // Book-only mention with explicit cue ("book of John", "First Kings") -> update via hysteresis
          // Standalone numbered book ("First Kings") is an explicit topic switch
          if (commitState) {
            this._updateContext({
              book: bookHit.book.name,
              bookNum: bookHit.book.num,
              chapter: bookHit.book.singleChapter ? 1 : null,
              verse: null,
              evidenceText,
              now,
              forceSwitch: isStandaloneNumberedBook,
            });
          }
          matchedAny = true;
          i = nextIdx;
          continue;
        }
      }

      // 2. Context-dependent patterns (only when st.bookNum is active and not explicitOnly)
      if (!explicitOnly && st.bookNum) {
        // 2a. Explicit CH:VS[-VS2] (e.g. "he says in 1:10" or "3:16-18")
        const chVsMatch = /^(\d{1,3}):(\d{1,3})(?:-(\d{1,3}))?$/.exec(tokens[i]);
        if (chVsMatch && spansBoundary(i, i)) {
          const ch = Number(chVsMatch[1]);
          const vs = Number(chVsMatch[2]);
          const vsEnd = chVsMatch[3] ? Number(chVsMatch[3]) : undefined;
          if (this._isValidRef(st.bookNum, ch, vs)) {
            st.chapter = ch;
            st.verse = vs;
            st.lastUpdatedAt = now;
            matchedAny = true;
            this._emitEvent(events, {
              isFinal,
              bookNum: st.bookNum,
              chapter: ch,
              verse: vs,
              verseEnd: vsEnd,
              confidence: Math.max(0.65, 0.88 - ctxPenalty),
              reason: 'context_ch_vs',
              evidenceText,
              now,
            });
            i++;
            continue;
          }
        }

        // 2b. "chapter CH [verse(s) VS[-VS2]]" or "chapter CH VS[-VS2]" (e.g. "chapter 6 31")
        if ((tokens[i] === 'chapter' || tokens[i] === 'ch') && /^\d{1,3}$/.test(tokens[i + 1] || '')) {
          const ch = Number(tokens[i + 1]);
          if (this._isValidChapter(st.bookNum, ch)) {
            let nextI = i + 2;
            let vs = null;
            let vsEnd;
            if (
              (tokens[nextI] === 'verse' || tokens[nextI] === 'verses' || tokens[nextI] === 'v') &&
              /^(\d{1,3})(?:-(\d{1,3}))?$/.test(tokens[nextI + 1] || '')
            ) {
              const vm = /^(\d{1,3})(?:-(\d{1,3}))?$/.exec(tokens[nextI + 1]);
              vs = Number(vm[1]);
              vsEnd = vm[2] ? Number(vm[2]) : undefined;
              nextI += 2;
            } else if (/^(\d{1,3})(?:-(\d{1,3}))?$/.test(tokens[nextI] || '')) {
              const vm = /^(\d{1,3})(?:-(\d{1,3}))?$/.exec(tokens[nextI]);
              const candVs = Number(vm[1]);
              if (this._isValidRef(st.bookNum, ch, candVs)) {
                vs = candVs;
                vsEnd = vm[2] ? Number(vm[2]) : undefined;
                nextI += 1;
              }
            }
            if (spansBoundary(i, nextI - 1)) {
              st.chapter = ch;
              st.verse = vs;
              st.lastUpdatedAt = now;
              matchedAny = true;
              if (vs && this._isValidRef(st.bookNum, ch, vs)) {
                this._emitEvent(events, {
                  isFinal,
                  bookNum: st.bookNum,
                  chapter: ch,
                  verse: vs,
                  verseEnd: vsEnd,
                  confidence: Math.max(0.65, 0.88 - ctxPenalty),
                  reason: 'context_chapter_verse',
                  evidenceText,
                  now,
                });
              }
              i = nextI;
              continue;
            }
          }
        }

        // 2c. "verse(s) VS[-VS2]" (defaults to chapter 1 if book is active without chapter)
        if (
          (tokens[i] === 'verse' || tokens[i] === 'verses' || tokens[i] === 'v') &&
          /^(\d{1,3})(?:-(\d{1,3}))?$/.test(tokens[i + 1] || '')
        ) {
          // If an early endpoint just split "<Book> <Ch>:<V>" | "and verse <V2>" within 3s, continue the provisional ref
          const isImmediateAndContinuation =
            i === 1 &&
            tokens[0] === 'and' &&
            this.provisional &&
            this.provisional.bookNum &&
            this.provisional.chapter &&
            now - this.provisional.startedAt <= 3.0;
          const targetBookNum = isImmediateAndContinuation ? this.provisional.bookNum : st.bookNum;
          const targetBook = BOOK_BY_NUM.get(targetBookNum);
          const ch = isImmediateAndContinuation
            ? this.provisional.chapter
            : (st.chapter || (targetBook && targetBook.singleChapter ? 1 : null));
          if (!ch) {
            i += 2;
            continue;
          }
          const vm = /^(\d{1,3})(?:-(\d{1,3}))?$/.exec(tokens[i + 1]);
          const vs = Number(vm[1]);
          const vsEnd = vm[2] ? Number(vm[2]) : undefined;
          if (spansBoundary(i, i + 1) && this._isValidRef(targetBookNum, ch, vs)) {
            if (!isImmediateAndContinuation) {
              st.chapter = ch;
              st.verse = vs;
              st.lastUpdatedAt = now;
            }
            matchedAny = true;
            this._emitEvent(events, {
              isFinal,
              bookNum: targetBookNum,
              chapter: ch,
              verse: vs,
              verseEnd: vsEnd,
              confidence: Math.max(0.65, 0.85 - ctxPenalty),
              reason: 'context_verse',
              evidenceText,
              now,
            });
            i += 2;
            continue;
          }
        }

        // 2d. "next verse" / "previous verse"
        if (st.chapter && st.verse && tokens[i] === 'next' && tokens[i + 1] === 'verse') {
          const nextVs = st.verse + 1;
          if (spansBoundary(i, i + 1) && this._isValidRef(st.bookNum, st.chapter, nextVs)) {
            st.verse = nextVs;
            st.lastUpdatedAt = now;
            matchedAny = true;
            this._emitEvent(events, {
              isFinal,
              bookNum: st.bookNum,
              chapter: st.chapter,
              verse: nextVs,
              confidence: Math.max(0.65, 0.85 - ctxPenalty),
              reason: 'context_next_verse',
              evidenceText,
              now,
            });
            i += 2;
            continue;
          }
        }

        if (st.chapter && st.verse && st.verse > 1 && tokens[i] === 'previous' && tokens[i + 1] === 'verse') {
          const prevVs = st.verse - 1;
          if (spansBoundary(i, i + 1) && this._isValidRef(st.bookNum, st.chapter, prevVs)) {
            st.verse = prevVs;
            st.lastUpdatedAt = now;
            matchedAny = true;
            this._emitEvent(events, {
              isFinal,
              bookNum: st.bookNum,
              chapter: st.chapter,
              verse: prevVs,
              confidence: Math.max(0.65, 0.85 - ctxPenalty),
              reason: 'context_prev_verse',
              evidenceText,
              now,
            });
            i += 2;
            continue;
          }
        }

        // 2e. Range continuation after early endpoint: e.g. "John 3:16" | "to 18" / "through verse 18"
        if (
          i === 0 &&
          st.chapter &&
          st.verse &&
          st.lastUpdatedAt !== null &&
          now - st.lastUpdatedAt <= 6 &&
          (tokens[0] === 'to' || tokens[0] === 'through' || tokens[0] === 'thru')
        ) {
          let endIdxTok = 1;
          if (tokens[1] === 'verse' || tokens[1] === 'verses' || tokens[1] === 'v') endIdxTok = 2;
          if (/^\d{1,3}$/.test(tokens[endIdxTok] || '')) {
            const vEnd = Number(tokens[endIdxTok]);
            if (vEnd > st.verse && vEnd - st.verse <= 30 && this._isValidRef(st.bookNum, st.chapter, vEnd)) {
              st.lastUpdatedAt = now;
              matchedAny = true;
              this._emitEvent(events, {
                isFinal,
                bookNum: st.bookNum,
                chapter: st.chapter,
                verse: st.verse,
                verseEnd: vEnd,
                confidence: Math.max(0.75, 0.88 - ctxPenalty),
                reason: 'context_range_continuation',
                evidenceText,
                now,
              });
              i = endIdxTok + 1;
              continue;
            }
          }
        }
      }

      i++;
    }

    return matchedAny;
  }

  /**
   * Parse chapter and optional verse/range immediately following a book name.
   * Returns { chapter, verse?, verseEnd?, nextIdx } or null if no numeric/chapter cue follows.
   */
  _parseChapterVerseAfterBook(tokens, idx, book) {
    if (idx >= tokens.length) return null;
    let j = idx;

    // Single-chapter book: "Jude verse 4" or "Jude 4" or "Jude 4-6"
    if (book.singleChapter) {
      if (tokens[j] === 'verse' || tokens[j] === 'verses' || tokens[j] === 'v') {
        const vm = /^(\d{1,3})(?:-(\d{1,3}))?$/.exec(tokens[j + 1] || '');
        if (vm) {
          return {
            chapter: 1,
            verse: Number(vm[1]),
            verseEnd: vm[2] ? Number(vm[2]) : undefined,
            nextIdx: j + 2,
          };
        }
      }
      const direct = /^(\d{1,3})(?:-(\d{1,3}))?$/.exec(tokens[j] || '');
      if (direct && !/^1:/.test(tokens[j])) {
        return {
          chapter: 1,
          verse: Number(direct[1]),
          verseEnd: direct[2] ? Number(direct[2]) : undefined,
          nextIdx: j + 1,
        };
      }
    }

    // Allow short verbal bridge between book and explicit "chapter"/"ch"/CH:VS
    // e.g. "In Job it says in chapter 1 verse 7", "Luke says in chapter 5 7"
    const BRIDGE_WORDS = new Set(['it', 'he', 'says', 'said', 'writes', 'wrote', 'tells', 'us', 'in', 'at']);
    let bj = j;
    while (bj < tokens.length && bj - j < 4 && BRIDGE_WORDS.has(tokens[bj])) {
      bj++;
    }
    if (bj > j && (tokens[bj] === 'chapter' || tokens[bj] === 'ch' || /^\d{1,3}:\d{1,3}/.test(tokens[bj] || ''))) {
      j = bj;
    }

    // Optional "chapter" / "ch"
    const hadChapterWord = tokens[j] === 'chapter' || tokens[j] === 'ch';
    if (hadChapterWord) j++;

    const tok = tokens[j] || '';

    // Form A: CH:VS[-VS2] (e.g. "3:16", "13:4-7")
    const colonMatch = /^(\d{1,3}):(\d{1,3})(?:-(\d{1,3}))?$/.exec(tok);
    if (colonMatch) {
      const ch = Number(colonMatch[1]);
      const vs = Number(colonMatch[2]);
      const vsEnd = colonMatch[3] ? Number(colonMatch[3]) : undefined;
      if (this._isValidRef(book.num, ch, vs)) {
        return { chapter: ch, verse: vs, verseEnd: vsEnd, nextIdx: j + 1 };
      }
      return null;
    }

    // Form A2: Whisper hyphenated shorthand "<Book> <CH>-<VS>" (e.g. "1 Thessalonians 1-2" for spoken "1 2")
    if (!hadChapterWord) {
      const hyphenChVs = /^(\d{1,3})-(\d{1,3})$/.exec(tok);
      if (hyphenChVs) {
        const ch = Number(hyphenChVs[1]);
        const vs = Number(hyphenChVs[2]);
        if (this._isValidRef(book.num, ch, vs)) {
          return { chapter: ch, verse: vs, nextIdx: j + 1 };
        }
      }
    }

    // Form A3: Fused digits from rapid speech when number exceeds book's max chapters
    //   e.g. "Isaiah 96" -> Isaiah 9:6, "Mark 1332" -> Mark 13:32, "John 316" -> John 3:16
    if (!hadChapterWord && /^\d{2,4}$/.test(tok) && !this._isValidChapter(book.num, Number(tok))) {
      const splitPositions = tok.length === 4 ? [2] : tok.length === 3 ? [2, 1] : [1];
      for (const pos of splitPositions) {
        const chStr = tok.slice(0, pos);
        const vsStr = tok.slice(pos);
        if (vsStr.startsWith('0')) continue;
        const ch = Number(chStr);
        const vs = Number(vsStr);
        if (this._isValidRef(book.num, ch, vs)) {
          return { chapter: ch, verse: vs, nextIdx: j + 1 };
        }
      }
    }

    // Form B: CH [verse(s) VS[-VS2]] or CH VS[-VS2]
    if (/^\d{1,3}$/.test(tok)) {
      const ch = Number(tok);
      if (!this._isValidChapter(book.num, ch)) return null;
      j++;

      // Skip optional "and" before "verse" (e.g. "chapter 3 and verse 16")
      if (tokens[j] === 'and' && (tokens[j + 1] === 'verse' || tokens[j + 1] === 'verses')) {
        j++;
      }

      // Explicit "verse" / "verses" / "v"
      if (tokens[j] === 'verse' || tokens[j] === 'verses' || tokens[j] === 'v') {
        const vm = /^(\d{1,3})(?:-(\d{1,3}))?$/.exec(tokens[j + 1] || '');
        if (vm) {
          const vs = Number(vm[1]);
          const vsEnd = vm[2] ? Number(vm[2]) : undefined;
          if (this._isValidRef(book.num, ch, vs)) {
            return { chapter: ch, verse: vs, verseEnd: vsEnd, nextIdx: j + 2 };
          }
        }
      }

      // Bare verse number or range: "1 Corinthians 13 4-7" or "John 3 16"
      const bareVs = /^(\d{1,3})(?:-(\d{1,3}))?$/.exec(tokens[j] || '');
      if (bareVs) {
        const vs = Number(bareVs[1]);
        const vsEnd = bareVs[2] ? Number(bareVs[2]) : undefined;
        if (this._isValidRef(book.num, ch, vs)) {
          return { chapter: ch, verse: vs, verseEnd: vsEnd, nextIdx: j + 1 };
        }
      }

      // Chapter only
      return { chapter: ch, verse: null, nextIdx: j };
    }

    return null;
  }

  /**
   * Chapter-constrained Reading Follower:
   * Aligns live transcript against ONLY the verses of the active (bookNum, chapter).
   */
  _runReadingFollower(rawText, { isFinal, now, events }) {
    const verses = this._getChapterVerses(this.state.bookNum, this.state.chapter);
    if (verses.length === 0) return;

    const utt = tokenizeForReading(rawText);
    if (utt.content.length < 2) return;

    let best = null;
    let secondBestScore = 0;

    for (const v of verses) {
      if (v.content.length === 0) continue;

      let matchedContent = 0;
      for (const w of utt.contentSet) {
        if (v.contentSet.has(w)) {
          matchedContent++;
        } else if (w.length >= 6) {
          // 1-edit tolerance for minor ASR typos on longer words
          for (const vw of v.content) {
            if (Math.abs(vw.length - w.length) <= 1 && levenshtein(w, vw) <= 1) {
              matchedContent += 0.85;
              break;
            }
          }
        }
      }

      if (matchedContent < 2) continue;

      let bigramHits = 0;
      for (const bg of utt.bigrams) {
        if (v.bigrams.has(bg)) bigramHits++;
      }

      const uttCov = matchedContent / utt.contentSet.size;
      const verseCov = matchedContent / v.contentSet.size;
      let score =
        0.48 * Math.max(uttCov, verseCov) +
        0.32 * Math.min(uttCov, verseCov) +
        Math.min(0.25, bigramHits * 0.08);

      // Gentle sequential bias when reading in order
      if (this.state.verse) {
        if (v.verseNum === this.state.verse + 1) score += 0.06;
        else if (v.verseNum === this.state.verse) score += 0.02;
        else if (v.verseNum > this.state.verse && v.verseNum <= this.state.verse + 3) score += 0.03;
      }

      // Thresholds:
      // - Standard verse: >= 3 matched content words and score >= 0.42
      // - Very short verse (<= 3 content words, e.g. "Jesus wept"): all content words matched & bigram >= 1
      const passes =
        (matchedContent >= 3 && score >= 0.42) ||
        (v.contentSet.size <= 3 && matchedContent >= v.contentSet.size && bigramHits >= 1 && uttCov >= 0.4);

      if (passes) {
        if (!best || score > best.score) {
          if (best) secondBestScore = Math.max(secondBestScore, best.score);
          best = { verseNum: v.verseNum, score, matchedContent, bigramHits };
        } else {
          secondBestScore = Math.max(secondBestScore, score);
        }
      }
    }

    if (!best) return;

    // Require clear winner if multiple verses have nearly identical low scores
    if (best.score < 0.55 && best.score - secondBestScore < 0.04) return;

    if (isFinal) {
      this.state.verse = best.verseNum;
      this.state.lastUpdatedAt = now;
    }

    const conf = Math.min(0.92, Math.max(0.80, 0.72 + best.score * 0.22));
    this._emitEvent(events, {
      isFinal,
      bookNum: this.state.bookNum,
      chapter: this.state.chapter,
      verse: best.verseNum,
      confidence: conf,
      reason: 'reading_follower',
      evidenceText: rawText,
      now,
    });
  }
}

module.exports = {
  ContextEngine,
  BOOKS,
  BOOK_BY_NUM,
  normalizeForParsing,
  doubleMetaphone,
  jaroWinkler,
  matchBookToken,
};
