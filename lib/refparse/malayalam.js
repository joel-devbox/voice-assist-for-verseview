'use strict';

/**
 * Malayalam text-level support for RefParse v2 (Step 2 of v2 Malayalam Architecture):
 *  - Chillu normalization & ordinal/locative suffix stripping
 *  - Malayalam number words 1..176 (cardinal, ordinal, possessive, joined compounds, Manglish)
 *  - 66-book Malayalam Unicode & Manglish alias lexicon
 *  - Malayalam chapter/verse/range keywords (post-positional word order)
 */

const ML_SCRIPT_RE = /[\u0D00-\u0D7F]/;

function hasMalayalamScript(s) {
  return ML_SCRIPT_RE.test(String(s || ''));
}

// 66-book Malayalam Unicode & Manglish aliases (ported from v1 referenceParser.js)
const ML_BOOK_ALIASES = {
  1: ['ഉല്പത്തി', 'ഉൽപ്പത്തി', 'ഉൽപത്തി', 'ഉല്പത്തിയുടെ', 'ഉൽപ്പത്തിയുടെ', 'ulpatti', 'ulppathi'],
  2: ['പുറപ്പാട്', 'പുറപ്പാടു', 'പുറപ്പാടിന്റെ', 'purappadu', 'purappad'],
  3: ['ലേവ്യപുസ്തകം', 'ലേവ്യർ', 'ലേവ്യരുടെ', 'levyapusthakam', 'levyar'],
  4: ['സംഖ്യാപുസ്തകം', 'സംഖ്യ', 'sankhyapusthakam', 'sankhya'],
  5: ['ആവർത്തനപുസ്തകം', 'ആവർത്തനം', 'ആവർത്തനത്തിന്റെ', 'avarthanapusthakam', 'avarthanam'],
  6: ['യോശുവ', 'യോശുവയുടെ', 'yoshuva'],
  7: ['ന്യായാധിപന്മാർ', 'ന്യായാധിപൻമാർ', 'nyayadhipanmar'],
  8: ['രൂത്ത്', 'രൂത്', 'രൂത്തിന്റെ'],
  9: ['1 ശമൂവേൽ', 'ഒന്ന് ശമൂവേൽ', '1 shamuvel', 'onnu shamuvel'],
  10: ['2 ശമൂവേൽ', 'രണ്ട് ശമൂവേൽ', '2 shamuvel', 'randu shamuvel'],
  11: ['1 രാജാക്കന്മാർ', 'ഒന്ന് രാജാക്കന്മാർ', '1 rajakkanmar'],
  12: ['2 രാജാക്കന്മാർ', 'രണ്ട് രാജാക്കന്മാർ', '2 rajakkanmar'],
  13: ['1 ദിനവൃത്താന്തം', 'ഒന്ന് ദിനവൃത്താന്തം', '1 dinavrithantham'],
  14: ['2 ദിനവൃത്താന്തം', 'രണ്ട് ദിനവൃത്താന്തം', '2 dinavrithantham'],
  15: ['എസ്രാ', 'എസ്റാ'],
  16: ['നെഹെമ്യാവ്', 'നെഹമ്യാവ്', 'nehemyavu'],
  17: ['എസ്ഥേർ', 'എസ്തേർ'],
  18: ['ഇയ്യോബ്', 'അയ്യോബ്', 'ഇയ്യോബിന്റെ', 'iyyob', 'iyob'],
  19: [
    'സങ്കീർത്തനങ്ങൾ', 'സങ്കീർത്തനം', 'സങ്കീർത്തനക്കാരൻ', 'സങ്കീർത്തനത്തിന്റെ',
    'സങ്കീർത്തനത്തിലെ', 'സങ്കീർത്തനത്തിൽ', 'സങ്കീർത്തനത്തിന്', 'സങ്കീർത്തനത്തിനു',
    'സങ്കേർത്തിന്', 'സങ്കീർത്തിന്', 'അംഗീർത്തിന്', 'sankeerthanam', 'sankeerthanangal',
  ],
  20: ['സദൃശവാക്യങ്ങൾ', 'സദൃശ്യവാക്യങ്ങൾ', 'sadrishavakyangal', 'sadrisavakyangal'],
  21: ['സഭാപ്രസംഗി', 'പ്രസംഗി', 'sabhaprasangi'],
  22: ['ഉത്തമഗീതം', 'uthamageetham'],
  23: ['യെശയ്യാവ്', 'യശയ്യാവ്', 'ഏശയ്യ', 'യെശയ്യാവിന്റെ', 'yeshayyavu', 'eshaya'],
  24: ['യിരെമ്യാവ്', 'ജെറമിയ', 'യിരെമ്യാവിന്റെ', 'yiremyavu'],
  25: ['വിലാപങ്ങൾ', 'vilapangal'],
  26: ['യെഹെസ്കേൽ', 'യഹെസ്കേൽ', 'yeheskel'],
  27: ['ദാനീയേൽ', 'ദാനിയേൽ', 'ദാനീയേലിന്റെ', 'daniyel'],
  28: ['ഹോശേയ', 'hosheya'],
  29: ['യോവേൽ', 'yovel'],
  30: ['ആമോസ്'],
  31: ['ഓബദ്യാവ്', 'obadyavu'],
  32: ['യോനാ', 'യോന', 'yona'],
  33: ['മീഖാ', 'മീഖ', 'meekha'],
  34: ['നഹൂം', 'nahoom'],
  35: ['ഹബക്കൂക്ക്', 'ഹബക്കൂക്'],
  36: ['സെഫന്യാവ്', 'sephanyavu'],
  37: ['ഹഗ്ഗായി'],
  38: ['സെഖര്യാവ്', 'sekharyavu'],
  39: ['മലാഖി', 'malakhi'],
  40: ['മത്തായി', 'മത്തായിയുടെ', 'mathai', 'mathew'],
  41: ['മർക്കൊസ്', 'മർക്കോസ്', 'മർക്കോസിന്റെ', 'മർക്കൊസിന്റെ', 'markose', 'markos'],
  42: ['ലൂക്കൊസ്', 'ലൂക്കോസ്', 'ലൂക്കോസിന്റെ', 'ലൂക്കൊസിന്റെ', 'lukose', 'lukos'],
  43: ['യോഹന്നാൻ', 'യോഹന്നാന്റെ', 'yohannan'],
  44: [
    'അപ്പൊസ്തലന്മാരുടെ പ്രവൃത്തികൾ', 'പ്രവൃത്തികൾ', 'പ്രവർത്തികൾ',
    'അപ്പോസ്തല പ്രവർത്തികൾ', 'അപ്പോസ്തല പ്രവർത്തി', 'അപ്പോസ്തല പ്രവൃത്തികൾ', 'അപ്പോസ്തല പ്രവൃത്തി',
    'pravarthikal',
  ],
  45: ['റോമർ', 'റോമർക്ക്', 'റോമാ', 'romar'],
  46: ['1 കൊരിന്ത്യർ', 'ഒന്ന് കൊരിന്ത്യർ', '1 korinthiyar', 'onnu korinthiyar'],
  47: ['2 കൊരിന്ത്യർ', 'രണ്ട് കൊരിന്ത്യർ', '2 korinthiyar', 'randu korinthiyar'],
  48: ['ഗലാത്യർ', 'ഗലാത്യർക്ക്', 'galathiyar'],
  49: ['എഫെസ്യർ', 'എഫേസ്യർ', 'എഫെസ്യർക്ക്', 'ephesiyar'],
  50: ['ഫിലിപ്പിയർ', 'ഫിലിപ്പിയർക്ക്', 'philippiyar'],
  51: ['കൊലൊസ്സ്യർ', 'കൊലോസ്യർ', 'kolossyar'],
  52: ['1 തെസ്സലൊനീക്യർ', 'ഒന്ന് തെസ്സലൊനീക്യർ', '1 thessalonikyar'],
  53: ['2 തെസ്സലൊനീക്യർ', 'രണ്ട് തെസ്സലൊനീക്യർ', '2 thessalonikyar'],
  54: ['1 തിമൊഥെയൊസ്', '1 തിമോത്തിയോസ്', 'ഒന്ന് തിമൊഥെയൊസ്', '1 thimotheyos'],
  55: ['2 തിമൊഥെയൊസ്', '2 തിമോത്തിയോസ്', 'രണ്ട് തിമൊഥെയൊസ്', '2 thimotheyos'],
  56: ['തീത്തൊസ്', 'തീത്തോസ്', 'theethos'],
  57: ['ഫിലേമോൻ'],
  58: ['എബ്രായർ', 'ഹെബ്രായർ', 'എബ്രായർക്ക്', 'ebrayar'],
  59: ['യാക്കോബ്', 'യാക്കോബിന്റെ', 'yakkob', 'yakob'],
  60: ['1 പത്രൊസ്', '1 പത്രോസ്', 'ഒന്ന് പത്രോസ്', '1 pathros'],
  61: ['2 പത്രൊസ്', '2 പത്രോസ്', 'രണ്ട് പത്രോസ്', '2 pathros'],
  62: ['1 യോഹന്നാൻ', 'ഒന്ന് യോഹന്നാൻ', '1 yohannan'],
  63: ['2 യോഹന്നാൻ', 'രണ്ട് യോഹന്നാൻ', '2 yohannan'],
  64: ['3 യോഹന്നാൻ', 'മൂന്ന് യോഹന്നാൻ', '3 yohannan'],
  65: ['യൂദാ', 'യൂദ', 'yooda', 'yuda'],
  66: ['വെളിപ്പാട്', 'വെളിപാട്', 'വെളിപ്പാടു', 'velippadu', 'velipad'],
};

// Base Malayalam book stems for numbered books (so "1 കൊരിന്ത്യർ" or "ഒന്ന് കൊരിന്ത്യർ" resolves via prefixNum)
const ML_NUMBERED_BASE_ALIASES = {
  'ശമൂവേൽ': [9, 10],
  'shamuvel': [9, 10],
  'രാജാക്കന്മാർ': [11, 12],
  'rajakkanmar': [11, 12],
  'ദിനവൃത്താന്തം': [13, 14],
  'dinavrithantham': [13, 14],
  'കൊരിന്ത്യർ': [46, 47],
  'korinthiyar': [46, 47],
  'തെസ്സലൊനീക്യർ': [52, 53],
  'thessalonikyar': [52, 53],
  'തിമൊഥെയൊസ്': [54, 55],
  'തിമോത്തിയോസ്': [54, 55],
  'thimotheyos': [54, 55],
  'പത്രൊസ്': [60, 61],
  'പത്രോസ്': [60, 61],
  'pathros': [60, 61],
  'യോഹന്നാൻ': [62, 63, 64],
  'yohannan': [62, 63, 64],
};

const ML_CHAPTER_WORDS = new Set(['അധ്യായം', 'അദ്ധ്യായം', 'adhyaayam', 'adhyayam', 'adhyay']);
const ML_VERSE_WORDS = new Set(['വാക്യം', 'വാക്യങ്ങൾ', 'വാക്യങ്ങളാണ്', 'vaakyam', 'vakyam', 'vakyangal']);
const ML_RANGE_WORDS = new Set(['മുതൽ', 'വരെ', 'muthal', 'vare']);

function normalizeMalayalamChillu(raw) {
  return String(raw || '')
    .replace(/\u0D23\u0D4D\u200D/g, '\u0D7A')
    .replace(/\u0D28\u0D4D\u200D/g, '\u0D7B')
    .replace(/\u0D30\u0D4D\u200D/g, '\u0D7C')
    .replace(/\u0D32\u0D4D\u200D/g, '\u0D7D')
    .replace(/\u0D33\u0D4D\u200D/g, '\u0D7E')
    .replace(/[\u200B-\u200D\uFEFF]/g, '');
}

function normalizeMalayalamText(raw) {
  let s = normalizeMalayalamChillu(raw);
  if (!ML_SCRIPT_RE.test(s)) return s;

  // Preserve ordinal marker on digits with Malayalam ordinal suffixes (e.g. "8-ാം" -> "8th", "23-ാമത്തെ" -> "23th")
  s = s
    .replace(/(\d+)\s*[-–—]?\s*(?:ാമത്തെ|ആമത്തെ|ാം|ആം)(?=\s|$|[.,;!?])/g, '$1th')
    .replace(/(\d+)\s*[-–—]?\s*(?:ന്റെ|ിന്റെ)(?=\s|$|[.,;!?])/g, '$1')
    .replace(/അധ്യായത്തിൽ|അദ്ധ്യായത്തിൽ|അധ്യായത്തിലെ|അദ്ധ്യായത്തിലെ|അധ്യായത്തിന്റെ|അദ്ധ്യായത്തിന്റെ/g, 'അധ്യായം')
    .replace(/വാക്യത്തിൽ|വാക്യത്തിലെ|വാക്യത്തിന്റെ|വാക്യങ്ങളിൽ/g, 'വാക്യം');
  return s;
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
    for (const [tail, uv, uOrd] of ML_SANDHI_UNIT_TAILS) {
      if (rem === tail) return { value: tensVal + uv, isOrd: uOrd };
    }
  }
  return null;
}

function parseMalayalamNumber(rawTok) {
  const tok = normalizeMalayalamChillu(rawTok).trim();
  if (!tok) return null;

  if (!ML_SCRIPT_RE.test(tok)) {
    return MANGLISH_NUM_MAP.get(tok.toLowerCase()) || null;
  }

  // Exact 1..100 or compound 21..99
  const sub = _parseSubHundred(tok);
  if (sub) return sub;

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
      return { value: 100 + tail.value, isOrd: tail.isOrd };
    }
  }
  return null;
}

module.exports = {
  ML_SCRIPT_RE,
  hasMalayalamScript,
  ML_BOOK_ALIASES,
  ML_NUMBERED_BASE_ALIASES,
  ML_CHAPTER_WORDS,
  ML_VERSE_WORDS,
  ML_RANGE_WORDS,
  normalizeMalayalamChillu,
  normalizeMalayalamText,
  parseMalayalamNumber,
};
