'use strict';
/**
 * Single source of truth for the per-user data folder:
 *   %LOCALAPPDATA%\VoiceAssistForVerseVIEW\{models,data,logs,exports,venv}
 *
 * One-time migration: builds before 1.0.0-rc.2 used the legacy folder name
 * %LOCALAPPDATA%\VerseVIEWListener. If that folder exists and the new one does not,
 * it is renamed in place (no re-download of the ~750 MB models). If the rename fails
 * (for example a file is locked), the legacy folder is used for this run and the
 * migration is retried on the next launch.
 */
const fs = require('node:fs');
const path = require('node:path');

const DATA_DIR_NAME = 'VoiceAssistForVerseVIEW';
const LEGACY_DATA_DIR_NAME = 'VerseVIEWListener'; // legacy (pre-rc.2) name, migration only

let resolved = null;

function resolveDataDir(base = process.env.LOCALAPPDATA || '') {
  const current = path.join(base, DATA_DIR_NAME);
  const legacy = path.join(base, LEGACY_DATA_DIR_NAME);
  if (!base) return current;
  if (fs.existsSync(current) || !fs.existsSync(legacy)) return current;
  // Antivirus / indexers briefly lock freshly written files on Windows, so retry transient errors.
  const transient = new Set(['EPERM', 'EBUSY', 'EACCES']);
  let lastErr = null;
  for (let attempt = 0; attempt < 10; attempt++) {
    try {
      fs.renameSync(legacy, current);
      return current;
    } catch (err) {
      lastErr = err;
      if (!transient.has(err.code)) break;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
    }
  }
  console.warn(`[appPaths] Could not migrate legacy data folder (${lastErr.code || lastErr.message}); using it for this run.`);
  return legacy;
}

function dataDir() {
  if (!resolved) resolved = resolveDataDir();
  return resolved;
}

module.exports = {
  DATA_DIR_NAME,
  LEGACY_DATA_DIR_NAME,
  resolveDataDir,
  dataDir,
  modelsDir: () => path.join(dataDir(), 'models'),
  logsDir: () => path.join(dataDir(), 'logs'),
  exportsDir: () => path.join(dataDir(), 'exports'),
  cacheDir: () => path.join(dataDir(), 'data'),
  venvDir: () => path.join(dataDir(), 'venv'),
};
