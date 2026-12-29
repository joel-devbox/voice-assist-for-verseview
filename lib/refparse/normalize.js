'use strict';

/**
 * Layer 1b: Text & number normalization producing a clean token array + number lattice.
 * Preserves original token boundaries so multi-token spans ("as there", "five seven", "2.1")
 * can be scored by the Tagger without premature hard decisions.
 */

const {
  normalizeMalayalamText,
  parseMalayalamNumber,
  fuzzyMatchMalayalamNumber,
  hasMalayalamScript,
  ML_SPACED_TENS_PREFIX_MAP,
  ML_SPACED_HUNDRED_PREFIXES,
} = require('./malayalam');

const ML_NUM_SLOT_NEIGHBORS = new Set([
  'അധ്യായം', 'അദ്ധ്യായം', 'വാക്യം', 'വാക്യങ്ങൾ', 'വാക്യങ്ങളാണ്', 'വചനം',
  'മുതൽ', 'വരെ', 'സങ്കീർത്തനം', 'സങ്കീർത്തനങ്ങൾ', 'സങ്കീർത്തനത്തിൽ',
  'സങ്കീർത്തനത്തിലെ', 'സങ്കീർത്തനത്തിന്റെ', 'സങ്കീർത്തനത്തിന്',
  'പുസ്തകം', 'ലേഖനം', 'സുവിശേഷം', 'chapter', 'verse',
]);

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

// "രണ്ടും" -> 2 (the number word with the "-ഉം" / "and" ending); null for anything that is not a plain cardinal
function parseMlAndNumber(tok) {
  if (typeof tok !== 'string' || !tok.endsWith('ും') || !hasMalayalamScript(tok)) return null;
  const n = parseMalayalamNumber(tok.slice(0, -2) + '്');
  return n && !n.isOrd && n.value >= 1 && n.value <= 176 ? n : null;
}

// "രണ്ടേ" -> 2 (colloquial paired form: "രണ്ടേ മൂന്നേ വാക്യങ്ങളിൽ" = verses 2 and 3)
function parseMlEPairNumber(tok) {
  if (typeof tok !== 'string' || !tok.endsWith('േ') || !hasMalayalamScript(tok)) return null;
  const n = parseMalayalamNumber(tok.slice(0, -1) + '്');
  return n && !n.isOrd && n.value >= 1 && n.value <= 176 ? n : null;
}

function parseMlPairNumber(tok) {
  return parseMlAndNumber(tok) || parseMlEPairNumber(tok);
}

function tokenizeUtterance(rawText) {
  let s = normalizeMalayalamText(String(rawText || '')).toLowerCase();
  s = s.replace(/[–—]/g, '-');
  // Convert Whisper/Parakeet "2.1" or "8.1-2" into "2:1" / "8:1-2" while preserving decimals
  s = s.replace(/\b(\d{1,3})\.(\d{1,3}(?:-\d{1,3})?)\b/g, '$1:$2');
  s = s.replace(/[.,;!?()"[\]{}]/g, ' ');
  s = s.replace(/\b(twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety)-([a-z]+)\b/g, '$1 $2');
  s = s.replace(/(\d)\s*-\s*(\d)/g, '$1-$2');

  const rawTokens = s.split(/\s+/).filter(Boolean).flatMap((w) => {
    // Run-together speech: "ആറുവരെ" is "ആറു വരെ" (until six), "നാലുമുതൽ" is "നാലു മുതൽ"
    const m = /^(.+?)(വരെ|മുതൽ|തൊട്ട്)$/.exec(w);
    if (m && hasMalayalamScript(w) && (parseMalayalamNumber(m[1]) || parseMalayalamNumber(m[1] + '്'))) return [m[1], m[2]];
    return [w];
  });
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

    // Spaced Malayalam compound hundreds/tens (e.g. "ഇരുപത്തി ഏഴാം" -> 27th, "നൂറ്റ നാല്പത്തി ഏഴാം" -> 147th)
    if (ML_SPACED_HUNDRED_PREFIXES.has(tok) && i + 1 < rawTokens.length) {
      const next1 = rawTokens[i + 1];
      if (ML_SPACED_TENS_PREFIX_MAP.has(next1) && i + 2 < rawTokens.length) {
        const sub2 = parseMalayalamNumber(rawTokens[i + 2]);
        if (sub2 && sub2.value >= 1 && sub2.value <= 9) {
          const v = 100 + ML_SPACED_TENS_PREFIX_MAP.get(next1) + sub2.value;
          if (v <= 176) {
            out.push({ text: String(v), raw: `${tok} ${next1} ${rawTokens[i + 2]}`, isOrd: Boolean(sub2.isOrd), isPossessive: Boolean(sub2.isPossessive), isMlNum: true });
            i += 3;
            continue;
          }
        }
      }
      const sub1 = parseMalayalamNumber(next1);
      if (sub1 && sub1.value >= 1 && sub1.value <= 76) {
        out.push({ text: String(100 + sub1.value), raw: `${tok} ${next1}`, isOrd: Boolean(sub1.isOrd), isPossessive: Boolean(sub1.isPossessive), isMlNum: true });
        i += 2;
        continue;
      }
    }
    if (ML_SPACED_TENS_PREFIX_MAP.has(tok) && i + 1 < rawTokens.length) {
      const sub1 = parseMalayalamNumber(rawTokens[i + 1]);
      if (sub1 && sub1.value >= 1 && sub1.value <= 9) {
        const v = ML_SPACED_TENS_PREFIX_MAP.get(tok) + sub1.value;
        out.push({ text: String(v), raw: `${tok} ${rawTokens[i + 1]}`, isOrd: Boolean(sub1.isOrd), isPossessive: Boolean(sub1.isPossessive), isMlNum: true });
        i += 2;
        continue;
      }
    }

    // Malayalam "and" lists: paired "-um" / "-e" numbers, plus lone "-um" when >= 10 (e.g. pathinettum=18)
    // or immediately after a possessive chapter number (e.g. naalanre ezhum); never bare "onnum" ("nothing") or "randum" ("both").
    const andNum = parseMlPairNumber(tok);
    if (andNum) {
      const prevAnd = i > 0 && parseMlPairNumber(rawTokens[i - 1]);
      // "naalum aaru": the first number carries the "and" ending, the second may be spelled plainly
      const nextPlain = i + 1 < rawTokens.length && parseMlAndNumber(tok) && andNum.value >= 2
        ? parseMalayalamNumber(rawTokens[i + 1])
        : null;
      const nextAnd = (i + 1 < rawTokens.length && parseMlPairNumber(rawTokens[i + 1])) || (nextPlain && !nextPlain.isOrd && nextPlain.value > andNum.value ? nextPlain : null);
      if (prevAnd || nextAnd) {
        out.push({ text: String(andNum.value), raw: tok, isOrd: false, isMlNum: true });
        if (nextAnd) out.push({ text: 'and', raw: tok, isOrd: false });
        i++;
        continue;
      }
      const soloAnd = parseMlAndNumber(tok);
      if (soloAnd && (soloAnd.value >= 10 || (out.length > 0 && out[out.length - 1].isPossessive))) {
        out.push({ text: String(soloAnd.value), raw: tok, isOrd: false, isMlNum: true });
        i++;
        continue;
      }
    }

    // Malayalam & Manglish number words (1..176, cardinal/ordinal/compound)
    const mlNum = parseMalayalamNumber(tok);
    if (mlNum !== null) {
      out.push({ text: String(mlNum.value), raw: tok, isOrd: mlNum.isOrd, isPossessive: Boolean(mlNum.isPossessive), isMlNum: true });
      i++;
      continue;
    }

    // Approximate Malayalam number word (grapheme edit distance) ONLY when adjacent to a chapter/verse/psalm/range slot
    if (hasMalayalamScript(tok)) {
      let hasSlotNeighbor = false;
      for (let d = -2; d <= 2; d++) {
        if (d === 0) continue;
        const nb = rawTokens[i + d];
        if (!nb) continue;
        if (ML_NUM_SLOT_NEIGHBORS.has(nb) || /^\d{1,3}(?:th)?$/.test(nb)) {
          hasSlotNeighbor = true;
          break;
        }
      }
      if (hasSlotNeighbor) {
        const fuzzyNum = fuzzyMatchMalayalamNumber(tok);
        if (fuzzyNum !== null) {
          out.push({ text: String(fuzzyNum.value), raw: tok, isOrd: fuzzyNum.isOrd, isPossessive: Boolean(fuzzyNum.isPossessive), isMlNum: true, isFuzzyMlNum: true });
          i++;
          continue;
        }
      }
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
