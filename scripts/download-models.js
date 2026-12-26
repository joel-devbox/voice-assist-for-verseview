'use strict';

/**
 * First-run & offline model installer (pure Node.js â€” no PowerShell ExecutionPolicy needed).
 * Supports:
 *   - Automatic download from k2-fsa/sherpa-onnx GitHub Releases with strict SHA-256 verification
 *   - Offline USB / local model pack via --models-dir <path> or <appDir>/models-pack/
 */
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { sha256File, downloadVerified } = require('../lib/modelDownload');

const LOCAL_DATA_DIR = require('../lib/appPaths').dataDir();
const MODELS_TARGET = path.join(LOCAL_DATA_DIR, 'models');
const DEFAULT_PACK_DIR = path.join(__dirname, '..', 'models-pack');

const EN_MIRROR_BASE = 'https://github.com/joel-devbox/voice-assist-for-verseview/releases/download/models-en-1';

const MODELS = [
  {
    name: 'sherpa-onnx-streaming-zipformer-en-2023-06-26',
    urls: [
      `${EN_MIRROR_BASE}/sherpa-onnx-streaming-zipformer-en-2023-06-26.tar.bz2`,
      'https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/sherpa-onnx-streaming-zipformer-en-2023-06-26.tar.bz2',
    ],
    url: 'https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/sherpa-onnx-streaming-zipformer-en-2023-06-26.tar.bz2',
    sha256: '639e25b578e9e997131402199419c13a941f8e4e198e2da1ce57dbf5cf401282',
    bytes: 310414022,
  },
  {
    name: 'sherpa-onnx-nemo-parakeet-tdt-0.6b-v2-int8',
    urls: [
      `${EN_MIRROR_BASE}/sherpa-onnx-nemo-parakeet-tdt-0.6b-v2-int8.tar.bz2`,
      'https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/sherpa-onnx-nemo-parakeet-tdt-0.6b-v2-int8.tar.bz2',
    ],
    url: 'https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/sherpa-onnx-nemo-parakeet-tdt-0.6b-v2-int8.tar.bz2',
    sha256: '32138e576b4f074155bb3c51f3a7c242c741948b5fce2c6e670cfbf43ccd4775',
    bytes: 482423982,
  },
];

function copyDirRecursive(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, entry.name);
    const d = path.join(dst, entry.name);
    if (entry.isDirectory()) copyDirRecursive(s, d);
    else fs.copyFileSync(s, d);
  }
}

function extractTarBz2(archive, destDir) {
  return new Promise((resolve, reject) => {
    const child = spawn('tar.exe', ['-xjf', archive, '-C', destDir], { windowsHide: true, stdio: 'ignore' });
    child.on('error', reject);
    child.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`tar extraction failed (exit ${code})`))));
  });
}

/** `onProgress({ file, index, count, done, total, phase })` is optional (used by the in-app installer). */
async function ensureModels({ modelsDir = null, onProgress = null } = {}) {
  fs.mkdirSync(MODELS_TARGET, { recursive: true });
  const offlineDir = modelsDir || (fs.existsSync(DEFAULT_PACK_DIR) ? DEFAULT_PACK_DIR : null);

  for (const [index, m] of MODELS.entries()) {
    const report = (done, total, phase = 'download') => onProgress && onProgress({ file: m.name, index, count: MODELS.length, done, total: total || m.bytes, phase });
    const destDir = path.join(MODELS_TARGET, m.name);
    if (fs.existsSync(path.join(destDir, 'tokens.txt'))) {
      console.log(`[OK] Model already installed: ${m.name}`);
      report(1, 1);
      continue;
    }

    // 1. Offline folder / USB copy
    if (offlineDir && fs.existsSync(path.join(offlineDir, m.name, 'tokens.txt'))) {
      console.log(`[Copy] Installing ${m.name} from ${offlineDir} ...`);
      copyDirRecursive(path.join(offlineDir, m.name), destDir);
      console.log(`[OK] Installed ${m.name} from offline pack.`);
      report(1, 1);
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
      await extractTarBz2(offlineArchive, MODELS_TARGET);
      console.log(`[OK] Verified & extracted ${m.name}`);
      report(1, 1);
      continue;
    }

    // 3. Download via the built-in curl.exe + strict SHA-256 check (mirror first, upstream fallback)
    console.log(`[Download] Fetching ${m.name} (one-time)...`);
    await downloadVerified(m.urls || [m.url], archivePath, { sha256: m.sha256, bytes: m.bytes, onProgress: (d, t) => report(d, t), log: console.log });
    console.log(`[OK] SHA-256 verified. Extracting ${m.name}...`);
    report(m.bytes, m.bytes, 'extract');
    try {
      await extractTarBz2(archivePath, MODELS_TARGET);
    } finally {
      try { fs.unlinkSync(archivePath); } catch { /* ignore */ }
    }
    if (!fs.existsSync(path.join(destDir, 'tokens.txt'))) throw new Error(`Extraction of ${m.name} did not produce tokens.txt`);
    console.log(`[OK] Installed ${m.name}`);
  }
}

if (require.main === module) {
  const idx = process.argv.indexOf('--models-dir');
  const modelsDir = idx >= 0 && process.argv[idx + 1] ? process.argv[idx + 1] : null;
  let lastPrint = 0;
  const onProgress = ({ file, index, count, done, total, phase }) => {
    const now = Date.now();
    if (phase === 'extract') {
      process.stdout.write(`\r  [${index + 1}/${count}] Extracting ${file}...                              \n`);
      lastPrint = now;
      return;
    }
    if (done < total && now - lastPrint < 1000) return;
    lastPrint = now;
    const pct = total > 0 ? Math.min(100, Math.round((done / total) * 100)) : 0;
    const mbDone = (done / 1e6).toFixed(1);
    const mbTot = (total / 1e6).toFixed(1);
    process.stdout.write(`\r  [${index + 1}/${count}] ${pct}% (${mbDone} / ${mbTot} MB) — ${file}   `);
    if (done >= total) process.stdout.write('\n');
  };
  ensureModels({ modelsDir, onProgress }).catch((err) => {
    console.error(`\n[ERROR] ${err.message}`);
    process.exit(1);
  });
}

module.exports = { MODELS, ensureModels, sha256File };
