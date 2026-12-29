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
  // Shared CI runners are noisy (one GC pause or noisy neighbour lands in p99 of 110 samples),
  // so CI only smoke-checks for gross regressions. The strict 5 ms p99 budget is enforced on
  // real hardware by the tuning-corpus gate in `npm run gates`.
  const budgetMs = process.env.CI === 'true' ? 25.0 : 5.0;
  assert.ok(p99 < budgetMs, `Expected v2 p99 < ${budgetMs}ms, got ${p99.toFixed(2)}ms`);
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

test('feature/malayalam: 30/30 Malayalam fixtures + Malayalam adversarial negatives (<= 10/10k)', () => {
  const fs = require('node:fs');
  const raw = JSON.parse(fs.readFileSync(path.join(__dirname, 'corpus', 'malayalam_fixtures.json'), 'utf8'));
  const fixtures = Array.isArray(raw) ? raw : (raw.fixtures || []);
  assert.equal(fixtures.length, 30);
  for (const f of fixtures) {
    const ce = new ContextEngine({ bibleStore, parserMode: 'v2' });
    ce.language = 'ml';
    const got = [];
    for (const ev of (f.events || [])) {
      const out = ce.process({ type: ev.type || 'final', text: ev.text, tStart: ev.tStart ?? 1, tEnd: ev.tEnd ?? 2, language: 'ml' });
      for (const m of out) if (m.ref) got.push(`${m.ref.book} ${m.ref.chapter}:${m.ref.verse}${m.ref.verseEnd ? '-' + m.ref.verseEnd : ''}`);
    }
    assert.deepEqual(got, f.expected || [], `Malayalam fixture "${f.id}" mismatch`);
  }

  const negs = [
    'നാളെ പത്തു മണിക്ക് യോഗം തുടങ്ങും',
    'ഇന്ന് വൈകുന്നേരം മൂന്നു മണിക്ക് പ്രാർത്ഥനയ്ക്ക് വന്നു',
    'അവൻ അഞ്ഞൂറു രൂപ നൽകി',
    'ജനുവരി 15 ന് സഭയിൽ പ്രോഗ്രാം തുടങ്ങും',
    'കഴിഞ്ഞ ആഴ്ച പന്ത്രണ്ട് കുട്ടികൾ വന്നു',
    'അവൻ ഇരുപത്തഞ്ച് രൂപ നൽകി',
    'മാർച്ച് 22 ന് വീട്ടിൽ യോഗം കഴിഞ്ഞു',
    'സഭയിൽ 10:30 മണിക്ക് പ്രാർത്ഥന തുടങ്ങും',
    'ദൈവവചനത്തിൽ നാം കാണുന്നു അത് സത്യമാണ്',
    'കർത്താവിന്റെ വചനത്തിൽ നാം വായിക്കുന്നു',
    'ഞാൻ ഇന്നലെ പത്രം വായിച്ചു',
    'നമുക്ക് ഇനി വീട്ടിലേക്ക് പോകാം',
    'വാതിൽ തുറക്കാം',
    'നാളെ പത്തു മണിക്ക് നോക്കാം',
  ];
  const ceNeg = new ContextEngine({ bibleStore, parserMode: 'v2' });
  ceNeg.language = 'ml';
  ceNeg.process({ type: 'final', text: 'റോമർ എട്ടാം അധ്യായം ഒന്നാം വാക്യം', tStart: 1, tEnd: 2, language: 'ml' });
  let fps = 0;
  for (let i = 0; i < 400; i++) {
    const t = 100 + i * 20;
    if (ceNeg.process({ type: 'final', text: negs[i % negs.length], tStart: t, tEnd: t + 1, language: 'ml' }).length > 0) fps++;
  }
  assert.ok((fps / 400) * 10000 <= 10, `Malayalam negative FP rate too high: ${fps}/400`);
});

test('feature/malayalam: englishness bypass is strictly scoped to language=ml (stray ML char in en mode stays guarded)', () => {
  const { TokenStream } = require('../lib/refparse/tokenStream');
  const { DEFAULT_WEIGHTS } = require('../lib/refparse');

  const tsEn = new TokenStream(DEFAULT_WEIGHTS);
  tsEn.push({ type: 'final', text: 'അ blarg florp zzz qqq', tStart: 1, tEnd: 2, language: 'en' });
  const toksEn = tsEn.getTokens();
  assert.ok(toksEn.length >= 4);
  assert.ok(toksEn[toksEn.length - 1].englishness < 0.45, `Expected low englishness in en mode with stray ML char, got ${toksEn[toksEn.length - 1].englishness}`);

  const tsMl = new TokenStream(DEFAULT_WEIGHTS);
  tsMl.push({ type: 'final', text: 'യോഹന്നാൻ മൂന്നാം അധ്യായം പതിനാറാം വാക്യം', tStart: 1, tEnd: 2, language: 'ml' });
  const toksMl = tsMl.getTokens();
  assert.ok(toksMl[toksMl.length - 1].englishness >= 0.8, `Expected high native-script score in ml mode, got ${toksMl[toksMl.length - 1].englishness}`);
});

test('feature/malayalam: language switching emits Switching language status and leaves 0 orphan child processes', () => {
  const StreamAsrManager = require('../lib/streamAsrManager');
  const mgr = new StreamAsrManager(bibleStore);
  const statuses = [];
  mgr.on('event', (ev) => {
    if (ev.type === 'status') statuses.push(ev);
  });
  let killCount = 0;
  mgr.child = {
    killed: false,
    stdin: { destroyed: false, write() {}, end() {} },
    kill() { killCount++; this.killed = true; },
  };
  mgr.prewarm = () => {};
  mgr.setLanguage('ml');
  assert.equal(mgr.getStatus().language, 'ml');
  assert.ok(statuses.some((s) => s.model === 'Switching language...'), 'must emit Switching language status');
  assert.equal(killCount, 1, 'previous worker must be cleanly terminated on switch');
  assert.equal(mgr.child, null, 'no orphan child reference left behind');
});

test('feature/malayalam: 5s cap split preserves book|ch+vs and muthal|vare range as one card', () => {
  const fmt = (m) => `${m.ref.book} ${m.ref.chapter}:${m.ref.verse}${m.ref.verseEnd ? '-' + m.ref.verseEnd : ''}`;

  // Case A: book name at end of 5s chunk, chapter+verse in next chunk -> single card
  const ceA = new ContextEngine({ bibleStore, parserMode: 'v2' });
  ceA.language = 'ml';
  const a1 = ceA.process({ type: 'final', text: 'നമുക്ക് ഇന്ന് വായിക്കാം യോഹന്നാൻ', tStart: 0.0, tEnd: 5.0, language: 'ml' });
  const a2 = ceA.process({ type: 'final', text: 'മൂന്നാം അധ്യായം പതിനാറാം വാക്യം', tStart: 5.0, tEnd: 8.0, language: 'ml' });
  const allA = [...a1, ...a2].map(fmt);
  assert.deepEqual(allA, ['John 3:16'], `Book|ch+vs 5s split should emit one card, got: ${JSON.stringify(allA)}`);

  // Case B: muthal...vare range split across 5s boundary -> resolves full range
  const ceB = new ContextEngine({ bibleStore, parserMode: 'v2' });
  ceB.language = 'ml';
  const b1 = ceB.process({ type: 'final', text: 'റോമർ എട്ടാം അധ്യായം ഇരുപത്തെട്ട് മുതൽ', tStart: 0.0, tEnd: 5.0, language: 'ml' });
  const b2 = ceB.process({ type: 'final', text: 'മുപ്പത് വരെ വായിക്കാം', tStart: 5.0, tEnd: 7.5, language: 'ml' });
  const allB = [...b1, ...b2].map(fmt);
  assert.equal(allB[allB.length - 1], 'Romans 8:28-30', `Split muthal...vare range should resolve to Romans 8:28-30, got: ${JSON.stringify(allB)}`);
  assert.equal(allB.length, 1, `Split muthal...vare range should produce one card (not premature single verse), got: ${JSON.stringify(allB)}`);
});

test('feature/malayalam: spoken Malayalam grammar (possessive CH-nte VS, -amathe ordinals, ord+book, suffixes) + negatives', () => {
  const fmt = (m) => `${m.ref.book} ${m.ref.chapter}:${m.ref.verse}${m.ref.verseEnd ? '-' + m.ref.verseEnd : ''}`;
  const runSeq = (utts) => {
    const ce = new ContextEngine({ bibleStore, parserMode: 'v2' });
    ce.language = 'ml';
    const out = [];
    let t = 1;
    for (const u of utts) {
      for (const m of ce.process({ type: 'final', text: u, tStart: t, tEnd: t + 2, language: 'ml' })) out.push(fmt(m));
      t += 3;
    }
    return { out, ctx: ce.state };
  };

  // 1. Possessive CH-ന്റെ VS with active book + agglutinative suffixes (മുതലുള്ള, വാക്യമൊക്കെ, വാക്യത്തി, -ആമത്തെ)
  assert.deepEqual(runSeq(['യോവേൽ പ്രവചനം', 'രണ്ടിന്റെ പന്ത്രണ്ട് മുതലുള്ള വാക്യമൊക്കെ']).out, ['Joel 2:12']);
  assert.deepEqual(runSeq(['യോവേൽ പ്രവചനം', 'ഒന്നിന്റെ അഞ്ചാമത്തെ വാക്യത്തി']).out, ['Joel 1:5']);
  assert.deepEqual(runSeq(['യോവേൽ രണ്ടിന്റെ പന്ത്രണ്ട്']).out, ['Joel 2:12']);

  // 2. Ordinal before book (joined + copula -മാണ്, and spaced ഇരുപത്തി ഏഴാം)
  const ord1 = runSeq(['ഇരുപത്തിയേഴാം സങ്കീർത്തനമാണ് ഇന്ന് നമ്മൾ പഠിക്കുന്നത്', 'ഒന്നാമത്തെ വാക്യം']);
  assert.deepEqual(ord1.out, ['Psalms 27:1']);
  const ord2 = runSeq(['ഇരുപത്തി ഏഴാം സങ്കീർത്തനം', 'നാലാമത്തെ വാക്യം']);
  assert.deepEqual(ord2.out, ['Psalms 27:4']);

  // 3. Negatives: possessive numbers with non-Bible units or no verse cue must never trigger
  assert.deepEqual(runSeq(['യോവേൽ പ്രവചനം', 'രണ്ടിന്റെ പത്ത് രൂപ നൽകി']).out, []);
  assert.deepEqual(runSeq(['യോവേൽ പ്രവചനം', 'മൂന്നിന്റെ അഞ്ച് പേർ വന്നു']).out, []);
  assert.deepEqual(runSeq(['രണ്ടിന്റെ പന്ത്രണ്ട് കിലോ അരി വാങ്ങി']).out, []);

  // 4. Numbered Malayalam book forms (1 Kings, 1 Corinthians, 1 Samuel)
  assert.deepEqual(runSeq(['ഒന്ന് രാജാക്കന്മാരുടെ പുസ്തകം പതിമൂന്നാം അധ്യായം രണ്ടാം വാക്യം']).out, ['1 Kings 13:2']);
  assert.deepEqual(runSeq(['കൊരിന്ത്യർക്ക് എഴുതിയ ഒന്നാം ലേഖനം മൂന്നാം അധ്യായം പതിനാറാമത്തെ വാക്യം']).out, ['1 Corinthians 3:16']);
  assert.deepEqual(runSeq(['ശമുവേലിന്റെ ഒന്നാം പുസ്തകം പതിനാറാം അധ്യായം പതിമൂന്നാം വാക്യം']).out, ['1 Samuel 16:13']);

  // 5. Unknown book mention ("... പുസ്തകത്തിൽ") clears stale active book so bare "verse N" never produces wrong-book card
  const clr = runSeq(['ഇരുപത്തിയേഴാം സങ്കീർത്തനം ഒന്നാം വാക്യം', 'ആ അജ്ഞാത പുസ്തകത്തിൽ നമ്മൾ വായിക്കുന്നു', 'നാലാം വാക്യം']);
  assert.deepEqual(clr.out, ['Psalms 27:1'], `Stale Psalm 27 must clear on unknown പുസ്തകത്തിൽ, got: ${JSON.stringify(clr.out)}`);

  // 6. 'വചനം' counts as verse ONLY next to a number; never in ദൈവവചനം or without a number
  assert.deepEqual(runSeq(['ഉല്പത്തി പുസ്തകം മൂന്നാം അധ്യായം പതിനഞ്ചാമത്തെ വചനത്തിലാണ്']).out, ['Genesis 3:15']);
  assert.deepEqual(runSeq(['മത്തായിയുടെ സുവിശേഷം ഒന്നാം അധ്യായം രണ്ടാമത്തെ വചനം']).out, ['Matthew 1:2']);
  assert.deepEqual(runSeq(['യോവേൽ പ്രവചനം', 'ഒന്നാം അധ്യായം', 'ദൈവവചനത്തിൽ നാം കാണുന്നു', 'കർത്താവിന്റെ വചനത്തിൽ നാം വായിക്കുന്നു']).out, []);

  // 7. Regression (long Malayalam sermon @1492s): brief aside (Lamentations 4:10) stays provisional under existing hysteresis,
  //    so subsequent "പതിനൊന്നാം വാക്യത്തിൽ" resolves to main anchor Psalms 27:11 (NOT Lamentations 4:11).
  const ceAside = new ContextEngine({ bibleStore, parserMode: 'v2' });
  ceAside.language = 'ml';
  const s1 = ceAside.process({ type: 'final', text: 'ഇരുപത്തിയേഴാം സങ്കീർത്തനം പത്താം വാക്യം', tStart: 1220, tEnd: 1226, language: 'ml' });
  const s2 = ceAside.process({ type: 'final', text: 'വിലാപങ്ങളുടെ പുസ്തകത്തിൽ ഒരു വാക്യമുണ്ട് നാലിന്റെ പത്ത്', tStart: 1275, tEnd: 1280, language: 'ml' });
  const s3 = ceAside.process({ type: 'final', text: 'ദാവീദിന്റെ മൂന്നാമത്തെ അപേക്ഷ അതിന്റെ പതിനൊന്നാം വാക്യത്തിൽ നമ്മൾ വായിക്കുന്നു', tStart: 1487, tEnd: 1492, language: 'ml' });
  assert.deepEqual([...s1, ...s2, ...s3].map(fmt), ['Psalms 27:10', 'Lamentations 4:10', 'Psalms 27:11']);

  // 8. Malayalam strong "turn to" cues switch anchor immediately; weak cues keep main anchor
  const ceSw = new ContextEngine({ bibleStore, parserMode: 'v2' });
  ceSw.language = 'ml';
  const sw1 = ceSw.process({ type: 'final', text: 'ഇരുപത്തിയേഴാം സങ്കീർത്തനം ഒന്നാം വാക്യം', tStart: 1, tEnd: 3, language: 'ml' });
  const sw2 = ceSw.process({ type: 'final', text: 'നമുക്ക് റോമർ എട്ടാം അധ്യായം വായിക്കാം', tStart: 10, tEnd: 13, language: 'ml' });
  const sw3 = ceSw.process({ type: 'final', text: 'ഇരുപത്തെട്ടാം വാക്യം', tStart: 15, tEnd: 17, language: 'ml' });
  assert.deepEqual([...sw1, ...sw2, ...sw3].map(fmt), ['Psalms 27:1', 'Romans 8:28']);

  // Weak cue ("പറയുന്നു") does NOT force-switch away from dominant anchor
  const ceWk = new ContextEngine({ bibleStore, parserMode: 'v2' });
  ceWk.language = 'ml';
  ceWk.process({ type: 'final', text: 'ഇരുപത്തിയേഴാം സങ്കീർത്തനം ഒന്നാം വാക്യം', tStart: 1, tEnd: 3, language: 'ml' });
  ceWk.process({ type: 'final', text: 'റോമർ എട്ടാം അധ്യായം ഒന്നാം വാക്യം അതിൽ പറയുന്നു', tStart: 10, tEnd: 13, language: 'ml' });
  const wk3 = ceWk.process({ type: 'final', text: 'നാലാം വാക്യം', tStart: 40, tEnd: 42, language: 'ml' });
  assert.deepEqual(wk3.map(fmt), ['Psalms 27:4']);
});

test('feature/malayalam: runtime BibleQuoteMatcher (off by default, context-scoped confirmed, whole-Bible preview-only, EN+ML)', () => {
  const { validateUiEvent } = require('../lib/protocolValidator');
  // Skip DB-dependent assertions only if local Bible DBs are absent (e.g. clean CI)
  if (!bibleStore.hasLoadedDb) return;

  // 1. Off by default -> does not fire on quote-only speech
  const ceOff = new ContextEngine({ bibleStore, parserMode: 'v2' });
  ceOff.language = 'ml';
  assert.equal(ceOff.quoteMatcherEnabled, false);
  const offRes = ceOff.process({ type: 'final', text: 'ഉച്ചരിച്ച കൂടാത്ത ഞരക്കങ്ങളാൽ പരിശുദ്ധ ആത്മാവില് ഞരങ്ങോ', tStart: 1, tEnd: 3, language: 'ml' });
  assert.equal(offRes.length, 0);
  assert.equal(ceOff._quoteMatcher, null);

  // 2. Enabled: whole-Bible Malayalam quotes -> preview-only candidate, never Auto-Present
  const ceMl = new ContextEngine({ bibleStore, parserMode: 'v2', quoteMatcher: true });
  ceMl.language = 'ml';
  const rRom = ceMl.process({ type: 'final', text: 'ഉച്ചരിച്ച കൂടാത്ത ഞരക്കങ്ങളാൽ പരിശുദ്ധ ആത്മാവില് ഞരങ്ങോ', tStart: 1, tEnd: 3, language: 'ml' });
  assert.equal(rRom.length, 1);
  assert.equal(rRom[0].ref.bookNum, 45);
  assert.equal(rRom[0].ref.chapter, 8);
  assert.equal(rRom[0].ref.verse, 26);
  assert.equal(rRom[0].cardType, 'quoted');
  assert.equal(rRom[0].type, 'candidate');
  assert.equal(rRom[0].previewOnly, true);
  assert.equal(rRom[0].autoPresentAllowed, false);

  // 3. Enabled: context-scoped Malayalam quote inside Psalm 147 -> confirmed
  ceMl.state = { book: 'Psalms', bookNum: 19, chapter: 147, verse: null, lastUpdatedAt: 10 };
  const rPs = ceMl.process({ type: 'final', text: 'അവന് കരയുന്ന കാക്കക്കുഞ്ഞിനും വയലിലെ മൃഗങ്ങൾക്കും ആതതിന്റെ ആഹാരം ടുക്കുന്നു', tStart: 11, tEnd: 13, language: 'ml' });
  assert.equal(rPs.length, 1);
  assert.equal(rPs[0].ref.bookNum, 19);
  assert.equal(rPs[0].ref.chapter, 147);
  assert.equal(rPs[0].ref.verse, 9);
  assert.equal(rPs[0].cardType, 'quoted');
  assert.equal(rPs[0].type, 'confirmed');

  // 4. Enabled: English whole-Bible quote -> preview-only, casual speech -> null
  const ceEn = new ContextEngine({ bibleStore, parserMode: 'v2', quoteMatcher: true });
  const rEn = ceEn.process({ type: 'final', text: 'all things work together for good to them that love god', tStart: 1, tEnd: 3, language: 'en' });
  assert.equal(rEn.length, 1);
  assert.equal(rEn[0].ref.bookNum, 45);
  assert.equal(rEn[0].ref.chapter, 8);
  assert.equal(rEn[0].ref.verse, 28);
  assert.equal(rEn[0].type, 'candidate');
  assert.equal(rEn[0].cardType, 'quoted');
  const rCas = ceEn.process({ type: 'final', text: 'and the lord said to the church this morning we need to pray together', tStart: 30, tEnd: 33, language: 'en' });
  assert.equal(rCas.length, 0);

  // 5. Strict Node->UI schema validates cardType: 'quoted' and status.quoteMatcher
  const vCheck = validateUiEvent({
    type: 'verses',
    matches: [{ bookNum: 45, chNum: 8, verseNum: 26, reference: 'Romans 8:26', eventType: 'candidate', cardType: 'quoted', matchType: 'quoted_whole_bible', confidence: 0.61 }],
    context: null,
  });
  assert.equal(vCheck.ok, true, `Schema should accept quoted cardType: ${vCheck.errors?.join('; ')}`);

  // 6. 2-utterance rolling window recovers 5s-split Romans 8:26 without firing twice
  const ceWin = new ContextEngine({ bibleStore, parserMode: 'v2', quoteMatcher: true });
  ceWin.language = 'ml';
  const w1 = ceWin.process({ type: 'final', text: 'ഉച്ചരിച്ച കൂടാത്ത ഞരക്കങ്ങളാൽ പരിോ', tStart: 70, tEnd: 75, language: 'ml' });
  const w2 = ceWin.process({ type: 'final', text: 'ശധ ആത്മാവില് ഞരങ്ങോ', tStart: 75, tEnd: 76.5, language: 'ml' });
  const wAll = [...w1, ...w2];
  assert.equal(wAll.length, 1, `2-utterance window should emit Romans 8:26 once, got ${wAll.length}`);
  assert.equal(wAll[0].ref.bookNum, 45);
  assert.equal(wAll[0].ref.chapter, 8);
  assert.equal(wAll[0].ref.verse, 26);

  // 7. Neighbouring quoted verses within 15s merge into one range card (Matthew 6:32-33)
  const ceRng = new ContextEngine({ bibleStore, parserMode: 'v2', quoteMatcher: true });
  ceRng.language = 'ml';
  const r1 = ceRng.process({ type: 'final', text: 'നിങ്ങൾ അവടെ രാജ്യവും നീതിയും അന്വേഷിച്ചു കഴിഞ്ഞാൽ ഇതൊക്കെ നിങ്ങൾക്ക്', tStart: 270, tEnd: 275, language: 'ml' });
  const r2 = ceRng.process({ type: 'final', text: 'കിട്ടും സ്ർഗസ്ഥനായ പിതാവൻ നിങ്ങൾക്ക് ഇതൊക്കെ വേണമെന്ന് അറിയുന്നുണ്ട്', tStart: 275, tEnd: 280, language: 'ml' });
  assert.equal(r1.length, 1);
  assert.equal(r2.length, 1);
  assert.equal(r2[0].ref.chapter, 6);
  assert.equal(r2[0].ref.verse, 32);
  assert.equal(r2[0].ref.verseEnd, 33);
  assert.equal(r2[0].replacesRefKey, '40:6:33');

  // 8. Malayalam book-noun endings set active book (Revelation) -> in-book quote confirms Revelation 5:12
  const ceRev = new ContextEngine({ bibleStore, parserMode: 'v2', quoteMatcher: true });
  ceRev.language = 'ml';
  ceRev.process({ type: 'final', text: 'വെളിപ്പാട് പുസ്തകത്തിന് അവിടെ നമ്മൾ കാണുന്നുണ്ട് ആരാധനയുടെ സ്വർക്ക', tStart: 716, tEnd: 721, language: 'ml' });
  assert.equal(ceRev.state.bookNum, 66, 'വെളിപ്പാട് പുസ്തകത്തിന് must set Revelation as active book');
  const rev1 = ceRev.process({ type: 'final', text: 'കുഞ്ഞാടിനും ശക്തിയും ബലവും', tStart: 735, tEnd: 739, language: 'ml' });
  const rev2 = ceRev.process({ type: 'final', text: 'മഹത്തവവും ജ്ഞാനവും', tStart: 739, tEnd: 742, language: 'ml' });
  const revHits = [...rev1, ...rev2];
  assert.equal(revHits.length, 1);
  assert.equal(revHits[0].ref.bookNum, 66);
  assert.equal(revHits[0].ref.chapter, 5);
  assert.equal(revHits[0].ref.verse, 12);
  assert.equal(revHits[0].type, 'confirmed');

  // 9. Negatives: non-Bible nouns before പുസ്തകത്തിൽ / repeated words must not trigger
  const ceNeg = new ContextEngine({ bibleStore, parserMode: 'v2', quoteMatcher: true });
  ceNeg.language = 'ml';
  assert.equal(ceNeg.process({ type: 'final', text: 'കഥ പുസ്തകത്തിൽ പത്തു പേജുകൾ ഉണ്ട്', tStart: 1, tEnd: 4, language: 'ml' }).length, 0);
  assert.equal(ceNeg.state.bookNum, null);
  assert.equal(ceNeg.process({ type: 'final', text: 'പരിശുദ്ധാത്മാവിനെ ആരാധിക്കുന്നു പരിശുദ്ധാത്മാവിനെ ആരാധിക്കുന്നു പരിശുദ്ധാത്മാവിനെ ആരാധിക്കുന്നു', tStart: 10, tEnd: 15, language: 'ml' }).length, 0);
  // 10. Ordinal-only / number-only sentences stay out of whole-Bible quote search
  assert.equal(ceNeg.process({ type: 'final', text: 'അതിന്റെറെ ഒന്നാമത്തെ ആദ്യത്തിന്റെ ഒന്ന മുതൽന്ന മൂന്നുവ വരെയുള്ള വാക്യംാണ്', tStart: 30, tEnd: 35, language: 'ml' }).length, 0);
  assert.equal(ceNeg.process({ type: 'final', text: 'രണ്ടാമതിായത്തെ പതിനൊന്ന വരെയുള്ള വാക്യം', tStart: 55, tEnd: 60, language: 'ml' }).length, 0);
});

test('Malayalam post-heldout-1: shared Unicode cleanup + grapheme fuzzy matching with slot guard', () => {
  const {
    cleanMalayalamUnicode,
    fuzzyMatchMalayalamBook,
    fuzzyMatchMalayalamNumber,
  } = require('../lib/refparse/malayalam');

  // Step 1: NFC, ZWJ/ZWNJ, chillu normalization, stacked/orphan vowels, stray viramas
  assert.equal(cleanMalayalamUnicode('ഒൂന്ന്'), 'ഒന്ന്');
  assert.equal(cleanMalayalamUnicode('ഉൽ്പത്തി'), 'ഉൽപത്തി');
  assert.equal(cleanMalayalamUnicode('നാൽ്പത്'), 'നാൽപത്');
  assert.equal(cleanMalayalamUnicode('സംഭവിച്ചിില്ല'), 'സംഭവിച്ചില്ല');
  assert.equal(cleanMalayalamUnicode('തുകൊണ്ട്്'), 'തുകൊണ്ട്');
  assert.equal(cleanMalayalamUnicode('നിങ്ങൾ്'), 'നിങ്ങൾ');
  assert.equal(cleanMalayalamUnicode('അൻ്പത്തിൊന്നാം'), 'അൻപത്തിന്നാം');

  // Step 2: Grapheme-level fuzzy matching (unambiguous wins; ambiguous ties safely return null)
  const num17 = fuzzyMatchMalayalamNumber('പതിനേഴാമത്');
  assert.ok(num17 && num17.value === 17 && num17.isOrd, `Expected 17th, got ${JSON.stringify(num17)}`);
  const num27 = fuzzyMatchMalayalamNumber('ഇരുപത്തിയേഴാമത്');
  assert.ok(num27 && num27.value === 27 && num27.isOrd, `Expected 27th, got ${JSON.stringify(num27)}`);
  assert.equal(fuzzyMatchMalayalamNumber('അൻപത്തിന്നാം'), null, 'Ambiguous 51 vs 53 tie must return null');
  const bkJames = fuzzyMatchMalayalamBook('യാക്കോമ', 0);
  assert.ok(bkJames && bkJames.bookNum === 59, `Expected James (59), got ${JSON.stringify(bkJames)}`);

  // End-to-end: fuzzy book + chapter + verse works when slot sits next to it
  const ce = new ContextEngine({ bibleStore, parserMode: 'v2', followReading: false });
  ce.language = 'ml';
  const hit = ce.process({
    type: 'final',
    text: 'യാക്കോമ അഞ്ചാം അധ്യായം പതിനേഴാം വാക്യം വായിക്കാം',
    tStart: 10,
    tEnd: 14,
    language: 'ml',
  });
  assert.equal(hit.length, 1);
  assert.equal(hit[0].ref.bookNum, 59);
  assert.equal(hit[0].ref.chapter, 5);
  assert.equal(hit[0].ref.verse, 17);

  // Near-miss Malayalam words WITHOUT a chapter/verse slot must NEVER fire
  const ceNeg = new ContextEngine({ bibleStore, parserMode: 'v2', followReading: false });
  ceNeg.language = 'ml';
  assert.equal(ceNeg.process({ type: 'final', text: 'യാക്കോമ ഇന്നലെ രാവിലെ കടയിൽ പോയി അരി വാങ്ങി', tStart: 20, tEnd: 24, language: 'ml' }).length, 0);
  assert.equal(ceNeg.state.bookNum, null, 'Fuzzy book without slot must not set active book');
  assert.equal(ceNeg.process({ type: 'final', text: 'അൻപത്തിന്നാം തീയതി നൂറു രൂപ കൊടുത്തു', tStart: 30, tEnd: 34, language: 'ml' }).length, 0);
});

test('Part A: local-span englishness guard reduction + verse number N filler', () => {
  // 1. "Turn to John 1:12" surrounded by Malayalam (English cue present) -> reduced penalty (-0.3), clears Auto-Present (>= 0.80)
  const ce1 = new ContextEngine({ bibleStore, parserMode: 'v2', followReading: false });
  ce1.process({ type: 'final', text: 'Avanekai Konda Pata Yeshuane Konda Pata Yeshuane', tStart: 1, tEnd: 5, language: 'en' });
  const r1 = ce1.process({ type: 'final', text: 'Turn to John 1:12. Avanekai Konda Pata Yeshuane.', tStart: 6, tEnd: 9, language: 'en' });
  assert.equal(r1.length, 1);
  assert.equal(r1[0].ref.book, 'John');
  assert.equal(r1[0].ref.chapter, 1);
  assert.equal(r1[0].ref.verse, 12);
  assert.ok(r1[0].confidence >= 0.8, `Expected Auto-Present confidence >= 0.80, got ${r1[0].confidence}`);

  // 2. "John 1 12" surrounded by Malayalam with NO English cue and < 2 non-ref English tokens -> still penalized (< 0.80)
  const ce2 = new ContextEngine({ bibleStore, parserMode: 'v2', followReading: false });
  ce2.process({ type: 'final', text: 'Avanekai Konda Pata Yeshuane Konda Pata Yeshuane', tStart: 1, tEnd: 5, language: 'en' });
  const r2 = ce2.process({ type: 'final', text: 'Avanekai John 1 12 Konda Pata Yeshuane.', tStart: 6, tEnd: 9, language: 'en' });
  assert.ok(r2.length === 0 || r2[0].confidence < 0.8, `Expected penalized (< 0.80) without English context, got ${JSON.stringify(r2)}`);

  // 3. "Matthew chapter 1, verse number 1" -> Matthew 1:1
  const ce3 = new ContextEngine({ bibleStore, parserMode: 'v2', followReading: false });
  const r3 = ce3.process({ type: 'final', text: 'Matthew chapter 1, verse number 1. This is the genealogy.', tStart: 10, tEnd: 14, language: 'en' });
  assert.equal(r3.length, 1);
  assert.equal(r3[0].ref.book, 'Matthew');
  assert.equal(r3[0].ref.chapter, 1);
  assert.equal(r3[0].ref.verse, 1);

  // 4. "Numbers 3:4" unchanged
  const ce4 = new ContextEngine({ bibleStore, parserMode: 'v2', followReading: false });
  const r4 = ce4.process({ type: 'final', text: 'Turn to Numbers 3:4.', tStart: 20, tEnd: 23, language: 'en' });
  assert.equal(r4.length, 1);
  assert.equal(r4[0].ref.book, 'Numbers');
  assert.equal(r4[0].ref.chapter, 3);
  assert.equal(r4[0].ref.verse, 4);
});

test('Part C: ml-service (Option A) shared TokenStream, Auto-Present rules, and strict schemas', () => {
  const { validatePythonEvent, validateUiEvent } = require('../lib/protocolValidator');

  // 1. Mixed-language reference in shared TokenStream: "Romans" (EN) + "എട്ടാം അധ്യായം ഇരുപത്തെട്ടാം വാക്യം" (ML)
  const ce = new ContextEngine({ bibleStore, parserMode: 'v2', followReading: false });
  ce.language = 'ml-service';
  const m1 = ce.process({
    type: 'final',
    text: 'Turn to Romans',
    utteranceLang: 'en',
    altText: 'എട്ടാം അധ്യായം ഇരുപത്തെട്ടാം വാക്യം',
    altLang: 'ml',
    tStart: 10,
    tEnd: 13,
    language: 'ml-service',
  });
  assert.equal(m1.length, 1, `Expected Romans 8:28 from combined EN+ML TokenStream, got ${JSON.stringify(m1)}`);
  assert.equal(m1[0].ref.bookNum, 45);
  assert.equal(m1[0].ref.chapter, 8);
  assert.equal(m1[0].ref.verse, 28);
  // Malayalam Auto-Present is OFF by default until human labels are confirmed
  assert.equal(m1[0].autoPresentAllowed, false);

  // 2. English reference in ml-service mode clears Auto-Present as usual
  const m2 = ce.process({
    type: 'final',
    text: 'Look at John 3:16.',
    utteranceLang: 'en',
    tStart: 20,
    tEnd: 23,
    language: 'ml-service',
  });
  assert.equal(m2.length, 1);
  assert.equal(m2[0].ref.book, 'John');
  assert.equal(m2[0].autoPresentAllowed, true);
  assert.ok(m2[0].confidence >= 0.8);

  // 3. Schema validation accepts ml-service final event with lang/altText/altLang/route & status language='ml-service'
  const pyCheck = validatePythonEvent({
    type: 'final',
    text: 'Turn to Romans',
    rawText: 'turn to romans',
    lang: 'en',
    altText: 'എട്ടാം അധ്യായം',
    altLang: 'ml',
    route: 'both',
    tAudio: 12.4,
    decodeSec: 0.82,
    decodeEnSec: 0.8,
    decodeMlSec: 0.5,
    totalSec: 1.05,
  });
  assert.equal(pyCheck.ok, true, `Python schema rejected ml-service event: ${pyCheck.errors?.join('; ')}`);

  const uiCheck = validateUiEvent({
    type: 'status',
    protocolVersion: '1.0',
    installed: true,
    running: true,
    model: 'Malayalam Service (Zipformer + Parakeet + IndicConformer-ml)',
    language: 'ml-service',
    mlInstalled: true,
  });
  assert.equal(uiCheck.ok, true, `UI schema rejected ml-service status: ${uiCheck.errors?.join('; ')}`);

  // 4. The UI final event carries the Malayalam recognition text (shown as a display-only second line)
  const uiFinal = validateUiEvent({ type: 'final', text: 'Turn to Romans', altText: 'എട്ടാം അധ്യായം', altLang: 'ml', tAudio: 12.4 });
  assert.equal(uiFinal.ok, true, `UI schema rejected final with altText: ${uiFinal.errors?.join('; ')}`);
});

test('fix/restated-chapter: restated chapter, newer complete ref, and invalid chapter never Auto-Present wrong verse', () => {
  const runSeq = (utts) => {
    const ce = new ContextEngine({ bibleStore, parserMode: 'v2', followReading: false });
    let t = 10;
    const out = [];
    for (const u of utts) {
      for (const ev of ce.process({ type: 'final', text: u, tStart: t, tEnd: t + 2 })) {
        out.push(`${ev.ref.book} ${ev.ref.chapter}:${ev.ref.verse}`);
      }
      t += 3;
    }
    return out;
  };

  // 1. "Open to Acts chapter two." | "2 verse 38." -> ONLY Acts 2:38 (never Acts 2:2)
  assert.deepEqual(runSeq(['Open to Acts chapter two.', '2 verse 38.']), ['Acts 2:38']);
  // 2. "Open to Acts chapter 1." | "One verse eight." -> ONLY Acts 1:8 (never Acts 1:1)
  assert.deepEqual(runSeq(['Open to Acts chapter 1.', 'One verse eight.']), ['Acts 1:8']);
  // 3. "Turn to John chapter 3." | "Thirteen verse four." -> ONLY John 13:4 (never John 3:13 or John 3:4)
  assert.deepEqual(runSeq(['Turn to John chapter 3.', 'Thirteen verse four.']), ['John 13:4']);
  // 4. "Turn to Psalm 5." | "Psalm 46 verse 1." -> ONLY Psalms 46:1 (never Psalms 5:1)
  assert.deepEqual(runSeq(['Turn to Psalm 5.', 'Psalm 46 verse 1.']), ['Psalms 46:1']);
  // 5. "Turn to Psalm 23." | "Open to Romans chapter 18." | "8 verse 1." -> ONLY Romans 8:1 (never Psalms 18:8)
  assert.deepEqual(runSeq(['Turn to Psalm 23.', 'Open to Romans chapter 18.', '8 verse 1.']), ['Romans 8:1']);
  // 6. Cross-utterance number does not glue onto next book ("Open to Genesis 1." | "John 3 verse 16." != 1 John)
  assert.deepEqual(runSeq(['Open to Genesis 1.', 'John 3 verse 16.']), ['John 3:16']);
  // 7. A spoken ordinal split across utterances is still a numbered book ("first" | "Corinthians")
  assert.deepEqual(runSeq(['Turn to first', 'Corinthians 13 verse 4.']), ['1 Corinthians 13:4']);
  // 8. "N verse M" where N is not a chapter of the active book never falls back onto the old chapter
  assert.deepEqual(runSeq(['Hebrews 4:1.', 'Chapter 53 verse 5.']), ['Hebrews 4:1']);
  assert.deepEqual(runSeq(['Joel 2:1.', '8 verse 26.']), ['Joel 2:1']);
  // 9. Reading verses in sequence never turns the previous verse number into a restated chapter ("Verse 6." | "Verse 7." != 6:7)
  assert.deepEqual(runSeq(['Romans 8:1.', 'Verse 6.', 'Verse 7.']), ['Romans 8:1', 'Romans 8:6', 'Romans 8:7']);
  assert.deepEqual(runSeq(['Matthew 28:19.', 'John chapter fourteen, verse six.', 'Verse 7.']).slice(0, 2), ['Matthew 28:19', 'John 14:6']);
  assert.deepEqual(runSeq(['Romans 8:1.', 'Chapter 3 verse 9.', 'Verse 9.']).slice(0, 2), ['Romans 8:1', 'Romans 3:9']);
  // ...while a run of bare verses still resolves against the active chapter
  assert.deepEqual(runSeq(['Romans 8:1.', 'Verse 20 verse 21.']), ['Romans 8:1', 'Romans 8:20', 'Romans 8:21']);
});

test('fix/restated-chapter: uncued bare verse off a stale anchor is demoted below Auto-Present confidence', () => {
  // A bare verse right after an uncued full reference to a different book is ambiguous: operator card, never Auto-Present
  const seq = (utts) => {
    const ce = new ContextEngine({ bibleStore, parserMode: 'v2', followReading: false });
    let t = 10;
    const out = [];
    for (const u of utts) {
      for (const ev of ce.process({ type: 'final', text: u, tStart: t, tEnd: t + 2 })) out.push({ ref: `${ev.ref.book} ${ev.ref.chapter}:${ev.ref.verse}`, conf: ev.confidence });
      t += 3;
    }
    return out;
  };
  const amb = seq(['Matthew 28:19.', 'John 14:6.', 'Verse 7.']);
  assert.equal(amb[2].ref, 'Matthew 28:7');
  assert.ok(amb[2].conf < 0.8, JSON.stringify(amb));
  const cued = seq(['Matthew 28:19.', 'Turn to John 14:6.', 'Verse 7.']);
  assert.deepEqual(cued.map((e) => e.ref), ['Matthew 28:19', 'John 14:6', 'John 14:7']);
  assert.ok(cued[2].conf >= 0.8);
  const same = seq(['Romans 8:1.', 'Romans 8:5.', 'Verse 6.']);
  assert.ok(same[2].conf >= 0.8, JSON.stringify(same));

  const run = (gapSec) => {
    const ce = new ContextEngine({ bibleStore, parserMode: 'v2', followReading: false });
    ce.process({ type: 'final', text: 'Turn to Romans chapter 8.', tStart: 10, tEnd: 12 });
    const t = 12 + gapSec;
    return ce.process({ type: 'final', text: 'Verse 28.', tStart: t, tEnd: t + 2 }).map((ev) => ({ ref: `${ev.ref.book} ${ev.ref.chapter}:${ev.ref.verse}`, conf: ev.confidence }));
  };
  const fresh = run(5);
  assert.equal(fresh[0].ref, 'Romans 8:28');
  assert.ok(fresh[0].conf >= 0.8);
  const stale = run(90);
  assert.ok(stale.length === 0 || stale[0].conf < 0.8, JSON.stringify(stale));
});

test('ml-service decode: engine failures are contained and Parakeet is never skipped (python unit tests)', (t) => {
  const fs = require('node:fs');
  const { spawnSync } = require('node:child_process');
  const venvPy = path.join(process.env.LOCALAPPDATA || '', 'VoiceAssistForVerseVIEW', 'venv', 'Scripts', 'python.exe');
  const pyTest = path.join(__dirname, 'test_ml_service_decode.py');
  const py = process.env.VV_PYTHON || (fs.existsSync(venvPy) ? venvPy : null);
  if (!py || !fs.existsSync(pyTest)) {
    t.skip('no Python with the service dependencies, or the Python test is not part of this package (set VV_PYTHON)');
    return;
  }
  const r = spawnSync(py, [pyTest], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
});

test('ml-service: altText uses isolated TokenStream so cross-utterance English refs stay adjacent', () => {
  const ce = new ContextEngine({ bibleStore, parserMode: 'v2', language: 'ml-service', mlAutoPresent: false });
  ce.process({ type: 'final', text: 'Turn to Psalm 105.', altText: 'സങ്കീർത്തനം', altLang: 'ml', tStart: 400, tEnd: 402 });
  ce.process({ type: 'final', text: 'Romans chapter 12.', altText: 'റിമൻ ചാപ്റ്റ ട്വ്വ്', altLang: 'ml', tStart: 406.4, tEnd: 408.0 });
  const evs = ce.process({ type: 'final', text: 'Verse 1.', altText: 'വ മസ', altLang: 'ml', tStart: 408.0, tEnd: 410.8 });
  assert.equal(evs.length, 1);
  assert.equal(`${evs[0].ref.book} ${evs[0].ref.chapter}:${evs[0].ref.verse}`, 'Romans 12:1');
});

test('ml-service: second Malayalam engine (altText2) is parsed in its own stream and finds refs the first engine garbled', () => {
  const ce = new ContextEngine({ bibleStore, parserMode: 'v2', language: 'ml-service', mlAutoPresent: false });
  ce.process({ type: 'final', text: 'x', altText: 'സ ഗീ ത്ത', altLang: 'ml', altText2: 'സങ്കീർത്തനം ഇരുപത്തിയേഴ്', altLang2: 'ml', tStart: 10, tEnd: 10 });
  const evs = ce.process({ type: 'final', text: 'x', altText: 'വാ ക്യം', altLang: 'ml', altText2: 'എട്ടാം വാക്യം', altLang2: 'ml', tStart: 14, tEnd: 14 });
  assert.equal(evs.length, 1);
  assert.equal(`${evs[0].ref.book} ${evs[0].ref.chapter}:${evs[0].ref.verse}`, 'Psalms 27:8');
  assert.equal(evs[0].autoPresentAllowed, false);
  const pyCheck = require('../lib/protocolValidator').validatePythonEvent({ type: 'final', text: 'x', altText: 'a', altLang: 'ml', altText2: 'b', altLang2: 'ml', tAudio: 1, decodeSvSec: 0.2 });
  assert.equal(pyCheck.ok, true, `Python schema rejected altText2: ${pyCheck.errors?.join('; ')}`);
});

test('ml-service: dropped final vowel on number words and "book ch v1 v2" with bare numbers (Luke 1:2,3)', () => {
  const run = (alt) => {
    const ce = new ContextEngine({ bibleStore, parserMode: 'v2', language: 'ml-service', mlAutoPresent: false });
    return ce.process({ type: 'final', text: 'x', altText: alt, altLang: 'ml', language: 'ml-service', tStart: 5, tEnd: 5 })
      .map((e) => `${e.ref.book} ${e.ref.chapter}:${e.ref.verse}`);
  };
  assert.deepEqual(run('ലൂക്കോസ് ഒന്ന് രണ്ട'), ['Luke 1:2']);
  assert.deepEqual(run('ലൂക്കോസ് ഒന്ന് രണ്ട മൂന്ന'), ['Luke 1:2', 'Luke 1:3']);
  assert.deepEqual(run('ലൂക്കോസ് ഒന്ന് രണ്ട് മൂന്ന്'), ['Luke 1:2', 'Luke 1:3']);
  assert.deepEqual(run('ലൂക്കോസ് ഒന്ന് മൂന്ന് രണ്ട്'), ['Luke 1:3']);
});

test('ml-service: chapter then bare verses, "ലൂക്ക്" spelling, and no chapter borrowed from the previous reference', () => {
  const run = (...utts) => {
    const ce = new ContextEngine({ bibleStore, parserMode: 'v2', language: 'ml-service', mlAutoPresent: false });
    let t = 5;
    let last = [];
    for (const u of utts) {
      last = ce.process({ type: 'final', text: 'x', altText: u, altLang: 'ml', language: 'ml-service', tStart: t, tEnd: t })
        .map((e) => `${e.ref.book} ${e.ref.chapter}:${e.ref.verse}${e.ref.verseEnd ? '-' + e.ref.verseEnd : ''}`);
      t += 3;
    }
    return last;
  };
  // "<ordinal> അധ്യായം" followed by bare numbers is chapter + verses (also with the common "അധായം" misspelling)
  assert.deepEqual(run('ലൂക്കോസിന്റെ പുസ്തകം', 'ഒന്നാം അധ്യായം രണ്ട മൂന്ന്'), ['Luke 1:2', 'Luke 1:3']);
  assert.deepEqual(run('ലൂക്കോസിന്റെ പുസ്തകം', 'ഒന്നാം അധായം രണ്ട മൂന്ന്'), ['Luke 1:2', 'Luke 1:3']);
  assert.deepEqual(run('ഇന്ന് നമ്മൾ വായിക്കാൻ പോകുന്നത് ലൂക്കിൻറെ ലൂക്ക്', 'ഒന്നാം അധ്യായം രണ്ടും മൂന്നും വാക്യങ്ങൾ'), ['Luke 1:2-3']);
  // The "4" ending the Luke reference must not become Matthew's chapter
  assert.deepEqual(
    run('ലൂക്കോസ് അഞ്ചിന്റെ മൂന്നും നാലും', 'മത്തായി ഒന്നാം അധ്യായം', 'രണ്ടും മൂന്നും വാക്യങ്ങൾ'),
    ['Matthew 1:2-3']
  );
});

test('ml-service: next/previous verse words, colloquial -ഏ pairs, consecutive bare verses and book-name suffixes', () => {
  const run = (...utts) => {
    const ce = new ContextEngine({ bibleStore, parserMode: 'v2', language: 'ml-service', mlAutoPresent: false });
    let t = 5;
    let last = [];
    for (const u of utts) {
      last = ce.process({ type: 'final', text: 'x', altText: u, altLang: 'ml', language: 'ml-service', tStart: t, tEnd: t })
        .map((e) => `${e.ref.book} ${e.ref.chapter}:${e.ref.verse}${e.ref.verseEnd ? '-' + e.ref.verseEnd : ''}`);
      t += 3;
    }
    return last;
  };
  assert.deepEqual(run('മത്തായി ഒന്നാം അധ്യായം രണ്ടാം വാക്യം', 'അടുത്ത വചനം'), ['Matthew 1:3']);
  assert.deepEqual(run('മത്തായി ഒന്നാം അധ്യായം അഞ്ചാം വാക്യം', 'തൊട്ടുമുമ്പുള്ള വചനം'), ['Matthew 1:4']);
  assert.deepEqual(run('മത്തായി ഒന്നാം അധ്യായം രണ്ടാം വാക്യം', 'അടുത്ത വചനം അഞ്ച്'), ['Matthew 1:5']); // an explicit number wins
  assert.deepEqual(run('ലൂക്കോസ് ഒന്നാം അധ്യായം', 'രണ്ടേ മൂന്നേ വാക്യങ്ങളിൽ'), ['Luke 1:2-3']);
  assert.deepEqual(run('മത്തായി ഒന്നാം അധ്യായം അതിന്റെ രണ്ട് മൂന്ന് വാക്യങ്ങൾ'), ['Matthew 1:2-3']);
  assert.deepEqual(run('യോനായുടെ പുസ്തകം ഒന്നാം അധ്യായം ഒന്നാം വാക്യം'), ['Jonah 1:1']);
  assert.deepEqual(run('നഹൂമിൽ ഒന്നാം അധ്യായം ഒന്നാം വാക്യം'), ['Nahum 1:1']);
});

test('ml-service: "next verse" follows the latest shown reference, "നാലും ആറ" pairs, run-together "ആറുവരെ", English-style Ezekiel', () => {
  const run = (...utts) => {
    const ce = new ContextEngine({ bibleStore, parserMode: 'v2', language: 'ml-service', mlAutoPresent: false });
    let t = 5;
    let last = [];
    for (const u of utts) {
      last = ce.process({ type: 'final', text: 'x', altText: u, altLang: 'ml', language: 'ml-service', tStart: t, tEnd: t })
        .map((e) => `${e.ref.book} ${e.ref.chapter}:${e.ref.verse}${e.ref.verseEnd ? '-' + e.ref.verseEnd : ''}`);
      t += 5;
    }
    return last;
  };
  // Luke is only provisional (anchor stays Matthew), but "next verse" continues the Luke reference just shown
  assert.deepEqual(
    run('മത്തായി ഒന്നാം അധ്യായം രണ്ടും മൂന്നും വാക്യങ്ങൾ', 'ലൂക്കോസ് രണ്ടിന്റെ ഒന്നും രണ്ടും', 'അടുത്ത വാക്യം'),
    ['Luke 2:3']
  );
  assert.deepEqual(run('സങ്കീർത്തന ഇരുപത്തഞ്ചിൻ്റെ നാലും ആറ'), ['Psalms 25:4', 'Psalms 25:6']);
  assert.deepEqual(run('സങ്കീർത്തനം ഇരുപത്തഞ്ചിന്റെ നാല് തൊട്ട് ആറുവരെ'), ['Psalms 25:4-6']);
  assert.deepEqual(run('സങ്കീർത്തനം ഇരുപത്തഞ്ചിന്റെ നാല് തോട്ട് ആറ് വരെ'), ['Psalms 25:4-6']);
  assert.deepEqual(run('എസെക്കിയേൽ ഒന്നിന്റെ രണ്ടും മൂന്നും'), ['Ezekiel 1:2-3']);
});

test('ml-service: noun-suffixed book names, "X-ന് എഴുതിയ ലേഖനം", reversed verse-then-chapter order', () => {
  const run = (u) => {
    const ce = new ContextEngine({ bibleStore, parserMode: 'v2', language: 'ml-service', mlAutoPresent: false });
    return ce.process({ type: 'final', text: 'x', altText: u, altLang: 'ml', language: 'ml-service', tStart: 5, tEnd: 5 })
      .map((e) => `${e.ref.book} ${e.ref.chapter}:${e.ref.verse}${e.ref.verseEnd ? '-' + e.ref.verseEnd : ''}`);
  };
  assert.deepEqual(run('യെശയ്യാ പ്രവചനം രണ്ടിന്റെ മൂന്ന്'), ['Isaiah 2:3']);
  assert.deepEqual(run('എബ്രായ ലേഖനം രണ്ടിന്റെ രണ്ട്'), ['Hebrews 2:2']);
  assert.deepEqual(run('എസ്ഥേറിന്റെ പുസ്തകം രണ്ടിന്റെ രണ്ട്'), ['Esther 2:2']);
  assert.deepEqual(run('തിമൊഥെയൊസിന് എഴുതിയ ഒന്നാം ലേഖനം രണ്ടാം അധ്യായം രണ്ടാമത്തെ വാക്യം'), ['1 Timothy 2:2']);
  assert.deepEqual(run('ഫിലേമോന് എഴുതിയ ലേഖനം അതിന്റെ രണ്ട് വാക്യം'), ['Philemon 1:2']);
  assert.deepEqual(run('Luke രണ്ടും മൂന്നും വാക്യങ്ങൾ from അഞ്ചാം അധ്യായം'), ['Luke 5:2-3']);
  assert.deepEqual(run('ലൂക്കോസിന്റെ പുസ്തകം ഒന്നും രണ്ടും വാക്യങ്ങൾ from ഒന്നാം അധ്യായത്തിൽ നിന്ന്'), ['Luke 1:1-2']);
  // without a bridge word the two statements are not fused
  assert.deepEqual(run('ലൂക്കോസ് രണ്ടും മൂന്നും വാക്യങ്ങൾ അഞ്ചാം അധ്യായം'), []);
});

test('ml-service: a new book + chapter followed by a bare verse in the next utterance means the new chapter', () => {
  const run = (...utts) => {
    const ce = new ContextEngine({ bibleStore, parserMode: 'v2', language: 'ml-service', mlAutoPresent: false });
    let t = 5;
    let last = [];
    for (const u of utts) {
      last = ce.process({ type: 'final', text: 'x', altText: u, altLang: 'ml', language: 'ml-service', tStart: t, tEnd: t })
        .map((e) => `${e.ref.book} ${e.ref.chapter}:${e.ref.verse}`);
      t += 5;
    }
    return last;
  };
  assert.deepEqual(run('സങ്കീർത്തനം ഇരുപത്തിമൂന്നിന്റെ ഒന്ന്', 'യോഹന്നാൻ മൂന്നാം അധ്യായം', 'പതിനാറാം വാക്യം'), ['John 3:16']);
  assert.deepEqual(run('സങ്കീർത്തനം ഇരുപത്തിമൂന്നിന്റെ ഒന്ന്', 'റോമ എട്ടാം അധ്യായം', 'ഇരുപത്തെട്ടാം വാക്യം'), ['Romans 8:28']);
  // a verse said in the same utterance that named the chapter is not re-read, and it never leaks across a long gap
  assert.deepEqual(run('സങ്കീർത്തനം ഇരുപത്തിമൂന്നിന്റെ ഒന്ന്', 'യോഹന്നാൻ മൂന്നാം അധ്യായം', 'ശബ്ദം ശബ്ദം', 'ശബ്ദം ശബ്ദം', 'ശബ്ദം ശബ്ദം', 'പതിനാറാം വാക്യം'), []);
});

test('ml-service: overlap-tail duplicate bare verse after a full explicit ref is suppressed', () => {
  const ce = new ContextEngine({ bibleStore, parserMode: 'v2', language: 'ml-service', mlAutoPresent: false });
  ce.process({ type: 'final', text: 'Turn to Ephesians chapter 2 verse 8.', tStart: 280, tEnd: 282 });
  const e1 = ce.process({ type: 'final', text: 'Proverbs 3 verse 5.', tStart: 290, tEnd: 293.2 });
  assert.equal(e1.length, 1);
  assert.equal(`${e1[0].ref.book} ${e1[0].ref.chapter}:${e1[0].ref.verse}`, 'Proverbs 3:5');
  // 0.4s carry overlap re-decodes "Verse 5." right after Proverbs 3:5 -> must NOT emit Ephesians 2:5
  const e2 = ce.process({ type: 'final', text: 'Verse 5.', tStart: 293.2, tEnd: 297.0 });
  assert.equal(e2.length, 0);
});

test('ml-service: Malayalam speech is displayed as Manglish (display only), clear English stays English', () => {
  const { toManglish } = require('../lib/manglish');
  assert.equal(toManglish('മത്തായി ഒന്നാം അധ്യായം മൂന്നാം വാക്യം'), 'maththaayi onnaam adhyaayam moonnaam vaakyam');
  assert.equal(toManglish('കർത്താവ്'), 'karththaavu');
  assert.equal(toManglish('Turn to Romans എട്ടാം 28'), 'Turn to Romans ettaam 28');
  assert.equal(toManglish(''), '');

  const StreamAsrManager = require('../lib/streamAsrManager');
  const { validateUiEvent } = require('../lib/protocolValidator');
  const m = new StreamAsrManager(bibleStore);
  const finals = [];
  m.on('event', (e) => { if (e.type === 'final') finals.push(e); });
  m.running = true;
  m.processText('BLACK BOY GO IN A DIA', 'final', 10, 0.5, 'mic', { altText: 'മത്തായി ഒന്നാം അധ്യായം മൂന്നാം വാക്യം', altLang: 'ml' });
  m.processText('Turn to John 3:16', 'final', 20, 0.5, 'mic', {});
  assert.equal(finals[0].text, 'BLACK BOY GO IN A DIA'); // parser input is untouched
  assert.equal(finals[0].displayText, 'maththaayi onnaam adhyaayam moonnaam vaakyam');
  assert.equal(finals[1].displayText, undefined); // clear English is shown as is
  for (const f of finals) assert.equal(validateUiEvent(f).ok, true, JSON.stringify(validateUiEvent(f).errors));
});

test('diagnostics: per-engine Malayalam text is sent to the page only in development builds with Diagnose switched on', () => {
  const StreamAsrManager = require('../lib/streamAsrManager');
  const { validateUiEvent } = require('../lib/protocolValidator');
  const run = (release, enable) => {
    const prev = process.env.VV_RELEASE;
    const prevDiag = process.env.VV_DIAGNOSTICS;
    if (release) process.env.VV_RELEASE = '1'; else delete process.env.VV_RELEASE;
    delete process.env.VV_DIAGNOSTICS;
    try {
      const m = new StreamAsrManager(bibleStore);
      m.running = true;
      if (enable) m.setDiagnostics(true);
      const finals = [];
      m.on('event', (e) => { if (e.type === 'final') finals.push(e); });
      m.processText('x', 'final', 10, 0.5, 'mic', { altText: 'മത്തായി ഒന്നാം അധ്യായം', altLang: 'ml', altText2: 'മത്തായി ഒന്നാം അധ്യായം', altLang2: 'ml' });
      assert.equal(validateUiEvent(finals[0]).ok, true, JSON.stringify(validateUiEvent(finals[0]).errors));
      assert.equal(validateUiEvent({ type: 'status', ...m.getStatus() }).ok, true);
      return { ev: finals[0], status: m.getStatus() };
    } finally {
      if (prev === undefined) delete process.env.VV_RELEASE; else process.env.VV_RELEASE = prev;
      if (prevDiag !== undefined) process.env.VV_DIAGNOSTICS = prevDiag;
    }
  };
  const off = run(false, false);
  assert.equal(off.status.diagnosticsAvailable, true);
  assert.equal(off.ev.altText, undefined); // Diagnose is off by default
  assert.equal(off.ev.altRoman2, undefined);
  assert.equal(off.ev.displayText, 'maththaayi onnaam adhyaayam'); // the normal transcript is unaffected
  const on = run(false, true);
  assert.ok(on.ev.altText && on.ev.altRoman && on.ev.altRoman2);
  const rel = run(true, true); // a release build ignores the switch
  assert.equal(rel.status.diagnosticsAvailable, false);
  assert.equal(rel.status.diagnostics, false);
  assert.equal(rel.ev.altText, undefined);
  assert.equal(rel.ev.displayText, 'maththaayi onnaam adhyaayam');
});

test('Malayalam recording regression: sound-alike book spelling, "thottu ... vare", "and" verse lists, "athinte" verses, possessive teens', () => {
  const run = (texts) => {
    const ce = new ContextEngine({ bibleStore, parserMode: 'v2' });
    ce.language = 'ml-service';
    const out = [];
    let t = 10;
    for (const x of [].concat(texts)) {
      for (const ev of ce.process({ type: 'final', text: 'x', altText: x, altLang: 'ml', tStart: t, tEnd: t, language: 'ml-service' })) {
        out.push(`${ev.ref.bookNum}:${ev.ref.chapter}:${ev.ref.verse}${ev.ref.verseEnd ? '-' + ev.ref.verseEnd : ''}`);
      }
      t += 30;
    }
    return out;
  };
  // Speech-recogniser spelling of "സങ്കീർത്തനം" (anusvara + voiced stop) still resolves to Psalms
  assert.deepEqual(run('സംങ്കീർദനം ഇരുപത്തിമൂന്നിൻ്റെ ഒന്നാം വാക്യത്തിൽ'), ['19:23:1']);
  // "ordinal chapter + book-ന്റെ + verses" and "and" lists
  assert.deepEqual(run('പത്തൊൻപതാം സങ്കീർത്തനത്തിന്റെ നാലും അഞ്ചും'), ['19:19:4-5']);
  // "തൊട്ട് ... വരെ" is "from ... to"; "അതിന്റെ" points at the verse of the chapter just named
  assert.deepEqual(run('ഒന്ന് രാജാക്കന്മാർ രണ്ടാം അധ്യായം അതിന്റെ മൂന്ന് തൊട്ട് നാല് വരെ'), ['11:2:3-4']);
  assert.deepEqual(run('സങ്കീർത്തനം നൂറ്റി പത്തൊൻപതാം അധ്യായം അതിന്റെ ഒന്നും അഞ്ചും'), ['19:119:1', '19:119:5']);
  // possessive of a teen ("പത്തൊൻപതിന്റെ" = 19's) as a chapter
  assert.deepEqual(run('സങ്കീർത്തനം നൂറ്റി പത്തൊൻപതിന്റെ നൂറ്റി ഇരുപത്തിനാല് തൊട്ട് നൂറ്റി ഇരുപത്തിയഞ്ച് വരെ'), ['19:119:124-125']);
  // Invalid verse (Psalm 25 has 22 verses), a lone "ഒന്നും" ("nothing"), and a list of book names never produce a card
  assert.deepEqual(run('സങ്കീർത്തനം ഇരുപത്തിയഞ്ചിന്റെ ഇരുപത്തിമൂന്ന്'), []);
  assert.deepEqual(run('അവിടെ ഒന്നും ഇല്ല'), []);
  assert.deepEqual(run('ഉല്പത്തി പുറപ്പാട് ലേവ്യ സംഖ്യ ആവർത്തനം യോശുവ ന്യായാധിപന്മാർ'), []);
});

test('Malayalam: run-together "വാക്യമൊന്ന്" is verse one; long/short vowel spellings of a book name still match', () => {
  const ce = new ContextEngine({ bibleStore, parserMode: 'v2' });
  ce.language = 'ml-service';
  ce.setState({ bookNum: 19, chapter: 27, verse: null }); // Psalm 27 was named earlier in the sermon
  const r = ce.process({ type: 'final', text: 'x', altText: 'ഓരോന്നായി വിചിന്തനം ചെയ്യാം വാക്യമൊന്ന്', altLang: 'ml', tStart: 5, tEnd: 5, language: 'ml-service' });
  assert.deepEqual(r.map((e) => `${e.ref.bookNum}:${e.ref.chapter}:${e.ref.verse}`), ['19:27:1']);
  const ce2 = new ContextEngine({ bibleStore, parserMode: 'v2' });
  ce2.language = 'ml-service';
  const r2 = ce2.process({ type: 'final', text: 'x', altText: 'ലുക്കൂസ് ഒന്നാം അധ്യായം ഒന്നാം വാക്യം', altLang: 'ml', tStart: 5, tEnd: 5, language: 'ml-service' });
  assert.deepEqual(r2.map((e) => `${e.ref.bookNum}:${e.ref.chapter}:${e.ref.verse}`), ['42:1:1']);
});

test('Malayalam: spoken Samuel (shaumeel/shameel), short-vowel Ezra split, and Job (yoobu) variants', () => {
  const run = (utts) => {
    const ce = new ContextEngine({ bibleStore, parserMode: 'v2', language: 'ml-service' });
    const out = [];
    let t = 10;
    for (const u of [].concat(utts)) {
      for (const ev of ce.process({ type: 'final', text: 'x', altText: u, altLang: 'ml', tStart: t, tEnd: t + 1.5, language: 'ml-service' })) {
        out.push(`${ev.ref.bookNum}:${ev.ref.chapter}:${ev.ref.verse}`);
      }
      t += 1.8;
    }
    return out;
  };
  assert.deepEqual(run('ഒന്ന് ഷൗമേൽ ഒന്നിന്റെ ഒന്ന്'), ['9:1:1']);
  assert.deepEqual(run(['ലൂക്കോസ് രണ്ടിന്റെ മൂന്ന്', 'രണ്ട് ഷൗമേൽ ഒന്നിന്റെ രണ്ട്']), ['42:2:3', '10:1:2']);
  assert.deepEqual(run(['എസ്ര രണ്ടിന്റെ', 'ഒന്ന്']), ['15:2:1']);
  assert.deepEqual(run('യോബ് ഒന്നിന്റെ ആറ്'), ['18:1:6']);
});

test('Malayalam: spoken book-name variants from book-order eval (Leviya, Iramyavu, Daniel, Nahum, Saphanya, Sagariyavu, Philippi, Kolossa)', () => {
  const run = (bookWord) => {
    const ce = new ContextEngine({ bibleStore, parserMode: 'v2', language: 'ml' });
    return ce.process({ type: 'final', text: `${bookWord} ഒന്നിന്റെ ഒന്ന്`, language: 'ml', tStart: 5, tEnd: 6 }).map((e) => e.ref.bookNum);
  };
  assert.deepEqual(run('ലേവിയ'), [3]);
  assert.deepEqual(run('ഒന്ന് ദിനവർത്താന്തം'), [13]);
  assert.deepEqual(run('ഇരമ്യാവ്'), [24]);
  assert.deepEqual(run('ഡാനിയൽ'), [27]);
  assert.deepEqual(run('നഹും'), [34]);
  assert.deepEqual(run('സഫന്യ'), [36]);
  assert.deepEqual(run('സഗരിയാവ്'), [38]);
  assert.deepEqual(run('ഫിൽപ്പി'), [50]);
  assert.deepEqual(run('കൊളോസ'), [51]);
});

test('ml-service: quotes are matched on the Malayalam engine text, never on English text for Malayalam speech', () => {
  const ce = new ContextEngine({ bibleStore, parserMode: 'v2', followReading: false, quoteMatcher: true });
  ce.language = 'ml-service';
  const calls = [];
  ce._quoteMatcher = { match: (text, opts) => { calls.push({ text, language: opts.language }); return null; } };
  ce.process({ type: 'final', text: 'WHY TINY GET INTO THUNDER', utteranceLang: 'en', altText: 'നമ്മുടെ വിശുദ്ധകാരം ഉയർത്തി', altLang: 'ml', tStart: 1, tEnd: 4 });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].language, 'ml');
  assert.match(calls[0].text, /നമ്മുടെ/);
  // English speech (no Malayalam engine text) is still matched as English
  ce.process({ type: 'final', text: 'for God so loved the world', utteranceLang: 'en', tStart: 10, tEnd: 13 });
  assert.equal(calls[calls.length - 1].text, 'for God so loved the world');
});

test('Malayalam: run-together ordinal + chapter ("അഞ്ചാമധായം") and a garbled Thessalonians', () => {
  const run = (alt) => {
    const ce = new ContextEngine({ bibleStore, parserMode: 'v2', followReading: false });
    ce.language = 'ml-service';
    const evs = ce.process({ type: 'final', text: 'WHAT DIM ARDA', utteranceLang: 'en', altText: alt, altLang: 'ml', tStart: 10, tEnd: 13 });
    return evs.map((ev) => `${ev.ref.book} ${ev.ref.chapter}:${ev.ref.verse}`);
  };
  assert.deepEqual(run('ഒന്ന് തെസ്സലൊനീക്യർ അഞ്ചാമധായം ഇരുപത്തിമൂന്നാം വാക്യം'), ['1 Thessalonians 5:23']);
  assert.deepEqual(run('ഒന്ന് ദസോണിക്കിക ലേഖനം അഞ്ചാമധായം ഇരുപത്തി മൂന്നാം വാക്യം'), ['1 Thessalonians 5:23']);
  assert.deepEqual(run('യോഹന്നാൻ മൂന്നാമധ്യായം പതിനാറാം വാക്യം'), ['John 3:16']);
});

test('ml-service constructor language option, per-language quote buffer isolation, and split 1 Thess 5:23', () => {
  const ce = new ContextEngine({ bibleStore, parserMode: 'v2', language: 'ml-service', followReading: false, quoteMatcher: true });
  assert.equal(ce.language, 'ml-service');

  const seen = [];
  const origMatch = ce._quoteMatcher ? ce._quoteMatcher.match.bind(ce._quoteMatcher) : null;
  ce._quoteMatcher = {
    match: (text, opts) => {
      seen.push({ text, language: opts.language });
      return origMatch ? origMatch(text, opts) : null;
    },
  };

  // Utterance 1: Parakeet English gibberish + Malayalam altText -> only Malayalam goes to 'ml' buffer
  const evs1 = ce.process({
    type: 'final',
    text: 'WHY TINY GET INTO THUNDER TO BE SUITING AT HIM WITH GILD TEA',
    utteranceLang: 'en',
    altText: 'വാഴ്ച അനുഗ്രഹിച്ചു തന്നതിനാൽ നമ്മുടെ വിശുദ്ധകരം ഉയർത്തി നമുക്ക് ദൈവത്തിനു സ്തോത്രം ചെയ്യാം',
    altLang: 'ml',
    tStart: 1,
    tEnd: 4,
  });
  assert.equal(evs1.some((e) => e.source === 'quote'), false);
  assert.equal(seen[0].language, 'ml');
  assert.doesNotMatch(seen[0].text, /THUNDER/);

  // Utterance 2: English route-en utterance right after must NOT include prior Malayalam text
  ce.process({ type: 'final', text: 'some short english phrase here', utteranceLang: 'en', tStart: 5, tEnd: 7 });
  assert.notEqual(seen[1].language, 'ml');
  assert.doesNotMatch(seen[1].text, /സ്തോത്രം/);

  // Utterance 3: Genuine Malayalam quote in altText matches 1 Thessalonians 5:24 when municode.db is present
  if (origMatch && bibleStore.getVerse(52, 5, 24)?.ml) {
    const evs3 = ce.process({
      type: 'final',
      text: 'WHAT DID HE SAY ABOUT FAITHFUL ONE',
      utteranceLang: 'en',
      altText: 'നിങ്ങളെ വിളിക്കുന്നവൻ വിശ്വസ്തനാകുന്നു അവൻ അതു നിവർത്തിക്കും',
      altLang: 'ml',
      tStart: 15,
      tEnd: 19,
    });
    assert.ok(evs3.some((e) => e.source === 'quote' && e.ref.bookNum === 52 && e.ref.chapter === 5 && e.ref.verse === 24));
  }

  // Split 1 Thessalonians 5:23 across two Malayalam utterances
  const ce2 = new ContextEngine({ bibleStore, parserMode: 'v2', language: 'ml-service', followReading: false });
  const r1 = ce2.process({ type: 'final', text: 'x', altText: 'ഒന്ന് ദസോണിക്കിക ലേഖനം', altLang: 'ml', tStart: 20, tEnd: 22 });
  const r2 = ce2.process({ type: 'final', text: 'y', altText: 'അഞ്ചാമധായം ഇരുപത്തി മൂന്ന്', altLang: 'ml', tStart: 22.5, tEnd: 25 });
  assert.deepEqual([...r1, ...r2].map((ev) => `${ev.ref.book} ${ev.ref.chapter}:${ev.ref.verse}`), ['1 Thessalonians 5:23']);
});

test('Malayalam: English book names in Malayalam script, madhyaya/muthalaa, praavashyam unit guard, and dual-engine quote fallback', () => {
  const runMl = (utts) => {
    const ce = new ContextEngine({ bibleStore, parserMode: 'v2', language: 'ml', followReading: false });
    let t = 10;
    const out = [];
    for (const u of [].concat(utts)) {
      for (const ev of ce.process({ type: 'final', text: u, language: 'ml', tStart: t, tEnd: t + 2 })) {
        out.push(`${ev.ref.book} ${ev.ref.chapter}:${ev.ref.verse}${ev.ref.verseEnd ? '-' + ev.ref.verseEnd : ''}`);
      }
      t += 3;
    }
    return out;
  };

  // English book names & ordinals in Malayalam script + "ടു" numeric range
  assert.deepEqual(runMl('ഡ്യൂട്രോണമി 32 വേഴ്സ് 48 ടു 52'), ['Deuteronomy 32:48-52']);
  assert.deepEqual(runMl('ഫസ്റ്റ് കൊരിന്ത്യൻസ് 7 വേഴ്സ് 5'), ['1 Corinthians 7:5']);

  // Garbled "മധ്യയ" chapter word + colloquial "മുതലാ"
  assert.deepEqual(runMl('മത്തായി സുവിശേഷം പതിനൊന്നാം മധ്യയ ഏഴ് മുതലാ പതിനൊന്നാം വാക്യം'), ['Matthew 11:7-11']);

  // Malayalam unit-word guard: "മൂന്ന് പ്രാവശ്യമാണ്" ("three times") after chapter must NOT emit Revelation 2:3
  assert.deepEqual(runMl(['വെളിപ്പാട് രണ്ടാം അധ്യായത്തിൽ', 'മൂന്ന് പ്രാവശ്യമാണ് കർത്താവ് പറയുന്നത്']), []);

  // Dual-engine quoteMatcher fallback: altText garbled, altText2 clean -> still catches quote
  const ceQ = new ContextEngine({ bibleStore, parserMode: 'v2', language: 'ml-service', followReading: false, quoteMatcher: true });
  const calls = [];
  ceQ._quoteMatcher = {
    match: (text, opts) => {
      calls.push({ text, language: opts.language });
      if (text.includes('വിശ്വസ്തനാകുന്നു')) {
        return { bookNum: 52, book: '1 Thessalonians', chapter: 5, verse: 24, confidence: 0.72, scope: 'whole_bible', previewOnly: true, autoPresentAllowed: false };
      }
      return null;
    },
  };
  const qEvs = ceQ.process({
    type: 'final',
    text: 'SOME GARBLED ENGLISH TEXT',
    utteranceLang: 'en',
    altText: 'നീണ്ട ഗാർബിൾഡ് മലയാളം വാചകം ഇവിടെയുണ്ട് പക്ഷേ വാക്യമില്ല',
    altLang: 'ml',
    altText2: 'നിങ്ങളെ വിളിക്കുന്നവൻ വിശ്വസ്തനാകുന്നു',
    altLang2: 'ml',
    tStart: 5,
    tEnd: 8,
  });
  assert.equal(calls.length, 2);
  assert.equal(qEvs.length, 1);
  assert.equal(qEvs[0].ref.book, '1 Thessalonians');
  assert.equal(qEvs[0].ref.chapter, 5);
  assert.equal(qEvs[0].ref.verse, 24);
});

test('ml-service: Parakeet gibberish BOOK_MENTION does not hijack anchor, and decayed anchor yields to new explicit ref', () => {
  const ce = new ContextEngine({ bibleStore, parserMode: 'v2', language: 'ml-service', followReading: false });
  // Parakeet hallucinates "TURNED TO THE ROMAN" / "THEY JOB" while IndicConformer hears Malayalam
  ce.process({
    type: 'final',
    text: 'ELENDOR CARS NO TURNED TO THE ROMAN AND PASSAGE IN THE ALARM',
    altText: 'ഏതാണ്ട് കാൽ നൂറ്റാണ്ട് തുടർമാനം പാസ്റ്റർ ആയിരുന്ന ആളാണ്',
    altLang: 'ml',
    tStart: 70,
    tEnd: 76,
    language: 'ml-service',
  });
  assert.equal(ce.getState().book, null);

  // Even 4 minutes later, a bare chapter mention must NOT attach to hallucinated Romans
  ce.process({
    type: 'final',
    text: 'OR NAM OF THE IATIL',
    altText: 'ഒന്നാം അധ്യായത്തിൽ യേശുവിനെ കണ്ടു',
    altLang: 'ml',
    tStart: 320,
    tEnd: 325,
    language: 'ml-service',
  });
  assert.equal(ce.getState().book, null);

  // Decayed anchor (>8 min old) yields cleanly to a new uncued explicit book+ch+vs ref
  const ce2 = new ContextEngine({ bibleStore, parserMode: 'v2', language: 'ml-service', followReading: false });
  ce2.process({ type: 'final', text: 'Turn to Romans chapter 1 verse 16', tStart: 10, tEnd: 13, language: 'ml-service' });
  assert.equal(ce2.getState().book, 'Romans');
  ce2.process({
    type: 'final',
    text: 'Genesis 14 verse 19',
    altText: 'ഉല്പത്തി പതിനാലാം അധ്യായം പത്തൊൻപതാം വാക്യം',
    altLang: 'ml',
    tStart: 600,
    tEnd: 604,
    language: 'ml-service',
  });
  assert.equal(ce2.getState().book, 'Genesis');
  assert.equal(ce2.getState().chapter, 14);
});


test('Bundle A: bhaagam/part guard, yohannaan/velipaadu lookahead, author decoys, downward & relative cues', () => {
  const ce = new ContextEngine({ bibleStore, parserMode: 'v2', language: 'ml-service' });

  // 1. John 3:16 followed by "രണ്ടാം ഭാഗം" / "second part" must NOT emit verse 2 or chapter 2
  const j316 = ce.process({ type: 'final', text: 'John 3:16', tStart: 1, tEnd: 3 });
  assert.equal(j316[0].ref.book, 'John');
  assert.equal(j316[0].ref.verse, 16);
  const part2 = ce.process({ type: 'final', text: '...', altText: 'രണ്ടാം ഭാഗം നോക്കാം', altLang: 'ml', tStart: 4, tEnd: 6 });
  assert.equal(part2.length, 0);
  const part2En = ce.process({ type: 'final', text: 'second part', tStart: 7, tEnd: 8 });
  assert.equal(part2En.length, 0);

  // 2. "യോഹന്നാൻ എഴുതിയ വെളിപ്പാട് പുസ്തകം ഒന്നാം അധ്യായം" -> Revelation 1 (not Gospel of John)
  const rev = ce.process({
    type: 'final',
    text: '...',
    altText: 'യോഹന്നാൻ എഴുതിയ വെളിപ്പാട് പുസ്തകം ഒന്നാം അധ്യായം മൂന്നാം വാക്യം',
    altLang: 'ml',
    tStart: 10,
    tEnd: 14,
  });
  assert.equal(rev.length, 1);
  assert.equal(rev[0].ref.book, 'Revelation');
  assert.equal(rev[0].ref.chapter, 1);
  assert.equal(rev[0].ref.verse, 3);

  // 3. Author decoy ("പൗലോസ് പറയുന്നു") must NOT trigger any book
  const decoy = ce.process({ type: 'final', text: '...', altText: 'പൗലോസ് പറയുന്നു മൂന്ന് വർഷം മുമ്പ്', altLang: 'ml', tStart: 16, tEnd: 19 });
  assert.equal(decoy.length, 0);

  // 4. Open-ended downward reading ("അഞ്ച് മുതൽ താഴോട്ട്") and "തൊട്ടു താഴെ" (next verse)
  const down = ce.process({ type: 'final', text: '...', altText: 'അഞ്ച് മുതൽ താഴോട്ട് വായിക്കാം', altLang: 'ml', tStart: 21, tEnd: 23 });
  assert.equal(down.length, 1);
  assert.equal(down[0].ref.book, 'Revelation');
  assert.equal(down[0].ref.chapter, 1);
  assert.equal(down[0].ref.verse, 5);
  const nextDown = ce.process({ type: 'final', text: '...', altText: 'തൊട്ടു താഴെ', altLang: 'ml', tStart: 25, tEnd: 27 });
  assert.equal(nextDown.length, 1);
  assert.equal(nextDown[0].ref.verse, 6);
});

test('Bundle A: right-to-left 6s buffer with explicit-marker guard, and thirichu varaam anchor return', () => {
  const ce = new ContextEngine({ bibleStore, parserMode: 'v2', language: 'ml-service' });

  // Casual number without structural marker ("മൂന്ന് വർഷം മുമ്പ്") + book 3s later must NOT bind as Isaiah 3
  ce.process({ type: 'final', text: '...', altText: 'മൂന്ന് വർഷം മുമ്പ്', altLang: 'ml', tStart: 1, tEnd: 2 });
  const isBare = ce.process({ type: 'final', text: '...', altText: 'യെശയ്യാവ് പറയുന്നു', altLang: 'ml', tStart: 4, tEnd: 5 });
  assert.equal(isBare.length, 0);

  // Explicit structural marker ("ഏഴാം അധ്യായം ഒന്ന് മുതൽ മൂന്ന് വരെ") + book within 6s (no active book) -> Acts 7:1-3
  const ceRtl = new ContextEngine({ bibleStore, parserMode: 'v2', language: 'ml-service' });
  ceRtl.process({ type: 'final', text: '...', altText: 'ഏഴാം അധ്യായം ഒന്ന് മുതൽ മൂന്ന് വരെ', altLang: 'ml', tStart: 10, tEnd: 13 });
  const rtl = ceRtl.process({ type: 'final', text: '...', altText: 'അപ്പൊസ്തലപ്രവൃത്തികൾ', altLang: 'ml', tStart: 15, tEnd: 17 });
  assert.equal(rtl.length, 1);
  assert.equal(rtl[0].ref.book, 'Acts');
  assert.equal(rtl[0].ref.chapter, 7);
  assert.equal(rtl[0].ref.verse, 1);
  assert.equal(rtl[0].ref.verseEnd, 3);
  assert.equal(rtl[0].autoPresentAllowed, false);

  // Same-utterance right-to-left order
  const ceSame = new ContextEngine({ bibleStore, parserMode: 'v2', language: 'ml-service' });
  const rtlSame = ceSame.process({
    type: 'final',
    text: '...',
    altText: 'ഏഴാം അധ്യായം ഒന്ന് മുതൽ മൂന്ന് വരെ അപ്പൊസ്തലപ്രവൃത്തികൾ',
    altLang: 'ml',
    tStart: 20,
    tEnd: 24,
  });
  assert.equal(rtlSame.length, 1);
  assert.equal(rtlSame[0].ref.book, 'Acts');
  assert.equal(rtlSame[0].ref.chapter, 7);
  assert.equal(rtlSame[0].ref.verse, 1);

  // Anchor return: build dominant anchor (Romans 8), visit Psalm 23, then say "തിരിച്ചു വരാം" vs "ആ ഭാഗത്തേക്ക് തിരിച്ചു വരാം"
  const ceRet = new ContextEngine({ bibleStore, parserMode: 'v2', language: 'ml-service' });
  ceRet.process({ type: 'final', text: 'Romans 8 verse 1', tStart: 1, tEnd: 3 });
  ceRet.process({ type: 'final', text: 'Romans 8 verse 28', tStart: 5, tEnd: 7 });
  ceRet.process({ type: 'final', text: 'Turn to Psalm 23 verse 1', tStart: 10, tEnd: 12 });
  // Rhetorical bare "തിരിച്ചു വരാം" highlights button only, emits 0 cards
  const bareRet = ceRet.process({ type: 'final', text: '...', altText: 'തിരിച്ചു വരാം', altLang: 'ml', tStart: 15, tEnd: 16 });
  assert.equal(bareRet.length, 0);
  assert.ok(ceRet.lastReturnToAnchorHint);
  assert.equal(ceRet.lastReturnToAnchorHint.book, 'Romans');
  // With passage noun ("ആ ഭാഗത്തേക്ക് തിരിച്ചു വരാം") -> emits preview-only card for Romans 8
  const nounRet = ceRet.process({ type: 'final', text: '...', altText: 'ആ ഭാഗത്തേക്ക് തിരിച്ചു വരാം', altLang: 'ml', tStart: 18, tEnd: 20 });
  assert.equal(nounRet.length, 1);
  assert.equal(nounRet[0].ref.book, 'Romans');
  assert.equal(nounRet[0].ref.chapter, 8);
  assert.equal(nounRet[0].autoPresentAllowed, false);
});


test('Dec 20 fixes: 2-hit quote anchor locks unannounced chapter for adutha vaakyam, and short EN gibberish blocked in ml-service', () => {
  const ce = new ContextEngine({ bibleStore, parserMode: 'v2', language: 'ml-service', quoteMatcher: true, followReading: true });

  // Short English gibberish (< 6 words) when Malayalam ASR is empty must NOT fire false Song of Solomon quote
  const falseQ = ce.process({ type: 'final', text: "It's for a beautiful", tStart: 1, tEnd: 3 });
  assert.equal(falseQ.length, 0);

  // Skip DB-dependent Malayalam quote assertions only if local Bible DBs are absent (e.g. clean CI)
  if (!bibleStore.hasLoadedDb) return;

  // Two unannounced Malayalam quote hits in Psalm 96 within 60s -> promotes Psalm 96 anchor
  const q1 = ce.process({
    type: 'final',
    text: 'ജാതികളുടെ ദേവന്മാരൊക്കെയും മിത്ഥ്യാമൂർത്തികളത്രേ യഹോവയോ ആകാശത്തെ ഉണ്ടാക്കിയിരിക്കുന്നു',
    tStart: 10,
    tEnd: 14,
  });
  assert.equal(q1.length, 1);
  assert.equal(q1[0].ref.book, 'Psalm');
  assert.equal(q1[0].ref.chapter, 96);
  assert.equal(q1[0].ref.verse, 5);
  assert.equal(ce.getState().bookNum, null, '1st whole-bible quote must not set anchor yet');

  const q2 = ce.process({
    type: 'final',
    text: 'ആകാശം സന്തോഷിക്കയും ഭൂമി ആനന്ദിക്കയും സമുദ്രവും അതിന്റെ നിറവും മുഴങ്ങുകയും ചെയ്യട്ടെ',
    tStart: 25,
    tEnd: 30,
  });
  assert.equal(q2.length, 1);
  assert.equal(q2[0].ref.chapter, 96);
  assert.equal(q2[0].ref.verse, 11);
  assert.equal(ce.getState().bookNum, 19, '2nd same-chapter quote sets Psalm 96 reading anchor');
  assert.equal(ce.getState().chapter, 96);

  // "അടുത്ത വാക്കി" (IndicConformer mishearing of "അടുത്ത വാക്യം") now advances to Psalm 96:12
  const nextV = ce.process({ type: 'final', text: 'അടുത്ത വാക്കി നമുക്ക് ചേർന്ന് വായിക്കാം', tStart: 35, tEnd: 38 });
  assert.equal(nextV.length, 1);
  assert.equal(nextV[0].ref.chapter, 96);
  assert.equal(nextV[0].ref.verse, 12);
});

test('pre-book ordinal Psalm bare range/list works without verse keyword and rejects stray chapter hijack', () => {
  const fmt = (ev) => `${ev.ref.bookNum}:${ev.ref.chapter}:${ev.ref.verse}${ev.ref.verseEnd ? '-' + ev.ref.verseEnd : ''}`;
  const runEn = (text) => {
    const ce = new ContextEngine({ bibleStore, parserMode: 'v2' });
    return ce.process({ type: 'final', text, tStart: 10, tEnd: 12 }).map(fmt);
  };
  assert.deepEqual(runEn('24th psalm 2 to 3'), ['19:24:2-3']);
  assert.deepEqual(runEn('100th psalm 2 to 4'), ['19:100:2-4']);
  assert.deepEqual(runEn('100th psalm 2 3 to 4'), []);
  assert.deepEqual(runEn('24th psalm verse 2 to 3'), ['19:24:2-3']);

  const runMl = (text) => {
    const ce = new ContextEngine({ bibleStore, parserMode: 'v2', language: 'ml-service' });
    return ce.process({ type: 'final', text, tStart: 10, tEnd: 12, language: 'ml-service' }).map(fmt);
  };
  // irupaththi naalaam sangkeerththanam rantu thottu moonnu vare
  const ml24 = '\u0d07\u0d30\u0d41\u0d2a\u0d24\u0d4d\u0d24\u0d3f \u0d28\u0d3e\u0d32\u0d3e\u0d02 \u0d38\u0d19\u0d4d\u0d15\u0d40\u0d7c\u0d24\u0d4d\u0d24\u0d28\u0d02 \u0d30\u0d23\u0d4d\u0d1f\u0d41 \u0d24\u0d4a\u0d1f\u0d4d\u0d1f\u0d4d \u0d2e\u0d42\u0d28\u0d4d\u0d28\u0d41 \u0d35\u0d30\u0d46';
  // nooraam sangkeerththanam rantu thottu naalu vare
  const ml100 = '\u0d28\u0d42\u0d31\u0d3e\u0d02 \u0d38\u0d19\u0d4d\u0d15\u0d40\u0d7c\u0d24\u0d4d\u0d24\u0d28\u0d02 \u0d30\u0d23\u0d4d\u0d1f\u0d41 \u0d24\u0d4a\u0d1f\u0d4d\u0d1f\u0d4d \u0d28\u0d3e\u0d32\u0d41 \u0d35\u0d30\u0d46';
  assert.deepEqual(runMl(ml24), ['19:24:2-3']);
  assert.deepEqual(runMl(ml100), ['19:100:2-4']);
});

test('Dec 27 parser fixes: numbered joon/juun, yashaya+madhaaya, samgeeththa+moonnil, and negative guards', () => {
  const fmt = (ev) => `${ev.ref.bookNum}:${ev.ref.chapter}:${ev.ref.verse}${ev.ref.verseEnd ? '-' + ev.ref.verseEnd : ''}`;
  const runMl = (text) => {
    const ce = new ContextEngine({ bibleStore, parserMode: 'v2', language: 'ml-service', quoteMatcher: false, followReading: false });
    return {
      evs: ce.process({ type: 'final', text, tStart: 10, tEnd: 12, language: 'ml-service' }).map(fmt),
      state: ce.getState(),
    };
  };

  // 1. "onnu juun naalanre pathinettum" -> 1 John 4:18
  const j1418 = '\u0D12\u0D28\u0D4D\u0D28\u0D4D \u0D1C\u0D42\u0D7A \u0D28\u0D3E\u0D32\u0D28\u0D4D\u0D31\u0D46 \u0D2A\u0D24\u0D3F\u0D28\u0D46\u0D1F\u0D4D\u0D1F\u0D41\u0D02 \u0D15\u0D3E\u0D23\u0D41\u0D28\u0D4D\u0D28\u0D41\u0D23\u0D4D\u0D1F\u0D4D';
  assert.deepEqual(runMl(j1418).evs, ['62:4:18']);

  // 2. "yashaya pravachanam naalpaththi onnaam madhaaya paththaam vaakyam" -> Isaiah 41:10
  const isa4110 = '\u0D2F\u0D36\u0D2F \u0D2A\u0D4D\u0D30\u0D35\u0D1A\u0D28\u0D02 \u0D28\u0D3E\u0D7D\u0D2A\u0D24\u0D4D\u0D24\u0D3F \u0D12\u0D28\u0D4D\u0D28\u0D3E\u0D02 \u0D2E\u0D27\u0D3E\u0D2F \u0D2A\u0D24\u0D4D\u0D24\u0D3E\u0D02 \u0D35\u0D3E\u0D15\u0D4D\u0D2F\u0D02';
  assert.deepEqual(runMl(isa4110).evs, ['23:41:10']);

  // 3. "samgeeththa irupaththi moonnil parayunnuntu" -> anchors Psalm 23 context cleanly
  const ps23 = '\u0D38\u0D02\u0D17\u0D47\u0D24\u0D4D\u0D24 \u0D07\u0D30\u0D41\u0D2A\u0D24\u0D4D\u0D24\u0D3F \u0D2E\u0D42\u0D28\u0D4D\u0D28\u0D3F\u0D7D \u0D2A\u0D31\u0D2F\u0D41\u0D28\u0D4D\u0D28\u0D41\u0D23\u0D4D\u0D1F\u0D4D';
  const rPs23 = runMl(ps23);
  assert.equal(rPs23.state.bookNum, 19);
  assert.equal(rPs23.state.chapter, 23);

  // 4. Negative guards: bare month "juun naalu" (June 4), bare "onnum illa", "sangeetham 5" (music), and "ettil" != Ezekiel
  const bareJune = '\u0D1C\u0D42\u0D7A \u0D28\u0D3E\u0D32\u0D4D \u0D2E\u0D3E\u0D38\u0D02';
  assert.deepEqual(runMl(bareJune).evs, []);
  assert.equal(runMl(bareJune).state.bookNum, null);

  const bareOnnum = '\u0D12\u0D28\u0D4D\u0D28\u0D41\u0D02 \u0D07\u0D32\u0D4D\u0D32';
  assert.deepEqual(runMl(bareOnnum).evs, []);

  const music5 = '\u0D38\u0D02\u0D17\u0D40\u0D24\u0D02 \u0D05\u0D1E\u0D4D\u0D1A\u0D4D \u0D2A\u0D3E\u0D1F\u0D3E\u0D02';
  assert.deepEqual(runMl(music5).evs, []);
  assert.equal(runMl(music5).state.bookNum, null);

  const { tagWindow } = require('../lib/refparse/tagger');
  const { TokenStream } = require('../lib/refparse/tokenStream');
  const ts = new TokenStream({});
  ts.push({ type: 'final', text: '\u0D06\u0D31\u0D3F\u0D7D \u0D0E\u0D1F\u0D4D\u0D1F\u0D3F\u0D7D', tStart: 1, tEnd: 2, language: 'ml' });
  const tags = tagWindow(ts.getTokens(), [], {});
  assert.equal(tags.some((t) => t.type === 'BOOK' && t.book?.num === 26), false, 'ettil must never tag Ezekiel');
});

test('Dec 27 QuoteMatcher guards: blocks weak far-backward jump and Parakeet EN hallucination during ML session', () => {
  if (!bibleStore.hasLoadedDb) return;
  const ce = new ContextEngine({ bibleStore, parserMode: 'v2', language: 'ml-service', quoteMatcher: true, followReading: false });

  // Establish active Malayalam session + active anchor 1 Corinthians 11:24
  ce.process({ type: 'final', text: '1 Corinthians 11:24', altText: '\u0D12\u0D28\u0D4D\u0D28\u0D4D \u0D15\u0D4A\u0D30\u0D3F\u0D28\u0D4D\u0D24\u0D4D\u0D2F\u0D7C', altLang: 'ml', tStart: 1, tEnd: 3 });
  assert.equal(ce.getState().bookNum, 46);
  assert.equal(ce.getState().chapter, 11);
  assert.equal(ce.getState().verse, 24);

  // Feed 4 Malayalam utterances to mark active ML session, including 1 Cor 10:16 whole-bible hit followed by short snippet
  const mlPad = '\u0D28\u0D2E\u0D4D\u0D2E\u0D41\u0D1F\u0D46 \u0D15\u0D7C\u0D24\u0D4D\u0D24\u0D3E\u0D35\u0D3E\u0D2F \u0D2F\u0D47\u0D36\u0D41';
  for (let k = 0; k < 3; k++) {
    ce.process({ type: 'final', text: mlPad, altText: mlPad, altLang: 'ml', tStart: 5 + k * 4, tEnd: 8 + k * 4 });
  }
  // 1 Cor 10:16 quote (whole_bible, different chapter from 1 Cor 11)
  const q1016 = ce.process({
    type: 'final',
    text: '\u0D15\u0D4D\u0D30\u0D3F\u0D38\u0D4D\u0D24\u0D41\u0D35\u0D3F\u0D28\u0D4D\u0D31\u0D46 \u0D36\u0D30\u0D40\u0D30\u0D24\u0D4D\u0D24\u0D3F\u0D28\u0D4D\u0D31\u0D46 \u0D15\u0D42\u0D1F\u0D4D\u0D1F\u0D3E\u0D2F\u0D4D\u0D2E \u0D05\u0D32\u0D4D\u0D32\u0D2F\u0D4B \u0D05\u0D2A\u0D4D\u0D2A\u0D02 \u0D12\u0D28\u0D4D\u0D28\u0D3E\u0D2F\u0D3F\u0D30\u0D3F\u0D15\u0D4D\u0D15\u0D41\u0D28\u0D4D\u0D28\u0D24\u0D41\u0D2A\u0D4B\u0D32\u0D46',
    tStart: 20,
    tEnd: 24,
  });
  assert.equal(q1016.length, 1);
  assert.equal(q1016[0].ref.chapter, 10);
  assert.equal(q1016[0].ref.verse, 16);

  // Next short snippet must NOT join with 10:16 and jump -21 verses backwards to 1 Cor 11:3
  const no113 = ce.process({
    type: 'final',
    text: '\u0D12\u0D30\u0D41 \u0D36 \u0D28\u0D41\u0D1F\u0D46 \u0D06\u0D2E\u0D3E\u0D35\u0D3F\u0D28\u0D4D\u0D31\u0D46\u0D2F\u0D41\u0D02 \u0D36\u0D24\u0D4D\u0D24\u0D3F\u0D28\u0D4D\u0D31\u0D46 \u0D35\u0D40\u0D24\u0D4D\u0D24\u0D3F\u0D28\u0D41 \u0D35\u0D47\u0D23\u0D4D\u0D1F\u0D3F',
    tStart: 25,
    tEnd: 28,
  });
  assert.equal(no113.length, 0, 'Weak far backward jump to 1 Cor 11:3 must be blocked');

  // Direct QuoteMatcher check: far backward jump (-21 verses, 2 words, score=1.693) to 1 Cor 11:3 is blocked,
  // falling cleanly through to the true whole-bible match (1 Cor 10:16, 5 words, preview-only)
  const qm = ce._ensureQuoteMatcher();
  qm.ensureBuilt('ml');
  const joinedStr = '\u0D15\u0D4D\u0D30\u0D3F\u0D38\u0D4D\u0D24\u0D41\u0D35\u0D3F\u0D28\u0D4D\u0D31\u0D46 \u0D36\u0D39\u0D40\u0D30\u0D24\u0D4D\u0D24\u0D3F\u0D28\u0D4D\u0D31\u0D46 \u0D15\u0D42\u0D1F\u0D4D\u0D1F\u0D3E\u0D2F\u0D4D\u0D2E \u0D05\u0D32\u0D4D\u0D32\u0D2F\u0D4B \u0D05\u0D2A\u0D4D\u0D2A\u0D02 \u0D12\u0D28\u0D4D\u0D28\u0D3E\u0D2F\u0D3F\u0D30\u0D3F\u0D15\u0D4D\u0D15\u0D41\u0D28\u0D4D\u0D28\u0D2A\u0D32\u0D46 \u0D12\u0D30\u0D41 \u0D36 \u0D28\u0D41\u0D1F\u0D46 \u0D06\u0D2E\u0D3E\u0D35\u0D3F\u0D28\u0D4D\u0D31\u0D46\u0D2F\u0D41\u0D02 \u0D36\u0D24\u0D4D\u0D24\u0D3F\u0D28\u0D4D\u0D31\u0D46 \u0D35\u0D40\u0D24\u0D4D\u0D24\u0D3F\u0D28\u0D41 \u0D35\u0D47\u0D23\u0D4D\u0D1F\u0D3F';
  const directRes = qm.match(joinedStr, { language: 'ml', contextBookNum: 46, contextChapter: 11, contextVerse: 24 });
  assert.notEqual(directRes && directRes.chapter === 11 && directRes.verse === 3, true);
  assert.equal(directRes && directRes.chapter, 10);
  assert.equal(directRes && directRes.verse, 16);
  assert.equal(directRes && directRes.previewOnly, true);

  // Genuine nearby sequential verse 1 Cor 11:25 STILL confirms cleanly!
  const q1125 = ce.process({
    type: 'final',
    text: '\u0D2A\u0D3E\u0D32\u0D02 \u0D15\u0D34\u0D1E\u0D4D\u0D1E \u0D36\u0D47\u0D37\u0D02 \u0D2A\u0D3E\u0D28\u0D2A\u0D3E\u0D24\u0D4D\u0D30\u0D02 \u0D15\u0D30\u0D15\u0D33\u0D46\u0D1F\u0D41\u0D24\u0D4D\u0D24\u0D41 \u0D08 \u0D2A\u0D3E\u0D32\u0D2A\u0D3E\u0D24\u0D4D\u0D30\u0D02 \u0D0E\u0D28\u0D4D\u0D31\u0D46 \u0D30\u0D15\u0D4D\u0D24\u0D24\u0D4D\u0D24\u0D3F\u0D7D \u0D2A\u0D41\u0D24\u0D3F\u0D2E\u0D3E\u0D15\u0D41\u0D28\u0D4D\u0D28\u0D41',
    tStart: 32,
    tEnd: 36,
  });
  assert.equal(q1125.length, 1);
  assert.equal(q1125[0].ref.chapter, 11);
  assert.equal(q1125[0].ref.verse, 25);

  // Parakeet English hallucination when ML is empty inside active ML session does NOT trigger John 16:7
  const enHal1 = ce.process({ type: 'final', text: 'I tell you the truth it is', tStart: 40, tEnd: 43 });
  const enHal2 = ce.process({ type: 'final', text: "You borrow it. You for it, I tell you you don't make no less.", tStart: 44, tEnd: 47 });
  assert.equal(enHal1.length, 0);
  assert.equal(enHal2.length, 0);
});
