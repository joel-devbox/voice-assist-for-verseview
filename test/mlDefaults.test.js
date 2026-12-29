'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const bibleStore = require(path.join(__dirname, '..', 'lib', 'bibleStore.js'));
const StreamAsrManager = require(path.join(__dirname, '..', 'lib', 'streamAsrManager.js'));

test('reading suggestions are on by default in the Malayalam modes, off in English, and the operator can override', () => {
  const asr = new StreamAsrManager(bibleStore);
  assert.equal(asr.getStatus().quoteMatcher, false); // English default
  asr.setLanguage('ml-service');
  assert.equal(asr.getStatus().quoteMatcher, true);
  asr.setLanguage('ml');
  assert.equal(asr.getStatus().quoteMatcher, true);
  asr.setLanguage('en');
  assert.equal(asr.getStatus().quoteMatcher, false);
  // an explicit choice wins in every language
  asr.setQuoteMatcher(false);
  asr.setLanguage('ml-service');
  assert.equal(asr.getStatus().quoteMatcher, false);
  asr.setQuoteMatcher(true);
  asr.setLanguage('en');
  assert.equal(asr.getStatus().quoteMatcher, true);
});

test('mlRefSpot cross-book +-10s NMS favors higher book+margin+ch rank and suppresses weaker overlap', () => {
  const asr = new StreamAsrManager(bibleStore);
  const emitted = [];
  asr.on('mlRefSpot', (e) => emitted.push(e));

  const john = {
    book: 'John', bookNum: 43, chapter: 13, verse: 8, branch: 'A', previewOnly: true,
    bookScore: 4.082, bookM2: 1.476, bookM90: 2.694, chScore: 4.559,
  };
  const mattOverlap = {
    book: 'Matthew', bookNum: 40, chapter: 13, verse: 8, branch: 'A', previewOnly: true,
    bookScore: 3.679, bookM2: 1.192, bookM90: 2.245, chScore: 4.968,
  };
  const laterDistinct = {
    book: 'Philippians', bookNum: 50, chapter: 2, verse: 5, branch: 'A', previewOnly: true,
    bookScore: 4.27, bookM2: 1.77, bookM90: 2.4, chScore: 4.54,
  };

  asr._handleMlRefSpot(john, null, [], 3592.0);
  asr._handleMlRefSpot(mattOverlap, null, [], 3600.0); // within 10s, lower rank -> suppressed
  asr._handleMlRefSpot(john, null, [], 3606.0); // same ref within 16s, equal rank -> suppressed
  asr._handleMlRefSpot(laterDistinct, null, [], 3625.0); // distinct & >10s -> emitted

  assert.equal(emitted.length, 2);
  assert.equal(emitted[0].book, 'John');
  assert.equal(emitted[0].chapter, 13);
  assert.equal(emitted[1].book, 'Philippians');
  assert.equal(emitted[1].chapter, 2);
});

test('mlRefCand promotes only on rolling +-45s quote agreement in both directions and adopts numbered book', () => {
  const asr = new StreamAsrManager(bibleStore);
  const emitted = [];
  asr.on('mlRefSpot', (e) => emitted.push(e));

  const candCor = {
    book: '2 Corinthians', bookNum: 47, chapter: 8, verse: 7, branch: 'Q', previewOnly: true,
    bookScore: 3.95, bookM2: 1.33, bookM90: 2.13, chScore: 5.10,
  };
  // Unconfirmed candidate outside quote window (>45s) does NOT emit
  asr._handleMlRefSpot(null, candCor, [], 100.0);
  asr._handleMlRefSpot(null, null, [{ cardType: 'quoted', bookNum: 46, chNum: 8, verseNum: 7, reference: '1 Corinthians 8:7' }], 150.0);
  assert.equal(emitted.length, 0);

  // Direction 1: cand arrives first, quote arrives 35s later (pastor intro before congregation reads) -> promoted & corrected
  asr._handleMlRefSpot(null, candCor, [], 1320.0);
  assert.equal(emitted.length, 0);
  asr._handleMlRefSpot(null, null, [{ cardType: 'quoted', bookNum: 46, chNum: 8, verseNum: 7, reference: '1 Corinthians 8:7' }], 1355.0);
  assert.equal(emitted.length, 1);
  assert.equal(emitted[0].book, '1 Corinthians');
  assert.equal(emitted[0].bookNum, 46);
  assert.equal(emitted[0].chapter, 8);
  assert.equal(emitted[0].quoteConfirmed, true);

  // Direction 2: quote arrives first, cand arrives 15s later (read-then-cite) -> promoted immediately
  const candHeb = {
    book: 'Hebrews', bookNum: 58, chapter: 3, verse: 8, branch: 'Q', previewOnly: true,
    bookScore: 4.25, bookM2: 1.65, bookM90: 2.31, chScore: 4.54,
  };
  asr._handleMlRefSpot(null, null, [{ cardType: 'quoted', bookNum: 58, chNum: 3, verseNum: 8, reference: 'Hebrews 3:8' }], 965.0);
  assert.equal(emitted.length, 1);
  asr._handleMlRefSpot(null, candHeb, [], 980.0);
  assert.equal(emitted.length, 2);
  assert.equal(emitted[1].book, 'Hebrews');
  assert.equal(emitted[1].chapter, 3);
  assert.equal(emitted[1].quoteConfirmed, true);

  // Verify schema accepts mlRefCand on final events
  const { validatePythonEvent } = require(path.join(__dirname, '..', 'lib', 'protocolValidator.js'));
  const v = validatePythonEvent({ type: 'final', text: 'hello', tAudio: 1.0, mlRefCand: candHeb });
  assert.equal(v.ok, true);
});
