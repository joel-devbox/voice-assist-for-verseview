'use strict';

const { EventEmitter } = require('node:events');
const songStore = require('./songStore');
const { SongFollower } = require('./songFollower');
const { SongCtcTracker } = require('./songCtcTracker');
const { SongSuggester, buildLibraryIndex } = require('./songSuggester');
const { toManglish } = require('../manglish');
const { splitSlides, splitInTwoLines, stripLabel, skeleton, gramCounts, detectChorusGroups } = require('./songText');

const SUGGESTION_STICKY_MS = 18000;
const OPERATOR_HOLD_MS = 6500;
const PRAYER_HOLD_TOKENS = [
  { re: /(?:kannukal\s*adachu|കണ്ണുകൾ\s*അടച്ചു)/i, token: null },
  { re: /(?:hridayam\s*thurannu|ഹൃദയം\s*തുറന്നു)/i, token: null },
  { re: /(?:thiru\s*sannidhiyil|തിരു\s*സന്നിധിയിൽ)/i, token: null },
  { re: /(?:praarthikkaam|prarthikkam|പ്രാർത്ഥിക്കാം)/i, token: 'praarthikkaam' },
  { re: /(?:aaraadhikkaam|aradhikkam|ആരാധിക്കാം)/i, token: 'aaraadhikkaam' },
  { re: /(?:samarpikkaam|സമാർപ്പിക്കാം|സമർപ്പിക്കാം)/i, token: 'samarpikkaam' },
];
const LOOP_PALLAVI_RE = /(?:onnu\s*koodi\s*paadaam|orikkal\s*koodi|aa\s*pallavi\s*onnu\s*koodi|ഒന്ന്\s*കൂടി\s*പാടാം|ഒരിക്കൽ\s*കൂടി|ആ\s*പല്ലവി)/i;

const _libraryIndexByCat = new Map();
function getLibraryIndex(cat) {
  if (!cat) return null;
  if (!_libraryIndexByCat.has(cat)) {
    const all = songStore.songsInCategory(cat);
    _libraryIndexByCat.set(cat, buildLibraryIndex(all));
  }
  return _libraryIndexByCat.get(cat);
}

function buildDisplaySlides(song, twoLines) {
  const logical = splitSlides(song.lyrics);
  const slidesA = twoLines ? splitInTwoLines(logical) : logical.map((text, group) => ({ text, group }));
  let slidesB = null;
  if (song.lyrics2) {
    const l2 = splitSlides(song.lyrics2);
    const b = twoLines ? splitInTwoLines(l2) : l2.map((text, group) => ({ text, group }));
    if (b.length === slidesA.length) slidesB = b;
  }
  const chorusGroups = detectChorusGroups(logical);
  return slidesA.map((s, index) => {
    const srcA = s.text.split(/<BR>/i).map(stripLabel).filter(Boolean);
    const src = (slidesB ? slidesB[index] : s).text;
    const lines = src
      .split(/<BR>/i)
      .map(stripLabel)
      .filter(Boolean)
      .map((line) => (/[\u0D00-\u0D7F]/.test(line) ? toManglish(line) : line));
    return {
      index,
      group: s.group,
      isChorus: chorusGroups.has(s.group),
      text: lines.join('\n'),
      mlText: srcA.join(' '),
      mlLines: srcA,
    };
  });
}

function isScreenBlank(raw) {
  if (raw == null || raw === '') return null;
  let data = raw;
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    try {
      data = JSON.parse(trimmed);
    } catch {
      return null;
    }
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
  const c1 = String(data.content1 || '').trim();
  const c2 = String(data.content2 || '').trim();
  return !c1 && !c2;
}

/**
 * Worship mode: follows the scheduled songs of one VerseVIEW event and (optionally) presents the slide that is being sung.
 *
 * Default is "suggest": the UI shows which slide the singers are on and VerseVIEW is not touched. With autoSwitch the
 * slide is also presented through the VerseVIEW remote (command 54). The operator can always override.
 */
class SongSession extends EventEmitter {
  /** @param {{ client: { listEvents, getEvent, presentSlide, control? }, statusPollMs?: number, statusGraceMs?: number, operatorHoldMs?: number }} deps */
  constructor({ client, statusPollMs = 1000, statusGraceMs = 1500, operatorHoldMs = OPERATOR_HOLD_MS }) {
    super();
    this.client = client;
    this.statusPollMs = statusPollMs;
    this.statusGraceMs = statusGraceMs;
    this.operatorHoldMs = operatorHoldMs;
    this._pollTimer = null;
    this.reset();
  }

  reset() {
    this._stopStatusPoll();
    this.active = false;
    this.autoSwitch = false;
    this.eventId = null;
    this.eventName = '';
    this.conn = {};
    this.follower = null;
    this.ctcTracker = null;
    this._usingCtc = false;
    this.suggester = null;
    this.suggestion = null;
    this.twoLines = true;
    this._background = [];
    this.items = [];
    this.last = null;
    this.error = null;
    this.sent = null;
    _libraryIndexByCat.clear();
    this.screenWasOpen = false;
    this.pausedReason = null;
    this._lastPolledScreen = null;
    this.operatorHoldUntil = 0;
    this._suggesterHoldUntil = -Infinity;
  }

  _startStatusPoll() {
    if (this._pollTimer || !this.active || !this.autoSwitch) return;
    this._pollTimer = setInterval(() => {
      this._checkVerseViewStatus();
    }, this.statusPollMs);
    if (typeof this._pollTimer.unref === 'function') this._pollTimer.unref();
  }

  _stopStatusPoll() {
    if (this._pollTimer) {
      clearInterval(this._pollTimer);
      this._pollTimer = null;
    }
  }

  pauseByOperator(reason = 'VerseVIEW closed by operator — Auto-Switch paused') {
    this.autoSwitch = false;
    this.screenWasOpen = false;
    this.pausedReason = reason;
    this._stopStatusPoll();
    this.emit('state', this.status());
    return this.status();
  }

  async _checkVerseViewStatus() {
    if (!this.active || !this.autoSwitch || !this.screenWasOpen || !this.client || typeof this.client.control !== 'function') return;
    if (this.sent && Date.now() - this.sent.at < this.statusGraceMs) return;
    let raw;
    try {
      raw = await this.client.control('status', this.conn);
    } catch {
      return;
    }
    if (!this.active || !this.autoSwitch || !this.screenWasOpen) return;
    if (isScreenBlank(raw) === true) {
      this.pauseByOperator('VerseVIEW closed by operator — Auto-Switch paused');
      return;
    }
    let data = raw;
    if (typeof raw === 'string') {
      try { data = JSON.parse(raw.trim()); } catch { data = null; }
    }
    if (!data || typeof data !== 'object' || Array.isArray(data)) return;
    const c1 = String(data.content1 || '').trim();
    const c2 = String(data.content2 || '').trim();
    const slideIndex = data.slideIndex != null ? Number(data.slideIndex) : (data.slide != null ? Number(data.slide) : null);
    if (!c1 && !c2) return;

    if (!this._lastPolledScreen) {
      this._lastPolledScreen = { c1, c2, slideIndex };
      return;
    }
    const changed =
      c1 !== this._lastPolledScreen.c1 ||
      c2 !== this._lastPolledScreen.c2 ||
      (slideIndex !== null && this._lastPolledScreen.slideIndex !== null && slideIndex !== this._lastPolledScreen.slideIndex);
    if (changed) {
      this._lastPolledScreen = { c1, c2, slideIndex };
      this.operatorHoldUntil = Date.now() + this.operatorHoldMs;
      this._reanchorFromScreen(c1, c2, slideIndex);
      this.emit('state', this.status());
    }
  }

  _reanchorFromScreen(c1, c2, slideIndex) {
    if (!this.follower || !this.follower.cur) return;
    const si = this.follower.cur.song;
    const prof = this.follower.profiles[si];
    if (!prof || !prof.slides.length) return;
    if (slideIndex !== null && slideIndex >= 0 && slideIndex < prof.slides.length) {
      this.follower.cur.slide = slideIndex;
      if (this.ctcTracker) this.ctcTracker.reanchor(si, slideIndex);
      if (this.last) {
        this.last = { ...this.last, slide: slideIndex, group: prof.slides[slideIndex].group, isChorus: prof.slides[slideIndex].isChorus, reason: 'operator override' };
      }
      return;
    }
    const g = gramCounts(skeleton(`${c1} ${c2}`));
    if (!g.size) return;
    let bestIdx = -1;
    let bestScore = 0;
    let mass = 0;
    for (const [k, n] of g) mass += this.follower._w(k) * n;
    for (let i = 0; i < prof.slides.length; i++) {
      const sc = this.follower._score(g, prof.slides[i], mass);
      if (sc > bestScore) { bestScore = sc; bestIdx = i; }
    }
    if (bestIdx >= 0 && bestScore >= 0.25) {
      this.follower.cur.slide = bestIdx;
      if (this.ctcTracker) this.ctcTracker.reanchor(si, bestIdx);
      if (this.last) {
        this.last = { ...this.last, slide: bestIdx, group: prof.slides[bestIdx].group, isChorus: prof.slides[bestIdx].isChorus, reason: 'operator override' };
      }
    }
  }

  _activeSongContains(token) {
    if (!token || !this.items || !this.items.length) return false;
    const tokSk = skeleton(token);
    const list = this.follower && this.follower.cur ? [this.items[this.follower.cur.song]] : this.items;
    return list.some((song) => {
      if (!song) return false;
      const combined = `${song.lyrics || ''} ${song.lyrics2 || ''}`;
      return skeleton(toManglish(combined)).includes(tokSk);
    });
  }

  jumpToChorus() {
    if (!this.active || !this.follower) throw new Error('Worship mode is not active.');
    const si = this.follower.cur ? this.follower.cur.song : 0;
    const prof = this.follower.profiles[si];
    if (!prof || !prof.slides.length) return this.status();
    let targetSlide = prof.slides.findIndex((s) => s.isChorus);
    if (targetSlide < 0 && this.follower.refrainGroup !== null) {
      targetSlide = prof.slides.findIndex((s) => s.group === this.follower.refrainGroup);
    }
    if (targetSlide < 0) targetSlide = 0;
    const sObj = prof.slides[targetSlide];
    this.follower.cur = { song: si, slide: targetSlide };
    if (this.ctcTracker) this.ctcTracker.reanchor(si, targetSlide);
    const base = {
      songId: prof.id,
      itemId: prof.itemId,
      title: prof.title,
      slide: targetSlide,
      group: sObj.group,
      isChorus: sObj.isChorus,
      confidence: 1.0,
      slideCount: prof.slides.length,
    };
    this.last = { ...base, preempted: false, reason: 'jump to pallavi', refrainGroup: this.follower.refrainGroup ?? null, autoSent: false };
    this.emit('song', { type: 'song', ...base, switched: true, auto: this.autoSwitch });
    this.emit('state', this.status());
    if (this.autoSwitch && prof.itemId) {
      this.client
        .presentSlide(this.eventId, prof.itemId, targetSlide, this.conn)
        .then(() => {
          this.sent = { itemId: prof.itemId, slide: targetSlide, at: Date.now() };
          this._lastPolledScreen = null;
          this.screenWasOpen = true;
          this.pausedReason = null;
          this.error = null;
          if (this.last && this.last.itemId === prof.itemId && this.last.slide === targetSlide) this.last.autoSent = true;
          this._startStatusPoll();
          this.emit('state', this.status());
        })
        .catch((err) => {
          this.error = err.message;
          this.emit('state', this.status());
        });
    }
    return this.status();
  }

  async listEvents(conn) {
    return this.client.listEvents(conn);
  }

  /** Load the event and start following. Resolves with the status. */
  async start({ eventId, autoSwitch = false, conn = {} }) {
    const ev = await this.client.getEvent(eventId, conn);
    const items = (ev.items || []).filter((it) => it.type === 'lyrics' && it.content && it.content.lyrics && it.active !== false);
    if (!items.length) throw new Error('This event has no scheduled songs.');
    const twoLines = ev.showTwoLines !== false;
    const songs = items.map((it) => {
      const s = {
        id: it.source && it.source.songId != null ? it.source.songId : null,
        itemId: it.itemId,
        title: it.title || '',
        lyrics: it.content.lyrics,
        lyrics2: it.content.lyrics2 || '',
      };
      s.isMalayalam = Boolean(/[\u0D00-\u0D7F]/.test(s.lyrics || ''));
      s.slides = buildDisplaySlides(s, twoLines);
      return s;
    });
    const scheduled = new Set(songs.map((s) => String(s.id)));
    // Other songs of the same language/category calibrate the matcher (what a chance match looks like).
    const first = songs[0].id != null ? songStore.getSong(songs[0].id) : null;
    const background = first
      ? songStore.songsInCategory(first.cat).filter((s) => !scheduled.has(String(s.id)) && s.lyrics2).filter((_, i, a) => i % Math.max(1, Math.floor(a.length / 250)) === 0)
      : [];
    this.follower = new SongFollower(songs, { twoLines, background, backgroundMax: 2500 });
    this.ctcTracker = songs.every((s) => s.isMalayalam) ? new SongCtcTracker(songs) : null;
    this._usingCtc = false;
    const suggestCat = first ? first.cat : (songs.some((s) => s.isMalayalam) ? 'VV Malayalam 2021' : null);
    const libIdx = suggestCat ? getLibraryIndex(suggestCat) : null;
    this.suggester = libIdx && libIdx.slides.length ? new SongSuggester(libIdx) : null;
    this.suggestion = null;
    this.twoLines = twoLines;
    this._background = background;
    this.items = songs;
    this.eventId = ev.id || eventId;
    this.eventName = ev.name || '';
    this.conn = conn;
    this.autoSwitch = Boolean(autoSwitch);
    this.active = true;
    this.last = null;
    this.error = null;
    this.sent = null;
    this.screenWasOpen = false;
    this.pausedReason = null;
    this._stopStatusPoll();
    this.emit('state', this.status());
    return this.status();
  }

  stop() {
    const was = this.active;
    this._stopStatusPoll();
    this.active = false;
    this.follower = null;
    this.ctcTracker = null;
    this._usingCtc = false;
    this.suggester = null;
    this.suggestion = null;
    this._background = [];
    _libraryIndexByCat.clear();
    this.screenWasOpen = false;
    this.pausedReason = null;
    if (was) this.emit('state', this.status());
    return this.status();
  }

  setAutoSwitch(on) {
    this.autoSwitch = Boolean(on);
    if (this.autoSwitch) {
      this.pausedReason = null;
    } else {
      this.screenWasOpen = false;
      this._stopStatusPoll();
    }
    this.emit('state', this.status());
    return this.status();
  }

  allMalayalam() {
    return this.items.length > 0 && this.items.every((s) => s.isMalayalam);
  }

  /** Minimal payload sent to Python closed-set CTC scorer (Malayalam slides only). */
  ctcSongs() {
    if (!this.allMalayalam()) return null;
    return this.items.map((s) => ({
      songId: s.id,
      itemId: s.itemId,
      title: s.title,
      slides: (s.slides || []).map((sl) => ({
        index: sl.index,
        group: sl.group,
        isChorus: Boolean(sl.isChorus),
        mlText: sl.mlText || '',
        mlLines: Array.isArray(sl.mlLines) ? sl.mlLines : [],
      })),
    }));
  }

  dismissSuggestion() {
    this.suggestion = null;
    this.emit('state', this.status());
    return this.status();
  }

  /** Follow an unscheduled song in the right panel (dry-run only; never auto-presents to VerseVIEW). */
  followSuggestion(songId) {
    if (!this.active) throw new Error('Worship mode is not active.');
    const numId = Number(songId);
    const raw = songStore.getSong(numId);
    if (!raw || (!raw.lyrics && !raw.lyrics2)) throw new Error('Suggested song not found in VerseVIEW library.');
    if (!this.items.some((s) => String(s.id) === String(raw.id))) {
      const s = {
        id: raw.id,
        itemId: null,
        title: toManglish(raw.name || '').trim() || raw.name || `Song #${raw.subcat || raw.id}`,
        number: raw.subcat != null ? String(raw.subcat) : '',
        lyrics: raw.lyrics || '',
        lyrics2: raw.lyrics2 || '',
        unscheduled: true,
      };
      s.isMalayalam = Boolean(/[\u0D00-\u0D7F]/.test(s.lyrics || ''));
      s.slides = buildDisplaySlides(s, this.twoLines);
      this.items.push(s);
      this.follower = new SongFollower(this.items, { twoLines: this.twoLines, background: this._background, backgroundMax: 2500 });
      this.ctcTracker = this.items.every((s) => s.isMalayalam) ? new SongCtcTracker(this.items) : null;
      this._usingCtc = false;
    }
    this.suggestion = null;
    if (this.suggester) this.suggester.reset();
    this.emit('state', this.status());
    return this.status();
  }

  _applySongResult(res) {
    if (res.lost) {
      this.last = null;
      this.emit('state', this.status());
    }
    if (res.song === null) return res;
    if (this.suggestion) this.suggestion = null;
    if (this.suggester) this.suggester.reset();
    const prof = this.follower && this.follower.profiles ? this.follower.profiles[res.song] : null;
    const slideCount = prof ? prof.slides.length : ((this.items[res.song] && this.items[res.song].slides) || []).length;
    const base = {
      songId: res.songId,
      itemId: res.itemId,
      title: res.title,
      slide: res.slide,
      group: res.group,
      isChorus: res.isChorus,
      confidence: Math.round(res.confidence * 100) / 100,
      slideCount,
    };
    const prevSent = this.last && this.last.itemId === res.itemId && this.last.slide === res.slide ? Boolean(this.last.autoSent) : false;
    this.last = {
      ...base,
      preempted: Boolean(res.preempted),
      reason: res.reason,
      refrainGroup: res.refrainGroup ?? null,
      autoSent: res.switched ? false : prevSent,
    };
    if (res.switched) {
      this.emit('song', { type: 'song', ...base, switched: true, auto: this.autoSwitch });
      this.emit('state', this.status());
      if (this.autoSwitch && res.itemId && Date.now() >= this.operatorHoldUntil) {
        this.client
          .presentSlide(this.eventId, res.itemId, res.slide, this.conn)
          .then(() => {
            this.sent = { itemId: res.itemId, slide: res.slide, at: Date.now() };
            this._lastPolledScreen = null;
            this.screenWasOpen = true;
            this.pausedReason = null;
            this.error = null;
            if (this.last && this.last.itemId === res.itemId && this.last.slide === res.slide) {
              this.last.autoSent = true;
            }
            this._startStatusPoll();
            this.emit('state', this.status());
          })
          .catch((err) => {
            this.error = err.message;
            this.emit('state', this.status());
          });
      }
    } else if (res.reason === 'preempt confirmed') {
      this.emit('state', this.status());
    }
    return res;
  }

  /** Feed one closed-set dual-branch CTC score vector from service/worship_ctc.py. */
  observeCtc(ctcScores, ctcMeta, t) {
    if (!this.active || !this.ctcTracker || !Array.isArray(ctcScores) || !ctcScores.length) return null;
    this._usingCtc = true;
    const res = this.ctcTracker.observe(ctcScores, ctcMeta || {}, t);
    if (this.follower) {
      this.follower.cur = res.song !== null ? { song: res.song, slide: res.slide } : null;
    }
    return this._applySongResult(res);
  }

  /** Feed one finished utterance (the same audio from every engine). */
  observe(texts, t) {
    if (!this.active || !this.follower) return null;
    const list = (Array.isArray(texts) ? texts : [texts]).filter((x) => x && String(x).trim());
    const joined = list.map((x) => `${x} ${toManglish(String(x))}`).join(' ');
    for (const p of PRAYER_HOLD_TOKENS) {
      if (p.re.test(joined) && (!p.token || !this._activeSongContains(p.token))) {
        this._suggesterHoldUntil = t + 10.0;
        break;
      }
    }
    if (LOOP_PALLAVI_RE.test(joined) && this.follower.cur) {
      const prof = this.follower.profiles[this.follower.cur.song];
      const chIdx = prof ? prof.slides.findIndex((s) => s.isChorus) : -1;
      if (chIdx >= 0 && this.follower.cur.slide !== chIdx) {
        this.jumpToChorus();
        return { switched: true, song: this.follower.cur.song, slide: chIdx, reason: 'pallavi loop cue' };
      }
    }
    // When closed-set CTC is driving Worship mode, open-vocab transcripts only feed cues & SongSuggester.
    if (this._usingCtc) {
      if (!this.follower.cur) {
        if (this.suggestion && Date.now() - this.suggestion.at >= SUGGESTION_STICKY_MS) {
          this.suggestion = null;
          this.emit('state', this.status());
        }
        if (this.suggester && t > this._suggesterHoldUntil) {
          const excludeSongIds = new Set(this.items.map((s) => String(s.id)));
          const hit = this.suggester.observe(texts, t, { excludeSongIds });
          if (hit) {
            this.suggestion = { ...hit, at: Date.now() };
            this.emit('state', this.status());
          }
        }
      }
      return null;
    }
    const res = this.follower.observe(texts, t);
    if (res.song === null) {
      if (res.lost) {
        this.last = null;
        this.emit('state', this.status());
      }
      if (this.suggestion && Date.now() - this.suggestion.at >= SUGGESTION_STICKY_MS) {
        this.suggestion = null;
        this.emit('state', this.status());
      }
      if (this.suggester && t > this._suggesterHoldUntil) {
        const excludeSongIds = new Set(this.items.map((s) => String(s.id)));
        const hit = this.suggester.observe(texts, t, { excludeSongIds });
        if (hit) {
          this.suggestion = { ...hit, at: Date.now() };
          this.emit('state', this.status());
        }
      }
      return res;
    }
    return this._applySongResult(res);
  }

  status() {
    return {
      active: this.active,
      autoSwitch: this.autoSwitch,
      eventId: this.eventId,
      eventName: this.eventName,
      songs: this.items.map((s) => ({
        songId: s.id,
        itemId: s.itemId,
        title: s.title,
        isMalayalam: Boolean(s.isMalayalam),
        unscheduled: Boolean(s.unscheduled),
        slides: s.slides || [],
      })),
      current: this.last,
      suggestion: this.suggestion,
      error: this.error,
      pausedReason: this.pausedReason,
      operatorHoldSec: this.operatorHoldUntil > Date.now() ? Math.ceil((this.operatorHoldUntil - Date.now()) / 1000) : 0,
    };
  }
}

module.exports = SongSession;
