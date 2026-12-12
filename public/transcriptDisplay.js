(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.TranscriptDisplay = factory();
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // Display-only filler removal (decoder ALWAYS receives raw text with fillers intact)
  const FILLER_RE = /\b(?:um+|uh+|erm+|hmm+|ah+|er)\b[,.!?]*/gi;

  // Short fragments that should be MERGED into an adjacent thought block (never dropped!)
  const ORPHAN_STOP_WORDS = new Set([
    'a', 'an', 'the', 'and', 'but', 'or', 'so', 'in', 'on', 'at', 'to', 'of', 'for', 'it', 'is',
    'um', 'uh', 'er', 'erm', 'hmm', 'ah',
    'net', 'j', 've', 'yeah', 'yes', 'no', 'ok', 'okay', 'well', 'now', 'then', 'that', 'this',
    'time', 'am', 'i', 'we', 'you', 'he', 'she', 'they', 'if',
  ]);

  function stripDisplayFillers(text) {
    if (!text) return '';
    let s = String(text)
      .replace(/\s*\.\.\.\s*$/, '')
      .replace(FILLER_RE, ' ')
      .replace(/\s+([,.;!?])/g, '$1')
      .replace(/^[,;:\s]+/, '')
      .replace(/\s{2,}/g, ' ')
      .trim();
    if (s.length > 0 && /^[a-z]/.test(s)) {
      s = s[0].toUpperCase() + s.slice(1);
    }
    return s;
  }

  function isOrphanFragment(cleanText) {
    if (!cleanText) return true;
    const words = cleanText
      .toLowerCase()
      .replace(/[^a-z0-9'\s]/g, ' ')
      .split(/\s+/)
      .filter(Boolean);
    if (words.length === 0) return true;
    if (words.some((w) => /\d/.test(w))) return false;
    if (words.length >= 3) return false;
    return words.every((w) => ORPHAN_STOP_WORDS.has(w) || w.length <= 1);
  }

  function formatTimestamp(tsMs) {
    const d = new Date(tsMs || Date.now());
    return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  }

  class TranscriptDisplayModel {
    constructor({ joinGapSec = 6.0, maxBlockChars = 260, maxBlocks = 120 } = {}) {
      this.joinGapSec = joinGapSec;
      this.maxBlockChars = maxBlockChars;
      this.maxBlocks = maxBlocks;
      this.blocks = []; // newest at index 0 for display
      this._pendingLeadFragments = []; // short non-filler fragments waiting to merge into next block
      this._nextId = 1;
    }

    clear() {
      this.blocks = [];
      this._pendingLeadFragments = [];
    }

    _activeBlock() {
      return this.blocks.length > 0 ? this.blocks[0] : null;
    }

    _canJoin(block, tAudio) {
      if (!block) return false;
      const dt = Math.abs((tAudio ?? block.tEnd) - block.tEnd);
      if (dt > this.joinGapSec) return false;
      const curText = block.finalTexts.join(' ');
      if (curText.length >= this.maxBlockChars) return false;
      if (curText.length >= 130 && /[.!?]$/.test(curText)) return false;
      return true;
    }

    onPartial({ text, tAudio = 0, tsMs = Date.now() }) {
      const clean = stripDisplayFillers(text);
      if (!clean || isOrphanFragment(clean)) return this.blocks;

      let active = this._activeBlock();
      if (!active || !this._canJoin(active, tAudio)) {
        if (active && active.finalTexts.length === 0) {
          active.pendingPartial = clean;
          active.tEnd = tAudio ?? active.tEnd;
          return this.blocks;
        }
        for (const b of this.blocks) b.pendingPartial = null;
        active = {
          id: this._nextId++,
          tsLabel: formatTimestamp(tsMs),
          tStart: tAudio ?? 0,
          tEnd: tAudio ?? 0,
          finalTexts: [],
          rawTexts: [],
          pendingPartial: clean,
          refs: [],
          traces: [],
        };
        this.blocks.unshift(active);
        if (this.blocks.length > this.maxBlocks) this.blocks.pop();
        return this.blocks;
      }

      active.pendingPartial = clean;
      return this.blocks;
    }

    onFinal({ text, tAudio = 0, audioDurSec = null, tSpeechEnd = null, trace = null, matches = [], tsMs = Date.now() }) {
      const raw = String(text || '').trim();
      const clean = stripDisplayFillers(raw);
      const segEnd = (tSpeechEnd != null && Number.isFinite(tSpeechEnd)) ? tSpeechEnd : (tAudio ?? 0);
      const segStart = (audioDurSec != null && Number.isFinite(audioDurSec) && audioDurSec > 0)
        ? Math.max(0, segEnd - audioDurSec)
        : (tAudio ?? 0);
      let active = this._activeBlock();

      // Clear Pass-1 pending grey text across all blocks on every Pass-2 final
      for (const b of this.blocks) b.pendingPartial = null;

      const hasMatches = Array.isArray(matches) && matches.length > 0;
      const hasTrace = Boolean(trace && Array.isArray(trace.topRejected) && trace.topRejected.length > 0);

      // Pure filler only (e.g. "Um") -> hidden in display (raw kept only if appended to an open block)
      if (!clean) {
        if (raw && active && active.finalTexts.length > 0 && this._canJoin(active, segStart)) {
          active.rawTexts.push(raw);
        }
        if (active && active.finalTexts.length === 0) {
          this.blocks.shift();
        }
        return this.blocks;
      }

      // Short non-filler fragment (e.g. "The", "But", "A net"): NEVER drop!
      // Merge into the active block if within joinGapSec, otherwise buffer to merge into the NEXT block.
      if (isOrphanFragment(clean) && !hasMatches) {
        if (active && active.finalTexts.length > 0 && this._canJoin(active, segStart)) {
          active.finalTexts.push(clean);
          active.rawTexts.push(raw);
          active.tEnd = Math.max(active.tEnd, segEnd);
        } else {
          if (active && active.finalTexts.length === 0) {
            this.blocks.shift();
          }
          this._pendingLeadFragments.push({ text: clean, raw, tAudio: segStart, tsMs });
        }
        return this.blocks;
      }

      // Non-orphan utterance: prepend any buffered lead fragments so zero words are ever lost
      const leadTexts = this._pendingLeadFragments.map((f) => f.text);
      const leadRaws = this._pendingLeadFragments.map((f) => f.raw);
      const leadStart = this._pendingLeadFragments.length > 0 ? this._pendingLeadFragments[0].tAudio : null;
      this._pendingLeadFragments = [];

      if (active && (active.finalTexts.length === 0 || this._canJoin(active, segStart))) {
        const wasEmpty = active.finalTexts.length === 0;
        for (const lt of leadTexts) active.finalTexts.push(lt);
        for (const lr of leadRaws) active.rawTexts.push(lr);
        if (wasEmpty) {
          active.tStart = leadStart != null ? Math.min(leadStart, segStart) : segStart;
        } else if (leadStart != null && active.finalTexts.length === leadTexts.length) {
          active.tStart = Math.min(active.tStart, leadStart);
        }
        const lastSeg = active.finalTexts[active.finalTexts.length - 1];
        if (lastSeg !== clean) {
          active.finalTexts.push(clean);
          active.rawTexts.push(raw);
        }
        active.tEnd = Math.max(active.tEnd, segEnd);
      } else {
        active = {
          id: this._nextId++,
          tsLabel: formatTimestamp(tsMs),
          tStart: leadStart != null ? Math.min(leadStart, segStart) : segStart,
          tEnd: segEnd,
          finalTexts: [...leadTexts, clean],
          rawTexts: [...leadRaws, raw],
          pendingPartial: null,
          refs: [],
          traces: [],
        };
        this.blocks.unshift(active);
        if (this.blocks.length > this.maxBlocks) this.blocks.pop();
      }

      if (hasTrace) {
        for (const r of trace.topRejected) {
          if (!active.traces.some((x) => x.ref === r.ref && x.rejectedBy === r.rejectedBy)) {
            active.traces.push(r);
          }
        }
      }
      if (hasMatches) {
        this._attachRefs(active, matches);
      }
      return this.blocks;
    }

    /**
     * Flush any trailing buffered short fragments at end-of-stream so no words are lost.
     */
    flushPendingFragments() {
      if (this._pendingLeadFragments.length === 0) return this.blocks;
      const active = this._activeBlock();
      if (active) {
        for (const f of this._pendingLeadFragments) {
          active.finalTexts.push(f.text);
          active.rawTexts.push(f.raw);
          active.tEnd = Math.max(active.tEnd, f.tAudio);
        }
      } else {
        const first = this._pendingLeadFragments[0];
        const last = this._pendingLeadFragments[this._pendingLeadFragments.length - 1];
        this.blocks.unshift({
          id: this._nextId++,
          tsLabel: formatTimestamp(first.tsMs),
          tStart: first.tAudio,
          tEnd: last.tAudio,
          finalTexts: this._pendingLeadFragments.map((f) => f.text),
          rawTexts: this._pendingLeadFragments.map((f) => f.raw),
          pendingPartial: null,
          refs: [],
          traces: [],
        });
      }
      this._pendingLeadFragments = [];
      return this.blocks;
    }

    onVerses({ matches = [] }) {
      const active = this._activeBlock();
      if (!active || !Array.isArray(matches) || matches.length === 0) return this.blocks;
      const confirmed = matches.filter((m) => m.eventType !== 'candidate');
      if (confirmed.length > 0) {
        this._attachRefs(active, confirmed);
      }
      return this.blocks;
    }

    _attachRefs(block, matches) {
      for (const m of matches) {
        if (!m || !m.reference || m.eventType === 'candidate') continue;
        if (!block.refs.some((r) => r.reference === m.reference)) {
          block.refs.push({
            reference: m.reference,
            bookNum: m.bookNum,
            chNum: m.chNum,
            verseNum: m.verseNum,
            verseEnd: m.verseEnd || null,
            eventType: 'confirmed',
          });
        }
      }
    }

    getBlocks() {
      return this.blocks;
    }
  }

  return {
    TranscriptDisplayModel,
    stripDisplayFillers,
    isOrphanFragment,
  };
});
