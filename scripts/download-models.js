'use strict';

/**
 * First-run & offline model installer (pure Node.js — no PowerShell ExecutionPolicy needed).
 * Supports:
 *   - Automatic download from k2-fsa/sherpa-onnx GitHub Releases with strict SHA-256 verification
 *   - Offline USB / local model pack via --models-dir <path> or <appDir>/models-pack/
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');

const LOCAL_DATA_DIR = require('../lib/appPaths').dataDir();
const MODELS_TARGET = path.join(LOCAL_DATA_DIR, 'models');
const DEFAULT_PACK_DIR = path.join(__dirname, '..', 'models-pack');

const MODELS = [
  {
    name: 'sherpa-onnx-streaming-zipformer-en-2023-06-26',
    url: 'https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/sherpa-onnx-streaming-zipformer-en-2023-06-26.tar.bz2',
    sha256: '639e25b578e9e997131402199419c13a941f8e4e198e2da1ce57dbf5cf401282',
  },
  {
    name: 'sherpa-onnx-nemo-parakeet-tdt-0.6b-v2-int8',
    url: 'https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/sherpa-onnx-nemo-parakeet-tdt-0.6b-v2-int8.tar.bz2',
    sha256: '6fc4426b54aa549a0019b8a75b8dea59164e71790a37ac56a045ad57f915f714',
  },
];

function sha256File(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const rs = fs.createReadStream(filePath);
    rs.on('data', (chunk) => hash.update(chunk));
    rs.on('end', () => resolve(hash.digest('hex').toLowerCase()));
    rs.on('error', reject);
  });
}

function copyDirRecursive(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, entry.name);
    const d = path.join(dst, entry.name);
    if (entry.isDirectory()) copyDirRecursive(s, d);
    else fs.copyFileSync(s, d);
  }
}

async function ensureModels({ modelsDir = null } = {}) {
  fs.mkdirSync(MODELS_TARGET, { recursive: true });
  const offlineDir = modelsDir || (fs.existsSync(DEFAULT_PACK_DIR) ? DEFAULT_PACK_DIR : null);

  for (const m of MODELS) {
    const destDir = path.join(MODELS_TARGET, m.name);
    if (fs.existsSync(path.join(destDir, 'tokens.txt'))) {
      console.log(`[OK] Model already installed: ${m.name}`);
      continue;
    }

    // 1. Offline folder / USB copy
    if (offlineDir && fs.existsSync(path.join(offlineDir, m.name, 'tokens.txt'))) {
      console.log(`[Copy] Installing ${m.name} from ${offlineDir} ...`);
      copyDirRecursive(path.join(offlineDir, m.name), destDir);
      console.log(`[OK] Installed ${m.name} from offline pack.`);
      continue;
    }

    // 2. Offline .tar.bz2 archive with SHA-256 verification
    const offlineArchive = offlineDir ? path.join(offlineDir, `${m.name}.tar.bz2`) : null;
    const archivePath = path.join(MODELS_TARGET, `${m.name}.tar.bz2`);

    if (offlineArchive && fs.existsSync(offlineArchive)) {
      console.log(`[Verify] Checking SHA-256 of offline archive ${offlineArchive} ...`);
      const actual = await sha256File(offlineArchive);
      if (actual !== m.sha256) {
        throw new Error(`SHA-256 mismatch for offline ${m.name}: expected ${m.sha256}, got ${actual}`);
      }
      execFileSync('tar.exe', ['-xjf', offlineArchive, '-C', MODELS_TARGET], { stdio: 'inherit' });
      console.log(`[OK] Verified & extracted ${m.name}`);
      continue;
    }

    // 3. Download via built-in curl.exe + strict SHA-256 check
    console.log(`[Download] Fetching ${m.name} (one-time)...`);
    execFileSync('curl.exe', ['-L', '--progress-bar', '-o', archivePath, m.url], { stdio: 'inherit' });
    console.log(`[Verify] Checking SHA-256 of ${m.name} ...`);
    const actual = await sha256File(archivePath);
    if (actual !== m.sha256) {
      try { fs.unlinkSync(archivePath); } catch {}
      throw new Error(`SHA-256 mismatch for ${m.name}! Expected ${m.sha256}, got ${actual}. Refusing to extract.`);
    }
    console.log(`[OK] SHA-256 verified (${actual.slice(0, 12)}...). Extracting...`);
    execFileSync('tar.exe', ['-xjf', archivePath, '-C', MODELS_TARGET], { stdio: 'inherit' });
    try { fs.unlinkSync(archivePath); } catch {}
    console.log(`[OK] Installed ${m.name}`);
  }
}

if (require.main === module) {
  const idx = process.argv.indexOf('--models-dir');
  const modelsDir = idx >= 0 && process.argv[idx + 1] ? process.argv[idx + 1] : null;
  ensureModels({ modelsDir }).catch((err) => {
    console.error(`[ERROR] ${err.message}`);
    process.exit(1);
  });
}

module.exports = { MODELS, ensureModels, sha256File };
