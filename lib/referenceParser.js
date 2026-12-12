const bibleStore = require('./bibleStore');

// Additional spoken English, Malayalam Unicode, and Manglish aliases per bookNum (1-66)
const BOOK_ALIASES = {
  1: ['genesis', 'gen', 'ഉല്പത്തി', 'ഉൽപ്പത്തി', 'ഉല്പത്തിയുടെ', 'ഉൽപ്പത്തിയുടെ', 'ulpatti', 'ulppathi'],
  2: ['exodus', 'ex', 'exod', 'പുറപ്പാട്', 'പുറപ്പാടു', 'പുറപ്പാടിന്റെ', 'purappadu', 'purappad'],
  3: ['leviticus', 'lev', 'ലേവ്യപുസ്തകം', 'ലേവ്യർ', 'ലേവ്യരുടെ', 'levyapusthakam', 'levyar'],
  4: ['numbers', 'num', 'സംഖ്യാപുസ്തകം', 'സംഖ്യ', 'sankhyapusthakam', 'sankhya'],
  5: ['deuteronomy', 'deut', 'ആവർത്തനപുസ്തകം', 'ആവർത്തനം', 'ആവർത്തനത്തിന്റെ', 'avarthanapusthakam', 'avarthanam'],
  6: ['joshua', 'josh', 'യോശുവ', 'യോശുവയുടെ', 'yoshuva', 'joshua'],
  7: ['judges', 'judg', 'ന്യായാധിപന്മാർ', 'ന്യായാധിപൻമാർ', 'nyayadhipanmar'],
  8: ['ruth', 'രൂത്ത്', 'രൂത്', 'രൂത്തിന്റെ', 'ruth'],
  9: ['1 samuel', 'first samuel', '1st samuel', '1 sam', '1 ശമൂവേൽ', 'ഒന്ന് ശമൂവേൽ', '1 shamuvel', 'onnu shamuvel'],
  10: ['2 samuel', 'second samuel', '2nd samuel', '2 sam', '2 ശമൂവേൽ', 'രണ്ട് ശമൂവേൽ', '2 shamuvel', 'randu shamuvel'],
  11: ['1 kings', 'first kings', '1st kings', '1 രാജാക്കന്മാർ', 'ഒന്ന് രാജാക്കന്മാർ', '1 rajakkanmar'],
  12: ['2 kings', 'second kings', '2nd kings', '2 രാജാക്കന്മാർ', 'രണ്ട് രാജാക്കന്മാർ', '2 rajakkanmar'],
  13: ['1 chronicles', 'first chronicles', '1st chronicles', '1 ദിനവൃത്താന്തം', 'ഒന്ന് ദിനവൃത്താന്തം', '1 dinavrithantham'],
  14: ['2 chronicles', 'second chronicles', '2nd chronicles', '2 ദിനവൃത്താന്തം', 'രണ്ട് ദിനവൃത്താന്തം', '2 dinavrithantham'],
  15: ['ezra', 'എസ്രാ', 'എസ്റാ', 'ezra'],
  16: ['nehemiah', 'neh', 'നെഹെമ്യാവ്', 'നെഹമ്യാവ്', 'nehemyavu', 'nehemiah'],
  17: ['esther', 'est', 'എസ്ഥേർ', 'എസ്തേർ', 'esther'],
  18: ['job', 'ഇയ്യോബ്', 'അയ്യോബ്', 'ഇയ്യോബിന്റെ', 'iyyob', 'iyob'],
  19: ['psalm', 'psalms', 'psalmist', 'ps', 'psa', 'salms', 'sams', "sam's", 'സങ്കീർത്തനങ്ങൾ', 'സങ്കീർത്തനം', 'സങ്കീർത്തനക്കാരൻ', 'സങ്കീർത്തനത്തിന്റെ', 'സങ്കീർത്തനത്തിലെ', 'സങ്കീർത്തനത്തിൽ', 'സങ്കീർത്തനത്തിന്', 'സങ്കീർത്തനത്തിനു', 'സങ്കേർത്തിന്', 'സങ്കീർത്തിന്', 'അംഗീർത്തിന്', 'sankeerthanam', 'sankeerthanangal'],
  20: ['proverbs', 'prov', 'pro', 'സദൃശവാക്യങ്ങൾ', 'സദൃശ്യവാക്യങ്ങൾ', 'sadrishavakyangal', 'sadrisavakyangal'],
  21: ['ecclesiastes', 'eccl', 'ecc', 'സഭാപ്രസംഗി', 'പ്രസംഗി', 'sabhaprasangi'],
  22: ['song of solomon', 'song of songs', 'songs', 'sos', 'ഉത്തമഗീതം', 'uthamageetham'],
  23: ['isaiah', 'isa', 'യെശയ്യാവ്', 'യശയ്യാവ്', 'ഏശയ്യ', 'യെശയ്യാവിന്റെ', 'yeshayyavu', 'eshaya'],
  24: ['jeremiah', 'jer', 'യിരെമ്യാവ്', 'ജെറമിയ', 'യിരെമ്യാവിന്റെ', 'yiremyavu'],
  25: ['lamentations', 'lam', 'വിലാപങ്ങൾ', 'vilapangal'],
  26: ['ezekiel', 'ezek', 'യെഹെസ്കേൽ', 'യഹെസ്കേൽ', 'yeheskel'],
  27: ['daniel', 'dan', 'ദാനീയേൽ', 'ദാനിയേൽ', 'ദാനീയേലിന്റെ', 'daniyel'],
  28: ['hosea', 'hos', 'ഹോശേയ', 'hosheya'],
  29: ['joel', 'യോവേൽ', 'yovel'],
  30: ['amos', 'ആമോസ്', 'amos'],
  31: ['obadiah', 'obad', 'ഓബദ്യാവ്', 'obadyavu'],
  32: ['jonah', 'jon', 'യോനാ', 'യോന', 'yona'],
  33: ['micah', 'mic', 'മീഖാ', 'മീഖ', 'meekha'],
  34: ['nahum', 'nah', 'നഹൂം', 'nahoom'],
  35: ['habakkuk', 'hab', 'ഹബക്കൂക്ക്', 'habakkuk'],
  36: ['zephaniah', 'zeph', 'സെഫന്യാവ്', 'sephanyavu'],
  37: ['haggai', 'hag', 'ഹഗ്ഗായി', 'haggai'],
  38: ['zechariah', 'zech', 'സെഖര്യാവ്', 'sekharyavu'],
  39: ['malachi', 'mal', 'മലാഖി', 'malakhi'],
  40: ['matthew', 'matt', 'mt', 'മത്തായി', 'മത്തായിയുടെ', 'mathai', 'mathew'],
  41: ['mark', 'mk', 'മർക്കൊസ്', 'മർക്കോസ്', 'മർക്കോസിന്റെ', 'മർക്കൊസിന്റെ', 'markose', 'markos'],
  42: ['luke', 'lk', 'ലൂക്കൊസ്', 'ലൂക്കോസ്', 'ലൂക്കോസിന്റെ', 'ലൂക്കൊസിന്റെ', 'lukose', 'lukos'],
  43: ['john', 'jn', 'യോഹന്നാൻ', 'യോഹന്നാന്റെ', 'yohannan'],
  44: ['acts', 'അപ്പൊസ്തലന്മാരുടെ പ്രവൃത്തികൾ', 'പ്രവൃത്തികൾ', 'പ്രവർത്തികൾ', 'അപ്പോസ്തല പ്രവർത്തികൾ', 'അപ്പോസ്തല പ്രവർത്തി', 'അപ്പോസ്തല പ്രവൃത്തികൾ', 'അപ്പോസ്തല പ്രവൃത്തി', 'pravarthikal'],
  45: ['romans', 'rom', 'റോമർ', 'റോമർക്ക്', 'റോമാ', 'romar'],
  46: ['1 corinthians', 'first corinthians', '1st corinthians', '1 cor', '1 കൊരിന്ത്യർ', 'ഒന്ന് കൊരിന്ത്യർ', '1 korinthiyar', 'onnu korinthiyar'],
  47: ['2 corinthians', 'second corinthians', '2nd corinthians', '2 cor', '2 കൊരിന്ത്യർ', 'രണ്ട് കൊരിന്ത്യർ', '2 korinthiyar', 'randu korinthiyar'],
  48: ['galatians', 'gal', 'ഗലാത്യർ', 'ഗലാത്യർക്ക്', 'galathiyar'],
  49: ['ephesians', 'eph', 'എഫെസ്യർ', 'എഫേസ്യർ', 'എഫെസ്യർക്ക്', 'ephesiyar'],
  50: ['philippians', 'phil', 'ഫിലിപ്പിയർ', 'ഫിലിപ്പിയർക്ക്', 'philippiyar'],
  51: ['colossians', 'col', 'കൊലൊസ്സ്യർ', 'കൊലോസ്യർ', 'kolossyar'],
  52: ['1 thessalonians', 'first thessalonians', '1st thessalonians', '1 thess', '1 തെസ്സലൊനീക്യർ', 'ഒന്ന് തെസ്സലൊനീക്യർ', '1 thessalonikyar'],
  53: ['2 thessalonians', 'second thessalonians', '2nd thessalonians', '2 thess', '2 തെസ്സലൊനീക്യർ', 'രണ്ട് തെസ്സലൊനീക്യർ', '2 thessalonikyar'],
  54: ['1 timothy', 'first timothy', '1st timothy', '1 tim', '1 തിമൊഥെയൊസ്', '1 തിമോത്തിയോസ്', 'ഒന്ന് തിമൊഥെയൊസ്', '1 thimotheyos'],
  55: ['2 timothy', 'second timothy', '2nd timothy', '2 tim', '2 തിമൊഥെയൊസ്', '2 തിമോത്തിയോസ്', 'രണ്ട് തിമൊഥെയൊസ്', '2 thimotheyos'],
  56: ['titus', 'tit', 'തീത്തൊസ്', 'തീത്തോസ്', 'theethos'],
  57: ['philemon', 'phlm', 'ഫിലേമോൻ', 'philemon'],
  58: ['hebrews', 'heb', 'എബ്രായർ', 'ഹെബ്രായർ', 'എബ്രായർക്ക്', 'ebrayar'],
  59: ['james', 'jas', 'യാക്കോബ്', 'യാക്കോബിന്റെ', 'yakkob', 'yakob'],
  60: ['1 peter', 'first peter', '1st peter', '1 pet', '1 പത്രൊസ്', '1 പത്രോസ്', 'ഒന്ന് പത്രോസ്', '1 pathros'],
  61: ['2 peter', 'second peter', '2nd peter', '2 pet', '2 പത്രൊസ്', '2 പത്രോസ്', 'രണ്ട് പത്രോസ്', '2 pathros'],
  62: ['1 john', 'first john', '1st john', '1 jn', '1 യോഹന്നാൻ', 'ഒന്ന് യോഹന്നാൻ', '1 yohannan'],
  63: ['2 john', 'second john', '2nd john', '2 jn', '2 യോഹന്നാൻ', 'രണ്ട് യോഹന്നാൻ', '2 yohannan'],
  64: ['3 john', 'third john', '3rd john', '3 jn', '3 യോഹന്നാൻ', 'മൂന്ന് യോഹന്നാൻ', '3 yohannan'],
  65: ['jude', 'യൂദാ', 'യൂദ', 'yooda', 'yuda'],
  66: ['revelation', 'revelations', 'rev', 'വെളിപ്പാട്', 'വെളിപാട്', 'വെളിപ്പാടു', 'velippadu', 'velipad'],
};

const SPOKEN_NUMBER_REPLACEMENTS = [
  [/\bfirst\b/gi, '1'],
  [/\bsecond\b/gi, '2'],
  [/\bthird\b/gi, '3'],
  [/\b1st\b/gi, '1'],
  [/\b2nd\b/gi, '2'],
  [/\b3rd\b/gi, '3'],
  [/\bone\b/gi, '1'],
  [/\btwo\b/gi, '2'],
  [/\bthree\b/gi, '3'],
  [/\bfour\b/gi, '4'],
  [/\bfive\b/gi, '5'],
  [/\bsix\b/gi, '6'],
  [/\bseven\b/gi, '7'],
  [/\beight\b/gi, '8'],
  [/\bnine\b/gi, '9'],
  [/\bten\b/gi, '10'],
  // Malayalam compound numbers (21-59) before single-digit replacements
  [/ഇരുപത്തൊന്നാം|ഇരുപത്തൊന്ന്|ഇരുപത്തിഒന്ന്/g, '21'],
  [/ഇരുപത്തിരണ്ടാം|ഇരുപത്തിരണ്ട്/g, '22'],
  [/ഇരുപത്തിമൂന്നാം|ഇരുപത്തിമൂന്ന്|ഇരുപത്തിമോന്|ഇരുത്തിമും/g, '23'],
  [/ഇരുപത്തിനാലാം|ഇരുപത്തിനാല്/g, '24'],
  [/ഇരുപത്തഞ്ചാം|ഇരുപത്തഞ്ച്|ഇരുപത്തിഅഞ്ച്/g, '25'],
  [/ഇരുപത്താറാം|ഇരുപത്താറ്/g, '26'],
  [/ഇരുപത്തേഴാം|ഇരുപത്തേഴ്/g, '27'],
  [/ഇരുപത്തെട്ടാം|ഇരുപത്തെട്ട്/g, '28'],
  [/ഇരുപത്തൊമ്പതാം|ഇരുപത്തൊമ്പത്/g, '29'],
  [/മുപ്പത്തൊന്നാം|മുപ്പത്തൊന്ന്/g, '31'],
  [/മുപ്പത്തിരണ്ടാം|മുപ്പത്തിരണ്ട്/g, '32'],
  [/മുപ്പത്തിമൂന്നാം|മുപ്പത്തിമൂന്ന്/g, '33'],
  [/മുപ്പത്തിനാലാം|മുപ്പത്തിനാല്/g, '34'],
  [/മുപ്പത്തഞ്ചാം|മുപ്പത്തഞ്ച്/g, '35'],
  [/മുപ്പതാം|മുപ്പത്/g, '30'],
  [/നാൽപ്പതാം|നാൽപതാം|നാൽപ്പത്|നാൽപത്/g, '40'],
  [/അമ്പതാം|അമ്പത്/g, '50'],
  // Malayalam cardinal, ordinal, and possessive ("-ന്റെ") forms
  [/ഒന്നാമത്തെ|ഒന്നാമതാ|ഒന്നാമത്|ഒന്നാം|ഒന്നിന്റെ|ഒന്ന്/g, '1'],
  [/രണ്ടാമത്തെ|രണ്ടാമതാ|രണ്ടാമത്|രണ്ടാം|രണ്ടിന്റെ|രണ്ട്/g, '2'],
  [/മൂന്നാമത്തെ|മൂന്നാമതാ|മൂന്നാമത്|മൂന്നാം|മൂന്നിന്റെ|മൂന്ന്/g, '3'],
  [/നാലാമത്തെ|നാലാം|നാലിന്റെ|നാല്/g, '4'],
  [/അഞ്ചാമത്തെ|അഞ്ചാം|അഞ്ചിന്റെ|അഞ്ച്/g, '5'],
  [/ആറാമത്തെ|ആറാം|ആറിന്റെ|ആറ്/g, '6'],
  [/ഏഴാമത്തെ|ഏഴാം|ഏഴിന്റെ|ഏഴ്/g, '7'],
  [/എട്ടാമത്തെ|എട്ടാം|എട്ടിന്റെ|എട്ട്/g, '8'],
  [/ഒമ്പതാമത്തെ|ഒൻപതാമത്തെ|ഒമ്പതാം|ഒൻപതാം|ഒമ്പതിന്റെ|ഒൻപതിന്റെ|ഒമ്പത്|ഒൻപത്/g, '9'],
  [/പത്താമത്തെ|പത്താം|പത്തിന്റെ|പത്ത്/g, '10'],
  [/പതിനൊന്നാമത്തെ|പതിനൊന്നാം|പതിനൊന്നിന്റെ|പതിനൊന്ന്/g, '11'],
  [/പന്ത്രണ്ടാമത്തെ|പന്ത്രണ്ടാം|പന്ത്രണ്ടിന്റെ|പന്ത്രണ്ട്/g, '12'],
  [/പതിമൂന്നാം|പതിമൂന്ന്/g, '13'],
  [/പതിനാലാം|പതിനാല്/g, '14'],
  [/പതിനഞ്ചാം|പതിനഞ്ച്/g, '15'],
  [/പതിനാറാം|പതിനാറ്/g, '16'],
  [/പതിനേഴാം|പതിനേഴ്/g, '17'],
  [/പതിനെട്ടാം|പതിനെട്ട്/g, '18'],
  [/പത്തൊമ്പതാം|പത്തൊമ്പത്/g, '19'],
  [/ഇരുപതാം|ഇരുപതിന്റെ|ഇരുപത്/g, '20'],
];

function buildAliasLookup() {
  bibleStore.init();
  const entries = [];

  for (let bookNum = 1; bookNum <= 66; bookNum++) {
    const names = new Set(BOOK_ALIASES[bookNum] || []);
    const { englishBook, malayalamBook } = bibleStore.getBookNames(bookNum);
    if (englishBook) names.add(englishBook.toLowerCase());
    if (malayalamBook) names.add(malayalamBook.toLowerCase());

    for (const alias of names) {
      if (alias && alias.length >= 2) {
        entries.push({ alias: alias.toLowerCase(), bookNum });
      }
    }
  }

  entries.sort((a, b) => b.alias.length - a.alias.length);
  return entries;
}

let cachedLookup = null;
function getLookup() {
  if (!cachedLookup) cachedLookup = buildAliasLookup();
  return cachedLookup;
}

function normalizeSpokenText(raw) {
  let text = (raw || '')
    // Normalize legacy Malayalam chillu (consonant + virama + ZWJ) to atomic chillu
    .replace(/\u0D23\u0D4D\u200D/g, '\u0D7A')
    .replace(/\u0D28\u0D4D\u200D/g, '\u0D7B')
    .replace(/\u0D30\u0D4D\u200D/g, '\u0D7C')
    .replace(/\u0D32\u0D4D\u200D/g, '\u0D7D')
    .replace(/\u0D33\u0D4D\u200D/g, '\u0D7E')
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .trim();
  for (const [pattern, repl] of SPOKEN_NUMBER_REPLACEMENTS) {
    text = text.replace(pattern, repl);
  }
  // Remove Malayalam ordinal/locative suffixes attached to digits or chapter/verse words
  text = text
    .replace(/(\d+)\s*[-–—]?\s*(?:ാമത്തെ|ആമത്തെ|ാം|ആം|ന്റെ|ിന്റെ)/g, '$1')
    .replace(/അധ്യായത്തിൽ|അദ്ധ്യായത്തിൽ|അധ്യായത്തിലെ|അദ്ധ്യായത്തിലെ/g, 'അധ്യായം')
    .replace(/വാക്യത്തിൽ|വാക്യത്തിലെ/g, 'വാക്യം')
    .replace(/[.,;!?]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return text;
}

function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function parseWithContext(rawText, prevContext = null) {
  bibleStore.init();
  const normalized = normalizeSpokenText(rawText);
  const lower = normalized.toLowerCase();
  const lookup = getLookup();

  let nextContext = prevContext ? { ...prevContext } : null;
  const matches = [];
  const seen = new Set();

  const addMatch = (bookNum, chNum, verseNum, confidence, matchType) => {
    const key = `${bookNum}:${chNum}:${verseNum}`;
    if (seen.has(key)) return false;
    const verse = bibleStore.getVerse(bookNum, chNum, verseNum);
    if (!verse) return false;
    seen.add(key);
    matches.push({ ...verse, confidence, matchType });
    nextContext = {
      bookNum,
      chNum,
      verseNum,
      englishBook: verse.englishBook,
      malayalamBook: verse.malayalamBook,
    };
    return true;
  };

  // 1. Check for "N സങ്കീർത്തനം" (e.g. "24-ാം സങ്കീർത്തനം നാലാം വാക്യം") -> Psalm N[:V]
  const prePsalmRe = /(\d{1,3})\s+(?:സങ്കീർത്തനം|സങ്കീർത്തനങ്ങൾ|sankeerthanam|psalm|psalms)\b/gi;
  let pm;
  while ((pm = prePsalmRe.exec(lower)) !== null) {
    const chNum = parseInt(pm[1], 10);
    const after = lower.slice(pm.index + pm[0].length);
    const vMatch =
      /(?:verses?|vs\.?|v\.?|വാക്യം|വാക്യങ്ങൾ)\s+(\d{1,3})/i.exec(after) ||
      /(\d{1,3})\s+(?:വാക്യം|വാക്യങ്ങൾ)/i.exec(after);
    const verseNum = vMatch ? parseInt(vMatch[1], 10) : 1;
    addMatch(19, chNum, verseNum, vMatch ? 0.92 : 0.78, vMatch ? 'reference' : 'chapter-context');
  }

  // 1b. Strip filler words for full "Book Chapter [Verse]" matching (only if not followed by വാക്യം/verse)
  if (matches.length === 0) {
    const stripped = lower
      .replace(/അധ്യായം|അദ്ധ്യായം|വാക്യം|വാക്യങ്ങൾ/g, ' ')
      .replace(/\b(chapter|chapters|verse|verses|vs|v)\b/gi, ' ')
      .replace(/\s+/g, ' ')
      .trim();

    for (const { alias, bookNum } of lookup) {
      const re = new RegExp(
        `(?:^|\\s)${escapeRegExp(alias)}\\s+(\\d{1,3})(?:(?:\\s*[:\\-]\\s*|\\s+)(\\d{1,3}))?`,
        'gi'
      );
      let m;
      while ((m = re.exec(stripped)) !== null) {
        const chNum = parseInt(m[1], 10);
        const verseNum = m[2] ? parseInt(m[2], 10) : 1;
        const conf = m[2] ? 0.95 : 0.78;
        const ok = addMatch(
          bookNum,
          chNum,
          verseNum,
          conf,
          m[2] ? 'reference' : 'chapter-context'
        );
        if (!ok && m[2]) {
          // If spoken verse was out-of-range (e.g. STT mishear), still lock chapter context
          addMatch(bookNum, chNum, 1, 0.72, 'chapter-context');
        }
      }
    }
  }

  // 1b. If no adjacent "Book Chapter" matched, look for Book + separated "N അധ്യായം / chapter N" (+ optional "M വാക്യം / verse M") in the same sentence
  if (matches.length === 0) {
    let foundBook = null;
    for (const { alias, bookNum } of lookup) {
      const bookRe = new RegExp(`(?:^|\\s)${escapeRegExp(alias)}(?:\\s|$)`, 'i');
      if (bookRe.test(lower)) {
        foundBook = bookNum;
        break;
      }
    }
    if (foundBook) {
      const chMatch =
        /(?:chapter|ch|അധ്യായം|അദ്ധ്യായം)\s+(\d{1,3})/i.exec(lower) ||
        /(\d{1,3})\s+(?:അധ്യായം|അദ്ധ്യായം)/i.exec(lower);
      if (chMatch) {
        const chNum = parseInt(chMatch[1], 10);
        const vMatch =
          /(?:verses?|vs\.?|v\.?|വാക്യം|വാക്യങ്ങൾ)\s+(\d{1,3})/i.exec(lower) ||
          /(\d{1,3})\s+(?:വാക്യം|വാക്യങ്ങൾ)/i.exec(lower);
        const verseNum = vMatch ? parseInt(vMatch[1], 10) : 1;
        addMatch(
          foundBook,
          chNum,
          verseNum,
          vMatch ? 0.9 : 0.78,
          vMatch ? 'reference' : 'chapter-context'
        );
      }
    }
  }

  // 1c. Book-only context: e.g. "in the book of John", "turn to Psalms", "reading from Romans"
  if (matches.length === 0) {
    bibleStore.init();
    for (let bookNum = 1; bookNum <= 66; bookNum++) {
      const { englishBook, malayalamBook } = bibleStore.getBookNames(bookNum);
      const candidates = [englishBook, ...(BOOK_ALIASES[bookNum] || []).filter((a) => a.length >= 4)];
      let matched = false;
      for (const name of candidates) {
        if (!name) continue;
        const re = new RegExp(`(?:^|\\s)${escapeRegExp(name.toLowerCase())}(?:\\s|$)`, 'i');
        if (re.test(lower)) {
          nextContext = {
            bookNum,
            chNum: prevContext && prevContext.bookNum === bookNum ? prevContext.chNum : null,
            verseNum: null,
            englishBook,
            malayalamBook,
          };
          matched = true;
          break;
        }
      }
      if (matched) break;
    }
  }

  // 2. If no full book reference was found, use active sermon context
  if (matches.length === 0 && nextContext && nextContext.bookNum) {
    // 2a. "Chapter:Verse" anywhere in line (e.g. "he says 1:10") or bare "1 10" using current book
    const colonCv = /(?:^|\s)(\d{1,3})\s*:\s*(\d{1,3})(?:\s|$)/i.exec(lower);
    const bareCv = colonCv || /^\s*(\d{1,3})\s+(\d{1,3})\s*$/.exec(lower);
    if (bareCv) {
      addMatch(
        nextContext.bookNum,
        parseInt(bareCv[1], 10),
        parseInt(bareCv[2], 10),
        0.86,
        'context-chapter-verse'
      );
    }

    // 2b. Chapter change without book name: "chapter 24", "24 അധ്യായം", "അധ്യായം 24"
    const chPatterns = [
      /(?:chapter|ch|അധ്യായം|അദ്ധ്യായം)\s+(\d{1,3})/gi,
      /(\d{1,3})\s+(?:അധ്യായം|അദ്ധ്യായം)/gi,
    ];
    for (const re of chPatterns) {
      let m;
      while ((m = re.exec(lower)) !== null) {
        const chNum = parseInt(m[1], 10);
        addMatch(nextContext.bookNum, chNum, 1, 0.8, 'chapter-context');
      }
    }

    // 2b. Verse-only references: "verse 1", "on verse 5", "25 വാക്യം", "വാക്യം 7"
    if (nextContext.chNum) {
      const vPatterns = [
        /(?:verses?|vs\.?|v\.?|വാക്യം|വാക്യങ്ങൾ)\s+(\d{1,3})/gi,
        /(\d{1,3})\s+(?:വാക്യം|വാക്യങ്ങൾ)/gi,
      ];
      for (const re of vPatterns) {
        let m;
        while ((m = re.exec(lower)) !== null) {
          const verseNum = parseInt(m[1], 10);
          addMatch(nextContext.bookNum, nextContext.chNum, verseNum, 0.86, 'context-verse');
        }
      }
    }
  }

  return { matches, context: nextContext };
}

function parseReferences(rawText) {
  return parseWithContext(rawText, null).matches;
}

module.exports = {
  parseReferences,
  parseWithContext,
  normalizeSpokenText,
};
