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
 *   node scripts/download-malayalam-model.js --sravaani        (optional second engine, ~658 MB)
 *
 * To merge into scripts/download-models.js instead of shipping separately,
 * add MODELS_ENTRY (exported below) to the MODELS array and extend
 * ensureModels() to handle multi-file models (files[] with per-file hashes),
 * or keep this script as the Malayalam installer invoked on first ML start.
 */

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');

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

function sha256File(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const rs = fs.createReadStream(filePath);
    rs.on('data', (chunk) => hash.update(chunk));
    rs.on('end', () => resolve(hash.digest('hex').toLowerCase()));
    rs.on('error', reject);
  });
}

async function verifyFile(filePath, expectedSha256, label) {
  const actual = await sha256File(filePath);
  if (actual !== expectedSha256) {
    throw new Error(
      `SHA-256 mismatch for ${label}: expected ${expectedSha256}, got ${actual}. Refusing to use it.`
    );
  }
  return actual;
}

async function ensureMalayalamModel({ modelsDir = null, entry = MODELS_ENTRY } = {}) {
  const destDir = path.join(MODELS_TARGET, entry.name);
  fs.mkdirSync(destDir, { recursive: true });
  const offlineDir = modelsDir || (fs.existsSync(DEFAULT_PACK_DIR) ? DEFAULT_PACK_DIR : null);
  const curl = process.platform === 'win32' ? 'curl.exe' : 'curl';

  for (const f of entry.files) {
    const dest = path.join(destDir, f.file);

    // 1. Already installed and verified
    if (fs.existsSync(dest)) {
      try {
        await verifyFile(dest, f.sha256, f.file);
        console.log(`[OK] Already installed & verified: ${f.file}`);
        continue;
      } catch {
        console.log(`[WARN] Existing ${f.file} failed verification; reinstalling.`);
        fs.unlinkSync(dest);
      }
    }

    // 2. Offline folder / USB copy: <modelsDir>/sherpa-onnx-indicconformer-ml-int8/<file>
    const offlineFile = offlineDir ? path.join(offlineDir, entry.name, f.file) : null;
    if (offlineFile && fs.existsSync(offlineFile)) {
      console.log(`[Copy] Installing ${f.file} from ${offlineDir} ...`);
      fs.copyFileSync(offlineFile, dest);
      await verifyFile(dest, f.sha256, f.file);
      console.log(`[OK] Installed ${f.file} from offline pack (SHA-256 verified).`);
      continue;
    }

    // 3. Download (mirror first, fallback to commit-pinned HF) + strict SHA-256 check
    console.log(`[Download] Fetching ${f.file} (one-time, ~${Math.round(f.bytes / 1e6)} MB)...`);
    const tmp = `${dest}.part`;
    const candidates = Array.isArray(f.urls) && f.urls.length ? f.urls : [f.url];
    let lastErr = null;
    for (const candidateUrl of candidates) {
      try {
        execFileSync(curl, ['-L', '--fail', '--progress-bar', '-o', tmp, candidateUrl], { stdio: 'inherit' });
        const actual = await verifyFile(tmp, f.sha256, f.file);
        fs.renameSync(tmp, dest);
        console.log(`[OK] SHA-256 verified (${actual.slice(0, 12)}...). Installed ${f.file}`);
        lastErr = null;
        break;
      } catch (err) {
        try { fs.unlinkSync(tmp); } catch { /* ignore */ }
        lastErr = err;
        console.log(`[WARN] Source failed (${candidateUrl}); trying next source...`);
      }
    }
    if (lastErr) throw lastErr;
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
  ensureMalayalamModel({ modelsDir, entry: process.argv.includes('--sravaani') ? SRAVAANI_ENTRY : MODELS_ENTRY }).catch((err) => {
    console.error(`[ERROR] ${err.message}`);
    process.exit(1);
  });
}

module.exports = { MODELS_ENTRY, SRAVAANI_ENTRY, ensureMalayalamModel, sha256File };
