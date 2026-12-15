'use strict';

// Worship mode UI: pick the VerseVIEW event with the scheduled songs, then show which slide the singers are on.
(function () {
  const el = (id) => document.getElementById(id);
  let state = { active: false, autoSwitch: false, songs: [], current: null };

  function render() {
    const status = el('worshipStatus');
    const btn = el('worshipBtn');
    el('worshipEvent').style.display = state.active ? 'none' : '';
    btn.textContent = state.active ? 'Stop Worship mode' : 'Start Worship mode';
    btn.classList.toggle('active', state.active);
    el('worshipAuto').checked = Boolean(state.autoSwitch);
    if (!state.active) {
      status.textContent = 'Off — Bible reference detection is active.';
      return;
    }
    if (state.error) {
      status.textContent = `VerseVIEW: ${state.error}`;
      return;
    }
    const c = state.current;
    if (!c) {
      status.textContent = `Listening for the ${state.songs.length} scheduled song(s)…`;
      return;
    }
    const kind = c.isChorus ? 'chorus' : `verse ${c.group}`;
    status.textContent = `${c.title || 'Song'} — slide ${c.slide + 1}${c.slideCount ? `/${c.slideCount}` : ''} (${kind})${state.autoSwitch ? '' : ' — suggestion only'}`;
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
      else if (msg.type === 'song') state = { ...state, current: { ...msg } };
      render();
    },
  };

  function setEnabled(on) {
    el('worshipBar').style.display = on ? '' : 'none';
    el('worshipEnableToggle').checked = on;
    if (on) {
      loadEvents();
      fetch('/api/worship').then((r) => r.json()).then((d) => { if (d.ok) { state = { ...state, ...d.worship }; render(); } }).catch(() => {});
    }
  }

  async function applyEnabled(on) {
    try { localStorage.setItem('vv_worship', on ? '1' : '0'); } catch {}
    await apiPost('/api/settings', { worshipEnabled: on });
    setEnabled(on);
  }

  document.addEventListener('DOMContentLoaded', () => {
    el('worshipEnableToggle').addEventListener('change', (e) => applyEnabled(e.target.checked));
    el('worshipBtn').addEventListener('click', toggle);
    el('worshipEvent').addEventListener('focus', loadEvents);
    el('worshipAuto').addEventListener('change', async (e) => {
      state.autoSwitch = e.target.checked;
      if (state.active) await apiPost('/api/worship/auto', { autoSwitch: e.target.checked });
      render();
    });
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
