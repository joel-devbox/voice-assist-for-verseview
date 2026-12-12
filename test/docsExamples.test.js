'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

// Force release mode so docs examples always test the exact release parser (v2)
process.env.VV_RELEASE = '1';
delete process.env.VV_PARSER;

const bibleStore = require('../lib/bibleStore');
const { ContextEngine } = require('../lib/contextEngine');

bibleStore.init();

const DOCS_EXAMPLES_PATH = path.join(__dirname, 'docs-examples.json');
const docData = JSON.parse(fs.readFileSync(DOCS_EXAMPLES_PATH, 'utf8'));

function formatCanonicalRef(ref) {
  const names = bibleStore.getBookNames(ref.bookNum);
  const bookName = (names && names.englishBook) || ref.book;
  return `${bookName} ${ref.chapter}:${ref.verse}${ref.verseEnd && ref.verseEnd > ref.verse ? '-' + ref.verseEnd : ''}`;
}

test('docs-examples.json: every documented example matches the release parser (v2)', () => {
  assert.ok(Array.isArray(docData.examples) && docData.examples.length >= 15, 'expected >= 15 documented examples');
  for (const ex of docData.examples) {
    const engine = new ContextEngine(bibleStore);
    assert.equal(engine.parserMode, 'v2', 'release parser must be v2');
    const emitted = [];
    for (const step of ex.steps) {
      const t = step.tSec ?? 1;
      const evs = engine.process({
        type: 'final',
        text: step.text,
        tStart: t,
        tEnd: t + 1.5,
      });
      for (const ev of evs) {
        if (ev.ref) emitted.push(formatCanonicalRef(ev.ref));
      }
    }
    assert.deepEqual(
      emitted,
      ex.expected,
      `Docs example "${ex.id}" (${ex.phrase}) mismatch: got ${JSON.stringify(emitted)}, expected ${JSON.stringify(ex.expected)}`
    );
  }
});
