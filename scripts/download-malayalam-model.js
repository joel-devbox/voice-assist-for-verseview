'use strict';

/**
 * Malayalam model installer for Voice Assist for VerseVIEW.
 *
 * Mirrors scripts/download-models.js: strict SHA-256 verification, offline
 * USB / --models-dir copy, tokens.txt presence check. Downloads the two
 * IndicConformer-ml int8 files from Hugging Face resolve URLs.
 *
 * Usage:
 *   node scripts/download-malayalam-model.js
 *   node scripts/download-malayalam-model.js --models-dir "E:\\Models"
 *   node scripts/download-malayalam-model.js --all             (both engines; the second one is optional)
 *   node scripts/download-malayalam-model.js --sravaani        (only the optional second engine, ~658 MB)
 *
 * To merge into scripts/download-models.js instead of shipping separately,
 * add MODELS_ENTRY (exported below) to the MODELS array and extend
 * ensureModels() to handle multi-file models (files[] with per-file hashes),
 * or keep this script as the Malayalam installer invoked on first ML start.
 */

const fs = require('node:fs');
const path = require('node:path');
const { sha256File, downloadVerified } = require('../lib/modelDownload');

const LOCAL_DATA_DIR = require('../lib/appPaths').dataDir();
const MODELS_TARGET = path.join(LOCAL_DATA_DIR, 'models');
const DEFAULT_PACK_DIR = path.join(__dirname, '..', 'models-pack');

const MIRROR_BASE = 'https://github.com/joel-devbox/voice-assist-for-verseview/releases/download/models-ml-1';
const HF_COMMIT = '0ea74b1557da742520c68f0c9777bb4d0147c766';
const HF_BASE = `https://huggingface.co/akm9191/sherpa-onnx-indicconformer-ml-int8/resolve/${HF_COMMIT}`;

const MODELS_ENTRY = {
  name: 'sherpa-onnx-indicconformer-ml-int8',
  files: [
    {
      file: 'model.int8.onnx',
      urls: [`${MIRROR_BASE}/model.int8.onnx`, `${HF_BASE}/model.int8.onnx`],
      url: `${HF_BASE}/model.int8.onnx`,
      sha256: '390b8f9e7092324d9da586829114db62f792e917d59e86e57771f058ff0d6733',
      bytes: 137677591,
    },
    {
      file: 'tokens.txt',
      urls: [`${MIRROR_BASE}/tokens.txt`, `${HF_BASE}/tokens.txt`],
      url: `${HF_BASE}/tokens.txt`,
      sha256: '6b025c3055708763a952d21b73556ed02c9abd88cc706ff42e3cb94a984bdb88',
      bytes: 2823,
    },
  ],
};

// Optional second Malayalam engine: SraVaani-1.0 (ARTPARK-IISc, MIT) int8 encoder + CTC head merged into one
// sherpa-onnx NeMo-CTC model by scripts/build-sravaani-model.py. Hosted on our mirror only (derived file).
const SRAVAANI_MIRROR_BASE = 'https://github.com/joel-devbox/voice-assist-for-verseview/releases/download/models-ml-2';
const SRAVAANI_ENTRY = {
  name: 'sherpa-onnx-sravaani-ml-ctc-int8',
  files: [
    {
      file: 'model.int8.onnx',
      urls: [`${SRAVAANI_MIRROR_BASE}/model.int8.onnx`],
      sha256: '73f8150630391bbcb463270b7da9b9937f187c79847ac96a6bbf05e28360411a',
      bytes: 658095319,
    },
    {
      file: 'tokens.txt',
      urls: [`${SRAVAANI_MIRROR_BASE}/tokens.txt`],
      sha256: 'e1133fc9b001a038594b9f2e7424d517984d5f92ad36d4e509c0f6eeff2a3a0e',
      bytes: 73908,
    },
  ],
};

/**
 * Install one model entry. `onProgress({ file, index, count, done, total })` is optional (used by the in-app installer).
 */
async function ensureMalayalamModel({ modelsDir = null, entry = MODELS_ENTRY, onProgress = null } = {}) {
  const destDir = path.join(MODELS_TARGET, entry.name);
  fs.mkdirSync(destDir, { recursive: true });
  const offlineDir = modelsDir || (fs.existsSync(DEFAULT_PACK_DIR) ? DEFAULT_PACK_DIR : null);

  for (const [i, f] of entry.files.entries()) {
    const dest = path.join(destDir, f.file);
    const report = (done, total) => onProgress && onProgress({ file: f.file, index: i, count: entry.files.length, done, total: total || f.bytes });

    // 1. Already installed and verified
    if (fs.existsSync(dest)) {
      try {
        const actual = await sha256File(dest);
        if (actual !== f.sha256) throw new Error('hash mismatch');
        console.log(`[OK] Already installed & verified: ${f.file}`);
        report(f.bytes, f.bytes);
        continue;
      } catch {
        console.log(`[WARN] Existing ${f.file} failed verification; reinstalling.`);
        fs.unlinkSync(dest);
      }
    }

    // 2. Offline folder / USB copy: <modelsDir>/<model name>/<file>
    const offlineFile = offlineDir ? path.join(offlineDir, entry.name, f.file) : null;
    if (offlineFile && fs.existsSync(offlineFile)) {
      console.log(`[Copy] Installing ${f.file} from ${offlineDir} ...`);
      fs.copyFileSync(offlineFile, dest);
      const actual = await sha256File(dest);
      if (actual !== f.sha256) {
        fs.unlinkSync(dest);
        throw new Error(`SHA-256 mismatch for ${f.file} in the offline pack. Refusing to use it.`);
      }
      console.log(`[OK] Installed ${f.file} from offline pack (SHA-256 verified).`);
      report(f.bytes, f.bytes);
      continue;
    }

    // 3. Download (mirror first, fallback to commit-pinned Hugging Face) with strict SHA-256 check
    console.log(`[Download] Fetching ${f.file} (one-time, ~${Math.round(f.bytes / 1e6)} MB)...`);
    const urls = Array.isArray(f.urls) && f.urls.length ? f.urls : [f.url];
    const actual = await downloadVerified(urls, dest, { sha256: f.sha256, bytes: f.bytes, onProgress: report, log: console.log });
    console.log(`[OK] SHA-256 verified (${actual.slice(0, 12)}...). Installed ${f.file}`);
  }

  // Presence check mirroring download-models.js (tokens.txt sentinel).
  if (!fs.existsSync(path.join(destDir, 'tokens.txt'))) {
    throw new Error(`Malayalam model install incomplete: tokens.txt missing in ${destDir}`);
  }
  console.log(`[OK] Malayalam model ready: ${destDir}`);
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
  (async () => {
    if (process.argv.includes('--sravaani')) {
      await ensureMalayalamModel({ modelsDir, entry: SRAVAANI_ENTRY, onProgress });
      return;
    }
    await ensureMalayalamModel({ modelsDir, entry: MODELS_ENTRY, onProgress });
    // --all: also the optional second engine. Its failure must not fail the installer; the app works with one engine.
    if (process.argv.includes('--all')) {
      try {
        await ensureMalayalamModel({ modelsDir, entry: SRAVAANI_ENTRY, onProgress });
      } catch (err) {
        console.log(`[WARN] Optional second Malayalam engine not installed: ${err.message}`);
      }
    }
  })().catch((err) => {
    console.error(`\n[ERROR] ${err.message}`);
    process.exit(1);
  });
}

module.exports = { MODELS_ENTRY, SRAVAANI_ENTRY, ensureMalayalamModel, sha256File };
