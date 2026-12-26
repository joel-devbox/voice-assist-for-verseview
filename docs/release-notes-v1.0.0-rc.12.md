# Release Notes — Voice Assist for VerseVIEW `v1.0.0-rc.12` (Pre-Release)

> **4-Core Scheduler, Low-RAM ORT Runtime, Church-Laptop Field Verified & Opt-In Malayalam Bible-Ref Spotter** — Verified on real `i5-10310U` church-laptop AC hardware (`23.8 min` Worship: **`0` `qDrop`s across `536` steady hops at `2.6 s`**, `dutyEma = 0.93/0.95`, `uvFull = 0`, `staleSkip = 0`, `pause = 0`, `#2798` **`111/111` (100%)**, `0` vamp/prayer false locks; `78.9 min` Service: `decodeSec p50 = 0.585 s`, `qWait = 0.000 s`, `0` false explicit cards, `Psalm 73` spotter fired), a 3-cycle (`51m 44s`) silent 4-E-core / `3072 MB` Job Object soak test, and `9/9` release gates.

## Important Setup Tip for Windows WASAPI Loopback
- **Disable Windows Audio Enhancements** (such as **Dolby Sound Effects**, Waves, MaxxAudio, Spatial Sound, and **Mono Audio**) on the playback device used for WASAPI loopback.
- On the `i5-10310U` test laptop, disabling Dolby Sound Effects APO recovered **`+11.2 dB`** of UVR vocal-stem energy (`-28.15 -> -16.95 dB`) and **`+15.5 dB`** vocal-to-accompaniment ratio (`varDb`), restoring exact `0.00 dB` parity with direct audio.

## What's New & Fixed in `v1.0.0-rc.12`

### Worship Mode Scheduler, Robustness & Accuracy (Opt-In — zero CPU/RAM when off)
- **Single-Worker Interleaved `K=1/2` Scheduler (`service/stream_asr.py`, `service/vocal_iso.py`):**
  - Replaced concurrent `4+4` thread contention with a single-worker interleaved `K=1/2` scheduler, latest-wins queue, physical-core thread sizing, Windows 11 EcoQoS opt-out while active, immediate `K=1 -> K=2` deferral when 1-chunk UVR exceeds `0.70 * hop`, adaptive hop ladder `(1.5, 2.0, 2.2, 2.6 s)` with `uv_age_max <= 8.2 s`, `max_step_sec = 4.95 s` (including bounded solo probe), `single_chunk_only=True` under `K >= 2` (eliminates `uvFull -> qDrop` feedback loops completely), UVR input gain normalization, `uvBlank > 0.985` BP-only fallback, and expanded JSONL diagnostics (`sourceType`, `rssMb`).
- **Bandlimited FFT Loopback/Mic Downsampler (`service/audio_sources.py`):**
  - Replaced `np.interp` / boxcar in `downsample_to_16k()` with bandlimited FFT resampling (`~0.16–0.20 ms` per 200 ms frame), cutting above-Nyquist 12 kHz alias RMS from `0.2785 -> 0.0004` at 44.1 kHz (`0.1179 -> 0.0002` at 48 kHz).
- **Cleaner Tracking & Small-N Hold Stability (`lib/songs/songCtcTracker.js`, `service/worship_ctc.py`):**
  - Removed regressive v7 `trk` (`ramp=1.0`) and onset heads while keeping `bpT6`.
  - Added bottom-70% RMS `holdPeak` for small-N slides (`6 <= N <= 24`, hold-only), fixing `#2798 twoLines=false` drop past `459 s` (`346/362`, `0` drops, `EX = 54.7%`).
  - Raised `exitAfterSec` from `24.0` to `30.0 s` to survive `K=2` heavy-band gaps.
  - Hardened unlocked guards against repeated `uvSeqId` double-counting and BP-only dry-speech lock spikes when non-collapsed UVR scores `< 0` (including dry-speech `Uc` with `varDb > -15.0` and blank delta `>= 0.10` with `bpBlank < 0.85`, `rawU < 0.70`), and added a guarded attenuated-UVR BP-dominant fallback (`uvBlank > 0.92`, `bpBlank ∈ [0.85, 0.93]`, `uc >= 0`) with planned `K=2` `uvCadence` BP unlock (`0` extra FPs across all negative clips).

### Unified ORT Malayalam Runtime & Opt-In Bible-Ref Spotter
- **Shared `IndicConformer-ml` ORT Session (`service/stream_asr.py`, `service/malayalam_asr.py`):**
  - Unified `ml-service` `IndicConformer-ml` inference on ORT, sharing one session with `worship_ctc` and `ml_ref_spotter`.
  - Added recovery to run `IndicConformer-ml` (+ optional `SraVaani`) whenever Zipformer hallucinates English words while Parakeet returns empty/non-English.
- **Opt-In 2-Stage Malayalam Bible-Ref CTC Spotter (`service/ml_ref_spotter.py`, `VV_ML_REF_SPOTTER=1`):**
  - Added `ml_ref_spotter.py`, `ml_ref_spotter_lexicon.json` (`18.7 KB`), and `ml_ref_spotter_prior.json` (`5.3 KB`) with proximity ranking, cross-book `±10 s` / same-ref `±16 s` NMS, and bidirectional `±30 s` quote fusion.
  - Staged all three spotter files and added `ml_ref_spotter` to the bundled Python import smoke check in `packaging/build.ps1`.
  - Clean DEV evaluation (`14.79 h`, `10,536` items, `3.24 ms/utt`): **`39/39` standalone + `8/8` `[Q]` cards, `0` false books, `0` duplicates**.

### Memory Reductions (Fits `< 3072 MB` Even With Optional `SraVaani`)
- Capped `OPENBLAS_NUM_THREADS=1` before importing `numpy` and added direct `batch=1` `OrtUvrSeparator` with CPU memory arena disabled.
- Disabled `enable_cpu_mem_arena` (with `enable_mem_pattern=True`) in `WorshipCtcScorer`, saving `~264 MB` steady and UVR-peak private commit (`497 -> 233 MB`, flat across 40 utterance lengths `2.00..8.63 s`).
- Cut `SongFollower` background calibration sample (`backgroundMax: 2500`, `~124 MB` saved) and cleared `_background` and `_libraryIndexByCat` in `SongSession.stop()` (Node RSS drops to `~135–138 MB` when Worship mode stops).

### Verified Results
- **Real `i5-10310U` Church-Laptop AC Field Tests (`4C/8T`, `15.7 GB RAM`, Windows 11):**
  - **Full Worship (`23.8 min`, `twoLines=false`, real-time):** `hopSec` ramped cleanly `1.6 -> 2.0 -> 2.2 -> 2.6 s` with **0 flapping**; **`0` `qDrop`s across all `536` hops at `2.6 s`** (`4` during startup ramp); `dutyEma` p50 **`0.93`** / p90 **`0.95`**; `qWait` p50 `0.349 s` / p95 `0.820 s`; `uvFull = 0`; `staleSkip = 0`; `pause = 0`; `#2798` locked **`111/111` (100%)** (`firstT = 323.8 s`, held cleanly to `1036.2 s`); `VAMP` FP = **`0/56`**; `PRAYER` FP = **`0/113`**; peak RSS `2220.4 MB` Python + `204.6 MB` Node (`2425 MB` total).
  - **Full Service (`78.9 min`, `1,400` finals, real-time):** `decodeSec` p50 **`0.585 s`** / p95 **`0.810 s`**; `qWait` p50/p95 **`0.000 s`** (max `0.001 s`); **`0` false explicit cards**; `Psalm 73` spotter fired cleanly (`3379.6 s`); peak RSS `1900 MB` Python + `135 MB` Node (`-391 MB` vs Worship on).
- **3-Cycle Silent Soak Test (`0xF000` 4 E-cores, `3072 MB` Job Object cap, zero speaker output):**
  - **Overall: `PASS` (`3/3` cycles, `21/21` segments, `3103.3 s` wall)**
  - `affViolations = 0`, `qDrop = 0`, `postLockDrops = 0`, `SchemaViol = 0`, `errEn = 0`, `errMl = 0`, `0` false explicit cards, `0` false song locks.
  - Memory: `peakRss = 2782.1 MB`, `peakCommit = 2832.2 MB`, `peakKernelJob = 2861.2 MB` (`210.8 MB` headroom under `3072 MB`, with `Zipformer + Parakeet + SraVaani + IndicConformer-ml + UVR` all loaded).
- **Tests & Release Gates (`1.0.0-rc.12`):**
  - Python: `test_ml_ref_spotter.py` `4/4`, `test_ml_service_decode.py` `27/27`.
  - Node (empty `%LOCALAPPDATA%`): `141` pass, `0` fail, `1` skipped (`142` total); `test:docs` `1/1` (`17/17` examples).
  - Release gates: **`9/9 PASS`** (`Unit tests 142/142`, `VV_RELEASE=1 -> parser=v2`, `Docs 17/17`, `Tuning corpus 49/49 HardNeg=0 Inv=0 SchemaViol=0`, `Adv pos 360/360`, `Adv neg 0.0/10k`, `Restated 700/700 WrongAutoPresent=0`, `Sermon shadow 2 sermons inv=0`, `Rough suite 5 files / 561 py events / SchemaViol=0`).

## Known Limitations
- **Short opening heavy-band chorus under `K=2` (`#2523`):** On 4-core laptops running `K=2` (`4.0–5.2 s` between fresh UVR updates), `#2523` (`00:04–01:57`) can miss lock due to cadence phasing (locks `34/49` at `K=1`). `#2798` locks at `100%` (`111/111`) with `0` vamp/prayer FPs.
- **Opt-in Bible-ref spotter:** `ml_ref_spotter` stays gated behind `VV_ML_REF_SPOTTER=1`; distant church-mic `service_dec20 Isaiah 42:8` still misses standalone.
- **Solo onset lag & transient tail:** Restoring solo-only `onUv`/`onBp` onset heads is deferred until further live feedback. Cycle 1 of `solo_2364_psalm96` had `13/48` Psalm 96 tail locks after `readExit` (`0/49` C2, `0/48` C3).
- **Unscheduled rhythmic song collision:** One repeating unscheduled worship clip (`isg_fp_prayer`) still triggers `10` hits on `twoLines=true` (`0` on `twoLines=false`).
- **`sherpa-onnx` internal arenas:** Optional `SraVaani` + `Parakeet` retain `+203 MB` after the first `8 s` sermon utterance (fits within `2861.2 MB < 3072 MB`).
