# Release Notes — Voice Assist for VerseVIEW `v1.0.0-rc.14` (Pre-Release)

> **Battery Worship `hop=3.0s` Tier, Pre-Book Ordinal Psalm Fix & Release `altRoman` Logging** — Addresses all three findings from the `v1.0.0-rc.13` `i5-10310U` live-mic and battery Worship field tests.

## What's Fixed in `v1.0.0-rc.14`

- **Battery / thermally-throttled Worship `hop=3.0s` tier (`service/stream_asr.py`):**
  - Extended the adaptive Worship hop ladder from `(1.5, 2.0, 2.2, 2.6)` to `(1.5, 2.0, 2.2, 2.6, 3.0)` with tiered saturation hysteresis (`overSatStreak >= 4` at `K=2, dutyEma > 1.01`, or `qHighStreak >= 2`).
  - Raised the `uv_age_max` cap from `8.2 s` to `9.6 s` (remains `8.2 s` at `2.6 s` hop; `9.4 s` at `3.0 s` hop) and moved the thermal-pause gate to `eff_hop >= 2.95`.
  - Keeps AC power locked at `2.6 s` (`dutyEma = 0.93/0.95`), while stepping battery/throttled laptops cleanly to `3.0 s` to avoid steady queue drops and thermal pauses.
  - Verified offline on `Worship.m4a.mp4` (`K=2, hop=3.0 s, single_chunk_only=True`): `#2798` locked `96/96` (`firstT = 320.5 s`, `0` post-lock drops), `0/48` vamp FP, `0/97` prayer FP, `0` `uvFull`, `0` `staleSkip`.
- **Pre-book ordinal Psalm parsing (`lib/refparse/decoder.js`):**
  - Accepts bare verse ranges and lists directly after `<ordinal> BOOK` without requiring `verse`/`vaakyam` (e.g., `"24th psalm 2 to 3"` -> `Psalm 24:2-3`, `"100th psalm 2 to 4"` -> `Psalm 100:2-4`, Malayalam *irupaththi naalaam sangkeerththanam rantu thottu moonnu vare* -> `Psalm 24:2-3`, *nooraam sangkeerththanam rantu thottu naalu vare* -> `Psalm 100:2-4`).
  - Blocks bare-chapter `A3` and 2-token fuzzy `bTag` hijacks when a pre-book ordinal `>= 4` is present (`"100th psalm 2 3 to 4"` no longer falsely emits `Psalm 2:3-4`).
- **Release session JSONL Manglish `altRoman` logging (`lib/streamAsrManager.js`):**
  - Writes profanity-masked Manglish `altRoman` on `final` entries in `session-*.jsonl` even in release builds (`VV_RELEASE=1`), without altering UI events or schema, eliminating the diagnostic blind spot when Parakeet wins `text` on Malayalam speech.

## Verification
- Python: `test_ml_ref_spotter.py` 4/4, `test_ml_service_decode.py` 28/28 (including `step=6.0s` `single_chunk_only` test).
- Node (empty `%LOCALAPPDATA%`): 143/144 pass (0 fail, 1 skipped), `test:docs` 17/17 pass.
- See also [release-notes-v1.0.0-rc.13.md](release-notes-v1.0.0-rc.13.md) (pinned `models-en-1` mirror) and [release-notes-v1.0.0-rc.12.md](release-notes-v1.0.0-rc.12.md) (disable Windows Audio Enhancements / Dolby on WASAPI loopback for clean UVR).
