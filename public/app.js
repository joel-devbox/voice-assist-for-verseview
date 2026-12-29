'use strict';

const $ = (id) => document.getElementById(id);

let isListening = false;
let micLive = false;
let listenTransition = false;
let startGuardTimer = null;
let detectedVerses = []; // newest first
let sermonContext = null;
let prevSermonContext = null;
let pinnedSermonContext = null;
let eventSource = null;
let sessionToken = '';
let lastStatusForBanner = null;

// Offers to download missing speech models (the installer normally does it; this covers skipped/failed downloads
// and choosing Malayalam later) and shows download progress.
function updateModelBanner(msg, uiLang) {
  const banner = $('modelBanner');
  if (!banner) return;
  lastStatusForBanner = msg;
  const inst = msg.modelInstall || { state: 'idle' };
  const needEnglish = msg.installed === false;
  const needMl = !needEnglish && uiLang === 'ml-service' && (msg.mlInstalled === false || msg.svInstalled === false);
  const text = $('modelBannerText');
  const btn = $('modelBannerBtn');
  const bar = $('modelBannerBar');
  if (inst.state === 'installing') {
    banner.style.display = 'flex';
    text.textContent = `${inst.message || 'Installing...'} ${inst.percent || 0}%`;
    bar.style.display = 'block';
    $('modelBannerFill').style.width = `${inst.percent || 0}%`;
    btn.style.display = 'none';
    return;
  }
  bar.style.display = 'none';
  btn.style.display = '';
  btn.disabled = false;
  if (inst.state === 'error' && (needEnglish || needMl)) {
    banner.style.display = 'flex';
    text.textContent = `Download failed: ${inst.message}. Check the internet connection.`;
    btn.textContent = 'Retry';
    btn.dataset.kind = needEnglish ? 'english' : 'malayalam';
  } else if (needEnglish) {
    banner.style.display = 'flex';
    text.textContent = 'The offline speech models are not installed yet (about 800 MB, one-time download).';
    btn.textContent = 'Download speech models';
    btn.dataset.kind = 'english';
  } else if (needMl) {
    banner.style.display = 'flex';
    const onlySv = msg.mlInstalled === true && msg.svInstalled === false;
    text.textContent = onlySv
      ? 'The second Malayalam speech model (SraVaani) is not installed yet (about 660 MB, one-time download).'
      : 'The Malayalam speech models are not installed yet (about 760 MB, one-time download).';
    btn.textContent = 'Download Malayalam models';
    btn.dataset.kind = 'malayalam';
  } else {
    banner.style.display = 'none';
  }
}

if ($('modelBannerBtn')) {
  $('modelBannerBtn').addEventListener('click', async () => {
    const btn = $('modelBannerBtn');
    btn.disabled = true;
    try {
      const res = await apiPost('/api/models/install', { kind: btn.dataset.kind || 'malayalam' });
      const data = await res.json();
      if (!data.ok) {
        $('modelBannerText').textContent = data.error || 'Could not start the download.';
        btn.disabled = false;
      }
    } catch (err) {
      $('modelBannerText').textContent = `Could not start the download: ${err.message}`;
      btn.disabled = false;
    }
  });
}

let diagnosticsOn = false; // developer diagnostics (per-engine text); the server never enables this in release builds
const transcriptModel = new window.TranscriptDisplay.TranscriptDisplayModel();

function apiPost(url, payload = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (sessionToken) headers['X-VV-Session-Token'] = sessionToken;
  return fetch(url, {
    method: 'POST',
    headers,
    body: JSON.stringify({ ...payload, sessionToken }),
  });
}

function updateContextBadge() {
  if (!sermonContext || !sermonContext.bookNum) {
    $('contextBadge').textContent = 'Context: None';
    $('contextBadge').style.color = '';
  } else {
    const chPart = sermonContext.chNum ? ` ${sermonContext.chNum}` : '';
    const vPart = sermonContext.verseNum ? `:${sermonContext.verseNum}` : '';
    const ml = sermonContext.malayalamBook ? ` (${sermonContext.malayalamBook}${chPart}${vPart})` : '';
    const prefix = pinnedSermonContext ? 'Pinned: ' : 'Context: ';
    $('contextBadge').textContent = `${prefix}${sermonContext.englishBook}${chPart}${vPart}${ml}`;
    $('contextBadge').style.color = pinnedSermonContext ? '#86efac' : '#93c5fd';
  }
  const returnBtn = $('returnAnchorBtn');
  if (returnBtn) {
    const hint = (sermonContext && sermonContext.returnToAnchorHint) || null;
    const domAnchor = (sermonContext && sermonContext.dominantAnchor) || null;
    if (domAnchor && sermonContext && (domAnchor.bookNum !== sermonContext.bookNum || domAnchor.chapter !== sermonContext.chNum)) {
      returnBtn.style.display = 'inline-flex';
      returnBtn.textContent = `Return: ${domAnchor.book} ${domAnchor.chapter}`;
      const isFreshHint = hint && Date.now() - hint.at < 15000;
      returnBtn.style.color = isFreshHint ? '#fde047' : '#93c5fd';
      returnBtn.style.borderColor = isFreshHint ? '#ca8a04' : '';
    } else {
      returnBtn.style.display = 'none';
    }
  }
  const pinBtn = $('pinContextBtn');
  if (pinBtn) {
    if (pinnedSermonContext && pinnedSermonContext.bookNum) {
      pinBtn.textContent = 'Unpin';
      pinBtn.style.display = 'inline-flex';
      pinBtn.style.color = '#86efac';
      pinBtn.style.borderColor = '#166534';
    } else if (sermonContext && sermonContext.bookNum) {
      pinBtn.textContent = 'Pin Anchor';
      pinBtn.style.display = 'inline-flex';
      pinBtn.style.color = '';
      pinBtn.style.borderColor = '';
    } else {
      pinBtn.style.display = 'none';
    }
  }
  const prevBtn = $('prevContextBtn');
  if (prevBtn) {
    if (!pinnedSermonContext && prevSermonContext && prevSermonContext.bookNum) {
      const pch = prevSermonContext.chNum ? ` ${prevSermonContext.chNum}` : '';
      prevBtn.textContent = `↩ Back to ${prevSermonContext.englishBook}${pch}`;
      prevBtn.style.display = 'inline-flex';
    } else {
      prevBtn.style.display = 'none';
    }
  }
}

function getConn() {
  return {
    host: $('vvHost').value.trim() || '127.0.0.1',
    port: Number($('vvPort').value) || 50010,
    pin: $('vvPin').value.trim(),
  };
}

async function loadInitialConfig() {
  try {
    const res = await fetch('/api/verseview/config');
    const cfg = await res.json();
    $('vvHost').value = cfg.defaultHost || '127.0.0.1';
    $('vvPort').value = cfg.defaultPort || 50010;
    if (cfg.pinHint) $('vvPin').value = cfg.pinHint;
    if (cfg.sessionToken) sessionToken = cfg.sessionToken;
    const aboutMeta = $('aboutMeta');
    if (aboutMeta) {
      const sec = cfg.secondaryBible ? ` + ${cfg.secondaryBible}` : ' (Single version)';
      aboutMeta.innerHTML = `
        <div><strong>Version:</strong> v${cfg.appVersion || '1.0.0-rc.15'} &middot; <strong>Parser:</strong> ${cfg.parser || 'v2'}</div>
        <div><strong>VerseVIEW Bibles:</strong> ${cfg.primaryBible || 'English (KJV)'}${sec}</div>
      `;
    }
    if (cfg.releasesUrl && $('checkUpdatesLink')) {
      $('checkUpdatesLink').href = cfg.releasesUrl;
    }
    if (!cfg.asrInstalled) {
      $('engineBadge').textContent = 'ASR model missing';
      $('engineBadge').style.color = '#fca5a5';
    }
  } catch {
    // ignore
  }
  await loadDevices();
  connectEventStream();
}

let activeSourceLabel = '';

async function loadDevices() {
  try {
    const res = await fetch('/api/devices');
    const data = await res.json();
    const sel = $('audioDevice');
    const prev = sel.value;
    sel.innerHTML = '<option value="default">Mic: Default Audio Input</option>';
    const devices = data.devices || [];
    const mics = devices.filter((d) => (d.sourceType || 'mic') !== 'loopback');
    const loopbacks = devices.filter((d) => d.sourceType === 'loopback');
    if (loopbacks.length > 0) {
      const lbGroup = document.createElement('optgroup');
      lbGroup.label = 'System Audio (WASAPI Loopback — No Mic)';
      for (const d of loopbacks) {
        const opt = document.createElement('option');
        opt.value = String(d.id);
        opt.textContent = `Loopback: ${d.name}`;
        lbGroup.appendChild(opt);
      }
      sel.appendChild(lbGroup);
    }
    if (mics.length > 0) {
      const micGroup = document.createElement('optgroup');
      micGroup.label = 'Microphones / Line-In';
      for (const d of mics) {
        const opt = document.createElement('option');
        opt.value = String(d.id);
        opt.textContent = `Mic: ${d.name}${d.isDefault ? ' (Default)' : ''}`;
        micGroup.appendChild(opt);
      }
      sel.appendChild(micGroup);
    }
    if (prev && [...sel.options].some((o) => o.value === prev)) {
      sel.value = prev;
    }
  } catch {
    // ignore
  }
}

function setMicStatus(state, sourceLabel) {
  const badge = $('micStatusBadge');
  if (!badge) return;
  if (sourceLabel) activeSourceLabel = sourceLabel;
  const label = activeSourceLabel || 'Mic: Default';
  const shortLabel = label.length > 42 ? label.slice(0, 39) + '...' : label;
  if (state === 'live') {
    micLive = true;
    badge.textContent = `● ${shortLabel}`;
    badge.title = label;
    badge.style.color = '#86efac';
    badge.style.borderColor = '#166534';
  } else if (state === 'starting') {
    micLive = false;
    badge.textContent = `Starting ${shortLabel}...`;
    badge.title = label;
    badge.style.color = '#fcd34d';
    badge.style.borderColor = '#78350f';
  } else {
    micLive = false;
    badge.textContent = 'Source: Off';
    badge.title = 'Audio capture stopped';
    badge.style.color = '';
    badge.style.borderColor = '';
  }
}

function updateListenButton(mode) {
  const btn = $('listenBtn');
  if (!btn) return;
  btn.classList.remove('active', 'starting');
  if (mode === 'live') {
    btn.textContent = 'Stop Listening';
    btn.classList.add('active');
    btn.disabled = false;
  } else if (mode === 'starting') {
    btn.textContent = 'Starting...';
    btn.classList.add('starting');
    btn.disabled = true;
  } else if (mode === 'reconnecting') {
    btn.textContent = 'Reconnecting...';
    btn.classList.add('starting');
    btn.disabled = true;
  } else {
    btn.textContent = 'Start Listening';
    btn.disabled = false;
  }
}

function setListeningUi(running, deviceName, sourceLabel) {
  isListening = Boolean(running);
  if (sourceLabel) activeSourceLabel = sourceLabel;
  const displaySource = sourceLabel || activeSourceLabel || deviceName || 'mic';
  if (isListening) {
    if (!micLive) {
      setMicStatus('starting', displaySource);
      updateListenButton('starting');
      $('interimLine').textContent = `Warming up offline engine on ${displaySource}...`;
    } else {
      setMicStatus('live', displaySource);
      updateListenButton('live');
      $('interimLine').textContent = `Listening live on ${displaySource}...`;
    }
  } else {
    listenTransition = false;
    if (startGuardTimer) { clearTimeout(startGuardTimer); startGuardTimer = null; }
    setMicStatus('off');
    updateListenButton('idle');
    $('interimLine').textContent = 'Idle. Select an audio input and click "Start Listening".';
    $('vuBar').style.width = '0%';
  }
}

function connectEventStream() {
  if (eventSource) {
    try { eventSource.close(); } catch {}
  }
  eventSource = new EventSource('/api/events');

  eventSource.onmessage = (ev) => {
    let msg;
    try {
      msg = JSON.parse(ev.data);
    } catch {
      return;
    }

    if (msg.type === 'status') {
      const EXPECTED_PROTOCOL_VERSION = '1.0';
      if (msg.protocolVersion && msg.protocolVersion !== EXPECTED_PROTOCOL_VERSION) {
        $('interimLine').textContent = `Protocol version mismatch: server v${msg.protocolVersion}, UI expects v${EXPECTED_PROTOCOL_VERSION}. Please reload or restart.`;
        $('interimLine').style.color = '#f87171';
        return;
      }
      if (msg.error) {
        $('interimLine').textContent = msg.error;
        $('interimLine').style.color = '#f87171';
      } else {
        $('interimLine').style.color = '';
      }
      if (msg.running && msg.sourceLabel) {
        micLive = true;
      }
      setListeningUi(msg.running, msg.device, msg.sourceLabel);
      if (msg.model && $('engineBadge')) {
        $('engineBadge').textContent = msg.model;
      }
      if ($('pass1OnlyBadge')) {
        $('pass1OnlyBadge').style.display = (msg.diagnosticsAvailable && msg.pass1Only) ? 'inline-flex' : 'none';
      }
      if (typeof msg.language === 'string' && $('languageSelect')) {
        const uiLang = msg.language === 'en' ? 'en' : 'ml-service';
        if ($('languageSelect').value !== uiLang) $('languageSelect').value = uiLang;
        updateModelBanner(msg, uiLang);
      }
      const pBadge = $('powerWarnBadge');
      if (pBadge && msg.power) {
        if (msg.power.onBattery || msg.power.powerSaver) {
          const pctStr = typeof msg.power.batteryPercent === 'number' ? ` (${msg.power.batteryPercent}%)` : '';
          pBadge.textContent = `On battery${pctStr} — plug in for best accuracy`;
          pBadge.style.display = 'inline-flex';
        } else {
          pBadge.style.display = 'none';
        }
      }
      if (typeof msg.followReading === 'boolean') {
        $('followReadingToggle').checked = msg.followReading;
      }
      if (typeof msg.speculativePreview === 'boolean' && $('speculativePreviewToggle')) {
        $('speculativePreviewToggle').checked = msg.speculativePreview;
      }
      if (typeof msg.mlRefSpotter === 'boolean' && $('mlRefSpotterToggle')) {
        $('mlRefSpotterToggle').checked = msg.mlRefSpotter;
      }
      if (typeof msg.diagnosticsAvailable === 'boolean') {
        diagnosticsOn = Boolean(msg.diagnostics);
        if ($('diagnoseBtn')) {
          $('diagnoseBtn').style.display = msg.diagnosticsAvailable ? '' : 'none';
          $('diagnoseBtn').classList.toggle('active', diagnosticsOn);
          $('diagnoseBtn').textContent = diagnosticsOn ? 'Diagnose: on' : 'Diagnose';
        }
        if ($('manualTestBar')) {
          $('manualTestBar').style.display = msg.diagnosticsAvailable ? '' : 'none';
        }
        if ($('whyNotRow')) {
          $('whyNotRow').style.display = msg.diagnosticsAvailable ? 'flex' : 'none';
          if (!msg.diagnosticsAvailable) {
            showWhyNot = false;
            if ($('whyNotToggle')) $('whyNotToggle').checked = false;
          }
        }
        if ($('engineBadge')) {
          $('engineBadge').style.display = msg.diagnosticsAvailable ? 'inline-flex' : 'none';
        }
        if (!diagnosticsOn && $('altTranscript')) {
          $('altTranscript').innerHTML = '';
          $('altTranscript').style.display = 'none';
        }
      }
      if ('prevContext' in msg) {
        prevSermonContext = msg.prevContext;
      }
      if ('pinnedContext' in msg) {
        pinnedSermonContext = msg.pinnedContext;
      }
      if ('context' in msg) {
        sermonContext = msg.context;
        updateContextBadge();
      }
      if (window.worshipUi) window.worshipUi.onMessage(msg);
      return;
    }

    if (msg.type === 'song' || msg.type === 'worship') {
      if (window.worshipUi) window.worshipUi.onMessage(msg);
      return;
    }
    if ((msg.type === 'status' || msg.type === 'level') && window.worshipUi) {
      window.worshipUi.onMessage(msg);
    }

    if (msg.type === 'panic_pause') {
      const autoToggle = $('autoPresentToggle');
      if (autoToggle && autoToggle.checked) autoToggle.checked = false;
      $('interimLine').textContent = msg.reason || 'Paused by hotkey (Ctrl+Shift+Space)';
      return;
    }

    if (msg.type === 'level') {
      if (!isListening) return;
      if (!micLive) {
        listenTransition = false;
        if (startGuardTimer) { clearTimeout(startGuardTimer); startGuardTimer = null; }
        setMicStatus('live');
        updateListenButton('live');
        $('interimLine').textContent = 'Mic is live — you can start speaking...';
      }
      const pct = Math.min(100, Math.round((msg.rms || 0) * 600));
      $('vuBar').style.width = `${pct}%`;
      $('vuBar').style.background = pct > 80 ? '#f59e0b' : '#22c55e';
      return;
    }

    if (msg.type === 'context') {
      sermonContext = msg.context;
      if ('prevContext' in msg) prevSermonContext = msg.prevContext;
      if ('pinnedContext' in msg) pinnedSermonContext = msg.pinnedContext;
      updateContextBadge();
      return;
    }

    if (msg.type === 'partial') {
      if (!isListening) return;
      // In the Malayalam modes the live English engine only produces nonsense for Malayalam speech (it shows "WHAT DIM
      // ADD" before the Manglish line appears), so show a plain listening message until the real transcript arrives.
      const malayalamMode = $('languageSelect') && $('languageSelect').value !== 'en';
      if (malayalamMode) {
        $('interimLine').textContent = 'Listening… (Malayalam text appears when the sentence ends)';
      } else {
        $('interimLine').textContent = msg.text || 'Listening...';
        transcriptModel.onPartial({ text: msg.text, tAudio: msg.tAudio ?? (Date.now() / 1000) });
        renderTranscript();
      }
      if ('prevContext' in msg) prevSermonContext = msg.prevContext;
      if ('pinnedContext' in msg) pinnedSermonContext = msg.pinnedContext;
      if (msg.context) {
        sermonContext = msg.context;
        updateContextBadge();
      }
      return;
    }

    if (msg.type === 'final') {
      if (!isListening && msg.source !== 'manual') return;
      $('interimLine').textContent = isListening ? 'Listening...' : 'Idle. Select an audio input and click "Start Listening".';
      transcriptModel.onFinal({
        text: msg.displayText || msg.text,
        tAudio: msg.tAudio ?? (Date.now() / 1000),
        audioDurSec: msg.audioDurSec ?? null,
        tSpeechEnd: msg.tSpeechEnd ?? null,
        trace: msg.trace,
      });
      if (msg.altText) addAltTranscriptLine(msg.altText, msg.text, msg.altRoman, msg.altRoman2);
      else if (msg.displayText && /[\u0D00-\u0D7F]/.test(msg.text || '')) addAltTranscriptLine(msg.text, null);
      if ($('pass1OnlyBadge') && msg.pass1Only) {
        $('pass1OnlyBadge').style.display = 'inline-flex';
      }
      if ($('nonEngBadge')) {
        $('nonEngBadge').style.display = msg.lowEnglishness ? 'inline-flex' : 'none';
      }
      renderTranscript();
      // Drop any stale unconfirmed Pass-1 provisional preview cards once Pass-2 final arrives (keep quoted cards)
      const hadProv = detectedVerses.some((v) => v.eventType === 'candidate' && v.cardType !== 'quoted');
      if (hadProv) {
        detectedVerses = detectedVerses.filter((v) => !(v.eventType === 'candidate' && v.cardType !== 'quoted'));
        renderVerseQueue();
      }
      if ('prevContext' in msg) prevSermonContext = msg.prevContext;
      if ('pinnedContext' in msg) pinnedSermonContext = msg.pinnedContext;
      if (msg.context) {
        sermonContext = msg.context;
        updateContextBadge();
      }
      return;
    }

    if (msg.type === 'verses') {
      if (msg.context) {
        sermonContext = msg.context;
        updateContextBadge();
      }
      transcriptModel.onVerses({ matches: msg.matches || [] });
      renderTranscript();
      addDetectedMatches(msg.matches || []);
    }
  };

  eventSource.onerror = () => {
    setMicStatus('starting');
    updateListenButton('reconnecting');
    $('interimLine').textContent = 'Reconnecting to local listener backend...';
  };
}

function friendlyVvError(msg) {
  const s = String(msg || '');
  if (/fetch failed|ECONNREFUSED|Failed to fetch|NetworkError/i.test(s)) {
    return 'VerseVIEW offline';
  }
  return s || 'VerseVIEW offline';
}

async function testVerseVIEW() {
  $('vvStatusText').textContent = 'Testing...';
  try {
    const res = await apiPost('/api/verseview/control', { action: 'status', ...getConn() });
    const data = await res.json();
    if (data.ok) {
      $('vvStatusDot').className = 'dot ok';
      $('vvStatusText').textContent = 'Connected to VerseVIEW';
    } else {
      throw new Error(data.error || 'Connection failed');
    }
  } catch (err) {
    $('vvStatusDot').className = 'dot err';
    $('vvStatusText').textContent = friendlyVvError(err.message);
  }
}

async function presentVerse(v, cardEl) {
  try {
    const res = await apiPost('/api/verseview/present', {
      bookNum: v.bookNum,
      chNum: v.chNum,
      verseNum: v.verseNum,
      ...getConn(),
    });
    const data = await res.json();
    if (!data.ok) throw new Error(data.error);
    if (cardEl) cardEl.classList.add('presented');
    $('vvStatusDot').className = 'dot ok';
    $('vvStatusText').textContent = `Presented ${v.reference}`;
  } catch (err) {
    $('vvStatusDot').className = 'dot err';
    $('vvStatusText').textContent = friendlyVvError(err.message);
  }
}

// Malayalam recognition output (ml-service mode): display-only, newest first. Shows the Malayalam script and, in grey,
// what the English engines heard, so nothing is hidden when the transcript above shows Manglish instead.
function addAltTranscriptLine(mlText, englishText, romanA, romanB) {
  if (!diagnosticsOn) return;
  const box = $('altTranscript');
  if (!box) return;
  box.style.display = 'block';
  const line = document.createElement('div');
  line.className = 'alt-line';
  const ts = new Date().toLocaleTimeString([], { hour12: false });
  line.textContent = `[${ts}] ${mlText}`;
  // Manglish of both Malayalam engines (B only exists when the optional SraVaani engine is installed).
  for (const [label, txt] of [['A', romanA], ['B', romanB]]) {
    if (!txt) continue;
    const r = document.createElement('div');
    r.className = 'alt-en';
    r.textContent = `${label} (Manglish): ${txt}`;
    line.appendChild(r);
  }
  if (englishText && englishText !== mlText) {
    const en = document.createElement('div');
    en.className = 'alt-en';
    en.textContent = `EN engines: ${englishText}`;
    line.appendChild(en);
  }
  box.insertBefore(line, box.firstChild);
  while (box.children.length > 40) box.removeChild(box.lastChild);
}

function renderTranscript() {
  const container = $('transcriptLog');
  if (!container) return;
  const blocks = transcriptModel.getBlocks();
  container.innerHTML = '';
  for (const b of blocks) {
    const div = document.createElement('div');
    div.className = 'thought-block';

    const tsSpan = document.createElement('span');
    tsSpan.className = 'ts';
    tsSpan.textContent = `[${b.tsLabel}] `;
    div.appendChild(tsSpan);

    const textSpan = document.createElement('span');
    textSpan.className = 'thought-text';
    textSpan.textContent = b.finalTexts.join(' ');
    div.appendChild(textSpan);

    if (b.pendingPartial) {
      const p1Span = document.createElement('span');
      p1Span.className = 'p1-grey';
      p1Span.textContent = (b.finalTexts.length ? ' ' : '') + b.pendingPartial;
      div.appendChild(p1Span);
    }

    if (b.refs && b.refs.length > 0) {
      const refsWrap = document.createElement('span');
      refsWrap.className = 'inline-refs';
      for (const r of b.refs) {
        const chip = document.createElement('button');
        chip.className = 'inline-ref-chip';
        chip.type = 'button';
        chip.textContent = r.reference;
        chip.title = `Click to present ${r.reference} in VerseVIEW`;
        chip.addEventListener('click', () => presentVerse(r, chip));
        refsWrap.appendChild(chip);
      }
      div.appendChild(refsWrap);
    }

    if (b.traces && b.traces.length > 0) {
      const tBox = document.createElement('div');
      tBox.className = 'why-not-trace';
      tBox.innerHTML = b.traces
        .slice(0, 3)
        .map((r) => {
          const sc = r.score != null ? ` score=${r.score}` : '';
          const span = r.span ? ` "${r.span}"` : '';
          return `<div class="why-not-row"><span class="why-not-gate">${r.rejectedBy}</span> <b>${r.ref}</b> <span class="why-not-meta">[${r.template}${sc}]${span}</span></div>`;
        })
        .join('');
      div.appendChild(tBox);
    }

    container.appendChild(div);
  }
}

function addDetectedMatches(matches) {
  if (!matches || matches.length === 0) return;

  for (const m of matches) {
    const key = `${m.bookNum}:${m.chNum}:${m.verseNum}${m.verseEnd ? '-' + m.verseEnd : ''}`;
    detectedVerses = detectedVerses.filter((item) => {
      const itemKey = `${item.bookNum}:${item.chNum}:${item.verseNum}${item.verseEnd ? '-' + item.verseEnd : ''}`;
      if (itemKey === key) return false;
      if (m.replacesRefKey && itemKey === m.replacesRefKey) return false;
      return true;
    });
    detectedVerses.unshift(m);
  }
  detectedVerses = detectedVerses.slice(0, 20);
  renderVerseQueue();

  // Auto-present only on confirmed high-confidence matches when toggle is enabled
  const top = matches[0];
  if (
    $('autoPresentToggle').checked &&
    top.eventType === 'confirmed' &&
    top.autoPresentAllowed !== false &&
    top.matchType !== 'quoted_whole_bible' &&
    top.cardType !== 'quoted' && // a verse recognised as being read aloud is only ever a suggestion
    (top.confidence || 0) >= 0.8
  ) {
    const topCard = $('verseQueue').querySelector('.verse-card');
    presentVerse(top, topCard);
  }
}

function renderVerseQueue() {
  const container = $('verseQueue');
  if (detectedVerses.length === 0) {
    container.innerHTML =
      '<div class="empty-state">No verses detected yet. Speak a reference (e.g. "Turn to the book of John ... chapter 3 ... verse 16") or read aloud from the active chapter.</div>';
    return;
  }

  container.innerHTML = '';
  let confirmedIdx = 0;
  detectedVerses.forEach((v) => {
    const isQuoted = v.cardType === 'quoted';
    // A verse recognised as being READ aloud is a suggestion: it can be presented with a click, but never automatically
    // and never with Ctrl+1/2/3. Other candidate cards are early Pass-1 previews that cannot be presented.
    const isSuggestion = isQuoted && v.eventType === 'candidate';
    const isProvisional = v.eventType === 'candidate' && !isSuggestion;
    const card = document.createElement('div');
    card.className = isProvisional ? 'verse-card provisional' : isSuggestion ? 'verse-card suggestion' : 'verse-card';

    const shortcut = !isProvisional && !isSuggestion && confirmedIdx < 3 ? ` (Ctrl+${confirmedIdx + 1})` : '';
    if (!isProvisional && !isSuggestion) confirmedIdx++;
    const pct = Math.round((v.confidence || 0.8) * 100);
    const showDebug = Boolean($('whyNotToggle')?.checked);
    const quotedPrefix = isQuoted ? 'Quoted · ' : '';
    const badgeText = isSuggestion
      ? `Heard being read · ${pct}%`
      : isProvisional
        ? (showDebug ? `${quotedPrefix}Preview · ${v.matchType} · ${pct}%` : `${quotedPrefix}Preview · ${pct}%`)
        : (showDebug ? `${quotedPrefix}${v.matchType} · ${pct}%` : `${quotedPrefix}${pct}%`);
    const currentVNum = v.activeVerse || v.verseNum;
    const activeEntry =
      Array.isArray(v.rangeVerses) && v.rangeVerses.length > 1
        ? v.rangeVerses.find((rv) => rv.verseNum === currentVNum) || v.rangeVerses[0]
        : null;

    card.innerHTML = `
      <div class="verse-card-head">
        <div>
          <span class="verse-ref">${v.reference}</span>
          <span class="verse-ml-ref">${v.malayalamReference || ''}</span>
        </div>
        <div style="display:flex;align-items:center;gap:6px;">
          <span class="badge" title="${isProvisional ? 'Pass-1 preview (not projected until confirmed)' : `Match confidence: ${pct}%`}">${badgeText}</span>
          ${isProvisional ? '' : '<button class="btn small secondary wrong-verse-btn" style="padding:3px 7px;font-size:12px;color:#94a3b8;" title="Report wrong verse (logs timestamp to feedback.jsonl, no audio)">&#9873;</button>'}
          <button class="btn small ${isProvisional ? 'secondary' : 'primary'} present-btn"${isProvisional ? ' disabled title="Preview only — waits for Pass-2 confirmation before presenting"' : ''}>${isProvisional ? 'Preview' : `Present${shortcut}`}</button>
        </div>
      </div>
      <div class="range-pills-slot"></div>
      <div class="verse-texts">
        <div class="en-text"></div>
        <div class="ml-text"></div>
      </div>
    `;
    const textsWrap = card.querySelector('.verse-texts');
    const enEl = card.querySelector('.en-text');
    const mlEl = card.querySelector('.ml-text');
    const enText = (activeEntry ? activeEntry.englishText : v.englishText) || '(No English text)';
    const mlText = (activeEntry ? activeEntry.malayalamText : v.malayalamText) || '';
    enEl.textContent = enText;
    mlEl.textContent = mlText;
    if (!mlText) {
      mlEl.style.display = 'none';
      if (textsWrap) textsWrap.style.gridTemplateColumns = '1fr';
    }

    const presentBtn = card.querySelector('.present-btn');
    if (!isProvisional) {
      presentBtn.addEventListener('click', () => {
        presentVerse({ ...v, verseNum: v.activeVerse || v.verseNum }, card);
      });
    }
    const wrongBtn = card.querySelector('.wrong-verse-btn');
    if (wrongBtn) {
      wrongBtn.addEventListener('click', async () => {
        wrongBtn.disabled = true;
        wrongBtn.textContent = '✓';
        wrongBtn.title = 'Reported to feedback.jsonl';
        const recent = transcriptModel.getBlocks().slice(0, 2).map((b) => b.finalTexts.join(' ')).join(' | ');
        try {
          await apiPost('/api/feedback', {
            kind: 'wrong_verse',
            reference: v.reference,
            transcriptSnippet: recent,
            context: sermonContext,
          });
        } catch {}
      });
    }

    if (Array.isArray(v.rangeVerses) && v.rangeVerses.length > 1) {
      const slot = card.querySelector('.range-pills-slot');
      const bar = document.createElement('div');
      bar.className = 'range-pills';
      bar.title = 'Click any verse in this range (or use Left/Right arrow keys for the top card) to project it in VerseVIEW';

      const selectRangeVerse = (rv) => {
        v.activeVerse = rv.verseNum;
        enEl.textContent = rv.englishText || '(No English text)';
        const secText = rv.malayalamText || '';
        mlEl.textContent = secText;
        mlEl.style.display = secText ? '' : 'none';
        if (textsWrap) textsWrap.style.gridTemplateColumns = secText ? '' : '1fr';
        bar.querySelectorAll('.verse-pill[data-v]').forEach((b) => {
          b.classList.toggle('active', Number(b.dataset.v) === rv.verseNum);
        });
        presentVerse({ ...v, verseNum: rv.verseNum }, card);
      };

      const prevStep = document.createElement('button');
      prevStep.className = 'verse-pill';
      prevStep.textContent = '‹';
      prevStep.title = 'Previous verse in range';
      prevStep.addEventListener('click', () => {
        const curIdx = v.rangeVerses.findIndex((r) => r.verseNum === (v.activeVerse || v.verseNum));
        if (curIdx > 0) selectRangeVerse(v.rangeVerses[curIdx - 1]);
      });
      bar.appendChild(prevStep);

      for (const rv of v.rangeVerses) {
        const pill = document.createElement('button');
        pill.className = 'verse-pill' + (rv.verseNum === currentVNum ? ' active' : '');
        pill.dataset.v = String(rv.verseNum);
        pill.textContent = `v.${rv.verseNum}`;
        pill.addEventListener('click', () => selectRangeVerse(rv));
        bar.appendChild(pill);
      }

      const nextStep = document.createElement('button');
      nextStep.className = 'verse-pill';
      nextStep.textContent = '›';
      nextStep.title = 'Next verse in range';
      nextStep.addEventListener('click', () => {
        const curIdx = v.rangeVerses.findIndex((r) => r.verseNum === (v.activeVerse || v.verseNum));
        if (curIdx >= 0 && curIdx < v.rangeVerses.length - 1) selectRangeVerse(v.rangeVerses[curIdx + 1]);
      });
      bar.appendChild(nextStep);

      slot.appendChild(bar);
    }

    container.appendChild(card);
  });
}

$('listenBtn').addEventListener('click', async () => {
  if (listenTransition) return;
  listenTransition = true;
  try {
    if (isListening) {
      setListeningUi(false);
      await apiPost('/api/listen/stop');
    } else {
      isListening = true;
      micLive = false;
      setMicStatus('starting');
      updateListenButton('starting');
      $('interimLine').textContent = 'Starting offline two-pass engine...';
      if (startGuardTimer) clearTimeout(startGuardTimer);
      startGuardTimer = setTimeout(() => {
        // Safety fallback so button can never remain stuck disabled
        if (isListening && !micLive) {
          listenTransition = false;
          updateListenButton('live');
        }
      }, 20000);
      const res = await apiPost('/api/listen/start', {
        device: $('audioDevice').value,
        followReading: $('followReadingToggle').checked,
      });
      const data = await res.json();
      if (!data.ok) throw new Error(data.error || 'Failed to start streaming ASR');
      if (data.status && data.status.model) {
        $('engineBadge').textContent = data.status.model;
      }
    }
  } catch (err) {
    setListeningUi(false);
    $('interimLine').textContent = `Error: ${err.message}`;
  } finally {
    if (!isListening) listenTransition = false;
  }
});

// Mid-session audio source switch: releases previous device cleanly and opens the new source
$('audioDevice').addEventListener('change', async () => {
  if (!isListening || listenTransition) return;
  const dev = $('audioDevice').value;
  try {
    micLive = false;
    setMicStatus('starting', dev.startsWith('loopback:') ? `Loopback: ${dev}` : `Mic: ${dev}`);
    const res = await apiPost('/api/listen/start', {
      device: dev,
      followReading: $('followReadingToggle').checked,
    });
    const data = await res.json();
    if (!data.ok) throw new Error(data.error || 'Failed to switch audio source');
  } catch (err) {
    $('interimLine').textContent = `Source switch error: ${err.message}`;
    $('interimLine').style.color = '#f87171';
  }
});

$('refreshDevicesBtn').addEventListener('click', loadDevices);

$('followReadingToggle').addEventListener('change', async () => {
  await apiPost('/api/settings', { followReading: $('followReadingToggle').checked });
});

$('testConnBtn').addEventListener('click', testVerseVIEW);

$('quitAppBtn').addEventListener('click', async () => {
  const btn = $('quitAppBtn');
  btn.disabled = true;
  btn.textContent = 'Quitting...';
  try {
    if (eventSource) {
      try { eventSource.close(); } catch {}
      eventSource = null;
    }
    await apiPost('/api/quit');
  } catch {
    // server may close before responding
  }
  document.body.innerHTML = `
    <div style="display:flex;flex-direction:column;align-items:center;justify-content:center;height:100vh;background:#0f172a;color:#e2e8f0;font-family:system-ui,sans-serif;gap:12px;">
      <h2 style="margin:0;color:#86efac;">Voice Assist for VerseVIEW Stopped</h2>
      <p style="margin:0;color:#94a3b8;">The offline server and microphone have been released cleanly. You can close this tab.</p>
    </div>
  `;
  try { window.close(); } catch {}
});

if ($('languageSelect')) {
  $('languageSelect').addEventListener('change', async (e) => {
    const lang = e.target.value === 'ml-service' ? 'ml-service' : 'en';
    try { localStorage.setItem('vv_language', lang); } catch {}
    try {
      await apiPost('/api/settings', { language: lang });
    } catch (err) {
      $('interimLine').textContent = `Language switch error: ${err.message}`;
    }
  });
}

$('manualParseBtn').addEventListener('click', async () => {
  const val = $('manualInput').value.trim();
  if (!val) return;
  $('manualInput').value = '';
  try {
    await apiPost('/api/parse', { text: val, type: 'final' });
  } catch (err) {
    $('interimLine').textContent = `Parse error: ${err.message}`;
  }
});

$('manualInput').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') $('manualParseBtn').click();
});

$('clearTranscriptBtn').addEventListener('click', () => {
  transcriptModel.clear();
  $('transcriptLog').innerHTML = '';
  if ($('altTranscript')) {
    $('altTranscript').innerHTML = '';
    $('altTranscript').style.display = 'none';
  }
});

$('clearVersesBtn').addEventListener('click', () => {
  detectedVerses = [];
  renderVerseQueue();
});

$('clearContextBtn').addEventListener('click', async () => {
  await apiPost('/api/context/reset');
});

$('prevContextBtn').addEventListener('click', async () => {
  await apiPost('/api/context/previous');
});

$('pinContextBtn').addEventListener('click', async () => {
  await apiPost('/api/context/pin');
});

if ($('returnAnchorBtn')) {
  $('returnAnchorBtn').addEventListener('click', async () => {
    await apiPost('/api/context/return-anchor');
  });
}

document.querySelectorAll('[data-ctrl]').forEach((btn) => {
  btn.addEventListener('click', async () => {
    const action = btn.dataset.ctrl;
    try {
      await apiPost('/api/verseview/control', { action, ...getConn() });
    } catch (err) {
      $('vvStatusText').textContent = err.message;
    }
  });
});

// Keyboard shortcuts: Ctrl+1/2/3 to present top 3; Left/Right arrows to step through top range card
document.addEventListener('keydown', (e) => {
  const tag = (e.target && e.target.tagName) || '';
  const inField = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';

  if (e.ctrlKey && ['1', '2', '3'].includes(e.key)) {
    const idx = Number(e.key) - 1;
    const confirmedList = detectedVerses.filter((v) => v.eventType !== 'candidate');
    if (confirmedList[idx]) {
      e.preventDefault();
      const confirmedCards = [...$('verseQueue').querySelectorAll('.verse-card:not(.provisional):not(.suggestion)')];
      const v = confirmedList[idx];
      presentVerse({ ...v, verseNum: v.activeVerse || v.verseNum }, confirmedCards[idx]);
    }
    return;
  }

  if (!inField && (e.key === 'ArrowRight' || e.key === 'ArrowLeft')) {
    const top = detectedVerses[0];
    if (top && Array.isArray(top.rangeVerses) && top.rangeVerses.length > 1) {
      const curIdx = top.rangeVerses.findIndex((r) => r.verseNum === (top.activeVerse || top.verseNum));
      const nextIdx = e.key === 'ArrowRight' ? curIdx + 1 : curIdx - 1;
      if (nextIdx >= 0 && nextIdx < top.rangeVerses.length) {
        e.preventDefault();
        const topCard = $('verseQueue').querySelector('.verse-card');
        const targetBtn = topCard?.querySelector(`.verse-pill[data-v="${top.rangeVerses[nextIdx].verseNum}"]`);
        if (targetBtn) targetBtn.click();
      }
    }
  }
});

$('speculativePreviewToggle')?.addEventListener('change', async (e) => {
  await apiPost('/api/settings', { speculativePreview: e.target.checked });
});

$('mlRefSpotterToggle')?.addEventListener('change', async (e) => {
  await apiPost('/api/settings', { mlRefSpotter: e.target.checked });
});

$('whyNotToggle')?.addEventListener('change', (e) => {
  document.body.classList.toggle('show-why-not', Boolean(e.target.checked));
  renderVerseQueue();
});

async function exportSubtitles(format) {
  transcriptModel.flushPendingFragments();
  const blocks = transcriptModel.getBlocks();
  if (!blocks.length) {
    $('interimLine').textContent = 'Nothing to export yet.';
    return;
  }
  try {
    const res = await apiPost('/api/export', { format, includeFillers: false, blocks });
    const data = await res.json();
    if (!data.ok) throw new Error(data.error || 'Export failed');
    $('interimLine').textContent = `Exported ${format.toUpperCase()} to ${data.filePath}`;
  } catch (err) {
    $('interimLine').textContent = `Export error: ${err.message}`;
  }
}

$('diagnoseBtn')?.addEventListener('click', async () => {
  await apiPost('/api/settings', { diagnostics: !diagnosticsOn });
});

$('exportMenu')?.addEventListener('change', async (e) => {
  const val = e.target.value;
  e.target.value = '';
  if (val === 'vtt') await exportSubtitles('vtt');
  else if (val === 'srt') await exportSubtitles('srt');
  else if (val === 'logs') await handleExportLogs(null);
});

loadInitialConfig();

// Supportability UI handlers (v1.0 Item 4)
async function handleExportLogs(btn) {
  const orig = btn ? btn.textContent : '';
  if (btn) { btn.disabled = true; btn.textContent = 'Exporting...'; }
  try {
    const res = await apiPost('/api/export-logs', {});
    const data = await res.json();
    if (!data.ok) throw new Error(data.error || 'Log export failed');
    $('interimLine').textContent = `Exported diagnostics + logs (no audio) to ${data.filePath}`;
  } catch (err) {
    $('interimLine').textContent = `Export logs error: ${err.message}`;
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = orig; }
  }
}

$('aboutBtn')?.addEventListener('click', () => {
  const m = $('aboutModal');
  if (m) m.style.display = 'flex';
});
$('closeAboutBtn')?.addEventListener('click', () => {
  const m = $('aboutModal');
  if (m) m.style.display = 'none';
});
$('aboutModal')?.addEventListener('click', (e) => {
  if (e.target === $('aboutModal')) $('aboutModal').style.display = 'none';
});
$('exportLogsBtn')?.addEventListener('click', () => handleExportLogs($('exportLogsBtn')));
$('aboutExportLogsBtn')?.addEventListener('click', () => handleExportLogs($('aboutExportLogsBtn')));
$('missedRefBtn')?.addEventListener('click', async () => {
  const btn = $('missedRefBtn');
  const recent = transcriptModel.getBlocks().slice(0, 2).map((b) => b.finalTexts.join(' ')).join(' | ');
  try {
    await apiPost('/api/feedback', {
      kind: 'missed_ref',
      transcriptSnippet: recent,
      context: sermonContext,
    });
    if (btn) {
      btn.textContent = '✓';
      setTimeout(() => { btn.innerHTML = '&#9873;'; }, 1800);
    }
  } catch {}
});

// In-app ? Help panel (backed by test/docs-examples.json via /api/help-examples)
const escapeHtml = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
let helpLoaded = false;
async function openHelpModal() {
  const m = $('helpModal');
  if (!m) return;
  m.style.display = 'flex';
  if (helpLoaded) return;
  const body = $('helpExamplesBody');
  try {
    const res = await fetch('/api/help-examples');
    const data = await res.json();
    const examples = Array.isArray(data.examples) ? data.examples : [];
    const byCat = new Map();
    for (const ex of examples) {
      if (!byCat.has(ex.category)) byCat.set(ex.category, []);
      byCat.get(ex.category).push(ex);
    }
    let html = '';
    for (const [cat, items] of byCat.entries()) {
      html += `<h3 style="margin:12px 0 6px 0;font-size:13.5px;color:#93c5fd;">${escapeHtml(cat)}</h3>`;
      html += '<table style="width:100%;border-collapse:collapse;font-size:12px;margin-bottom:6px;">';
      for (const it of items) {
        const resLabel = it.expected && it.expected.length ? it.expected.join(' → ') : '(ignored)';
        html += `<tr style="border-bottom:1px solid #1e293b;">
          <td style="padding:5px 6px;color:#f8fafc;width:38%;"><strong>${escapeHtml(it.phrase)}</strong></td>
          <td style="padding:5px 6px;color:#86efac;width:22%;">${escapeHtml(resLabel)}</td>
          <td style="padding:5px 6px;color:#94a3b8;">${escapeHtml(it.note || '')}</td>
        </tr>`;
      }
      html += '</table>';
    }
    if (body) body.innerHTML = html || 'No help examples found.';
    helpLoaded = true;
  } catch {
    if (body) body.textContent = 'Could not load voice examples.';
  }
}

$('helpBtn')?.addEventListener('click', openHelpModal);
$('closeHelpBtn')?.addEventListener('click', () => {
  if ($('helpModal')) $('helpModal').style.display = 'none';
});
$('helpModal')?.addEventListener('click', (e) => {
  if (e.target === $('helpModal')) $('helpModal').style.display = 'none';
});

// First-run 5-step operator tour (dismissible & reopenable from ? Help)
const TOUR_STEPS = [
  {
    selector: '#audioDevice',
    title: '1. Choose your Audio Source',
    body: 'Pick your WASAPI microphone / mixer line-in, or choose "System Audio (WASAPI Loopback)" to listen to computer/livestream audio with no mic.',
  },
  {
    selector: '#testConnBtn',
    title: '2. Connect to VerseVIEW Remote Control',
    body: 'In VerseVIEW 10/11, enable Tools → Remote Control. Leave Host as localhost (127.0.0.1) on the same PC, match Port (50010) and PIN, then click Test VerseVIEW.',
  },
  {
    selector: '#languageSelect',
    title: '3. Choose the language',
    body: 'English listens for English references. Malayalam + English (Beta) also understands references spoken in Malayalam; the first time you choose it, the app offers a one-time model download. After that everything runs offline.',
  },
  {
    selector: '#listenBtn',
    title: '4. Start Listening (100% Offline)',
    body: 'Click Start Listening to run speech recognition locally on CPU. Keep your laptop plugged into AC power for lowest latency.',
  },
  {
    selector: '#verseQueue',
    title: '5. Verse Cards & Range Tiles',
    body: 'Confirmed references appear here. Click Present (or press Ctrl+1/2/3) to project. For ranges like John 3:16-18, click verse tiles (v.16, v.17) or press ← / → to flick through verses.',
  },
  {
    selector: '#autoPresentToggle',
    title: '6. Optional Auto-Present (≥80%)',
    body: 'Turn on Auto-Present to project high-confidence English references automatically. Faded preview cards are early guesses and never reach the VerseVIEW screen. Malayalam cards always wait for your click.',
  },
];

let tourIdx = 0;
let tourHighlightEl = null;

function clearTourHighlight() {
  if (tourHighlightEl) {
    tourHighlightEl.style.outline = '';
    tourHighlightEl.style.outlineOffset = '';
    tourHighlightEl = null;
  }
}

function renderTourStep() {
  const step = TOUR_STEPS[tourIdx];
  if (!step) return;
  clearTourHighlight();
  const target = document.querySelector(step.selector);
  if (target) {
    target.style.outline = '2px solid #38bdf8';
    target.style.outlineOffset = '3px';
    tourHighlightEl = target;
  }
  $('tourStepBadge').textContent = `Step ${tourIdx + 1} of ${TOUR_STEPS.length}`;
  $('tourTitle').textContent = step.title;
  $('tourBody').textContent = step.body;
  $('tourPrevBtn').style.visibility = tourIdx === 0 ? 'hidden' : 'visible';
  $('tourNextBtn').textContent = tourIdx === TOUR_STEPS.length - 1 ? 'Done' : 'Next';
}

function startTour() {
  if ($('helpModal')) $('helpModal').style.display = 'none';
  tourIdx = 0;
  if ($('tourOverlay')) $('tourOverlay').style.display = 'flex';
  renderTourStep();
}

function closeTour() {
  clearTourHighlight();
  if ($('tourOverlay')) $('tourOverlay').style.display = 'none';
  try { localStorage.setItem('vv_tour_done', '1'); } catch {}
}

$('replayTourBtn')?.addEventListener('click', startTour);
$('tourSkipBtn')?.addEventListener('click', closeTour);
$('tourPrevBtn')?.addEventListener('click', () => {
  if (tourIdx > 0) { tourIdx--; renderTourStep(); }
});
$('tourNextBtn')?.addEventListener('click', () => {
  if (tourIdx < TOUR_STEPS.length - 1) { tourIdx++; renderTourStep(); }
  else closeTour();
});

try {
  if (!localStorage.getItem('vv_tour_done') && !window.location.search.includes('notour=1')) {
    setTimeout(startTour, 600);
  }
} catch {}
