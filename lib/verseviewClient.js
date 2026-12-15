const fs = require('node:fs');
const path = require('node:path');

const REMOTE_AUTH_PATH = path.join(
  process.env.APPDATA || '',
  'VerseVIEW10',
  'vvdata',
  'network',
  'remote-auth.json'
);

class VerseVIEWClient {
  constructor() {
    this.tokenCache = new Map(); // key: `${host}:${port}:${pin}` -> token
  }

  readLocalAuthConfig() {
    try {
      if (fs.existsSync(REMOTE_AUTH_PATH)) {
        return JSON.parse(fs.readFileSync(REMOTE_AUTH_PATH, 'utf8'));
      }
    } catch {
      // ignore
    }
    return { required: false, pin: '' };
  }

  async _authenticate(baseUrl, pin) {
    const res = await fetch(`${baseUrl}/vvauth`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pin: String(pin || '') }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.ok) {
      throw new Error(
        data.error || `VerseVIEW PIN authentication failed (HTTP ${res.status})`
      );
    }
    return data.token || '';
  }

  async sendCommand(reqPath, { host = '127.0.0.1', port = 3500, pin = '' } = {}) {
    const baseUrl = `http://${host}:${port}`;
    const cacheKey = `${host}:${port}:${pin}`;
    let token = this.tokenCache.get(cacheKey) || '';

    const doRequest = async (tok) => {
      return fetch(`${baseUrl}/${reqPath}`, {
        method: 'GET',
        headers: tok ? { 'X-VV-Token': tok } : {},
      });
    };

    let res = await doRequest(token);

    if (res.status === 401) {
      const effectivePin = pin || this.readLocalAuthConfig().pin;
      if (!effectivePin) {
        throw new Error('VerseVIEW requires a 4-digit Remote PIN.');
      }
      token = await this._authenticate(baseUrl, effectivePin);
      this.tokenCache.set(cacheKey, token);
      res = await doRequest(token);
    }

    if (!res.ok) {
      throw new Error(`VerseVIEW returned HTTP ${res.status}`);
    }
    return res.text();
  }

  async presentVerse(bookNum, chNum, verseNum, conn) {
    const vIdx = Math.max(0, Number(verseNum) - 1);
    const reqPath = `bible_present.html?command=8&value=${bookNum}:${chNum}:${vIdx}?`;
    return this.sendCommand(reqPath, conn);
  }

  async listEvents(conn) {
    return JSON.parse(await this.sendCommand('index.html?command=50&value=0?', conn));
  }

  async getEvent(eventId, conn) {
    return JSON.parse(await this.sendCommand(`index.html?command=52&value=${encodeURIComponent(eventId)}?`, conn));
  }

  /** Present slide `slideIndex` (index in the list the operator sees, so 2-line slides when that mode is on) of an event item. */
  async presentSlide(eventId, itemId, slideIndex, conn) {
    const reqPath = `index.html?command=54&value=${encodeURIComponent(eventId)}&value2=${encodeURIComponent(itemId)}&value3=${Number(slideIndex)}?`;
    return this.sendCommand(reqPath, conn);
  }

  async control(action, conn) {
    const map = {
      next: 'bible_present.html?command=2&value=0?',
      prev: 'bible_present.html?command=3&value=0?',
      close: 'bible_present.html?command=4&value=0?',
      theme: 'bible_present.html?command=13&value=0?',
      logo: 'bible_present.html?command=14&value=0?',
      blank: 'bible_present.html?command=15&value=0?',
      status: 'index.html?command=9&value=0?',
    };
    const reqPath = map[action];
    if (!reqPath) throw new Error(`Unknown control action: ${action}`);
    return this.sendCommand(reqPath, conn);
  }
}

module.exports = new VerseVIEWClient();
