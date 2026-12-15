'use strict';

/**
 * Shared download helpers for the offline model installers (scripts/download-models.js,
 * scripts/download-malayalam-model.js) and the in-app installer (lib/modelInstaller.js).
 * Uses the curl.exe that ships with Windows 10/11, never blocks the event loop, reports progress by watching the
 * size of the partial file, and only ever keeps a file whose SHA-256 matches.
 */

const fs = require('node:fs');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');

const CURL = process.platform === 'win32' ? 'curl.exe' : 'curl';

function sha256File(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const rs = fs.createReadStream(filePath);
    rs.on('data', (chunk) => hash.update(chunk));
    rs.on('end', () => resolve(hash.digest('hex').toLowerCase()));
    rs.on('error', reject);
  });
}

/** Download one URL to `dest`. `onProgress(doneBytes, totalBytes)` is called about twice a second. */
function curlDownload(url, dest, { bytes = 0, onProgress = null } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(CURL, ['-L', '--fail', '-sS', '--retry', '2', '-o', dest, url], { windowsHide: true });
    let stderr = '';
    child.stderr.on('data', (d) => { stderr += d; });
    const timer = onProgress
      ? setInterval(() => {
          try { onProgress(fs.statSync(dest).size, bytes); } catch { /* not created yet */ }
        }, 400)
      : null;
    child.on('error', (err) => { if (timer) clearInterval(timer); reject(err); });
    child.on('close', (code) => {
      if (timer) clearInterval(timer);
      if (code === 0) {
        if (onProgress) onProgress(bytes || (fs.existsSync(dest) ? fs.statSync(dest).size : 0), bytes);
        resolve();
      } else {
        reject(new Error(`download failed (curl exit ${code}) ${stderr.trim().split('\n').pop() || ''}`.trim()));
      }
    });
  });
}

/** Try each URL in turn; the file is kept only if its SHA-256 matches. Resolves with the hash. */
async function downloadVerified(urls, dest, { sha256, bytes = 0, onProgress = null, log = () => {} }) {
  const tmp = `${dest}.part`;
  let lastErr = null;
  for (const url of urls) {
    try {
      await curlDownload(url, tmp, { bytes, onProgress });
      const actual = await sha256File(tmp);
      if (actual !== sha256.toLowerCase()) {
        throw new Error(`SHA-256 mismatch: expected ${sha256}, got ${actual}. Refusing to use it.`);
      }
      fs.renameSync(tmp, dest);
      return actual;
    } catch (err) {
      try { fs.unlinkSync(tmp); } catch { /* ignore */ }
      lastErr = err;
      log(`[WARN] Source failed (${url}): ${err.message}`);
    }
  }
  throw lastErr || new Error('no download source');
}

module.exports = { sha256File, curlDownload, downloadVerified };
