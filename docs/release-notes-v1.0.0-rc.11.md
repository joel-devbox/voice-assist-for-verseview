# Release Notes — Voice Assist for VerseVIEW `v1.0.0-rc.11` (Pre-release)

> **Decoupled 1.5 s Worship CTC Engine + Mutual-kNN LogBand 2 Hz Diffusion + CI Fix** — Cuts Worship Fast-tick decode time **5.2x** (`1.782 s` -> `0.34 s`), reliably locks heavy-band opening choruses, jumps solo-worship exact slide tracking to **`66.0%`** with automatic Bible-reading exit, adds instant operator `reanchor()` acoustic propagation, and fixes the clean-runner CI unit test failure from `rc.10`.

## What's New & Fixed in `v1.0.0-rc.11`

### Worship Mode (Experimental, Opt-In — zero CPU/RAM when off)
- **Decoupled Fixed `1.5 s` Fast Path + Async UVR Worker (`service/stream_asr.py`, `service/vocal_iso.py`):**
  - Replaced blocking `4.0 s` synchronous UVR+CTC hops with a 1-chunk `IncrementalUvrBuffer` (`5.0 s + 0.5 s` reflect right-pad, `0.4 s` cosine crossfade) running on a 1-slot latest-wins background thread with `session.intra_op.allow_spinning = "0"`, auto `4` threads on `>= 8` logical cores (`2` otherwise, overridable via `VV_WORSHIP_UVR_THREADS` / `VV_WORSHIP_CTC_THREADS`), dynamic `6.0 s` solo probing, and a `100 ms` thermal-relief pause when a worker pass exceeds `2.2 s`.
  - Fast-tick `decodeSec p50` dropped from `1.782 s` (`rc.10`) to **`0.340–0.349 s` (`5.2x` faster)** with rock-solid `hopSec = [1.5]`, `CTC mlSec p50 = 25 ms`, `uvAgeSec p50 = 1.60 s`, and `0` schema violations.
- **Dual-Head Scoring, Recency Ramp & Onset Suffix (`service/worship_ctc.py`, `lib/songs/songCtcTracker.js`):**
  - Adds a normalized exponential recency ramp (`alpha = 1.0`) and an onset-aligned `3.5 s` trailing suffix head (`onUv`/`onBp`/`onBias`, `onsetBlendW = 0.25`) from the exact same full-`11.5 s` `IndicConformer-ml` pass (zero extra ONNX inference), plus a hop-invariant leaky evidence lock integrator (`leakyLock`) and solo-only `uvFreshTauSec`.
- **Mutual-kNN `LogBand 2 Hz` Label Diffusion (`lib/songs/logBandDiffusion.js`):**
  - Pure JS `Float32Array` 24-band volume-invariant acoustic repetition tracker (`< 0.6 ms`/frame @ 2 Hz). Improves Cycle-2 acoustic purity from `59.8%` (medoid clustering) / `75.4%` (raw 1-NN) to **`80.3%`**, lifts zero-oracle 12-minute heavy-band song tracking (`EX 52.2% -> 54.1%`, `GRP 65.5% -> 68.2–70.2%`, `C2 47.4% -> 50.9–52.6%`), and broadcasts manual operator slide overrides (`reanchor()`) across repeated sections immediately.
- **Stale-UVR `uvSeqId` Guard (`lib/songs/songCtcTracker.js`):**
  - Freezes `offHist` and `visitedGroups` writes on heavy-band ticks while async UVR is still in flight, preventing stale UVR double-counting and keeping solo tracking crisp.
- **Dry-Solo Bible Reading Exit Gate (`readExit`):**
  - Uses `VAR_dB` from the UVR residual plus UVR-vs-bandpass blank delta to exit Worship mode cleanly when solo singing transitions to spoken Bible reading, with a stateless speech re-lock guard (`lockBlockSpeechVarDb = -22.0`).

### Verified Live Silent Loopback Results (Packaged `1.0.0-rc.11` Portable ZIP)
Tested with the bundled `runtime\node\node.exe` (`v22.14.0`) and `runtime\python\python.exe` (`3.12.10`) on Dec 20 Sunday church recordings (`sourceType: "wav", realtime: true`, `hopSec = [1.5]`, `schemaViolations = 0`):
- **Opening heavy-band chorus (`0–80 s`):** Locked **`40/48` (`83.3%`), first lock `+16.8 s`**, `switches = 4`, `decodeSec p50/p95 = 0.342/0.351 s` (up from `0/37` with early incremental UVR).
- **Heavy-band congregation song (`275–460 s`):** Lock `101/109`, **`switches = 8`** (calmer, down from `12`), `EX = 45.9%` (`50/109`), `segs = 6/9`, `d50 = 3.2 s`, `d90 = 12.2 s`, `decodeSec p50/p95 = 0.349/0.360 s`.
- **Solo singing -> spoken Psalm 96 reading (`0–202 s`):** `47/53`, **`EX = 66.0%` (`+11.3%`)**, **`segs = 7/8`**, **`d50 = 3.8 s / d90 = 4.6 s`**, **`Psalm 96 tail: 19/67`** (`0` false re-locks), `decodeSec p50/p95 = 0.340/0.354 s`.
- **Negative safety (10-clip cached parity):** `0/165` false locks across sermon/unscheduled-worship clips, `0` wrong-song switches.

### CI & Packaging Fixes
- Fixed `test/contextEngine.test.js` to guard against missing `municode.db` on clean GitHub Actions runners (resolves the `v1.0.0-rc.10` CI release build failure).
- Verified packaged HTTP startup (`/`, `/api/health`, `/api/worship`) and bundled Python/Node imports (`onnxruntime==1.32.0`, `sherpa-onnx==2.0.3`, `numpy==2.5.5`, `lib/songs/logBandDiffusion.js`, `service/worship_ctc.py`, `service/worship_ctc_prior.json`).

## Known Limitations
- **Heavy-band exact slide recall:** On loud clapping/reverb congregational singing, song lock is reliable while exact slide accuracy is `~46–55%` (`~68–73%` group accuracy) rather than `85%+`. Worship mode remains experimental and opt-in.
- **Unscheduled rhythmic song collision:** One real rhythmic repeating unscheduled worship clip in evaluation still triggers `10/55` false-lock hops against a similar chorus slide.
- **Distant church-mic Malayalam Bible refs:** Explicit announcements garbled by room reverb still fall back to Malayalam quote suggestions (`0` false explicit cards on the 79-minute Dec 20 service). A closed-set CTC book/chapter spotter is planned for `rc.12`.
- **Church-laptop validation:** Live testing on an actual `i5-10310U` church laptop (AC & battery) with real WASAPI mic/loopback remains open before GA.
