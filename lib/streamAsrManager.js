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

const modelInstaller = require('./modelInstaller');
const { maskProfanity, maskDeep } = require('./profanity');
const LOCAL_DATA_DIR = require('./appPaths').dataDir();
const BUNDLED_PYTHON_EXE = path.join(__dirname, '..', 'runtime', 'python', 'python.exe');
const VENV_PYTHON_EXE = path.join(LOCAL_DATA_DIR, 'venv', 'Scripts', 'python.exe');
const PYTHON_EXE = fs.existsSync(BUNDLED_PYTHON_EXE) ? BUNDLED_PYTHON_EXE : VENV_PYTHON_EXE;
const MODEL_DIR = path.join(LOCAL_DATA_DIR, 'models', 'sherpa-onnx-streaming-zipformer-en-2023-06-26');
const MODEL_DIR_PARAKEET = path.join(LOCAL_DATA_DIR, 'models', 'sherpa-onnx-nemo-parakeet-tdt-0.6b-v2-int8');
const MODEL_DIR_ML = path.join(LOCAL_DATA_DIR, 'models', 'sherpa-onnx-indicconformer-ml-int8');
const ML_MODEL_FILE = path.join(MODEL_DIR_ML, 'model.int8.onnx');
const ML_TOKENS_FILE = path.join(MODEL_DIR_ML, 'tokens.txt');
// Optional second Malayalam engine (SraVaani-1.0, int8 NeMo CTC). Used only when installed; VV_SRAVAANI=0 turns it off.
const MODEL_DIR_SV = path.join(LOCAL_DATA_DIR, 'models', 'sherpa-onnx-sravaani-ml-ctc-int8');
// Optional Worship-mode Deep Worship Model (whisper-small-ml INT8, ~375 MB). Lazy-loaded only in Worship mode.
const { isVocalModelInstalled } = require('../scripts/download-vocal-model');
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
    this._lastMlRefSpot = null; // cross-book +-10s / same-ref +-16s NMS state
    this._recentQuoteHits = []; // rolling +-30s QuoteMatcher hits for mlRefCand fusion
    this._pendingMlRefCands = []; // rolling +-30s sub-threshold mlRefCand awaiting quote confirmation
    this.schemaViolations = [];
    this.language = 'en'; // 'en' | 'ml' (Experimental)
    this.diagnosticsAvailable = process.env.VV_RELEASE !== '1' || process.env.VV_DIAGNOSTICS === '1';
    this.diagnostics = false;
    this.mlRefSpotter = process.env.VV_ML_REF_SPOTTER === '1';
    this.songSession = null; // set by the server: worship-mode song follower
    this._worshipSongs = null;
    this._worshipSongsSig = '';
    this._quoteUser = null; // the operator's explicit choice for reading suggestions; null = default for the language
    modelInstaller.on('change', () => this.emit('event', { type: 'status', ...this.getStatus() }));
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
    return (
      fs.existsSync(PYTHON_EXE) &&
      fs.existsSync(path.join(MODEL_DIR, 'tokens.txt')) &&
      fs.existsSync(path.join(MODEL_DIR_PARAKEET, 'tokens.txt')) &&
      fs.existsSync(SCRIPT_PATH)
    );
  }

  isMlInstalled() {
    return (
      fs.existsSync(PYTHON_EXE) &&
      fs.existsSync(ML_MODEL_FILE) &&
      fs.existsSync(ML_TOKENS_FILE) &&
      fs.existsSync(SCRIPT_PATH)
    );
  }

  isLanguageInstalled(language = this.language) {
    if (language === 'ml') return this.isMlInstalled();
    if (language === 'ml-service') return this.isInstalled() && this.isMlInstalled();
    return this.isInstalled();
  }

  setLanguage(language) {
    const next = language === 'ml' || language === 'ml-service' ? language : 'en';
    if (next === this.language) return;
    this.language = next;
    this.contextEngine.language = next;
    this._applyQuoteDefault();
    const prevModel = this.modelName;
    this.modelName = 'Switching language...';
    this._emitUi({ type: 'status', ...this.getStatus() });
    if (this.child) {
      const wasRunning = this.running;
      this.shutdown();
      this.prewarm();
      if (wasRunning && this.isLanguageInstalled(next)) {
        this.start({ device: this.activeDevice || 'default', sourceType: this.sourceType });
      }
    } else if (!this.isLanguageInstalled(next)) {
      this.modelName = next === 'ml' ? 'Malayalam model not downloaded' : prevModel;
      this._emitUi({ type: 'status', ...this.getStatus() });
    }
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
      quoteMatcher: this.contextEngine.quoteMatcherEnabled,
      mlRefSpotter: this.mlRefSpotter,
      language: this.language,
      mlInstalled: this.isMlInstalled(),
      svInstalled: fs.existsSync(path.join(MODEL_DIR_SV, 'model.int8.onnx')) && fs.existsSync(path.join(MODEL_DIR_SV, 'tokens.txt')),
      vocalInstalled: this.isVocalInstalled(),
      modelInstall: modelInstaller.status(),
      diagnosticsAvailable: this.diagnosticsAvailable,
      diagnostics: this.diagnostics,
    };
  }

  // Diagnostics (per-engine Malayalam text, English-engine text) exist only in development builds; a release build
  // (VV_RELEASE=1) never sends them to the page unless VV_DIAGNOSTICS=1 is set on purpose.
  setDiagnostics(enabled) {
    this.diagnostics = this.diagnosticsAvailable && Boolean(enabled);
    this.emit('event', { type: 'status', ...this.getStatus() });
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
      dominantAnchor: this.contextEngine.getDominantAnchor ? this.contextEngine.getDominantAnchor() : null,
      returnToAnchorHint: this.contextEngine.lastReturnToAnchorHint || null,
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

  // Reading suggestions (a verse recognised as being read aloud, matched on the Malayalam Bible text) are on by default
  // in the Malayalam modes, where they recovered about half of the verses that were read without being announced (27
  // labelled references: 8 hits without, 14 with, almost all extra cards were real verses). Off by default in English.
  _applyQuoteDefault() {
    const on = this._quoteUser !== null ? this._quoteUser : this.language !== 'en';
    this.contextEngine.quoteMatcherEnabled = on;
    if (on && this.language !== 'en') {
      // build the Malayalam index now (about 2 s, once) so the first sentence is not delayed
      setImmediate(() => { try { this.contextEngine._ensureQuoteMatcher().ensureBuilt('ml'); } catch { /* built on first use */ } });
    }
  }

  setQuoteMatcher(enabled) {
    this._quoteUser = Boolean(enabled);
    this.contextEngine.quoteMatcherEnabled = Boolean(enabled);
    this.emit('event', { type: 'status', ...this.getStatus() });
  }

  setMlRefSpotter(enabled) {
    const next = Boolean(enabled);
    if (next === this.mlRefSpotter) return;
    this.mlRefSpotter = next;
    this._emitUi({ type: 'status', ...this.getStatus() });
    if (this.child && this.language === 'ml-service') {
      const wasRunning = this.running;
      const dev = this.activeDevice || 'default';
      const srcType = this.sourceType;
      this.shutdown();
      this.prewarm();
      if (wasRunning && this.isLanguageInstalled(this.language)) {
        this.start({ device: dev, sourceType: srcType });
      }
    }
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
    // Worship mode: singing is matched against the scheduled songs, and not parsed for Bible references
    // (lyrics would produce false ones).
    const worship = Boolean(this.songSession && this.songSession.active);
    if (worship && type === 'final' && source === 'mic') {
      if (Array.isArray(opts.ctcScores) && opts.ctcScores.length && typeof this.songSession.observeCtc === 'function') {
        const sRes = this.songSession.observeCtc(opts.ctcScores, opts.ctcMeta || null, nowSec);
        if (sRes && (sRes.switched || sRes.lost || sRes.reason === 'reading exit')) {
          this._logEvent({
            type: 'song',
            tAudio: nowSec,
            switched: Boolean(sRes.switched),
            lost: Boolean(sRes.lost),
            song: sRes.song ?? null,
            songId: sRes.songId ?? null,
            slide: sRes.slide ?? null,
            group: sRes.group ?? null,
            isChorus: sRes.isChorus ?? null,
            confidence: sRes.confidence ?? null,
            reason: sRes.reason || '',
            ...(sRes.uvMode ? { uvMode: sRes.uvMode } : {}),
            ...(sRes.gateFail ? { gateFail: sRes.gateFail } : {}),
          });
        }
      }
      const mlOnly = this.language === 'ml-service'
        && typeof this.songSession.allMalayalam === 'function'
        && this.songSession.allMalayalam();
      const texts = mlOnly ? [opts.altText, opts.altText2] : [text, opts.altText, opts.altText2];
      if (texts.some((x) => x && String(x).trim())) {
        this.songSession.observe(texts, nowSec);
      }
    }
    const events = worship ? [] : this.contextEngine.process({
      type,
      text,
      tStart: nowSec,
      tEnd: nowSec,
      explicitOnly: Boolean(opts.explicitOnly),
      utteranceLang: opts.utteranceLang || null,
      altText: opts.altText || null,
      altLang: opts.altLang || null,
      altText2: opts.altText2 || null,
      altLang2: opts.altLang2 || null,
    });
    const parseMs = Math.round((performance.now() - t0) * 100) / 100;

    // Display-only transliteration: Malayalam speech is shown in Latin letters (Manglish) instead of the English
    // engines' nonsense. The parser and its input are never affected.
    let altRoman = null;
    let altRoman2 = null;
    let displayText = null;
    if (type === 'final') {
      const { toManglish } = require('./manglish');
      const { hasMalayalamScript } = require('./refparse/malayalam');
      if (opts.altText) {
        altRoman = toManglish(opts.altText);
        if (altRoman) displayText = altRoman;
      } else if (hasMalayalamScript(String(text || ''))) {
        displayText = toManglish(text);
      }
      if (this.diagnostics && opts.altText2) altRoman2 = toManglish(opts.altText2);
    }
    // What is shown, logged and exported never contains profanity (it is a mis-hearing); parsing used the real text.
    const shownText = maskProfanity(text);
    const shownAlt = opts.altText ? maskProfanity(opts.altText) : opts.altText;
    const shownAlt2 = opts.altText2 ? maskProfanity(opts.altText2) : opts.altText2;
    altRoman = altRoman ? maskProfanity(altRoman) : altRoman;
    altRoman2 = altRoman2 ? maskProfanity(altRoman2) : altRoman2;
    displayText = displayText ? maskProfanity(displayText) : displayText;
    const ctx = this._formatContext();
    this._trackContextChange(ctx);
    const rawTrace = type === 'final' && !worship ? this.contextEngine.getLastTrace() : null;
    const trace = rawTrace && Array.isArray(rawTrace.topRejected)
      ? {
          ...rawTrace,
          topRejected: rawTrace.topRejected.map((r) => ({
            ...r,
            ref: typeof r.ref === 'string' ? r.ref.replace(/^Psalms\s+(\d)/, 'Psalm $1') : r.ref,
          })),
        }
      : rawTrace;
    const shownTrace = trace ? maskDeep(trace) : trace;
    this._logEvent({
      type,
      source,
      ...(this.sourceType && this.sourceType !== 'mic' ? { sourceType: this.sourceType } : {}),
      text: shownText,
      tAudio: nowSec,
      tWall,
      parseMs,
      matches: events.length,
      ...(opts.epReason ? { epReason: opts.epReason } : {}),
      ...(opts.queueWaitSec != null ? { queueWaitSec: opts.queueWaitSec } : {}),
      ...(opts.decodeSec != null ? { decodeSec: opts.decodeSec } : {}),
      ...(opts.decodeMlSec != null ? { decodeMlSec: opts.decodeMlSec } : {}),
      ...(typeof opts.vocalIsolated === 'boolean' ? { vocalIsolated: opts.vocalIsolated } : {}),
      ...(opts.vocalIsoSec != null ? { vocalIsoSec: opts.vocalIsoSec } : {}),
      ...(opts.rssMb != null ? { rssMb: opts.rssMb } : {}),
      ...(opts.ctcMeta ? { ctcMeta: opts.ctcMeta } : {}),
      ...(opts.mlRefSpot ? { mlRefSpot: opts.mlRefSpot } : {}),
      ...(opts.mlRefCand ? { mlRefCand: opts.mlRefCand } : {}),
      ...(Array.isArray(opts.ctcScores) && opts.ctcScores.length ? { ctcScores: opts.ctcScores } : {}),
      ...(this.diagnosticsAvailable && type === 'final' && opts.altText ? { altText: shownAlt } : {}),
      ...(this.diagnosticsAvailable && type === 'final' && opts.altText2 ? { altText2: shownAlt2 } : {}),
      ...(type === 'final' && altRoman ? { altRoman } : {}),
      ...(shownTrace?.topRejected?.length ? { topRejected: shownTrace.topRejected } : {}),
    });

    this.emit('event', {
      type,
      source,
      text: shownText,
      tAudio: nowSec,
      ...(opts.audioDurSec != null ? { audioDurSec: opts.audioDurSec } : {}),
      ...(opts.tSpeechEnd != null ? { tSpeechEnd: opts.tSpeechEnd } : {}),
      latencyMs: Math.round((tWall || 0) * 1000 + parseMs),
      context: ctx,
      prevContext: this.prevContext,
      pinnedContext: this._formatPinned(),
      ...(opts.pass1Only ? { pass1Only: true } : {}),
      ...(opts.lowEnglishness ? { lowEnglishness: true } : {}),
      ...(this.diagnostics && type === 'final' && opts.altText ? { altText: shownAlt, altLang: opts.altLang || 'ml' } : {}),
      ...(this.diagnostics && altRoman ? { altRoman } : {}),
      ...(altRoman2 ? { altRoman2, altText2: shownAlt2 } : {}),
      ...(displayText ? { displayText } : {}),
      trace: shownTrace,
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
          cardType: ev.cardType || 'explicit',
          ...(typeof ev.autoPresentAllowed === 'boolean' ? { autoPresentAllowed: ev.autoPresentAllowed } : {}),
          ...(ev.replacesRefKey ? { replacesRefKey: ev.replacesRefKey } : {}),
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
    if (this.child) return;
    if (!this.isLanguageInstalled(this.language)) {
      if (this.language === 'ml') {
        this.modelName = 'Malayalam model not downloaded';
        this._emitUi({ type: 'status', ...this.getStatus() });
      }
      return;
    }
    this.warm = false;
    this.modelName = 'Warming up offline models...';

    const refinerMode = process.env.VV_REFINER || 'parakeet';
    const args = [SCRIPT_PATH, '--language', this.language, '--standby'];
    if (this.language === 'ml') {
      args.push('--ml-model-dir', MODEL_DIR_ML);
    } else if (this.language === 'ml-service') {
      args.push(
        '--model-dir', MODEL_DIR,
        '--parakeet-dir', path.join(LOCAL_DATA_DIR, 'models', 'sherpa-onnx-nemo-parakeet-tdt-0.6b-v2-int8'),
        '--ml-model-dir', MODEL_DIR_ML,
        '--refiner', refinerMode
      );
      if (process.env.VV_SRAVAANI !== '0' && fs.existsSync(path.join(MODEL_DIR_SV, 'model.int8.onnx')) && fs.existsSync(path.join(MODEL_DIR_SV, 'tokens.txt'))) {
        args.push('--sv-model-dir', MODEL_DIR_SV);
      }
    } else {
      args.push('--model-dir', MODEL_DIR, '--parakeet-dir', path.join(LOCAL_DATA_DIR, 'models', 'sherpa-onnx-nemo-parakeet-tdt-0.6b-v2-int8'), '--refiner', refinerMode);
    }
    const child = spawn(PYTHON_EXE, args, {
      env: {
        ...process.env,
        OMP_NUM_THREADS: '4',
        OPENBLAS_NUM_THREADS: '1',
        OMP_WAIT_POLICY: 'PASSIVE',
        VV_ML_REF_SPOTTER: this.mlRefSpotter ? '1' : '0',
        PYTHONUNBUFFERED: '1',
        PYTHONIOENCODING: 'utf-8',
        PYTHONUTF8: '1',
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
    } else if (msg.type === 'hotkey') {
      this.emit('hotkey', msg);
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
          this._emitUi({ type: 'partial', text: maskProfanity(msg.text), tAudio: msg.tAudio });
        }
      }
    } else if (msg.type === 'final') {
      if (this.running) {
        const { estimateEnglishness } = require('./refparse/lexicon');
        const { hasMalayalamScript } = require('./refparse/malayalam');
        const textStr = String(msg.text || '');
        const mlScriptBypass = (this.language === 'ml' || this.language === 'ml-service') && hasMalayalamScript(textStr);
        let lowEng = false;
        if (mlScriptBypass) {
          if (msg.epReason !== 'worship_roll_ctc' && msg.lang !== 'ml') {
            this._logEvent({ type: 'englishness_guard_bypassed_ml_script', tAudio: msg.tAudio ?? null });
          }
        } else {
          const toks = textStr.toLowerCase().split(/\s+/).filter(Boolean);
          lowEng = toks.length >= 3 && estimateEnglishness(toks) < 0.45;
        }
        const pass1Only = Boolean(msg.skipped || msg.prioritySkipped || msg.overflow);
        const res = this.processText(msg.text, 'final', msg.tAudio, msg.tWall, 'mic', {
          audioDurSec: msg.audioDurSec ?? null,
          tSpeechEnd: msg.tSpeechEnd ?? null,
          pass1Only,
          lowEnglishness: lowEng,
          utteranceLang: msg.lang || null,
          altText: msg.altText || null,
          altLang: msg.altLang || null,
          altText2: msg.altText2 || null,
          altLang2: msg.altLang2 || null,
          ctcScores: Array.isArray(msg.ctcScores) ? msg.ctcScores : null,
          ctcMeta: msg.ctcMeta || null,
          mlRefSpot: msg.mlRefSpot || null,
          mlRefCand: msg.mlRefCand || null,
          epReason: msg.epReason || null,
          queueWaitSec: msg.queueWaitSec ?? null,
          decodeSec: msg.decodeSec ?? null,
          decodeMlSec: msg.decodeMlSec ?? null,
          vocalIsolated: typeof msg.vocalIsolated === 'boolean' ? msg.vocalIsolated : null,
          vocalIsoSec: msg.vocalIsoSec ?? null,
          rssMb: typeof msg.rssMb === 'number' ? msg.rssMb : null,
        });
        this._reconcileProvisionals(res.matches, msg.tAudio);
        this._handleMlRefSpot(msg.mlRefSpot || null, msg.mlRefCand || null, res.matches, msg.tAudio ?? null);
      }
    }
    return { ok: true };
  }

  _mlRefBaseBook(bookName) {
    return String(bookName || '').replace(/^[123]\s+/, '').trim();
  }

  _mlRefRank(spot) {
    return Number(spot.bookScore || 0) + 0.5 * Number(spot.bookM2 || 0) + 0.3 * Number(spot.chScore || 0);
  }

  _emitMlRefSpotWithNms(spot, tAudio) {
    if (!spot || !spot.previewOnly) return false;
    const t = tAudio != null && Number.isFinite(Number(tAudio)) ? Number(tAudio) : Date.now() / 1000;
    const rank = this._mlRefRank(spot);
    const prev = this._lastMlRefSpot;
    if (prev) {
      const gap = Math.abs(t - prev.tAudio);
      const sameRef = prev.book === spot.book && prev.chapter === spot.chapter;
      if ((sameRef && gap <= 16.0) || (!sameRef && gap <= 10.0)) {
        if (rank <= prev.rank) return false;
      }
    }
    this._lastMlRefSpot = { book: spot.book, bookNum: spot.bookNum, chapter: spot.chapter, rank, tAudio: t };
    this.emit('mlRefSpot', { ...spot, tAudio: tAudio ?? null });
    return true;
  }

  _handleMlRefSpot(standalone, quoteCand, matches, tAudio) {
    const t = tAudio != null && Number.isFinite(Number(tAudio)) ? Number(tAudio) : Date.now() / 1000;
    const win = 45.0;
    // Prune rolling +-45s buffers
    this._recentQuoteHits = this._recentQuoteHits.filter((h) => Math.abs(t - h.tAudio) <= win);
    this._pendingMlRefCands = this._pendingMlRefCands.filter((c) => Math.abs(t - c.tAudio) <= win);

    const newQuotes = [];
    if (Array.isArray(matches)) {
      for (const m of matches) {
        if (m && m.cardType === 'quoted' && m.chNum != null && m.bookNum != null) {
          const bkName = this.bibleStore && typeof this.bibleStore.getBookNames === 'function'
            ? this.bibleStore.getBookNames(m.bookNum).englishBook
            : String(m.reference || '').replace(/\s+\d+.*$/, '').trim();
          const qEntry = {
            bookNum: m.bookNum,
            book: bkName,
            baseBook: this._mlRefBaseBook(bkName),
            chapter: Number(m.chNum),
            tAudio: t,
          };
          this._recentQuoteHits.push(qEntry);
          newQuotes.push(qEntry);
        }
      }
    }

    if (standalone && standalone.previewOnly) {
      this._emitMlRefSpotWithNms(standalone, tAudio);
    } else if (quoteCand && quoteCand.previewOnly) {
      const baseBk = this._mlRefBaseBook(quoteCand.book);
      const qHit = this._recentQuoteHits.find((h) => h.baseBook === baseBk && h.chapter === Number(quoteCand.chapter));
      if (qHit) {
        this._emitMlRefSpotWithNms({
          ...quoteCand,
          book: qHit.book || quoteCand.book,
          bookNum: qHit.bookNum || quoteCand.bookNum,
          branch: 'Q',
          quoteConfirmed: true,
        }, tAudio);
      } else {
        this._pendingMlRefCands.push({ cand: quoteCand, baseBook: baseBk, tAudio: t, rawTAudio: tAudio });
      }
    }

    if (newQuotes.length && this._pendingMlRefCands.length) {
      const keep = [];
      for (const p of this._pendingMlRefCands) {
        const qHit = newQuotes.find((h) => h.baseBook === p.baseBook && h.chapter === Number(p.cand.chapter));
        if (qHit) {
          this._emitMlRefSpotWithNms({
            ...p.cand,
            book: qHit.book || p.cand.book,
            bookNum: qHit.bookNum || p.cand.bookNum,
            branch: 'Q',
            quoteConfirmed: true,
          }, p.rawTAudio);
        } else {
          keep.push(p);
        }
      }
      this._pendingMlRefCands = keep;
    }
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

  start({ device = 'default', sourceType = null, realtime = false } = {}) {
    if (!this.isLanguageInstalled(this.language)) {
      throw new Error(
        this.language === 'ml'
          ? 'Malayalam model is not installed. Run: node scripts/download-malayalam-model.js'
          : 'Offline streaming ASR (sherpa-onnx Zipformer) is not installed in %LOCALAPPDATA%\\VoiceAssistForVerseVIEW.'
      );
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
    this._sendCmd({ cmd: 'start', device: devStr, sourceType: effectiveType, ...(effectiveType === 'wav' && realtime ? { realtime: true } : {}) });
    if (this._worshipActive) {
      this._sendCmd({ cmd: 'worship', active: true, ...(this._worshipSongs ? { songs: this._worshipSongs } : {}) });
    }
    this.emit('event', { type: 'status', ...this.getStatus() });
  }

  isVocalInstalled() {
    return isVocalModelInstalled();
  }

  setWorshipMode(active, songs = null) {
    const next = Boolean(active);
    const nextSongs = next && Array.isArray(songs) && songs.length ? songs : null;
    const sig = nextSongs ? JSON.stringify(nextSongs.map((s) => [s.songId, (s.slides || []).length])) : '';
    if (this._worshipActive === next && this._worshipSongsSig === sig) return;
    const wasActive = this._worshipActive;
    this._worshipActive = next;
    this._worshipSongs = nextSongs;
    this._worshipSongsSig = sig;
    if (next && wasActive) {
      this._sendCmd({ cmd: 'worship_songs', songs: nextSongs || [] });
    } else {
      this._sendCmd({ cmd: 'worship', active: next, ...(nextSongs ? { songs: nextSongs } : {}) });
    }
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
