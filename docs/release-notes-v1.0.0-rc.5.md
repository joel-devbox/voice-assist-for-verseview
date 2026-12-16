# Release Notes — Voice Assist for VerseVIEW `v1.0.0-rc.5` (Pre-Release)

> **Pre-Release Notice:** `v1.0.0-rc.5` is a public release candidate for real-world church testing. It follows `rc.4` after the first church-laptop test.

## Download and install (no other software needed)
1. From the **Assets** below download **`VoiceAssist-for-VerseVIEW-1.0.0-rc.5-Setup.exe`** (and `SHA256SUMS.txt` to check it) and run it. It installs for your user only (no administrator rights). Windows SmartScreen may say "Windows protected your PC" because the release candidates are not code-signed yet: click **More info → Run anyway**.
2. Leave both **model download** boxes ticked (English ~800 MB, Malayalam Beta ~760 MB; internet needed once). If you skip them, the app offers a **Download** button when it first needs them.
3. You need **VerseVIEW 10 or 11** on the same PC (Tools → Remote Control enabled). Then follow the [User Guide](https://github.com/joel-devbox/voice-assist-for-verseview/blob/v1.0.0-rc.5/docs/user-guide.md).

Already have `rc.4`? Just run the new Setup.exe; your models and settings are kept.

## What is new since `rc.4`
- **Verses read aloud are now suggested (Malayalam modes).** When the preacher reads a verse without announcing its reference, the app recognises the text against the Malayalam Bible and shows an amber dashed **"Heard being read"** card. Click **Present** to project it. It is never projected automatically and has no `Ctrl+1/2/3` shortcut. In a test on 27 labelled references from three Malayalam sermons, hits went from 8 to 14 (English + Malayalam mode); nearly all the additional cards were real verses.
- **No more English guesses while Malayalam is spoken.** In both Malayalam modes the grey live line says *Listening…* and the Malayalam text appears (in Latin letters) when the sentence ends, instead of nonsense English words.
- Rude words that the speech engines mishear are still always masked (`***`).

## Known limitations
- **Beta:** Malayalam recognition and Worship mode. Book names and numbers spoken fast in Malayalam can be garbled, so a reference that is only spoken (and not read) is often missed; low-quality audio makes it worse.
- **Unsigned binary:** Windows SmartScreen warning (see above). Verify the download against `SHA256SUMS.txt`.
- **Windows 10/11 (64-bit) only; VerseVIEW 10/11 required.** Recommended: quad-core CPU, 8 GB RAM, laptop on AC power (Malayalam mode needs about 1 GB more memory).
- Still to do before `v1.0.0`: measurement on an older church laptop and on AC power, a Windows 10 install check, human-confirmed Malayalam accuracy, and code signing.

## Verification summary (`rc.5`)
- **Automated gates:** see the CI result of this tag (unit tests, release-parser gate, leak and hygiene check, installer build).
- **Labelled-reference test:** 27 references in three Malayalam sermons (two of them only available as low-bitrate audio): 14 hits with reading suggestions, 8 without; Malayalam-only mode 12 / 5.
