# Release Notes — Voice Assist for VerseVIEW `v1.0.0-rc.13` (Pre-Release)

> **Hotfix for First-Run English Model Download & Pinned `models-en-1` Mirror** — Fixes the Parakeet-TDT SHA-256 mismatch hit on fresh `v1.0.0-rc.12` installs after upstream `k2-fsa/sherpa-onnx` repackaged `sherpa-onnx-nemo-parakeet-tdt-0.6b-v2-int8.tar.bz2` in-place on `2026-12-25`, and mirrors both English ASR archives on this repository's `models-en-1` release so upstream re-uploads can never break shipped installers again.

## What's Fixed in `v1.0.0-rc.13`
- **Updated Parakeet-TDT 0.6B v2 int8 checksum & size (`scripts/download-models.js`, `scripts/setup.ps1`):**
  - Updated SHA-256 from `6fc4426b54aa549a0019b8a75b8dea59164e71790a37ac56a045ad57f915f714` (`482,440,461` B) to `32138e576b4f074155bb3c51f3a7c242c741948b5fce2c6e670cfbf43ccd4775` (`482,423,982` B).
  - Upstream kept `decoder.int8.onnx`, `joiner.int8.onnx`, and `tokens.txt` byte-identical and split `encoder.int8.onnx` into `encoder.int8.onnx` (`42.5 MB`) + `encoder.int8.weights` (`609.8 MB`). Verified real English speech decoding with bundled `sherpa-onnx 2.0.3` (`0.wav`, `7.43 s`, `dt = 0.392 s`).
- **Pinned `models-en-1` mirror with automatic upstream fallback:**
  - Both English archives (`sherpa-onnx-streaming-zipformer-en-2023-06-26.tar.bz2` and `sherpa-onnx-nemo-parakeet-tdt-0.6b-v2-int8.tar.bz2`) are now mirrored on release `models-en-1` with strict SHA-256 verification.
  - `scripts/download-models.js` and `scripts/setup.ps1` try `models-en-1` first and automatically fall back to `k2-fsa/sherpa-onnx` if needed.
- Everything else matches `v1.0.0-rc.12` (see [release-notes-v1.0.0-rc.12.md](release-notes-v1.0.0-rc.12.md), including the **disable Windows Audio Enhancements / Dolby** tip for WASAPI loopback).
