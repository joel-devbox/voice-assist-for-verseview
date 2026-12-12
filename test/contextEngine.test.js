'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const bibleStore = require(path.join(__dirname, '..', 'lib', 'bibleStore.js'));
const { ContextEngine, normalizeForParsing } = require(path.join(__dirname, '..', 'lib', 'contextEngine.js'));

bibleStore.init();
// On clean CI runners without a local VerseVIEW SQLite DB, seed the 4 public-domain KJV John 3:14-17 verses
// used by the reading-follower unit tests (structural chapter/verse validity comes from lib/bibleStructure.js).
if (!bibleStore.hasLoadedDb) {
  for (let v = 1; v <= 13; v++) bibleStore.verseMap.set(`43:3:${v}`, { en: '', ml: '' });
  bibleStore.verseMap.set('43:3:14', {
    en: 'And as Moses lifted up the serpent in the wilderness, even so must the Son of man be lifted up:',
    ml: '',
  });
  bibleStore.verseMap.set('43:3:15', {
    en: 'That whosoever believeth in him should not perish, but have eternal life.',
    ml: '',
  });
  bibleStore.verseMap.set('43:3:16', {
    en: 'For God so loved the world, that he gave his only begotten Son, that whosoever believeth in him should not perish, but have everlasting life.',
    ml: '',
  });
  bibleStore.verseMap.set('43:3:17', {
    en: 'For God sent not his Son into the world to condemn the world; but that the world through him might be saved.',
    ml: '',
  });
}

function makeEngine(opts = {}) {
  return new ContextEngine({ bibleStore, parserMode: 'v1', ...opts });
}

test('Normalisation: number words, ordinals, ranges, fillers', () => {
  assert.deepEqual(
    normalizeForParsing('Um, first Corinthians thirteen four through seven'),
    ['1', 'corinthians', '13', '4-7']
  );
  assert.deepEqual(
    normalizeForParsing('uh the twenty-third psalm verse one'),
    ['the', 'psalm', '23', 'verse', '1']
  );
  assert.deepEqual(
    normalizeForParsing('Psalm one hundred nineteen verse one hundred and five'),
    ['psalm', '119', 'verse', '105']
  );
  assert.deepEqual(
    normalizeForParsing('John three sixteen'),
    ['john', '3', '16']
  );
});

test('Section 5.3: Split context "book of John" -> (20s later) -> "he says in 1:10"', () => {
  const ce = makeEngine();
  const ev1 = ce.process({ type: 'final', text: 'Turn with me to the book of John', tStart: 10, tEnd: 13 });
  assert.equal(ev1.length, 0);
  assert.equal(ce.getState().book, 'John');
  assert.equal(ce.getState().chapter, null);

  const ev2 = ce.process({ type: 'final', text: 'Let us see what the apostle writes here', tStart: 20, tEnd: 24 });
  assert.equal(ev2.length, 0);

  const ev3 = ce.process({ type: 'final', text: 'he says in 1:10', tStart: 32, tEnd: 34 });
  assert.equal(ev3.length, 1);
  assert.equal(ev3[0].type, 'confirmed');
  assert.equal(ev3[0].ref.book, 'John');
  assert.equal(ev3[0].ref.chapter, 1);
  assert.equal(ev3[0].ref.verse, 10);
  assert.ok(ev3[0].confidence >= 0.8);
});

test('Section 5.3: "First Corinthians thirteen four through seven" -> 1 Corinthians 13:4-7', () => {
  const ce = makeEngine();
  const ev = ce.process({
    type: 'final',
    text: 'First Corinthians thirteen four through seven',
    tStart: 1,
    tEnd: 4,
  });
  assert.equal(ev.length, 1);
  assert.equal(ev[0].ref.book, '1 Corinthians');
  assert.equal(ev[0].ref.chapter, 13);
  assert.equal(ev[0].ref.verse, 4);
  assert.equal(ev[0].ref.verseEnd, 7);
  assert.equal(ev[0].confidence, 0.95);
});

test('Section 5.3: Fuzzy mishear "Sam\'s 23 verse 1" -> Psalms 23:1', () => {
  const ce = makeEngine();
  const ev = ce.process({ type: 'final', text: "Sam's 23 verse 1", tStart: 1, tEnd: 3 });
  assert.equal(ev.length, 1);
  assert.equal(ev[0].ref.book, 'Psalms');
  assert.equal(ev[0].ref.chapter, 23);
  assert.equal(ev[0].ref.verse, 1);
});

test('Fuzzy mishears: Salms, Korinthians, Filipians', () => {
  const ce = makeEngine();
  let ev = ce.process({ type: 'final', text: 'Salms 91 verse 1', tStart: 1, tEnd: 3 });
  assert.equal(ev.length, 1);
  assert.equal(ev[0].ref.book, 'Psalms');
  assert.equal(ev[0].ref.chapter, 91);
  assert.equal(ev[0].ref.verse, 1);

  ev = ce.process({ type: 'final', text: 'First Korinthians 13:4', tStart: 10, tEnd: 12 });
  assert.equal(ev.length, 1);
  assert.equal(ev[0].ref.book, '1 Corinthians');
  assert.equal(ev[0].ref.chapter, 13);
  assert.equal(ev[0].ref.verse, 4);

  ev = ce.process({ type: 'final', text: 'Filipians 4:13', tStart: 20, tEnd: 22 });
  assert.equal(ev.length, 1);
  assert.equal(ev[0].ref.book, 'Philippians');
  assert.equal(ev[0].ref.chapter, 4);
  assert.equal(ev[0].ref.verse, 13);
});

test('Section 5.3: "In Psalm 23" ... "verse 4" (separate lines) -> Psalms 23:4', () => {
  const ce = makeEngine();
  const ev1 = ce.process({ type: 'final', text: 'In Psalm 23', tStart: 5, tEnd: 7 });
  assert.equal(ev1.length, 0);
  assert.equal(ce.getState().book, 'Psalms');
  assert.equal(ce.getState().chapter, 23);

  const ev2 = ce.process({ type: 'final', text: 'Look at verse 4', tStart: 12, tEnd: 14 });
  assert.equal(ev2.length, 1);
  assert.equal(ev2[0].ref.book, 'Psalms');
  assert.equal(ev2[0].ref.chapter, 23);
  assert.equal(ev2[0].ref.verse, 4);
});

test('Section 5.3 Negative: casual speech and common-word collision guards', () => {
  const ce = makeEngine();
  const negatives = [
    'over the last 40 years they are losing',
    'My friend Mark said he would come over tomorrow',
    'I got a new job downtown last week',
    'We need more acts of kindness in our city',
    'The numbers are very clear on this chart',
    'John told me about his trip to Dallas',
    'Sam went to the grocery store this morning',
    'My brother James and Peter were talking about it',
    'Ruth is making dinner for twenty people',
  ];
  let t = 1;
  for (const line of negatives) {
    const ev = ce.process({ type: 'final', text: line, tStart: t, tEnd: t + 3 });
    assert.equal(ev.length, 0, `Expected no event for: "${line}", got: ${JSON.stringify(ev)}`);
    t += 5;
  }
  assert.equal(ce.getState().book, null);
});

test('Section 5.3: Reading follower John 3:14-17 progressively emits 14, 15, 16, 17', () => {
  const ce = makeEngine();
  ce.process({ type: 'final', text: 'Turn to John chapter 3', tStart: 0, tEnd: 2 });
  assert.equal(ce.getState().book, 'John');
  assert.equal(ce.getState().chapter, 3);

  const emittedVerses = [];
  let t = 5;
  for (const vNum of [14, 15, 16, 17]) {
    const v = bibleStore.getVerse(43, 3, vNum);
    assert.ok(v && v.englishText, `KJV John 3:${vNum} should exist`);
    const ev = ce.process({ type: 'final', text: v.englishText, tStart: t, tEnd: t + 5 });
    assert.equal(ev.length, 1, `Expected reading follower hit for John 3:${vNum}`);
    assert.equal(ev[0].reason, 'reading_follower');
    assert.equal(ev[0].ref.book, 'John');
    assert.equal(ev[0].ref.chapter, 3);
    emittedVerses.push(ev[0].ref.verse);
    t += 6;
  }
  assert.deepEqual(emittedVerses, [14, 15, 16, 17]);
});

test('Reading follower does NOT fire on casual commentary in active chapter', () => {
  const ce = makeEngine();
  ce.process({ type: 'final', text: 'Turn to John chapter 3', tStart: 0, tEnd: 2 });
  const ev = ce.process({
    type: 'final',
    text: 'Today we want to welcome all the visitors and thank the choir for singing so well',
    tStart: 5,
    tEnd: 10,
  });
  assert.equal(ev.length, 0);
});

test('Boundary split across rolling window: "John 3" then "16"', () => {
  const ce = makeEngine();
  const ev1 = ce.process({ type: 'final', text: 'Let us read John 3', tStart: 1, tEnd: 3 });
  assert.equal(ev1.length, 0);
  const ev2 = ce.process({ type: 'final', text: '16', tStart: 3.5, tEnd: 4 });
  assert.equal(ev2.length, 1);
  assert.equal(ev2[0].ref.book, 'John');
  assert.equal(ev2[0].ref.chapter, 3);
  assert.equal(ev2[0].ref.verse, 16);
});

test('Partial -> candidate, Final -> confirmed, Dedupe within 20s (when smartDedupe=false)', () => {
  const ce = new ContextEngine({ bibleStore, followReading: true, smartDedupe: false });
  const p = ce.process({ type: 'partial', text: 'Romans 8:28', tStart: 10, tEnd: 11 });
  assert.equal(p.length, 1);
  assert.equal(p[0].type, 'candidate');

  const f1 = ce.process({ type: 'final', text: 'Romans 8:28', tStart: 10, tEnd: 12 });
  assert.equal(f1.length, 1);
  assert.equal(f1[0].type, 'confirmed');

  // Duplicate within 20s suppressed
  const f2 = ce.process({ type: 'final', text: 'Romans 8:28 again', tStart: 18, tEnd: 19 });
  assert.equal(f2.length, 0);

  // After 20s allowed again
  const f3 = ce.process({ type: 'final', text: 'Romans 8:28', tStart: 35, tEnd: 36 });
  assert.equal(f3.length, 1);
  assert.equal(f3[0].type, 'confirmed');
});

test('Single-chapter book & next/previous verse navigation', () => {
  const ce = makeEngine();
  const ev1 = ce.process({ type: 'final', text: 'Jude verse 24', tStart: 1, tEnd: 3 });
  assert.equal(ev1.length, 1);
  assert.equal(ev1[0].ref.book, 'Jude');
  assert.equal(ev1[0].ref.chapter, 1);
  assert.equal(ev1[0].ref.verse, 24);

  const ev2 = ce.process({ type: 'final', text: 'next verse', tStart: 5, tEnd: 6 });
  assert.equal(ev2.length, 1);
  assert.equal(ev2[0].ref.verse, 25);

  const ev3 = ce.process({ type: 'final', text: 'previous verse', tStart: 25, tEnd: 26 });
  assert.equal(ev3.length, 1);
  assert.equal(ev3[0].ref.verse, 24);
});

test('Context decay after >8 minutes lowers confidence', () => {
  const ce = makeEngine();
  ce.process({ type: 'final', text: 'Open to the book of Romans chapter 8', tStart: 0, tEnd: 3 });
  const ev = ce.process({ type: 'final', text: 'Look at verse 28', tStart: 600, tEnd: 602 });
  assert.equal(ev.length, 1);
  assert.equal(ev[0].ref.book, 'Romans');
  assert.equal(ev[0].ref.chapter, 8);
  assert.equal(ev[0].ref.verse, 28);
  assert.ok(ev[0].confidence < 0.80, `Expected decayed confidence < 0.80, got ${ev[0].confidence}`);
});

test('Invalid chapter/verse numbers are rejected', () => {
  const ce = makeEngine();
  const ev1 = ce.process({ type: 'final', text: 'John 50:1', tStart: 1, tEnd: 2 });
  assert.equal(ev1.length, 0);
  const ev2 = ce.process({ type: 'final', text: 'Psalms 200:1', tStart: 3, tEnd: 4 });
  assert.equal(ev2.length, 0);
});

test('Live Zipformer phonetic mishears: "verse fire" -> 5, "chapter five was six and seven" -> 5:6-7', () => {
  const ce = makeEngine();
  const ev1 = ce.process({
    type: 'final',
    text: 'THIS LOOK OF BEAC MARK CHAPTER ONE VERSE FIRE',
    tStart: 1,
    tEnd: 4,
  });
  assert.equal(ev1.length, 1);
  assert.equal(ev1[0].ref.book, 'Mark');
  assert.equal(ev1[0].ref.chapter, 1);
  assert.equal(ev1[0].ref.verse, 5);

  const ev2 = ce.process({
    type: 'final',
    text: 'THIS LOOK OF BUCCOMOCK CHAPTER FIVE WAS SIX AND SEVEN',
    tStart: 10,
    tEnd: 14,
  });
  assert.equal(ev2.length, 1);
  assert.equal(ev2[0].ref.book, 'Mark');
  assert.equal(ev2[0].ref.chapter, 5);
  assert.equal(ev2[0].ref.verse, 6);
  assert.equal(ev2[0].ref.verseEnd, 7);
});

test('Whisper punctuation & hyphen shorthand: "1 Thessalonians 1-2", "Psalm 8.1-2.", "James 1.5."', () => {
  const ce = makeEngine();
  const ev1 = ce.process({ type: 'final', text: 'Look at first Thessalonians 1-2.', tStart: 1, tEnd: 3 });
  assert.equal(ev1.length, 1);
  assert.equal(ev1[0].ref.book, '1 Thessalonians');
  assert.equal(ev1[0].ref.chapter, 1);
  assert.equal(ev1[0].ref.verse, 2);

  const ev2 = ce.process({ type: 'final', text: 'Psalm 8.1-2.', tStart: 5, tEnd: 7 });
  assert.equal(ev2.length, 1);
  assert.equal(ev2[0].ref.book, 'Psalms');
  assert.equal(ev2[0].ref.chapter, 8);
  assert.equal(ev2[0].ref.verse, 1);
  assert.equal(ev2[0].ref.verseEnd, 2);

  const ev3 = ce.process({ type: 'final', text: 'Also look at James 1.5.', tStart: 9, tEnd: 11 });
  assert.equal(ev3.length, 1);
  assert.equal(ev3[0].ref.book, 'James');
  assert.equal(ev3[0].ref.chapter, 1);
  assert.equal(ev3[0].ref.verse, 5);
});

test('Real sermon guard: "according to a human point-of-view. That\'s the second way" does NOT switch to Titus', () => {
  const ce = makeEngine();
  ce.process({ type: 'final', text: 'Now focus your attention on Romans chapter 8', tStart: 1, tEnd: 3 });
  ce.process({
    type: 'final',
    text: 'That is according to a human point-of-view. That\'s the second way that Paul uses the word.',
    tStart: 10,
    tEnd: 15,
  });
  assert.equal(ce.getState().book, 'Romans');
  assert.equal(ce.getState().chapter, 8);
});

test('2-letter written abbreviations ("is 4", "am 2") do NOT hijack spoken sermon context', () => {
  const ce = makeEngine();
  ce.process({ type: 'final', text: '2 Peter chapter 1 and verse 12.', tStart: 1, tEnd: 3 });
  ce.process({ type: 'final', text: 'The diagnosis is 4 weeks and I am 2 years older now.', tStart: 10, tEnd: 14 });
  assert.equal(ce.getState().book, '2 Peter');
  assert.equal(ce.getState().chapter, 1);
});

test('Fused digits ("Isaiah 96", "Mark 1332") and inverted phrasing ("verse two of Genesis chapter one")', () => {
  const ce = makeEngine();
  const ev1 = ce.process({ type: 'final', text: 'Right there in Isaiah 96, the father is a prince.', tStart: 1, tEnd: 3 });
  assert.equal(ev1.length, 1);
  assert.equal(ev1[0].ref.book, 'Isaiah');
  assert.equal(ev1[0].ref.chapter, 9);
  assert.equal(ev1[0].ref.verse, 6);

  const ev2 = ce.process({ type: 'final', text: 'In Mark 1332, about Jesus not knowing the hour.', tStart: 5, tEnd: 7 });
  assert.equal(ev2.length, 1);
  assert.equal(ev2[0].ref.book, 'Mark');
  assert.equal(ev2[0].ref.chapter, 13);
  assert.equal(ev2[0].ref.verse, 32);

  ce.process({ type: 'final', text: 'Exodus chapter 1', tStart: 9, tEnd: 10 });
  const ev3 = ce.process({ type: 'final', text: 'And verse two of Genesis chapter one, the spirit of God.', tStart: 12, tEnd: 15 });
  assert.equal(ev3.length, 1);
  assert.equal(ev3[0].ref.book, 'Genesis');
  assert.equal(ev3[0].ref.chapter, 1);
  assert.equal(ev3[0].ref.verse, 2);
});

test('Pin Anchor keeps main sermon chapter locked across side cross-references', () => {
  const ce = makeEngine();
  ce.process({ type: 'final', text: 'Turn to Psalm 16 verse 1', tStart: 1, tEnd: 3 });
  ce.pinContext();

  // Side cross-reference emits Numbers 18:20, but does NOT overwrite Psalms 16 anchor
  const cross = ce.process({ type: 'final', text: 'God said to the priests in Numbers chapter 18 verse 20', tStart: 10, tEnd: 14 });
  assert.equal(cross.length, 1);
  assert.equal(cross[0].ref.book, 'Numbers');
  assert.equal(cross[0].ref.chapter, 18);
  assert.equal(cross[0].ref.verse, 20);
  assert.equal(ce.getState().book, 'Psalms');
  assert.equal(ce.getState().chapter, 16);

  // Subsequent bare "verse 6" resolves back to Psalms 16:6!
  const back = ce.process({ type: 'final', text: 'Now look at verse 6', tStart: 18, tEnd: 20 });
  assert.equal(back.length, 1);
  assert.equal(back[0].ref.book, 'Psalms');
  assert.equal(back[0].ref.chapter, 16);
  assert.equal(back[0].ref.verse, 6);
});

test('Inverted "from" phrasing and guarded "Samsung" -> Psalms mishear', () => {
  const ce = makeEngine();
  const ev = ce.process({ type: 'final', text: 'Look at verse 12 from Samsung 119.', tStart: 1, tEnd: 4 });
  assert.equal(ev.length, 1);
  assert.equal(ev[0].ref.book, 'Psalms');
  assert.equal(ev[0].ref.chapter, 119);
  assert.equal(ev[0].ref.verse, 12);

  // Guarded: casual "Samsung" without verse/chapter cue must NOT trigger Psalms
  const neg = ce.process({ type: 'final', text: 'I bought a new Samsung phone yesterday.', tStart: 10, tEnd: 13 });
  assert.equal(neg.length, 0);
});

test('Short standalone soft-V "verse" mishears ("We\'re 75.", "Where\'s 7.")', () => {
  const ce = makeEngine();
  ce.process({ type: 'final', text: 'Turn to Psalm 119', tStart: 1, tEnd: 3 });
  const ev1 = ce.process({ type: 'final', text: "We're 75.", tStart: 6, tEnd: 8 });
  assert.equal(ev1.length, 1);
  assert.equal(ev1[0].ref.book, 'Psalms');
  assert.equal(ev1[0].ref.chapter, 119);
  assert.equal(ev1[0].ref.verse, 75);

  const ev2 = ce.process({ type: 'final', text: "Where's 7.", tStart: 10, tEnd: 12 });
  assert.equal(ev2.length, 1);
  assert.equal(ev2[0].ref.verse, 7);
});

test('Context inverted phrasing: "book of root" -> "verse 16 to 17 from chapter 1" -> Ruth 1:16-17', () => {
  const ce = makeEngine();
  ce.process({ type: 'final', text: "Today I'll be reading from the book of root versus", tStart: 1, tEnd: 4 });
  assert.equal(ce.getState().book, 'Ruth');
  const ev = ce.process({ type: 'final', text: 'verse 16 to 17 from chapter 1', tStart: 6, tEnd: 9 });
  assert.equal(ev.length, 1);
  assert.equal(ev[0].ref.book, 'Ruth');
  assert.equal(ev[0].ref.chapter, 1);
  assert.equal(ev[0].ref.verse, 16);
  assert.equal(ev[0].ref.verseEnd, 17);
});

test('Numbered book with sermon cue: "First Kings is when Lord talks about XYZ" -> "chapter 7" -> "verse 1" -> 1 Kings 7:1', () => {
  const ce = makeEngine();
  ce.process({ type: 'final', text: 'First Kings is when Lord talks about XYZ', tStart: 1, tEnd: 4 });
  assert.equal(ce.getState().book, '1 Kings');
  ce.process({ type: 'final', text: 'chapter 7', tStart: 6, tEnd: 7 });
  const ev = ce.process({ type: 'final', text: 'verse 1', tStart: 8, tEnd: 9 });
  assert.equal(ev.length, 1);
  assert.equal(ev[0].ref.book, '1 Kings');
  assert.equal(ev[0].ref.chapter, 7);
  assert.equal(ev[0].ref.verse, 1);

  ce.process({ type: 'final', text: 'IN FIRST KINGS YET YOU CAN SEE WHAT HAPPENS', tStart: 12, tEnd: 15 });
  const ev2 = ce.process({ type: 'final', text: 'IN CHAPTER ONE WORSE TWENTY FIVE', tStart: 16, tEnd: 18 });
  assert.equal(ev2.length, 1);
  assert.equal(ev2[0].ref.book, '1 Kings');
  assert.equal(ev2[0].ref.chapter, 1);
  assert.equal(ev2[0].ref.verse, 25);
});

test('Hysteresis: brief side cross-reference stays provisional; bare "verse N" resolves to main anchor', () => {
  const ce = makeEngine();
  ce.process({ type: 'final', text: 'Today we look at Psalm 16 verse 1', tStart: 1, tEnd: 4 });
  assert.equal(ce.getState().book, 'Psalms');
  assert.equal(ce.getState().chapter, 16);

  // Brief side cross-reference (emits Numbers 18:20, does NOT overwrite anchor!)
  const cross = ce.process({
    type: 'final',
    text: 'That is what God said to the priests in Numbers chapter 18 verse 20',
    tStart: 10,
    tEnd: 14,
  });
  assert.equal(cross.length, 1);
  assert.equal(cross[0].ref.book, 'Numbers');
  assert.equal(cross[0].ref.chapter, 18);
  assert.equal(cross[0].ref.verse, 20);
  assert.equal(ce.getState().book, 'Psalms');
  assert.equal(ce.getState().chapter, 16);

  // Bare "verse 6" resolves straight back to Psalms 16:6!
  const bare = ce.process({ type: 'final', text: 'David could say as well in verse 6', tStart: 16, tEnd: 18 });
  assert.equal(bare.length, 1);
  assert.equal(bare[0].ref.book, 'Psalms');
  assert.equal(bare[0].ref.chapter, 16);
  assert.equal(bare[0].ref.verse, 6);

  // Explicit strong switch cue DOES switch anchor immediately
  ce.process({ type: 'final', text: 'Now turn to Romans chapter 8', tStart: 25, tEnd: 28 });
  assert.equal(ce.getState().book, 'Romans');
  assert.equal(ce.getState().chapter, 8);
});

test('2nd Timothy aside vs real switch: aside preserves 2 Peter; "turn to 2nd Timothy chapter 3" switches', () => {
  const ce = makeEngine();
  ce.process({ type: 'final', text: '2 Peter chapter 1 and verse 12.', tStart: 1, tEnd: 3 });
  assert.equal(ce.getState().book, '2 Peter');
  assert.equal(ce.getState().chapter, 1);

  // Aside mention must NOT hijack 2 Peter
  ce.process({
    type: 'final',
    text: 'When he knew his approaching death came out with a similar letter, 2nd Timothy.',
    tStart: 10,
    tEnd: 14,
  });
  assert.equal(ce.getState().book, '2 Peter');
  assert.equal(ce.getState().chapter, 1);

  const bare = ce.process({ type: 'final', text: 'Look at verse 13', tStart: 18, tEnd: 20 });
  assert.equal(bare.length, 1);
  assert.equal(bare[0].ref.book, '2 Peter');
  assert.equal(bare[0].ref.chapter, 1);
  assert.equal(bare[0].ref.verse, 13);

  // Real explicit switch MUST switch to 2 Timothy 3
  ce.process({ type: 'final', text: 'Now turn to 2nd Timothy chapter 3', tStart: 30, tEnd: 33 });
  assert.equal(ce.getState().book, '2 Timothy');
  assert.equal(ce.getState().chapter, 3);
  const ev2 = ce.process({ type: 'final', text: 'verse 16', tStart: 35, tEnd: 37 });
  assert.equal(ev2.length, 1);
  assert.equal(ev2[0].ref.book, '2 Timothy');
  assert.equal(ev2[0].ref.chapter, 3);
  assert.equal(ev2[0].ref.verse, 16);
});

test('Verse range variants: "verse 1 to verse 3", "verses 1 through 3", "from verse 1 to 3", "1 to verse 3", "verses 1 and 2", "verse 1 to 3 of chapter 23"', () => {
  const cases = [
    { setup: null, text: 'Look up from the book of Psalms 23, verse 1 to verse 3.', ch: 23, v: 1, vEnd: 3 },
    { setup: 'Psalms chapter 23', text: 'Let us read verses 1 through 3.', ch: 23, v: 1, vEnd: 3 },
    { setup: 'Psalms chapter 23', text: 'Read from verse 1 to 3.', ch: 23, v: 1, vEnd: 3 },
    { setup: null, text: 'Open Psalms 23 1 to verse 3.', ch: 23, v: 1, vEnd: 3 },
    { setup: 'Psalms chapter 23', text: 'Look at verses 1 and 2.', ch: 23, v: 1, vEnd: 2 },
    { setup: 'Book of Psalms', text: 'Read verse 1 to 3 of chapter 23.', ch: 23, v: 1, vEnd: 3 },
  ];
  for (const c of cases) {
    const ce = makeEngine();
    if (c.setup) ce.process({ type: 'final', text: c.setup, tStart: 1, tEnd: 2 });
    const ev = ce.process({ type: 'final', text: c.text, tStart: 5, tEnd: 7 });
    assert.equal(ev.length, 1, `Expected 1 event for: ${c.text}`);
    assert.equal(ev[0].ref.book, 'Psalms', `Book for: ${c.text}`);
    assert.equal(ev[0].ref.chapter, c.ch, `Chapter for: ${c.text}`);
    assert.equal(ev[0].ref.verse, c.v, `Start verse for: ${c.text}`);
    assert.equal(ev[0].ref.verseEnd, c.vEnd, `End verse for: ${c.text}`);
  }
});

test('Speculative Pass-1 explicitOnly: emits candidate for complete explicit ref without mutating state, ignores bare refs', () => {
  const ce = makeEngine();
  ce.process({ type: 'final', text: 'Turn to Romans chapter 8', tStart: 1, tEnd: 2 });
  assert.equal(ce.getState().book, 'Romans');

  // Bare "verse 6" on partial with explicitOnly must NOT fire
  const barePartial = ce.process({ type: 'partial', text: 'look at verse 6', tStart: 4, tEnd: 4.4, explicitOnly: true });
  assert.equal(barePartial.length, 0);

  // Fuzzy book on partial with explicitOnly must NOT fire
  const fuzzyPartial = ce.process({ type: 'partial', text: 'Sams 23 verse 1', tStart: 5, tEnd: 5.4, explicitOnly: true });
  assert.equal(fuzzyPartial.length, 0);

  // Complete explicit ref emits candidate immediately WITHOUT mutating finalized Romans 8 context
  const expPartial = ce.process({ type: 'partial', text: 'turn to John 3 verse 16', tStart: 6, tEnd: 6.4, explicitOnly: true });
  assert.equal(expPartial.length, 1);
  assert.equal(expPartial[0].type, 'candidate');
  assert.equal(expPartial[0].ref.book, 'John');
  assert.equal(expPartial[0].ref.chapter, 3);
  assert.equal(expPartial[0].ref.verse, 16);
  assert.equal(ce.getState().book, 'Romans');

  // Final promotes candidate -> confirmed and updates context
  const expFinal = ce.process({ type: 'final', text: 'Turn to John 3 verse 16.', tStart: 6, tEnd: 7.2 });
  assert.equal(expFinal.length, 1);
  assert.equal(expFinal[0].type, 'confirmed');
  assert.equal(ce.getState().book, 'John');
});

test('References split across 8s cap boundaries stitch cleanly ("Psalm 23" | "verse 1", "Turn to Romans" | "chapter 8 verse 28")', () => {
  const ce = makeEngine();
  const a1 = ce.process({ type: 'final', text: 'Let us open our Bibles to Psalm 23', tStart: 1, tEnd: 8 });
  assert.equal(a1.length, 0);
  const a2 = ce.process({ type: 'final', text: 'verse 1', tStart: 8.2, tEnd: 9.0 });
  assert.equal(a2.length, 1);
  assert.equal(a2[0].ref.book, 'Psalms');
  assert.equal(a2[0].ref.chapter, 23);
  assert.equal(a2[0].ref.verse, 1);

  const b1 = ce.process({ type: 'final', text: 'Now turn to Romans', tStart: 15, tEnd: 16 });
  assert.equal(b1.length, 0);
  const b2 = ce.process({ type: 'final', text: 'chapter 8 verse 28', tStart: 16.5, tEnd: 18 });
  assert.equal(b2.length, 1);
  assert.equal(b2[0].ref.book, 'Romans');
  assert.equal(b2[0].ref.chapter, 8);
  assert.equal(b2[0].ref.verse, 28);
});

test('Range continuations after early 0.4s endpoint ("John 3:16" | "to 18", "Romans 8:28" | "and verse 29")', () => {
  const ce = makeEngine();
  const j1 = ce.process({ type: 'final', text: 'John 3:16', tStart: 1, tEnd: 2.0 });
  assert.equal(j1.length, 1);
  assert.equal(j1[0].ref.verse, 16);
  assert.equal(j1[0].ref.verseEnd, undefined);

  // Early endpoint cut before "to 18" -> continuation promotes to John 3:16-18
  const j2 = ce.process({ type: 'final', text: 'to 18', tStart: 2.4, tEnd: 3.0 });
  assert.equal(j2.length, 1);
  assert.equal(j2[0].ref.book, 'John');
  assert.equal(j2[0].ref.chapter, 3);
  assert.equal(j2[0].ref.verse, 16);
  assert.equal(j2[0].ref.verseEnd, 18);

  const r1 = ce.process({ type: 'final', text: 'Romans 8:28', tStart: 10, tEnd: 11.0 });
  assert.equal(r1.length, 1);
  const r2 = ce.process({ type: 'final', text: 'and verse 29', tStart: 11.4, tEnd: 12.2 });
  assert.equal(r2.length, 1);
  assert.equal(r2[0].ref.book, 'Romans');
  assert.equal(r2[0].ref.chapter, 8);
  assert.equal(r2[0].ref.verse, 29);
});

test('Live-test regressions: "book of Mark" -> "CHAPTER six Thirty One" and standalone "First Kings" -> "Chapter 2" -> "Verse 1"', () => {
  const ce = makeEngine();
  ce.process({ type: 'final', text: 'And then the book of Mark', tStart: 1, tEnd: 2 });
  const m = ce.process({ type: 'final', text: 'CHAPTER six Thirty One', tStart: 3, tEnd: 5 });
  assert.equal(m.length, 1);
  assert.equal(m[0].ref.book, 'Mark');
  assert.equal(m[0].ref.chapter, 6);
  assert.equal(m[0].ref.verse, 31);

  ce.process({ type: 'final', text: 'The book of um Job one verse seven', tStart: 10, tEnd: 12 });
  ce.process({ type: 'final', text: 'First Kings', tStart: 20, tEnd: 21 });
  ce.process({ type: 'final', text: 'Chapter 2', tStart: 22, tEnd: 23 });
  const k = ce.process({ type: 'final', text: 'Verse 1', tStart: 24, tEnd: 25 });
  assert.equal(k.length, 1);
  assert.equal(k[0].ref.book, '1 Kings');
  assert.equal(k[0].ref.chapter, 2);
  assert.equal(k[0].ref.verse, 1);
});

test('Speculative-card safeguards: auto-pauses on noisy/clipping audio or >10% flip rate, preview-only', () => {
  const StreamAsrManager = require('../lib/streamAsrManager');
  const mgr = new StreamAsrManager(null);
  assert.equal(mgr.isSpeculationAllowed(), true);

  // Clipping audio auto-pauses speculation
  mgr.audioHealth = { clipsPerMin: 15, snrDb: 18 };
  assert.equal(mgr.isSpeculationAllowed(), false);
  assert.equal(mgr.speculativeAutoPaused, true);

  // Low SNR auto-pauses speculation
  mgr.audioHealth = { clipsPerMin: 0, snrDb: 5.5 };
  assert.equal(mgr.isSpeculationAllowed(), false);

  // Clean audio resumes speculation
  mgr.audioHealth = { clipsPerMin: 0, snrDb: 20 };
  assert.equal(mgr.isSpeculationAllowed(), true);

  // Flip rate > 10% over 5 cards auto-pauses speculation (1 flip / 5 = 20%)
  for (let i = 0; i < 4; i++) {
    mgr._recordProvisional([{ eventType: 'candidate', reference: `John 3:${16 + i}` }], i * 20);
    mgr._reconcileProvisionals([{ eventType: 'confirmed', reference: `John 3:${16 + i}` }], i * 20 + 1);
  }
  assert.equal(mgr.isSpeculationAllowed(), true);
  mgr._recordProvisional([{ eventType: 'candidate', reference: 'Romans 8:1' }], 100);
  mgr._reconcileProvisionals([{ eventType: 'confirmed', reference: 'Romans 8:28' }], 101);
  assert.equal(mgr.isSpeculationAllowed(), false);
  assert.equal(mgr.speculativeAutoPaused, true);

  // User toggle off/on resets
  mgr.setSpeculativePreview(false);
  assert.equal(mgr.isSpeculationAllowed(), false);
  mgr.setSpeculativePreview(true);
  assert.equal(mgr.isSpeculationAllowed(), true);
});

test('Live-test verbal bridges & bare numbered-book continuation: "In Job it says in chapter 1 verse 7", "Luke says in chapter five seven", "1 Corinthians" -> "Corinthians 2.1"', () => {
  const ce = makeEngine();
  ce.process({ type: 'final', text: 'Let us read from the book of 1 Kings chapter 3 verse 21.', tStart: 1, tEnd: 3 });

  const j = ce.process({ type: 'final', text: 'In Job it says in chapter 1 verse 7', tStart: 10, tEnd: 12 });
  assert.equal(j.length, 1);
  assert.equal(j[0].ref.book, 'Job');
  assert.equal(j[0].ref.chapter, 1);
  assert.equal(j[0].ref.verse, 7);

  const l = ce.process({ type: 'final', text: 'Luke says in chapter five seven', tStart: 20, tEnd: 22 });
  assert.equal(l.length, 1);
  assert.equal(l[0].ref.book, 'Luke');
  assert.equal(l[0].ref.chapter, 5);
  assert.equal(l[0].ref.verse, 7);

  ce.process({ type: 'final', text: 'You can see Paul in 1 Corinthians.', tStart: 30, tEnd: 32 });
  const c = ce.process({ type: 'final', text: 'Corinthians 2.1', tStart: 33, tEnd: 35 });
  assert.equal(c.length, 1);
  assert.equal(c[0].ref.book, '1 Corinthians');
  assert.equal(c[0].ref.chapter, 2);
  assert.equal(c[0].ref.verse, 1);
});

test('RefParse v2 performance budget: < 5ms p99 per event with a full 45-token rolling window', () => {
  const ce = new ContextEngine({ bibleStore, followReading: true, parserMode: 'v2' });
  const phrases = [
    'Let us look at from',
    'As there',
    'Um verse 2 and 3 from chapter 1.',
    'As there is no other name under heaven given among men.',
    'In Job it says in chapter 1 verse 7',
    'Luke says in chapter five seven',
    'You can see Paul in 1 Corinthians.',
    'Corinthians 2.1',
    'Turn to Psalm 16 verse 1',
    'God said to the priests in Numbers chapter 18 verse 20',
    'David could say as well in verse 6',
  ];
  // Warm up V8 JIT and fill rolling window
  for (let i = 0; i < phrases.length; i++) {
    ce.process({ type: 'final', text: phrases[i], tStart: i * 1.0, tEnd: i * 1.0 + 0.8 });
  }
  const times = [];
  for (let rep = 1; rep <= 10; rep++) {
    for (let i = 0; i < phrases.length; i++) {
      const t = rep * 15 + i * 1.1;
      const t0 = performance.now();
      ce.process({ type: 'final', text: phrases[i], tStart: t, tEnd: t + 0.8 });
      times.push(performance.now() - t0);
    }
  }
  times.sort((a, b) => a - b);
  const p99 = times[Math.floor(times.length * 0.99)];
  assert.ok(p99 < 5.0, `Expected v2 p99 < 5.0ms, got ${p99.toFixed(2)}ms`);
});

test('RefParse v2 design fixes: DP interval scheduling ("jump down to verse 17"), typed CHAPTER_REF switch ("Turn to John chapter 3"), separate provisional ledger', () => {
  const ce = new ContextEngine({ bibleStore, followReading: true, parserMode: 'v2' });
  // Fix 1: "jump down to verse 17" after Revelation 1:6-7
  ce.process({ type: 'final', text: 'This morning we are studying the book of Revelation.', tStart: 1, tEnd: 2 });
  const r1 = ce.process({ type: 'final', text: 'Look at chapter 1, verses 6 and 7.', tStart: 4, tEnd: 6 });
  assert.equal(r1[0].ref.book, 'Revelation');
  assert.equal(r1[0].ref.verseEnd, 7);
  const r2 = ce.process({ type: 'final', text: 'Now let us jump down to verse 17.', tStart: 8, tEnd: 10 });
  assert.equal(r2.length, 1);
  assert.equal(r2[0].ref.book, 'Revelation');
  assert.equal(r2[0].ref.verse, 17);

  // Fix 2: Strongly cued CHAPTER_REF switches anchor cleanly for reading follower
  ce.process({ type: 'final', text: 'Please open your Bibles to Psalm 23.', tStart: 20, tEnd: 22 });
  assert.equal(ce.getState().book, 'Psalms');
  assert.equal(ce.getState().chapter, 23);
  ce.process({ type: 'final', text: 'Now turn to John chapter 3.', tStart: 28, tEnd: 30 });
  assert.equal(ce.getState().book, 'John');
  assert.equal(ce.getState().chapter, 3);
  const j16 = ce.process({ type: 'final', text: 'For God so loved the world, that he gave his only begotten Son, that whosoever believeth in him should not perish.', tStart: 32, tEnd: 36 });
  assert.equal(j16.length, 1);
  assert.equal(j16[0].ref.book, 'John');
  assert.equal(j16[0].ref.verse, 16);

  // Fix 3: Pass-1 provisional never suppresses Pass-2 final
  const p = ce.process({ type: 'partial', text: 'COLOSSIANS CHAPTER THREE VERSE TWENTY THREE', tStart: 45, tEnd: 46, explicitOnly: true });
  assert.equal(p.length, 1);
  assert.equal(p[0].type, 'candidate');
  const f = ce.process({ type: 'final', text: 'Colossians chapter 3 verse 23', rawText: 'COLOSSIANS CHAPTER THREE VERSE TWENTY THREE', tStart: 45, tEnd: 46 });
  assert.equal(f.length, 1);
  assert.equal(f[0].type, 'confirmed');
  assert.equal(f[0].ref.book, 'Colossians');
  assert.equal(f[0].ref.verse, 23);
});

test('RefParse v2 number lists vs consecutive ranges: "4, 5 and 6", "4 and 6", "4 through 6", "4, 6, 8"', () => {
  const mk = () => {
    const ce = new ContextEngine({ bibleStore, followReading: false, parserMode: 'v2' });
    ce.process({ type: 'final', text: 'Turn to Psalm 16.', tStart: 1, tEnd: 2 });
    return ce;
  };
  const fmt = (arr) => arr.map((e) => `${e.ref.book} ${e.ref.chapter}:${e.ref.verse}${e.ref.verseEnd ? '-' + e.ref.verseEnd : ''}`);

  assert.deepEqual(fmt(mk().process({ type: 'final', text: 'I love verses 4, 5 and 6.', tStart: 5, tEnd: 7 })), ['Psalms 16:4-6']);
  assert.deepEqual(fmt(mk().process({ type: 'final', text: 'Look at verses 4 and 6.', tStart: 5, tEnd: 7 })), ['Psalms 16:4', 'Psalms 16:6']);
  assert.deepEqual(fmt(mk().process({ type: 'final', text: 'Read verses 4 through 6.', tStart: 5, tEnd: 7 })), ['Psalms 16:4-6']);
  assert.deepEqual(fmt(mk().process({ type: 'final', text: 'Check verses 4, 6, 8.', tStart: 5, tEnd: 7 })), ['Psalms 16:4', 'Psalms 16:6', 'Psalms 16:8']);
});

test('Smart deduplication: suppresses repeat only when live in VerseVIEW or top card in queue', () => {
  const ce = new ContextEngine({ bibleStore, followReading: false, parserMode: 'v2', smartDedupe: true });

  // First mention of Psalm 16:4 -> emitted, becomes top card in queue
  const e1 = ce.process({ type: 'final', text: 'Turn to Psalm 16 verse 4.', tStart: 1, tEnd: 3 });
  assert.equal(e1.length, 1);
  assert.equal(e1[0].ref.book, 'Psalms');
  assert.equal(e1[0].ref.verse, 4);

  // Repeat immediately while still top card in queue -> suppressed
  const e2 = ce.process({ type: 'final', text: 'Again, Psalm 16 verse 4.', tStart: 5, tEnd: 7 });
  assert.equal(e2.length, 0);

  // Another verse appears -> becomes new top card
  const e3 = ce.process({ type: 'final', text: 'Look at verse 8.', tStart: 9, tEnd: 11 });
  assert.equal(e3.length, 1);
  assert.equal(e3[0].ref.verse, 8);

  // Repeat Psalm 16:4 now (no longer top card, and not live in VerseVIEW) -> shown again!
  const e4 = ce.process({ type: 'final', text: 'Let us go back to verse 4.', tStart: 12, tEnd: 14 });
  assert.equal(e4.length, 1);
  assert.equal(e4[0].ref.verse, 4);

  // Operator presents Psalm 16:4 to VerseVIEW (now live), then another verse enters queue
  ce.setLiveRef({ bookNum: 19, chapter: 16, verse: 4 });
  const e5 = ce.process({ type: 'final', text: 'And verse 9.', tStart: 16, tEnd: 18 });
  assert.equal(e5.length, 1);
  assert.equal(e5[0].ref.verse, 9);

  // Repeat Psalm 16:4 while it is STILL live in VerseVIEW -> suppressed!
  const e6 = ce.process({ type: 'final', text: 'Remember verse 4.', tStart: 20, tEnd: 22 });
  assert.equal(e6.length, 0);

  // Operator presents Psalm 16:9 to VerseVIEW -> Psalm 16:4 is no longer live or top card -> shown again!
  ce.setLiveRef({ bookNum: 19, chapter: 16, verse: 9 });
  const e7 = ce.process({ type: 'final', text: 'Back to verse 4 one more time.', tStart: 24, tEnd: 26 });
  assert.equal(e7.length, 1);
  assert.equal(e7[0].ref.verse, 4);

  // With smartDedupe: false -> falls back to 20s time-window dedupe even after another verse
  const ce20 = new ContextEngine({ bibleStore, followReading: false, parserMode: 'v2', smartDedupe: false });
  ce20.process({ type: 'final', text: 'Turn to Psalm 16 verse 4.', tStart: 1, tEnd: 3 });
  ce20.process({ type: 'final', text: 'Look at verse 8.', tStart: 5, tEnd: 7 });
  const suppressed20 = ce20.process({ type: 'final', text: 'Back to verse 4.', tStart: 9, tEnd: 11 });
  assert.equal(suppressed20.length, 0);
});

test('Live Psalm 119 regression: "the Psalms", promoted "Sam\'s 119", hundreds up to 150/176, unit guards & rejection trace', () => {
  const ce = new ContextEngine({ bibleStore, followReading: false, parserMode: 'v2' });
  ce.process({ type: 'final', text: "It's the Psalms that David wrote", tStart: 11.14, tEnd: 11.14 });
  assert.equal(ce.getState().book, 'Psalms');

  ce.process({ type: 'final', text: "Um Sam's hundred and nineteen seconds", tStart: 13.937, tEnd: 13.937 });
  assert.equal(ce.getState().book, 'Psalms');
  assert.equal(ce.getState().chapter, 119);

  const ev = ce.process({ type: 'final', text: 'Verses 27 to 37.', tStart: 18.531, tEnd: 18.531 });
  assert.equal(ev.length, 1);
  assert.equal(ev[0].ref.book, 'Psalms');
  assert.equal(ev[0].ref.chapter, 119);
  assert.equal(ev[0].ref.verse, 27);
  assert.equal(ev[0].ref.verseEnd, 37);

  // Standalone uncued "I said Sam's 119." sets PROVISIONAL Psalms 119 (does not pollute main anchor until verse arrives)
  const ce2 = new ContextEngine({ bibleStore, followReading: false, parserMode: 'v2' });
  ce2.process({ type: 'final', text: "I said Sam's 119.", tStart: 35.14, tEnd: 35.14 });
  assert.equal(ce2.getState().book, null);
  assert.equal(ce2.provisional?.book, 'Psalms');
  assert.equal(ce2.provisional?.chapter, 119);
  const vConfirm = ce2.process({ type: 'final', text: 'Verses 27 to 37.', tStart: 38.0, tEnd: 38.0 });
  assert.equal(vConfirm.length, 1);
  assert.equal(vConfirm[0].ref.book, 'Psalms');
  assert.equal(vConfirm[0].ref.chapter, 119);
  assert.equal(vConfirm[0].ref.verse, 27);
  assert.equal(ce2.getState().book, 'Psalms');
  assert.equal(ce2.getState().chapter, 119);

  // Hundreds variants: "a hundred nineteen", "one nineteen", 150, 176
  const ce3 = new ContextEngine({ bibleStore, followReading: false, parserMode: 'v2' });
  ce3.process({ type: 'final', text: "Sam's a hundred nineteen", tStart: 1, tEnd: 2 });
  const v176 = ce3.process({ type: 'final', text: 'verse hundred and seventy six', tStart: 4, tEnd: 5 });
  assert.equal(v176.length, 1);
  assert.equal(v176[0].ref.chapter, 119);
  assert.equal(v176[0].ref.verse, 176);

  const v119 = ce3.process({ type: 'final', text: 'Psalm one nineteen verse 105', tStart: 12, tEnd: 14 });
  assert.equal(v119.length, 1);
  assert.equal(v119[0].ref.chapter, 119);
  assert.equal(v119[0].ref.verse, 105);

  const v150 = ce3.process({ type: 'final', text: 'Psalms hundred and fifty verse 6', tStart: 20, tEnd: 22 });
  assert.equal(v150.length, 1);
  assert.equal(v150[0].ref.chapter, 150);
  assert.equal(v150[0].ref.verse, 6);

  // Negatives: "Sam's 3 kids", "Sam's 119 dollars", "in 30 seconds" must NOT emit or set context, and trace logs reason
  const ceNeg = new ContextEngine({ bibleStore, followReading: false, parserMode: 'v2' });
  assert.equal(ceNeg.process({ type: 'final', text: "Sam's 3 kids came to the picnic.", tStart: 1, tEnd: 2 }).length, 0);
  assert.equal(ceNeg.getState().book, null);
  assert.ok(ceNeg.getLastTrace()?.topRejected?.some((r) => r.rejectedBy === 'non_bible_unit_after_num'));

  assert.equal(ceNeg.process({ type: 'final', text: "That cost Sam's 119 dollars.", tStart: 20, tEnd: 22 }).length, 0);
  assert.equal(ceNeg.getState().book, null);

  assert.equal(ceNeg.process({ type: 'final', text: 'We will start in 30 seconds.', tStart: 40, tEnd: 42 }).length, 0);
  assert.equal(ceNeg.getState().book, null);
});

test('Live 15:37 regression: no cross-book chapter carry-over, ordinal+book templates, Samson guard, trace overlap & rounding', () => {
  // 1. Exact 15:37 session sequence
  const ce = new ContextEngine({ bibleStore, followReading: false, parserMode: 'v2' });
  ce.process({ type: 'final', text: "Today we'll be talking about the book of Ruth where Sam has 105 kids.", tStart: 8.344, tEnd: 8.344 });
  assert.equal(ce.getState().book, 'Ruth');
  assert.equal(ce.getState().chapter, null);
  const tr1 = ce.getLastTrace();
  assert.ok(tr1.topRejected.some((r) => r.rejectedBy === 'non_bible_unit_after_num' && r.score === 0.72));

  // Subsequent "Um" must NOT repeat the previous utterance's rejection
  ce.process({ type: 'final', text: 'Um', tStart: 9.547, tEnd: 9.547 });
  assert.equal(ce.getLastTrace().topRejected.length, 0);

  ce.process({ type: 'final', text: 'If we look at Ruth chapter one and in', tStart: 15.547, tEnd: 15.547 });
  assert.equal(ce.getState().book, 'Ruth');
  assert.equal(ce.getState().chapter, 1);

  const ruthEv = ce.process({ type: 'final', text: "in verse 7 to 9 they'll say", tStart: 18.156, tEnd: 18.156 });
  assert.equal(ruthEv.length, 1);
  assert.equal(ruthEv[0].ref.book, 'Ruth');
  assert.equal(ruthEv[0].ref.chapter, 1);
  assert.equal(ruthEv[0].ref.verse, 7);
  assert.equal(ruthEv[0].ref.verseEnd, 9);

  const ps23 = ce.process({ type: 'final', text: 'Twenty-third Psalms you can see in verse one and two.', tStart: 73.547, tEnd: 73.547 });
  assert.equal(ps23.length, 1);
  assert.equal(ps23[0].ref.book, 'Psalms');
  assert.equal(ps23[0].ref.chapter, 23);
  assert.equal(ps23[0].ref.verse, 1);
  assert.equal(ps23[0].ref.verseEnd, 2);

  // 2. Book known + chapter unknown MUST NEVER emit a verse (never defaults to chapter 1!)
  const ceNoCh = new ContextEngine({ bibleStore, followReading: false, parserMode: 'v2' });
  ceNoCh.process({ type: 'final', text: "It's the Psalms that David wrote.", tStart: 1, tEnd: 2 });
  assert.equal(ceNoCh.getState().book, 'Psalms');
  assert.equal(ceNoCh.getState().chapter, null);
  const blocked = ceNoCh.process({ type: 'final', text: 'Look at verse 1 and 2.', tStart: 5, tEnd: 7 });
  assert.equal(blocked.length, 0);
  assert.ok(ceNoCh.getLastTrace().topRejected.some((r) => r.rejectedBy === 'book_known_chapter_unknown'));

  // 3. Ordinal + [chapter of]? + Book variants
  const ceOrd = new ContextEngine({ bibleStore, followReading: false, parserMode: 'v2' });
  const o1 = ceOrd.process({ type: 'final', text: 'the 23rd Psalm verse 4', tStart: 1, tEnd: 2 });
  assert.equal(`${o1[0].ref.book} ${o1[0].ref.chapter}:${o1[0].ref.verse}`, 'Psalms 23:4');
  const o2 = ceOrd.process({ type: 'final', text: 'the first chapter of Ruth verse 16', tStart: 8, tEnd: 10 });
  assert.equal(`${o2[0].ref.book} ${o2[0].ref.chapter}:${o2[0].ref.verse}`, 'Ruth 1:16');
  ceOrd.process({ type: 'final', text: 'the third chapter of John', tStart: 16, tEnd: 18 });
  assert.equal(ceOrd.getState().book, 'John');
  assert.equal(ceOrd.getState().chapter, 3);
  const ceOrd2 = new ContextEngine({ bibleStore, followReading: false, parserMode: 'v2' });
  ceOrd2.process({ type: 'final', text: 'first John chapter 1', tStart: 24, tEnd: 26 });
  assert.equal(ceOrd2.getState().book, '1 John');
  assert.equal(ceOrd2.getState().chapter, 1);

  // 4. Samson guard (neverPromote): must not emit Psalms; "in Judges 16" sets provisional Judges 16 and confirms on verse 28
  const ceSam = new ContextEngine({ bibleStore, followReading: false, parserMode: 'v2' });
  assert.equal(ceSam.process({ type: 'final', text: 'Samson pulled down the pillars.', tStart: 1, tEnd: 2 }).length, 0);
  assert.equal(ceSam.getState().book, null);
  ceSam.process({ type: 'final', text: 'the story of Samson in Judges 16', tStart: 10, tEnd: 12 });
  assert.equal(ceSam.provisional?.book, 'Judges');
  assert.equal(ceSam.provisional?.chapter, 16);
  const j28 = ceSam.process({ type: 'final', text: 'Look at verse 28.', tStart: 14, tEnd: 16 });
  assert.equal(j28.length, 1);
  assert.equal(j28[0].ref.book, 'Judges');
  assert.equal(j28[0].ref.chapter, 16);
  assert.equal(j28[0].ref.verse, 28);
  assert.equal(ceSam.getState().book, 'Judges');
  assert.equal(ceSam.getState().chapter, 16);
});

test('Invariant across all corpus fixtures: chapter never carries over across a book change', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const fixtures = JSON.parse(fs.readFileSync(path.join(__dirname, 'corpus', 'fixtures.json'), 'utf8'));
  for (const fx of fixtures) {
    const ce = new ContextEngine({ bibleStore, followReading: true, parserMode: 'v2' });
    let prevBook = null;
    let prevChapter = null;
    for (const ev of fx.events) {
      const out = ce.process(ev);
      const st = ce.getState();
      if (prevBook && st.bookNum && st.bookNum !== prevBook && st.chapter != null) {
        // When book changes AND chapter is non-null, verify chapter was NOT carried over silently
        // (i.e. either an explicit ref or a chapter-bearing event just arrived, never a bare BOOK_MENTION)
        if (out.length === 0) {
          assert.notEqual(
            ce.getLastTrace()?.topRejected?.some((r) => r.rejectedBy === 'book_known_chapter_unknown'),
            true,
            `Fixture ${fx.id}: book changed ${prevBook}->${st.bookNum} with carried chapter ${st.chapter}`
          );
        }
      }
      prevBook = st.bookNum;
      prevChapter = st.chapter;
    }
  }
});

test('Open Item #6: UI reference display uses singular book name from bibleStore ("Psalm 23:1-2")', () => {
  const StreamAsrManager = require('../lib/streamAsrManager');
  const mgr = new StreamAsrManager(bibleStore);
  const res = mgr.processText('Twenty-third Psalms you can see in verse one and two.', 'final', 10, 0, 'manual');
  assert.equal(res.matches.length, 1);
  assert.equal(res.matches[0].reference, 'Psalm 23:1-2');
  assert.equal(res.context.englishBook, 'Psalm');
});

test('Open Item #2: Rolling 9s englishness handles Malayalam <-> English switching cleanly', () => {
  const ce = new ContextEngine({ bibleStore, followReading: false, parserMode: 'v2' });
  assert.equal(ce.process({ type: 'final', text: 'PAPROS VARIEDOVA NAMUKKU NALLORU DIVASAM AANU', tStart: 1, tEnd: 4 }).length, 0);
  const ps1 = ce.process({ type: 'final', text: 'Turn to Psalm 23 verse 1.', tStart: 6, tEnd: 8 });
  assert.equal(ps1.length, 1);
  assert.equal(`${ps1[0].ref.book} ${ps1[0].ref.chapter}:${ps1[0].ref.verse}`, 'Psalms 23:1');
  assert.equal(ce.process({ type: 'final', text: 'ATHUKONDU SAHODARANGALE NINGAL SUKSHIKKANAM', tStart: 10, tEnd: 13 }).length, 0);
  assert.equal(ce.process({ type: 'final', text: 'SAMAYAM NALLATHU', tStart: 15, tEnd: 16 }).length, 0);
});

test('Open Item #4: Confusion promotion tracks sessions and speakers and respects neverPromote', () => {
  const { isConfusionPromoted } = require('../lib/refparse/tagger');
  const confusions = require('../lib/refparse/confusions.json');
  assert.equal(isConfusionPromoted(confusions.books["sam's"]), true);
  assert.equal(isConfusionPromoted(confusions.books['as there']), false);
  assert.equal(isConfusionPromoted(confusions.books['samson']), false);
  assert.equal(
    isConfusionPromoted({ provisional: false, neverPromote: true, sessions: ['s1', 's2', 's3', 's4'], speakers: ['p1', 'p2'] }),
    false
  );
  assert.equal(isConfusionPromoted({ provisional: false, sessions: ['s1', 's2'], speakers: ['p1'] }), false);
  assert.equal(isConfusionPromoted({ provisional: false, sessions: ['s1', 's2'], speakers: ['p1', 'p2'] }), true);
  assert.equal(isConfusionPromoted({ provisional: false, sessions: ['s1', 's2', 's3'], speakers: ['p1'] }), true);
});

test('Test 5: JSON Schema validation for Python->Node and Node->UI events + protocolVersion mismatch handling', () => {
  const {
    PROTOCOL_VERSION,
    validatePythonEvent,
    validateUiEvent,
    checkProtocolVersion,
  } = require('../lib/protocolValidator');
  const StreamAsrManager = require('../lib/streamAsrManager');

  // Every Python->Node event type validates cleanly
  const pyEvents = [
    { type: 'warm', protocolVersion: PROTOCOL_VERSION, model: 'Two-Pass Offline', power: { onBattery: false } },
    { type: 'ready', protocolVersion: PROTOCOL_VERSION, device: 'Mic', model: 'Two-Pass Offline', power: null },
    { type: 'level', rms: 0.12, audioHealth: { clipsPerMin: 0, snrDb: 14 } },
    { type: 'partial', text: 'JOHN THREE SIXTEEN', tAudio: 1.2, tWall: 0.04, stable: true },
    { type: 'final', text: 'John 3:16', rawText: 'JOHN THREE SIXTEEN', tAudio: 1.2, tWall: 0.35, epReason: 'normal' },
    { type: 'telemetry', p1Threads: 1, p2Threads: 4, rssMb: 920 },
    { type: 'summary', p1Frames: 100, p1AvgMs: 25.1, wallTotalSec: 20.0 },
    { type: 'stopped' },
    { type: 'error', error: 'Mic disconnected' },
  ];
  for (const ev of pyEvents) {
    const r = validatePythonEvent(ev);
    assert.equal(r.ok, true, `Python event ${ev.type} failed: ${r.errors.join('; ')}`);
  }

  // Invalid Python event is caught
  assert.equal(validatePythonEvent({ type: 'ready', device: 'Mic' }).ok, false);
  assert.equal(validatePythonEvent({ type: 'unknown_event' }).ok, false);

  // Every Node->UI event emitted by StreamAsrManager validates cleanly
  const mgr = new StreamAsrManager(bibleStore);
  const uiEvents = [];
  mgr.on('event', (e) => uiEvents.push(e));
  mgr.running = true;
  assert.equal(mgr.handlePythonMessage({ type: 'warm', protocolVersion: PROTOCOL_VERSION, model: 'Two-Pass Offline' }).ok, true);
  assert.equal(mgr.handlePythonMessage({ type: 'ready', protocolVersion: PROTOCOL_VERSION, device: 'Default Mic', model: 'Two-Pass Offline' }).ok, true);
  assert.equal(mgr.handlePythonMessage({ type: 'level', rms: 0.08 }).ok, true);
  assert.equal(mgr.handlePythonMessage({ type: 'partial', text: 'John 3:16', tAudio: 1.0, stable: false }).ok, true);
  assert.equal(mgr.handlePythonMessage({ type: 'final', text: 'Turn to John 3:16', tAudio: 2.0, tWall: 0.3 }).ok, true);
  assert.ok(uiEvents.length >= 5);
  for (const ue of uiEvents) {
    const r = validateUiEvent(ue);
    assert.equal(r.ok, true, `UI event ${ue.type} failed: ${r.errors.join('; ')}`);
  }
  assert.equal(mgr.getSchemaViolations().length, 0);

  // Mismatched protocolVersion fails cleanly with visible error message & stops running
  const badVer = checkProtocolVersion('9.9');
  assert.equal(badVer.ok, false);
  assert.match(badVer.message, /Protocol version mismatch/);

  const mismatchEvents = [];
  const mgrBad = new StreamAsrManager(bibleStore);
  mgrBad.running = true;
  mgrBad.on('event', (e) => mismatchEvents.push(e));
  const resBad = mgrBad.handlePythonMessage({ type: 'ready', protocolVersion: '0.1-old', device: 'Mic', model: 'Old' });
  assert.equal(resBad.ok, false);
  assert.match(resBad.error, /Protocol version mismatch/);
  assert.equal(mgrBad.running, false);
  assert.ok(mismatchEvents.some((e) => e.type === 'status' && /Protocol version mismatch/.test(e.error || '')));

  // protocolVersion handshake check MUST also run in release builds (VV_RELEASE=1)
  const prevRelease = process.env.VV_RELEASE;
  try {
    process.env.VV_RELEASE = '1';
    const mgrRel = new StreamAsrManager(bibleStore);
    mgrRel.running = true;
    const relEvs = [];
    mgrRel.on('event', (e) => relEvs.push(e));
    const resRel = mgrRel.handlePythonMessage({ type: 'warm', protocolVersion: '0.9-bad', model: 'Old' });
    assert.equal(resRel.ok, false);
    assert.match(resRel.error, /Protocol version mismatch/);
    assert.equal(mgrRel.running, false);
    assert.ok(relEvs.some((e) => e.type === 'status' && /Protocol version mismatch/.test(e.error || '')));
  } finally {
    if (prevRelease === undefined) delete process.env.VV_RELEASE;
    else process.env.VV_RELEASE = prevRelease;
  }

  // Negative validator tests: prove validator rejects missing required, wrong type, extra unknown field, unknown type, non-object
  const negativeCases = [
    // Non-object & unknown type
    { dir: 'py', ev: null },
    { dir: 'py', ev: [] },
    { dir: 'py', ev: { type: 'bogus_event' } },
    { dir: 'ui', ev: { type: 'bogus_ui_event' } },
    // Python->Node: every one of the 9 event types (missing req, wrong type, extra unknown field)
    { dir: 'py', ev: { type: 'warm', model: 'X' } }, // missing protocolVersion
    { dir: 'py', ev: { type: 'warm', protocolVersion: 1, model: 'X' } }, // wrong type
    { dir: 'py', ev: { type: 'warm', protocolVersion: '1.0', model: 'X', bogusExtra: 1 } }, // extra field
    { dir: 'py', ev: { type: 'ready', protocolVersion: '1.0', model: 'X' } }, // missing device
    { dir: 'py', ev: { type: 'ready', protocolVersion: '1.0', device: 123, model: 'X' } }, // wrong type
    { dir: 'py', ev: { type: 'ready', protocolVersion: '1.0', device: 'Mic', model: 'X', extra: true } }, // extra field
    { dir: 'py', ev: { type: 'level' } }, // missing rms
    { dir: 'py', ev: { type: 'level', rms: 'loud' } }, // wrong type
    { dir: 'py', ev: { type: 'level', rms: 0.1, unknownProp: 5 } }, // extra field
    { dir: 'py', ev: { type: 'partial', text: 'hi' } }, // missing tAudio
    { dir: 'py', ev: { type: 'partial', text: 'hi', tAudio: '1.0' } }, // wrong type
    { dir: 'py', ev: { type: 'partial', text: 'hi', tAudio: 1.0, nope: 1 } }, // extra field
    { dir: 'py', ev: { type: 'final', tAudio: 1.0 } }, // missing text
    { dir: 'py', ev: { type: 'final', text: 42, tAudio: 1.0 } }, // wrong type
    { dir: 'py', ev: { type: 'final', text: 'hi', tAudio: 1.0, surprise: 'x' } }, // extra field
    { dir: 'py', ev: { type: 'summary' } }, // missing p1Frames
    { dir: 'py', ev: { type: 'summary', p1Frames: 'ten' } }, // wrong type
    { dir: 'py', ev: { type: 'summary', p1Frames: 10, rogue: 1 } }, // extra field
    { dir: 'py', ev: { type: 'telemetry', p1Threads: 'one' } }, // wrong type
    { dir: 'py', ev: { type: 'telemetry', extraKey: true } }, // extra field
    { dir: 'py', ev: { type: 'stopped', extraKey: 1 } }, // extra field
    { dir: 'py', ev: { type: 'error' } }, // missing error
    { dir: 'py', ev: { type: 'error', error: 500 } }, // wrong type
    { dir: 'py', ev: { type: 'error', error: 'boom', extraKey: 1 } }, // extra field
    // Node->UI: every one of the 6 event types (missing req, wrong type, extra unknown field)
    { dir: 'ui', ev: { type: 'status', installed: true, running: false, model: 'X' } }, // missing protocolVersion
    { dir: 'ui', ev: { type: 'status', protocolVersion: '1.0', installed: 'yes', running: false, model: 'X' } }, // wrong type
    { dir: 'ui', ev: { type: 'status', protocolVersion: '1.0', installed: true, running: false, model: 'X', bogus: 1 } }, // extra field
    { dir: 'ui', ev: { type: 'context' } }, // missing context
    { dir: 'ui', ev: { type: 'context', context: 'John 3' } }, // wrong type
    { dir: 'ui', ev: { type: 'context', context: null, bogus: 1 } }, // extra field
    { dir: 'ui', ev: { type: 'level' } }, // missing rms
    { dir: 'ui', ev: { type: 'level', rms: 'bad' } }, // wrong type
    { dir: 'ui', ev: { type: 'level', rms: 0.2, bogus: 1 } }, // extra field
    { dir: 'ui', ev: { type: 'partial' } }, // missing text
    { dir: 'ui', ev: { type: 'partial', text: 99 } }, // wrong type
    { dir: 'ui', ev: { type: 'partial', text: 'hi', bogus: 1 } }, // extra field
    { dir: 'ui', ev: { type: 'final' } }, // missing text
    { dir: 'ui', ev: { type: 'final', text: null } }, // wrong type
    { dir: 'ui', ev: { type: 'final', text: 'hi', bogus: 1 } }, // extra field
    { dir: 'ui', ev: { type: 'verses' } }, // missing matches
    { dir: 'ui', ev: { type: 'verses', matches: 'not-array' } }, // wrong type
    { dir: 'ui', ev: { type: 'verses', matches: [], bogus: 1 } }, // extra field
    { dir: 'ui', ev: { type: 'verses', matches: [{ bookNum: 43, chNum: 3, verseNum: 16, reference: 'John 3:16', eventType: 'confirmed', bogusItem: 1 }] } }, // extra item field
  ];
  for (const nc of negativeCases) {
    const res = nc.dir === 'py' ? validatePythonEvent(nc.ev) : validateUiEvent(nc.ev);
    assert.equal(res.ok, false, `Expected negative ${nc.dir} case to FAIL: ${JSON.stringify(nc.ev)}`);
  }
  assert.equal(negativeCases.length, 47);
});

test('Test 2: Live transcript display joins thoughts, replaces P1 in place, hides fillers display-only, and suppresses orphans', () => {
  const { TranscriptDisplayModel, stripDisplayFillers, isOrphanFragment } = require('../public/transcriptDisplay');

  // Fillers hidden in display only
  assert.equal(stripDisplayFillers("Um Sam's hundred and nineteen seconds"), "Sam's hundred and nineteen seconds");
  assert.equal(stripDisplayFillers('Uh, erm, look at John 3:16'), 'Look at John 3:16');
  assert.equal(isOrphanFragment('The'), true);
  assert.equal(isOrphanFragment('Um'), true);
  assert.equal(isOrphanFragment('A net'), true);
  assert.equal(isOrphanFragment('Um but'), true);
  assert.equal(isOrphanFragment(stripDisplayFillers('Um but')), true);

  // Pass-1 grey replaced in place by Pass-2 (no duplicate rows) & short fragments MERGED (never dropped!)
  const m = new TranscriptDisplayModel();
  m.onPartial({ text: 'THE', tAudio: 5.9 });
  m.onFinal({ text: 'The', tAudio: 5.9 });
  assert.equal(m.getBlocks().length, 0); // buffered, no orphan row

  m.onPartial({ text: "ER SAM'S HUNDRED AND NINETEEN", tAudio: 13.9 });
  assert.equal(m.getBlocks().length, 1);
  assert.ok(m.getBlocks()[0].pendingPartial);

  m.onFinal({ text: "Um Sam's hundred and nineteen seconds", tAudio: 13.9 });
  assert.equal(m.getBlocks().length, 1);
  assert.equal(m.getBlocks()[0].pendingPartial, null);
  assert.equal(m.getBlocks()[0].finalTexts.join(' '), "The Sam's hundred and nineteen seconds");

  // Subsequent utterance within 6s joins into the SAME thought block
  m.onFinal({
    text: 'Verses 27 to 37.',
    tAudio: 18.5,
    matches: [{ reference: 'Psalm 119:27-37', bookNum: 19, chNum: 119, verseNum: 27, verseEnd: 37, eventType: 'confirmed' }],
  });
  assert.equal(m.getBlocks().length, 1);
  assert.equal(m.getBlocks()[0].refs.length, 1);
  assert.equal(m.getBlocks()[0].refs[0].reference, 'Psalm 119:27-37');

  // Word-preservation invariant: every non-filler word of source utterances appears in exact order
  const mWord = new TranscriptDisplayModel();
  const srcUtts = [
    { t: 5.9, text: 'The' },
    { t: 8.3, text: 'Today we will look at Ruth.' },
    { t: 9.5, text: 'Um' },
    { t: 11.1, text: 'Um but' },
    { t: 68.3, text: 'A net' },
    { t: 73.5, text: 'Twenty-third Psalms verse one and two.' },
  ];
  for (const u of srcUtts) mWord.onFinal({ text: u.text, tAudio: u.t });
  mWord.flushPendingFragments();
  const toWords = (s) => stripDisplayFillers(s).toLowerCase().replace(/[^a-z0-9'\s]/g, ' ').split(/\s+/).filter(Boolean);
  const expWords = toWords(srcUtts.map((u) => u.text).join(' '));
  const gotWords = toWords([...mWord.getBlocks()].reverse().map((b) => b.finalTexts.join(' ')).join(' '));
  assert.deepEqual(gotWords, expWords);

  // Decoder still receives fillers and produces identical result
  const ce = new ContextEngine({ bibleStore, followReading: false, parserMode: 'v2' });
  ce.process({ type: 'final', text: "It's the Psalms that David wrote", tStart: 11.14, tEnd: 11.14 });
  ce.process({ type: 'final', text: "Um Sam's hundred and nineteen seconds", tStart: 13.937, tEnd: 13.937 });
  const ev = ce.process({ type: 'final', text: 'Verses 27 to 37.', tStart: 18.531, tEnd: 18.531 });
  assert.equal(ev.length, 1);
  assert.equal(ev[0].ref.book, 'Psalms');
  assert.equal(ev[0].ref.chapter, 119);
  assert.equal(ev[0].ref.verse, 27);
  assert.equal(ev[0].ref.verseEnd, 37);
});

test('Phase 4 localhost security: Host header, Origin header, sessionToken on state-changing POSTs, and no ACAO', async () => {
  const http = require('node:http');
  const { checkRequestSecurity } = require('../lib/httpSecurity');
  const TOKEN = 'test-secret-token-123';

  const srv = http.createServer(async (req, res) => {
    const port = srv.address().port;
    const pre = checkRequestSecurity(req, { port, sessionToken: TOKEN, requireToken: false });
    if (!pre.ok) {
      res.writeHead(pre.status, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ ok: false, error: pre.error }));
    }
    let body = {};
    if (req.method === 'POST') {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const raw = Buffer.concat(chunks).toString('utf8');
      body = raw ? JSON.parse(raw) : {};
      const tok = checkRequestSecurity(req, { port, sessionToken: TOKEN, requireToken: true, body });
      if (!tok.ok) {
        res.writeHead(tok.status, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ ok: false, error: tok.error }));
      }
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true }));
  });

  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const port = srv.address().port;

  const reqOnce = ({ method = 'POST', path = '/api/settings', headers = {}, body = '{}' }) =>
    new Promise((resolve, reject) => {
      const r = http.request({ host: '127.0.0.1', port, method, path, headers }, (res) => {
        let data = '';
        res.on('data', (c) => (data += c));
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: data }));
      });
      r.on('error', reject);
      if (method === 'POST') r.write(body);
      r.end();
    });

  try {
    // 1. Wrong Host (DNS rebinding) -> 403
    const badHost = await reqOnce({ method: 'GET', path: '/api/verseview/config', headers: { Host: `evil.com:${port}` } });
    assert.equal(badHost.status, 403);
    assert.equal(badHost.headers['access-control-allow-origin'], undefined);

    // 2. Foreign Origin on POST -> 403
    const badOrigin = await reqOnce({
      headers: { Host: `127.0.0.1:${port}`, Origin: 'http://evil.com', 'X-VV-Session-Token': TOKEN },
    });
    assert.equal(badOrigin.status, 403);

    // 3. Missing session token on POST -> 403
    const noTok = await reqOnce({
      headers: { Host: `127.0.0.1:${port}`, Origin: `http://127.0.0.1:${port}` },
    });
    assert.equal(noTok.status, 403);

    // 4. Bad session token on POST -> 403
    const badTok = await reqOnce({
      headers: { Host: `127.0.0.1:${port}`, Origin: `http://127.0.0.1:${port}`, 'X-VV-Session-Token': 'wrong' },
    });
    assert.equal(badTok.status, 403);

    // 5. Correct Host + Origin + session token -> 200 and NO Access-Control-Allow-Origin
    const okRes = await reqOnce({
      headers: { Host: `127.0.0.1:${port}`, Origin: `http://127.0.0.1:${port}`, 'X-VV-Session-Token': TOKEN },
    });
    assert.equal(okRes.status, 200);
    assert.equal(okRes.headers['access-control-allow-origin'], undefined);
  } finally {
    await new Promise((r) => srv.close(r));
  }
});

test('Test 3: WebVTT/SRT export, validation, final-only markers, filler toggle, safe dir, and round-trip replay', () => {
  const path = require('node:path');
  const { TranscriptDisplayModel } = require('../public/transcriptDisplay');
  const {
    exportWebVtt,
    exportSrt,
    parseWebVtt,
    validateWebVtt,
    validateSrt,
    resolveSafeExportDir,
  } = require('../lib/subtitleCodec');

  const model = new TranscriptDisplayModel();
  model.onFinal({ text: "It's the Psalms that David wrote", tAudio: 11.14 });
  model.onFinal({ text: "Um Sam's hundred and nineteen seconds", tAudio: 13.937 });
  model.onFinal({
    text: 'Verses 27 to 37.',
    tAudio: 18.531,
    matches: [
      { reference: 'Psalm 119:27', bookNum: 19, chNum: 119, verseNum: 27, eventType: 'candidate' }, // provisional -> MUST NOT be marked
      { reference: 'Psalm 119:27-37', bookNum: 19, chNum: 119, verseNum: 27, verseEnd: 37, eventType: 'confirmed' },
    ],
  });
  model.flushPendingFragments();

  // Default export excludes fillers and marks ONLY final references
  const vtt = exportWebVtt(model.getBlocks(), { includeFillers: false });
  const srt = exportSrt(model.getBlocks(), { includeFillers: false });
  assert.equal(validateWebVtt(vtt).ok, true);
  assert.equal(validateSrt(srt).ok, true);
  assert.ok(vtt.includes('[Psalm 119:27-37]'));
  assert.ok(!vtt.includes('[Psalm 119:27]'));
  assert.ok(!/\bUm\b/.test(vtt));

  // Opt-in includeFillers=true preserves fillers
  const vttWithFillers = exportWebVtt(model.getBlocks(), { includeFillers: true });
  assert.ok(/\bUm\b/.test(vttWithFillers));

  // Round-trip replay from exported VTT (via vttToReplayEvents, no live-decoder VTT hacks) produces identical detection
  const { vttToReplayEvents, isUnsafePathInput, writeServerExportFile } = require('../lib/subtitleCodec');
  const { events: replayEvs } = vttToReplayEvents(vtt);
  const ce = new ContextEngine({ bibleStore, followReading: true, parserMode: 'v2' });
  const got = [];
  for (const ev of replayEvs) {
    for (const e of ce.process(ev)) {
      got.push(`${e.ref.book} ${e.ref.chapter}:${e.ref.verse}${e.ref.verseEnd ? '-' + e.ref.verseEnd : ''}`);
    }
  }
  assert.deepEqual(got, ['Psalms 119:27-37']);

  // /api/export path injection checks: ../, absolute, UNC, reserved Windows device names MUST be flagged unsafe
  for (const bad of ['../escape.vtt', 'C:\\Windows\\System32\\x.vtt', '\\\\server\\share\\x.vtt', 'CON', 'NUL', 'PRN.vtt', 'AUX', 'COM1', 'LPT1']) {
    assert.equal(isUnsafePathInput(bad), true, `Expected unsafe path to be rejected: ${bad}`);
  }
  // Safe export dir refuses paths inside the repository, and server export writes strictly to %LOCALAPPDATA%\VoiceAssistForVerseVIEW\exports
  const repoPath = path.join(__dirname, '..');
  assert.throws(() => resolveSafeExportDir(path.join(repoPath, 'exports')), /refused inside repository/);
  const defaultDir = resolveSafeExportDir();
  assert.ok(defaultDir.toLowerCase().includes('voiceassistforverseview'));
  const written = writeServerExportFile('vtt', vtt);
  assert.ok(written.toLowerCase().startsWith(defaultDir.toLowerCase()));
});

test('Test 4: AudioSource abstraction — zero app audio playback invariant, strict schema, and active source labels', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const StreamAsrManager = require('../lib/streamAsrManager');
  const { validatePythonEvent, validateUiEvent, PROTOCOL_VERSION } = require('../lib/protocolValidator');

  // 1. Assert the listener app NEVER plays audio (so WASAPI loopback can never capture its own audio)
  const appFiles = [
    'server.js',
    'service/stream_asr.py',
    'service/audio_sources.py',
    'lib/streamAsrManager.js',
    'public/app.js',
    'public/index.html',
  ];
  const forbiddenAudioOut = [
    /\bsd\.OutputStream\b/,
    /\bsd\.play\s*\(/,
    /\boutput\s*=\s*True\b/,
    /<audio\b/i,
    /\bnew\s+Audio\s*\(/,
    /\bAudioContext\b/,
    /\bspeechSynthesis\b/,
  ];
  for (const rel of appFiles) {
    const content = fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');
    for (const re of forbiddenAudioOut) {
      assert.equal(re.test(content), false, `Forbidden audio playback API ${re} found in ${rel}`);
    }
  }

  // 2. Validate strict schemas for Mic, Loopback, and File ready/status events
  const mgr = new StreamAsrManager(bibleStore);
  const emitted = [];
  mgr.on('event', (ev) => emitted.push(ev));

  for (const [sourceType, device, sourceLabel] of [
    ['mic', 'Surface Stereo Microphones', 'Mic: Surface Stereo Microphones'],
    ['loopback', 'Headphones (Jabra Evolve2 75)', 'Loopback: Headphones (Jabra Evolve2 75)'],
    ['wav', 'sample_sermon.wav', 'File: sample_sermon.wav'],
  ]) {
    const pyEv = {
      type: 'ready',
      protocolVersion: PROTOCOL_VERSION,
      device,
      sourceType,
      sourceLabel,
      model: 'Offline Zipformer + Parakeet-TDT (CPU)',
    };
    assert.equal(validatePythonEvent(pyEv).ok, true, `Python ready schema failed for ${sourceType}`);
    mgr.handlePythonMessage(pyEv);
    const st = mgr.getStatus();
    assert.equal(st.sourceType, sourceType);
    assert.equal(st.sourceLabel, sourceLabel);
    assert.equal(validateUiEvent({ type: 'status', ...st }).ok, true, `UI status schema failed for ${sourceType}`);
  }
  assert.equal(mgr.getSchemaViolations().length, 0);
});

test('Malayalam v2 Step 2: 66-book lexicon, chillu/suffix norm, numbers 1..176, post-positional word order, and v1->v2 parity', () => {
  const { parseMalayalamNumber } = require('../lib/refparse/malayalam');
  const v1Parser = require('../lib/referenceParser');

  // 1. Malayalam number parser 1..176 (cardinals, ordinals, compounds, hundreds)
  const numCases = [
    ['ഒന്ന്', 1, false], ['ഒന്നാം', 1, true], ['എട്ടാം', 8, true], ['പതിനാറാം', 16, true],
    ['ഇരുപത്തിമൂന്ന്', 23, false], ['ഇരുപത്തിമൂന്നാം', 23, true], ['ഇരുപത്തെട്ടാം', 28, true],
    ['നാൽപ്പതാം', 40, true], ['അമ്പത്', 50, false], ['എഴുപത്താറ്', 76, false],
    ['നൂറ്', 100, false], ['നൂറ്റൊന്ന്', 101, false], ['നൂറ്റിപ്പത്തൊമ്പത്', 119, false],
    ['നൂറ്റിപ്പത്തൊമ്പതാം', 119, true], ['നൂറ്റമ്പത്', 150, false], ['നൂറ്റിയെഴുപത്താറ്', 176, false],
  ];
  for (const [word, expectedVal, expectedOrd] of numCases) {
    const parsed = parseMalayalamNumber(word);
    assert.ok(parsed, `Expected Malayalam number to parse: ${word}`);
    assert.equal(parsed.value, expectedVal, `Wrong value for ${word}`);
    assert.equal(parsed.isOrd, expectedOrd, `Wrong isOrd for ${word}`);
  }

  // 2. v1 -> v2 parity & extended Malayalam / Manglish / code-switched cases
  const parityCases = [
    // Legacy chillu in യോഹന്നാൻ (\u0D28\u0D4D\u200D) + suffix stripping
    { text: 'യോഹന്നാ\u0D28\u0D4D\u200D 3-ാം അധ്യായത്തിൽ 16-ാം വാക്യത്തിൽ', expected: 'John 3:16', checkV1: true },
    { text: 'റോമർ എട്ടാം അധ്യായം ഇരുപത്തെട്ടാം വാക്യം', expected: 'Romans 8:28', checkV1: true },
    { text: 'ഇരുപത്തിമൂന്നാം സങ്കീർത്തനം ഒന്നാം വാക്യം', expected: 'Psalms 23:1', checkV1: false },
    { text: '1 കൊരിന്ത്യർ 13 അധ്യായം 4 മുതൽ 7 വരെ വാക്യം', expected: '1 Corinthians 13:4-7', checkV1: false },
    { text: 'ഒന്ന് കൊരിന്ത്യർ 13 അധ്യായം 4 വാക്യം', expected: '1 Corinthians 13:4', checkV1: true },
    { text: 'അപ്പൊസ്തലന്മാരുടെ പ്രവൃത്തികൾ 2 അധ്യായം 42 വാക്യം', expected: 'Acts 2:42', checkV1: true },
    { text: 'യൂദാ 14 വാക്യം', expected: 'Jude 1:14', checkV1: false },
    { text: 'സങ്കീർത്തനം നൂറ്റിപ്പത്തൊമ്പത് അധ്യായം നൂറ്റിയെഴുപത്താറ് വാക്യം', expected: 'Psalms 119:176', checkV1: false },
    { text: 'sankeerthanam 23 adhyaayam 1 vaakyam', expected: 'Psalms 23:1', checkV1: false },
    // Code-switched English book + Malayalam chapter/verse
    { text: 'Romans എട്ടാം അധ്യായം 28 വാക്യം', expected: 'Romans 8:28', checkV1: true },
  ];

  for (const tc of parityCases) {
    const ce = new ContextEngine({ bibleStore, followReading: false, parserMode: 'v2' });
    const evs = ce.process({ type: 'final', text: tc.text, tStart: 1, tEnd: 2 });
    assert.ok(evs.length >= 1, `v2 missed Malayalam case: "${tc.text}"`);
    const got = `${evs[0].ref.book} ${evs[0].ref.chapter}:${evs[0].ref.verse}${evs[0].ref.verseEnd ? '-' + evs[0].ref.verseEnd : ''}`;
    assert.equal(got, tc.expected, `v2 mismatch on "${tc.text}": got ${got}, expected ${tc.expected}`);

    if (tc.checkV1) {
      const v1Res = v1Parser.parseWithContext(tc.text);
      assert.ok(v1Res.matches.length >= 1, `v1 baseline failed on "${tc.text}"`);
      assert.equal(v1Res.matches[0].bookNum, evs[0].ref.bookNum);
      assert.equal(v1Res.matches[0].chNum, evs[0].ref.chapter);
      assert.equal(v1Res.matches[0].verseNum, evs[0].ref.verse);
    }
  }

  // 3. Multi-turn Malayalam context: CHAPTER_REF -> bare post-positional verse
  const ceCtx = new ContextEngine({ bibleStore, followReading: false, parserMode: 'v2' });
  const r1 = ceCtx.process({ type: 'final', text: 'യോഹന്നാൻ മൂന്നാം അധ്യായം', tStart: 1, tEnd: 2 });
  assert.equal(r1.length, 0);
  const r2 = ceCtx.process({ type: 'final', text: 'പതിനാറാം വാക്യം', tStart: 4, tEnd: 5 });
  assert.equal(r2.length, 1);
  assert.equal(`${r2[0].ref.book} ${r2[0].ref.chapter}:${r2[0].ref.verse}`, 'John 3:16');
});

test('Live church-laptop regression: repeated "chapter N" never binds as verse ("First Kings chapter 1" | "Chapter 1 verse 7" -> 1 Kings 1:7)', () => {
  const ce = new ContextEngine({ bibleStore, followReading: true, parserMode: 'v2' });
  const r1 = ce.process({ type: 'final', text: 'Psalms 121, verse 3', tStart: 1, tEnd: 2 });
  assert.equal(`${r1[0].ref.book} ${r1[0].ref.chapter}:${r1[0].ref.verse}`, 'Psalms 121:3');
  const r2 = ce.process({ type: 'final', text: 'First Kings chapter 1', tStart: 4, tEnd: 5 });
  assert.equal(r2.length, 0);
  const r3 = ce.process({ type: 'final', text: 'Chapter 1 verse 7', tStart: 6, tEnd: 7 });
  assert.equal(r3.length, 1);
  assert.equal(`${r3[0].ref.book} ${r3[0].ref.chapter}:${r3[0].ref.verse}`, '1 Kings 1:7');
});

test('v1.0 Item 1: VV_RELEASE=1 defaults to parser=v2 in status; VV_PARSER=v1 override still works', () => {
  const StreamAsrManager = require('../lib/streamAsrManager');
  const { validateUiEvent } = require('../lib/protocolValidator');
  const prevRel = process.env.VV_RELEASE;
  const prevParser = process.env.VV_PARSER;
  try {
    process.env.VV_RELEASE = '1';
    delete process.env.VV_PARSER;
    const mgrRel = new StreamAsrManager(bibleStore);
    const stRel = mgrRel.getStatus();
    assert.equal(stRel.parser, 'v2');
    assert.equal(validateUiEvent({ type: 'status', ...stRel }).ok, true);

    process.env.VV_PARSER = 'v1';
    const mgrV1 = new StreamAsrManager(bibleStore);
    assert.equal(mgrV1.getStatus().parser, 'v1');
  } finally {
    if (prevRel === undefined) delete process.env.VV_RELEASE; else process.env.VV_RELEASE = prevRel;
    if (prevParser === undefined) delete process.env.VV_PARSER; else process.env.VV_PARSER = prevParser;
  }
});

test('v1.0 Item 4: Supportability — feedback logging, Export Logs zip (zero audio), and Pass-1/non-English schema', () => {
  const fs = require('node:fs');
  const { recordFeedback, exportLogsZip } = require('../lib/supportLogs');
  const { validateUiEvent } = require('../lib/protocolValidator');

  const fb1 = recordFeedback({ kind: 'wrong_verse', reference: '1 Kings 1:1', transcriptSnippet: 'First Kings chapter 1 verse 7' });
  const fb2 = recordFeedback({ kind: 'missed_ref', transcriptSnippet: 'Psalm 119 verse 27' });
  assert.equal(fb1.ok, true);
  assert.equal(fb2.ok, true);
  assert.ok(fs.existsSync(fb1.filePath));

  const exp = exportLogsZip({ appVersion: '1.0.0-rc.2', parser: 'v2', model: 'Two-Pass Offline', primaryBible: 'English (KJV)' });
  assert.equal(exp.ok, true);
  assert.ok(fs.existsSync(exp.filePath));
  assert.ok(exp.includedFiles.includes('diagnostics.json'));
  assert.equal(exp.includedFiles.some((f) => /\.(wav|mp3|ogg|flac)$/i.test(f)), false);

  assert.equal(validateUiEvent({ type: 'final', text: 'PAPROS VARIEDOVA', tAudio: 1.2, pass1Only: true, lowEnglishness: true }).ok, true);
});

test('rc.2: data folder migrates legacy VerseVIEWListener folder once, keeps contents, never overwrites', () => {
  const fs = require('node:fs');
  const os = require('node:os');
  const { resolveDataDir, DATA_DIR_NAME, LEGACY_DATA_DIR_NAME } = require(path.join(__dirname, '..', 'lib', 'appPaths.js'));
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'va-paths-'));
  try {
    // Fresh machine: new folder name, nothing created by resolve
    assert.equal(resolveDataDir(base), path.join(base, DATA_DIR_NAME));

    // Legacy folder only: renamed in place with contents
    fs.mkdirSync(path.join(base, LEGACY_DATA_DIR_NAME, 'models'), { recursive: true });
    fs.writeFileSync(path.join(base, LEGACY_DATA_DIR_NAME, 'models', 'm.txt'), 'x');
    assert.equal(resolveDataDir(base), path.join(base, DATA_DIR_NAME));
    assert.equal(fs.existsSync(path.join(base, LEGACY_DATA_DIR_NAME)), false);
    assert.equal(fs.readFileSync(path.join(base, DATA_DIR_NAME, 'models', 'm.txt'), 'utf8'), 'x');

    // Both exist: new folder wins, legacy untouched
    fs.mkdirSync(path.join(base, LEGACY_DATA_DIR_NAME));
    assert.equal(resolveDataDir(base), path.join(base, DATA_DIR_NAME));
    assert.equal(fs.existsSync(path.join(base, LEGACY_DATA_DIR_NAME)), true);
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});
