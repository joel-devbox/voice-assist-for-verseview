'use strict';

/**
 * Text helpers for the worship song follower.
 *
 * Sung words are recognised badly (music, vowels stretched, accents), so matching works on a coarse consonant
 * "skeleton" of the sound, not on spelling. Malayalam script is first transliterated with lib/manglish.js, so the
 * database lyrics (Malayalam script or Manglish `lyrics2`), recogniser output in either script and English lyrics all
 * land in the same space.
 */

const { toManglish } = require('../manglish');

const DIGRAPHS = [
  ['chh', 'c'], ['ch', 'c'], ['sh', 's'], ['zh', 'l'], ['th', 't'], ['kh', 'k'], ['gh', 'k'],
  ['dh', 't'], ['bh', 'p'], ['ph', 'p'], ['jh', 'c'], ['ng', 'n'], ['nj', 'n'], ['ck', 'k'],
];
const SINGLES = { g: 'k', d: 't', b: 'p', j: 'c', z: 's', q: 'k', w: 'v', f: 'p', x: 's' };

/** Consonant skeleton of any text: "Karthaavu" / "കർത്താവ്" / "karthavu" all become the same string. */
function skeleton(text) {
  let t = toManglish(String(text || '')).toLowerCase().replace(/[^a-z]/g, '');
  for (const [from, to] of DIGRAPHS) t = t.split(from).join(to);
  let out = '';
  for (const ch of t) {
    if ('aeiou'.includes(ch)) continue;
    const c = SINGLES[ch] || ch;
    if (out[out.length - 1] !== c) out += c; // geminates collapse
  }
  return out;
}

/** Consonant 3-grams plus 2-grams ("2" prefixed): 3-grams are specific, 2-grams survive a recogniser error better. */
function gramCounts(sk, use2 = true) {
  const m = new Map();
  for (let i = 0; i + 3 <= sk.length; i++) {
    const g = sk.slice(i, i + 3);
    m.set(g, (m.get(g) || 0) + 1);
  }
  if (use2) {
    for (let i = 0; i + 2 <= sk.length; i++) {
      const g = `2${sk.slice(i, i + 2)}`;
      m.set(g, (m.get(g) || 0) + 1);
    }
  }
  return m;
}

/** Merge gram maps taking the larger count (the same sound heard by two engines is evidence once, not twice). */
function mergeMax(maps) {
  const out = new Map();
  for (const m of maps) for (const [g, c] of m) if ((out.get(g) || 0) < c) out.set(g, c);
  return out;
}

/** The app's own slide splitting: "<slide>" separated, the empty element after the last "<slide>" is dropped. */
function splitSlides(lyrics) {
  const arr = String(lyrics || '').split('<slide>');
  if (arr.length > 0) arr.splice(arr.length - 1, 1);
  return arr;
}

function isBlankSlide(s) {
  return !String(s || '').replace(/<BR>/gi, '').trim();
}

/** VerseVIEW's "show lyrics in two lines" (splitIN2 in the remote web client): every two lines become one slide. */
function splitInTwoLines(slides) {
  const out = [];
  slides.forEach((slide, group) => {
    if (isBlankSlide(slide)) {
      out.push({ text: '', group });
      return;
    }
    const lines = slide.split(/<BR>/i);
    let cur = '';
    let count = 1;
    for (const line of lines) {
      if (count === 2) {
        out.push({ text: cur + line, group });
        cur = '';
        count = 1;
      } else {
        cur += `${line}<BR>`;
        count++;
      }
    }
    if (count === 2) out.push({ text: cur, group });
  });
  return out;
}

function stripLabel(line) {
  return line.replace(/^\s*\d+\s+/, '').replace(/[;:\-\s]+$/, '').trim();
}

const WORSHIP_INTERJECTION_PHRASES = [
  'praise the lord', 'thank you jesus', 'thank you lord',
  'clap your hands', 'lift your hands', 'stop praying',
  'kaikal thatti', 'onnu koode', 'onnu koote',
];
const WORSHIP_INTERJECTION_WORDS = new Set([
  'hallelujah', 'halleluya', 'halleluiah', 'alleluia', 'alleluya',
  'halleeluyya', 'halleeluyyaa', 'halleluuyya', 'halleluyya', 'halleluyaa',
  'amen', 'aameen', 'aamen',
  'sthothram', 'sthotram', 'stothram', 'sothram', 'sthootram', 'sthoothram',
  'glory', 'jesus', 'yeshuve', 'yeshuvee', 'yeeshuve', 'yeeshuvee',
  'karthave', 'karthavee', 'karththaave', 'karththaavee',
  'prarthikkam', 'praarththikkaam', 'pray', 'praying', 'veendum', 'veentum',
  'oh', 'yeah', 'yes', 'please',
]);

function isWorshipInterjection(text) {
  let s = toManglish(String(text || '')).toLowerCase().replace(/[^a-z\s]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!s) return false;
  for (const phrase of WORSHIP_INTERJECTION_PHRASES) {
    s = s.split(phrase).join(' ');
  }
  const rest = s.split(/\s+/).filter((w) => w && !WORSHIP_INTERJECTION_WORDS.has(w)).join(' ');
  return gramCounts(skeleton(rest)).size < 2;
}

module.exports = { skeleton, gramCounts, mergeMax, splitSlides, splitInTwoLines, isBlankSlide, stripLabel, isWorshipInterjection };
