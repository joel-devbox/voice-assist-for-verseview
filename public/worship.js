'use strict';

// Worship mode UI: pick the VerseVIEW event with the scheduled songs, and show the detected song & slide tiles in the right panel.
(function () {
  const el = (id) => document.getElementById(id);
  let state = { active: false, autoSwitch: false, eventName: '', songs: [], current: null, error: null, pausedReason: null };
  let vocalInstalled = false;
  let vocalInstallState = null; // { state, percent, message }
  let micClipsPerMin = 0;
  let selectedItemId = null;
  let lastDetectedKey = null;
  let lastScrollKey = null;

  function makeNode(tag, className, text) {
    const n = document.createElement(tag);
    if (className) n.className = className;
    if (text !== undefined && text !== null) n.textContent = String(text);
    return n;
  }

  // "Verse 0" is not a thing: when a song has no chorus its first unnumbered part is verse 1.
  function partLabel(slide, slides) {
    if (slide.isChorus) return 'Chorus';
    const hasChorus = (slides || []).some((s) => s.isChorus);
    return `Verse ${hasChorus ? slide.group : slide.group + 1}`;
  }

  function currentLang() {
    const sel = el('languageSelect');
    return sel && sel.value ? sel.value : 'en';
  }

  function renderPanel() {
    const rightPanel = document.querySelector('.right-panel');
    const panelHeader = rightPanel ? rightPanel.querySelector(':scope > .panel-header') : null;
    const verseQueue = el('verseQueue');
    const panel = el('worshipPanel');
    if (panelHeader) panelHeader.style.display = state.active ? 'none' : '';
    if (verseQueue) verseQueue.style.display = state.active ? 'none' : '';
    if (!panel) return;
    if (!state.active) {
      panel.style.display = 'none';
      panel.replaceChildren();
      return;
    }
    panel.style.display = 'flex';

    const frag = document.createDocumentFragment();

    // 1. Header
    const header = makeNode('div', 'worship-panel-header');
    const titleWrap = makeNode('div', 'worship-header-title');
    titleWrap.appendChild(makeNode('h2', null, 'Worship Mode'));
    if (state.eventName) titleWrap.appendChild(makeNode('span', 'badge', state.eventName));
    header.appendChild(titleWrap);
    const headerBadges = makeNode('div', 'worship-header-title');
    const jumpChorusBtn = makeNode('button', 'btn small', 'Jump to Pallavi');
    jumpChorusBtn.type = 'button';
    jumpChorusBtn.title = 'Jump immediately to Chorus / Pallavi slide';
    jumpChorusBtn.addEventListener('click', async () => {
      const res = await apiPost('/api/worship/jump-chorus', {});
      const data = await res.json().catch(() => ({}));
      if (data && data.worship) state = { ...state, ...data.worship };
      render();
    });
    headerBadges.appendChild(jumpChorusBtn);
    if (state.operatorHoldSec > 0) {
      headerBadges.appendChild(makeNode('span', 'badge worship-mode-suggest', `Operator hold (${state.operatorHoldSec}s)`));
    }
    headerBadges.appendChild(makeNode('span', 'badge', 'Panic pause: Ctrl+Shift+Space'));
    headerBadges.appendChild(
      makeNode('span', `badge ${state.autoSwitch ? 'worship-mode-auto' : 'worship-mode-suggest'}`, state.autoSwitch ? 'Auto-Switch ON' : 'Suggestion only')
    );
    header.appendChild(headerBadges);
    frag.appendChild(header);

    // 1b. Operator pause / panic hotkey banner with 1-click Resume button
    if (state.pausedReason && !state.autoSwitch) {
      const pauseBanner = makeNode('div', 'worship-warn');
      pauseBanner.appendChild(makeNode('span', null, state.pausedReason));
      const resumeBtn = makeNode('button', 'btn small primary', 'Resume Auto-Switch');
      resumeBtn.type = 'button';
      resumeBtn.addEventListener('click', async () => {
        const res = await apiPost('/api/worship/auto', { autoSwitch: true });
        const data = await res.json().catch(() => ({}));
        if (data && data.worship) state = { ...state, ...data.worship };
        else {
          state.autoSwitch = true;
          state.pausedReason = null;
        }
        render();
      });
      pauseBanner.appendChild(resumeBtn);
      frag.appendChild(pauseBanner);
    }

    // 2. Language mismatch warning (English ASR while Malayalam songs are scheduled)
    const songs = Array.isArray(state.songs) ? state.songs : [];
    const hasMalayalam = songs.some((s) => s.isMalayalam);
    if (currentLang() === 'en' && hasMalayalam) {
      const warn = makeNode('div', 'worship-warn');
      warn.appendChild(makeNode('span', null, 'Language is set to English — Malayalam songs will not be detected cleanly.'));
      const switchBtn = makeNode('button', 'btn small primary', 'Switch to Malayalam + English');
      switchBtn.type = 'button';
      switchBtn.addEventListener('click', () => {
        const sel = el('languageSelect');
        if (!sel) return;
        sel.value = 'ml-service';
        sel.dispatchEvent(new Event('change'));
        renderPanel();
      });
      warn.appendChild(switchBtn);
      frag.appendChild(warn);
    }

    if (state.error) {
      frag.appendChild(makeNode('div', 'worship-warn', `VerseVIEW: ${state.error}`));
    }

    // 2a. Mic clipping / Windows Audio Enhancements hint
    if (micClipsPerMin > 5) {
      frag.appendChild(
        makeNode('div', 'worship-warn', `Mic clipping (${Math.round(micClipsPerMin)}/min) — lower mic level to ~70% and turn off Windows Audio Enhancements.`)
      );
    }

    // 2a2. Optional 1-click Vocal Isolation model download (UVR_MDXNET_1_9703.onnx, ~30 MB)
    if (vocalInstalled) {
      headerBadges.appendChild(makeNode('span', 'badge worship-mode-auto', 'Vocal Isolation: ON (UVR-9703)'));
    } else {
      const isoBox = makeNode('div', 'worship-warn');
      if (vocalInstallState && vocalInstallState.state === 'installing') {
        isoBox.appendChild(makeNode('span', null, `${vocalInstallState.message || 'Downloading Vocal Isolation model...'} (${vocalInstallState.percent || 0}%)`));
      } else {
        const msg = vocalInstallState && vocalInstallState.state === 'error'
          ? `Vocal Isolation model download failed: ${vocalInstallState.message}`
          : 'Loud band or hall reverb? Optional Vocal Isolation (~30 MB) boosts lyric tracking during congregational singing.';
        isoBox.appendChild(makeNode('span', null, msg));
        const isoBtn = makeNode('button', 'btn small primary', 'Enable Vocal Isolation (~30 MB)');
        isoBtn.type = 'button';
        isoBtn.addEventListener('click', async () => {
          isoBtn.disabled = true;
          const res = await apiPost('/api/models/install', { kind: 'vocal' });
          const data = await res.json().catch(() => ({}));
          if (!data.ok) {
            vocalInstallState = { state: 'error', message: data.error || 'Stop listening first.' };
          } else if (data.modelInstall) {
            vocalInstallState = data.modelInstall;
          }
          renderPanel();
        });
        isoBox.appendChild(isoBtn);
      }
      frag.appendChild(isoBox);
    }

    // 2b. Unscheduled song suggestion banner (never auto-switched; operator clicks to follow lyrics)
    if (state.suggestion && state.suggestion.songId) {
      const sg = state.suggestion;
      const box = makeNode('div', 'worship-suggestion');
      const numPart = sg.number ? `#${sg.number} ` : '';
      const pct = Math.round((sg.confidence || 0) * 100);
      const infoWrap = makeNode('div', 'worship-suggestion-info');
      infoWrap.appendChild(makeNode('div', 'worship-suggestion-text', `Unscheduled song heard: ${numPart}${sg.title || 'Untitled'} (${pct}%)`));
      if (Array.isArray(sg.previewLines) && sg.previewLines.length) {
        infoWrap.appendChild(makeNode('div', 'worship-suggestion-preview', sg.previewLines.join(' / ')));
      }
      box.appendChild(infoWrap);
      const actions = makeNode('div', 'worship-suggestion-actions');
      const followBtn = makeNode('button', 'btn small primary', 'Follow lyrics');
      followBtn.type = 'button';
      followBtn.addEventListener('click', async () => {
        const res = await apiPost('/api/worship/suggest/follow', { songId: sg.songId });
        const data = await res.json().catch(() => ({}));
        if (data && data.worship) state = { ...state, ...data.worship };
        render();
      });
      const dismissBtn = makeNode('button', 'btn small', 'Dismiss');
      dismissBtn.type = 'button';
      dismissBtn.addEventListener('click', async () => {
        const res = await apiPost('/api/worship/suggest/dismiss', {});
        const data = await res.json().catch(() => ({}));
        if (data && data.worship) state = { ...state, ...data.worship };
        else state.suggestion = null;
        render();
      });
      actions.appendChild(followBtn);
      actions.appendChild(dismissBtn);
      box.appendChild(actions);
      frag.appendChild(box);
    }

    // 3. Scheduled song pills
    const c = state.current;
    const detectedKey = c ? `${c.itemId || c.songId || ''}` : null;
    if (detectedKey && detectedKey !== lastDetectedKey) {
      lastDetectedKey = detectedKey;
      selectedItemId = c.itemId || null;
    }
    if (!songs.some((s) => s.itemId === selectedItemId)) {
      selectedItemId = (c && c.itemId) || (songs[0] && songs[0].itemId) || null;
    }

    if (songs.length) {
      const pills = makeNode('div', 'worship-song-pills');
      songs.forEach((s, idx) => {
        const isDetected = Boolean(c && ((c.itemId && c.itemId === s.itemId) || (!c.itemId && c.songId === s.songId)));
        const isSelected = selectedItemId ? s.itemId === selectedItemId : idx === 0;
        const pill = makeNode('button', `worship-song-pill${isDetected ? ' detected' : ''}${isSelected ? ' selected' : ''}`);
        pill.type = 'button';
        if (isDetected) pill.appendChild(makeNode('span', 'worship-live-dot'));
        pill.appendChild(makeNode('span', 'worship-pill-title', s.title || `Song ${idx + 1}`));
        if (isDetected) pill.appendChild(makeNode('span', 'worship-pill-badge', 'DETECTED'));
        pill.addEventListener('click', () => {
          selectedItemId = s.itemId;
          renderPanel();
        });
        pills.appendChild(pill);
      });
      frag.appendChild(pills);
    }

    // 4. Detected song summary card
    const card = makeNode('div', `worship-current-card${c ? ' active' : ''}`);
    if (c) {
      const top = makeNode('div', 'worship-current-top');
      top.appendChild(makeNode('div', 'worship-current-title', c.title || 'Detected Song'));
      const pct = Math.round((c.confidence || 0) * 100);
      top.appendChild(makeNode('span', 'badge', `${pct}%`));
      card.appendChild(top);

      const meta = makeNode('div', 'worship-current-meta');
      const curSong = songs.find((s) => (c.itemId && s.itemId === c.itemId) || (!c.itemId && s.songId === c.songId));
      const kind = curSong && Array.isArray(curSong.slides) && curSong.slides[c.slide] ? partLabel(curSong.slides[c.slide], curSong.slides) : (c.isChorus ? 'Chorus' : `Verse ${c.group}`);
      meta.appendChild(makeNode('span', 'worship-slide-pos', `Slide ${c.slide + 1}${c.slideCount ? ` / ${c.slideCount}` : ''} (${kind})`));
      if (c.preempted) meta.appendChild(makeNode('span', 'badge worship-badge-preempt', 'Preempted — next up'));
      else if (c.autoSent) meta.appendChild(makeNode('span', 'badge worship-badge-sent', 'Sent to VerseVIEW'));
      else if (state.autoSwitch) meta.appendChild(makeNode('span', 'badge worship-badge-confirmed', 'Confirmed'));
      else meta.appendChild(makeNode('span', 'badge worship-badge-suggest', 'Suggestion only'));
      if (c.refrainGroup != null) {
        meta.appendChild(makeNode('span', 'badge', `Learned refrain: G${c.refrainGroup}`));
      }
      card.appendChild(meta);
    } else {
      card.appendChild(makeNode('div', 'worship-listening-msg', `Listening for the ${songs.length} scheduled song(s)…`));
    }
    frag.appendChild(card);

    // 5. Slide tiles for selected (or detected) song
    const viewSong = songs.find((s) => s.itemId === selectedItemId) || songs[0];
    const slidesWrap = makeNode('div', 'worship-slides');
    let activeTile = null;
    if (viewSong && Array.isArray(viewSong.slides) && viewSong.slides.length) {
      const showingDetectedSong = Boolean(c && ((c.itemId && c.itemId === viewSong.itemId) || (!c.itemId && c.songId === viewSong.songId)));
      viewSong.slides.forEach((sl) => {
        const isCur = showingDetectedSong && c.slide === sl.index;
        const cls = `worship-slide-tile${isCur ? (c.preempted ? ' preempted' : ' active') : ''}`;
        const tile = makeNode('div', cls);
        const metaRow = makeNode('div', 'worship-slide-meta');
        metaRow.appendChild(makeNode('span', 'worship-slide-num', `#${sl.index + 1}`));
        metaRow.appendChild(makeNode('span', 'worship-slide-tag', partLabel(sl, viewSong.slides)));
        if (isCur) {
          metaRow.appendChild(makeNode('span', 'worship-slide-state', c.preempted ? 'NEXT UP' : 'LIVE'));
          activeTile = tile;
        }
        tile.appendChild(metaRow);
        tile.appendChild(makeNode('div', 'worship-slide-text', sl.text || '(blank)'));
        slidesWrap.appendChild(tile);
      });
    } else {
      slidesWrap.appendChild(makeNode('div', 'empty-state', 'No slide lyrics available for this song.'));
    }
    frag.appendChild(slidesWrap);

    panel.replaceChildren(frag);
    const scrollKey = c ? `${c.itemId || c.songId}:${c.slide}` : null;
    if (activeTile && scrollKey && scrollKey !== lastScrollKey) {
      lastScrollKey = scrollKey;
      try { activeTile.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); } catch {}
    }
  }

  function render() {
    const status = el('worshipStatus');
    const btn = el('worshipBtn');
    const vocalBtn = el('worshipVocalBtn');
    if (vocalBtn) {
      if (vocalInstalled) {
        vocalBtn.style.display = 'none';
      } else {
        vocalBtn.style.display = '';
        if (vocalInstallState && vocalInstallState.state === 'installing') {
          vocalBtn.disabled = true;
          vocalBtn.textContent = `Downloading Worship model… (${vocalInstallState.percent || 0}%)`;
        } else {
          vocalBtn.disabled = false;
          vocalBtn.textContent = vocalInstallState && vocalInstallState.state === 'error'
            ? 'Retry Worship model (~30 MB)'
            : 'Download Worship model (~30 MB)';
        }
      }
    }
    el('worshipEvent').style.display = state.active ? 'none' : '';
    btn.textContent = state.active ? 'Stop Worship mode' : 'Start Worship mode';
    btn.classList.toggle('active', state.active);
    el('worshipAuto').checked = Boolean(state.autoSwitch);
    if (!state.active) {
      status.textContent = 'Off — Bible reference detection is active.';
      lastDetectedKey = null;
      lastScrollKey = null;
    } else if (state.error) {
      status.textContent = `VerseVIEW: ${state.error}`;
    } else if (state.pausedReason && !state.autoSwitch) {
      status.textContent = state.pausedReason;
    } else if (!state.current) {
      status.textContent = `Listening for the ${state.songs.length} scheduled song(s)…`;
    } else {
      const c = state.current;
      const curSong = (state.songs || []).find((s) => (c.itemId && s.itemId === c.itemId) || (!c.itemId && s.songId === c.songId));
      const kind = (curSong && Array.isArray(curSong.slides) && curSong.slides[c.slide] ? partLabel(curSong.slides[c.slide], curSong.slides) : (c.isChorus ? 'Chorus' : `Verse ${c.group}`)).toLowerCase();
      status.textContent = `${c.title || 'Song'} — slide ${c.slide + 1}${c.slideCount ? `/${c.slideCount}` : ''} (${kind})${state.autoSwitch ? '' : ' — suggestion only'}`;
    }
    renderPanel();
  }

  async function loadEvents() {
    const sel = el('worshipEvent');
    try {
      const res = await apiPost('/api/worship/events', getConn());
      const data = await res.json();
      if (!data.ok) throw new Error(data.error || 'failed');
      const keep = sel.value;
      sel.innerHTML = '';
      for (const e of data.events) {
        const o = document.createElement('option');
        o.value = e.id;
        o.textContent = `${e.name} (${e.itemCount})`;
        sel.appendChild(o);
      }
      if (keep) sel.value = keep;
    } catch (err) {
      el('worshipStatus').textContent = `Could not read events from VerseVIEW: ${err.message}`;
    }
  }

  async function toggle() {
    if (state.active) {
      const res = await apiPost('/api/worship/stop');
      state = { ...state, ...(await res.json()).worship };
      return render();
    }
    el('worshipStatus').textContent = 'Starting…';
    const res = await apiPost('/api/worship/start', { ...getConn(), eventId: el('worshipEvent').value, autoSwitch: el('worshipAuto').checked });
    const data = await res.json();
    if (!data.ok) {
      el('worshipStatus').textContent = data.error || 'Could not start Worship mode.';
      return;
    }
    state = { ...state, ...data.worship };
    render();
  }

  window.worshipUi = {
    onMessage(msg) {
      if (msg.type === 'worship') state = { ...state, ...msg.worship };
      else if (msg.type === 'song') state = { ...state, current: { ...(state.current || {}), ...msg } };
      else if (msg.type === 'level') {
        if (msg.audioHealth && typeof msg.audioHealth.clipsPerMin === 'number') {
          const prevWarn = micClipsPerMin > 5;
          micClipsPerMin = msg.audioHealth.clipsPerMin;
          if (state.active && (micClipsPerMin > 5) !== prevWarn) renderPanel();
        }
        return;
      } else if (msg.type === 'status') {
        if (typeof msg.vocalInstalled === 'boolean') vocalInstalled = msg.vocalInstalled;
        if (msg.modelInstall && msg.modelInstall.kind === 'vocal') {
          vocalInstallState = msg.modelInstall;
          if (msg.modelInstall.state === 'done') vocalInstalled = true;
        }
        if (msg.audioHealth && typeof msg.audioHealth.clipsPerMin === 'number') micClipsPerMin = msg.audioHealth.clipsPerMin;
        return render();
      } else return;
      render();
    },
  };

  function setEnabled(on) {
    el('worshipBar').style.display = on ? '' : 'none';
    el('worshipEnableToggle').checked = on;
    if (on) {
      loadEvents();
      fetch('/api/worship').then((r) => r.json()).then((d) => {
        if (d.ok) {
          if (typeof d.vocalInstalled === 'boolean') vocalInstalled = d.vocalInstalled;
          state = { ...state, ...d.worship };
          render();
        }
      }).catch(() => {});
    }
  }

  async function applyEnabled(on) {
    try { localStorage.setItem('vv_worship', on ? '1' : '0'); } catch {}
    await apiPost('/api/settings', { worshipEnabled: on });
    setEnabled(on);
  }

  document.addEventListener('DOMContentLoaded', () => {
    const rightPanel = document.querySelector('.right-panel');
    if (rightPanel && !el('worshipPanel')) {
      const wp = makeNode('div', 'worship-panel');
      wp.id = 'worshipPanel';
      wp.style.display = 'none';
      rightPanel.appendChild(wp);
    }
    el('worshipEnableToggle').addEventListener('change', (e) => applyEnabled(e.target.checked));
    el('worshipBtn').addEventListener('click', toggle);
    const vocalBtn = el('worshipVocalBtn');
    if (vocalBtn) {
      vocalBtn.addEventListener('click', async () => {
        vocalBtn.disabled = true;
        const res = await apiPost('/api/models/install', { kind: 'vocal' });
        const data = await res.json().catch(() => ({}));
        if (!data.ok) {
          vocalInstallState = { state: 'error', message: data.error || 'Stop listening first.' };
        } else if (data.modelInstall) {
          vocalInstallState = data.modelInstall;
        }
        render();
      });
    }
    el('worshipEvent').addEventListener('focus', loadEvents);
    el('worshipAuto').addEventListener('change', async (e) => {
      state.autoSwitch = e.target.checked;
      if (state.active) await apiPost('/api/worship/auto', { autoSwitch: e.target.checked });
      render();
    });
    const langSel = el('languageSelect');
    if (langSel) langSel.addEventListener('change', renderPanel);
    render();
    // The session token arrives with the config request; wait for it before syncing the saved choice.
    const sync = async () => {
      if (typeof sessionToken === 'undefined' || !sessionToken) return setTimeout(sync, 300);
      let saved = false;
      try { saved = localStorage.getItem('vv_worship') === '1'; } catch {}
      const d = await fetch('/api/worship').then((r) => r.json()).catch(() => ({}));
      if (saved || d.enabled) await applyEnabled(true);
    };
    sync();
  });
})();
