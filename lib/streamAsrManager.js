'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawn, execFileSync } = require('node:child_process');
const { EventEmitter } = require('node:events');

const { ContextEngine } = require('./contextEngine');
const {
  PROTOCOL_VERSION,
  validatePythonEvent,
  validateUiEvent,
  checkProtocolVersion,
} = require('./protocolValidator');

const LOCAL_DATA_DIR = require('./appPaths').dataDir();
const BUNDLED_PYTHON_EXE = path.join(__dirname, '..', 'runtime', 'python', 'python.exe');
const VENV_PYTHON_EXE = path.join(LOCAL_DATA_DIR, 'venv', 'Scripts', 'python.exe');
const PYTHON_EXE = fs.existsSync(BUNDLED_PYTHON_EXE) ? BUNDLED_PYTHON_EXE : VENV_PYTHON_EXE;
const MODEL_DIR = path.join(LOCAL_DATA_DIR, 'models', 'sherpa-onnx-streaming-zipformer-en-2023-06-26');
const LOGS_DIR = path.join(LOCAL_DATA_DIR, 'logs');
const SCRIPT_PATH = path.join(__dirname, '..', 'service', 'stream_asr.py');

class StreamAsrManager extends EventEmitter {
  constructor(bibleStore) {
    super();
    this.bibleStore = bibleStore;
    this.contextEngine = new ContextEngine({ bibleStore, followReading: true });
    this.child = null;
    this.running = false;
    this.warm = false;
    this.activeDevice = null;
    this.sourceType = null;
    this.sourceLabel = null;
    this.modelName = 'Warming up offline models...';
    this.logStream = null;
    this.prevContext = null;
    this._lastContext = null;
    this.powerStatus = null;
    this.audioHealth = null;
    this.speculativePreview = true;
    this.speculativeAutoPaused = false;
    this._provHistory = []; // rolling window of last 10 provisional cards: { ref, tAudio, resolved, confirmed }
    this.schemaViolations = [];
  }

  getSchemaViolations() {
    return [...this.schemaViolations];
  }

  _emitUi(payload) {
    if (process.env.VV_RELEASE !== '1') {
      const check = validateUiEvent(payload);
      if (!check.ok) {
        this.schemaViolations.push({ dir: 'node->ui', type: payload?.type, errors: check.errors });
        console.error('[SCHEMA VIOLATION node->ui]', check.errors.join('; '));
      }
    }
    this.emit('event', payload);
  }

  isInstalled() {
    return fs.existsSync(PYTHON_EXE) && fs.existsSync(MODEL_DIR) && fs.existsSync(SCRIPT_PATH);
  }

  listDevices() {
    if (!fs.existsSync(PYTHON_EXE) || !fs.existsSync(SCRIPT_PATH)) return [];
    try {
      const out = execFileSync(PYTHON_EXE, [SCRIPT_PATH, '--list-devices'], {
        encoding: 'utf8',
        timeout: 8000,
      });
      return JSON.parse(out.trim() || '[]');
    } catch (err) {
      console.error('[StreamASR] listDevices failed:', err.message);
      return [];
    }
  }

  _openSessionLog() {
    try {
      fs.mkdirSync(LOGS_DIR, { recursive: true });
      const ts = new Date().toISOString().replace(/[:.]/g, '-');
      const logFile = path.join(LOGS_DIR, `session-${ts}.jsonl`);
      this.logStream = fs.createWriteStream(logFile, { flags: 'a' });
    } catch {
      this.logStream = null;
    }
  }

  _logEvent(obj) {
    if (!this.logStream) return;
    try {
      this.logStream.write(JSON.stringify({ ts: Date.now(), ...obj }) + '\n');
    } catch {
      // ignore
    }
  }

  getStatus() {
    return {
      protocolVersion: PROTOCOL_VERSION,
      installed: this.isInstalled(),
      running: this.running,
      device: this.activeDevice,
      sourceType: this.sourceType,
      sourceLabel: this.sourceLabel,
      model: this.modelName,
      parser: this.contextEngine.parserMode,
      pass1Only: /zipformer/i.test(this.modelName || '') && !/(parakeet|whisper)/i.test(this.modelName || ''),
      followReading: this.contextEngine.followReading,
      context: this._formatContext(),
      prevContext: this.prevContext,
      pinnedContext: this._formatPinned(),
      power: this.powerStatus,
      audioHealth: this.audioHealth,
      speculativePreview: this.speculativePreview,
      speculativeAutoPaused: this.speculativeAutoPaused,
      smartDedupe: this.contextEngine.smartDedupe,
    };
  }

  _formatPinned() {
    const p = this.contextEngine.getPinned();
    if (!p || !p.bookNum) return null;
    const names = this.bibleStore.getBookNames(p.bookNum);
    return {
      bookNum: p.bookNum,
      chNum: p.chapter,
      englishBook: names.englishBook,
      malayalamBook: names.malayalamBook,
    };
  }

  _trackContextChange(newCtx) {
    const prev = this._lastContext;
    if (
      prev &&
      prev.bookNum &&
      newCtx &&
      newCtx.bookNum &&
      (prev.bookNum !== newCtx.bookNum || prev.chNum !== newCtx.chNum)
    ) {
      this.prevContext = { ...prev };
    }
    this._lastContext = newCtx ? { ...newCtx } : null;
  }

  _formatContext() {
    const st = this.contextEngine.getState();
    if (!st.bookNum) return null;
    const names = this.bibleStore.getBookNames(st.bookNum);
    return {
      bookNum: st.bookNum,
      chNum: st.chapter,
      verseNum: st.verse,
      englishBook: names.englishBook,
      malayalamBook: names.malayalamBook,
    };
  }

  setFollowReading(enabled) {
    this.contextEngine.followReading = Boolean(enabled);
    this.emit('event', { type: 'status', ...this.getStatus() });
  }

  setSmartDedupe(enabled) {
    this.contextEngine.setSmartDedupe(Boolean(enabled));
    this.emit('event', { type: 'status', ...this.getStatus() });
  }

  setLiveRef({ bookNum, chNum, verseNum }) {
    this.contextEngine.setLiveRef({ bookNum, chapter: chNum, verse: verseNum });
  }

  setSpeculativePreview(enabled) {
    this.speculativePreview = Boolean(enabled);
    if (this.speculativePreview) {
      this.speculativeAutoPaused = false;
      this._provHistory = [];
    }
    this.emit('event', { type: 'status', ...this.getStatus() });
  }

  isSpeculationAllowed() {
    if (!this.speculativePreview) return false;
    // Auto-pause on noisy/clipping input
    if (this.audioHealth) {
      if ((this.audioHealth.clipsPerMin || 0) > 10 || (typeof this.audioHealth.snrDb === 'number' && this.audioHealth.snrDb < 8.0)) {
        this.speculativeAutoPaused = true;
        return false;
      }
    }
    // Auto-pause if rolling flip rate over last 10 resolved provisional cards > 10%
    const resolved = this._provHistory.filter((p) => p.resolved);
    if (resolved.length >= 5) {
      const flipped = resolved.filter((p) => !p.confirmed).length;
      if (flipped / resolved.length > 0.10) {
        this.speculativeAutoPaused = true;
        return false;
      }
    }
    this.speculativeAutoPaused = false;
    return true;
  }

  _recordProvisional(matches, tAudio) {
    for (const m of matches) {
      if (m.eventType !== 'candidate') continue;
      this._provHistory.push({ ref: m.reference, tAudio: Number(tAudio) || 0, resolved: false, confirmed: false });
      if (this._provHistory.length > 10) this._provHistory.shift();
    }
  }

  _reconcileProvisionals(finalMatches, tAudio) {
    const finalSet = new Set((finalMatches || []).map((m) => m.reference));
    const nowT = Number(tAudio) || 0;
    for (const p of this._provHistory) {
      if (p.resolved) continue;
      if (Math.abs(nowT - p.tAudio) <= 10.0) {
        p.resolved = true;
        p.confirmed = finalSet.has(p.ref);
      }
    }
    this.isSpeculationAllowed();
  }

  resetContext() {
    this.contextEngine.reset();
    this.prevContext = null;
    this._lastContext = null;
    this.emit('event', { type: 'context', context: null, prevContext: null, pinnedContext: null });
  }

  togglePinContext() {
    const currentPin = this.contextEngine.getPinned();
    if (currentPin) {
      this.contextEngine.unpinContext();
    } else {
      const st = this.contextEngine.getState();
      if (!st.bookNum) return null;
      this.contextEngine.pinContext({ bookNum: st.bookNum, chapter: st.chapter });
    }
    const pinned = this._formatPinned();
    this.emit('event', {
      type: 'context',
      context: this._formatContext(),
      prevContext: this.prevContext,
      pinnedContext: pinned,
    });
    return pinned;
  }

  restorePreviousContext() {
    if (!this.prevContext || !this.prevContext.bookNum) return null;
    const target = { ...this.prevContext };
    const current = this._formatContext();
    this.contextEngine.setState({
      bookNum: target.bookNum,
      chapter: target.chNum,
      verse: target.verseNum,
    });
    const restored = this._formatContext();
    this.prevContext = current && current.bookNum ? { ...current } : null;
    this._lastContext = restored ? { ...restored } : null;
    this.emit('event', { type: 'context', context: restored, prevContext: this.prevContext });
    return restored;
  }

  setContext({ bookNum, chNum, verseNum }) {
    this.contextEngine.setState({ bookNum, chapter: chNum, verse: verseNum });
    const ctx = this._formatContext();
    this._trackContextChange(ctx);
    this.emit('event', { type: 'context', context: ctx, prevContext: this.prevContext });
  }

  processText(text, type = 'final', tAudio = null, tWall = 0, source = 'mic', opts = {}) {
    const t0 = performance.now();
    const nowSec = tAudio !== null ? Number(tAudio) : Date.now() / 1000;
    const events = this.contextEngine.process({
      type,
      text,
      tStart: nowSec,
      tEnd: nowSec,
      explicitOnly: Boolean(opts.explicitOnly),
    });
    const parseMs = Math.round((performance.now() - t0) * 100) / 100;

    const ctx = this._formatContext();
    this._trackContextChange(ctx);
    const rawTrace = type === 'final' ? this.contextEngine.getLastTrace() : null;
    const trace = rawTrace && Array.isArray(rawTrace.topRejected)
      ? {
          ...rawTrace,
          topRejected: rawTrace.topRejected.map((r) => ({
            ...r,
            ref: typeof r.ref === 'string' ? r.ref.replace(/^Psalms\s+(\d)/, 'Psalm $1') : r.ref,
          })),
        }
      : rawTrace;
    this._logEvent({ type, source, text, tAudio: nowSec, tWall, parseMs, matches: events.length, ...(trace?.topRejected?.length ? { topRejected: trace.topRejected } : {}) });

    this.emit('event', {
      type,
      source,
      text,
      tAudio: nowSec,
      ...(opts.audioDurSec != null ? { audioDurSec: opts.audioDurSec } : {}),
      ...(opts.tSpeechEnd != null ? { tSpeechEnd: opts.tSpeechEnd } : {}),
      latencyMs: Math.round((tWall || 0) * 1000 + parseMs),
      context: ctx,
      prevContext: this.prevContext,
      pinnedContext: this._formatPinned(),
      ...(opts.pass1Only ? { pass1Only: true } : {}),
      ...(opts.lowEnglishness ? { lowEnglishness: true } : {}),
      trace,
    });

    if (events.length > 0) {
      const formatted = events.map((ev) => {
        const rangeVerses = [];
        if (ev.ref.verseEnd && ev.ref.verseEnd > ev.ref.verse && this.bibleStore) {
          const endCap = Math.min(ev.ref.verseEnd, ev.ref.verse + 19);
          for (let vNum = ev.ref.verse; vNum <= endCap; vNum++) {
            const vd = this.bibleStore.getVerse(ev.ref.bookNum, ev.ref.chapter, vNum);
            if (vd) {
              rangeVerses.push({
                verseNum: vNum,
                englishText: vd.englishText || '',
                malayalamText: vd.malayalamText || '',
              });
            }
          }
        }
        return {
          ...(ev.verseData || {}),
          bookNum: ev.ref.bookNum,
          chNum: ev.ref.chapter,
          verseNum: ev.ref.verse,
          verseEnd: ev.ref.verseEnd || null,
          activeVerse: ev.ref.verse,
          rangeVerses: rangeVerses.length > 1 ? rangeVerses : null,
          reference: (() => {
            const displayBook = this.bibleStore
              ? this.bibleStore.getBookNames(ev.ref.bookNum).englishBook
              : (ev.ref.bookNum === 19 ? 'Psalm' : ev.ref.book);
            const base = ev.verseData?.reference || `${displayBook} ${ev.ref.chapter}:${ev.ref.verse}`;
            return ev.ref.verseEnd && ev.ref.verseEnd > ev.ref.verse
              ? `${base}-${ev.ref.verseEnd}`
              : base;
          })(),
          confidence: ev.confidence,
          matchType: ev.reason,
          eventType: ev.type, // 'candidate' | 'confirmed'
          evidenceText: ev.evidenceText,
        };
      });
      this._logEvent({ type: 'verses', verses: formatted.map((v) => ({ ref: v.reference, eventType: v.eventType, confidence: v.confidence })) });
      this.emit('event', {
        type: 'verses',
        matches: formatted,
        context: ctx,
      });
      return { matches: formatted, context: ctx };
    }

    return { matches: [], context: ctx };
  }

  prewarm() {
    if (this.child || !this.isInstalled()) return;
    this.warm = false;
    this.modelName = 'Warming up offline models...';

    const refinerMode = process.env.VV_REFINER || 'parakeet';
    const args = [SCRIPT_PATH, '--model-dir', MODEL_DIR, '--parakeet-dir', path.join(LOCAL_DATA_DIR, 'models', 'sherpa-onnx-nemo-parakeet-tdt-0.6b-v2-int8'), '--refiner', refinerMode, '--standby'];
    const child = spawn(PYTHON_EXE, args, {
      env: {
        ...process.env,
        OMP_NUM_THREADS: '4',
        OMP_WAIT_POLICY: 'PASSIVE',
        PYTHONUNBUFFERED: '1',
      },
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    this.child = child;
    this.emit('event', { type: 'status', ...this.getStatus() });

    let buf = '';
    child.stdout.on('data', (chunk) => {
      if (this.child !== child) return;
      buf += chunk.toString('utf8');
      let nl;
      while ((nl = buf.indexOf('\n')) !== -1) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line.startsWith('{')) continue;
        try {
          const msg = JSON.parse(line);
          if (this.child !== child) return;
          this.handlePythonMessage(msg);
        } catch {
          // ignore malformed line
        }
      }
    });

    child.stderr.on('data', (chunk) => {
      const s = chunk.toString('utf8').trim();
      if (s && !s.includes('InitHotwords')) {
        console.error('[StreamASR stderr]', s);
      }
    });

    child.on('close', (code) => {
      if (this.child !== child) return;
      this.running = false;
      this.warm = false;
      this.child = null;
      if (this.logStream) {
        this.logStream.end();
        this.logStream = null;
      }
      this.emit('event', { type: 'status', ...this.getStatus(), exitCode: code });
    });
  }

  handlePythonMessage(msg) {
    if (process.env.VV_RELEASE !== '1') {
      const check = validatePythonEvent(msg);
      if (!check.ok) {
        this.schemaViolations.push({ dir: 'python->node', type: msg?.type, errors: check.errors });
        console.error('[SCHEMA VIOLATION python->node]', check.errors.join('; '));
      }
    }
    if (msg.type === 'warm' || msg.type === 'ready') {
      const verCheck = checkProtocolVersion(msg.protocolVersion);
      if (!verCheck.ok) {
        this.running = false;
        this.warm = false;
        console.error('[StreamASR protocol mismatch]', verCheck.message);
        this._emitUi({ type: 'status', ...this.getStatus(), error: verCheck.message });
        return { ok: false, error: verCheck.message };
      }
    }
    if (msg.type === 'warm') {
      this.warm = true;
      if (msg.model) this.modelName = msg.model;
      if (msg.power) this.powerStatus = msg.power;
      this._emitUi({ type: 'status', ...this.getStatus() });
    } else if (msg.type === 'ready') {
      this.activeDevice = msg.device || this.activeDevice;
      this.sourceType = msg.sourceType || this.sourceType || (String(this.activeDevice || '').startsWith('loopback:') ? 'loopback' : 'mic');
      this.sourceLabel = msg.sourceLabel || `${this.sourceType === 'loopback' ? 'Loopback' : this.sourceType === 'wav' ? 'File' : 'Mic'}: ${this.activeDevice || 'Default'}`;
      if (msg.model) this.modelName = msg.model;
      if (msg.power) this.powerStatus = msg.power;
      this._emitUi({ type: 'status', ...this.getStatus() });
    } else if (msg.type === 'stopped') {
      this._emitUi({ type: 'status', ...this.getStatus() });
    } else if (msg.type === 'error') {
      console.error('[StreamASR error]', msg.error);
      this.running = false;
      this._emitUi({ type: 'status', ...this.getStatus(), error: msg.error });
    } else if (msg.type === 'level') {
      if (msg.audioHealth) this.audioHealth = msg.audioHealth;
      if (this.running) this._emitUi({ type: 'level', rms: msg.rms, audioHealth: msg.audioHealth });
    } else if (msg.type === 'partial') {
      // Speculative Pass-1 preview ONLY when enabled, not noisy, flip rate <= 10%, and stable endpoint handoff
      if (this.running) {
        if (msg.stable && this.isSpeculationAllowed()) {
          const cleanPartial = String(msg.text || '').replace(/\s*\.\.\.\s*$/, '').trim();
          const res = this.processText(cleanPartial, 'partial', msg.tAudio, msg.tWall || 0, 'mic', { explicitOnly: true });
          if (res.matches && res.matches.length) this._recordProvisional(res.matches, msg.tAudio);
        } else {
          this._emitUi({ type: 'partial', text: msg.text, tAudio: msg.tAudio });
        }
      }
    } else if (msg.type === 'final') {
      if (this.running) {
        const { estimateEnglishness } = require('./refparse/lexicon');
        const toks = String(msg.text || '').toLowerCase().split(/\s+/).filter(Boolean);
        const lowEng = toks.length >= 3 && estimateEnglishness(toks) < 0.45;
        const pass1Only = Boolean(msg.skipped || msg.prioritySkipped || msg.overflow);
        const res = this.processText(msg.text, 'final', msg.tAudio, msg.tWall, 'mic', {
          audioDurSec: msg.audioDurSec ?? null,
          tSpeechEnd: msg.tSpeechEnd ?? null,
          pass1Only,
          lowEnglishness: lowEng,
        });
        this._reconcileProvisionals(res.matches, msg.tAudio);
      }
    }
    return { ok: true };
  }

  _sendCmd(obj) {
    if (!this.child || !this.child.stdin || this.child.stdin.destroyed) return false;
    try {
      this.child.stdin.write(JSON.stringify(obj) + '\n');
      return true;
    } catch {
      return false;
    }
  }

  start({ device = 'default', sourceType = null } = {}) {
    if (!this.isInstalled()) {
      throw new Error('Offline streaming ASR (sherpa-onnx Zipformer) is not installed in %LOCALAPPDATA%\\VoiceAssistForVerseVIEW.');
    }
    if (!this.child) {
      this.prewarm();
    }
    if (!this.logStream) {
      this._openSessionLog();
    }
    const devStr = String(device);
    const effectiveType = sourceType || (devStr.toLowerCase().startsWith('loopback:') ? 'loopback' : 'mic');
    this.running = true;
    this.activeDevice = devStr;
    this.sourceType = effectiveType;
    this.sourceLabel = `${effectiveType === 'loopback' ? 'Loopback' : effectiveType === 'wav' ? 'File' : 'Mic'}: ${devStr}`;
    this._sendCmd({ cmd: 'start', device: devStr, sourceType: effectiveType });
    this.emit('event', { type: 'status', ...this.getStatus() });
  }

  stop() {
    this.running = false;
    this._sendCmd({ cmd: 'stop' });
    if (this.logStream) {
      this.logStream.end();
      this.logStream = null;
    }
    this.emit('event', { type: 'status', ...this.getStatus() });
  }

  shutdown() {
    const child = this.child;
    this.running = false;
    this.warm = false;
    this.child = null;

    if (child) {
      try { child.stdout?.removeAllListeners('data'); } catch {}
      try { child.stderr?.removeAllListeners('data'); } catch {}
      try { child.stdin?.write(JSON.stringify({ cmd: 'quit' }) + '\n'); } catch {}
      try { child.stdin?.end(); } catch {}
      const pid = child.pid;
      try {
        child.kill('SIGKILL');
      } catch {
        // ignore
      }
      if (process.platform === 'win32' && pid) {
        try {
          execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], {
            stdio: 'ignore',
            timeout: 3000,
          });
        } catch {
          // process already exited
        }
      }
    }
    if (this.logStream) {
      this.logStream.end();
      this.logStream = null;
    }
  }
}

module.exports = StreamAsrManager;
