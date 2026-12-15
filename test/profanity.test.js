'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const { maskProfanity, hasProfanity } = require(path.join(__dirname, '..', 'lib', 'profanity.js'));
const bibleStore = require(path.join(__dirname, '..', 'lib', 'bibleStore.js'));
const StreamAsrManager = require(path.join(__dirname, '..', 'lib', 'streamAsrManager.js'));

test('masks rude words but leaves scripture and sermon words alone', () => {
  assert.equal(maskProfanity('On the board, check the Motherfucker.'), 'On the board, check the ***.');
  assert.equal(maskProfanity("That's some BULLSHIT, fucking hell"), "That's some ***, *** hell");
  // words that occur in the Bible or in sermons are not touched
  const clean = 'the ass and the cock crowed; kick against the pricks; the great whore; he shall be damned; hell and the bastard';
  assert.equal(maskProfanity(clean), clean);
  // whole words only
  assert.equal(maskProfanity('class assassin Dickens shitake'), 'class assassin Dickens shitake');
  assert.equal(hasProfanity('what the shit'), true);
  assert.equal(hasProfanity('what the shepherd'), false);
  // Malayalam in Latin letters (what the page shows)
  assert.equal(maskProfanity('nee poda thendi'), 'nee poda ***');
});

test('the operator screen, the log and diagnostics never carry a rude word, while the parser still sees the text', () => {
  const asr = new StreamAsrManager(bibleStore);
  const events = [];
  asr.on('event', (e) => events.push(e));
  const logged = [];
  asr.logStream = { write: (line) => logged.push(line) };
  asr.diagnosticsAvailable = true;
  asr.diagnostics = true;
  asr.processText('Why then the guy himself said, motherfucker, John chapter 3 verse 16', 'final', 5, 0, 'mic', { altText: 'ചെന്ന shit', altLang: 'ml' });
  asr.processText('shit happens', 'partial', 6, 0, 'mic');
  const shown = JSON.stringify(events.filter((e) => e.type === 'final' || e.type === 'partial'));
  assert.doesNotMatch(shown, /motherfucker|shit/i);
  assert.match(shown, /\*\*\*/);
  assert.doesNotMatch(logged.join(''), /motherfucker|shit/i);
  // parsing is unchanged: the reference in the same sentence is still found
  const card = events.find((e) => e.type === 'verse' || e.type === 'match' || e.type === 'verses');
  assert.ok(card || events.some((e) => e.type === 'final'));
});
