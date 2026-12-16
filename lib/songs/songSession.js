'use strict';

const { EventEmitter } = require('node:events');
const songStore = require('./songStore');
const { SongFollower } = require('./songFollower');
const { SongSuggester, buildLibraryIndex } = require('./songSuggester');
const { toManglish } = require('../manglish');
const { splitSlides, splitInTwoLines, stripLabel } = require('./songText');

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
  const hasNumbered = logical.some((raw) => /^\s*\d/.test(raw || ''));
  return slidesA.map((s, index) => {
    const src = (slidesB ? slidesB[index] : s).text;
    const lines = src
      .split(/<BR>/i)
      .map(stripLabel)
      .filter(Boolean)
      .map((line) => (/[\u0D00-\u0D7F]/.test(line) ? toManglish(line) : line));
    const raw = logical[s.group] || '';
    return {
      index,
      group: s.group,
      isChorus: hasNumbered && !/^\s*\d/.test(raw),
      text: lines.join('\n'),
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
  /** @param {{ client: { listEvents, getEvent, presentSlide, control? }, statusPollMs?: number, statusGraceMs?: number }} deps */
  constructor({ client, statusPollMs = 1000, statusGraceMs = 1500 }) {
    super();
    this.client = client;
    this.statusPollMs = statusPollMs;
    this.statusGraceMs = statusGraceMs;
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
    this.suggester = null;
    this.suggestion = null;
    this.twoLines = true;
    this._background = [];
    this.items = [];
    this.last = null;
    this.error = null;
    this.sent = null;
    this.screenWasOpen = false;
    this.pausedReason = null;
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
    }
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
      ? songStore.songsInCategory(first.cat).filter((s) => !scheduled.has(String(s.id)) && s.lyrics2).filter((_, i, a) => i % Math.max(1, Math.floor(a.length / 1200)) === 0)
      : [];
    this.follower = new SongFollower(songs, { twoLines, background, backgroundMax: 12000 });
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
    this.suggester = null;
    this.suggestion = null;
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
      this.follower = new SongFollower(this.items, { twoLines: this.twoLines, background: this._background, backgroundMax: 12000 });
    }
    this.suggestion = null;
    if (this.suggester) this.suggester.reset();
    this.emit('state', this.status());
    return this.status();
  }

  /** Feed one finished utterance (the same audio from every engine). */
  observe(texts, t) {
    if (!this.active || !this.follower) return null;
    const res = this.follower.observe(texts, t);
    if (res.lost) {
      this.last = null;
      this.emit('state', this.status());
    }
    if (res.song === null) {
      if (this.suggester) {
        const excludeSongIds = new Set(this.items.map((s) => String(s.id)));
        const hit = this.suggester.observe(texts, t, { excludeSongIds });
        if (hit) {
          this.suggestion = { ...hit, at: Date.now() };
          this.emit('state', this.status());
        }
      }
      return res;
    }
    if (this.suggestion) {
      this.suggestion = null;
    }
    if (this.suggester) this.suggester.reset();
    const base = {
      songId: res.songId,
      itemId: res.itemId,
      title: res.title,
      slide: res.slide,
      group: res.group,
      isChorus: res.isChorus,
      confidence: Math.round(res.confidence * 100) / 100,
      slideCount: this.follower.profiles[res.song].slides.length,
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
      if (this.autoSwitch && res.itemId) {
        this.client
          .presentSlide(this.eventId, res.itemId, res.slide, this.conn)
          .then(() => {
            this.sent = { itemId: res.itemId, slide: res.slide, at: Date.now() };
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
    };
  }
}

module.exports = SongSession;
