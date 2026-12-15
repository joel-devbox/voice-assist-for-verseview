'use strict';

/**
 * Malayalam Manglish number extension for Voice Assist for VerseVIEW.
 *
 * Problem: lib/refparse/malayalam.js MANGLISH_NUM_MAP only covers 1-10
 * (onnu..pathu). Malayalam ASR output is usually Malayalam script (handled
 * by parseMalayalamNumber 1..176), but Manglish transcripts - from bilingual
 * services, transliterated English, or future Manglish ASR modes - need the
 * full range: teens, tens, joined compounds (irupathimoonnu = 23), hundreds
 * (nootti + tail = 101..176), and ordinals (-aam / -aamathe).
 *
 * This module is standalone CommonJS with the same value shape as the
 * existing map: { value, isOrd }.
 *
 * Merge instructions for lib/refparse/malayalam.js:
 *   1. Paste the tables + parseManglishNumber below into malayalam.js
 *      (or require this file from it).
 *   2. In parseMalayalamNumber(), replace the non-script branch:
 *        return MANGLISH_NUM_MAP.get(tok.toLowerCase()) || null;
 *      with:
 *        return parseManglishNumber(tok);
 *   3. For multi-token hundreds ("nootti pathinanchu" = 115), call
 *      parseManglishNumberPhrase(tokens, i) from the tagger's number
 *      handling; it returns { value, isOrd, consumed } or null.
 *
 * Transliterated English numbers (IndicConformer writes English speech in
 * Malayalam script): TRANSLITERATED_EN_NUMBERS maps വൺ/ടു/ത്രീ... and the
 * Latin spellings van/tu/thri... Merge into ML_EXACT_NUM_MAP if code-mixed
 * fixtures show they are needed. Seed values - verify against real logs.
 */

const UNITS = new Map([
  ['onn', 1], ['onnu', 1],
  ['rand', 2], ['randu', 2],
  ['moon', 3], ['moonnu', 3], ['moonn', 3],
  ['naalu', 4], ['nalu', 4], ['naal', 4],
  ['anchu', 5], ['anju', 5], ['anch', 5],
  ['aaru', 6], ['aar', 6], ['aru', 6],
  ['ezhu', 7], ['ezh', 7],
  ['ettu', 8], ['ett', 8],
  ['onpathu', 9], ['ompathu', 9], ['onpath', 9],
]);

const TEENS = new Map([
  ['pathu', 10], ['path', 10],
  ['pathinonn', 11], ['pathinonnu', 11], ['pathinon', 11],
  ['panthrandu', 12], ['pathirandu', 12], ['panthrand', 12],
  ['pathimoonn', 13], ['pathimoonnu', 13], ['pathimoon', 13],
  ['pathinaalu', 14], ['pathinalu', 14], ['pathinaal', 14],
  ['pathinanchu', 15], ['pathinanju', 15], ['pathinanch', 15],
  ['pathinaaru', 16], ['pathinaar', 16],
  ['pathinezhu', 17],
  ['pathinettu', 18],
  ['pathonpathu', 19], ['pathompathu', 19], ['pathonpath', 19],
]);

const TENS = new Map([
  ['irupathu', 20], ['irupath', 20],
  ['muppathu', 30], ['muppath', 30],
  ['nalpathu', 40], ['nalpath', 40], ['naalpathu', 40],
  ['anpathu', 50], ['anpath', 50], ['ampathu', 50],
  ['arupathu', 60], ['arupath', 60],
  ['ezhupathu', 70], ['ezhupath', 70],
  ['enpathu', 80], ['enpath', 80],
  ['thonnooru', 90], ['thonnoor', 90], ['thonnuru', 90],
  ['nooru', 100], ['noor', 100],
]);

// Joined-compound tens prefixes: irupathi+moonnu = 23, ezhupathi+yanchu = 75.
const TENS_PREFIXES = [
  ['irupathi', 20], ['irupath', 20],
  ['muppathi', 30], ['muppath', 30],
  ['nalpathi', 40], ['naalpathi', 40], ['nalpath', 40],
  ['anpathi', 50], ['ampathi', 50], ['anpath', 50],
  ['arupathi', 60], ['arupath', 60],
  ['ezhupathi', 70], ['ezhupath', 70],
  ['enpathi', 80], ['enpath', 80],
  ['thonnootti', 90], ['thonnoott', 90],
];

// Hundred prefixes: nootti = 100 as a prefix token; joined nootti+tail.
const HUNDRED_PREFIXES = ['noottiy', 'noottip', 'nootti', 'noott'];

const ORDINAL_SUFFIXES = ['aamathe', 'amaathe', 'aamath', 'amathe', 'aam', 'am'];

// Exact ordinal words already in the repo map (kept for compatibility).
const EXACT_ORDINALS = new Map([
  ['onnam', 1], ['randam', 2], ['moonnam', 3], ['naalam', 4], ['ancham', 5],
  ['aaram', 6], ['ezham', 7], ['ettam', 8], ['onpatham', 9], ['patham', 10],
]);

// English numbers transliterated (script forms as IndicConformer may emit
// them, plus Latin spellings). Seed data: verify against real transcripts.
const TRANSLITERATED_EN_NUMBERS = new Map([
  ['വൺ', { value: 1, isOrd: false }], ['van', { value: 1, isOrd: false }],
  ['ടു', { value: 2, isOrd: false }], ['tu', { value: 2, isOrd: false }],
  ['ത്രീ', { value: 3, isOrd: false }], ['thri', { value: 3, isOrd: false }], ['three', { value: 3, isOrd: false }],
  ['ഫോർ', { value: 4, isOrd: false }], ['for', { value: 4, isOrd: false }],
  ['ഫൈവ്', { value: 5, isOrd: false }], ['faiv', { value: 5, isOrd: false }],
  ['സിക്സ്', { value: 6, isOrd: false }], ['siks', { value: 6, isOrd: false }],
  ['സെവൻ', { value: 7, isOrd: false }], ['sevan', { value: 7, isOrd: false }],
  ['എയ്റ്റ്', { value: 8, isOrd: false }], ['eytt', { value: 8, isOrd: false }],
  ['നയൻ', { value: 9, isOrd: false }], ['nayan', { value: 9, isOrd: false }],
  ['ടെൻ', { value: 10, isOrd: false }], ['ten', { value: 10, isOrd: false }],
  ['ചാപ്റ്റർ', null], // chapter keyword, not a number - handled as keyword, listed to document the seed
]);

function _clean(tok) {
  return String(tok || '').trim().toLowerCase().replace(/[-–—.,;:!?]+$/g, '');
}

function _parseUnitTail(tail) {
  // Tail after a tens/hundred prefix; allow a linking 'y' (ezhupathi+yanchu).
  let t = tail;
  if (UNITS.has(t)) return UNITS.get(t);
  if (t.startsWith('y') && UNITS.has(t.slice(1))) return UNITS.get(t.slice(1));
  if (TEENS.has(t)) return TEENS.get(t);
  return null;
}

function _parseSubHundred(tok) {
  if (UNITS.has(tok)) return UNITS.get(tok);
  if (TEENS.has(tok)) return TEENS.get(tok);
  if (TENS.has(tok)) return TENS.get(tok);
  for (const [pref, tensVal] of TENS_PREFIXES) {
    if (!tok.startsWith(pref)) continue;
    const rem = tok.slice(pref.length);
    if (!rem) continue;
    const unit = _parseUnitTail(rem);
    if (unit != null && unit >= 1 && unit <= 9) return tensVal + unit;
  }
  return null;
}

function _parseCardinal(tok) {
  const sub = _parseSubHundred(tok);
  if (sub != null) return sub;

  // Joined hundreds: nootti<tail>, noottiy<tail>, noottip<tail-with-p-restored>.
  for (const hp of HUNDRED_PREFIXES) {
    if (!tok.startsWith(hp)) continue;
    let rem = tok.slice(hp.length);
    if (!rem) return 100;
    if (hp === 'noottip') rem = 'p' + rem; // noottipathinanchu -> pathinanchu
    if (hp === 'noottiy') {
      // noottiyanchu -> anchu; noottiyezhupathi... -> ezhupathi...
      if (UNITS.has(rem)) return 100 + UNITS.get(rem);
      const tail = _parseSubHundred(rem);
      if (tail != null && tail >= 1 && tail <= 76) return 100 + tail;
      continue;
    }
    const tail = _parseSubHundred(rem) ?? _parseUnitTail(rem);
    if (tail != null && tail >= 1 && tail <= 76) return 100 + tail;
  }
  return null;
}

/**
 * Parse one Manglish number token. Returns { value, isOrd } or null.
 * Handles 1..176 cardinals, joined compounds, hundreds, and ordinals.
 */
function parseManglishNumber(rawTok) {
  const tok = _clean(rawTok);
  if (!tok) return null;

  const translit = TRANSLITERATED_EN_NUMBERS.get(tok);
  if (translit) return { ...translit };

  if (EXACT_ORDINALS.has(tok)) return { value: EXACT_ORDINALS.get(tok), isOrd: true };

  // Ordinal suffixes: irupathimoonnaam (23rd), noottiyancham (105th)...
  for (const suf of ORDINAL_SUFFIXES) {
    if (tok.length > suf.length && tok.endsWith(suf)) {
      const base = tok.slice(0, -suf.length);
      const v = _parseCardinal(base);
      if (v != null) return { value: v, isOrd: true };
    }
  }

  const v = _parseCardinal(tok);
  if (v != null && v >= 1 && v <= 176) return { value: v, isOrd: false };
  return null;
}

/**
 * Parse a number phrase starting at tokens[i], for multi-token hundreds:
 *   ["nootti", "pathinanchu"] -> 115 (consumed 2)
 *   ["nootti", "irupathimoonnu"] -> 123
 *   ["irupathu", "moonnu"] -> 23 (spaced compound)
 * Returns { value, isOrd, consumed } or null.
 */
function parseManglishNumberPhrase(tokens, i = 0) {
  if (!Array.isArray(tokens) || i < 0 || i >= tokens.length) return null;
  const first = _clean(tokens[i]);

  if (first === 'nootti' || first === 'noott' || first === 'nooru') {
    if (i + 1 < tokens.length) {
      const tail = parseManglishNumber(tokens[i + 1]);
      if (tail && tail.value >= 1 && tail.value <= 76) {
        return { value: 100 + tail.value, isOrd: tail.isOrd, consumed: 2 };
      }
    }
    return { value: 100, isOrd: false, consumed: 1 };
  }

  // Spaced tens compound: "irupathu moonnu" = 23.
  if (TENS.has(first) && TENS.get(first) < 100 && i + 1 < tokens.length) {
    const unit = parseManglishNumber(tokens[i + 1]);
    if (unit && unit.value >= 1 && unit.value <= 9) {
      return { value: TENS.get(first) + unit.value, isOrd: unit.isOrd, consumed: 2 };
    }
  }

  const single = parseManglishNumber(first);
  if (single) return { ...single, consumed: 1 };
  return null;
}

// Extended map in the repo's shape, generated from the tables above so it can
// replace MANGLISH_NUM_MAP wholesale if preferred over the parser functions.
const MANGLISH_NUM_MAP_EXTENDED = new Map();
for (const [w, v] of [...UNITS, ...TEENS, ...TENS]) {
  MANGLISH_NUM_MAP_EXTENDED.set(w, { value: v, isOrd: false });
}
for (const [w, v] of EXACT_ORDINALS) {
  MANGLISH_NUM_MAP_EXTENDED.set(w, { value: v, isOrd: true });
}
MANGLISH_NUM_MAP_EXTENDED.set('nootti', { value: 100, isOrd: false });

module.exports = {
  parseManglishNumber,
  parseManglishNumberPhrase,
  MANGLISH_NUM_MAP_EXTENDED,
  TRANSLITERATED_EN_NUMBERS,
};
