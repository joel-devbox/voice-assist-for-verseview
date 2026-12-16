# Release Notes — Voice Assist for VerseVIEW `v1.0.0-rc.7` (Pre-Release)

> **Pre-Release Notice:** `v1.0.0-rc.7` is a public release candidate for real-world church testing. It follows `rc.6` and adds suggestion-only unscheduled Malayalam song detection to experimental Worship mode.

## Download and install (no other software needed)
1. From the **Assets** below download **`VoiceAssist-for-VerseVIEW-1.0.0-rc.7-Setup.exe`** (and `SHA256SUMS.txt` to check it) and run it. It installs for your user only (no administrator rights). Windows SmartScreen may say "Windows protected your PC" because the release candidates are not code-signed yet: click **More info → Run anyway**.
2. Leave both **model download** boxes ticked (English ~800 MB, Malayalam Beta ~760 MB; internet needed once). If you skip them, the app offers a **Download** button when it first needs them.
3. You need **VerseVIEW 10 or 11** on the same PC (Tools → Remote Control enabled). Then follow the [User Guide](https://github.com/joel-devbox/voice-assist-for-verseview/blob/v1.0.0-rc.7/docs/user-guide.md).

Already have `rc.6`? Just run the new Setup.exe; your models and settings are kept.

## What is new since `rc.6`
- **Unscheduled Malayalam song suggestions (experimental Worship mode).** When Worship mode is enabled (About → Enable experimental Worship mode) and no scheduled song is locked, the app searches the VerseVIEW Malayalam song library (~4,862 songs) using a fast consonant 4-gram index (~600 ms one-off setup when Worship mode starts, `< 1 ms` per utterance, zero CPU/memory when Worship mode is off).
- **Suggestion-only & safe against preaching, prayer, and tongues.** Unscheduled song matches appear as an amber dashed **"Unscheduled song heard"** banner with **Follow lyrics** (local dry-run lyrics in the right panel — never auto-presented to VerseVIEW) and **Dismiss**. Guardrails ignore worship interjections (`Hallelujah`, `Amen`, `Sthothram`, prayer prompts) and require a strong 3-utterance streak with a clear lead over the rest of the library (`0` false flags across ~5 hours of real sermons, prayer, and tongues).

## Known limitations
- **Beta:** Malayalam recognition and Worship mode. Loud full-choir/band mixes can still limit singing recognition; unscheduled song detection works best when vocals are clear for 2–3 lines.
- **Unsigned binary:** Windows SmartScreen warning (see above). Verify the download against `SHA256SUMS.txt`.
- **Windows 10/11 (64-bit) only; VerseVIEW 10/11 required.** Recommended: quad-core CPU, 8 GB RAM, laptop on AC power (Malayalam mode needs about 1 GB more memory).
- Still to do before `v1.0.0`: Windows 10 install check, human-confirmed Malayalam accuracy labels, and code signing.

## Verification summary (`rc.7`)
- **Automated gates:** All 9 release gates passed (`120/120` unit tests, release-parser gate, docs examples, tuning corpus, adversarial positives/negatives, restated references, sermon shadow invariants, and real-time rough suite).
- **Unscheduled song testing:** Identified real unscheduled Malayalam worship songs across live recordings with `0` false flags over ~5 hours of preaching, prayer, and tongues.
