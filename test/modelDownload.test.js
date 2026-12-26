'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

const { downloadVerified } = require(path.join(__dirname, '..', 'lib', 'modelDownload.js'));
const { ModelInstaller } = require(path.join(__dirname, '..', 'lib', 'modelInstaller.js'));

const PAYLOAD = crypto.randomBytes(300000);
const PAYLOAD_SHA = crypto.createHash('sha256').update(PAYLOAD).digest('hex');

function serve() {
  const server = http.createServer((req, res) => {
    if (req.url === '/good') {
      res.writeHead(200, { 'Content-Length': PAYLOAD.length });
      return res.end(PAYLOAD);
    }
    if (req.url === '/corrupt') {
      res.writeHead(200);
      return res.end(Buffer.from('not the model'));
    }
    res.writeHead(404);
    return res.end();
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, base: `http://127.0.0.1:${server.address().port}` })));
}

test('downloadVerified keeps only a file whose SHA-256 matches and falls back to the next source', async () => {
  const { server, base } = await serve();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'va-dl-'));
  try {
    const dest = path.join(dir, 'model.bin');
    const seen = [];
    const sha = await downloadVerified([`${base}/missing`, `${base}/corrupt`, `${base}/good`], dest, {
      sha256: PAYLOAD_SHA,
      bytes: PAYLOAD.length,
      onProgress: (done) => seen.push(done),
      log: () => {},
    });
    assert.equal(sha, PAYLOAD_SHA);
    assert.deepEqual(fs.readFileSync(dest), PAYLOAD);
    assert.equal(fs.existsSync(`${dest}.part`), false);
    assert.ok(seen.length >= 1);
  } finally {
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('downloadVerified refuses a corrupt file and leaves nothing behind', async () => {
  const { server, base } = await serve();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'va-dl-'));
  try {
    const dest = path.join(dir, 'model.bin');
    await assert.rejects(downloadVerified([`${base}/corrupt`], dest, { sha256: PAYLOAD_SHA, log: () => {} }), /SHA-256 mismatch/);
    assert.equal(fs.existsSync(dest), false);
    assert.equal(fs.existsSync(`${dest}.part`), false);
  } finally {
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('model installer reports progress and treats the second Malayalam engine as optional', async () => {
  const inst = new ModelInstaller();
  const states = [];
  inst.on('change', (s) => states.push({ ...s }));
  const entry = (name) => ({ name, files: [{ file: 'a', bytes: 10 }, { file: 'b', bytes: 10 }] });
  const loader = {
    malayalam: () => ({
      MODELS_ENTRY: entry('ml1'),
      SRAVAANI_ENTRY: entry('ml2'),
      ensureMalayalamModel: async ({ entry: e, onProgress }) => {
        if (e.name === 'ml2') throw new Error('mirror unreachable');
        onProgress({ file: 'a', index: 0, count: 2, done: 5, total: 10 });
        onProgress({ file: 'b', index: 1, count: 2, done: 10, total: 10 });
      },
    }),
  };
  inst.start('malayalam', { loader });
  assert.equal(inst.busy, true);
  assert.equal(inst.start('malayalam', { loader }).state, 'installing'); // a second request does not start another run
  await new Promise((resolve) => inst.on('change', (s) => s.state !== 'installing' && resolve()));
  assert.equal(inst.status().state, 'done');
  assert.match(inst.status().message, /optional/);
  assert.ok(states.some((s) => s.percent > 0 && s.percent < 100));
});

test('model installer reports a failed required download', async () => {
  const inst = new ModelInstaller();
  const loader = { english: () => ({ ensureModels: async () => { throw new Error('no internet'); } }) };
  inst.start('english', { loader });
  await new Promise((resolve) => inst.on('change', (s) => s.state !== 'installing' && resolve()));
  assert.equal(inst.status().state, 'error');
  assert.equal(inst.status().message, 'no internet');
});


test('model installer supports optional vocal isolation download', async () => {
  const { ModelInstaller } = require(path.join(__dirname, '..', 'lib', 'modelInstaller.js'));
  const inst = new ModelInstaller();
  const seen = [];
  inst.on('change', (s) => seen.push({ ...s }));
  inst.start('vocal', {
    loader: {
      vocal: () => ({
        async ensureVocalModel({ onProgress }) {
          onProgress({ file: 'UVR_MDXNET_1_9703.onnx', index: 0, count: 1, done: 15, total: 30 });
          onProgress({ file: 'UVR_MDXNET_1_9703.onnx', index: 0, count: 1, done: 30, total: 30 });
        },
      }),
    },
  });
  await new Promise((r) => setTimeout(r, 20));
  const last = inst.status();
  assert.equal(last.kind, 'vocal');
  assert.equal(last.state, 'done');
  assert.equal(last.percent, 100);
  assert.ok(seen.some((s) => s.percent === 50));
});

test('English MODELS list uses pinned models-en-1 mirror first with upstream k2-fsa fallback', () => {
  const { MODELS } = require(path.join(__dirname, '..', 'scripts', 'download-models.js'));
  assert.equal(MODELS.length, 2);
  for (const m of MODELS) {
    assert.ok(Array.isArray(m.urls) && m.urls.length >= 2, `${m.name} must list mirror + fallback URLs`);
    assert.match(m.urls[0], /^https:\/\/github\.com\/joel-devbox\/voice-assist-for-verseview\/releases\/download\/models-en-1\//);
    assert.match(m.urls[1], /^https:\/\/github\.com\/k2-fsa\/sherpa-onnx\/releases\/download\/asr-models\//);
    assert.match(m.sha256, /^[0-9a-f]{64}$/);
    assert.ok(m.bytes > 100_000_000);
  }
});
