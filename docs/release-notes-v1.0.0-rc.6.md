# Release Notes — Voice Assist for VerseVIEW `v1.0.0-rc.6` (Pre-Release)

> **Pre-Release Notice:** `v1.0.0-rc.6` is a public release candidate for real-world church testing. It follows `rc.5` with Malayalam accuracy and stale-context fixes validated on a full 86-minute church-laptop sermon test.

## Download and install (no other software needed)
1. From the **Assets** below download **`VoiceAssist-for-VerseVIEW-1.0.0-rc.6-Setup.exe`** (and `SHA256SUMS.txt` to check it) and run it. It installs for your user only (no administrator rights). Windows SmartScreen may say "Windows protected your PC" because the release candidates are not code-signed yet: click **More info → Run anyway**.
2. Leave both **model download** boxes ticked (English ~800 MB, Malayalam Beta ~760 MB; internet needed once). If you skip them, the app offers a **Download** button when it first needs them.
3. You need **VerseVIEW 10 or 11** on the same PC (Tools → Remote Control enabled). Then follow the [User Guide](https://github.com/joel-devbox/voice-assist-for-verseview/blob/v1.0.0-rc.6/docs/user-guide.md).

Already have `rc.5`? Just run the new Setup.exe; your models and settings are kept.

## What is new since `rc.5`
- **No more stale-book anchor hijacks during Malayalam sermons.** In Malayalam + English mode, phonetic English mis-hearings of Malayalam speech (such as hearing a stray book name with no chapter or verse) can no longer hijack the active book anchor for the rest of the sermon. Decayed anchors (>8 minutes old) now yield cleanly when a new explicit reference is spoken, and same-utterance explicit references suppress conflicting stale-anchor bare verses.
- **Better Malayalam + English book and phrasing recognition.** Recognises common English book names and ordinals spoken inside Malayalam speech (e.g. Deuteronomy, Corinthians, Samuel, Matthew, Romans, Hebrews, Revelation), garbled chapter words (`madhyaya`/`adhaya`), colloquial `"muthalaa"` ("starting from"), and numeric ranges.
- **Fewer false verse cards on Malayalam count words.** Malayalam numbers followed by `praavashyam` / `thavana` ("times") or time units (`varsham`, `divasam`, `aazhcha`, `maasam`, `manikkoor`) are no longer mistaken for verse numbers.
- **Dual-engine Malayalam reading suggestions.** When both Malayalam engines are installed, reading suggestions now check both transcripts with separate rolling buffers instead of discarding the shorter engine's text.

## Known limitations
- **Beta:** Malayalam recognition and Worship mode. Fast spoken Malayalam book names and numbers can still be garbled; reading suggestions help recover verses read aloud.
- **Unsigned binary:** Windows SmartScreen warning (see above). Verify the download against `SHA256SUMS.txt`.
- **Windows 10/11 (64-bit) only; VerseVIEW 10/11 required.** Recommended: quad-core CPU, 8 GB RAM, laptop on AC power (Malayalam mode needs about 1 GB more memory).
- Still to do before `v1.0.0`: Windows 10 install check, human-confirmed Malayalam accuracy labels, and code signing.

## Verification summary (`rc.6`)
- **Automated gates:** All 9 gates passed (`119/119` unit tests, release-parser gate, docs examples, tuning corpus `p99=1.59 ms`, adversarial positives `360/360`, adversarial negatives `0.0/10k`, restated references `700/700` with `0` wrong Auto-Presents, sermon shadow invariants `0`, real-time rough suite `5/5` files with `0` schema violations).
- **Church-laptop validation (`rc.5` baseline on Intel Core i5-10310U @ 1.70 GHz, 15.7 GB RAM):** 86.5-minute live loopback Malayalam sermon ran in real time with `p50 = 0.54 s`, `p95 = 0.82 s` decode lag and `0` dropped utterances; `rc.6` eliminates the stale-anchor wrong-book cards seen in that test (`0` wrong-book cards on full replay).
