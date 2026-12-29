# Changelog

All notable changes to **Voice Assist for VerseVIEW** are documented here.

## [1.0.0-rc.15] - 2026-12-29 (Pre-Release)
### Added
- **In-app Malayalam reference spotter toggle (`public/index.html`, `public/app.js`, `server.js`, `lib/streamAsrManager.js`):** Added **Enable experimental Malayalam reference spotter (beta)** in **About** (default **off**), wired through `POST /api/settings` and `schemas/node-to-ui.schema.json`.
- **One-click Worship model button in Worship bar (`public/index.html`, `public/worship.js`):** Shows **Download Worship model (~30 MB)** whenever `vocalInstalled` is false, with live progress/retry state and fixed `status` forwarding in `public/app.js`.
- **Short-slide Worship CTC variance regularization (`service/worship_ctc.py`, `lib/songs/songCtcTracker.js`):** Shrinks positive excess score by `sqrt(max(4, tokLen) / 24)` for orphan slides `< 24` tokens, eliminating Dec 27 `twoLines=true` `#2396[9]` hijacks with `0/239` hard-negative FP.
- **Bidirectional Psalm spotter (`service/ml_ref_spotter.py`) & `45 s` Q+Q fusion (`lib/streamAsrManager.js`):** Rescues post-*sankeerthanam* chapters when pre-window is weak (`Psalm 73:27`) and widens Q+Q fusion `30 -> 45 s`.
### Fixed
- **Default installer model tasks (`packaging/installer.iss`):** Removed `checkedonce` from English, Malayalam (`--all`: IndicConformer + SraVaani), and Worship Vocal Isolation (~30 MB), and changed Worship Vocal Isolation to **checked by default**.
- **Malayalam banner completeness (`public/app.js`):** Now triggers on `!mlInstalled || !svInstalled` with targeted ~660 MB copy when only SraVaani is missing.
- **`stream_asr.py` live/WAV parity & `1.0 s` overlap:** Preserves `altText2` (SraVaani) when English text is empty, fixes `lang` attribution, and widens `cap_8s_split` overlap from `0.4 s` to `1.0 s`.
- **Malayalam ref parser (`lib/refparse/malayalam.js`, `lib/refparse/normalize.js`):** Added numbered-only *joon*/*juun*, *yashaya*, *samgeeththa*, *madhaaya*, dropped-`i` possessives, locatives `-il`/`-ilum`, and context-safe lone `-um`.
- **QuoteMatcher precision guards (`lib/refparse/quoteMatcher.js`, `lib/contextEngine.js`):** Requires stronger evidence for far active-chapter jumps, clears quote buffer on cross-chapter `whole_bible` hits, and tightens EN fallback during active ML sessions.

## [1.0.0-rc.14] - 2026-12-26 (Pre-Release)
### Fixed
- **Battery / thermally-throttled Worship `hop=3.0s` tier (`service/stream_asr.py`):** Extended `hop_steps` to `(1.5, 2.0, 2.2, 2.6, 3.0)` with tiered saturation hysteresis (`overSatStreak >= 4` at `K=2, dutyEma > 1.01`, or `qHighStreak >= 2`), raised `uv_age_max` cap `8.2 -> 9.6 s`, and moved thermal-pause gate to `eff_hop >= 2.95` (keeps AC at `2.6 s` while stepping throttled laptops to `3.0 s`).
- **Pre-book ordinal Psalm parsing (`lib/refparse/decoder.js`):** Accepts bare verse ranges/lists directly after `<ordinal> BOOK` without requiring `verse`/`vaakyam` (`24th psalm 2 to 3`, `100th psalm 2 to 4`, Malayalam *irupaththi naalaam / nooraam sangkeerththanam ...*) and blocks bare-chapter `A3` / 2-token fuzzy `bTag` hijacks (`100th psalm 2 3 to 4` no longer emits `Psalm 2:3-4`).
### Added
- **Release JSONL Manglish `altRoman` logging (`lib/streamAsrManager.js`):** Logs profanity-masked Manglish `altRoman` on `final` entries in `session-*.jsonl` even in release builds (`VV_RELEASE=1`), without altering UI events or schema.

## [1.0.0-rc.13] - 2026-12-26 (Pre-Release)
### Fixed
- **First-run English model SHA-256 mismatch (`scripts/download-models.js`, `scripts/setup.ps1`):** Updated `sherpa-onnx-nemo-parakeet-tdt-0.6b-v2-int8.tar.bz2` SHA-256 to `32138e576b4f074155bb3c51f3a7c242c741948b5fce2c6e670cfbf43ccd4775` (`482,423,982` B) after upstream `k2-fsa/sherpa-onnx` split `encoder.int8.onnx` into graph + external weights on `2026-12-25` (verified English speech decode with `sherpa-onnx 2.0.3`).
### Added
- **Pinned English model mirror (`models-en-1`) with automatic fallback:** Both English archives are now mirrored on release `models-en-1` and checked first (falling back to `k2-fsa/sherpa-onnx` if unreachable), both strictly SHA-256 verified.

## [1.0.0-rc.12] - 2026-12-26 (Pre-Release)
### Added
- **Single-worker interleaved `K=1/2` Worship scheduler (`service/stream_asr.py`, `service/vocal_iso.py`):** Latest-wins queue, physical-core thread sizing, Windows 11 EcoQoS opt-out while active, adaptive hop ladder `(1.5, 2.0, 2.2, 2.6 s)` with `uv_age_max <= 8.2 s`, `single_chunk_only=True` under `K >= 2` (eliminates `uvFull` reset spirals), UVR input gain normalization, and `sourceType`/`rssMb` JSONL logging.
- **Unified ORT Malayalam runtime + opt-in 2-stage Bible-ref CTC spotter (`service/ml_ref_spotter.py`, `VV_ML_REF_SPOTTER=1`):** Shared `IndicConformer-ml` ORT session with `worship_ctc` and `ml_ref_spotter`, plus recovery when Zipformer hallucinates English while Parakeet is empty/non-English.
- **Bandlimited FFT downsampler (`service/audio_sources.py`):** Eliminates above-Nyquist aliasing on 44.1/48 kHz WASAPI loopback and mic capture (`0.16–0.20 ms` per 200 ms frame).
### Changed
- **Major RAM reductions (`~500+ MB` saved):** Direct `batch=1` `OrtUvrSeparator` (CPU arena off), `WorshipCtcScorer` `enable_cpu_mem_arena=False`, `OPENBLAS_NUM_THREADS=1`, and trimmed/cleared `SongFollower` background index on `SongSession.stop()`.
- **Hardened Worship tracking (`lib/songs/songCtcTracker.js`):** Small-N bottom-70% RMS `holdPeak` (`6 <= N <= 24`), `exitAfterSec` raised `24 -> 30 s`, repeated `uvSeqId` / dry-speech lock guards, and guarded attenuated-UVR BP-dominant fallback with planned `K=2` `uvCadence` BP unlock.
### Verified
- Real `i5-10310U` AC church-laptop field test: `23.8 min` Worship (`0` `qDrop`s across `536` hops at `2.6 s`, `dutyEma = 0.93/0.95`, `uvFull = 0`, `#2798` `111/111`, `0` vamp/prayer FP; disable Windows Audio Enhancements like Dolby on WASAPI loopback for clean UVR) and `78.9 min` Service (`decodeSec p50 = 0.585 s`, `qWait = 0.000 s`, `0` false explicit cards, `Psalm 73` spotter fired).

## [1.0.0-rc.11] - 2026-12-21 (Pre-Release)
### Added
- **Decoupled `1.5 s` Worship CTC Fast Path + Async UVR Worker (`service/stream_asr.py`, `service/vocal_iso.py`):** 1-chunk `IncrementalUvrBuffer` (`5.0 s + 0.5 s` reflect right-pad), `session.intra_op.allow_spinning = "0"`, auto `4T/2T`, dynamic `6.0 s` solo probe, and `100 ms` thermal-relief pause (`decodeSec p50`: `1.782 s -> 0.340–0.349 s`, `5.2x` faster).
- **Mutual-kNN `LogBand 2 Hz` label diffusion (`lib/songs/logBandDiffusion.js`):** Pure JS `Float32Array` volume-invariant repetition tracker (`< 0.6 ms`/frame @ 2 Hz, `80.3%` Cycle-2 purity vs `59.8%` Union-Find) with instant operator `reanchor()` clamp propagation and stanza mutual exclusion.
- **Dual-head recency ramp, onset suffix `Q`, leaky lock & `uvSeqId` guard:** Zero-extra-ORT recency ramp (`alpha = 1.0`) + `3.5 s` onset suffix (`onUv`/`onBp`/`onBias`), hop-invariant leaky evidence lock integrator (`leakyLock`), dry-solo Bible-reading exit (`readExit` + `lockBlockSpeechVarDb = -22.0`), and `uvSeqId` stale-UVR double-counting guard.
### Fixed
- **Clean-runner CI test guard (`test/contextEngine.test.js`):** Guards `municode.db`-dependent assertion with `if (!bibleStore.hasLoadedDb) return;` (fixes `v1.0.0-rc.10` release CI failure).

## [1.0.0-rc.10] - 2026-12-21 (Pre-Release)
### Added
- **Worship CTC tracker (`service/worship_ctc.py`, `service/worship_ctc_prior.json`):** Closed-set soft-floor PMI + batched Viterbi + dual-gate UVR/bandpass HMM reusing `IndicConformer-ml` (`onnxruntime==1.32.0`), disk bias cache (`3 ms` warm load), parallel `UVR || BP-ORT`, and EMA adaptive `hop_sec` (`4.0–8.0 s`).
- **2D singing-vs-speech & unscheduled-song gate** (`uvBlank - bpBlank >= 0.015 || bpBlank >= 0.86 || raw >= 2.35`, `blankMax=0.985`, `lockRawMin=1.35`, `lockPeak=2.45`, `lockSongMargin=0.55`): **10/10** real church songs locked, **0/313** negative false locks, **0** wrong-song switches.
- **Calibrated confidence percentages** for both Worship CTC (`raw score-minus-bias` piecewise calibration) and Bible references (caps on context-anchor `85%`, fuzzy/latent `82%`, low-margin `72%`).
### Fixed
- **UI now enforces `autoPresentAllowed !== false`** so non-auto-presentable Malayalam/fuzzy/context cards never auto-present when Auto-Present is toggled on.
- **Malayalam & bilingual parser precision:** Removed Latin `'for'` -> `4` number mapping, added Malayalam human/count unit guards, tightened latent `explicit_single_ch` and mixed-language fallback, suppressed stale-anchor `context_ch_vs` and range-covered duplicates, normalized `aam-dhaaya` run-together chapter endings, and tightened `ml-service` EN auto-present gating.
- **Release export:** Included `worship_ctc.py` and `worship_ctc_prior.json` in `scripts/export-release.ps1`.

## [1.0.0-rc.5] - 2026-12-16 (Pre-Release)
First update after the church-laptop test of rc.4.
### Added
- **Reading suggestions in the Malayalam modes:** a verse recognised as being read aloud (matched on the Malayalam Bible text) appears as an amber **"Heard being read"** suggestion card that can be presented with a click (never automatically, no Ctrl+1/2/3). On 27 labelled references in three Malayalam sermons the hits went from 8 to 14 (the extra cards were nearly all real verses). On by default in the Malayalam modes, off in English; an explicit choice (`quoteMatcher` setting) overrides it.
### Changed
- In the Malayalam modes the live line shows *Listening?* instead of the English engine's guesses (they were nonsense for Malayalam speech) until the Manglish text arrives.

## [1.0.0-rc.4] - 2026-12-15 (Pre-Release)
Install-and-run fixes for the first Malayalam release, plus Worship mode and a safer screen. **Please use rc.4 instead of rc.3**: rc.3's Setup.exe did not contain the Malayalam decoder, so Malayalam mode could not start.
### Added
- **Self-contained install.** `Setup.exe` now carries everything (including the Malayalam decoder) and offers two checkboxes for the one-time model downloads (English ~800 MB, Malayalam Beta ~760 MB, SHA-256 verified). A skipped or failed download is repaired inside the app: a banner with a **Download** button and progress bar (`POST /api/models/install`). Model mirrors `models-ml-1` (IndicConformer-ml) and `models-ml-2` (SraVaani) are published on the project's GitHub releases; the first mirror falls back to a commit-pinned Hugging Face copy.
- **Worship mode (experimental, off by default):** About -> *Enable experimental Worship mode (songs)*. Follows the songs scheduled in a VerseVIEW event; shows the detected song and slide tiles (DETECTED / LIVE / NEXT UP) and, only if you tick *Switch slides automatically*, switches the slide through VerseVIEW's remote. Stays on a locked song through the leader's *Hallelujah* / *Amen* / prayers, switches songs only on strong evidence, follows a leader's cue to the next verse/chorus, lets go of unscheduled songs, learns a repeating chorus pattern, pauses with **Ctrl+Shift+Space** or when the VerseVIEW screen is closed/blanked. See the User Guide, section 8.
- **Malayalam quote suggestions** are matched on the Malayalam engine text against the Malayalam Bible; Malayalam references are parsed from run-together speech such as *anjchaamadhaayam* (fifth chapter) and more spoken book-name variants (Samuel, Ezra, Job, Leviticus, Chronicles, Jeremiah, Daniel, Nahum, Zephaniah, Zechariah, Philippians, Colossians, Thessalonians).
### Changed
- **Rude words are never shown.** The speech engines sometimes turn music or Malayalam into rude English words; they are masked (`***`) on the screen, in logs and in exports (`lib/profanity.js`). Words used in scripture and sermons are left alone. The reference parser still sees the original text.
- **Help and the first-run tour** are rewritten in plain language: language list, Malayalam behaviour, how to enable and test Worship mode.
- **User Guide, README and Privacy** updated for the installer flow, both languages and Worship mode, with new screenshots.
### Fixed
- Malayalam English-engine nonsense no longer produces false English-Bible quote cards in Malayalam + English mode (about 16 per hour on a real service before).
- Packaging: `malayalam_asr.py` and the Malayalam downloader are included; the build checks the staged tree, reads the version from `package.json`, finds a Python with pip and survives a locked staging folder.

## [1.0.0-rc.3] - 2026-12-15 (Pre-Release)
### Added
- **In-app language selector** (`English` / `Malayalam + English (Beta)`) with persisted choice and missing-model status hint.
- **Clean release UI (`VV_RELEASE=1`):** Hides developer-only controls (manual test bar, About "Why not?" diagnostics toggle, Diagnose button, and internal engine badges) from live church operators.
- **Optional second Malayalam speech engine (SraVaani-1.0).** When `sherpa-onnx-sravaani-ml-ctc-int8` is installed (about 658 MB; `VV_SRAVAANI=0` turns it off) the Malayalam service decodes each utterance with both engines.
- **Updated About & Privacy docs** listing IndicConformer-ml and SraVaani-1.0 third-party licences and offline model behavior.
### Fixed
- **Wrong verse could be Auto-Presented when a preacher restates or changes a chapter.** "Open to Acts chapter 2." then "2 verse 38." now gives Acts 2:38 only; "John chapter 3." then "Thirteen verse four." gives John 13:4; a newer complete reference ("Turn to Psalm 5." then "Psalm 46 verse 1.") is never combined with the older chapter.
- **An invalid chapter no longer attaches to the previous book.** "Open to Romans chapter 18." followed by "8 verse 1." gives Romans 8:1, never a Psalms verse; "Hebrews chapter 53 verse 5" no longer falls back onto the old chapter.
- **Numbered books split across two utterances** ("first" then "Corinthians 13 verse 4") are still recognised, while a number ending one sentence is never glued onto the next book ("Genesis 1." then "John 3:16" is John, not 1 John).
- **Bare "verse N" is only Auto-Presented when the context is clear.** After a minute of silence, or straight after an uncued reference to a different book, it becomes an operator card instead.
- Reading verses in sequence ("Verse 6." then "Verse 7.") keeps resolving against the current chapter.

## [1.0.0-rc.2] - Unreleased (Pre-Release)
### Changed since rc.1
- All launchers, scripts and the native launcher use the **Voice Assist** name (`VoiceAssist.exe`, `Install/Start/Stop/Uninstall Voice Assist.bat`).
- Per-user data folder renamed to `%LOCALAPPDATA%\VoiceAssistForVerseVIEW\`. An existing `VerseVIEWListener` folder is moved across automatically on first launch, so models are not downloaded again.
- Public CI leak check now uses only generic patterns (secret formats, banned file types, file size).

### Added
- **RefParse v2** rolling slot-filling Bible reference decoder as the default release parser (`VV_RELEASE=1 -> parser=v2`), with `v1` kept behind `VV_PARSER=v1` for one release.
- **Native Windows launcher (`VoiceAssist.exe`)** replacing VBScript: zero console window, single-instance Mutex, Windows Job Object process cleanup, embedded icon.
- **Self-contained per-user Inno Setup installer (`Setup.exe`)** & Portable ZIP + `SHA256SUMS.txt`: bundles SHA-256-verified portable Node.js v22.14.0, embedded Python 3.12.10, and hash-checked wheels (`pip --require-hashes`); no admin rights or winget required.
- **Unified AudioSource abstraction** (`service/audio_sources.py`): Windows WASAPI-only Mic/Line-In capture (with native stereo support & 12× adaptive AGC for quiet laptop mics) + **Windows WASAPI Loopback** (no mic needed, live default-output rebind) + WAV file replay.
- **Automatic VerseVIEW language sync:** Reads your configured Primary and Secondary Bible versions directly from VerseVIEW 10/11 (`config.json` & `version.json`).
- **Live transcript display & WebVTT/SRT export** with final-only verse markers and 100% word preservation.
- **Supportability UI:** "Wrong verse" / "Missed" feedback buttons, one-click **Export Logs** (`.zip`, zero audio), visible Pass-1-only and non-English/Malayalam speech status badges, **About** modal with third-party licences, and **Check for Updates** link.
- **Localhost hardening:** Strict `Host` / `Origin` / `X-VV-Session-Token` validation and strict JSON Schema validation for Python↔Node↔UI IPC.
