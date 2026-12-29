'use strict';

/**
 * Malayalam text-level support for RefParse v2 (Step 2 of v2 Malayalam Architecture):
 *  - Chillu normalization & ordinal/locative suffix stripping
 *  - Malayalam number words 1..176 (cardinal, ordinal, possessive, joined compounds, Manglish)
 *  - 66-book Malayalam Unicode & Manglish alias lexicon
 *  - Malayalam chapter/verse/range keywords (post-positional word order)
 */

const { parseManglishNumber, TRANSLITERATED_EN_NUMBERS } = require('./malayalam_manglish_numbers');

const ML_SCRIPT_RE = /[\u0D00-\u0D7F]/;
const ML_BARE_CONSONANT_END_RE = /[\u0D15-\u0D39]$/; // word ends in a consonant letter with no vowel sign or virama

function hasMalayalamScript(s) {
  return ML_SCRIPT_RE.test(String(s || ''));
}

// 66-book Malayalam Unicode & Manglish aliases (ported from v1 referenceParser.js)
const ML_BOOK_ALIASES = {
  1: ['ഉല്പത്തി', 'ഉൽപ്പത്തി', 'ഉൽപത്തി', 'ഉല്പത്തിയുടെ', 'ഉൽപ്പത്തിയുടെ', 'ജെനസിസ്', 'ulpatti', 'ulppathi'],
  2: ['പുറപ്പാട്', 'പുറപ്പാടു', 'പുറപ്പാടിന്റെ', 'എക്സോഡസ്', 'purappadu', 'purappad'],
  3: ['ലേവ്യപുസ്തകം', 'ലേവ്യർ', 'ലേവ്യരുടെ', 'ലേവ്യ', 'ലേവ്യാ', 'ലേവിയ', 'ലെവിറ്റിക്കസ്', 'levyapusthakam', 'levyar'],
  4: ['സംഖ്യാപുസ്തകം', 'സംഖ്യ', 'നമ്പേഴ്സ്', 'sankhyapusthakam', 'sankhya'],
  5: ['ആവർത്തനപുസ്തകം', 'ആവർത്തനം', 'ആവർത്തനത്തിന്റെ', 'ഡ്യൂട്രോണമി', 'യൂട്രോണമി', 'ഡ്യൂട്ടറോണമി', 'avarthanapusthakam', 'avarthanam'],
  6: ['യോശുവ', 'യോശുവയുടെ', 'യോഷ്വ', 'yoshuva'],
  7: ['ന്യായാധിപന്മാർ', 'ന്യായാധിപൻമാർ', 'nyayadhipanmar'],
  8: ['രൂത്ത്', 'രൂത്', 'രൂത്തിന്റെ'],
  9: ['1 ശമൂവേൽ', 'ഒന്ന് ശമൂവേൽ', '1 shamuvel', 'onnu shamuvel'],
  10: ['2 ശമൂവേൽ', 'രണ്ട് ശമൂവേൽ', '2 shamuvel', 'randu shamuvel'],
  11: ['1 രാജാക്കന്മാർ', 'ഒന്ന് രാജാക്കന്മാർ', '1 rajakkanmar'],
  12: ['2 രാജാക്കന്മാർ', 'രണ്ട് രാജാക്കന്മാർ', '2 rajakkanmar'],
  13: ['1 ദിനവൃത്താന്തം', 'ഒന്ന് ദിനവൃത്താന്തം', '1 dinavrithantham'],
  14: ['2 ദിനവൃത്താന്തം', 'രണ്ട് ദിനവൃത്താന്തം', '2 dinavrithantham'],
  15: ['എസ്രാ', 'എസ്റാ', 'എസ്ര', 'എസ്റ', 'esra', 'ezra'],
  16: ['നെഹെമ്യാവ്', 'നെഹമ്യാവ്', 'nehemyavu'],
  17: ['എസ്ഥേർ', 'എസ്തേർ'],
  18: ['ഇയ്യോബ്', 'ഇയോബ്', 'ഇയോബ', 'യോബ്', 'അയ്യോബ്', 'ഇയ്യോബിന്റെ', 'iyyob', 'iyob', 'yob'],
  19: [
    'സങ്കീർത്തനങ്ങൾ', 'സങ്കീർത്തനം', 'സങ്കീർത്തനക്കാരൻ', 'സങ്കീർത്തനത്തിന്റെ',
    'സങ്കീർത്തനത്തിലെ', 'സങ്കീർത്തനത്തിൽ', 'സങ്കീർത്തനത്തിന്', 'സങ്കീർത്തനത്തിനു',
    'സങ്കേർത്തിന്', 'സങ്കീർത്തിന്', 'അംഗീർത്തിന്', '\u0D38\u0D02\u0D17\u0D47\u0D24\u0D4D\u0D24',
    'sankeerthanam', 'sankeerthanangal',
  ],
  20: ['സദൃശവാക്യങ്ങൾ', 'സദൃശ്യവാക്യങ്ങൾ', 'സദൃശവാക്യം', 'sadrishavakyangal', 'sadrisavakyangal'],
  21: ['സഭാപ്രസംഗി', 'പ്രസംഗി', 'sabhaprasangi'],
  22: ['ഉത്തമഗീതം', 'uthamageetham'],
  23: ['യെശയ്യാവ്', 'യശയ്യാവ്', 'യെശയ്യാ', 'ഏശയ്യ', '\u0D2F\u0D36\u0D2F', 'യെശയ്യാവിന്റെ', 'yeshayyavu', 'eshaya'],
  24: ['യിരെമ്യാവ്', 'യിരെമ്യാ', 'ഇരമ്യാവ്', 'ജെറമിയ', 'യിരെമ്യാവിന്റെ', 'yiremyavu'],
  25: ['വിലാപങ്ങൾ', 'vilapangal'],
  26: ['യെഹെസ്കേൽ', 'യഹെസ്കേൽ', 'എസെക്കിയേൽ', 'എസെക്കിയൽ', 'എസ്കേൽ', 'yeheskel'],
  27: ['ദാനീയേൽ', 'ദാനിയേൽ', 'ഡാനിയേൽ', 'ഡാനിയൽ', 'ദാനീയേലിന്റെ', 'daniyel'],
  28: ['ഹോശേയ', 'hosheya'],
  29: ['യോവേൽ', 'yovel'],
  30: ['ആമോസ്'],
  31: ['ഓബദ്യാവ്', 'obadyavu'],
  32: ['യോനാ', 'യോന', 'yona'],
  33: ['മീഖാ', 'മീഖ', 'meekha'],
  34: ['നഹൂം', 'നഹും', 'nahoom'],
  35: ['ഹബക്കൂക്ക്', 'ഹബക്കൂക്'],
  36: ['സെഫന്യാവ്', 'സെഫന്യ', 'സഫന്യ', 'sephanyavu'],
  37: ['ഹഗ്ഗായി'],
  38: ['സെഖര്യാവ്', 'സെകരിയാവ്', 'സഗരിയാവ്', 'sekharyavu'],
  39: ['മലാഖി', 'malakhi'],
  40: ['മത്തായി', 'മത്തായിയുടെ', 'മാത്യു', 'mathai', 'mathew'],
  41: ['മർക്കൊസ്', 'മർക്കോസ്', 'മർക്കോസിന്റെ', 'മർക്കൊസിന്റെ', 'മാർക്ക്', 'markose', 'markos'],
  42: ['ലൂക്കൊസ്', 'ലൂക്കോസ്', 'ലൂക്കോസിന്റെ', 'ലൂക്കൊസിന്റെ', 'ലൂക്കാ', 'ലൂക്ക', 'ലൂക്ക്', 'ലുക്ക്', 'lukose', 'lukos'],
  43: ['യോഹന്നാൻ', 'യോഹന്നാന്റെ', 'ജോൺ', 'yohannan'],
  44: [
    'അപ്പൊസ്തലന്മാരുടെ പ്രവൃത്തികൾ', 'അപ്പൊസ്തലപ്രവൃത്തികൾ', 'അപ്പോസ്തലപ്രവൃത്തികൾ',
    'അപ്പൊസ്തലപ്രവർത്തികൾ', 'അപ്പോസ്തലപ്രവർത്തികൾ', 'പ്രവൃത്തികൾ', 'പ്രവർത്തികൾ',
    'അപ്പോസ്തല പ്രവർത്തികൾ', 'അപ്പോസ്തല പ്രവർത്തി', 'അപ്പോസ്തല പ്രവൃത്തികൾ', 'അപ്പോസ്തല പ്രവൃത്തി',
    'അപ്പൊസ്തല പ്രവൃത്തികൾ', 'അപ്പൊസ്തല പ്രവർത്തികൾ', 'ആക്ട്സ്',
    'pravarthikal',
  ],
  45: ['റോമർ', 'റോമർക്ക്', 'റോമാ', 'റോമ', 'റോമൻസ്', 'romar'],
  46: ['1 കൊരിന്ത്യർ', 'ഒന്ന് കൊരിന്ത്യർ', '1 korinthiyar', 'onnu korinthiyar'],
  47: ['2 കൊരിന്ത്യർ', 'രണ്ട് കൊരിന്ത്യർ', '2 korinthiyar', 'randu korinthiyar'],
  48: ['ഗലാത്യർ', 'ഗലാത്യർക്ക്', 'ഗലേഷ്യൻസ്', 'galathiyar'],
  49: ['എഫെസ്യർ', 'എഫേസ്യർ', 'എഫെസ്യർക്ക്', 'എഫീഷ്യൻസ്', 'ephesiyar'],
  50: ['ഫിലിപ്പിയർ', 'ഫിലിപ്പിയർക്ക്', 'ഫിലിപ്പി', 'ഫിലപ്പി', 'ഫിൽപ്പി', 'ഫിലിപ്പിയൻസ്', 'philippiyar'],
  51: ['കൊലൊസ്സ്യർ', 'കൊലോസ്യർ', 'കൊളോസ്യർ', 'കൊളോസ', 'കൊളോഷ്യൻസ്', 'kolossyar'],
  52: ['1 തെസ്സലൊനീക്യർ', 'ഒന്ന് തെസ്സലൊനീക്യർ', '1 thessalonikyar'],
  53: ['2 തെസ്സലൊനീക്യർ', 'രണ്ട് തെസ്സലൊനീക്യർ', '2 thessalonikyar'],
  54: ['1 തിമൊഥെയൊസ്', '1 തിമോത്തിയോസ്', 'ഒന്ന് തിമൊഥെയൊസ്', '1 thimotheyos'],
  55: ['2 തിമൊഥെയൊസ്', '2 തിമോത്തിയോസ്', 'രണ്ട് തിമൊഥെയൊസ്', '2 thimotheyos'],
  56: ['തീത്തൊസ്', 'തീത്തോസ്', 'theethos'],
  57: ['ഫിലേമോൻ'],
  58: ['എബ്രായർ', 'എബ്രായ', 'ഹെബ്രായർ', 'എബ്രായർക്ക്', 'ഹീബ്രൂസ്', 'ebrayar'],
  59: ['യാക്കോബ്', 'യാക്കോബിന്റെ', 'ജയിംസ്', 'ജെയിംസ്', 'yakkob', 'yakob'],
  60: ['1 പത്രൊസ്', '1 പത്രോസ്', 'ഒന്ന് പത്രോസ്', '1 pathros'],
  61: ['2 പത്രൊസ്', '2 പത്രോസ്', 'രണ്ട് പത്രോസ്', '2 pathros'],
  62: ['1 യോഹന്നാൻ', 'ഒന്ന് യോഹന്നാൻ', '1 yohannan'],
  63: ['2 യോഹന്നാൻ', 'രണ്ട് യോഹന്നാൻ', '2 yohannan'],
  64: ['3 യോഹന്നാൻ', 'മൂന്ന് യോഹന്നാൻ', '3 yohannan'],
  65: ['യൂദാ', 'യൂദ', 'yooda', 'yuda'],
  66: ['വെളിപ്പാട്', 'വെളിപാട്', 'വെളിപ്പാടു', 'റെവലേഷൻ', 'velippadu', 'velipad'],
};

// Base Malayalam book stems for numbered books (so "1 കൊരിന്ത്യർ" or "ഒന്ന് കൊരിന്ത്യർ" resolves via prefixNum)
const ML_NUMBERED_BASE_ALIASES = {
  'ശമൂവേൽ': [9, 10],
  'ശമുവേൽ': [9, 10],
  'ഷമൂവേൽ': [9, 10],
  'ഷമുവേൽ': [9, 10],
  'ഷൗമേൽ': [9, 10],
  'ഷമേൽ': [9, 10],
  'ഷാമ്യൽ': [9, 10],
  'ഷവമൽ': [9, 10],
  'ശാമാൽ': [9, 10],
  'ശ്യാമൽ': [9, 10],
  'ഷാമൽ': [9, 10],
  'ശാമൽ': [9, 10],
  'സാമുവൽ': [9, 10],
  'സാമുവേൽ': [9, 10],
  'shamuvel': [9, 10],
  'രാജാക്കന്മാർ': [11, 12],
  'രാജാക്കൻമാർ': [11, 12],
  'rajakkanmar': [11, 12],
  'ദിനവൃത്താന്തം': [13, 14],
  'ദിനവർത്താന്തം': [13, 14],
  'dinavrithantham': [13, 14],
  'കൊരിന്ത്യർ': [46, 47],
  'കൊരിന്ത്യൻസ്': [46, 47],
  'കോരിന്ത്യൻസ്': [46, 47],
  'korinthiyar': [46, 47],
  'തെസ്സലൊനീക്യർ': [52, 53],
  'തെസ്സലോണിയൻസ്': [52, 53],
  'ദസോണിക്കിക': [52, 53],
  'thessalonikyar': [52, 53],
  'തിമൊഥെയൊസ്': [54, 55],
  'തിമോത്തിയോസ്': [54, 55],
  'തിമോത്തി': [54, 55],
  'thimotheyos': [54, 55],
  'പത്രൊസ്': [60, 61],
  'പത്രോസ്': [60, 61],
  'പീറ്റർ': [60, 61],
  'pathros': [60, 61],
  'യോഹന്നാൻ': [62, 63, 64],
  '\u0D1C\u0D4B\u0D7A': [62, 63, 64],
  '\u0D1C\u0D42\u0D7A': [62, 63, 64],
  'yohannan': [62, 63, 64],
};

const ML_CHAPTER_WORDS = new Set(['അധ്യായം', 'അദ്ധ്യായം', 'അധായം', 'അധ്യയം', 'അദ്ധായം', 'അദ്ധ്യയം', 'adhyaayam', 'adhyayam', 'adhyay']);
const ML_VERSE_WORDS = new Set(['വാക്യം', 'വാക്യങ്ങൾ', 'വാക്യങ്ങളാണ്', 'vaakyam', 'vakyam', 'vakyangal']);
const ML_RANGE_WORDS = new Set(['മുതൽ', 'വരെ', 'muthal', 'vare']);
// Biblical authors that are not Bible book names; never fuzzy-match as a book
const ML_AUTHOR_DECOYS = new Set([
  'പൗലോസ്', 'പൗലൊസ്', 'പൗലോസിന്റെ', 'ദാവീദ്', 'ദാവീദിന്റെ',
  'ശലോമോൻ', 'ശലമോൻ', 'ശലോമോന്റെ', 'മോശെ', 'മോശ', 'മോശെയുടെ',
  'paulos', 'daaveedu', 'shalamon', 'moshe',
]);

/**
 * Shared Malayalam Unicode cleanup used by both the tagger and the quote matcher:
 *  1. Canonicalize to Unicode NFC
 *  2. Normalize legacy consonant+virama+ZWJ chillus (and ൻ്റ/ൻറ) consistently
 *  3. Strip ZWJ/ZWNJ/ZWSP/BOM
 *  4. Remove stacked or orphan dependent vowel signs (any vowel sign not preceded by a Malayalam consonant)
 *  5. Remove stray viramas (doubled virama, word-leading virama, or virama after chillu/vowel/anusvara)
 */
function cleanMalayalamUnicode(raw) {
  let s = String(raw || '').normalize('NFC');
  if (!ML_SCRIPT_RE.test(s)) return s;

  // 1. Canonicalize chillu forms before stripping ZWJ/ZWNJ
  s = s
    .replace(/\u0D23\u0D4D\u200D/g, '\u0D7A') // ൺ
    .replace(/\u0D28\u0D4D\u200D/g, '\u0D7B') // ൻ
    .replace(/\u0D30\u0D4D\u200D/g, '\u0D7C') // ർ
    .replace(/\u0D32\u0D4D\u200D/g, '\u0D7D') // ൽ
    .replace(/\u0D33\u0D4D\u200D/g, '\u0D7E') // ൾ
    .replace(/\u0D15\u0D4D\u200D/g, '\u0D7F') // ൿ
    .replace(/\u0D7B\u0D4D?\u0D31/g, '\u0D28\u0D4D\u0D31'); // ൻ്റ / ൻറ -> ന്റ

  // 2. Strip ZWJ / ZWNJ / ZWSP / BOM
  s = s.replace(/[\u200B-\u200D\uFEFF]/g, '');

  // Preserve common IndicConformer contraction "-ംാണ്" -> "-മാണ്" (e.g. വാക്യംാണ് -> വാക്യമാണ്)
  s = s.replace(/\u0D02\u0D3E\u0D23\u0D4D/g, '\u0D2E\u0D3E\u0D23\u0D4D');

  // 3. Remove stray viramas: doubled, word-leading, or after chillu/vowel/anusvara/visarga
  s = s
    .replace(/\u0D4D{2,}/g, '\u0D4D')
    .replace(/(^|\s)\u0D4D+/g, '$1')
    .replace(/([\u0D02\u0D03\u0D05-\u0D14\u0D3E-\u0D4C\u0D57\u0D7A-\u0D7F])\u0D4D+/g, '$1');

  // 4. Remove stacked or orphan dependent vowel signs (must follow a Malayalam consonant U+0D15..U+0D39,
  //    except numeric ordinal suffixes like "3-ാം" / "16-ാമത്തെ" where ാ follows a digit/hyphen)
  let out = '';
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    const code = ch.charCodeAt(0);
    if ((code >= 0x0d3e && code <= 0x0d4c) || code === 0x0d57) {
      const prev = out.length > 0 ? out.charCodeAt(out.length - 1) : 0;
      const isDigitOrdinalSign = code === 0x0d3e && (prev === 0x2d || prev === 0x2013 || prev === 0x2014 || (prev >= 0x30 && prev <= 0x39) || (prev >= 0x0d66 && prev <= 0x0d6f));
      if ((prev >= 0x0d15 && prev <= 0x0d39) || isDigitOrdinalSign) {
        out += ch;
      }
      // else drop stacked/orphan vowel sign (e.g. ഒൂന്ന് -> ഒന്ന്, സംഭവിച്ചിില്ല -> സംഭവിച്ചില്ല)
    } else {
      out += ch;
    }
  }

  return out;
}

function normalizeMalayalamChillu(raw) {
  return cleanMalayalamUnicode(raw);
}

const TRANSLIT_NUM_MAP = new Map(
  (TRANSLITERATED_EN_NUMBERS instanceof Map
    ? [...TRANSLITERATED_EN_NUMBERS.entries()]
    : Object.entries(TRANSLITERATED_EN_NUMBERS || {})
  ).map(([k, v]) => [normalizeMalayalamChillu(k), v])
);

function normalizeMalayalamText(raw) {
  let s = normalizeMalayalamChillu(raw);
  if (!ML_SCRIPT_RE.test(s)) return s;

  // Transliterate Malayalam Unicode digits ൦-൯ (U+0D66..U+0D6F) -> ASCII 0-9
  s = s.replace(/[\u0D66-\u0D6F]/g, (c) => String(c.charCodeAt(0) - 0x0d66));

  // Preserve ordinal marker on digits with Malayalam ordinal suffixes (e.g. "8-ാം" -> "8th", "23-ാമത്തെ" -> "23th")
  s = s
    .replace(/(\d+)\s*[-–—]?\s*(?:ാമത്തെ|ആമത്തെ|ാം|ആം)(?=\s|$|[.,;!?])/g, '$1th')
    .replace(/(\d+)\s*[-–—]?\s*(?:ന്റെ|ിന്റെ|ൽ|ിൽ)(?=\s|$|[.,;!?])/g, '$1')
    .replace(/(\d+)\s*[-–—]?\s*ഉം\s+(\d+)\s*[-–—]?\s*ഉം(?=\s|$|[.,;!?])/g, '$1 and $2')
    .replace(/(\d+)\s*[-–—]?\s*ഉം(?=\s|$|[.,;!?])/g, '$1')
    .replace(/അധ്യായത്തിലാണ്|അദ്ധ്യായത്തിലാണ്|അധ്യായത്തിൽ|അദ്ധ്യായത്തിൽ|അധ്യായത്തിലെ|അദ്ധ്യായത്തിലെ|അധ്യായത്തിന്റെ|അദ്ധ്യായത്തിന്റെ|അധ്യായമാണ്|അദ്ധ്യായമാണ്|അധ്യായംാണ്|അധ്യായത്തിലേക്ക്|അദ്ധ്യായത്തിലേക്ക്|അധ്യായങ്ങളിൽ|അദ്ധ്യായങ്ങളിൽ/g, 'അധ്യായം')
    .replace(/വാക്യത്തിലേക്ക്|വാക്യത്തിലേക്കു|വാക്യത്തിലാണ്|വാക്യങ്ങളിലാണ്|വാക്യത്തിൽ|വാക്യത്തിലെ|വാക്യത്തിന്റെ|വാക്യങ്ങളിൽ|വാക്യത്തി|വാക്യമൊക്കെ|വാക്യംാണ്|വാക്യമാണ്/g, 'വാക്യം')
    // Polite filler "ഒന്ന്" ("just/please") after book/chapter/verse noun and before a reading verb
    // ("വാക്യം ഒന്ന് വായിക്കാമോ", "ലേഖനം ഒന്ന് എടുക്കണം") — never strip after a chapter number ("42-ൽ ഒന്ന് വായിക്കാം").
    .replace(/(വാക്യം|ലേഖനം|പുസ്തകം|അധ്യായം)\s+ഒന്ന്(?=\s+(?:വായിക്കാം|വായിക്കാമോ|വായിക്കണം|വായിക്കുക|നോക്കാം|എടുക്കാം|എടുക്കണം|കേൾക്കാം))/g, '$1')
    // Run-together speech: "വാക്യമൊന്ന്" is "വാക്യം ഒന്ന്" (verse one)
    .replace(/വാക്യമൊന്ന്/g, 'വാക്യം ഒന്ന്')
    .replace(/(^|\s)(?:വചനത്തിൽ|വചനത്തിലെ|വചനത്തിന്റെ|വചനങ്ങളിൽ|വചനങ്ങളിലേക്ക്|വചനങ്ങളിലാണ്|വചനത്തിലാണ്|വചനങ്ങളിലെ)(?=\s|$|[.,;!?])/g, '$1വചനം')
    .replace(/(ന്|ിന്|ക്ക്)\s+എഴുതിയ\s+ലേഖനം/g, '$1 ലേഖനം') // "ഫിലേമോന് എഴുതിയ ലേഖനം" = the letter to Philemon
    .replace(/മുതലുള്ള/g, 'മുതൽ')
    .replace(/(^|\s)(?:മുതലാ|മുതല)(?=\s|$|[.,;!?])/g, '$1മുതൽ')
    // Run-together ordinal + chapter: "അഞ്ചാമധായം" is "അഞ്ചാം അധ്യായം" (fifth chapter), "പതിനേഴാംധായ" -> "പതിനേഴാം അധ്യായം"
    .replace(/\u0D3E(?:\u0D2E|\u0D02)(?:\u0D27\u0D4D\u0D2F\u0D3E\u0D2F\u0D02|\u0D27\u0D3E\u0D2F\u0D02|\u0D27\u0D3E\u0D2F|\u0D26\u0D4D\u0D27\u0D4D\u0D2F\u0D3E\u0D2F\u0D02|\u0D26\u0D4D\u0D27\u0D3E\u0D2F\u0D02|\u0D26\u0D4D\u0D27\u0D3E\u0D2F)/g, '\u0D3E\u0D02 \u0D05\u0D27\u0D4D\u0D2F\u0D3E\u0D2F\u0D02')
    .replace(/(^|\s)(?:മധ്യായത്തിന്റെ|മധ്യായത്തിൽ|മധ്യായത്തിലെ|മധ്യായം|മധ്യായ|മധ്യയ|\u0D2E\u0D27\u0D3E\u0D2F|അധയായ|അധായ)(?=\s|$|[.,;!?])/g, '$1അധ്യായം')
    .replace(/തോട്ട്/g, 'തൊട്ട്')
    .replace(/തൊട്ടുതാഴെ/g, 'തൊട്ടു താഴെ')
    .replace(/ആദ്യഭാഗം/g, 'ആദ്യ ഭാഗം')
    .replace(/രണ്ടാംഭാഗം/g, 'രണ്ടാം ഭാഗം')
    .replace(/വരെയുള്ള/g, 'വരെ')
    .replace(/ചാപ്റ്റർ|ചാപ്റ്ററിൽ/g, 'chapter')
    .replace(/വേഴ്സുകൾ|വേഴ്സ്|വേഴ്സ|വഴ്സ്|വേർസ്/g, 'verse')
    .replace(/(^|\s)(?:ഫസ്റ്റ്|ഫസ്റ്)(?=\s|$|[.,;!?])/g, '$1first')
    .replace(/(^|\s)(?:സെക്കൻഡ്|സെക്കന്റ്|സെക്കൻറ്)(?=\s|$|[.,;!?])/g, '$1second')
    .replace(/(^|\s)(?:തേർഡ്|തേഡ്)(?=\s|$|[.,;!?])/g, '$1third')
    .replace(/(\d+)\s+ടു\s+(\d+)/g, '$1 to $2');
  return s;
}

function stripMalayalamBookSuffix(rawTok) {
  return stripMalayalamBookSuffixAll(rawTok)[0];
}

// Alternative spellings of a suffix-stripped name: a name that ends in a bare consonant once the ending is removed
// ("എസ്ഥേറ", "തിമൊഥെയൊസ", "ആമോസ") is really written with a chillu or a virama ("എസ്ഥേർ", "തിമൊഥെയൊസ്", "ആമോസ്").
const ML_BARE_TO_CHILLU = { 'റ': 'ർ', 'ള': 'ൾ', 'ണ': 'ൺ', 'ന': 'ൻ', 'ല': 'ൽ' };
function stripMalayalamBookSuffixAll(rawTok) {
  const stripped = stripMalayalamBookSuffixCore(rawTok);
  const tok = normalizeMalayalamChillu(rawTok).trim();
  // A name ending in consonant + virama may be written with the chillu instead ("ഫിലേമോന്" / "ഫിലേമോൻ")
  const chilluEnd = /(ന്|ല്|ര്|ള്|ണ്)$/.exec(stripped);
  const chilluAlt = chilluEnd ? [stripped.slice(0, -2) + { 'ന്': 'ൻ', 'ല്': 'ൽ', 'ര്': 'ർ', 'ള്': 'ൾ', 'ണ്': 'ൺ' }[chilluEnd[1]]] : [];
  if (stripped === tok || !/[\u0D15-\u0D39]$/.test(stripped)) return [stripped, ...chilluAlt];
  const last = stripped.slice(-1);
  const out = [stripped, `${stripped}്`];
  if (ML_BARE_TO_CHILLU[last]) out.push(stripped.slice(0, -1) + ML_BARE_TO_CHILLU[last]);
  return out;
}

function stripMalayalamBookSuffixCore(rawTok) {
  const tok = normalizeMalayalamChillu(rawTok).trim();
  if (!tok || !ML_SCRIPT_RE.test(tok) || tok.length < 4) return tok;
  if (tok.endsWith('രുടെ') && tok.length > 6) return tok.slice(0, -4) + 'ർ';
  if (tok.endsWith('ളുടെ') && tok.length > 6) return tok.slice(0, -4) + 'ൾ';
  if (tok.endsWith('ലിന്റെ') && tok.length > 8) return tok.slice(0, -6) + 'ൽ';
  const amEndings = ['മാണ്', 'മൊക്കെ', 'ത്തിൽ', 'ത്തിലെ', 'ത്തിന്റെ', 'ത്തി'];
  for (const suf of amEndings) {
    if (tok.endsWith(suf) && tok.length > suf.length + 2) {
      return tok.slice(0, -suf.length) + 'ം';
    }
  }
  // Names ending in -ം / -ൾ take "മിൽ" / "ങ്ങളിൽ" in the locative (നഹൂമിൽ, സദൃശവാക്യങ്ങളിൽ)
  if (tok.endsWith('മിൽ') && tok.length > 5) return tok.slice(0, -3) + 'ം';
  if (tok.endsWith('ങ്ങളിൽ') && tok.length > 8) return tok.slice(0, -6) + 'ങ്ങൾ';
  // Names ending in -ാ take a glide: എസ്രായുടെ / എസ്രായിൽ -> എസ്രാ
  for (const suf of ['യുടെ', 'യിൽ']) {
    if (tok.endsWith(suf) && tok.length > suf.length + 2) return tok.slice(0, -suf.length);
  }
  const bareEndings = ['ാണ്', 'ിന്റെ', 'ന്റെ', 'ുടെ', 'ക്ക്', 'ിൽ', 'ിലെ', 'ിന്'];
  for (const suf of bareEndings) {
    if (tok.endsWith(suf) && tok.length > suf.length + 2) {
      return tok.slice(0, -suf.length);
    }
  }
  return tok;
}

// Systematic Malayalam number word parser (1..176, cardinal + ordinal + possessive + joined compounds)
const ML_UNITS = [
  ['ഒന്നാമത്തെ', 1, true], ['ഒന്നാമതാ', 1, true], ['ഒന്നാമത്', 1, true], ['ഒന്നാം', 1, true], ['ഒന്നിന്റെ', 1, false], ['ഒന്ന്', 1, false], ['ഒന്നു', 1, false],
  ['രണ്ടാമത്തെ', 2, true], ['രണ്ടാമതാ', 2, true], ['രണ്ടാമത്', 2, true], ['രണ്ടാം', 2, true], ['രണ്ടിന്റെ', 2, false], ['രണ്ട്', 2, false], ['രണ്ടു', 2, false],
  ['മൂന്നാമത്തെ', 3, true], ['മൂന്നാമതാ', 3, true], ['മൂന്നാമത്', 3, true], ['മൂന്നാം', 3, true], ['മൂന്നിന്റെ', 3, false], ['മൂന്ന്', 3, false], ['മൂന്നു', 3, false],
  ['നാലാമത്തെ', 4, true], ['നാലാം', 4, true], ['നാലിന്റെ', 4, false], ['നാല്', 4, false], ['നാലു', 4, false],
  ['അഞ്ചാമത്തെ', 5, true], ['അഞ്ചാം', 5, true], ['അഞ്ചിന്റെ', 5, false], ['അഞ്ച്', 5, false], ['അഞ്ചു', 5, false],
  ['ആറാമത്തെ', 6, true], ['ആറാം', 6, true], ['ആറിന്റെ', 6, false], ['ആറ്', 6, false], ['ആറു', 6, false],
  ['ഏഴാമത്തെ', 7, true], ['ഏഴാം', 7, true], ['ഏഴിന്റെ', 7, false], ['ഏഴ്', 7, false], ['ഏഴു', 7, false],
  ['എട്ടാമത്തെ', 8, true], ['എട്ടാം', 8, true], ['എട്ടിന്റെ', 8, false], ['എട്ട്', 8, false], ['എട്ടു', 8, false],
  ['ഒമ്പതാമത്തെ', 9, true], ['ഒൻപതാമത്തെ', 9, true], ['ഒമ്പതാം', 9, true], ['ഒൻപതാം', 9, true], ['ഒമ്പതിന്റെ', 9, false], ['ഒൻപതിന്റെ', 9, false], ['ഒമ്പത്', 9, false], ['ഒൻപത്', 9, false],
];

const ML_TEENS_EXACT = [
  ['പത്താമത്തെ', 10, true], ['പത്താം', 10, true], ['പത്തിന്റെ', 10, false], ['പത്ത്', 10, false], ['പത്തു', 10, false],
  ['പതിനൊന്നാമത്തെ', 11, true], ['പതിനൊന്നാം', 11, true], ['പതിനൊന്നിന്റെ', 11, false], ['പതിനൊന്ന്', 11, false],
  ['പന്ത്രണ്ടാമത്തെ', 12, true], ['പന്ത്രണ്ടാം', 12, true], ['പന്ത്രണ്ടിന്റെ', 12, false], ['പന്ത്രണ്ട്', 12, false],
  ['പതിമൂന്നാമത്തെ', 13, true], ['പതിമൂന്നാം', 13, true], ['പതിമൂന്ന്', 13, false],
  ['പതിനാലാമത്തെ', 14, true], ['പതിനാലാം', 14, true], ['പതിനാല്', 14, false],
  ['പതിനഞ്ചാമത്തെ', 15, true], ['പതിനഞ്ചാം', 15, true], ['പതിനഞ്ച്', 15, false],
  ['പതിനാറാമത്തെ', 16, true], ['പതിനാറാം', 16, true], ['പതിനാറ്', 16, false],
  ['പതിനേഴാമത്തെ', 17, true], ['പതിനേഴാം', 17, true], ['പതിനേഴ്', 17, false],
  ['പതിനെട്ടാമത്തെ', 18, true], ['പതിനെട്ടാം', 18, true], ['പതിനെട്ട്', 18, false],
  ['പത്തൊമ്പതാമത്തെ', 19, true], ['പത്തൊൻപതാമത്തെ', 19, true], ['പത്തൊമ്പതാം', 19, true], ['പത്തൊൻപതാം', 19, true], ['പത്തൊമ്പത്', 19, false], ['പത്തൊൻപത്', 19, false],
];

// Tens exact forms (20, 30, ..., 90)
const ML_TENS_EXACT = [
  ['ഇരുപതാമത്തെ', 20, true], ['ഇരുപതാം', 20, true], ['ഇരുപതിന്റെ', 20, false], ['ഇരുപത്', 20, false],
  ['മുപ്പതാമത്തെ', 30, true], ['മുപ്പതാം', 30, true], ['മുപ്പതിന്റെ', 30, false], ['മുപ്പത്', 30, false],
  ['നാൽപ്പതാമത്തെ', 40, true], ['നാൽപതാമത്തെ', 40, true], ['നാൽപ്പതാം', 40, true], ['നാൽപതാം', 40, true], ['നാൽപ്പത്', 40, false], ['നാൽപത്', 40, false],
  ['അമ്പതാമത്തെ', 50, true], ['അൻപതാമത്തെ', 50, true], ['അമ്പതാം', 50, true], ['അൻപതാം', 50, true], ['അമ്പത്', 50, false], ['അൻപത്', 50, false],
  ['അറുപതാമത്തെ', 60, true], ['അറുപതാം', 60, true], ['അറുപത്', 60, false],
  ['എഴുപതാമത്തെ', 70, true], ['എഴുപതാം', 70, true], ['എഴുപത്', 70, false],
  ['എൺപതാമത്തെ', 80, true], ['എൺപതാം', 80, true], ['എൺപത്', 80, false],
  ['തൊണ്ണൂറാമത്തെ', 90, true], ['തൊണ്ണൂറാം', 90, true], ['തൊണ്ണൂറ്', 90, false],
];

// Compound tens prefixes for 21..99 (joined Malayalam forms like ഇരുപത്തിമൂന്നാം, എഴുപത്താറ്)
const ML_TENS_PREFIXES = [
  ['ഇരുപത്തി', 20], ['ഇരുപത്ത', 20],
  ['മുപ്പത്തി', 30], ['മുപ്പത്ത', 30],
  ['നാൽപ്പത്തി', 40], ['നാൽപ്പത്ത', 40], ['നാൽപത്തി', 40], ['നാൽപത്ത', 40],
  ['അമ്പത്തി', 50], ['അമ്പത്ത', 50], ['അൻപത്തി', 50], ['അൻപത്ത', 50],
  ['അറുപത്തി', 60], ['അറുപത്ത', 60],
  ['എഴുപത്തി', 70], ['എഴുപത്ത', 70],
  ['എൺപത്തി', 80], ['എൺപത്ത', 80],
  ['തൊണ്ണൂറ്റി', 90], ['തൊണ്ണൂറ്റ', 90],
];

// Sandhi-elided unit tails after "-ത്ത" (e.g. ഇരുപത്തൊന്ന് -> ൊന്ന് = 1, ഇരുപത്തഞ്ച് -> ഞ്ച് = 5, എഴുപത്താറ് -> ാറ് = 6)
const ML_SANDHI_UNIT_TAILS = [
  ['ൊന്നാമത്തെ', 1, true], ['ൊന്നാം', 1, true], ['ൊന്നിന്റെ', 1, false], ['ൊന്ന്', 1, false],
  ['ഞ്ചാമത്തെ', 5, true], ['ഞ്ചാം', 5, true], ['ഞ്ചിന്റെ', 5, false], ['ഞ്ച്', 5, false],
  ['ാറാമത്തെ', 6, true], ['ാറാം', 6, true], ['ാറിന്റെ', 6, false], ['ാറ്', 6, false],
  ['േഴാമത്തെ', 7, true], ['േഴാം', 7, true], ['േഴിന്റെ', 7, false], ['േഴ്', 7, false],
  ['െട്ടാമത്തെ', 8, true], ['െട്ടാം', 8, true], ['െട്ടിന്റെ', 8, false], ['െട്ട്', 8, false],
  ['ൊമ്പതാമത്തെ', 9, true], ['ൊൻപതാമത്തെ', 9, true], ['ൊമ്പതാം', 9, true], ['ൊൻപതാം', 9, true], ['ൊമ്പത്', 9, false], ['ൊൻപത്', 9, false],
];

const ML_EXACT_NUM_MAP = new Map();
for (const [w, v, o] of [...ML_UNITS, ...ML_TEENS_EXACT, ...ML_TENS_EXACT]) {
  ML_EXACT_NUM_MAP.set(w, { value: v, isOrd: o });
}
// Common ASR variants from v1 + exact 100
ML_EXACT_NUM_MAP.set('ഇരുപത്തിമോന്', { value: 23, isOrd: false });
ML_EXACT_NUM_MAP.set('ഇരുത്തിമും', { value: 23, isOrd: false });
ML_EXACT_NUM_MAP.set('നൂറ്', { value: 100, isOrd: false });
ML_EXACT_NUM_MAP.set('നൂറു', { value: 100, isOrd: false });
ML_EXACT_NUM_MAP.set('നൂറാം', { value: 100, isOrd: true });
ML_EXACT_NUM_MAP.set('നൂറാമത്തെ', { value: 100, isOrd: true });

// Manglish cardinal/ordinal numbers (1..10)
const MANGLISH_NUM_MAP = new Map([
  ['onnu', { value: 1, isOrd: false }],
  ['onnam', { value: 1, isOrd: true }],
  ['randu', { value: 2, isOrd: false }],
  ['randam', { value: 2, isOrd: true }],
  ['moonnu', { value: 3, isOrd: false }],
  ['moonnam', { value: 3, isOrd: true }],
  ['naalu', { value: 4, isOrd: false }],
  ['naalam', { value: 4, isOrd: true }],
  ['anchu', { value: 5, isOrd: false }],
  ['ancham', { value: 5, isOrd: true }],
  ['aaru', { value: 6, isOrd: false }],
  ['aaram', { value: 6, isOrd: true }],
  ['ezhu', { value: 7, isOrd: false }],
  ['ezham', { value: 7, isOrd: true }],
  ['ettu', { value: 8, isOrd: false }],
  ['ettam', { value: 8, isOrd: true }],
  ['ompathu', { value: 9, isOrd: false }],
  ['pathu', { value: 10, isOrd: false }],
]);

function _parseSubHundred(tok) {
  if (ML_EXACT_NUM_MAP.has(tok)) return ML_EXACT_NUM_MAP.get(tok);
  for (const [pref, tensVal] of ML_TENS_PREFIXES) {
    if (!tok.startsWith(pref)) continue;
    const rem = tok.slice(pref.length);
    if (!rem) continue;
    if (ML_EXACT_NUM_MAP.has(rem)) {
      const sub = ML_EXACT_NUM_MAP.get(rem);
      if (sub.value >= 1 && sub.value <= 9) {
        return { value: tensVal + sub.value, isOrd: sub.isOrd };
      }
    }
    // Malayalam y-glide sandhi after "-ത്തി" (e.g. ഇരുപത്തിയേഴാം -> യേഴാം -> ഏഴാം, ഇരുപത്തിയെട്ട് -> എട്ട്)
    if (rem.startsWith('യ')) {
      const tail = rem.slice(1);
      const unglided =
        tail.startsWith('േ') ? 'ഏ' + tail.slice(1)
        : tail.startsWith('െ') ? 'എ' + tail.slice(1)
        : tail.startsWith('ൊ') ? 'ഒ' + tail.slice(1)
        : tail.startsWith('ാ') ? 'ആ' + tail.slice(1)
        : 'അ' + tail;
      if (ML_EXACT_NUM_MAP.has(unglided)) {
        const sub = ML_EXACT_NUM_MAP.get(unglided);
        if (sub.value >= 1 && sub.value <= 9) {
          return { value: tensVal + sub.value, isOrd: sub.isOrd };
        }
      }
    }
    for (const [tail, uv, uOrd] of ML_SANDHI_UNIT_TAILS) {
      if (rem === tail) return { value: tensVal + uv, isOrd: uOrd };
    }
  }
  return null;
}

function parseMalayalamNumber(rawTok) {
  const direct = _parseMalayalamNumberCore(rawTok);
  if (direct) return direct;
  // Possessive of any cardinal the table does not list one by one, plus dropped-'i' ASR variants
  const tok = normalizeMalayalamChillu(rawTok).trim().replace(/ിറെ$/, 'ിന്റെ');
  if (ML_SCRIPT_RE.test(tok)) {
    if (tok.endsWith('ിന്റെ')) {
      const base = _parseMalayalamNumberCore(tok.slice(0, -5) + '്');
      if (base && !base.isOrd) return { ...base, isPossessive: true };
    }
    if (tok.endsWith('\u0D28\u0D4D\u0D31\u0D46') && tok.length > 5) {
      const base = _parseMalayalamNumberCore(tok.slice(0, -4) + '\u0D4D');
      if (base && !base.isOrd && !base.isPossessive) return { ...base, isPossessive: true };
    }
    if (tok.endsWith('\u0D31\u0D46') && tok.length > 4 && /[\u0D15-\u0D39]$/.test(tok.slice(0, -2))) {
      const base = _parseMalayalamNumberCore(tok.slice(0, -2) + '\u0D4D');
      if (base && !base.isOrd && !base.isPossessive) return { ...base, isPossessive: true };
    }
    // Locative "-il" / "-ilum" on cardinals >= 2 (e.g. moonnil, ezhil, ettil, aarilum, ettilum, pathinettil, irupaththimoonnil)
    if (tok.endsWith('\u0D3F\u0D32\u0D41\u0D02') && tok.length > 5) {
      const base = _parseMalayalamNumberCore(tok.slice(0, -4) + '\u0D4D');
      if (base && !base.isOrd && !base.isPossessive && base.value >= 2) return base;
    }
    if (tok.endsWith('\u0D3F\u0D7D') && tok.length > 3) {
      const base = _parseMalayalamNumberCore(tok.slice(0, -2) + '\u0D4D');
      if (base && !base.isOrd && !base.isPossessive && base.value >= 2) return base;
    }
    // Recognisers often drop the final vowel sign: "randa" / "moonna" / "naala" for 2 / 3 / 4
    if (ML_BARE_CONSONANT_END_RE.test(tok)) {
      const base = _parseMalayalamNumberCore(tok + '്');
      if (base && !base.isOrd && !base.isPossessive && base.value >= 2) return base;
    }
  }
  return null;
}

function _parseMalayalamNumberCore(rawTok) {
  // Speech recognisers often drop the ന് of the possessive ending: "അഞ്ചിറെ" for "അഞ്ചിന്റെ"
  const tok = normalizeMalayalamChillu(rawTok).trim().replace(/ിറെ$/, 'ിന്റെ');
  if (!tok) return null;

  if (!ML_SCRIPT_RE.test(tok)) {
    return MANGLISH_NUM_MAP.get(tok.toLowerCase()) || parseManglishNumber(tok) || null;
  }

  const isPossessive = tok.endsWith('ന്റെ');

  // Transliterated English number words spoken inside Malayalam ASR (e.g. വൺ/ടു/ത്രീ)
  if (TRANSLIT_NUM_MAP.has(tok)) {
    const entry = TRANSLIT_NUM_MAP.get(tok);
    return typeof entry === 'number' ? { value: entry, isOrd: false, isPossessive } : { ...entry, isPossessive };
  }

  // Exact 1..100 or compound 21..99
  const sub = _parseSubHundred(tok);
  if (sub) return { ...sub, isPossessive };

  // Hundreds 101..176: "നൂറ്റി..." / "നൂറ്റ..." / "നൂറ്റിപ്പ..." / "നൂറ്റിയെ..."
  const hundredPrefixes = ['നൂറ്റിയ', 'നൂറ്റിപ്പ', 'നൂറ്റി', 'നൂറ്റ'];
  for (const hp of hundredPrefixes) {
    if (!tok.startsWith(hp)) continue;
    let rem = tok.slice(hp.length);
    if (hp === 'നൂറ്റിപ്പ') rem = 'പ' + rem;
    if (hp === 'നൂറ്റിയ') {
      // e.g. നൂറ്റിയെഴുപത്താറ് -> rem='െഴുപത്താറ്' -> 'എ' + 'ഴുപത്താറ്'
      if (rem.startsWith('െ')) rem = 'എ' + rem.slice(1);
      else if (rem.startsWith('േ')) rem = 'ഏ' + rem.slice(1);
      else if (rem.startsWith('ി')) rem = 'ഇ' + rem.slice(1);
      else if (rem.startsWith('ൊ')) rem = 'ഒ' + rem.slice(1);
      else if (rem.startsWith('ാ')) rem = 'ആ' + rem.slice(1);
      else rem = 'അ' + rem;
    } else if (hp === 'നൂറ്റ') {
      // e.g. നൂറ്റൊന്ന് -> 'ഒന്ന്', നൂറ്റഞ്ചാം -> 'അഞ്ചാം', നൂറ്റാറ് -> 'ആറ്', നൂറ്റെട്ട് -> 'എട്ട്'
      if (rem.startsWith('ൊ')) rem = 'ഒ' + rem.slice(1);
      else if (rem.startsWith('െ')) rem = 'എ' + rem.slice(1);
      else if (rem.startsWith('േ')) rem = 'ഏ' + rem.slice(1);
      else if (rem.startsWith('ാ')) rem = 'ആ' + rem.slice(1);
      else if (rem.startsWith('ി')) rem = 'ഇ' + rem.slice(1);
      else rem = 'അ' + rem;
    }
    const tail = _parseSubHundred(rem);
    if (tail && tail.value >= 1 && tail.value <= 76) {
      return { value: 100 + tail.value, isOrd: tail.isOrd, isPossessive };
    }
  }
  return null;
}

const ML_SPACED_TENS_PREFIX_MAP = new Map([
  ['ഇരുപത്തി', 20], ['മുപ്പത്തി', 30], ['നാൽപ്പത്തി', 40], ['നാൽപത്തി', 40], ['നാല്പത്തി', 40],
  ['അമ്പത്തി', 50], ['അൻപത്തി', 50], ['അറുപത്തി', 60], ['എഴുപത്തി', 70], ['എൺപത്തി', 80], ['തൊണ്ണൂറ്റി', 90],
]);
const ML_SPACED_HUNDRED_PREFIXES = new Set(['നൂറ്റി', 'നൂറ്റ']);

// ---------------------------------------------------------------------------
// Grapheme-level approximate matching for Malayalam book names & number words
// ---------------------------------------------------------------------------
const _ML_GRAPHEME_SEG = new Intl.Segmenter('ml', { granularity: 'grapheme' });

function splitMalayalamGraphemes(s) {
  const out = [];
  for (const seg of _ML_GRAPHEME_SEG.segment(String(s || ''))) {
    out.push(seg.segment);
  }
  return out;
}

function graphemeEditDistance(a, b, maxDist) {
  const m = a.length;
  const n = b.length;
  if (Math.abs(m - n) > maxDist) return maxDist + 1;
  if (m === 0) return n;
  if (n === 0) return m;
  let prev = new Int32Array(n + 1);
  let curr = new Int32Array(n + 1);
  for (let j = 0; j <= n; j++) prev[j] = j;
  for (let i = 1; i <= m; i++) {
    curr[0] = i;
    let rowMin = curr[0];
    const ai = a[i - 1];
    for (let j = 1; j <= n; j++) {
      const cost = ai === b[j - 1] ? 0 : 1;
      const v = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
      curr[j] = v;
      if (v < rowMin) rowMin = v;
    }
    if (rowMin > maxDist) return maxDist + 1;
    const tmp = prev;
    prev = curr;
    curr = tmp;
  }
  return prev[n];
}

// Precompute grapheme arrays for all Malayalam-script book aliases (single-word)
const _ML_BOOK_FUZZY_TABLE = [];
for (const [bNumStr, aliases] of Object.entries(ML_BOOK_ALIASES)) {
  const bookNum = Number(bNumStr);
  const seen = new Set();
  for (const rawAlias of aliases) {
    if (!ML_SCRIPT_RE.test(rawAlias) || /\s/.test(rawAlias)) continue;
    const norm = cleanMalayalamUnicode(rawAlias);
    if (seen.has(norm)) continue;
    seen.add(norm);
    const g = splitMalayalamGraphemes(norm);
    if (g.length >= 3) _ML_BOOK_FUZZY_TABLE.push({ bookNum, prefixNum: 0, text: norm, g });
  }
}
for (const [base, bookNums] of Object.entries(ML_NUMBERED_BASE_ALIASES)) {
  if (!ML_SCRIPT_RE.test(base)) continue;
  const norm = cleanMalayalamUnicode(base);
  const g = splitMalayalamGraphemes(norm);
  if (g.length < 3) continue;
  for (let idx = 0; idx < bookNums.length; idx++) {
    _ML_BOOK_FUZZY_TABLE.push({ bookNum: bookNums[idx], prefixNum: idx + 1, text: norm, g });
  }
}

function fuzzyMatchMalayalamBook(rawTok, prefixNum = 0) {
  const cleaned = cleanMalayalamUnicode(rawTok).trim();
  if (!cleaned || !ML_SCRIPT_RE.test(cleaned)) return null;
  if (ML_AUTHOR_DECOYS.has(cleaned)) return null;
  const stripped = stripMalayalamBookSuffix(cleaned);
  const candidates = stripped !== cleaned ? [cleaned, stripped] : [cleaned];

  let best = null;
  let tied = false;

  for (const cand of candidates) {
    const cg = splitMalayalamGraphemes(cand);
    if (cg.length < 3) continue;
    const maxDist = cg.length >= 6 ? 2 : 1;
    for (const entry of _ML_BOOK_FUZZY_TABLE) {
      if (entry.prefixNum !== prefixNum) continue;
      const maxLen = Math.max(cg.length, entry.g.length);
      if (Math.abs(cg.length - entry.g.length) > maxDist) continue;
      const d = graphemeEditDistance(cg, entry.g, maxDist);
      if (d === 0 || d > maxDist) continue;
      if (d / maxLen > 0.34) continue;
      const score = Number((1.0 - d / (maxLen + 1)).toFixed(3));
      if (!best || d < best.dist || (d === best.dist && score > best.score)) {
        best = { bookNum: entry.bookNum, dist: d, score };
        tied = false;
      } else if (d === best.dist && entry.bookNum !== best.bookNum) {
        tied = true;
      }
    }
  }
  if (best && !tied) return best;
  return _fuzzyMatchBookBySound(candidates, prefixNum);
}

// Sound-based comparison for speech-recogniser spelling variants. Malayalam ASR freely swaps voiced/unvoiced and
// aspirated/plain stops and spells "nasal + stop" as anusvara + stop (സങ്കീർത്തനം / സംങ്കീർദനം / സംഗീർത്തം).
// Reducing both words to a coarse sound skeleton makes those variants equal. Still guarded by the caller: a fuzzy
// book name only counts when a chapter/verse number sits next to it, and a tie between two books yields nothing.
const _SOUND_CLASS = {
  'ഖ': 'ക', 'ഗ': 'ക', 'ഘ': 'ക', 'ഛ': 'ച', 'ജ': 'ച', 'ഝ': 'ച', 'ഠ': 'ട', 'ഡ': 'ട', 'ഢ': 'ട',
  'ഥ': 'ത', 'ദ': 'ത', 'ധ': 'ത', 'ഫ': 'പ', 'ബ': 'പ', 'ഭ': 'പ',
};
const _STOPS = 'കഖഗഘചഛജഝടഠഡഢതഥദധപഫബഭ';
function malayalamSoundSkeleton(raw) {
  let s = cleanMalayalamUnicode(raw);
  s = s.replace(new RegExp(`ം(?=[${_STOPS}])`, 'g'), '');
  s = s.replace(new RegExp(`[ങഞണനമ]്(?=[${_STOPS}])`, 'g'), '');
  s = Array.from(s).map((c) => _SOUND_CLASS[c] || c).join('');
  s = s.replace(/(.)്\1/g, '$1');
  // Long and short vowels are interchangeable in recogniser output (ലൂക്കോസ് / ലുക്കൂസ്)
  s = s.replace(/ൂ/g, 'ു').replace(/ീ/g, 'ി').replace(/േ/g, 'െ').replace(/ോ/g, 'ൊ').replace(/ഊ/g, 'ഉ').replace(/ഈ/g, 'ഇ').replace(/ഏ/g, 'എ').replace(/ഓ/g, 'ഒ');
  return s;
}

const _ML_BOOK_SOUND_TABLE = [];
for (const entry of _ML_BOOK_FUZZY_TABLE) {
  const sk = Array.from(malayalamSoundSkeleton(entry.text));
  if (sk.length >= 4) _ML_BOOK_SOUND_TABLE.push({ bookNum: entry.bookNum, prefixNum: entry.prefixNum, sk });
}

function _fuzzyMatchBookBySound(candidates, prefixNum) {
  let best = null;
  let tied = false;
  for (const cand of candidates) {
    const ck = Array.from(malayalamSoundSkeleton(cand));
    if (ck.length < 4) continue;
    for (const entry of _ML_BOOK_SOUND_TABLE) {
      if (entry.prefixNum !== prefixNum) continue;
      const maxDist = Math.min(entry.sk.length, ck.length) >= 6 ? 1 : 0;
      if (Math.abs(ck.length - entry.sk.length) > maxDist) continue;
      const d = graphemeEditDistance(ck, entry.sk, maxDist);
      if (d > maxDist) continue;
      const score = Number((0.9 - 0.1 * d).toFixed(3));
      if (!best || d < best.dist || (d === best.dist && score > best.score)) {
        best = { bookNum: entry.bookNum, dist: d, score };
        tied = false;
      } else if (d === best.dist && entry.bookNum !== best.bookNum) {
        tied = true;
      }
    }
  }
  return best && !tied ? best : null;
}

// Precompute grapheme arrays for Malayalam number words (4+ graphemes, 1..176 cardinal & ordinal)
let _ML_NUM_FUZZY_TABLE = null;
function _getMlNumFuzzyTable() {
  if (_ML_NUM_FUZZY_TABLE) return _ML_NUM_FUZZY_TABLE;
  const table = [];
  const seen = new Set();
  const add = (w, value, isOrd) => {
    const norm = cleanMalayalamUnicode(w);
    if (!ML_SCRIPT_RE.test(norm) || seen.has(norm)) return;
    const g = splitMalayalamGraphemes(norm);
    if (g.length < 4) return;
    seen.add(norm);
    table.push({ text: norm, g, value, isOrd });
  };
  for (const [w, v, o] of [...ML_UNITS, ...ML_TEENS_EXACT, ...ML_TENS_EXACT]) {
    add(w, v, o);
  }
  // Generate canonical compound 21..99 (cardinal + ordinal)
  const canonTens = [
    ['ഇരുപത്തി', 20], ['മുപ്പത്തി', 30], ['നാൽപ്പത്തി', 40], ['നാൽപത്തി', 40],
    ['അമ്പത്തി', 50], ['അൻപത്തി', 50], ['അറുപത്തി', 60], ['എഴുപത്തി', 70],
    ['എൺപത്തി', 80], ['തൊണ്ണൂറ്റി', 90],
  ];
  const canonUnits = [
    ['യൊന്ന്', 'യൊന്നാം', 'യൊന്നാമത്തെ', 1],
    ['രണ്ട്', 'രണ്ടാം', 'രണ്ടാമത്തെ', 2],
    ['മൂന്ന്', 'മൂന്നാം', 'മൂന്നാമത്തെ', 3],
    ['നാല്', 'നാലാം', 'നാലാമത്തെ', 4],
    ['യഞ്ച്', 'യഞ്ചാം', 'യഞ്ചാമത്തെ', 5],
    ['യാറ്', 'യാറാം', 'യാറാമത്തെ', 6],
    ['യേഴ്', 'യേഴാം', 'യേഴാമത്തെ', 7],
    ['യെട്ട്', 'യെട്ടാം', 'യെട്ടാമത്തെ', 8],
    ['യൊമ്പത്', 'യൊമ്പതാം', 'യൊമ്പതാമത്തെ', 9],
  ];
  for (const [tp, tv] of canonTens) {
    for (const [uc, uo, uo2, uv] of canonUnits) {
      add(tp + uc, tv + uv, false);
      add(tp + uo, tv + uv, true);
      add(tp + uo2, tv + uv, true);
    }
  }
  _ML_NUM_FUZZY_TABLE = table;
  return table;
}

function fuzzyMatchMalayalamNumber(rawTok) {
  const cleaned = cleanMalayalamUnicode(rawTok).trim();
  if (!cleaned || !ML_SCRIPT_RE.test(cleaned)) return null;
  const cg = splitMalayalamGraphemes(cleaned);
  if (cg.length < 4) return null;
  const maxDist = cg.length >= 6 ? 2 : 1;
  const table = _getMlNumFuzzyTable();

  let best = null;
  let tied = false;
  for (const entry of table) {
    if (Math.abs(cg.length - entry.g.length) > maxDist) continue;
    const maxLen = Math.max(cg.length, entry.g.length);
    const d = graphemeEditDistance(cg, entry.g, maxDist);
    if (d === 0 || d > maxDist) continue;
    if (d / maxLen > 0.34) continue;
    if (!best || d < best.dist) {
      best = { value: entry.value, isOrd: entry.isOrd, isPossessive: cleaned.endsWith('ന്റെ'), dist: d, isFuzzy: true };
      tied = false;
    } else if (d === best.dist && entry.value !== best.value) {
      tied = true;
    }
  }
  if (!best || tied) return null;
  return best;
}

module.exports = {
  ML_SCRIPT_RE,
  hasMalayalamScript,
  ML_BOOK_ALIASES,
  ML_NUMBERED_BASE_ALIASES,
  ML_CHAPTER_WORDS,
  ML_VERSE_WORDS,
  ML_RANGE_WORDS,
  ML_AUTHOR_DECOYS,
  ML_SPACED_TENS_PREFIX_MAP,
  ML_SPACED_HUNDRED_PREFIXES,
  cleanMalayalamUnicode,
  normalizeMalayalamChillu,
  normalizeMalayalamText,
  stripMalayalamBookSuffix,
  stripMalayalamBookSuffixAll,
  parseMalayalamNumber,
  splitMalayalamGraphemes,
  graphemeEditDistance,
  fuzzyMatchMalayalamBook,
  fuzzyMatchMalayalamNumber,
};
