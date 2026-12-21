'use strict';

/**
 * Supportability helpers (v1.0 Item 4):
 *  - Operator feedback logging ("wrong_verse" / "missed_ref") to %LOCALAPPDATA%\VoiceAssistForVerseVIEW\logs\feedback.jsonl
 *  - One-click "Export Logs" zip containing diagnostics.json + recent .jsonl logs (strictly NO audio files)
 */
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { execFileSync } = require('node:child_process');
const { resolveSafeExportDir } = require('./subtitleCodec');

const LOCAL_DATA_DIR = require('./appPaths').dataDir();
const LOGS_DIR = path.join(LOCAL_DATA_DIR, 'logs');

function recordFeedback({ kind, reference = null, transcriptSnippet = '', context = null, note = '' } = {}) {
  const validKind = kind === 'wrong_verse' || kind === 'missed_ref' ? kind : 'other';
  fs.mkdirSync(LOGS_DIR, { recursive: true });
  const entry = {
    ts: new Date().toISOString(),
    type: 'operator_feedback',
    kind: validKind,
    reference: reference ? String(reference).slice(0, 120) : null,
    transcriptSnippet: String(transcriptSnippet || '').slice(0, 400),
    context: context || null,
    note: String(note || '').slice(0, 300),
  };
  const fbPath = path.join(LOGS_DIR, 'feedback.jsonl');
  fs.appendFileSync(fbPath, JSON.stringify(entry) + '\n', 'utf8');
  return { ok: true, entry, filePath: fbPath };
}

function exportLogsZip({
  appVersion = '1.0.0-rc.10',
  parser = 'v2',
  model = '',
  primaryBible = '',
  secondaryBible = null,
} = {}) {
  const exportDir = resolveSafeExportDir();
  fs.mkdirSync(exportDir, { recursive: true });
  fs.mkdirSync(LOGS_DIR, { recursive: true });

  const ts = new Date().toISOString().replace(/[:.]/g, '-');
  const stageDir = path.join(os.tmpdir(), `vv-logs-export-${ts}`);
  fs.mkdirSync(stageDir, { recursive: true });

  const zipName = `sermon-listener-logs-${ts}.zip`;
  const zipPath = path.join(exportDir, zipName);

  try {
    // 1. Diagnostics summary (no PII/secrets, no audio)
    const cpus = os.cpus() || [];
    const diag = {
      exportedAt: new Date().toISOString(),
      appVersion,
      parser,
      model,
      primaryBible,
      secondaryBible,
      nodeVersion: process.version,
      platform: `${os.platform()} ${os.release()} (${os.arch()})`,
      cpuModel: cpus[0]?.model || 'unknown',
      logicalCores: cpus.length,
      totalRamGb: Math.round((os.totalmem() / (1024 ** 3)) * 10) / 10,
      includesAudio: false,
    };
    fs.writeFileSync(path.join(stageDir, 'diagnostics.json'), JSON.stringify(diag, null, 2) + '\n', 'utf8');

    // 2. Copy up to 5 most recent .jsonl log files (strictly .jsonl only — NEVER audio)
    const includedFiles = ['diagnostics.json'];
    const logFiles = fs.readdirSync(LOGS_DIR)
      .filter((f) => f.toLowerCase().endsWith('.jsonl'))
      .map((f) => {
        const full = path.join(LOGS_DIR, f);
        return { name: f, full, mtime: fs.statSync(full).mtimeMs };
      })
      .sort((a, b) => b.mtime - a.mtime)
      .slice(0, 5);

    for (const lf of logFiles) {
      fs.copyFileSync(lf.full, path.join(stageDir, lf.name));
      includedFiles.push(lf.name);
    }

    // 3. Zip cleanly via built-in PowerShell Compress-Archive
    execFileSync('powershell.exe', [
      '-NoProfile',
      '-Command',
      `Compress-Archive -Path '${stageDir.replace(/'/g, "''")}\\*' -DestinationPath '${zipPath.replace(/'/g, "''")}' -Force`,
    ], { stdio: 'ignore', timeout: 15000 });

    return { ok: true, filePath: zipPath, fileName: zipName, includedFiles };
  } finally {
    try { fs.rmSync(stageDir, { recursive: true, force: true }); } catch {}
  }
}

module.exports = {
  recordFeedback,
  exportLogsZip,
};
