'use strict';

/**
 * Layer 1b: Text & number normalization producing a clean token array + number lattice.
 * Preserves original token boundaries so multi-token spans ("as there", "five seven", "2.1")
 * can be scored by the Tagger without premature hard decisions.
 */

const { normalizeMalayalamText, parseMalayalamNumber } = require('./malayalam');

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

const ORDINAL_WORDS = new Set([
  'first', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh', 'eighth', 'ninth', 'tenth',
  'eleventh', 'twelfth', 'thirteenth', 'fourteenth', 'fifteenth', 'sixteenth', 'seventeenth', 'eighteenth', 'nineteenth',
  'twentieth', 'thirtieth', 'fortieth', 'fiftieth', 'sixtieth', 'seventieth', 'eightieth', 'ninetieth',
  '1st', '2nd', '3rd',
]);
const ORDINAL_SUFFIX_RE = /^(\d+)(?:st|nd|rd|th)$/i;
const FILLER_WORDS = new Set(['um', 'uh', 'uhh', 'umm', 'erm', 'hmm', 'ah', 'ahh']);

function tokenizeUtterance(rawText) {
  let s = normalizeMalayalamText(String(rawText || '')).toLowerCase();
  s = s.replace(/[–—]/g, '-');
  // Convert Whisper/Parakeet "2.1" or "8.1-2" into "2:1" / "8:1-2" while preserving decimals
  s = s.replace(/\b(\d{1,3})\.(\d{1,3}(?:-\d{1,3})?)\b/g, '$1:$2');
  s = s.replace(/[.,;!?()"[\]{}]/g, ' ');
  s = s.replace(/\b(twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety)-([a-z]+)\b/g, '$1 $2');
  s = s.replace(/(\d)\s*-\s*(\d)/g, '$1-$2');

  const rawTokens = s.split(/\s+/).filter(Boolean);
  const out = [];
  let i = 0;

  while (i < rawTokens.length) {
    const tok = rawTokens[i];
    if (FILLER_WORDS.has(tok)) {
      i++;
      continue;
    }

    const isOrd = ORDINAL_WORDS.has(tok);
    const ordMatch = ORDINAL_SUFFIX_RE.exec(tok);
    if (ordMatch) {
      out.push({ text: ordMatch[1], raw: tok, isOrd: true });
      i++;
      continue;
    }

    // "[a | 1-9] hundred [and] [tens/units]" (handles "hundred and nineteen", "a hundred nineteen", "one hundred and fifty", "one hundred and seventy six")
    if (
      (tok === 'a' && rawTokens[i + 1] === 'hundred') ||
      (UNITS[tok] >= 1 && UNITS[tok] <= 9 && rawTokens[i + 1] === 'hundred') ||
      tok === 'hundred'
    ) {
      let val = tok === 'hundred' || tok === 'a' ? 100 : UNITS[tok] * 100;
      i += tok === 'hundred' ? 1 : 2;
      if (rawTokens[i] === 'and') i++;
      if (TENS[rawTokens[i]] !== undefined) {
        val += TENS[rawTokens[i]];
        i++;
        if (UNITS[rawTokens[i]] >= 1 && UNITS[rawTokens[i]] <= 9) {
          val += UNITS[rawTokens[i]];
          i++;
        }
      } else if (UNITS[rawTokens[i]] !== undefined) {
        val += UNITS[rawTokens[i]];
        i++;
      } else if (/^\d{1,2}$/.test(rawTokens[i] || '')) {
        val += Number(rawTokens[i]);
        i++;
      }
      out.push({ text: String(val), raw: String(val), isOrd: false });
      continue;
    }

    // Tens + optional unit (1..9) -> "thirty one" => "31", "twenty-third" => { text: "23", isOrd: true }
    if (TENS[tok] !== undefined) {
      let val = TENS[tok];
      let combOrd = ORDINAL_WORDS.has(tok);
      const next = rawTokens[i + 1];
      if (next && UNITS[next] >= 1 && UNITS[next] <= 9) {
        val += UNITS[next];
        if (ORDINAL_WORDS.has(next)) combOrd = true;
        i += 2;
      } else {
        i += 1;
      }
      out.push({ text: String(val), raw: String(val), isOrd: combOrd });
      continue;
    }

    // Standalone unit/teen/ordinal word
    if (UNITS[tok] !== undefined) {
      out.push({ text: String(UNITS[tok]), raw: tok, isOrd });
      i++;
      continue;
    }

    // Malayalam & Manglish number words (1..176, cardinal/ordinal/compound)
    const mlNum = parseMalayalamNumber(tok);
    if (mlNum !== null) {
      out.push({ text: String(mlNum.value), raw: tok, isOrd: mlNum.isOrd, isMlNum: true });
      i++;
      continue;
    }

    out.push({ text: tok, raw: tok, isOrd: false });
    i++;
  }

  return out;
}

module.exports = {
  tokenizeUtterance,
  UNITS,
  TENS,
  FILLER_WORDS,
};
