'use strict';

const { EventEmitter } = require('node:events');
const path = require('node:path');

/**
 * In-app model installer: the Setup.exe downloads the models, but if that step was skipped, failed (no internet while
 * installing) or the user later wants the Malayalam engine, the app can fetch and verify them itself.
 *
 * state: 'idle' | 'installing' | 'done' | 'error'. Emits 'change' with the new state object.
 */
class ModelInstaller extends EventEmitter {
  constructor() {
    super();
    this.state = { kind: null, state: 'idle', percent: 0, message: '' };
  }

  _set(patch) {
    this.state = { ...this.state, ...patch };
    this.emit('change', this.state);
  }

  get busy() {
    return this.state.state === 'installing';
  }

  /** Start an install ('english' | 'malayalam' | 'vocal'). Resolves when started; progress arrives through 'change'. */
  start(kind, { loader = null } = {}) {
    if (this.busy) return this.state;
    if (kind !== 'english' && kind !== 'malayalam' && kind !== 'vocal') throw new Error(`Unknown model set: ${kind}`);
    this._set({ kind, state: 'installing', percent: 0, message: 'Starting...' });
    const scripts = loader || {
      english: () => require(path.join(__dirname, '..', 'scripts', 'download-models.js')),
      malayalam: () => require(path.join(__dirname, '..', 'scripts', 'download-malayalam-model.js')),
      vocal: () => require(path.join(__dirname, '..', 'scripts', 'download-vocal-model.js')),
    };
    const run = async () => {
      if (kind === 'vocal') {
        const { ensureVocalModel } = scripts.vocal();
        await ensureVocalModel({
          onProgress: (p) => {
            const frac = p.total ? Math.min(1, p.done / p.total) : 0;
            this._set({ percent: Math.round(frac * 100), message: `Downloading Vocal Isolation Model (${Math.round(frac * 100)}%)` });
          },
        });
        return;
      }
      if (kind === 'english') {
        const { ensureModels } = scripts.english();
        await ensureModels({
          onProgress: (p) => {
            const frac = p.total ? Math.min(1, p.done / p.total) : 0;
            const overall = (p.index + (p.phase === 'extract' ? 0.98 : frac * 0.95)) / p.count;
            this._set({ percent: Math.round(overall * 100), message: p.phase === 'extract' ? 'Unpacking speech model...' : `Downloading English speech models (${p.index + 1} of ${p.count})` });
          },
        });
        return;
      }
      const { ensureMalayalamModel, MODELS_ENTRY, SRAVAANI_ENTRY } = scripts.malayalam();
      const plan = [
        { entry: MODELS_ENTRY, label: 'Malayalam speech model', required: true, from: 0, span: 0.2 },
        { entry: SRAVAANI_ENTRY, label: 'second Malayalam engine', required: false, from: 0.2, span: 0.8 },
      ];
      for (const step of plan) {
        try {
          await ensureMalayalamModel({
            entry: step.entry,
            onProgress: (p) => {
              const fileFrac = p.total ? Math.min(1, p.done / p.total) : 0;
              const frac = (p.index + fileFrac) / p.count;
              this._set({ percent: Math.round((step.from + step.span * frac) * 100), message: `Downloading ${step.label}` });
            },
          });
        } catch (err) {
          if (step.required) throw err;
          this._set({ message: `Installed. (The optional ${step.label} could not be downloaded: ${err.message})` });
          return { partial: true };
        }
      }
      return { partial: false };
    };
    run()
      .then((res) => this._set({ state: 'done', percent: 100, message: res && res.partial ? this.state.message : 'Installed.' }))
      .catch((err) => this._set({ state: 'error', message: err.message }));
    return this.state;
  }

  status() {
    return { ...this.state };
  }
}

module.exports = new ModelInstaller();
module.exports.ModelInstaller = ModelInstaller;
