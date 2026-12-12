#!/usr/bin/env node
/**
 * Scripted UI Demo Recorder & Verifier for Voice Assist for VerseVIEW.
 *
 * Drives the real UI through the typed Detect box (no sermon audio, no test-only
 * server hooks, runs under VV_RELEASE=1) via headless Chrome/Edge CDP:
 *   1. Turn to Psalm 23 -> verse 1
 *   2. "next verse" -> Psalm 23:2
 *   3. Book switch + range: "Turn to John chapter 3 verse 16 to 18" + tile flicking (v.17, > v.18)
 *   4. Brief aside ("We also read in Exodus chapter 20 verse 3") -> preserves John 3 context
 *   5. "Now look at verse 16" -> resolves back to John 3:16
 *   6. Auto-Present (>=80%) on "Turn to Romans chapter 8 verse 28"
 *   7. In-app ? Help modal (backed by test/docs-examples.json)
 *
 * Usage:
 *   node docs/demo/record-demo.mjs                # generates docs/media/demo.gif + docs/media/screen-tour.png
 *   node docs/demo/record-demo.mjs --verify-only  # CI mode: asserts every UI step & exits 0/1
 */

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import { spawn, execFileSync } from 'node:child_process';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..', '..');
const MEDIA_DIR = path.join(ROOT, 'docs', 'media');
const OUT_GIF = path.join(MEDIA_DIR, 'demo.gif');
const OUT_TOUR_PNG = path.join(MEDIA_DIR, 'screen-tour.png');
const VERIFY_ONLY = process.argv.includes('--verify-only');
const PORT = 3796;
const CDP_PORT = 9226;

const BROWSER_PATHS = [
  process.env.CHROME_PATH,
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
].filter(Boolean);

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function waitForUrl(url, timeoutMs = 15000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url);
      if (res.ok) return await res.json();
    } catch {}
    await sleep(250);
  }
  throw new Error(`Timed out waiting for ${url}`);
}

class CdpClient {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.nextId = 1;
    this.pending = new Map();
    this.ready = new Promise((resolve, reject) => {
      this.ws.addEventListener('open', resolve);
      this.ws.addEventListener('error', reject);
    });
    this.ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message));
        else resolve(msg.result);
      }
    });
  }
  async send(method, params = {}) {
    await this.ready;
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async evalJs(expression) {
    const r = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) {
      const msg = r.exceptionDetails.exception?.description || r.exceptionDetails.text || 'JS eval error';
      throw new Error(msg);
    }
    return r.result ? r.result.value : undefined;
  }
  close() {
    try { this.ws.close(); } catch {}
  }
}

function encodeGif89a(frames, width, height, delayCs = 220) {
  const palette = [];
  for (let r = 0; r < 6; r++) {
    for (let g = 0; g < 6; g++) {
      for (let b = 0; b < 6; b++) {
        palette.push([Math.round((r * 255) / 5), Math.round((g * 255) / 5), Math.round((b * 255) / 5)]);
      }
    }
  }
  for (let i = 0; i < 40; i++) {
    const v = Math.round((i * 255) / 39);
    palette.push([v, v, v]);
  }
  const lut = new Uint8Array(32 * 32 * 32);
  for (let r5 = 0; r5 < 32; r5++) {
    const r = (r5 << 3) | (r5 >> 2);
    for (let g5 = 0; g5 < 32; g5++) {
      const g = (g5 << 3) | (g5 >> 2);
      for (let b5 = 0; b5 < 32; b5++) {
        const b = (b5 << 3) | (b5 >> 2);
        let best = 0;
        let bestDist = Infinity;
        for (let i = 0; i < 256; i++) {
          const dr = r - palette[i][0];
          const dg = g - palette[i][1];
          const db = b - palette[i][2];
          const d = dr * dr + dg * dg + db * db;
          if (d < bestDist) { bestDist = d; best = i; }
        }
        lut[(r5 << 10) | (g5 << 5) | b5] = best;
      }
    }
  }

  function lzwEncode(indices, minCodeSize) {
    const clearCode = 1 << minCodeSize;
    const eoiCode = clearCode + 1;
    let codeSize = minCodeSize + 1;
    let nextCode = eoiCode + 1;
    const dict = new Map();
    const outBytes = [];
    let bitBuf = 0;
    let bitCount = 0;
    const emit = (code) => {
      bitBuf |= code << bitCount;
      bitCount += codeSize;
      while (bitCount >= 8) {
        outBytes.push(bitBuf & 0xff);
        bitBuf >>= 8;
        bitCount -= 8;
      }
    };
    emit(clearCode);
    let prefix = indices[0];
    for (let i = 1; i < indices.length; i++) {
      const k = indices[i];
      const key = (prefix << 8) | k;
      const found = dict.get(key);
      if (found !== undefined) {
        prefix = found;
      } else {
        emit(prefix);
        if (nextCode < 4096) {
          dict.set(key, nextCode++);
          if (nextCode > (1 << codeSize) && codeSize < 12) codeSize++;
        } else {
          emit(clearCode);
          dict.clear();
          codeSize = minCodeSize + 1;
          nextCode = eoiCode + 1;
        }
        prefix = k;
      }
    }
    emit(prefix);
    emit(eoiCode);
    if (bitCount > 0) outBytes.push(bitBuf & 0xff);
    const blocks = [minCodeSize];
    for (let i = 0; i < outBytes.length; i += 255) {
      const len = Math.min(255, outBytes.length - i);
      blocks.push(len);
      for (let j = 0; j < len; j++) blocks.push(outBytes[i + j]);
    }
    blocks.push(0);
    return Buffer.from(blocks);
  }

  const chunks = [];
  const header = Buffer.alloc(13);
  header.write('GIF89a', 0, 'ascii');
  header.writeUInt16LE(width, 6);
  header.writeUInt16LE(height, 8);
  header[10] = 0xf7;
  chunks.push(header);

  const gct = Buffer.alloc(256 * 3);
  for (let i = 0; i < 256; i++) {
    gct[i * 3] = palette[i][0];
    gct[i * 3 + 1] = palette[i][1];
    gct[i * 3 + 2] = palette[i][2];
  }
  chunks.push(gct);
  chunks.push(Buffer.from([
    0x21, 0xff, 0x0b,
    0x4e, 0x45, 0x54, 0x53, 0x43, 0x41, 0x50, 0x45, 0x32, 0x2e, 0x30,
    0x03, 0x01, 0x00, 0x00, 0x00,
  ]));

  for (const frameRgb of frames) {
    const gce = Buffer.alloc(8);
    gce[0] = 0x21; gce[1] = 0xf9; gce[2] = 0x04; gce[3] = 0x00;
    gce.writeUInt16LE(delayCs, 4);
    chunks.push(gce);

    const imgDesc = Buffer.alloc(10);
    imgDesc[0] = 0x2c;
    imgDesc.writeUInt16LE(width, 5);
    imgDesc.writeUInt16LE(height, 7);
    chunks.push(imgDesc);

    const indices = new Uint8Array(width * height);
    for (let i = 0; i < width * height; i++) {
      const r = frameRgb[i * 3] >> 3;
      const g = frameRgb[i * 3 + 1] >> 3;
      const b = frameRgb[i * 3 + 2] >> 3;
      indices[i] = lut[(r << 10) | (g << 5) | b];
    }
    chunks.push(lzwEncode(indices, 8));
  }
  chunks.push(Buffer.from([0x3b]));
  return Buffer.concat(chunks);
}

function assert(cond, msg) {
  if (!cond) throw new Error(`Demo assertion failed: ${msg}`);
}

async function main() {
  const browserExe = BROWSER_PATHS.find((p) => fs.existsSync(p));
  if (!browserExe) throw new Error('Chrome or Edge not found on this machine.');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vv-demo-'));
  if (!VERIFY_ONLY) fs.mkdirSync(MEDIA_DIR, { recursive: true });

  // Local mock VerseVIEW HTTP responder so the demo shows a realistic "Connected to VerseVIEW" status
  const MOCK_VV_PORT = 50019;
  const mockVv = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ status: 'ok', version: '11.0' }));
  });
  await new Promise((resolve) => mockVv.listen(MOCK_VV_PORT, '127.0.0.1', resolve));

  console.log(`[Demo] Starting Voice Assist server (VV_RELEASE=1) on port ${PORT}...`);
  const server = spawn(process.execPath, [path.join(ROOT, 'server.js')], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(PORT), VV_RELEASE: '1', VV_OPEN_BROWSER: '0' },
    stdio: 'ignore',
  });

  let browser = null;
  let cdp = null;
  try {
    const health = await waitForUrl(`http://127.0.0.1:${PORT}/api/health`);
    assert(health.ok && health.asr?.parser === 'v2', `Expected parser=v2, got ${health.asr?.parser}`);

    browser = spawn(browserExe, [
      '--headless=new',
      '--no-sandbox',
      '--disable-gpu',
      '--disable-dev-shm-usage',
      '--disable-extensions',
      '--no-first-run',
      '--remote-allow-origins=*',
      `--remote-debugging-port=${CDP_PORT}`,
      '--window-size=1120,680',
      `--user-data-dir=${path.join(tmpDir, 'profile')}`,
      `http://127.0.0.1:${PORT}/?notour=1`,
    ], { stdio: 'ignore' });

    const targets = await waitForUrl(`http://127.0.0.1:${CDP_PORT}/json`, 30000);
    const pageTarget = targets.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
    assert(pageTarget, 'No CDP page target found');

    cdp = new CdpClient(pageTarget.webSocketDebuggerUrl);
    await cdp.send('Page.enable');
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 1120, height: 680, deviceScaleFactor: 1, mobile: false,
    });
    // Wait until UI DOM & loadInitialConfig() (sessionToken + initial config) have finished
    let uiReady = false;
    for (let i = 0; i < 40; i++) {
      await sleep(250);
      const ready = await cdp.evalJs(`Boolean(
        document.readyState === 'complete' &&
        document.getElementById('manualInput') &&
        document.getElementById('testConnBtn') &&
        (document.getElementById('aboutMeta')?.textContent || '').trim().length > 0
      )`);
      if (ready) { uiReady = true; break; }
    }
    assert(uiReady, 'UI loadInitialConfig did not complete within 10s');

    // Point the UI at our local mock VerseVIEW responder and wait for green Connected badge
    await cdp.evalJs(`
      (() => {
        const portEl = document.getElementById('vvPort');
        if (portEl) portEl.value = '${MOCK_VV_PORT}';
        document.getElementById('testConnBtn')?.click();
      })();
    `);
    let connected = false;
    let lastStatus = '';
    for (let i = 0; i < 32; i++) {
      await sleep(250);
      lastStatus = await cdp.evalJs(`document.getElementById('vvStatusText')?.textContent || ''`);
      if (lastStatus.includes('Connected')) { connected = true; break; }
    }
    assert(connected, `Mock VerseVIEW did not connect within 8s (status="${lastStatus}")`);

    // Inject floating caption banner for GIF frames
    await cdp.evalJs(`
      (() => {
        const bar = document.createElement('div');
        bar.id = '__demoBanner';
        Object.assign(bar.style, {
          position: 'fixed', left: '50%', bottom: '14px', transform: 'translateX(-50%)',
          background: 'rgba(15, 23, 42, 0.95)', color: '#f8fafc',
          border: '1px solid #3b82f6', borderRadius: '999px',
          padding: '9px 20px', fontSize: '14px', fontWeight: '600',
          boxShadow: '0 8px 24px rgba(0,0,0,0.45)', zIndex: '99999',
          fontFamily: 'system-ui, -apple-system, sans-serif', whiteSpace: 'nowrap'
        });
        document.body.appendChild(bar);
      })();
    `);

    const pngFiles = [];
    async function snap(name, caption) {
      if (VERIFY_ONLY) return;
      await cdp.evalJs(`document.getElementById('__demoBanner').textContent = ${JSON.stringify(caption)};`);
      await sleep(300);
      const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' });
      const file = path.join(tmpDir, `${name}.png`);
      fs.writeFileSync(file, Buffer.from(data, 'base64'));
      pngFiles.push(file);
      console.log(`  [Frame] ${name}: ${caption}`);
    }

    async function typePhrase(text) {
      await cdp.evalJs(`
        (() => {
          const inp = document.getElementById('manualInput');
          const btn = document.getElementById('manualParseBtn');
          inp.value = ${JSON.stringify(text)};
          btn.click();
        })();
      `);
      await sleep(650);
    }

    async function getTopCardTitle() {
      return cdp.evalJs(`document.querySelector('#verseQueue .verse-card .verse-ref')?.textContent?.trim() || ''`);
    }

    // 1. Psalm 23 -> verse 1
    await typePhrase('Turn to Psalm 23');
    await typePhrase('verse 1');
    const title1 = await getTopCardTitle();
    assert(title1.includes('Psalm 23:1'), `Expected Psalm 23:1, got "${title1}"`);
    await snap('01_psalm23', '1/7 — "Turn to Psalm 23" → "verse 1" detects Psalm 23:1');

    // 2. "next verse" -> Psalm 23:2
    await typePhrase('next verse');
    const title2 = await getTopCardTitle();
    assert(title2.includes('Psalm 23:2'), `Expected Psalm 23:2 after "next verse", got "${title2}"`);
    await snap('02_next_verse', '2/7 — Say "next verse" to step hands-free to Psalm 23:2');

    // 3. Book switch + Range ("John 3:16 to 18") + tile flicking
    await typePhrase('Turn to John chapter 3 verse 16 to 18');
    const title3 = await getTopCardTitle();
    assert(title3.includes('John 3:16-18'), `Expected John 3:16-18, got "${title3}"`);
    await snap('03_range', '3/7 — Book switch + range "John 3:16 to 18" → clickable verse tiles');

    await cdp.evalJs(`document.querySelector('.verse-pill[data-v="17"]')?.click();`);
    await sleep(350);
    await snap('04_tile17', '4/7 — Click tile v.17 (or press ← / →) to flick through the range');

    await cdp.evalJs(`document.querySelector('.verse-pill[title="Next verse in range"]')?.click();`);
    await sleep(350);
    const activeTile = await cdp.evalJs(`document.querySelector('.verse-pill.active')?.getAttribute('data-v')`);
    assert(activeTile === '18', `Expected active tile 18, got "${activeTile}"`);

    // 4. Aside ("Exodus 20:3") doesn't hijack John 3 anchor -> "Now look at verse 16" resolves to John 3:16
    await typePhrase('We also read in Exodus chapter 20 verse 3');
    await typePhrase('Now look at verse 16');
    const titleAside = await getTopCardTitle();
    assert(titleAside.includes('John 3:16'), `Expected John 3:16 after aside, got "${titleAside}"`);
    await snap('05_aside', '5/7 — Brief aside (Exodus 20:3) preserves your main John 3 anchor');

    // 5. Auto-Present (>=80%) on confident reference
    await cdp.evalJs(`const ap = document.getElementById('autoPresentToggle'); if (ap && !ap.checked) ap.click();`);
    await typePhrase('Turn to Romans chapter 8 verse 28');
    const title6 = await getTopCardTitle();
    assert(title6.includes('Romans 8:28'), `Expected Romans 8:28, got "${title6}"`);
    await snap('06_autopresent', '6/7 — Auto-Present (≥80%) projects confirmed matches automatically');

    // Capture clean annotated screen-tour PNG for docs/user-guide.md
    if (!VERIFY_ONLY) {
      await cdp.evalJs(`
        (() => {
          document.getElementById('__demoBanner').style.display = 'none';
          const addTag = (num, text, top, left) => {
            const el = document.createElement('div');
            el.className = '__tourCallout';
            el.textContent = num + ' ' + text;
            Object.assign(el.style, {
              position: 'fixed', top, left, zIndex: '99998',
              background: '#2563eb', color: '#fff', fontWeight: '700', fontSize: '12px',
              padding: '4px 10px', borderRadius: '999px', boxShadow: '0 4px 12px rgba(0,0,0,0.45)',
              fontFamily: 'system-ui, sans-serif'
            });
            document.body.appendChild(el);
          };
          addTag('1', 'VerseVIEW Connection & ? Help', '52px', '720px');
          addTag('2', 'Audio Source & Operator Toggles', '112px', '420px');
          addTag('3', 'Transcript & Screen Controls', '172px', '180px');
          addTag('4', 'Detected Verse Cards & Range Tiles', '172px', '780px');
        })();
      `);
      await sleep(250);
      const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' });
      fs.writeFileSync(OUT_TOUR_PNG, Buffer.from(data, 'base64'));
      console.log(`  [Tour] Saved ${OUT_TOUR_PNG} (${(fs.statSync(OUT_TOUR_PNG).size / 1024).toFixed(1)} KB)`);
      await cdp.evalJs(`
        document.querySelectorAll('.__tourCallout').forEach(e => e.remove());
        document.getElementById('__demoBanner').style.display = 'block';
      `);
    }

    // 6. Open in-app ? Help modal (backed by test/docs-examples.json)
    await cdp.evalJs(`document.getElementById('helpBtn')?.click();`);
    await sleep(500);
    const helpRows = await cdp.evalJs(`document.querySelectorAll('#helpExamplesBody tr').length`);
    assert(helpRows >= 15, `Expected >= 15 verified examples in Help modal, got ${helpRows}`);
    await snap('07_help', '7/7 — In-app ? Help cheat sheet (verified by npm run test:docs)');

    if (VERIFY_ONLY) {
      console.log(`[OK] Scripted UI demo verification PASSED (all 7 flows + ${helpRows} Help rows).`);
      return;
    }

    // Scale frames to 900x546 and encode animated GIF89a
    const targetW = 900;
    const targetH = 546;
    const rawRgbList = [];
    for (const png of pngFiles) {
      const rawOut = png.replace(/\.png$/, '.rgb');
      const psScript = `
        Add-Type -AssemblyName System.Drawing
        $src = [System.Drawing.Bitmap]::FromFile('${png.replace(/'/g, "''")}')
        $dst = New-Object System.Drawing.Bitmap(${targetW}, ${targetH})
        $g = [System.Drawing.Graphics]::FromImage($dst)
        $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
        $g.DrawImage($src, 0, 0, ${targetW}, ${targetH})
        $g.Dispose(); $src.Dispose()
        $rect = New-Object System.Drawing.Rectangle(0, 0, ${targetW}, ${targetH})
        $data = $dst.LockBits($rect, [System.Drawing.Imaging.ImageLockMode]::ReadOnly, [System.Drawing.Imaging.PixelFormat]::Format24bppRgb)
        $stride = $data.Stride
        $buf = New-Object byte[] ($stride * ${targetH})
        [System.Runtime.InteropServices.Marshal]::Copy($data.Scan0, $buf, 0, $buf.Length)
        $dst.UnlockBits($data); $dst.Dispose()
        $rgb = New-Object byte[] (${targetW} * ${targetH} * 3)
        $di = 0
        for ($y = 0; $y -lt ${targetH}; $y++) {
          $row = $y * $stride
          for ($x = 0; $x -lt ${targetW}; $x++) {
            $si = $row + ($x * 3)
            $rgb[$di++] = $buf[$si + 2]
            $rgb[$di++] = $buf[$si + 1]
            $rgb[$di++] = $buf[$si]
          }
        }
        [System.IO.File]::WriteAllBytes('${rawOut.replace(/'/g, "''")}', $rgb)
      `;
      execFileSync('powershell', ['-NoProfile', '-Command', psScript], { stdio: 'inherit' });
      rawRgbList.push(fs.readFileSync(rawOut));
    }

    const gifBuf = encodeGif89a(rawRgbList, targetW, targetH, 240);
    fs.writeFileSync(OUT_GIF, gifBuf);
    console.log(`[OK] Created ${OUT_GIF} (${(gifBuf.length / 1024).toFixed(1)} KB, ${rawRgbList.length} frames)`);
  } finally {
    if (cdp) cdp.close();
    if (browser) try { browser.kill(); } catch {}
    if (server) try { server.kill(); } catch {}
    try { mockVv.close(); } catch {}
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
