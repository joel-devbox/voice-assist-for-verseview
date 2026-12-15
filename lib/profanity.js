'use strict';

/**
 * Keeps profanity off the operator's screen, the saved logs and the exported subtitles.
 *
 * The speech engines often turn music, crowd noise or a Malayalam sentence into English words, and now and then those
 * words are rude. Nothing rude was said in church; it is almost always a mis-hearing, so the word is masked
 * (never shown) and the reference parser still sees the original text.
 *
 * Only words that are not used in scripture or sermons are listed ("hell", "ass", "whore", "bastard", "cock", "pricks"
 * and "damned" all occur in the Bible and are deliberately left alone). Malayalam words are matched in Latin letters
 * (Manglish), which is what the page shows. The lists are intentionally conservative; add to them as needed.
 */

const ENGLISH = [
  'fuck', 'fucks', 'fucked', 'fucker', 'fuckers', 'fucking', 'fuckin', 'motherfucker', 'motherfuckers', 'motherfucking',
  'shit', 'shits', 'shitty', 'shite', 'bullshit', 'horseshit', 'dipshit', 'shithead',
  'bitch', 'bitches', 'bitchy', 'asshole', 'assholes', 'arsehole', 'dumbass', 'jackass', 'smartass',
  'dick', 'dickhead', 'cunt', 'cunts', 'cocksucker', 'twat', 'wanker', 'bollocks', 'pussy', 'slut', 'sluts', 'whorehouse',
  'nigger', 'niggers', 'nigga', 'niggas', 'faggot', 'faggots', 'fag', 'retard', 'retarded', 'goddamn', 'goddamned', 'piss',
];

// Vulgar Malayalam words in common Manglish spellings.
const MANGLISH = [
  'kunna', 'kunnan', 'koothi', 'koothichi', 'thayoli', 'thaayoli', 'ommala', 'umbi', 'umbikko', 'myru', 'myre', 'mairu',
  'maire', 'thendi', 'thendikal', 'poorimone', 'poorimon', 'poorimakane', 'pundachi', 'pundamone', 'pundachimone',
  'kandaroli', 'kundi', 'kuthiyan', 'koothichimone',
];

const WORDS = new Set([...ENGLISH, ...MANGLISH]);
const WORD_RE = /[A-Za-z]+(?:'[A-Za-z]+)?/g;

const MASK = '***';

/** True if the text contains a listed word. */
function hasProfanity(text) {
  const s = String(text || '');
  WORD_RE.lastIndex = 0;
  let m;
  while ((m = WORD_RE.exec(s)) !== null) {
    if (WORDS.has(m[0].toLowerCase().replace(/'s$/, ''))) return true;
  }
  return false;
}

/** The text with every listed word replaced by ***; other text is untouched. */
function maskProfanity(text) {
  const s = String(text || '');
  if (!s) return s;
  return s.replace(WORD_RE, (w) => (WORDS.has(w.toLowerCase().replace(/'s$/, '')) ? MASK : w));
}

/** A copy of any JSON-like value with every string masked (used for the diagnostic trace). */
function maskDeep(value) {
  if (typeof value === 'string') return maskProfanity(value);
  if (Array.isArray(value)) return value.map(maskDeep);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, maskDeep(v)]));
  return value;
}

module.exports = { maskProfanity, maskDeep, hasProfanity, MASK };
