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
  const f = new SongFollower([SONG_A, SONG_B], { twoLines: false });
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
  const f = new SongFollower([SONG_A, SONG_B], { twoLines: false });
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
  const f = new SongFollower([SONG_A, SONG_B], { twoLines: false });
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
  for (const l of lines) session.observe([l, l], (t += 4));
  assert.equal(songs.at(-1).slide, 2);
  assert.equal(sent.length, 0);
  session.setAutoSwitch(true);
  const next = buildSongProfile(SONG_A, { twoLines: false }).slides[3].lines;
  for (const l of next) session.observe([l, l], (t += 4));
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(sent.at(-1), ['evt_x', 'i1', 3]);
});
