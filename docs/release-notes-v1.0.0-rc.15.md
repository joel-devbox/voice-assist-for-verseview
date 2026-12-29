# Release Notes — Voice Assist for VerseVIEW `v1.0.0-rc.15` (Pre-Release)

> **Dec 27 Service Improvements & Default Setup Upgrade** — Regularizes short-slide Worship CTC noise, fixes live/WAV SraVaani parity and `1.0 s` overlap, improves Malayalam Bible reference parsing and QuoteMatcher precision, widens Q+Q fusion to `45 s`, adds bidirectional Psalm spotting, and installs English + both Malayalam models + Worship Vocal Isolation by default.

## What's New & Fixed in `v1.0.0-rc.15`

### Worship Mode (`twoLines=true` & `std`)
- **Short-slide CTC variance regularization (`service/worship_ctc.py`, `lib/songs/songCtcTracker.js`):** Emits per-slide `tokLen` and shrinks positive excess score by `sqrt(max(4, tokLen) / 24)` when `tokLen < 24` (exact `1.0` no-op for normal slides `>= 24` tokens). Eliminated 1-line orphan slide hijacks on Dec 27 `twoLines=true` (`Song 1` wrong-song switches `5 -> 0`, `Song 2` rescued `0% -> 39.5%`, `Song 5` stanza-exact `18.1% -> 32.4%`, `0/239` hard-negative FP).

### Speech Engine Parity & Overlap
- **SraVaani (`altText2`) preserved when English is empty (`service/stream_asr.py`):** Prevents silent drop of SraVaani Malayalam text in WAV replay parity with live standby and fixes `lang` attribution when Parakeet returns empty text.
- **Widened `cap_8s_split` overlap (`service/stream_asr.py`):** Increased forced-split overlap from `0.4 s` to `1.0 s` across ML-only, `ml-service` WAV, and `ml-service` live standby loops.

### Malayalam Bible Reference Parser & Quote Precision
- **New Dec 27 spoken Malayalam forms (`lib/refparse/malayalam.js`, `lib/refparse/normalize.js`):**
  - Added *joon* / *juun* as numbered-book-only aliases (`1/2/3 John`; never bare month "June"), *yashaya* (Isaiah), *samgeeththa* (Psalms, distinct from *sangeetham*="music"), and *madhaaya* (chapter normalization).
  - Supported dropped-`i` possessives (`-nre` / consonant+`-re`), locatives `-il` / `-ilum` on cardinals `>= 2` (preventing *ettil* from fuzzy-matching Ezekiel), and context-safe lone `-um` numbers (`>= 10` or after possessive chapter).
- **QuoteMatcher precision guards (`lib/refparse/quoteMatcher.js`, `lib/contextEngine.js`):**
  - Active-chapter far jumps (`v < contextVerse - 3 || v > contextVerse + 8`) now require `>= 3` matched words and `score >= 1.90`, blocking weak backward jumps (e.g., `1 Cor 11:3`).
  - Clears per-language quote join buffer on cross-chapter `whole_bible` hits.
  - Tightens English `whole_bible` fallback during active Malayalam sessions (`>= 60%` of recent `>= 4` finals) when `mlAlts` is empty, blocking Parakeet EN hallucinations (e.g., `John 16:7`).
- **45 s Q+Q fusion & bidirectional Psalm spotter (`lib/streamAsrManager.js`, `service/ml_ref_spotter.py`):**
  - Widened Q+Q fusion window from `30 s` to `45 s`.
  - Checks post-*sankeerthanam* window when pre-window is weak (`< 3.5`), rescuing `Psalm 73:27` (`5/5` exact Book+Chapter on Dec 27 replay).

### Installer & In-App Model Setup
- **Default offline models (`packaging/installer.iss`):** Removed `checkedonce` from all three model tasks and changed **Worship Vocal Isolation (~30 MB)** to checked by default alongside English (~800 MB) and Malayalam (~760 MB, IndicConformer + SraVaani), so upgrades no longer silently skip missing models.
- **In-app missing-model prompts (`public/app.js`, `public/index.html`, `public/worship.js`):**
  - Malayalam top banner now checks `!mlInstalled || !svInstalled` (targeted ~660 MB prompt when only SraVaani is missing).
  - Added a one-click **Download Worship model (~30 MB)** button in the Worship bar whenever `vocalInstalled` is false, and fixed live `status` forwarding to `worshipUi`.
- **Experimental Malayalam reference spotter toggle (`public/index.html`, `public/app.js`, `server.js`, `lib/streamAsrManager.js`):** Added **Enable experimental Malayalam reference spotter (beta)** in **About** (default **off**), passing `VV_ML_REF_SPOTTER` cleanly on engine restart.

## Verification
- Unit tests, docs examples (`17/17`), Python unit tests (`34/34`), and full release gate suite (`npm run gates`) run prior to tagging.
- Verified Dec 27 Worship CTC `K=2`, live log replay (`1,566` finals), and end-to-end sermon WAV windows (`53–61 m`, `64–71 m`).
- Browser-verified desktop and narrow layout, About modal toggle (unchecked by default), and Worship bar rendering with zero console errors.
