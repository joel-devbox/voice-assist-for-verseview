'use strict';
/**
 * Malayalam -> Latin transliteration ("Manglish"), fully offline and rule-based.
 * Display only: the parser always works on the original Malayalam text.
 * It is a readable approximation, not a strict standard (no diacritics, aa/ee/oo for long vowels).
 */

const INDEPENDENT_VOWELS = {
  'അ': 'a', 'ആ': 'aa', 'ഇ': 'i', 'ഈ': 'ee', 'ഉ': 'u', 'ഊ': 'oo', 'ഋ': 'ru',
  'എ': 'e', 'ഏ': 'ee', 'ഐ': 'ai', 'ഒ': 'o', 'ഓ': 'oo', 'ഔ': 'au',
};

const VOWEL_SIGNS = {
  'ാ': 'aa', 'ി': 'i', 'ീ': 'ee', 'ു': 'u', 'ൂ': 'oo', 'ൃ': 'ru',
  'െ': 'e', 'േ': 'ee', 'ൈ': 'ai', 'ൊ': 'o', 'ോ': 'oo', 'ൌ': 'au', 'ൗ': 'au',
};

// Consonant stems (the inherent "a" is added when no vowel sign or virama follows)
const CONSONANTS = {
  'ക': 'k', 'ഖ': 'kh', 'ഗ': 'g', 'ഘ': 'gh', 'ങ': 'ng',
  'ച': 'ch', 'ഛ': 'chh', 'ജ': 'j', 'ഝ': 'jh', 'ഞ': 'nj',
  'ട': 't', 'ഠ': 'th', 'ഡ': 'd', 'ഢ': 'dh', 'ണ': 'n',
  'ത': 'th', 'ഥ': 'th', 'ദ': 'd', 'ധ': 'dh', 'ന': 'n',
  'പ': 'p', 'ഫ': 'ph', 'ബ': 'b', 'ഭ': 'bh', 'മ': 'm',
  'യ': 'y', 'ര': 'r', 'ല': 'l', 'വ': 'v', 'ശ': 'sh', 'ഷ': 'sh', 'സ': 's', 'ഹ': 'h',
  'ള': 'l', 'ഴ': 'zh', 'റ': 'r',
};

const CHILLUS = { 'ൺ': 'n', 'ൻ': 'n', 'ർ': 'r', 'ൽ': 'l', 'ൾ': 'l', 'ൿ': 'k' };
const DIGITS = { '൦': '0', '൧': '1', '൨': '2', '൩': '3', '൪': '4', '൫': '5', '൬': '6', '൭': '7', '൮': '8', '൯': '9' };
const VIRAMA = '്';

function isMalayalamLetter(ch) {
  return Boolean(CONSONANTS[ch] || INDEPENDENT_VOWELS[ch] || CHILLUS[ch]);
}

function transliterateWord(word) {
  const chars = Array.from(word);
  let out = '';
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i];
    const next = chars[i + 1];
    if (CONSONANTS[ch] !== undefined) {
      const stem = CONSONANTS[ch];
      if (next === VIRAMA) {
        const afterVirama = chars[i + 2];
        // Virama at the end of a word is the closed "u" sound ("കർത്താവ്" -> karthaavu); inside a conjunct it is silent
        out += stem + (afterVirama === undefined || !isMalayalamLetter(afterVirama) ? 'u' : '');
        i += 1;
      } else if (next !== undefined && VOWEL_SIGNS[next] !== undefined) {
        out += stem + VOWEL_SIGNS[next];
        i += 1;
      } else {
        out += stem + 'a';
      }
    } else if (INDEPENDENT_VOWELS[ch] !== undefined) {
      out += INDEPENDENT_VOWELS[ch];
    } else if (CHILLUS[ch] !== undefined) {
      out += CHILLUS[ch];
    } else if (ch === 'ം') {
      out += 'm';
    } else if (ch === 'ഃ') {
      out += 'h';
    } else if (DIGITS[ch] !== undefined) {
      out += DIGITS[ch];
    } else if (ch === '\u200d' || ch === '\u200c' || ch === VIRAMA || VOWEL_SIGNS[ch] !== undefined) {
      // joiners and stray signs add nothing
    } else {
      out += ch;
    }
  }
  return out;
}

/** Transliterate any Malayalam-script runs in `text`; Latin text, digits and punctuation pass through unchanged. */
function toManglish(text) {
  if (!text) return '';
  return String(text)
    .split(/(\s+)/)
    .map((part) => (/[\u0D00-\u0D7F]/.test(part) ? transliterateWord(part) : part))
    .join('')
    .replace(/\s+/g, ' ')
    .trim();
}

module.exports = { toManglish };
