'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { exec } = require('node:child_process');

const bibleStore = require('./lib/bibleStore');
const vvClient = require('./lib/verseviewClient');
const StreamAsrManager = require('./lib/streamAsrManager');
const SongSession = require('./lib/songs/songSession');
const modelInstaller = require('./lib/modelInstaller');
const { checkRequestSecurity } = require('./lib/httpSecurity');
const { exportWebVtt, exportSrt, writeServerExportFile } = require('./lib/subtitleCodec');
const { recordFeedback, exportLogsZip } = require('./lib/supportLogs');
const PKG = require('./package.json');

const PORT = Number(process.env.PORT) || 3737;
const PUBLIC_DIR = path.join(__dirname, 'public');
const SESSION_TOKEN = crypto.randomBytes(16).toString('hex');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

const asrManager = new StreamAsrManager(bibleStore);
const sseClients = new Set();
let idleStopTimer = null;
let windowlessExitTimer = null;

function broadcastSse(payload) {
  const frame = `data: ${JSON.stringify(payload)}\n\n`;
  for (const res of sseClients) {
    try {
      res.write(frame);
    } catch {
      sseClients.delete(res);
    }
  }
}

asrManager.on('event', broadcastSse);

// Experimental, off by default: nothing of the song follower runs (or touches songs.db) until it is enabled.
let worshipEnabled = process.env.VV_WORSHIP === '1';
let lastVvConn = { host: '127.0.0.1', port: 3500, pin: '' };
const recordVvConn = (conn) => {
  if (conn && (conn.host || conn.port || conn.pin)) {
    lastVvConn = {
      host: conn.host || lastVvConn.host,
      port: conn.port || lastVvConn.port,
      pin: conn.pin !== undefined ? conn.pin : lastVvConn.pin,
    };
  }
};
const songSession = new SongSession({ client: vvClient });
asrManager.songSession = songSession;
songSession.on('song', broadcastSse);
songSession.on('state', (status) => {
  const active = Boolean(status && status.active);
  asrManager.setWorshipMode(active, active && typeof songSession.ctcSongs === 'function' ? songSession.ctcSongs() : null);
  broadcastSse({ type: 'worship', worship: status });
});

asrManager.on('hotkey', (msg) => {
  if (!msg || msg.action !== 'panic_pause') return;
  const reason = 'Paused by hotkey (Ctrl+Shift+Space)';
  if (songSession.active) songSession.pauseByOperator(reason);
  broadcastSse({ type: 'panic_pause', reason });
  const conn = songSession.active && songSession.conn && songSession.conn.host ? songSession.conn : lastVvConn;
  vvClient.control('close', conn).catch(() => {});
});

function sendJson(res, status, data) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(data));
}

async function readBody(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const raw = Buffer.concat(chunks).toString('utf8');
  return raw ? JSON.parse(raw) : {};
}

const server = http.createServer(async (req, res) => {
  const urlPath = (req.url || '/').split('?')[0];

  try {
    // Phase 4 Item 2: Host check on EVERY request + Origin check on EVERY POST (no ACAO ever sent)
    const preCheck = checkRequestSecurity(req, { port: PORT, sessionToken: SESSION_TOKEN, requireToken: false });
    if (!preCheck.ok) {
      return sendJson(res, preCheck.status, { ok: false, error: preCheck.error });
    }

    // Require session token on EVERY state-changing POST endpoint
    let parsedPostBody = null;
    if (req.method === 'POST') {
      parsedPostBody = await readBody(req);
      const tokCheck = checkRequestSecurity(req, {
        port: PORT,
        sessionToken: SESSION_TOKEN,
        requireToken: true,
        body: parsedPostBody,
      });
      if (!tokCheck.ok) {
        return sendJson(res, tokCheck.status, { ok: false, error: tokCheck.error });
      }
    }

    if (req.method === 'GET' && urlPath === '/api/health') {
      bibleStore.init();
      return sendJson(res, 200, {
        ok: true,
        hasEnglishDb: Boolean(bibleStore.dbs.en),
        hasMalayalamDb: Boolean(bibleStore.dbs.ml),
        asr: asrManager.getStatus(),
      });
    }

    if (req.method === 'GET' && urlPath === '/api/events') {
      if (idleStopTimer) {
        clearTimeout(idleStopTimer);
        idleStopTimer = null;
      }
      if (windowlessExitTimer) {
        clearTimeout(windowlessExitTimer);
        windowlessExitTimer = null;
      }
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
      });
      res.write(`data: ${JSON.stringify({ type: 'status', ...asrManager.getStatus() })}\n\n`);
      sseClients.add(res);
      req.on('close', () => {
        sseClients.delete(res);
        // Auto-release mic 3s after the last browser tab closes (allows normal F5 refresh)
        if (sseClients.size === 0 && asrManager.running) {
          idleStopTimer = setTimeout(() => {
            idleStopTimer = null;
            if (sseClients.size === 0 && asrManager.running) {
              console.log('[Server] All browser tabs closed — stopping mic capture.');
              asrManager.stop();
            }
          }, 3000);
          idleStopTimer.unref();
        }
        // In windowless mode, auto-exit server 12s after the last browser tab closes so nothing lingers
        if (process.env.VV_WINDOWLESS === '1' && sseClients.size === 0) {
          windowlessExitTimer = setTimeout(() => {
            windowlessExitTimer = null;
            if (sseClients.size === 0) {
              console.log('[Server] Windowless mode: all tabs closed — shutting down cleanly.');
              shutdown();
            }
          }, 12000);
          windowlessExitTimer.unref();
        }
      });
      return;
    }

    if (req.method === 'GET' && urlPath === '/api/devices') {
      return sendJson(res, 200, { ok: true, devices: asrManager.listDevices() });
    }

    if (req.method === 'POST' && urlPath === '/api/listen/start') {
      const body = parsedPostBody;
      if (typeof body.followReading === 'boolean') {
        asrManager.setFollowReading(body.followReading);
      }
      asrManager.start({
        device: body.device ?? 'default',
        sourceType: body.sourceType || null,
        wav: body.wav || null,
        realtime: Boolean(body.realtime),
      });
      return sendJson(res, 200, { ok: true, status: asrManager.getStatus() });
    }

    if (req.method === 'POST' && urlPath === '/api/listen/stop') {
      asrManager.stop();
      return sendJson(res, 200, { ok: true, status: asrManager.getStatus() });
    }

    if (req.method === 'POST' && urlPath === '/api/settings') {
      const body = parsedPostBody;
      if (typeof body.followReading === 'boolean') {
        asrManager.setFollowReading(body.followReading);
      }
      if (typeof body.speculativePreview === 'boolean') {
        asrManager.setSpeculativePreview(body.speculativePreview);
      }
      if (typeof body.smartDedupe === 'boolean') {
        asrManager.setSmartDedupe(body.smartDedupe);
      }
      if (typeof body.quoteMatcher === 'boolean') {
        asrManager.setQuoteMatcher(body.quoteMatcher);
      }
      if (typeof body.mlRefSpotter === 'boolean') {
        asrManager.setMlRefSpotter(body.mlRefSpotter);
      }
      if (typeof body.diagnostics === 'boolean') {
        asrManager.setDiagnostics(body.diagnostics);
      }
      if (typeof body.worshipEnabled === 'boolean') {
        worshipEnabled = body.worshipEnabled;
        if (!worshipEnabled) songSession.stop();
      }
      if (typeof body.language === 'string' && (body.language === 'en' || body.language === 'ml' || body.language === 'ml-service')) {
        asrManager.setLanguage(body.language);
      }
      return sendJson(res, 200, { ok: true, status: asrManager.getStatus(), worshipEnabled });
    }

    if (req.method === 'POST' && urlPath === '/api/models/install') {
      const reqKind = parsedPostBody.kind;
      const kind = reqKind === 'english' ? 'english' : reqKind === 'vocal' ? 'vocal' : 'malayalam';
      if (asrManager.running) return sendJson(res, 409, { ok: false, error: 'Stop listening before installing models.' });
      modelInstaller.start(kind);
      return sendJson(res, 200, { ok: true, modelInstall: modelInstaller.status() });
    }

    if (req.method === 'POST' && urlPath === '/api/context/reset') {
      asrManager.resetContext();
      return sendJson(res, 200, { ok: true, context: null, prevContext: null });
    }

    if (req.method === 'POST' && urlPath === '/api/context/previous') {
      const restored = asrManager.restorePreviousContext();
      return sendJson(res, 200, { ok: Boolean(restored), context: restored, prevContext: asrManager.prevContext });
    }

    if (req.method === 'POST' && urlPath === '/api/context/pin') {
      const pinned = asrManager.togglePinContext();
      return sendJson(res, 200, { ok: true, pinnedContext: pinned, context: asrManager.getStatus().context });
    }

    if (req.method === 'POST' && urlPath === '/api/context/return-anchor') {
      const ce = asrManager.contextEngine;
      const anchor = ce && typeof ce.getDominantAnchor === 'function' ? ce.getDominantAnchor() : null;
      if (anchor) {
        ce._updateContext({
          book: anchor.book,
          bookNum: anchor.bookNum,
          chapter: anchor.chapter,
          verse: anchor.verse || 1,
          evidenceText: 'Return to Anchor',
          now: Date.now() / 1000,
          forceSwitch: true,
        });
      }
      return sendJson(res, 200, { ok: Boolean(anchor), anchor, context: asrManager.getStatus().context });
    }

    if (req.method === 'POST' && urlPath === '/api/quit') {
      sendJson(res, 200, { ok: true, message: 'Shutting down Voice Assist for VerseVIEW...' });
      setTimeout(() => shutdown(), 120);
      return;
    }

    if (req.method === 'POST' && urlPath === '/api/parse') {
      const body = parsedPostBody;
      const text = String(body.text || '');
      const type = body.type === 'partial' ? 'partial' : 'final';
      const result = asrManager.processText(text, type, null, 0, 'manual');
      return sendJson(res, 200, { ok: true, ...result });
    }

    if (req.method === 'GET' && urlPath === '/api/help-examples') {
      try {
        const docsPath = path.join(__dirname, 'test', 'docs-examples.json');
        const payload = JSON.parse(fs.readFileSync(docsPath, 'utf8'));
        return sendJson(res, 200, { ok: true, ...payload });
      } catch (err) {
        return sendJson(res, 200, { ok: false, examples: [], error: err.message });
      }
    }

    if (req.method === 'GET' && urlPath === '/api/verseview/config') {
      const auth = vvClient.readLocalAuthConfig();
      const st = asrManager.getStatus();
      return sendJson(res, 200, {
        defaultHost: '127.0.0.1',
        defaultPort: 50010,
        pinRequired: Boolean(auth.required),
        pinHint: auth.pin || '',
        asrInstalled: asrManager.isInstalled(),
        sessionToken: SESSION_TOKEN,
        appVersion: PKG.version || '1.0.0-rc.15',
        parser: st.parser || 'v2',
        primaryBible: bibleStore.primaryVersionName || 'English (KJV)',
        secondaryBible: bibleStore.secondaryVersionName || null,
        releasesUrl: 'https://github.com/joel-devbox/voice-assist-for-verseview/releases',
      });
    }

    if (req.method === 'POST' && urlPath === '/api/feedback') {
      const body = parsedPostBody;
      const out = recordFeedback({
        kind: body.kind,
        reference: body.reference || null,
        transcriptSnippet: body.transcriptSnippet || '',
        context: body.context || asrManager.getStatus().context,
        note: body.note || '',
      });
      return sendJson(res, 200, out);
    }

    if (req.method === 'POST' && urlPath === '/api/export-logs') {
      const body = parsedPostBody;
      if (body.exportDir !== undefined || body.path !== undefined || body.filename !== undefined) {
        return sendJson(res, 400, { ok: false, error: 'Client-supplied export paths are not allowed' });
      }
      const st = asrManager.getStatus();
      const out = exportLogsZip({
        appVersion: PKG.version || '1.0.0-rc.15',
        parser: st.parser || 'v2',
        model: st.model || '',
        primaryBible: bibleStore.primaryVersionName || 'English (KJV)',
        secondaryBible: bibleStore.secondaryVersionName || null,
      });
      return sendJson(res, 200, out);
    }

    if (req.method === 'POST' && urlPath === '/api/export') {
      const body = parsedPostBody;
      // Reject any client-supplied path/filename/dir: /api/export writes ONLY to %LOCALAPPDATA%\VoiceAssistForVerseVIEW\exports\ with a server-generated name
      if (body.exportDir !== undefined || body.path !== undefined || body.filename !== undefined) {
        return sendJson(res, 400, { ok: false, error: 'Client-supplied export paths are not allowed' });
      }
      const format = body.format === 'srt' ? 'srt' : 'vtt';
      const includeFillers = Boolean(body.includeFillers);
      const blocks = Array.isArray(body.blocks) ? body.blocks : [];
      const content = format === 'srt'
        ? exportSrt(blocks, { includeFillers })
        : exportWebVtt(blocks, { includeFillers });
      const filePath = writeServerExportFile(format, content);
      return sendJson(res, 200, { ok: true, format, filePath, content });
    }

    if (req.method === 'POST' && urlPath === '/api/verseview/present') {
      const body = parsedPostBody;
      const { bookNum, chNum, verseNum, host, port, pin } = body;
      recordVvConn({ host, port, pin });
      const out = await vvClient.presentVerse(bookNum, chNum, verseNum, {
        host,
        port,
        pin,
      });
      asrManager.setContext({ bookNum, chNum, verseNum });
      asrManager.setLiveRef({ bookNum, chNum, verseNum });
      return sendJson(res, 200, { ok: true, response: out });
    }

    if (req.method === 'GET' && urlPath === '/api/worship') {
      return sendJson(res, 200, { ok: true, enabled: worshipEnabled, vocalInstalled: asrManager.isVocalInstalled(), worship: songSession.status() });
    }

    if (req.method === 'POST' && urlPath.startsWith('/api/worship/') && !worshipEnabled) {
      return sendJson(res, 403, { ok: false, error: 'Worship mode is an experimental feature. Enable it in About.' });
    }

    if (req.method === 'POST' && urlPath === '/api/worship/events') {
      const { host, port, pin } = parsedPostBody;
      recordVvConn({ host, port, pin });
      const events = await songSession.listEvents({ host, port, pin });
      return sendJson(res, 200, { ok: true, events: events.map((e) => ({ id: e.id, name: e.name, date: e.date, itemCount: e.itemCount })) });
    }

    if (req.method === 'POST' && urlPath === '/api/worship/start') {
      const { eventId, autoSwitch, host, port, pin } = parsedPostBody;
      recordVvConn({ host, port, pin });
      const worship = await songSession.start({ eventId: String(eventId || ''), autoSwitch: Boolean(autoSwitch), conn: { host, port, pin } });
      return sendJson(res, 200, { ok: true, worship });
    }

    if (req.method === 'POST' && urlPath === '/api/worship/stop') {
      return sendJson(res, 200, { ok: true, worship: songSession.stop() });
    }

    if (req.method === 'POST' && urlPath === '/api/worship/auto') {
      return sendJson(res, 200, { ok: true, worship: songSession.setAutoSwitch(Boolean(parsedPostBody.autoSwitch)) });
    }

    if (req.method === 'POST' && urlPath === '/api/worship/suggest/follow') {
      return sendJson(res, 200, { ok: true, worship: songSession.followSuggestion(parsedPostBody.songId) });
    }

    if (req.method === 'POST' && urlPath === '/api/worship/suggest/dismiss') {
      return sendJson(res, 200, { ok: true, worship: songSession.dismissSuggestion() });
    }

    if (req.method === 'POST' && urlPath === '/api/worship/jump-chorus') {
      return sendJson(res, 200, { ok: true, worship: songSession.jumpToChorus() });
    }

    if (req.method === 'POST' && urlPath === '/api/verseview/control') {
      const body = parsedPostBody;
      const { action, host, port, pin } = body;
      recordVvConn({ host, port, pin });
      const out = await vvClient.control(action, { host, port, pin });
      return sendJson(res, 200, { ok: true, response: out });
    }

    // Serve static files from public/
    const rel = urlPath === '/' ? 'index.html' : urlPath.replace(/^\/+/, '');
    const filePath = path.normalize(path.join(PUBLIC_DIR, rel));
    if (!filePath.startsWith(PUBLIC_DIR) || !fs.existsSync(filePath)) {
      res.writeHead(404);
      return res.end('Not found');
    }

    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
      'Cache-Control': 'no-store',
    });
    fs.createReadStream(filePath).pipe(res);
  } catch (err) {
    console.error('[Server Error]', err);
    sendJson(res, 500, { ok: false, error: err.message });
  }
});

function shutdown() {
  asrManager.shutdown();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 1500).unref();
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
process.on('SIGHUP', shutdown);
process.on('exit', () => {
  asrManager.shutdown();
});
process.on('uncaughtException', (err) => {
  console.error('[Server UncaughtException]', err);
  asrManager.shutdown();
  process.exit(1);
});

bibleStore.init();
server.on('error', (err) => {
  if (err && err.code === 'EADDRINUSE') {
    const url = `http://127.0.0.1:${PORT}`;
    console.log(`[Server] Already running at ${url}`);
    if (process.env.VV_OPEN_BROWSER === '1' && process.platform === 'win32') {
      exec(`start "" "${url}"`);
    }
    setTimeout(() => process.exit(0), 500);
    return;
  }
  console.error('[Server Error]', err);
  process.exit(1);
});
server.listen(PORT, '127.0.0.1', () => {
  const url = `http://127.0.0.1:${PORT}`;
  console.log(`Voice Assist for VerseVIEW (Streaming Offline ASR) running at ${url}`);
  // Pre-warm offline ASR models in standby (no microphone opened until user clicks Start Listening)
  asrManager.prewarm();
  // Auto-open browser only when launched via the .bat launcher, AFTER the server is 100% ready
  if (process.env.VV_OPEN_BROWSER === '1' && process.platform === 'win32') {
    exec(`start "" "${url}"`);
  }
});
