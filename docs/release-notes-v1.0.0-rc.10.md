# Release Notes — Voice Assist for VerseVIEW `v1.0.0-rc.10` (Pre-release)

> **Worship CTC Upgrade + Real-Church Bible Reference Safety & Confidence Calibration** — Replaces noisy raw-score worship tracking with closed-set Soft-Floor PMI + Batched Viterbi + Dual-Gate Z-Score/UVR HMM, enforces `autoPresentAllowed` in the UI, fixes Malayalam/bilingual false positives seen in full church services, and calibrates percentage marks against real church recordings.

## What's New & Fixed in `v1.0.0-rc.10`

### Worship Mode (Experimental, Opt-In — zero CPU/RAM when off)
- **Soft-Floor PMI + Batched Viterbi CTC scorer (`service/worship_ctc.py`, `service/worship_ctc_prior.json`):** Reuses the already-installed `IndicConformer-ml` (`model.int8.onnx`) via `onnxruntime==1.32.0` (no extra ASR download) with optional `UVR_MDXNET_1_9703.onnx` vocal separation.
  - Cold `set_songs(30)` dropped from `1,167 ms` to `82 ms` (`3 ms` warm from disk bias cache at `%LOCALAPPDATA%\VoiceAssistForVerseVIEW\cache\worship_ctc_bias.json`); per-hop Viterbi dropped from `176 ms` to `~9.4 ms`.
  - Runs bandpass CTC in parallel with UVR separation and adds EMA adaptive `hop_sec` (`4.0 s` base, up to `8.0 s` under sustained CPU load) to keep `i5-10310U`-class laptops inside budget.
- **2D Singing-vs-Speech & Unscheduled-Song Gate (`lib/songs/songCtcTracker.js`):**
  - Blocks spoken sermons, prayers, tongues, vamps, and unscheduled songs using UVR-vs-bandpass blank probability delta (`uvBlank - bpBlank >= 0.015`), clean-solo blank floor (`bpBlank >= 0.86`), and raw score-minus-bias floor (`lockRawMin: 1.35`).
  - Raises `blankMax` to `0.985` so heavy-reverb congregational singing tracks cleanly without dropping out.
  - Fixes pre-chorus backward jump dips when locked on Chorus before a stanza is visited.
- **Empirical Confidence Calibration:** Maps displayed Worship `%` from raw score-minus-bias (with mild z-score adjustment) instead of `z / 4.0`. Across 20 real church clips (10 positive songs + 10 negative speech/sermon/prayer/vamp/unscheduled-song clips): **10/10 songs locked**, **0/313 false locks**, **0 wrong-song switches**, and **94–100%** song accuracy across shown confidence bands (`88–98%` corresponds to `100.0%` song accuracy).

### Bible Reference Auto-Switching & Confidence Calibration
- **Enforced `autoPresentAllowed` in the UI (`public/app.js`):** Auto-Present now respects `contextEngine`'s `autoPresentAllowed !== false` flag (previously ignored by the frontend), preventing Malayalam-only, fuzzy, or context-only cards from auto-presenting when `mlAutoPresent` is off.
- **Malayalam & bilingual false-positive fixes:**
  - Removed the Latin `'for'` -> `4` entry from `TRANSLITERATED_EN_NUMBERS` (keeping Malayalam script), stopping `"Up for the"` + Pass-1 `"JUDE"` from triggering `Jude 1:4`.
  - Added Malayalam human/count nouns (`vanitha`, `sthree`, `purushan`, `vyakthi`, `sahodaran`, `manushyan`, `raathri`, etc.) to `ML_NON_BIBLE_UNITS` so phrases like `"randu vanithakale"` ("two women") do not parse as verse 2.
  - Guarded `explicit_single_ch` so latent/fuzzy single-chapter matches require direct adjacency or a verse keyword.
  - Guarded mixed-language fallback against latent English phonetic gibberish stitching onto short Malayalam fragments.
  - Suppressed stale-anchor `context_ch_vs` when the same utterance emits an explicit book, and deduped singleton hits covered by an emitted verse range on the same utterance.
  - Normalized run-together `aam-dhaaya` chapter endings (e.g., *pathinezhaamdhaaya* -> *17th chapter*).
  - Tightened `ml-service` English-track auto-present gating to block `context_next_verse` / `context_prev_verse` / context-anchor / low-margin / latent hits.
- **Calibrated Bible Reference Confidence Caps (`lib/refparse/scorer.js`):** Context-anchor matches cap at `85%`, latent/fuzzy/confusion matches cap at `82%`, and low-margin ties cap at `72%` (no longer displaying `94–98%` on ambiguous or anchor-inherited guesses).

### Packaging & Release Hygiene
- Fixed `scripts/export-release.ps1` to include `service/worship_ctc.py` and `service/worship_ctc_prior.json` in the public release export (previously bundled by `packaging/build.ps1` but missing from the export script).

## Known Limitations
- **Heavy-band exact slide tracking:** On very loud clapping/reverb congregational songs, song lock is reliable (`100%`) while exact slide recall can dip (~`46%` on one heavy-band 5.5 min song vs ~`98%` on cleaner recordings). Worship mode remains experimental and opt-in.
- **Distant church-mic ASR:** On reverberant full-service audio where speech recognition garbles book/chapter names, explicit reference detection misses those garbled lines; the Malayalam quote matcher rescues many of them as preview-only suggestions.
- **Hardware validation:** Real-time CPU budgets were benchmarked on an `i7-13800H` (including E-core affinity simulation) and silent WAV replay; testing on an actual `i5-10310U` church laptop with live mic/loopback remains open before GA.
