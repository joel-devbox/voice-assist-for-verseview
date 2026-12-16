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
