'use strict';

/**
 * Optional Vocal Isolation model installer for Worship mode (Voice Assist for VerseVIEW).
 *
 * Downloads UVR_MDXNET_1_9703.onnx (~29.7 MB) from the official k2-fsa/sherpa-onnx
 * source-separation-models release with strict SHA-256 verification. Lazy-loaded only
 * when Worship mode is active; zero CPU/RAM impact during sermons.
 *
 * Paired with closed-set PMI-Viterbi CTC scoring over IndicConformer-ml (existing model,
 * zero extra ASR download), UVR_MDXNET_1_9703 lifts heavy-band live church singing (#2523,
 * #2798) from 0/17 open-vocab recognition to tracking all 3/3 Dec 20 songs at ~0.23x RTF.
 *
 * Usage:
 *   node scripts/download-vocal-model.js
 *   node scripts/download-vocal-model.js --models-dir "E:\\Models"
 */

const fs = require('node:fs');
const path = require('node:path');
const { sha256File, downloadVerified } = require('../lib/modelDownload');

const LOCAL_DATA_DIR = require('../lib/appPaths').dataDir();
const MODELS_TARGET = path.join(LOCAL_DATA_DIR, 'models');
const DEFAULT_PACK_DIR = path.join(__dirname, '..', 'models-pack');

const VOCAL_URL = 'https://github.com/k2-fsa/sherpa-onnx/releases/download/source-separation-models/UVR_MDXNET_1_9703.onnx';
const VOCAL_ENTRY = {
  name: 'uvr-mdxnet-1-9703',
  files: [
    {
      file: 'UVR_MDXNET_1_9703.onnx',
      urls: [VOCAL_URL],
      url: VOCAL_URL,
      sha256: '1edd6f6891afd845cdc5b325d008075007ccffa6965861ae88411396d60fcc03',
      bytes: 29704740,
    },
  ],
};

function isVocalModelInstalled(modelsTarget = MODELS_TARGET) {
  const dir = path.join(modelsTarget, VOCAL_ENTRY.name);
  return VOCAL_ENTRY.files.every((f) => fs.existsSync(path.join(dir, f.file)));
}

async function ensureVocalModel({ modelsDir = null, onProgress = null, entry = VOCAL_ENTRY } = {}) {
  const destDir = path.join(MODELS_TARGET, entry.name);
  fs.mkdirSync(destDir, { recursive: true });
  const offlineDir = modelsDir || (fs.existsSync(DEFAULT_PACK_DIR) ? DEFAULT_PACK_DIR : null);
  const totalAll = entry.files.reduce((a, f) => a + f.bytes, 0);
  let completedBytes = 0;

  for (const [index, f] of entry.files.entries()) {
    const dest = path.join(destDir, f.file);
    const report = (done, total) => onProgress && onProgress({
      file: f.file,
      index,
      count: entry.files.length,
      done: completedBytes + Math.min(done, total || f.bytes),
      total: totalAll,
    });

    if (fs.existsSync(dest)) {
      const actual = await sha256File(dest);
      if (actual === f.sha256) {
        console.log(`[OK] Vocal isolation model already installed: ${f.file}`);
        completedBytes += f.bytes;
        report(0, totalAll);
        continue;
      }
      console.log(`[Warn] Existing ${f.file} failed SHA-256; re-downloading.`);
      try { fs.unlinkSync(dest); } catch { /* ignore */ }
    }

    const offlineCandidates = offlineDir
      ? [path.join(offlineDir, entry.name, f.file), path.join(offlineDir, f.file)]
      : [];
    const offlinePath = offlineCandidates.find((p) => fs.existsSync(p));
    if (offlinePath) {
      console.log(`[Copy] Verifying offline ${offlinePath} ...`);
      const actual = await sha256File(offlinePath);
      if (actual !== f.sha256) {
        throw new Error(`SHA-256 mismatch for offline ${f.file}: expected ${f.sha256}, got ${actual}`);
      }
      fs.copyFileSync(offlinePath, dest);
      console.log(`[OK] Installed ${f.file} from offline pack.`);
      completedBytes += f.bytes;
      report(0, totalAll);
      continue;
    }

    console.log(`[Download] Fetching ${f.file} (~${Math.round(f.bytes / 1e6)} MB)...`);
    const actual = await downloadVerified(f.urls, dest, { sha256: f.sha256, bytes: f.bytes, onProgress: report, log: console.log });
    console.log(`[OK] SHA-256 verified (${actual.slice(0, 12)}...). Installed ${f.file}`);
    completedBytes += f.bytes;
    report(0, totalAll);
  }

  return destDir;
}

if (require.main === module) {
  const idx = process.argv.indexOf('--models-dir');
  const modelsDir = idx >= 0 && process.argv[idx + 1] ? process.argv[idx + 1] : null;
  let lastPrint = 0;
  const onProgress = ({ file, index, count, done, total }) => {
    const now = Date.now();
    if (done < total && now - lastPrint < 1000) return;
    lastPrint = now;
    const pct = total > 0 ? Math.min(100, Math.round((done / total) * 100)) : 0;
    const mbDone = (done / 1e6).toFixed(1);
    const mbTot = (total / 1e6).toFixed(1);
    process.stdout.write(`\r  [${index + 1}/${count}] ${pct}% (${mbDone} / ${mbTot} MB) — ${file}   `);
    if (done >= total) process.stdout.write('\n');
  };
  ensureVocalModel({ modelsDir, onProgress }).catch((err) => {
    console.error(`\n[ERROR] ${err.message}`);
    process.exit(1);
  });
}

module.exports = { VOCAL_ENTRY, ensureVocalModel, isVocalModelInstalled };
