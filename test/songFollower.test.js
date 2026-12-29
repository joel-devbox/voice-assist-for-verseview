'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const { SongFollower, buildSongProfile } = require(path.join(__dirname, '..', 'lib', 'songs', 'songFollower.js'));
const { splitInTwoLines, splitSlides, skeleton } = require(path.join(__dirname, '..', 'lib', 'songs', 'songText.js'));

const slide = (...lines) => lines.join('<BR>');
const song = (id, ...slides) => ({ id, title: `song ${id}`, lyrics: `${slides.join('<slide>')}<slide>`, lyrics2: '' });

const SONG_A = song(
  1,
  slide('yeshuve ninte snehathal', 'njan jeevikkum ennennum', 'halleluyya paadidum', 'sthothram sthothram'),
  slide('1 karthaave nee ente rakshakan', 'marubhoomiyil ente thanal', 'kaividaathe nadathunnavan', 'ente balam ente kotta'),
  slide('2 kaattum kodumkaattum vannaalum', 'bhayappedilla njaan orikkalum', 'pidichu nilkkum ninte vachanam', 'vishwasathode paadum njan'),
  slide('3 swargathil ninte simhasanam', 'maalakhamar paadi sthuthikkunnu', 'njanum cherum aa sabhayil', 'ninte mahathwam varnnikkum')
);
const SONG_B = song(
  2,
  slide('aaraadhikkum njan aaraadhikkum', 'ente daivathe aaraadhikkum', 'neethi sooryan ninne', 'sthuthi paadum'),
  slide('1 maanam moodiya raathriyil', 'ninte vilakku thelinju', 'vazhi kaanichu thannu nee', 'kanneer thudachu kaivaalu')
);

test('slide splitting matches the app (empty tail dropped, two lines per slide)', () => {
  assert.deepEqual(splitSlides('a<slide>b<slide>'), ['a', 'b']);
  const parts = splitInTwoLines(['l1<BR>l2<BR>l3<BR>l4<BR>l5']);
  assert.equal(parts.length, 3);
  assert.equal(parts[0].text, 'l1<BR>l2');
  assert.equal(parts[2].text, 'l5<BR>');
});

test('profile marks chorus and slide groups', () => {
  const p = buildSongProfile(SONG_A);
  assert.equal(p.slides.length, 8);
  assert.equal(p.slides[0].isChorus, true);
  assert.equal(p.slides[2].isChorus, false);
  assert.equal(p.slides[2].group, 1);
  assert.equal(p.slides[3].firstOfGroup, false);
});

test('skeleton ignores vowels and voicing, and reads Malayalam script', () => {
  assert.equal(skeleton('Karthaavu'), skeleton('കർത്താവ്'));
  assert.equal(skeleton('bhayam'), skeleton('payam'));
});

test('follows chorus returns and jumps, in any order', () => {
  const f = new SongFollower([SONG_A, SONG_B], { twoLines: false, preempt: false });
  const sung = [0, 1, 0, 2, 0, 3, 1, 0];
  let t = 0;
  const got = [];
  for (const s of sung) {
    const lines = f.profiles[0].slides[s].lines;
    for (const l of lines) {
      t += 4;
      f.observe([l, l], t);
    }
    got.push(f.cur && f.cur.slide);
  }
  assert.deepEqual(got, sung);
});

test('survives noisy and empty recogniser output', () => {
  const f = new SongFollower([SONG_A, SONG_B], { twoLines: false, preempt: false });
  let t = 0;
  for (const l of f.profiles[0].slides[1].lines) {
    t += 4;
    f.observe(['', l.replace(/a/g, 'e')], t);
  }
  assert.equal(f.cur && f.cur.slide, 1);
  t += 4;
  const r = f.observe(['', ''], t);
  assert.equal(r.switched, false);
  assert.equal(f.cur.slide, 1);
});

test('switches to the other scheduled song when it is sung', () => {
  const f = new SongFollower([SONG_A, SONG_B], { twoLines: false, preempt: false });
  let t = 0;
  for (const l of f.profiles[0].slides[0].lines) f.observe([l], (t += 4));
  assert.equal(f.cur.song, 0);
  for (const l of f.profiles[1].slides[1].lines) f.observe([l, l], (t += 4));
  assert.equal(f.cur.song, 1);
  assert.equal(f.cur.slide, 1);
});

test('does not lock on unrelated speech', () => {
  const f = new SongFollower([SONG_A, SONG_B]);
  let t = 0;
  for (const s of ['innu nammal vaayikkaan pookunnathu', 'good morning everyone welcome', 'pusthakam onnaam adhyaayam']) {
    const r = f.observe([s], (t += 4));
    assert.equal(r.switched, false);
  }
  assert.equal(f.cur, null);
});

test('worship session presents the sung slide only when auto-switch is on', async () => {
  const SongSession = require(path.join(__dirname, '..', 'lib', 'songs', 'songSession.js'));
  const sent = [];
  const client = {
    getEvent: async () => ({
      id: 'evt_x',
      name: 'Sunday',
      showTwoLines: false,
      items: [
        { itemId: 'i1', type: 'lyrics', title: 'A', content: { lyrics: SONG_A.lyrics, lyrics2: '' }, source: { songId: null } },
        { itemId: 'i2', type: 'scripture', title: 'John 3:16', content: {} },
        { itemId: 'i3', type: 'lyrics', title: 'B', content: { lyrics: SONG_B.lyrics, lyrics2: '' }, source: { songId: null } },
      ],
    }),
    presentSlide: async (...a) => sent.push(a.slice(0, 3)),
  };
  const session = new SongSession({ client });
  const songs = [];
  session.on('song', (e) => songs.push(e));
  await session.start({ eventId: 'evt_x', autoSwitch: false });
  assert.equal(session.status().songs.length, 2);
  let t = 0;
  const lines = buildSongProfile(SONG_A, { twoLines: false }).slides[2].lines;
  for (const l of lines.slice(0, 3)) session.observe([l, l], (t += 4));
  assert.equal(songs.at(-1).slide, 2);
  assert.equal(sent.length, 0);
  session.setAutoSwitch(true);
  const next = buildSongProfile(SONG_A, { twoLines: false }).slides[3].lines;
  for (const l of next.slice(0, 2)) session.observe([l, l], (t += 4));
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(sent.at(-1), ['evt_x', 'i1', 3]);
});

test('within-song next-slide switch succeeds even if a background slide scores higher', () => {
  const bgSong = song(99, slide('marubhoomiyil ente thanal', 'kaividaathe nadathunnavan'));
  const f = new SongFollower([SONG_A, SONG_B], { twoLines: false, background: [bgSong], preempt: false });
  let t = 0;
  for (const l of f.profiles[0].slides[0].lines) f.observe([l, l], (t += 3));
  assert.equal(f.cur.slide, 0);
  const r = f.observe(['marubhoomiyil ente thanal'], (t += 3));
  assert.equal(r.switched, true);
  assert.equal(r.slide, 1);
  assert.equal(r.reason, 'strong switch');
});

test('empty or 1-char utterance does not trigger switch from decaying history', () => {
  const f = new SongFollower([SONG_A, SONG_B], { twoLines: false, preempt: false });
  let t = 0;
  for (const l of f.profiles[0].slides[0].lines) f.observe([l, l], (t += 3));
  assert.equal(f.cur.slide, 0);
  // Seed a weak candidate without locking
  f.observe([f.profiles[0].slides[1].lines[0].slice(0, 14)], (t += 3));
  const emptyRes = f.observe([''], (t += 2));
  assert.equal(emptyRes.switched, false);
  const oneCharRes = f.observe(['a'], (t += 2));
  assert.equal(oneCharRes.switched, false);
});

test('unexpected far jump requires stronger evidence than expected next-slide advance', () => {
  // With noisy single-utterance evidence (~0.35-0.44), expected slide 1 switches in 1 utterance
  // while an unexpected far jump (slide 3) waits for confirmation on the second utterance.
  const bg = [SONG_B];
  const fExpected = new SongFollower([SONG_A], { twoLines: false, background: bg, preempt: false });
  const fFar = new SongFollower([SONG_A], { twoLines: false, background: bg, preempt: false });
  let t = 0;
  for (const l of fExpected.profiles[0].slides[0].lines) {
    t += 3;
    fExpected.observe([l, l], t);
    fFar.observe([l, l], t);
  }
  assert.equal(fExpected.cur.slide, 0);
  assert.equal(fFar.cur.slide, 0);
  const snippetNext = 'qqq wwwww kkkkk karthaave rakshakan';
  const snippetFar = 'qqq wwwww kkkkk maalakhamar varnnikkum';
  const r1 = fExpected.observe([snippetNext], t + 3);
  const r2 = fFar.observe([snippetFar], t + 3);
  assert.equal(r1.switched, true);
  assert.equal(r1.slide, 1);
  assert.equal(r2.switched, false);
  assert.equal(r2.reason, 'candidate');
  const r2Confirm = fFar.observe([snippetFar], t + 6);
  assert.equal(r2Confirm.switched, true);
  assert.equal(r2Confirm.slide, 3);
});

test('preempts next slide on tail line and confirms without switching again', () => {
  const f = new SongFollower([SONG_A, SONG_B], { twoLines: false });
  let t = 0;
  const s0 = f.profiles[0].slides[0].lines;
  f.observe([s0[0], s0[0]], (t += 3));
  assert.equal(f.cur.slide, 0);
  f.observe([s0[1], s0[1]], (t += 3));
  f.observe([s0[2], s0[2]], (t += 3));
  const pre = f.observe([s0[3], s0[3]], (t += 3));
  assert.equal(pre.switched, true);
  assert.equal(pre.reason, 'preempt');
  assert.equal(pre.preempted, true);
  assert.equal(pre.slide, 1);

  const s1 = f.profiles[0].slides[1].lines;
  const conf = f.observe([s1[0], s1[0]], (t += 3));
  assert.equal(conf.switched, false);
  assert.equal(conf.reason, 'preempt confirmed');
  assert.equal(conf.preempted, false);
  assert.equal(conf.slide, 1);
});

test('learns chorus-return pattern (1, 2, 1, 3, 1, 4) and preempts accordingly', () => {
  const song5 = song(
    5,
    slide('chorus first line alpha', 'chorus tail omega'),
    slide('1 stanza two opening beta', 'stanza two ending gamma'),
    slide('2 stanza three opening delta', 'stanza three ending epsilon'),
    slide('3 stanza four opening zeta', 'stanza four ending theta')
  );
  const f = new SongFollower([song5, SONG_B], { twoLines: false });
  let t = 0;
  const lines = (sl) => f.profiles[0].slides[sl].lines;
  // Visit 0 -> 1 -> 0 so refrainGroup = 0 is learned
  for (const sl of [0, 1, 0]) {
    for (const l of lines(sl)) f.observe([l, l], (t += 3));
  }
  assert.equal(f.refrainGroup, 0);
  // Preempt from group 0 must jump to next unvisited stanza (slide 2), NOT slide 1 again
  assert.equal(f.cur.slide, 2);
  // Confirm slide 2 and reach its tail -> must preempt back to refrain (slide 0)
  f.observe([lines(2)[0], lines(2)[0]], (t += 3));
  const backTo0 = f.observe([lines(2)[1], lines(2)[1]], (t += 3));
  assert.equal(backTo0.switched, true);
  assert.equal(backTo0.reason, 'preempt');
  assert.equal(backTo0.slide, 0);
  // Confirm slide 0 and reach its tail -> must preempt forward to stanza 4 (slide 3)
  f.observe([lines(0)[0], lines(0)[0]], (t += 3));
  const to3 = f.observe([lines(0)[1], lines(0)[1]], (t += 3));
  assert.equal(to3.switched, true);
  assert.equal(to3.reason, 'preempt');
  assert.equal(to3.slide, 3);
});

test('learns middle-stanza refrain pattern (1, 2, 3, 2, 4, 2, 5)', () => {
  const song6 = song(
    6,
    slide('intro one alpha beta', 'intro one tail gamma'),
    slide('stanza two refrain head delta', 'stanza two refrain tail epsilon'),
    slide('2 verse three head zeta', 'verse three tail theta'),
    slide('3 verse four head kappa', 'verse four tail lambda'),
    slide('4 verse five head sigma', 'verse five tail omega')
  );
  const f = new SongFollower([song6, SONG_B], { twoLines: false });
  let t = 0;
  const lines = (sl) => f.profiles[0].slides[sl].lines;
  // Sing 0 -> 1 -> 2 -> 1 so refrainGroup = 1 is learned
  for (const sl of [0, 1, 2, 1]) {
    for (const l of lines(sl)) f.observe([l, l], (t += 3));
  }
  assert.equal(f.refrainGroup, 1);
  // Tail of slide 1 (refrain) should have preempted slide 3 (skipping already-sung slide 2)
  assert.equal(f.cur.slide, 3);
  f.observe([lines(3)[0], lines(3)[0]], (t += 3));
  const backTo1 = f.observe([lines(3)[1], lines(3)[1]], (t += 3));
  assert.equal(backTo1.switched, true);
  assert.equal(backTo1.reason, 'preempt');
  assert.equal(backTo1.slide, 1);
  f.observe([lines(1)[0], lines(1)[0]], (t += 3));
  const to4 = f.observe([lines(1)[1], lines(1)[1]], (t += 3));
  assert.equal(to4.switched, true);
  assert.equal(to4.reason, 'preempt');
  assert.equal(to4.slide, 4);
});

test('preempt grace window avoids snap-back while wrong preemption self-corrects immediately', () => {
  const f = new SongFollower([SONG_A, SONG_B], { twoLines: false });
  let t = 0;
  const s0 = f.profiles[0].slides[0].lines;
  for (const l of s0) f.observe([l, l], (t += 3));
  // Preempted to slide 1
  assert.equal(f.cur.slide, 1);
  assert.equal(f.preempted.from, 0);
  // Hearing tail syllable of slide 0 within 4s grace window must NOT snap back
  const grace = f.observe([s0[3], s0[3]], t + 2);
  assert.equal(grace.switched, false);
  assert.equal(grace.reason, 'preempt grace');
  assert.equal(f.cur.slide, 1);
  // Hearing another stanza (slide 2) immediately triggers preempt correction
  const s2 = f.profiles[0].slides[2].lines;
  const corr = f.observe([`${s2[0]} ${s2[1]}`], t + 3);
  assert.equal(corr.switched, true);
  assert.equal(corr.reason, 'preempt correction');
  assert.equal(corr.slide, 2);
  assert.equal(f.preempted, null);
});

test('SongSession exposes Manglish slides, preempt/autoSent state, and schema-valid song events', async () => {
  const SongSession = require(path.join(__dirname, '..', 'lib', 'songs', 'songSession.js'));
  const { NODE_TO_UI_SCHEMA, validateUiEvent } = require(path.join(__dirname, '..', 'lib', 'protocolValidator.js'));
  const mlLyrics = 'ആ സാന്നിദ്ധ്യം ഞാൻ വിട്ടയ്യോ പോയി<BR>കയറുവാനും ബലമില്ലാതായി<slide>1 തകർന്നു ഞാനാ സ്വർഗീയ നാമം<BR>വിളിച്ചു എൻ ഇരുളിലും<slide>';
  const mlLyrics2 = 'aa saanniddhyam njaan vittayyo poyi<BR>kayaruvaanum balamillaathaayi<slide>1 thakarnnu njaanaa swargiya naamam<BR>vilichu en irulilum<slide>';
  const client = {
    getEvent: async () => ({
      id: 'evt_ml',
      name: 'Worship ML',
      showTwoLines: false,
      items: [
        { itemId: 'm1', type: 'lyrics', title: 'En Prathyasha', content: { lyrics: mlLyrics, lyrics2: mlLyrics2 }, source: { songId: null } },
      ],
    }),
    presentSlide: async () => true,
  };
  const session = new SongSession({ client });
  const songEvents = [];
  const stateEvents = [];
  session.on('song', (e) => songEvents.push(e));
  session.on('state', (s) => stateEvents.push({ type: 'worship', worship: s }));

  const st = await session.start({ eventId: 'evt_ml', autoSwitch: true });
  assert.equal(st.songs.length, 1);
  assert.equal(st.songs[0].isMalayalam, true);
  assert.equal(st.songs[0].slides.length, 2);
  assert.equal(/[\u0D00-\u0D7F]/.test(st.songs[0].slides[0].text), false);
  assert.match(st.songs[0].slides[0].text, /saanniddhyam/i);

  let t = 0;
  session.observe(['aa saanniddhyam njaan vittayyo poyi'], (t += 3));
  session.observe(['kayaruvaanum balamillaathaayi'], (t += 3));
  await new Promise((r) => setImmediate(r));

  assert.ok(songEvents.length >= 1);
  const songSchema = NODE_TO_UI_SCHEMA.oneOf.find((s) => s.properties?.type?.const === 'song');
  assert.ok(songSchema);
  for (const ev of songEvents) {
    for (const k of Object.keys(ev)) {
      assert.ok(k in songSchema.properties, `unexpected song SSE key: ${k}`);
    }
    for (const req of songSchema.required) {
      assert.ok(ev[req] !== undefined, `missing required key: ${req}`);
    }
    assert.equal(Number.isInteger(ev.slide), true);
    assert.equal(Number.isInteger(ev.slideCount), true);
    assert.equal(Number.isInteger(ev.group), true);
  }
  for (const ev of stateEvents) {
    const chk = validateUiEvent(ev);
    assert.equal(chk.ok, true, JSON.stringify(chk.errors));
  }
  const latest = session.status();
  assert.ok(latest.current);
  assert.equal(latest.current.preempted, true);
  assert.equal(latest.current.reason, 'preempt');
  assert.equal(latest.current.autoSent, true);
});

test('unnumbered songs mark isChorus false on all slides while numbered songs keep chorus true', () => {
  const unnumbered = song(
    77,
    slide('bhayamo ini ennil sthaanamilla', 'niraasha ini enne thotukayilla'),
    slide('yaahe angennum en daivam', 'thalamura thalamurayaayi'),
    slide('maranabhayam ellaam maaritatte', 'shathrubheethi ellaam neengeetatte')
  );
  const pUnnum = buildSongProfile(unnumbered, { twoLines: false });
  assert.equal(pUnnum.slides.every((s) => s.isChorus === false), true);
  const pNum = buildSongProfile(SONG_A, { twoLines: false });
  assert.equal(pNum.slides[0].isChorus, true);
  assert.equal(pNum.slides[1].isChorus, false);
});

test('SongSession.allMalayalam() detects all-Malayalam vs mixed schedules', async () => {
  const SongSession = require(path.join(__dirname, '..', 'lib', 'songs', 'songSession.js'));
  const mlLyrics = 'ആ സാന്നിദ്ധ്യം ഞാൻ വിട്ടയ്യോ പോയി<BR>കയറുവാനും ബലമില്ലാതായി<slide>';
  const enLyrics = 'Amazing grace how sweet the sound<BR>That saved a wretch like me<slide>';
  const makeSession = (items) => new SongSession({
    client: {
      getEvent: async () => ({ id: 'e1', name: 'E', showTwoLines: false, items }),
      presentSlide: async () => true,
    },
  });

  const sMl = makeSession([
    { itemId: 'm1', type: 'lyrics', title: 'ML 1', content: { lyrics: mlLyrics, lyrics2: '' }, source: { songId: null } },
    { itemId: 'm2', type: 'lyrics', title: 'ML 2', content: { lyrics: mlLyrics, lyrics2: '' }, source: { songId: null } },
  ]);
  await sMl.start({ eventId: 'e1', autoSwitch: false });
  assert.equal(sMl.allMalayalam(), true);

  const sMix = makeSession([
    { itemId: 'm1', type: 'lyrics', title: 'ML 1', content: { lyrics: mlLyrics, lyrics2: '' }, source: { songId: null } },
    { itemId: 'e1', type: 'lyrics', title: 'EN 1', content: { lyrics: enLyrics, lyrics2: '' }, source: { songId: null } },
  ]);
  await sMix.start({ eventId: 'e1', autoSwitch: false });
  assert.equal(sMix.allMalayalam(), false);
});

test('tiny 1-word fragments do not trigger single-utterance strong switch or preempt', () => {
  const f = new SongFollower([SONG_A, SONG_B], { twoLines: false, background: [SONG_B] });
  let t = 0;
  const s0 = f.profiles[0].slides[0].lines;
  // Lock on slide 0 using opening lines (not tail line yet)
  f.observe([s0[0], s0[0]], (t += 3));
  f.observe([s0[1], s0[1]], (t += 3));
  assert.equal(f.cur.slide, 0);
  // A tiny fragment from the tail line ("trm" has 3 grams < minPreemptGrams=5) must NOT preempt
  const tinyTail = f.observe(['thram'], (t += 3));
  assert.equal(tinyTail.switched, false);
  assert.equal(f.cur.slide, 0);
  // A tiny 1-word fragment from another stanza ("rks" has 3 grams < minStrongGrams=4) must NOT strong-switch immediately
  const tinyOther = f.observe(['raksha'], (t += 3));
  assert.equal(tinyOther.switched, false);
  assert.equal(f.cur.slide, 0);
});

test('SongSession auto-pauses when VerseVIEW closes/blanks screen and stops polling on stop()', async () => {
  const SongSession = require(path.join(__dirname, '..', 'lib', 'songs', 'songSession.js'));
  let screenOpen = true;
  let statusCalls = 0;
  const states = [];
  const client = {
    getEvent: async () => ({
      id: 'evt_p',
      name: 'Sunday',
      showTwoLines: false,
      items: [
        { itemId: 'i1', type: 'lyrics', title: 'A', content: { lyrics: SONG_A.lyrics, lyrics2: '' }, source: { songId: null } },
      ],
    }),
    presentSlide: async () => true,
    control: async (action) => {
      assert.equal(action, 'status');
      statusCalls++;
      return JSON.stringify(screenOpen ? { content1: 'yeshuve', content2: '' } : { content1: '', content2: '' });
    },
  };
  const session = new SongSession({ client, statusPollMs: 15, statusGraceMs: 0 });
  session.on('state', (s) => states.push(s));
  await session.start({ eventId: 'evt_p', autoSwitch: true });

  const s0 = buildSongProfile(SONG_A, { twoLines: false }).slides[0].lines;
  session.observe([s0[0], s0[0]], 3);
  await new Promise((r) => setTimeout(r, 35));
  assert.equal(session.autoSwitch, true);
  assert.ok(statusCalls >= 1);

  // Simulate operator pressing Esc to close VerseVIEW
  screenOpen = false;
  await new Promise((r) => setTimeout(r, 45));
  assert.equal(session.autoSwitch, false);
  assert.match(session.status().pausedReason || '', /closed/i);

  const callsAfterPause = statusCalls;
  await new Promise((r) => setTimeout(r, 35));
  assert.equal(statusCalls, callsAfterPause);

  // Polling also stops cleanly if stop() is called while still open
  session.setAutoSwitch(true);
  screenOpen = true;
  session.observe([s0[1], s0[1]], 6);
  await new Promise((r) => setImmediate(r));
  session.stop();
  const callsAfterStop = statusCalls;
  await new Promise((r) => setTimeout(r, 35));
  assert.equal(statusCalls, callsAfterStop);
});

test('SongSession.pauseByOperator disables autoSwitch and setAutoSwitch(true) clears pausedReason', async () => {
  const SongSession = require(path.join(__dirname, '..', 'lib', 'songs', 'songSession.js'));
  const session = new SongSession({
    client: {
      getEvent: async () => ({
        id: 'evt_h',
        name: 'Sunday',
        showTwoLines: false,
        items: [{ itemId: 'i1', type: 'lyrics', title: 'A', content: { lyrics: SONG_A.lyrics, lyrics2: '' }, source: { songId: null } }],
      }),
      presentSlide: async () => true,
    },
  });
  await session.start({ eventId: 'evt_h', autoSwitch: true });
  const paused = session.pauseByOperator('Paused by hotkey (Ctrl+Shift+Space)');
  assert.equal(paused.autoSwitch, false);
  assert.equal(paused.pausedReason, 'Paused by hotkey (Ctrl+Shift+Space)');

  const resumed = session.setAutoSwitch(true);
  assert.equal(resumed.autoSwitch, true);
  assert.equal(resumed.pausedReason, null);
});

test('hotkey and panic_pause events pass strict Python->Node and Node->UI schemas', () => {
  const { validatePythonEvent, validateUiEvent } = require(path.join(__dirname, '..', 'lib', 'protocolValidator.js'));
  const pCheck = validatePythonEvent({ type: 'hotkey', action: 'panic_pause' });
  assert.equal(pCheck.ok, true, JSON.stringify(pCheck.errors));
  const uCheck = validateUiEvent({ type: 'panic_pause', reason: 'Paused by hotkey (Ctrl+Shift+Space)' });
  assert.equal(uCheck.ok, true, JSON.stringify(uCheck.errors));
});

test('worship interjections are ignored when locked without disturbing real lyrics', () => {
  const { isWorshipInterjection } = require(path.join(__dirname, '..', 'lib', 'songs', 'songText.js'));
  assert.equal(isWorshipInterjection('Hallelujah! Amen! Sthothram!'), true);
  assert.equal(isWorshipInterjection('Stop praying prarthikkam amen'), true);
  assert.equal(isWorshipInterjection('halleluyya paadidum mahathwam karthanu'), false);

  const f = new SongFollower([SONG_A, SONG_B]);
  const lockEv = f.observe('yeshuve ninte snehathal njan jeevikkum ennennum halleluyya paadidum', 1.0);
  assert.equal(lockEv.songId, SONG_A.id);
  const histBefore = f.history.length;

  const interj1 = f.observe('Hallelujah! Amen! Sthothram!', 3.0);
  assert.equal(interj1.reason, 'interjection');
  assert.equal(interj1.songId, SONG_A.id);
  assert.equal(f.history.length, histBefore);

  const interj2 = f.observe('stop praying prarthikkam hallelujah', 5.0);
  assert.equal(interj2.reason, 'interjection');
  assert.equal(interj2.songId, SONG_A.id);
  assert.equal(f.history.length, histBefore);
});

test('locked song ignores brief noise and requires strong confirmation to switch songs', () => {
  const f = new SongFollower([SONG_A, SONG_B]);
  const lockEv = f.observe('yeshuve ninte snehathal njan jeevikkum ennennum halleluyya paadidum', 1.0);
  assert.equal(lockEv.songId, SONG_A.id);

  // One isolated line of SONG_B must NOT switch away immediately
  const weak1 = f.observe('maanam moodiya raathriyil', 4.0);
  assert.equal(weak1.songId, SONG_A.id);
  // A short noisy fragment still must NOT switch away
  const weak2 = f.observe('vilakku', 6.5);
  assert.equal(weak2.songId, SONG_A.id);

  // Clear singing of SONG_B switches only after several consecutive utterances and once SONG_A is no longer heard
  f.observe('maanam moodiya raathriyil ninte vilakku thelinju vazhi kaanichu thannu nee', 9.0);
  const still = f.observe('kanneer thudachu kaivaalu maanam moodiya raathriyil ninte vilakku thelinju', 11.5);
  assert.equal(still.songId, SONG_A.id);
  f.observe('vazhi kaanichu thannu nee kanneer thudachu kaivaalu maanam moodiya raathriyil', 14.0);
  const sw = f.observe('ninte vilakku thelinju vazhi kaanichu thannu nee kanneer thudachu kaivaalu', 16.5);
  assert.equal(sw.songId, SONG_B.id);
});

test('locked song survives the leader talking over it and the crowd carrying on', () => {
  const f = new SongFollower([SONG_A, SONG_B], { twoLines: false });
  let t = 0;
  for (const l of f.profiles[0].slides[1].lines) f.observe([l, l], (t += 4));
  assert.equal(f.cur.song, 0);
  const before = f.cur.slide;
  // leader: greetings and prayer that match nothing; crowd: the song continues
  for (const talk of ['everyone please welcome our guest speaker tonight', 'praise the lord brothers and sisters amen', 'let us pray together now father we thank you']) {
    const r = f.observe([talk], (t += 4));
    assert.equal(r.songId, SONG_A.id);
    assert.equal(r.switched, false);
  }
  assert.equal(f.cur.slide, before);
  const next = f.profiles[0].slides[2].lines;
  let reachedSlide2 = false;
  for (const l of next) {
    f.observe([l, l], (t += 4));
    if (f.cur.slide === 2) reachedSlide2 = true;
  }
  assert.equal(reachedSlide2, true);
  // After finishing the tail of Stanza 2, Pallavi default anticipates Chorus (slide 0)
  assert.equal(f.cur.slide, 0);
});

test('leader cue: the first line of another verse moves ahead of the crowd', () => {
  const f = new SongFollower([SONG_A, SONG_B], { twoLines: false });
  let t = 0;
  for (const l of f.profiles[0].slides[0].lines.slice(0, 2)) f.observe([l, l], (t += 4));
  assert.equal(f.cur.slide, 0);
  const cue = f.observe(['kaattum kodumkaattum vannaalum'], (t += 4));
  assert.equal(cue.reason, 'cue');
  assert.equal(cue.switched, true);
  assert.equal(cue.slide, 2);
});

test('worship: lets go of a scheduled song when an unscheduled library song is being sung', () => {
  const f = new SongFollower([SONG_A], { twoLines: false, background: [SONG_B] });
  let t = 0;
  for (const l of f.profiles[0].slides[1].lines) f.observe([l, l], (t += 4));
  assert.equal(f.cur && f.cur.song, 0);
  const other = buildSongProfile(SONG_B, { twoLines: false }).slides[0].lines;
  let lost = false;
  for (let k = 0; k < 12 && !lost; k++) {
    for (const l of other) {
      const r = f.observe([l, l], (t += 4));
      if (r.lost) lost = true;
    }
  }
  assert.equal(lost, true);
  assert.equal(f.cur, null);
});

test('SongSuggester: suggests unscheduled song after 3-utterance streak, ignores interjections/tongues/scheduled songs', () => {
  const { SongSuggester } = require(path.join(__dirname, '..', 'lib', 'songs', 'songSuggester.js'));
  const { validateUiEvent } = require(path.join(__dirname, '..', 'lib', 'protocolValidator.js'));
  const lib = [
    { id: 101, subcat: '101', name: 'Song Alpha', lyrics: SONG_A.lyrics, lyrics2: SONG_A.lyrics2 },
    { id: 202, subcat: '202', name: 'Song Beta', lyrics: SONG_B.lyrics, lyrics2: SONG_B.lyrics2 },
  ];
  const sug = new SongSuggester(lib);

  // Interjections and short tongues/prayer fragments never trigger suggestions
  assert.equal(sug.observe(['Hallelujah! Amen! Sthothram!'], 1), null);
  assert.equal(sug.observe(['ra ba sha ka'], 3), null);
  assert.equal(sug.observe(['stop praying praise the lord amen'], 5), null);

  // Singing SONG_B clearly triggers suggestion on 3rd utterance
  const bLines = buildSongProfile(SONG_B, { twoLines: false }).slides[1].lines;
  const r1 = sug.observe([`${bLines[0]} ${bLines[1]}`], 10);
  const r2 = sug.observe([`${bLines[2]} ${bLines[3]}`], 14);
  const r3 = sug.observe([`${bLines[0]} ${bLines[1]} ${bLines[2]}`], 18);
  assert.equal(r1, null);
  assert.equal(r2, null);
  assert.ok(r3 && r3.songId === 202 && r3.number === '202');

  // If song 202 is already scheduled (excluded), it must not be suggested
  sug.reset();
  const excludeSongIds = new Set(['202']);
  assert.equal(sug.observe([`${bLines[0]} ${bLines[1]}`], 30, { excludeSongIds }), null);
  assert.equal(sug.observe([`${bLines[2]} ${bLines[3]}`], 34, { excludeSongIds }), null);
  assert.equal(sug.observe([`${bLines[0]} ${bLines[1]} ${bLines[2]}`], 38, { excludeSongIds }), null);

  // Worship state payload with suggestion passes strict UI schema validation
  const check = validateUiEvent({
    type: 'worship',
    worship: { active: true, autoSwitch: false, songs: [], current: null, suggestion: r3, error: null },
  });
  assert.equal(check.ok, true, JSON.stringify(check.errors));
});

test('Pallavi default: Stanza 1 immediately anticipates Chorus, and 2-line single-utterance tail preempts cleanly', () => {
  const s = song(
    99,
    slide('pallavi first line alpha', 'pallavi second line beta'),
    slide('1 stanza one line gamma', 'stanza one ending delta'),
    slide('2 stanza two line epsilon', 'stanza two ending zeta')
  );
  const f = new SongFollower([s], { twoLines: true });
  let t = 0;
  // Lock on Chorus (slide 0), finish both lines in one utterance -> anticipates Stanza 1 (slide 1)
  const r0 = f.observe(['pallavi first line alpha'], (t += 3));
  assert.equal(r0.slide, 0);
  const pre1 = f.observe(['pallavi first line alpha pallavi second line beta'], (t += 3));
  assert.equal(pre1.switched, true);
  assert.equal(pre1.reason, 'preempt');
  assert.equal(pre1.slide, 1);

  // Confirm Stanza 1 and finish both lines in one utterance -> immediately anticipates Chorus (slide 0), NOT Stanza 2!
  const conf1 = f.observe(['stanza one line gamma'], (t += 3));
  assert.equal(conf1.reason, 'preempt confirmed');
  const preChorus = f.observe(['stanza one line gamma stanza one ending delta'], (t += 3));
  assert.equal(preChorus.switched, true);
  assert.equal(preChorus.reason, 'preempt');
  assert.equal(preChorus.slide, 0);

  // Strophic hymn where slide 0 starts with "1 " and trailing unnumbered tag slides exist (#1602 archetype):
  // NO slide is marked isChorus, so Stanza 1 advances sequentially to Stanza 2 (slide 1), never to the trailing tag.
  const strophic = song(
    1602,
    slide('1 krooshil kandu njaan nin snehatthe', 'pakaram enthu nalkum njaanini alpha'),
    slide('2 srishtikalil njaan kandu karaviruthe', 'pakaram enthu nalkum njaanini beta'),
    slide('pakaram enthu nalkum njaanini alpha', 'hyadayam poonnamaay nalkunnu naathhane')
  );
  const prof = buildSongProfile(strophic, { twoLines: false });
  assert.equal(prof.slides.some((sl) => sl.isChorus), false);
});


test('Bundle B: split-verse Part A -> Part B guard advances instead of premature Chorus jump', () => {
  const splitSong = {
    id: 901,
    title: 'Split Verse Song',
    lyrics:
      'Pallavi choriyum anugraham<BR>paadidum njaan enneshuve<slide>' +
      '1 Daivathin sneham kaanumpol<BR>hridayam thurannu sthuthikkumbol<slide>' +
      'Enkilum koode nadakkum naathan<BR>kai vidilla orikkalum<slide>' +
      '2 Nithya jeevan nalkum daivam<BR>ennum en koode undu<slide>',
  };
  const f = new SongFollower([splitSong], { twoLines: false });
  // Lock on slide 1 (Part A of Stanza 1, ends with "-umbol")
  const r1 = f.observe('daivathin sneham kaanumpol hridayam thurannu sthuthikkumbol', 1.0);
  assert.equal(r1.songId, 901);
  assert.equal(r1.slide, 1);
  // Next slide must be 2 (Part B starting with "Enkilum"), NOT Chorus slide 0!
  assert.equal(f._predictNextSlide(0, 1), 2);
  // After Part B (slide 2), next slide returns to Chorus (slide 0)
  assert.equal(f._predictNextSlide(0, 2), 0);
});

test('Bundle B: Operator Wins Command-9 cooldown ignores own advance (1.5s grace) and holds on manual override', async () => {
  const SongSession = require(path.join(__dirname, '..', 'lib', 'songs', 'songSession.js'));
  let pollPayload = JSON.stringify({ content1: 'yeshuve ninte snehathal', content2: 'njan jeevikkum ennennum' });
  let presented = [];
  const mockClient = {
    async getEvent() {
      return {
        id: 'ev1',
        name: 'Sunday',
        showTwoLines: false,
        items: [{ itemId: 'it1', type: 'lyrics', active: true, title: 'Yeshuve', source: { songId: 10 }, content: { lyrics: SONG_A.lyrics } }],
      };
    },
    async presentSlide(evId, itemId, slide) {
      presented.push(slide);
    },
    async control(action) {
      if (action === 'status') return pollPayload;
      return '';
    },
  };
  const session = new SongSession({ client: mockClient, statusPollMs: 5000, statusGraceMs: 0, operatorHoldMs: 5000 });
  await session.start({ eventId: 'ev1', autoSwitch: true });
  session.observe('yeshuve ninte snehathal njan jeevikkum ennennum halleluyya paadidum', 1.0);
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(presented.length, 1);

  // First poll establishes baseline after our own advance (must NOT trigger operator hold)
  await session._checkVerseViewStatus();
  assert.equal(session.operatorHoldUntil, 0);

  // Operator manually changes VerseVIEW to Stanza 1 ("paapam neekki")
  pollPayload = JSON.stringify({ content1: 'paapam neekki raksha thannu', content2: 'krupayaal njan rekshappedum' });
  await session._checkVerseViewStatus();
  assert.ok(session.operatorHoldUntil > Date.now(), 'Expected operatorHoldUntil cooldown');

  // While in cooldown, a slide switch must NOT call presentSlide
  const beforeCount = presented.length;
  session.observe('shaanthi thanna naathaa ninne vaazhthidunnu', 5.0);
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(presented.length, beforeCount);
  session.stop();
});

test('Bundle B: prayer HOLD checks active song lyrics before suppressing SongSuggester', async () => {
  const SongSession = require(path.join(__dirname, '..', 'lib', 'songs', 'songSession.js'));
  const songWithAaraadhikkaam = {
    id: 77,
    title: 'Aaraadhikkaam',
    lyrics: 'nammukku aaraadhikkaam daivathine<BR>halleluyya paadidaam<slide>1 sthuthikkam ennum<BR>mahathwam nalkam<slide>',
  };
  const session = new SongSession({ client: { async getEvent() { return { id: 'e', items: [{ itemId: 'i', type: 'lyrics', active: true, title: 'Aaraadhikkaam', source: { songId: 77 }, content: { lyrics: songWithAaraadhikkaam.lyrics } }] }; } } });
  await session.start({ eventId: 'e', autoSwitch: false });
  session.observe('nammukku aaraadhikkaam daivathine halleluyya paadidaam', 1.0);
  // "aaraadhikkaam" IS in active song lyrics -> must NOT set suggester hold
  session.observe('aaraadhikkaam', 3.0);
  assert.ok(session._suggesterHoldUntil < 0);
  // "kannukal adachu" is NOT in active song lyrics -> MUST set suggester hold
  session.observe('kannukal adachu', 5.0);
  assert.ok(session._suggesterHoldUntil >= 14.0);
  session.stop();
});


test('detectChorusGroups: verse-first Slide 1 Chorus (#545/#1943), explicit labels, and strophic preservation (#1602)', () => {
  const { detectChorusGroups } = require(path.join(__dirname, '..', 'lib', 'songs', 'songText.js'));
  // Verse-first (#545/#1943 style): 1 -> unnumbered Chorus -> 2 -> 3
  const verseFirst = ['1 Daaveede polennum<BR>halleluyya', 'Swarggeeya theeyaal<BR>raajaavinennum', '2 Aaraadhippaan vere', '3 Angente upanidhi'];
  assert.deepEqual([...detectChorusGroups(verseFirst)], [1]);

  // Explicit label
  const labeled = ['1 Verse one', 'Pallavi: En Yeshuve', '2 Verse two'];
  assert.deepEqual([...detectChorusGroups(labeled)], [1]);

  // 2-slide Pallavi + Anupallavi
  const twoSlide = ['En Yeshuve line 1', 'Ninte sneham line 2', '1 Charanam one', '2 Charanam two'];
  assert.deepEqual([...detectChorusGroups(twoSlide)], [0, 1]);

  // Strophic hymn (#1602): 1, 2, 3 + trailing tag slides -> empty set
  const strophic = ['1 Krushil kandu', '2 Stanza two', '3 Stanza three', 'Pakaram enthu nalkum'];
  assert.equal(detectChorusGroups(strophic).size, 0);
});


test('SongFollower learnedRepeat2x: holds on Pass 1 tail and preempts cleanly on Pass 2 tail', () => {
  const f = new SongFollower([SONG_A], { twoLines: false });
  // Lock on slide 0 (Chorus)
  f.observe('yeshuve ninte snehathal njan jeevikkum ennennum', 1.0);
  // Preempt to slide 1 on tail of slide 0
  const p1 = f.observe('halleluyya paadidum sthothram sthothram', 4.0);
  assert.equal(p1.reason, 'preempt');
  assert.equal(p1.slide, 1);
  // Congregation repeats slide 0 (Pass 2) -> preempt correction learns 2x repeat cadence!
  f.observe('yeshuve ninte snehathal njan jeevikkum ennennum halleluyya paadidum', 8.0);
  assert.equal(f.learnedRepeat2x, true);
  assert.equal(f.cur.slide, 0);
  // Move to slide 1 (Stanza 1)
  f.observe('karthaave nee ente rakshakan marubhoomiyil ente thanal kaividaathe nadathunnavan', 14.0);
  assert.equal(f.cur.slide, 1);
  // On Pass 1 tail of slide 1, learnedRepeat2x holds instead of flipping early!
  const hold = f.observe('ente balam ente kotta', 17.0);
  assert.equal(hold.reason, 'repeat 2x hold');
  assert.equal(hold.switched, false);
  assert.equal(f.cur.slide, 1);
  // Congregation starts Pass 2 (head of slide 1), then reaches tail -> preempts to Chorus (slide 0)!
  f.observe('karthaave nee ente rakshakan marubhoomiyil ente thanal', 21.0);
  assert.equal(f.slidePassCount, 2);
  const p2 = f.observe('ente balam ente kotta', 24.0);
  assert.equal(p2.reason, 'preempt');
  assert.equal(p2.switched, true);
  assert.equal(p2.slide, 0);
});

test('SongFollower lost requires the SAME unscheduled background song to keep winning', () => {
  const bg1 = song(301, 'BG One', 'alpha beta gamma delta epsilon zeta eta theta<slide>');
  const bg2 = song(302, 'BG Two', 'kappa lambda mu nu xi omicron pi rho sigma<slide>');
  const f = new SongFollower([SONG_A], { twoLines: false, background: [bg1, bg2] });
  const aChorus = buildSongProfile(SONG_A, { twoLines: false }).slides[0].lines;
  let t = 0;
  for (const l of aChorus) f.observe([l, l], (t += 4));
  assert.equal(f.cur && f.cur.song, 0);
  // Alternate between two DIFFERENT background songs -> must NOT drop the lock
  let lost = false;
  for (let k = 0; k < 6; k++) {
    const r = f.observe([k % 2 === 0 ? 'alpha beta gamma delta epsilon' : 'kappa lambda mu nu xi omicron'], (t += 6));
    if (r.lost) lost = true;
  }
  assert.equal(lost, false);
  assert.ok(f.cur && f.cur.song === 0);
});

test('SongFollower multi-engine observe does not let a noisy engine dilute a clean engine', () => {
  const f = new SongFollower([SONG_A], { twoLines: false });
  const clean = 'yeshuve ninte snehathal njan jeevikkum ennennum halleluyya';
  const noisy = 'zzqxx mmvkk ppwwrr bbgghh jjttdd kkffll ssccnn vvbbmm';
  const r = f.observe([clean, noisy], 4.0);
  assert.equal(r.switched, true);
  assert.equal(r.song, 0);
  assert.equal(r.slide, 0);
  assert.ok(r.confidence >= 0.40, `Expected un-diluted confidence >= 0.40, got ${r.confidence}`);
});

test('SongCtcTracker locks on sustained UV z-score peak, follows Pallavi/stanza progression without pre-chorus dip, rejects prayer, and exits on vamp', () => {
  const { SongCtcTracker } = require(path.join(__dirname, '..', 'lib', 'songs', 'songCtcTracker.js'));
  const songs = [
    {
      songId: 100,
      itemId: 'i1',
      title: 'Song One',
      slides: [
        { index: 0, group: 0, isChorus: false },
        { index: 1, group: 1, isChorus: true },
        { index: 2, group: 2, isChorus: false },
        { index: 3, group: 2, isChorus: false },
        { index: 4, group: 3, isChorus: false },
      ],
    },
    {
      songId: 200,
      itemId: 'i2',
      title: 'Song Two',
      slides: [
        { index: 0, group: 0, isChorus: true },
        { index: 1, group: 1, isChorus: false },
      ],
    },
  ];
  const makeScores = (song, slide, uvVal = 1.0, bpVal = 0.0, bias = 0.0) => {
    const out = [];
    songs.forEach((p, si) => {
      p.slides.forEach((sl) => {
        out.push({
          song: si,
          slide: sl.index,
          uv: si === song && sl.index === slide ? uvVal : 0.0,
          bp: si === song && sl.index === slide ? bpVal : 0.0,
          bias,
        });
      });
    });
    return out;
  };
  const tr = new SongCtcTracker(songs);
  // Dense spoken prayer on either uvBlank OR bpBlank must never lock even with a huge score
  assert.equal(tr.observe(makeScores(0, 1, 1.5, 1.5), { uvBlank: 0.68, bpBlank: 0.65, usedUvr: true }, 4).switched, false);
  assert.equal(tr.observe(makeScores(0, 1, 1.5, 1.5), { uvBlank: 0.93, bpBlank: 0.59, usedUvr: true }, 8).switched, false);
  // Spoken sermon (uvBlank ~= bpBlank <= 0.85, raw < 2.35) must never lock even with high z-score
  assert.equal(tr.observe(makeScores(0, 1, 1.8, 1.8), { uvBlank: 0.80, bpBlank: 0.80, usedUvr: true }, 10).switched, false);
  assert.equal(tr.observe(makeScores(0, 1, 1.8, 1.8), { uvBlank: 0.80, bpBlank: 0.80, usedUvr: true }, 11).switched, false);
  // Unscheduled song noise (z high, but raw < lockRawMin 1.35) must never lock
  assert.equal(tr.observe(makeScores(0, 1, 1.1, 0.4), { uvBlank: 0.90, bpBlank: 0.84, usedUvr: true }, 11.5).switched, false);
  assert.equal(tr.observe(makeScores(0, 1, 1.1, 0.4), { uvBlank: 0.90, bpBlank: 0.84, usedUvr: true }, 11.8).switched, false);
  assert.equal(tr.cur, null);
  // 2 consecutive singing hops lock cleanly onto Song One slide 1 (Chorus, group 1)
  assert.equal(tr.observe(makeScores(0, 1, 1.6, 0.2), { uvBlank: 0.90, bpBlank: 0.84, usedUvr: true }, 12).switched, false);
  const lk = tr.observe(makeScores(0, 1, 1.6, 0.2), { uvBlank: 0.90, bpBlank: 0.84, usedUvr: true }, 16);
  assert.equal(lk.switched, true);
  assert.equal(lk.song, 0);
  assert.equal(lk.slide, 1);
  // Calibrated confidence is monotonic in raw score-minus-bias
  assert.ok(lk.confidence >= 0.76 && lk.confidence <= 0.88, `Expected calibrated confidence 0.76..0.88 for raw=1.6, got ${lk.confidence}`);
  // After locking on Chorus (group 1) in a pre-chorus song (#2364 layout), stanza 2 (slide 2, group 2)
  // must beat pre-chorus slide 0 (group 0) when acoustic evidence favors slide 2.
  const makePair = (hi, lo) => songs.flatMap((p, si) => p.slides.map((sl) => ({
    song: si,
    slide: sl.index,
    uv: si === 0 && sl.index === hi ? 1.6 : (si === 0 && sl.index === lo ? 0.55 : 0.0),
    bp: si === 0 && sl.index === hi ? 1.6 : (si === 0 && sl.index === lo ? 0.55 : 0.0),
    bias: 0.0,
  })));
  const s2a = tr.observe(makePair(2, 0), { uvBlank: 0.90, bpBlank: 0.84, usedUvr: true }, 24);
  assert.equal(s2a.slide, 2);
  const s2b = tr.observe(makeScores(0, 3, 1.6, 0.2), { uvBlank: 0.90, bpBlank: 0.84, usedUvr: true }, 32);
  assert.equal(s2b.slide, 3);
  const pal = tr.observe(makeScores(0, 1, 1.6, 0.2), { uvBlank: 0.90, bpBlank: 0.84, usedUvr: true }, 40);
  assert.equal(pal.slide, 1);
  // Operator override reanchor updates state immediately
  assert.equal(tr.reanchor(0, 4, 44), true);
  assert.equal(tr.cur.slide, 4);
  // Extended vamp/silence exits cleanly after exitAfterSec (28 s)
  const flat = makeScores(0, 1, 0.05, 0.02);
  assert.equal(tr.observe(flat, { uvBlank: 0.97, bpBlank: 0.82, usedUvr: true }, 60).lost || false, false);
  const ex = tr.observe(flat, { uvBlank: 0.97, bpBlank: 0.82, usedUvr: true }, 76);
  assert.equal(ex.lost, true);
  assert.equal(tr.cur, null);
  // High-reverb singing (#2813 profile: uvBlank 0.96, bpBlank 0.88) and clean solo bandpass peak lock Song Two
  tr.observe(makeScores(1, 1, 0.05, 1.8), { uvBlank: 0.96, bpBlank: 0.88, usedUvr: true }, 80);
  const lk2 = tr.observe(makeScores(1, 1, 0.05, 1.8), { uvBlank: 0.96, bpBlank: 0.88, usedUvr: true }, 84);
  assert.equal(lk2.switched, true);
  assert.equal(lk2.song, 1);
  assert.equal(lk2.slide, 1);
  assert.ok(lk2.confidence >= 0.80, `Expected high calibrated confidence for raw=1.8, got ${lk2.confidence}`);
});

test('SongCtcTracker v5: time-scaled lockMinSec, asymmetric far-jump hysteresis, and capped off-slide baseline', () => {
  const { SongCtcTracker } = require(path.join(__dirname, '..', 'lib', 'songs', 'songCtcTracker.js'));
  const songs = [
    {
      songId: 100,
      itemId: 'i1',
      title: 'Heavy Band Song',
      slides: [
        { index: 0, group: 0, isChorus: true },
        { index: 1, group: 0, isChorus: true },
        { index: 2, group: 1, isChorus: false },
        { index: 3, group: 1, isChorus: false },
        { index: 4, group: 2, isChorus: false },
      ],
    },
    {
      songId: 200,
      itemId: 'i2',
      title: 'Other Song',
      slides: [
        { index: 0, group: 0, isChorus: true },
        { index: 1, group: 1, isChorus: false },
        { index: 2, group: 2, isChorus: false },
      ],
    },
  ];
  const make = (scoresMap) => songs.flatMap((p, si) => p.slides.map((sl) => ({
    song: si,
    slide: sl.index,
    uv: scoresMap[`${si}:${sl.index}`] ?? 0.0,
    bp: scoresMap[`${si}:${sl.index}`] ?? 0.0,
    bias: 0.0,
  })));
  const meta = { uvBlank: 0.92, bpBlank: 0.82, usedUvr: true };
  const tr = new SongCtcTracker(songs);

  // At hop=2s, 2 hops (dt=2s < lockMinSec=4s) must NOT lock yet; 3rd hop at t=14s (elapsed=4s) locks cleanly.
  assert.equal(tr.observe(make({ '0:0': 1.6 }), meta, 10).switched, false);
  assert.equal(tr.observe(make({ '0:0': 1.6 }), meta, 12).switched, false);
  const lk = tr.observe(make({ '0:0': 1.6 }), meta, 14);
  assert.equal(lk.switched, true);
  assert.equal(lk.slide, 0);

  // Expected forward transition (0 -> 1) switches snappily on the first hop after minDwellSec (2s)
  const nx = tr.observe(make({ '0:1': 1.5, '0:0': 0.2 }), meta, 16);
  assert.equal(nx.switched, true);
  assert.equal(nx.slide, 1);

  // Unexpected jump (1 -> 4) with moderate margin is held for farConfirmSec (4s) then commits when sustained
  // (raise farZBonus so the test exercises the sustained-time gate directly rather than the high-z shortcut)
  const trFar = new SongCtcTracker(songs, { farZBonus: 2.5 });
  trFar.observe(make({ '0:0': 1.6 }), meta, 10);
  trFar.observe(make({ '0:0': 1.6 }), meta, 14);
  const farJump = make({ '0:4': 1.7, '0:0': 0.0 });
  const f1 = trFar.observe(farJump, meta, 18);
  assert.equal(f1.switched, false, 'Unexpected far jump must wait for farConfirmSec');
  assert.equal(f1.slide, 0);
  assert.equal(trFar.observe(farJump, meta, 20).switched, false);
  const f3 = trFar.observe(farJump, meta, 22);
  assert.equal(f3.switched, true);
  assert.equal(f3.slide, 4);
  // Overwhelming far jump (4 -> 0) with default farZBonus bypasses farConfirmSec immediately
  const bigJump = tr.observe(make({ '0:0': 1.8, '0:1': 0.0 }), meta, 20);
  assert.equal(bigJump.switched, true);
  assert.equal(bigJump.slide, 0);

  // Off-slide baseline builds up for non-active slides and reduces persistent residual bias without suppressing active slide
  const tr2 = new SongCtcTracker(songs);
  tr2.observe(make({ '0:0': 1.6 }), meta, 0);
  tr2.observe(make({ '0:0': 1.6 }), meta, 4);
  assert.equal(tr2.cur.slide, 0);
  // While locked on slide 0, slide 3 consistently has +0.35 residual bias (still < slide 0)
  for (let i = 1; i <= 8; i++) {
    tr2.observe(make({ '0:0': 1.4, '0:3': 0.35 }), meta, 4 + i * 2);
  }
  assert.equal(tr2.cur.slide, 0);
  assert.equal(tr2.offHist.has('0:uv:0'), false, 'Active slide must never be added to its own off-slide baseline');
  assert.ok((tr2.offHist.get('0:uv:3') || []).length >= 4, 'Inactive high-bias slide should accumulate off-slide history');
});

test('SongCtcTracker v6: dry-solo reading exit gate, evidence-gated visitedGroups, and dual-head tracking', () => {
  const { SongCtcTracker } = require(path.join(__dirname, '..', 'lib', 'songs', 'songCtcTracker.js'));
  const songs = [
    {
      songId: 100,
      itemId: 'i1',
      title: 'Solo Song',
      slides: [
        { index: 0, group: 0, isChorus: true },
        { index: 1, group: 0, isChorus: true },
        { index: 2, group: 1, isChorus: false },
        { index: 3, group: 2, isChorus: false },
      ],
    },
    {
      songId: 200,
      itemId: 'i2',
      title: 'Other Song',
      slides: [
        { index: 0, group: 0, isChorus: true },
        { index: 1, group: 1, isChorus: false },
        { index: 2, group: 2, isChorus: false },
      ],
    },
  ];
  const make = (scoresMap, trkMap = null) => songs.flatMap((p, si) => p.slides.map((sl) => ({
    song: si,
    slide: sl.index,
    uv: scoresMap[`${si}:${sl.index}`] ?? 0.0,
    bp: scoresMap[`${si}:${sl.index}`] ?? 0.0,
    bias: 0.0,
    ...(trkMap ? { trkUv: trkMap[`${si}:${sl.index}`] ?? 0.0, trkBp: trkMap[`${si}:${sl.index}`] ?? 0.0, trkBias: 0.0 } : {}),
  })));

  // 1. Dry solo singing (peak varDb=+16 dB) crashing to spoken reading (varDb=-22, dBlk=+0.17, bpBlank=0.79)
  // must exit cleanly after 2 consecutive hops (#2364 -> Psalm 96).
  const trSolo = new SongCtcTracker(songs);
  trSolo.observe(make({ '0:0': 1.8 }), { uvBlank: 0.90, bpBlank: 0.89, usedUvr: true, varDb: 16.0 }, 0);
  trSolo.observe(make({ '0:0': 1.8 }), { uvBlank: 0.90, bpBlank: 0.89, usedUvr: true, varDb: 16.5 }, 4);
  assert.equal(trSolo.cur.slide, 0);
  trSolo.observe(make({ '0:0': 1.8 }), { uvBlank: 0.90, bpBlank: 0.89, usedUvr: true, varDb: 17.0 }, 8);
  const r1 = trSolo.observe(make({ '0:0': 0.9 }), { uvBlank: 0.96, bpBlank: 0.79, usedUvr: true, varDb: -22.0 }, 10);
  assert.equal(r1.lost || false, false, 'Reading exit requires 2 consecutive hops');
  const r2 = trSolo.observe(make({ '0:0': 0.9 }), { uvBlank: 0.96, bpBlank: 0.79, usedUvr: true, varDb: -23.0 }, 12);
  assert.equal(r2.lost, true);
  assert.equal(r2.reason, 'reading exit');
  assert.equal(trSolo.cur, null);
  // Subsequent UVR-killed dry speech (varDb=-33 dB, dBlk=+0.15, bpBlank=0.78) must NOT re-lock
  trSolo.observe(make({ '1:0': 1.8 }), { uvBlank: 0.93, bpBlank: 0.78, usedUvr: true, varDb: -33.0 }, 16);
  const noRelock = trSolo.observe(make({ '1:0': 1.8 }), { uvBlank: 0.93, bpBlank: 0.78, usedUvr: true, varDb: -34.0 }, 20);
  assert.equal(noRelock.switched, false);
  assert.equal(trSolo.cur, null);

  // 2. Heavy-band singing (peak varDb=-5 dB, never > +10 dB) dipping to -22 dB must NOT trigger reading exit.
  const trBand = new SongCtcTracker(songs);
  trBand.observe(make({ '0:0': 1.8 }), { uvBlank: 0.91, bpBlank: 0.80, usedUvr: true, varDb: -5.0 }, 0);
  trBand.observe(make({ '0:0': 1.8 }), { uvBlank: 0.91, bpBlank: 0.80, usedUvr: true, varDb: -4.0 }, 4);
  trBand.observe(make({ '0:0': 1.0 }), { uvBlank: 0.95, bpBlank: 0.79, usedUvr: true, varDb: -22.0 }, 6);
  const hb = trBand.observe(make({ '0:0': 1.0 }), { uvBlank: 0.95, bpBlank: 0.79, usedUvr: true, varDb: -22.0 }, 8);
  assert.equal(hb.lost || false, false);
  assert.equal(trBand.cur.song, 0);

  // 3. evGate delays committing a stanza group to visitedGroups until held for visDwellSec (6 s)
  const trEv = new SongCtcTracker(songs, { pFar: 0.0 });
  trEv.observe(make({ '0:0': 1.8 }), { uvBlank: 0.92, bpBlank: 0.82, usedUvr: true }, 0);
  trEv.observe(make({ '0:0': 1.8 }), { uvBlank: 0.92, bpBlank: 0.82, usedUvr: true }, 4);
  trEv.observe(make({ '0:3': 2.2 }), { uvBlank: 0.92, bpBlank: 0.82, usedUvr: true }, 6);
  assert.equal(trEv.cur.slide, 3);
  assert.equal(trEv.visitedGroups.has(2), false, 'Transient hop must not immediately poison visitedGroups');
  trEv.observe(make({ '0:3': 1.5 }), { uvBlank: 0.92, bpBlank: 0.82, usedUvr: true }, 12.5);
  assert.equal(trEv.visitedGroups.has(2), true, 'Sustained >= 6s dwell should commit visitedGroups');

  // 4. Dual-head heavy-band tracking uses trkUv/trkBp (keeping primary head for lock/hold)
  const trDual = new SongCtcTracker(songs);
  trDual.observe(make({ '0:0': 1.8 }, { '0:0': 1.2 }), { uvBlank: 0.92, bpBlank: 0.82, usedUvr: true }, 0);
  trDual.observe(make({ '0:0': 1.8 }, { '0:0': 1.2 }), { uvBlank: 0.92, bpBlank: 0.82, usedUvr: true }, 4);
  // Primary head still favors 0:0, while dual-head trkUv/trkBp clearly favors expected forward 0:1
  const sw = trDual.observe(make({ '0:0': 1.4, '0:1': 0.2 }, { '0:0': 0.1, '0:1': 1.5 }), { uvBlank: 0.92, bpBlank: 0.82, usedUvr: true }, 6);
  assert.equal(sw.switched, true);
  assert.equal(sw.slide, 1);

  // 5. lockCont: 2 strong hops + 1 softer continuation hop completes lockMinSec=4.0 (#2523 profile),
  // whereas a single softer hop without 2 prior strong hops must NOT start a lock streak.
  const trCont = new SongCtcTracker(songs);
  assert.equal(trCont.observe(make({ '0:0': 1.30 }), { uvBlank: 0.90, bpBlank: 0.84, usedUvr: true }, 10).switched, false);
  assert.equal(trCont.lockCand, null);
  assert.equal(trCont.observe(make({ '0:0': 1.45 }), { uvBlank: 0.90, bpBlank: 0.84, usedUvr: true }, 12).switched, false);
  assert.equal(trCont.observe(make({ '0:0': 1.42 }), { uvBlank: 0.90, bpBlank: 0.84, usedUvr: true }, 14).switched, false);
  const lkCont = trCont.observe(make({ '0:0': 1.32 }), { uvBlank: 0.90, bpBlank: 0.84, usedUvr: true }, 16);
  assert.equal(lkCont.switched, true);
  assert.equal(lkCont.slide, 0);
});

test('MutualKnnLogBand: mutual-kNN diffuses votes, propagates operator reanchor, and uvSeqId guards stale offHist', () => {
  const { MutualKnnLogBand } = require(path.join(__dirname, '..', 'lib', 'songs', 'logBandDiffusion.js'));
  // Synthetic 2-section repeating pattern (A repeats at t=0..12s and t=24..36s; B in between)
  const makeVec = (seed) => {
    const out = new Array(24);
    for (let b = 0; b < 24; b++) out[b] = Math.sin(seed * 0.7 + b * 0.55) + 0.3 * Math.cos(seed * 1.1 - b * 0.3);
    return out;
  };
  const mk = new MutualKnnLogBand(4, [true, false, false, false], { diffuseEvery: 1 });
  let lastIdx = -1;
  for (let i = 0; i < 80; i++) {
    const phase = (i < 24 || (i >= 48 && i < 72)) ? (i % 24) : (100 + (i - 24));
    const fi = mk.addFrame(i * 0.5, makeVec(phase));
    if (fi >= 0) lastIdx = fi;
  }
  assert.ok(lastIdx >= 50);
  // Operator taps slide 2 during the first A segment (~10 s) -> broadcasts to repeating A at t=30..36s
  assert.equal(mk.reanchor(10.0, 2), true);
  const q = mk.query(lastIdx, { scale: 0.45, maxBonus: 1.5, reanchorBonus: 2.5 });
  assert.ok(q !== null, 'Expected mutual-kNN match against repeating segment');
  assert.equal(q.slideK, 2);
  assert.equal(q.clamped, true);
  assert.ok(q.bonus[2] > q.bonus[1], 'Reanchored slide bonus must exceed un-clamped stanza');
  assert.ok(mk.excl !== null && mk.excl.some((v) => v < 0), 'Stanza mutual exclusion must penalize dissimilar frames');

  // uvSeqId guard in SongCtcTracker freezes offHist writes when async UVR has not advanced
  const { SongCtcTracker } = require(path.join(__dirname, '..', 'lib', 'songs', 'songCtcTracker.js'));
  const songs = [
    { songId: 1, itemId: 'i1', title: 'S1', slides: [{ index: 0, group: 0, isChorus: true }, { index: 1, group: 1, isChorus: false }, { index: 2, group: 2, isChorus: false }] },
    { songId: 2, itemId: 'i2', title: 'S2', slides: [{ index: 0, group: 0, isChorus: true }, { index: 1, group: 1, isChorus: false }, { index: 2, group: 2, isChorus: false }, { index: 3, group: 3, isChorus: false }] },
  ];
  const mkScores = (uv0, bp0, uv1 = 0.2, bp1 = 0.2) => [
    { song: 0, slide: 0, uv: uv0, bp: bp0, bias: 0, trkUv: uv0, trkBp: bp0, trkBias: 0 },
    { song: 0, slide: 1, uv: uv1, bp: bp1, bias: 0, trkUv: uv1, trkBp: bp1, trkBias: 0 },
    { song: 0, slide: 2, uv: 0.0, bp: 0.0, bias: 0, trkUv: 0.0, trkBp: 0.0, trkBias: 0 },
    { song: 1, slide: 0, uv: 0.0, bp: 0.0, bias: 0, trkUv: 0.0, trkBp: 0.0, trkBias: 0 },
    { song: 1, slide: 1, uv: 0.0, bp: 0.0, bias: 0, trkUv: 0.0, trkBp: 0.0, trkBias: 0 },
    { song: 1, slide: 2, uv: 0.0, bp: 0.0, bias: 0, trkUv: 0.0, trkBp: 0.0, trkBias: 0 },
    { song: 1, slide: 3, uv: 0.0, bp: 0.0, bias: 0, trkUv: 0.0, trkBp: 0.0, trkBias: 0 },
  ];
  const tr = new SongCtcTracker(songs);
  tr.observe(mkScores(1.6, 1.5), { uvBlank: 0.91, bpBlank: 0.80, usedUvr: true, uvSeqId: 1 }, 0);
  tr.observe(mkScores(1.6, 1.5), { uvBlank: 0.91, bpBlank: 0.80, usedUvr: true, uvSeqId: 2 }, 4);
  assert.ok(tr.cur && tr.cur.song === 0);
  const lenBefore = (tr.offHist.get('0:uv:1') || []).length;
  // Same uvSeqId=2 in heavy-band mode -> uvPending freezes offHist writes
  tr.observe(mkScores(1.6, 1.5, 0.9, 0.9), { uvBlank: 0.91, bpBlank: 0.80, usedUvr: true, uvSeqId: 2 }, 5.5);
  assert.equal((tr.offHist.get('0:uv:1') || []).length, lenBefore);
  // New uvSeqId=3 resumes authoritative offHist writes
  tr.observe(mkScores(1.6, 1.5, 0.4, 0.4), { uvBlank: 0.91, bpBlank: 0.80, usedUvr: true, uvSeqId: 3 }, 7.0);
  assert.equal((tr.offHist.get('0:uv:1') || []).length, lenBefore + 1);
});

test('SongCtcTracker rc.12: uvBlank>0.985 BP fallback, uvCadence bypass, stale onUv zeroing, and readExit preservation', () => {
  const { SongCtcTracker } = require(path.join(__dirname, '..', 'lib', 'songs', 'songCtcTracker.js'));
  const songs = [
    { songId: 1, itemId: 'i1', title: 'S1', slides: [{ index: 0, group: 0, isChorus: true }, { index: 1, group: 1, isChorus: false }, { index: 2, group: 2, isChorus: false }] },
    { songId: 2, itemId: 'i2', title: 'S2', slides: [{ index: 0, group: 0, isChorus: true }, { index: 1, group: 1, isChorus: false }, { index: 2, group: 2, isChorus: false }, { index: 3, group: 3, isChorus: false }] },
  ];
  const mk = (bp0, uv0 = -0.35, on0Uv = -0.5, on0Bp = 0.8) => [
    { song: 0, slide: 0, uv: uv0, bp: bp0, bias: 0, trkUv: uv0, trkBp: bp0, trkBias: 0, onUv: on0Uv, onBp: on0Bp, onBias: 0 },
    { song: 0, slide: 1, uv: -0.35, bp: 0.1, bias: 0, trkUv: -0.35, trkBp: 0.1, trkBias: 0, onUv: 0.0, onBp: 0.0, onBias: 0 },
    { song: 0, slide: 2, uv: -0.35, bp: 0.0, bias: 0, trkUv: -0.35, trkBp: 0.0, trkBias: 0, onUv: 0.0, onBp: 0.0, onBias: 0 },
    { song: 1, slide: 0, uv: -0.35, bp: 0.0, bias: 0, trkUv: -0.35, trkBp: 0.0, trkBias: 0, onUv: 0.0, onBp: 0.0, onBias: 0 },
    { song: 1, slide: 1, uv: -0.35, bp: 0.0, bias: 0, trkUv: -0.35, trkBp: 0.0, trkBias: 0, onUv: 0.0, onBp: 0.0, onBias: 0 },
    { song: 1, slide: 2, uv: -0.35, bp: 0.0, bias: 0, trkUv: -0.35, trkBp: 0.0, trkBias: 0, onUv: 0.0, onBp: 0.0, onBias: 0 },
    { song: 1, slide: 3, uv: -0.35, bp: 0.0, bias: 0, trkUv: -0.35, trkBp: 0.0, trkBias: 0, onUv: 0.0, onBp: 0.0, onBias: 0 },
  ];

  // 1. uvBlank > 0.985 with singing bpBlank=0.84 falls back cleanly to BP (uvMode='Uc') and locks
  const trFb = new SongCtcTracker(songs);
  trFb.observe(mk(1.6), { uvBlank: 0.992, bpBlank: 0.84, usedUvr: true }, 0);
  trFb.observe(mk(1.6), { uvBlank: 0.992, bpBlank: 0.84, usedUvr: true }, 2);
  const lk = trFb.observe(mk(1.6), { uvBlank: 0.992, bpBlank: 0.84, usedUvr: true }, 4);
  assert.equal(lk.switched, true);
  assert.equal(lk.song, 0);
  assert.equal(lk.uvMode, 'Uc');

  // 2. Spoken prayer (bpBlank=0.65) and silence (bpBlank=0.95) must NOT trigger uvBlank>0.985 fallback
  const trPray = new SongCtcTracker(songs);
  for (const t of [0, 2, 4, 6]) {
    const rp = trPray.observe(mk(1.9), { uvBlank: 0.995, bpBlank: 0.65, usedUvr: true }, t);
    assert.equal(rp.song, null);
    assert.equal(rp.gateFail, 'uvBHi');
  }
  const trSil = new SongCtcTracker(songs);
  for (const t of [0, 2, 4, 6]) {
    const rs = trSil.observe(mk(1.9), { uvBlank: 0.995, bpBlank: 0.95, usedUvr: true }, t);
    assert.equal(rs.song, null);
    assert.equal(rs.gateFail, 'uvBHi');
  }

  // 3. readExit fires FIRST even when uvBlank > 0.985 (Psalm 96 dry-solo -> reading)
  const trRx = new SongCtcTracker(songs);
  trRx.observe(mk(1.6, 1.6), { uvBlank: 0.91, bpBlank: 0.90, usedUvr: true, varDb: 15.0 }, 0);
  trRx.observe(mk(1.6, 1.6), { uvBlank: 0.91, bpBlank: 0.90, usedUvr: true, varDb: 15.0 }, 4);
  assert.ok(trRx.cur && trRx.cur.song === 0);
  // One locked solo hop establishes peakVarDb > +10 dB
  trRx.observe(mk(1.6, 1.6), { uvBlank: 0.91, bpBlank: 0.90, usedUvr: true, varDb: 15.0 }, 5);
  trRx.observe(mk(1.6, 0.2), { uvBlank: 0.991, bpBlank: 0.79, usedUvr: true, varDb: -25.0 }, 6);
  const rx = trRx.observe(mk(1.6, 0.2), { uvBlank: 0.991, bpBlank: 0.79, usedUvr: true, varDb: -25.0 }, 8);
  assert.equal(rx.lost, true);
  assert.equal(rx.reason, 'reading exit');

  // 4. Planned K=2 inter-UVR hop (uvCadence: true) must NOT freeze offHist writes
  const trCad = new SongCtcTracker(songs);
  trCad.observe(mk(1.5, 1.6), { uvBlank: 0.91, bpBlank: 0.80, usedUvr: true, uvSeqId: 1 }, 0);
  trCad.observe(mk(1.5, 1.6), { uvBlank: 0.91, bpBlank: 0.80, usedUvr: true, uvSeqId: 2 }, 4);
  assert.ok(trCad.cur && trCad.cur.song === 0);
  const n0 = (trCad.offHist.get('0:uv:1') || []).length;
  trCad.observe(mk(1.5, 1.6), { uvBlank: 0.91, bpBlank: 0.80, usedUvr: true, uvSeqId: 2, uvCadence: true, uvAgeSec: 1.6 }, 5.6);
  assert.equal((trCad.offHist.get('0:uv:1') || []).length, n0 + 1);
});

test('SongCtcTracker small-N holdPeak bottom-70% RMS prevents false unlock when N<=24 and still exits on silence', () => {
  const { SongCtcTracker } = require(path.join(__dirname, '..', 'lib', 'songs', 'songCtcTracker.js'));
  const mkSong = (songIdx, nSlides) => ({
    id: `sm_${songIdx}`,
    itemId: `i${songIdx}`,
    title: `SM${songIdx}`,
    slides: Array.from({ length: nSlides }, (_, k) => ({
      index: k,
      group: k < 2 ? 0 : k,
      isChorus: k < 2,
      text: `word_${songIdx}_${k}`,
      lines: [`word_${songIdx}_${k}`],
    })),
  });
  const songs = [mkSong(0, 5), mkSong(1, 5), mkSong(2, 5)]; // N = 15 <= 24
  const tr = new SongCtcTracker(songs);
  const mkScores = (hotVal, otherVal = 0) => {
    const out = [];
    for (let s = 0; s < songs.length; s++) {
      for (let k = 0; k < 5; k++) {
        // Two hot Pallavi siblings inflate full-set RMS while keeping raw score above holdRawMin
        const v = (s === 0 && k < 2) ? hotVal : (s === 0 && k === 2 ? hotVal * 0.6 : otherVal);
        out.push({ song: s, slide: k, uv: v, bp: v, bias: 0 });
      }
    }
    return out;
  };
  const meta = { uvBlank: 0.91, bpBlank: 0.82, usedUvr: true };
  // Lock cleanly on strong signal
  tr.observe(mkScores(2.0), meta, 0);
  tr.observe(mkScores(2.0), meta, 4);
  assert.ok(tr.cur && tr.cur.song === 0);

  // Sustained ambiguous two-sibling Pallavi scores stay locked past exitAfterSec=24s (no small-N self-compression drop)
  for (let t = 8; t <= 40; t += 4) {
    const r = tr.observe(mkScores(0.85, 0.05), meta, t);
    assert.equal(r.song, 0, `expected hold at t=${t}`);
  }

  // Raw silence / weak match below holdRawMin still unlocks cleanly after exitAfterSec=24s
  let lost = false;
  for (let t = 44; t <= 80; t += 4) {
    const r = tr.observe(mkScores(0.10, 0.05), meta, t);
    if (r.lost) lost = true;
  }
  assert.equal(lost, true);
  assert.equal(tr.cur, null);
});

test('SongCtcTracker lock guards: repeated K=2 uvSeqId never double-counts and negative UV z blocks BP-only speech lock', () => {
  const { SongCtcTracker } = require(path.join(__dirname, '..', 'lib', 'songs', 'songCtcTracker.js'));
  const mkSong = (songIdx) => ({
    id: `g_${songIdx}`,
    itemId: `i${songIdx}`,
    title: `G${songIdx}`,
    slides: Array.from({ length: 6 }, (_, k) => ({
      index: k, group: k, isChorus: k === 0, text: `w_${songIdx}_${k}`, lines: [`w_${songIdx}_${k}`],
    })),
  });
  const songs = [mkSong(0), mkSong(1), mkSong(2)];
  const mk = (uHot, bHot, uOther = 0, bOther = 0) => {
    const out = [];
    for (let s = 0; s < 3; s++) {
      for (let k = 0; k < 6; k++) {
        out.push({ song: s, slide: k, uv: s === 0 && k === 0 ? uHot : uOther, bp: s === 0 && k === 0 ? bHot : bOther, bias: 0 });
      }
    }
    return out;
  };
  // 1. Repeated K=2 uvSeqId (same heavy-band UVR frame) must NOT satisfy lockMinSec/lockEvThresh twice
  const trSeq = new SongCtcTracker(songs);
  trSeq.observe(mk(1.8, 1.5), { uvBlank: 0.90, bpBlank: 0.80, usedUvr: true, uvSeqId: 7, uvState: 'ok' }, 0);
  trSeq.observe(mk(1.8, 1.5), { uvBlank: 0.90, bpBlank: 0.80, usedUvr: true, uvSeqId: 7, uvCadence: true }, 2.2);
  const r3 = trSeq.observe(mk(1.8, 1.5), { uvBlank: 0.90, bpBlank: 0.80, usedUvr: true, uvSeqId: 7, uvCadence: true }, 4.4);
  assert.equal(r3.song, null);
  // A distinct next UVR frame (seq 8) completes lock cleanly
  const r4 = trSeq.observe(mk(1.8, 1.5), { uvBlank: 0.90, bpBlank: 0.80, usedUvr: true, uvSeqId: 8, uvState: 'ok' }, 6.6);
  assert.equal(r4.song, 0);

  // 2. Non-collapsed UVR actively scoring candidate below median (uZ < 0) blocks BP-only speech lock
  const trBp = new SongCtcTracker(songs);
  trBp.observe(mk(-0.4, 2.0, 0.1, 0.0), { uvBlank: 0.90, bpBlank: 0.82, usedUvr: true, uvSeqId: 1 }, 0);
  trBp.observe(mk(-0.4, 2.0, 0.1, 0.0), { uvBlank: 0.90, bpBlank: 0.82, usedUvr: true, uvSeqId: 2 }, 2.2);
  const rb = trBp.observe(mk(-0.4, 2.0, 0.1, 0.0), { uvBlank: 0.90, bpBlank: 0.82, usedUvr: true, uvSeqId: 3 }, 4.4);
  assert.equal(rb.song, null);

  // 3. Dry speech with uvBlank>0.985 and varDb>-15 dB (NOT quiet/reverb collapse) also blocks Uc lock if uZ<0,
  // while genuine quiet/reverb collapse (varDb=-40 dB) still allows Uc BP-only lock!
  const trUcSpeech = new SongCtcTracker(songs);
  for (const [seq, t] of [[1, 0], [2, 2.2], [3, 4.4]]) {
    const r = trUcSpeech.observe(mk(-0.4, 2.0, 0.1, 0.0), { uvBlank: 0.990, bpBlank: 0.84, usedUvr: true, varDb: 6.9, uvSeqId: seq }, t);
    assert.equal(r.song, null);
  }
  const trUcQuiet = new SongCtcTracker(songs);
  trUcQuiet.observe(mk(-0.4, 2.0, 0.1, 0.0), { uvBlank: 0.990, bpBlank: 0.88, usedUvr: true, varDb: -40.0, uvSeqId: 1 }, 0);
  trUcQuiet.observe(mk(-0.4, 2.0, 0.1, 0.0), { uvBlank: 0.990, bpBlank: 0.88, usedUvr: true, varDb: -40.0, uvSeqId: 2 }, 2.2);
  const rOk = trUcQuiet.observe(mk(-0.4, 2.0, 0.1, 0.0), { uvBlank: 0.990, bpBlank: 0.88, usedUvr: true, varDb: -40.0, uvSeqId: 3 }, 4.4);
  assert.equal(rOk.song, 0);
  assert.equal(rOk.uvMode, 'Uc');

  // 4. Dry speech where UVR widens blank gap >=0.10, bpBlank<0.85, and rawU<0.70 blocks BP-only lock (even when uZ>0)
  const trDry = new SongCtcTracker(songs);
  const dryScores = mk(0.55, 1.8, 0.0, 0.0);
  // Add a competing UVR peak so uMargin < bMargin / 1.20 and useBp=true engages
  dryScores.find((x) => x.song === 1 && x.slide === 1).uv = 0.45;
  for (const [seq, t] of [[1, 0], [2, 2.2], [3, 4.4]]) {
    const r = trDry.observe(dryScores, { uvBlank: 0.974, bpBlank: 0.81, usedUvr: true, varDb: 3.0, uvSeqId: seq }, t);
    assert.equal(r.song, null);
  }
});

test('SongCtcTracker attenuated-UVR BP-dominant fallback recovers K=2 singing lock while blocking prayer and disagreement', () => {
  const { SongCtcTracker } = require(path.join(__dirname, '..', 'lib', 'songs', 'songCtcTracker.js'));
  const mkSong = (songIdx) => ({
    id: `a_${songIdx}`,
    itemId: `i${songIdx}`,
    title: `A${songIdx}`,
    slides: Array.from({ length: 5 }, (_, k) => ({
      index: k, group: k, isChorus: k === 0, text: `aw_${songIdx}_${k}`, lines: [`aw_${songIdx}_${k}`],
    })),
  });
  const songs = [mkSong(0), mkSong(1), mkSong(2)];
  const mk = (uHot, bHot, uOther = 0.0, bOther = 0.0) => {
    const out = [];
    for (let s = 0; s < 3; s++) {
      for (let k = 0; k < 5; k++) {
        out.push({ song: s, slide: k, uv: s === 1 && k === 0 ? uHot : uOther, bp: s === 1 && k === 0 ? bHot : bOther, bias: 0 });
      }
    }
    return out;
  };

  // 1. Singing with attenuated UVR (uvBlank=0.93, rawU=0.84, uZ>0) and strong BP (bpBlank=0.86, rawB=1.42)
  // locks cleanly across K=2 ok/cadence hops via uvMode='Uc'.
  const trOk = new SongCtcTracker(songs);
  const r1 = trOk.observe(mk(0.84, 1.42), { uvBlank: 0.928, bpBlank: 0.862, usedUvr: true, varDb: -5.4, uvSeqId: 10, uvState: 'ok' }, 0);
  assert.equal(r1.uvMode, 'Uc');
  const r2 = trOk.observe(mk(0.84, 1.46), { uvBlank: 0.928, bpBlank: 0.857, usedUvr: true, varDb: -5.4, uvSeqId: 10, uvCadence: true }, 2.2);
  assert.equal(r2.uvMode, 'Uc');
  const r3 = trOk.observe(mk(0.84, 1.42), { uvBlank: 0.928, bpBlank: 0.862, usedUvr: true, varDb: -5.4, uvSeqId: 11, uvState: 'ok' }, 4.4);
  assert.equal(r3.song, 1);
  assert.equal(r3.slide, 0);
  assert.equal(r3.uvMode, 'Uc');

  // 2. Spoken prayer (bpBlank=0.65 < 0.85) must NOT trigger attenuated-UVR BP fallback
  const trPray = new SongCtcTracker(songs);
  for (const [seq, cad, t] of [[10, false, 0], [10, true, 2.2], [11, false, 4.4]]) {
    const r = trPray.observe(mk(0.84, 1.75), { uvBlank: 0.935, bpBlank: 0.65, usedUvr: true, varDb: -12.0, uvSeqId: seq, uvCadence: cad }, t);
    assert.equal(r.song, null);
  }

  // 3. Active UVR disagreement (uc[bestB] < 0) must NOT trigger attenuated-UVR BP fallback
  const trDis = new SongCtcTracker(songs);
  for (const [seq, cad, t] of [[10, false, 0], [10, true, 2.2], [11, false, 4.4]]) {
    const r = trDis.observe(mk(-0.30, 1.60, 0.10, 0.0), { uvBlank: 0.935, bpBlank: 0.87, usedUvr: true, varDb: -5.0, uvSeqId: seq, uvCadence: cad }, t);
    assert.equal(r.song, null);
    assert.equal(r.uvMode, 'U');
  }
});

test('SongCtcTracker shortSlideRefTok prevents 1-line orphan slides from false-locking or hijacking, while still matching when sung', () => {
  const { SongCtcTracker } = require(path.join(__dirname, '..', 'lib', 'songs', 'songCtcTracker.js'));
  const mkSong = (songIdx, nSlides) => ({
    id: `s_${songIdx}`,
    itemId: `i${songIdx}`,
    title: `S${songIdx}`,
    slides: Array.from({ length: nSlides }, (_, k) => ({
      index: k, group: Math.floor(k / 2), isChorus: k < 2, text: `sw_${songIdx}_${k}`, lines: [`sw_${songIdx}_${k}`],
    })),
  });
  const songs = [mkSong(0, 6), mkSong(1, 6)];
  const mkScores = (overrides = {}) => {
    const out = [];
    for (let s = 0; s < 2; s++) {
      for (let k = 0; k < 6; k++) {
        const key = `${s}:${k}`;
        const ov = overrides[key] || {};
        // Song 1 slide 5 is a tiny 12-token 1-line orphan; all others are normal 45-token 2-line slides
        const tokLen = (s === 1 && k === 5) ? 12 : 45;
        out.push({
          song: s,
          slide: k,
          tokLen,
          uv: ov.uv ?? 0.0,
          bp: ov.bp ?? 0.0,
          bias: 0.0,
        });
      }
    }
    return out;
  };

  // 1. IDLE: orphan slide (tokLen=12) with inflated BP noise (raw=1.75) shrinks by sqrt(12/24)=0.707 -> 1.24 < lockRawMin(1.35) => NO false lock
  const trIdle = new SongCtcTracker(songs);
  for (const [seq, t] of [[1, 0], [2, 2.6], [3, 5.2]]) {
    const r = trIdle.observe(
      mkScores({ '1:5': { uv: -0.4, bp: 1.75 } }),
      { uvBlank: 0.995, bpBlank: 0.89, usedUvr: true, varDb: -45.0, uvSeqId: seq },
      t
    );
    assert.equal(r.song, null, `Orphan slide should not false-lock at t=${t}`);
  }

  // 2. Locked on Song 0 slide 0: orphan slide in Song 1 (raw=1.75) must NOT hijack via song switch
  const trLocked = new SongCtcTracker(songs);
  trLocked.observe(mkScores({ '0:0': { uv: 1.8, bp: 1.8 } }), { uvBlank: 0.91, bpBlank: 0.87, usedUvr: true, varDb: 12.0, uvSeqId: 1 }, 0);
  trLocked.observe(mkScores({ '0:0': { uv: 1.8, bp: 1.8 } }), { uvBlank: 0.91, bpBlank: 0.87, usedUvr: true, varDb: 12.0, uvSeqId: 2 }, 2.6);
  const lk = trLocked.observe(mkScores({ '0:0': { uv: 1.8, bp: 1.8 } }), { uvBlank: 0.91, bpBlank: 0.87, usedUvr: true, varDb: 12.0, uvSeqId: 3 }, 5.2);
  assert.equal(lk.song, 0);
  for (const [seq, t] of [[4, 7.8], [5, 10.4], [6, 13.0]]) {
    const r = trLocked.observe(
      mkScores({ '0:0': { uv: 0.8, bp: 0.8 }, '1:5': { uv: 1.75, bp: 1.75 } }),
      { uvBlank: 0.92, bpBlank: 0.88, usedUvr: true, varDb: 5.0, uvSeqId: seq },
      t
    );
    assert.equal(r.song, 0, `Orphan slide should not hijack Song 0 at t=${t}`);
  }

  // 3. When genuinely sung at strong evidence (raw=2.4 -> shrunk 1.70 >= lockRawMin), orphan slide still matches cleanly!
  const trReal = new SongCtcTracker(songs);
  trReal.observe(mkScores({ '1:4': { uv: 1.9, bp: 1.9 } }), { uvBlank: 0.91, bpBlank: 0.87, usedUvr: true, varDb: 12.0, uvSeqId: 1 }, 0);
  trReal.observe(mkScores({ '1:4': { uv: 1.9, bp: 1.9 } }), { uvBlank: 0.91, bpBlank: 0.87, usedUvr: true, varDb: 12.0, uvSeqId: 2 }, 2.6);
  const lk1 = trReal.observe(mkScores({ '1:4': { uv: 1.9, bp: 1.9 } }), { uvBlank: 0.91, bpBlank: 0.87, usedUvr: true, varDb: 12.0, uvSeqId: 3 }, 5.2);
  assert.equal(lk1.song, 1);
  assert.equal(lk1.slide, 4);
  const adv = trReal.observe(
    mkScores({ '1:5': { uv: 2.4, bp: 2.4 } }),
    { uvBlank: 0.91, bpBlank: 0.87, usedUvr: true, varDb: 12.0, uvSeqId: 4 },
    10.4
  );
  assert.equal(adv.song, 1);
  assert.equal(adv.slide, 5);
});
