'use strict';

const { EventEmitter } = require('node:events');
const songStore = require('./songStore');
const { SongFollower } = require('./songFollower');

/**
 * Worship mode: follows the scheduled songs of one VerseVIEW event and (optionally) presents the slide that is being sung.
 *
 * Default is "suggest": the UI shows which slide the singers are on and VerseVIEW is not touched. With autoSwitch the
 * slide is also presented through the VerseVIEW remote (command 54). The operator can always override.
 */
class SongSession extends EventEmitter {
  /** @param {{ client: { listEvents, getEvent, presentSlide } }} deps */
  constructor({ client }) {
    super();
    this.client = client;
    this.reset();
  }

  reset() {
    this.active = false;
    this.autoSwitch = false;
    this.eventId = null;
    this.eventName = '';
    this.conn = {};
    this.follower = null;
    this.items = [];
    this.last = null;
    this.error = null;
    this.sent = null;
  }

  async listEvents(conn) {
    return this.client.listEvents(conn);
  }

  /** Load the event and start following. Resolves with the status. */
  async start({ eventId, autoSwitch = false, conn = {} }) {
    const ev = await this.client.getEvent(eventId, conn);
    const items = (ev.items || []).filter((it) => it.type === 'lyrics' && it.content && it.content.lyrics && it.active !== false);
    if (!items.length) throw new Error('This event has no scheduled songs.');
    const songs = items.map((it) => ({
      id: it.source && it.source.songId != null ? it.source.songId : null,
      itemId: it.itemId,
      title: it.title || '',
      lyrics: it.content.lyrics,
      lyrics2: it.content.lyrics2 || '',
    }));
    const scheduled = new Set(songs.map((s) => String(s.id)));
    // Other songs of the same language/category calibrate the matcher (what a chance match looks like).
    const first = songs[0].id != null ? songStore.getSong(songs[0].id) : null;
    const background = first
      ? songStore.songsInCategory(first.cat).filter((s) => !scheduled.has(String(s.id)) && s.lyrics2).filter((_, i, a) => i % Math.max(1, Math.floor(a.length / 300)) === 0)
      : [];
    this.follower = new SongFollower(songs, { twoLines: ev.showTwoLines !== false, background });
    this.items = songs;
    this.eventId = ev.id || eventId;
    this.eventName = ev.name || '';
    this.conn = conn;
    this.autoSwitch = Boolean(autoSwitch);
    this.active = true;
    this.last = null;
    this.error = null;
    this.emit('state', this.status());
    return this.status();
  }

  stop() {
    const was = this.active;
    this.active = false;
    this.follower = null;
    if (was) this.emit('state', this.status());
    return this.status();
  }

  setAutoSwitch(on) {
    this.autoSwitch = Boolean(on);
    this.emit('state', this.status());
    return this.status();
  }

  /** Feed one finished utterance (the same audio from every engine). */
  observe(texts, t) {
    if (!this.active || !this.follower) return null;
    const res = this.follower.observe(texts, t);
    if (res.song === null) return res;
    this.last = { songId: res.songId, itemId: res.itemId, title: res.title, slide: res.slide, group: res.group, isChorus: res.isChorus, confidence: Math.round(res.confidence * 100) / 100, slideCount: this.follower.profiles[res.song].slides.length };
    if (res.switched) {
      this.emit('song', { type: 'song', ...this.last, switched: true, auto: this.autoSwitch });
      if (this.autoSwitch && res.itemId) {
        this.client
          .presentSlide(this.eventId, res.itemId, res.slide, this.conn)
          .then(() => {
            this.sent = { itemId: res.itemId, slide: res.slide };
            this.error = null;
          })
          .catch((err) => {
            this.error = err.message;
            this.emit('state', this.status());
          });
      }
    }
    return res;
  }

  status() {
    return {
      active: this.active,
      autoSwitch: this.autoSwitch,
      eventId: this.eventId,
      eventName: this.eventName,
      songs: this.items.map((s) => ({ songId: s.id, itemId: s.itemId, title: s.title })),
      current: this.last,
      error: this.error,
    };
  }
}

module.exports = SongSession;
