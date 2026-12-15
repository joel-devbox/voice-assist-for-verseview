# Release Notes — Voice Assist for VerseVIEW `v1.0.0-rc.4` (Pre-Release)

> **Pre-Release Notice:** `v1.0.0-rc.4` is a public release candidate for real-world church testing. **Use it instead of `rc.3`**: the `rc.3` installer did not contain the Malayalam decoder, so *Malayalam + English* mode could not start.

## Download and install (no other software needed)
1. From the **Assets** below download **`VoiceAssist-for-VerseVIEW-1.0.0-rc.4-Setup.exe`** (and, to check it, `SHA256SUMS.txt`).
2. Run it. It installs for your user only (no administrator rights). Windows SmartScreen may say "Windows protected your PC" because the release candidates are not code-signed yet: click **More info → Run anyway**.
3. Leave both **model download** boxes ticked (English ~800 MB, Malayalam Beta ~760 MB; internet needed once; every file is SHA-256 verified). If you skip them or a download fails, the app offers a **Download** button with a progress bar when it first needs them.
4. You need **VerseVIEW 10 or 11** on the same PC (Tools → Remote Control enabled). Then follow the [User Guide](user-guide.md): connect, pick the language, **Start Listening**.

## What is new since `rc.3`
- **Self-contained install, fixed:** the Malayalam decoder is now in the installer; models download during setup or from inside the app.
- **Worship mode (experimental, off by default):** *About → Enable experimental Worship mode (songs)*. Follows the songs you scheduled in a VerseVIEW event and shows, or if you allow it switches to, the slide being sung. See [User Guide §8](user-guide.md#8-worship-mode-experimental-following-songs) for how to turn it on and test it, with screenshots.
- **Rude words are never shown:** words the speech engines mishear from music or noise appear as `***` on the screen, in logs and in exports.
- **Better Malayalam:** verses read aloud are matched against the Malayalam Bible (no more false English quote cards on Malayalam speech); more spoken book-name variants; run-together chapter words.
- **Clearer Help, tour and User Guide.**

## Known limitations
- **Beta:** Malayalam recognition and Worship mode. Book names and numbers spoken fast over music can be garbled; Worship mode was tested on recorded services, not yet on many live ones.
- **Unsigned binary:** Windows SmartScreen warning (see above). Verify the download against `SHA256SUMS.txt`.
- **Windows 10/11 (64-bit) only; VerseVIEW 10/11 required.** Recommended: quad-core CPU, 8 GB RAM, laptop on AC power (Malayalam mode needs about 1 GB more memory).
- Still to do before `v1.0.0`: measurement on an older church laptop and on AC power for long services, a Windows 10 install check, human-confirmed Malayalam accuracy figures, and code signing.

## Verification summary (`rc.4`)
- **Automated gates (all 9 pass):** `116/116` unit tests, `VV_RELEASE=1 → parser=v2`, `17/17` documented examples, `49/49` tuning corpus (`p99` under 1 ms), `360/360` adversarial positives, `0.0 / 10k` adversarial false positives (5 suites), `700/700` restated references with `0` wrong auto-presents, `0` invariant violations, real-time rough suite `5` files with `0` schema violations.
- **Installer:** built from the tagged commit, install-tested to a clean folder with a fresh data folder (bundled Node `v22.14.0` and Python `3.12.10`, release mode, in-app Malayalam model download from the published mirrors, a Malayalam recording transcribed in Latin letters, no diagnostic text sent in release mode).
- **Real recordings:** a 3 h 22 min Malayalam convention session was decoded end to end and analysed (verses announced and read aloud, songs found and followed); worship recordings of three songs showed no wrong-song switches. These are plausibility checks, not accuracy figures.
- **Release hygiene:** the export leak gate (private identifiers, forbidden patterns, third-party URLs) passes with `0` violations.
