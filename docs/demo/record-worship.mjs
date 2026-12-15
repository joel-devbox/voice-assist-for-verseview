#!/usr/bin/env node
/**
 * Worship mode screenshots for the user guide (docs/media/worship-*.png).
 *
 * Starts the real app (release mode) next to a small stand-in for VerseVIEW's remote control that serves one event with
 * two real songs from VerseVIEW's songs.db, then drives the real UI in headless Chrome/Edge:
 *   1. About -> "Enable experimental Worship mode"
 *   2. The Worship bar with the event picked
 *   3. Worship mode running (the right panel with the detected song and slide tiles)
 * The detected slide in the last picture is sent to the page as the app's own "song" event, because no singer is
 * available while the pictures are taken.
 *
 *   node docs/demo/record-worship.mjs
 */

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import http from 'node:http';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..', '..');
const MEDIA = path.join(ROOT, 'docs', 'media');
const PORT = 3797;
const CDP_PORT = 9227;
const MOCK_PORT = 50021;
const BROWSERS = [
  process.env.CHROME_PATH,
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
].filter(Boolean);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(url, ms = 20000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    try {
      const r = await fetch(url);
      if (r.ok) return await r.json();
    } catch { /* retry */ }
    await sleep(250);
  }
  throw new Error(`timed out: ${url}`);
}

class Cdp {
  constructor(ws) {
    this.ws = new WebSocket(ws);
    this.id = 1;
    this.pending = new Map();
    this.ready = new Promise((res, rej) => { this.ws.addEventListener('open', res); this.ws.addEventListener('error', rej); });
    this.ws.addEventListener('message', (ev) => {
      const m = JSON.parse(ev.data);
      if (m.id && this.pending.has(m.id)) {
        const { res, rej } = this.pending.get(m.id);
        this.pending.delete(m.id);
        if (m.error) rej(new Error(m.error.message)); else res(m.result);
      }
    });
  }
  async send(method, params = {}) {
    await this.ready;
    const id = this.id++;
    return new Promise((res, rej) => { this.pending.set(id, { res, rej }); this.ws.send(JSON.stringify({ id, method, params })); });
  }
  async js(expression) {
    const r = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    return r.result ? r.result.value : undefined;
  }
  async shot(file) {
    const r = await this.send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(file, Buffer.from(r.data, 'base64'));
    console.log(`[Worship] wrote ${path.relative(ROOT, file)}`);
  }
}

async function main() {
  const browserExe = BROWSERS.find((p) => fs.existsSync(p));
  if (!browserExe) throw new Error('Chrome or Edge not found.');
  const songStore = require('../../lib/songs/songStore.js');
  const picks = [songStore.getSongByNumber(2813), songStore.getSongByNumber(3456)].filter(Boolean);
  if (picks.length < 2) throw new Error('songs.db with the Malayalam songbook is needed for these pictures.');
  const items = picks.map((s, i) => ({
    itemId: `itm_demo_${i + 1}`,
    type: 'lyrics',
    title: s.name,
    active: true,
    content: { lyrics: s.lyrics, lyrics2: s.lyrics2 },
    source: { songId: s.id },
  }));
  const events = [
    { id: 'evt_sunday', name: 'Sunday Worship', date: '2026-12-20', itemCount: items.length },
    { id: 'evt_recent_songs', name: 'Recent Songs', date: '2026-12-05', itemCount: 0 },
  ];
  const mock = http.createServer((req, res) => {
    const cmd = /[?&]command=(\d+)/.exec(req.url || '')?.[1];
    res.writeHead(200, { 'Content-Type': 'application/json' });
    if (cmd === '50') return res.end(JSON.stringify(events));
    if (cmd === '52') return res.end(JSON.stringify({ id: 'evt_sunday', name: 'Sunday Worship', showTwoLines: true, items }));
    if (cmd === '9') return res.end(JSON.stringify({ content1: '', content2: '', title: '' }));
    return res.end(JSON.stringify({ status: 'ok', version: '11.0' }));
  });
  await new Promise((r) => mock.listen(MOCK_PORT, '127.0.0.1', r));

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vv-worship-'));
  const server = spawn(process.execPath, [path.join(ROOT, 'server.js')], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(PORT), VV_RELEASE: '1', VV_OPEN_BROWSER: '0' },
    stdio: 'ignore',
  });
  let browser;
  let cdp;
  try {
    await waitFor(`http://127.0.0.1:${PORT}/api/health`);
    browser = spawn(browserExe, [
      '--headless=new', '--no-sandbox', '--disable-gpu', '--disable-extensions', '--no-first-run', '--remote-allow-origins=*',
      `--remote-debugging-port=${CDP_PORT}`, '--window-size=1120,760', `--user-data-dir=${path.join(tmp, 'profile')}`,
      `http://127.0.0.1:${PORT}/?notour=1`,
    ], { stdio: 'ignore' });
    const targets = await waitFor(`http://127.0.0.1:${CDP_PORT}/json`, 30000);
    cdp = new Cdp(targets.find((t) => t.type === 'page' && t.webSocketDebuggerUrl).webSocketDebuggerUrl);
    await cdp.send('Page.enable');
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1120, height: 760, deviceScaleFactor: 1, mobile: false });
    for (let i = 0; i < 40; i++) {
      await sleep(250);
      if (await cdp.js(`Boolean(document.getElementById('worshipEnableToggle') && (document.getElementById('aboutMeta')?.textContent||'').trim().length)`)) break;
    }
    await cdp.js(`document.getElementById('vvPort').value='${MOCK_PORT}'; document.getElementById('testConnBtn').click();`);
    await sleep(1200);

    // 1. About dialog with the experimental switch
    await cdp.js(`document.getElementById('aboutBtn')?.click(); document.getElementById('aboutModal').style.display='flex';`);
    await sleep(300);
    await cdp.js(`(() => { const l = document.getElementById('worshipEnableToggle').closest('label'); l.style.outline='3px solid #f59e0b'; l.style.outlineOffset='4px'; l.style.borderRadius='6px'; l.scrollIntoView({block:'center'}); })()`);
    await cdp.shot(path.join(MEDIA, 'worship-1-enable.png'));
    await cdp.js(`document.getElementById('worshipEnableToggle').click()`);
    await sleep(900);
    await cdp.js(`document.getElementById('closeAboutBtn').click(); document.getElementById('aboutModal').style.display='none';`);
    await sleep(400);

    // 2. The Worship bar with the event picked
    await cdp.js(`(async () => { document.getElementById('worshipEvent').dispatchEvent(new Event('focus')); })()`);
    await sleep(1200);
    await cdp.js(`(() => { const s = document.getElementById('worshipEvent'); s.value = 'evt_sunday'; document.getElementById('worshipBar').style.outline='3px solid #f59e0b'; document.getElementById('worshipBar').style.outlineOffset='-3px'; })()`);
    await cdp.shot(path.join(MEDIA, 'worship-2-bar.png'));

    // 3. Start, then show a detected slide
    await cdp.js(`document.getElementById('worshipBar').style.outline='none'; document.getElementById('worshipBtn').click();`);
    await sleep(2500);
    const status = await cdp.js(`fetch('/api/worship').then(r=>r.json())`);
    if (!status.worship?.active) throw new Error(`Worship mode did not start: ${JSON.stringify(status)}`);
    const first = status.worship.songs[0];
    const slideIdx = Math.min(2, (first.slides || []).length - 1);
    await cdp.js(`window.worshipUi.onMessage(${JSON.stringify({
      type: 'song', songId: first.songId, itemId: first.itemId, title: first.title, slide: slideIdx,
      slideCount: (first.slides || []).length, group: first.slides?.[slideIdx]?.group ?? 1,
      isChorus: Boolean(first.slides?.[slideIdx]?.isChorus), confidence: 0.82, switched: true, auto: false,
    })})`);
    await sleep(900);
    await cdp.shot(path.join(MEDIA, 'worship-3-live.png'));
    await cdp.js(`document.getElementById('worshipBtn').click()`);
    console.log('[Worship] done');
  } finally {
    try { cdp?.ws.close(); } catch { /* ignore */ }
    try { browser?.kill(); } catch { /* ignore */ }
    try { server.kill(); } catch { /* ignore */ }
    mock.close();
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* ignore */ }
  }
}

main().catch((err) => { console.error(err); process.exit(1); });
