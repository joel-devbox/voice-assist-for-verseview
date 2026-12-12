'use strict';

/**
 * Test 3: WebVTT / SRT Subtitle Export, Parser, and Strict Validators.
 *  - Builds cues from TranscriptDisplayModel joined thought blocks
 *  - Uses full non-filler text by default; includeFillers is opt-in (false by default)
 *  - Marks FINAL-only detected references inline (e.g. "[Psalm 119:27-37]"), never provisional
 *  - Parses WebVTT back into timestamped replay events (stripping [Ref] markers cleanly)
 */

const fs = require('node:fs');
const path = require('node:path');

const REF_MARKER_RE = /\s*\[([1-3]?\s*[A-Za-z][A-Za-z\s]*?\s+\d+:\d+(?:-\d+)?)\]/g;

function pad2(n) {
  return String(Math.floor(n)).padStart(2, '0');
}

function pad3(n) {
  return String(Math.floor(n)).padStart(3, '0');
}

function formatTimestamp(sec, sep = '.') {
  const s = Math.max(0, Number(sec) || 0);
  const totalMs = Math.round(s * 1000);
  const ms = totalMs % 1000;
  const totalSec = Math.floor(totalMs / 1000);
  const secs = totalSec % 60;
  const totalMin = Math.floor(totalSec / 60);
  const mins = totalMin % 60;
  const hrs = Math.floor(totalMin / 60);
  return `${pad2(hrs)}:${pad2(mins)}:${pad2(secs)}${sep}${pad3(ms)}`;
}

function parseTimestamp(str) {
  const m = /^(\d{2}):(\d{2}):(\d{2})[.,](\d{3})$/.exec(String(str || '').trim());
  if (!m) return null;
  return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) + Number(m[4]) / 1000;
}

/**
 * Convert TranscriptDisplayModel blocks (newest-first or chronological) into ordered cues.
 */
function blocksToCues(blocks, { includeFillers = false } = {}) {
  const ordered = [...(blocks || [])].sort((a, b) => (a.tStart ?? 0) - (b.tStart ?? 0));
  const cues = [];
  let prevEnd = 0;

  for (const b of ordered) {
    const segs = includeFillers && Array.isArray(b.rawTexts) && b.rawTexts.length > 0
      ? b.rawTexts
      : (b.finalTexts || []);
    const text = segs.join(' ').replace(/\s{2,}/g, ' ').trim();
    if (!text) continue;

    // Final-only reference markers (never provisional/candidate)
    const finalRefs = (b.refs || [])
      .filter((r) => r && r.reference && r.eventType !== 'candidate')
      .map((r) => r.reference);

    let tStart = Math.max(0, Number(b.tStart ?? 0));
    if (tStart < prevEnd) {
      const prevCue = cues[cues.length - 1];
      if (prevCue && tStart > prevCue.tStart + 0.1) {
        prevCue.tEnd = Math.round(tStart * 1000) / 1000;
      } else {
        tStart = prevEnd;
      }
    }
    let tEnd = Math.max(tStart + 0.5, Number(b.tEnd ?? tStart) + 0.25);
    // Keep tStart/tEnd within +/- 0.3s of source audio timestamps while guaranteeing tEnd > tStart
    if (b.tEnd != null && b.tEnd > b.tStart) {
      tEnd = Math.max(tStart + 0.25, Number(b.tEnd) + 0.15);
    }
    prevEnd = tEnd;

    const markerSuffix = finalRefs.length > 0 ? ' ' + finalRefs.map((r) => `[${r}]`).join(' ') : '';
    cues.push({
      tStart: Math.round(tStart * 1000) / 1000,
      tEnd: Math.round(tEnd * 1000) / 1000,
      text,
      refs: finalRefs,
      displayLine: `${text}${markerSuffix}`.trim(),
    });
  }
  return cues;
}

function exportWebVtt(blocks, opts = {}) {
  const cues = blocksToCues(blocks, opts);
  const lines = ['WEBVTT', ''];
  cues.forEach((c, idx) => {
    lines.push(String(idx + 1));
    lines.push(`${formatTimestamp(c.tStart, '.')} --> ${formatTimestamp(c.tEnd, '.')}`);
    lines.push(c.displayLine);
    lines.push('');
  });
  return lines.join('\n');
}

function exportSrt(blocks, opts = {}) {
  const cues = blocksToCues(blocks, opts);
  const lines = [];
  cues.forEach((c, idx) => {
    lines.push(String(idx + 1));
    lines.push(`${formatTimestamp(c.tStart, ',')} --> ${formatTimestamp(c.tEnd, ',')}`);
    lines.push(c.displayLine);
    lines.push('');
  });
  return lines.join('\n');
}

function parseWebVtt(vttText) {
  const raw = String(vttText || '').replace(/^\uFEFF/, '');
  const lines = raw.split(/\r?\n/);
  const cues = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i].trim();
    if (!line || line.startsWith('WEBVTT') || line.startsWith('NOTE')) {
      i++;
      continue;
    }
    // Optional numeric/string cue identifier before timestamp line
    let timingLine = line;
    if (!timingLine.includes('-->') && i + 1 < lines.length && lines[i + 1].includes('-->')) {
      i++;
      timingLine = lines[i].trim();
    }
    const m = /^(\d{2}:\d{2}:\d{2}\.\d{3})\s+-->\s+(\d{2}:\d{2}:\d{2}\.\d{3})/.exec(timingLine);
    if (!m) {
      i++;
      continue;
    }
    const tStart = parseTimestamp(m[1]);
    const tEnd = parseTimestamp(m[2]);
    i++;
    const textLines = [];
    while (i < lines.length && lines[i].trim() !== '') {
      textLines.push(lines[i].trim());
      i++;
    }
    const fullText = textLines.join(' ').trim();
    const markers = [];
    const cleanText = fullText
      .replace(REF_MARKER_RE, (_, ref) => {
        markers.push(ref.trim());
        return '';
      })
      .replace(/\s{2,}/g, ' ')
      .trim();

    cues.push({ tStart, tEnd, text: cleanText, rawText: fullText, markers });
  }
  return { cues };
}

function validateWebVtt(vttText) {
  const errors = [];
  const raw = String(vttText || '').replace(/^\uFEFF/, '');
  if (!/^WEBVTT(\r?\n|$)/.test(raw)) {
    errors.push('Missing WEBVTT header on line 1');
  }
  const { cues } = parseWebVtt(raw);
  if (cues.length === 0) {
    errors.push('WebVTT contains 0 cues');
  }
  let prevStart = -1;
  cues.forEach((c, idx) => {
    if (c.tStart == null || c.tEnd == null) errors.push(`Cue ${idx + 1}: invalid timestamp`);
    else if (c.tEnd <= c.tStart) errors.push(`Cue ${idx + 1}: tEnd (${c.tEnd}) <= tStart (${c.tStart})`);
    if (c.tStart < prevStart) errors.push(`Cue ${idx + 1}: non-monotonic start ${c.tStart} < ${prevStart}`);
    prevStart = c.tStart;
    if (!c.rawText) errors.push(`Cue ${idx + 1}: empty cue text`);
  });
  return { ok: errors.length === 0, cueCount: cues.length, errors };
}

function validateSrt(srtText) {
  const errors = [];
  const raw = String(srtText || '').replace(/^\uFEFF/, '').trim();
  if (!raw) return { ok: false, cueCount: 0, errors: ['Empty SRT'] };
  const blocks = raw.split(/\r?\n\r?\n+/);
  let prevStart = -1;
  blocks.forEach((blk, idx) => {
    const lines = blk.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    if (lines.length < 3) {
      errors.push(`Block ${idx + 1}: expected >= 3 lines (index, timing, text)`);
      return;
    }
    if (Number(lines[0]) !== idx + 1) {
      errors.push(`Block ${idx + 1}: expected index ${idx + 1}, got ${lines[0]}`);
    }
    const m = /^(\d{2}:\d{2}:\d{2},\d{3})\s+-->\s+(\d{2}:\d{2}:\d{2},\d{3})$/.exec(lines[1]);
    if (!m) {
      errors.push(`Block ${idx + 1}: invalid SRT timing "${lines[1]}"`);
      return;
    }
    const tStart = parseTimestamp(m[1]);
    const tEnd = parseTimestamp(m[2]);
    if (tEnd <= tStart) errors.push(`Block ${idx + 1}: tEnd <= tStart`);
    if (tStart < prevStart) errors.push(`Block ${idx + 1}: non-monotonic start`);
    prevStart = tStart;
  });
  return { ok: errors.length === 0, cueCount: blocks.length, errors };
}

/**
 * Resolve a safe export directory: defaults to %LOCALAPPDATA%\VoiceAssistForVerseVIEW\exports
 * (or user-chosen absolute directory). Rejects any path inside the repository root.
 */
function resolveSafeExportDir(requestedDir = null) {
  const defaultDir = require('./appPaths').exportsDir();
  const repoRoot = path.resolve(__dirname, '..').toLowerCase();
  const target = requestedDir ? path.resolve(String(requestedDir)) : path.resolve(defaultDir);
  if (target.toLowerCase().startsWith(repoRoot)) {
    throw new Error(`Export refused inside repository directory: ${target}`);
  }
  fs.mkdirSync(target, { recursive: true });
  return target;
}

/**
 * Split a joined WebVTT cue into utterance-sized replay events (at sentence boundaries
 * and long-cue clause boundaries) with timestamps linearly interpolated by word position,
 * so the live decoder receives live-shaped input without any decoder-side VTT hacks.
 */
function splitCueIntoUtterances(cue) {
  const text = String(cue.text || '').trim();
  if (!text) return [];
  const dur = Math.max(0.1, (cue.tEnd ?? cue.tStart) - (cue.tStart ?? 0));
  // Short single-utterance cues (<= 1.5s) are already utterance-sized; do not split mid-utterance
  if (dur <= 1.5) {
    return [{ type: 'final', text, tStart: cue.tStart ?? 0, tEnd: cue.tEnd ?? cue.tStart ?? 0 }];
  }

  // 1. Split on sentence punctuation (. ! ?)
  const rawSentences = text.split(/(?<=[.!?])\s+/).map((s) => s.trim()).filter(Boolean);

  // 2. Further split long sentences (> 12 words) before "in verse" / "verse(s)" / "chapter" transitions
  const chunks = [];
  for (const sent of rawSentences) {
    const words = sent.split(/\s+/);
    if (words.length <= 12) {
      chunks.push(sent);
      continue;
    }
    // Only split inside a sentence if a "chapter <N>" clause precedes "in verse" (joined chapter+verse fragment)
    const chInVerseM = /^(.*\bchapter\s+(?:\d+|one|two|three|four|five|six|seven|eight|nine|ten)\b[^.!?]{0,20}?)\s+(in\s+verse\b.*)$/i.exec(sent);
    if (chInVerseM) {
      chunks.push(chInVerseM[1].trim(), chInVerseM[2].trim());
    } else {
      chunks.push(sent);
    }
  }

  const totalWords = Math.max(1, chunks.reduce((acc, c) => acc + c.split(/\s+/).length, 0));
  const out = [];
  let wordsSoFar = 0;

  for (const ch of chunks) {
    const wc = ch.split(/\s+/).length;
    const tStart = (cue.tStart ?? 0) + (wordsSoFar / totalWords) * dur;
    wordsSoFar += wc;
    const tEnd = (cue.tStart ?? 0) + (wordsSoFar / totalWords) * dur;
    out.push({
      type: 'final',
      text: ch,
      tStart: Math.round(tStart * 1000) / 1000,
      tEnd: Math.round(tEnd * 1000) / 1000,
    });
  }
  return out;
}

function vttToReplayEvents(vttText) {
  const { cues } = parseWebVtt(vttText);
  const events = [];
  for (const c of cues) {
    events.push(...splitCueIntoUtterances(c));
  }
  return { cues, events };
}

const RESERVED_WIN_NAMES_RE = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i;

function isUnsafePathInput(val) {
  if (val === undefined || val === null || val === '') return false;
  const s = String(val).trim();
  if (!s) return false;
  if (s.includes('..') || s.includes('/') || s.includes('\\') || s.includes(':')) return true;
  if (RESERVED_WIN_NAMES_RE.test(s)) return true;
  return true; // /api/export does not accept ANY client-supplied path
}

/**
 * Always writes ONLY to %LOCALAPPDATA%\VoiceAssistForVerseVIEW\exports\ with a server-generated filename.
 * Never accepts a directory or filename from an HTTP request.
 */
function writeServerExportFile(format, content) {
  const ext = format === 'srt' ? 'srt' : 'vtt';
  const dir = resolveSafeExportDir(null);
  const ts = new Date().toISOString().replace(/[:.]/g, '-');
  const filePath = path.join(dir, `sermon-${ts}.${ext}`);
  fs.writeFileSync(filePath, content, 'utf8');
  return filePath;
}

module.exports = {
  formatTimestamp,
  parseTimestamp,
  blocksToCues,
  exportWebVtt,
  exportSrt,
  parseWebVtt,
  splitCueIntoUtterances,
  vttToReplayEvents,
  validateWebVtt,
  validateSrt,
  resolveSafeExportDir,
  isUnsafePathInput,
  writeServerExportFile,
};
