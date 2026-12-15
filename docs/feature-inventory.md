# Feature Inventory — Voice Assist for VerseVIEW (Code Audit)

Generated directly from the codebase (`lib/refparse/`, `lib/contextEngine.js`, `public/index.html`, `public/app.js`, `server.js`, `service/`) before writing the User Guide and docs tests.

---

## 1. Voice Phrases & Decoder Templates (`lib/refparse/tagger.js`, `decoder.js`, `scorer.js`)

| Category | Code Template / Tag | Real Example(s) | Status | Notes |
|---|---|---|---|---|
| **Explicit references** | `explicit_book_ch_vs`, `explicit_ch_vs`, `book_ch_vs` | `"John 3:16"`, `"Turn to Romans chapter 8 verse 28"`, `"First Corinthians thirteen four"` | **Supported** | Also supports single-chapter books via `explicit_single_ch` (e.g., `"Jude verse 3"`, `"Philemon 6"`). |
| **Inverted explicit references** | `explicit_inverted` | `"verse 2 and 3 from chapter 1 of Esther"`, `"verse 16 of John chapter 3"` | **Supported** | Matches `KW_VERSE N [from/of] KW_CHAPTER M [of] BOOK`. |
| **Chapter-only references** | `CHAPTER_REF` (typed context event) | `"Turn to Psalm 23"`, `"Ruth chapter 1"`, `"Look at Romans chapter 8"` | **Supported** | Updates the context anchor (cued switches immediately; uncued ambiguous/confusion sets provisional anchor). Never invents a verse number. |
| **Book mentions** | `BOOK_MENTION` (typed context event) | `"the book of Ruth"`, `"the Psalms"`, `"Turn to 1 Kings"` | **Supported** | Sets book context and resets chapter to unknown (invariant: chapter never carries across a book change). |
| **Ranges & consecutive lists** | `KW_RANGE`, `KW_LIST` | `"John 3:16 to 18"`, `"verses 4 through 7"`, `"verses 4, 5 and 6"` | **Supported** | Consecutive lists (`4, 5 and 6`) collapse into a range (`4-6`) with clickable verse tiles. Non-consecutive lists (`4 and 6`, `4, 6, 8`) emit the starting verse (list tiles for non-consecutive verses are not shown — **Partial**). |
| **Ordinal + Book forms** | `CHAPTER_REF` / `explicit_book_ch_vs` | `"the 23rd Psalm"`, `"twenty-third Psalm verse 1"`, `"the first chapter of Ruth verse 16"` | **Supported** | Ordinals 1–3 before numbered books (`1 John`, `2 Kings`) remain book numbers unless `"chapter of"` follows. |
| **Voice navigation: `"next verse"`** | `NEXT_VERSE` → `context_next_verse` | `"next verse"` | **Supported** | Requires an active context anchor with both chapter and verse; advances by +1 if valid in `bibleStore`. |
| **Voice navigation: `"previous verse"`** | `PREV_VERSE` → `context_prev_verse` | `"previous verse"` | **Supported** | Requires an active context anchor with verse > 1; steps back by −1. |
| **Voice navigation: bare `"next"`** | *(none)* | `"next"` | **Not supported** | Intentionally omitted so ordinary speech (*"next week"*, *"next point"*) does not false-trigger. |
| **Voice navigation: `"go back"`** | *(none as NAV; `"go back to"` is `CUE`)* | `"go back"` | **Not supported** | Not a voice NAV command. Use `"previous verse"` to step back 1 verse, `"go back to <Book>"` to switch books, or click the UI **Back to …** button. |
| **Range continuations** | `context_range_upgrade` | `"John 3:16"` → *(pause)* → `"to 18"` / `"and verse 29"` | **Supported** | Upgrades the recently emitted card in place within the rolling 12 s window. |
| **Context-only `"verse N"`** | `context_verse`, `context_ch_vs`, `context_inverted` | `"verse 12"`, `"jump down to verse 17"`, `"chapter 5 verse 1"`, `"verses 16 to 17 from chapter 1"` | **Supported** | Resolves against the active context anchor. Never emits if chapter is unknown. |
| **Cues** | `CUE` (`CUE_PHRASES` in `tagger.js`) | `"turn to"`, `"look at"`, `"book of"`, `"open your bibles to"`, `"read from"`, `"go back to"`, `"says in"`, `"found in"` | **Supported** | Adds `+0.55` cue bonus in `scorer.js` and allows immediate anchor switch on `CHAPTER_REF`. |
| **Live Reading Follower** | `reading_follower` (`contextEngine.js`) | Reading scripture aloud from the active chapter | **Supported** | Matches spoken words against verses in the active chapter when **Follow Reading** is checked. |
| **Malayalam text forms** | `lib/refparse/malayalam.js`, `lib/refparse/*` | `"yohannan munnam adhyayam pathinaram vakyam"`, a Malayalam sentence with the English book name, run-together `anjchaamadhaayam` | **Supported (Beta)** | In **Malayalam + English (Beta)** mode two Malayalam speech engines (IndicConformer-ml, SraVaani) run next to the English engine; 66 books with spoken variants, chillu normalisation, Malayalam numbers 1-176. Malayalam cards are never auto-presented. Quality is limited by the speech engines on fast speech over music. |

---

## 2. UI Features & Controls (`public/index.html`, `public/app.js`, `server.js`)

| UI Feature | Implementation | Status | Exact Behaviour |
|---|---|---|---|
| **Provisional (outlined) vs Confirmed cards** | `renderVerseQueue()` in `public/app.js` | **Supported** | Pass-1 speculative matches render as dashed/outlined `.provisional` cards with `Present` disabled; Pass-2 finals replace them as solid `.confirmed` cards. Provisional cards **never** trigger Auto-Present or `Ctrl+1/2/3`. |
| **Auto-Present (≥80%)** | `public/app.js:483` + `lib/refparse/scorer.js:131` | **Supported** | Fires **only** when toggle is checked **and** `eventType === 'confirmed'` **and** `confidence >= 0.80`. In `scorer.js`, `confidence = clamp(0.65, 0.98, 0.55 + (score - 2.35) * 0.25)`, so `score >= 3.35` reaches `≥ 80%`. |
| **Range tiles (`v.1` / `v.2`, `<` `>`)** | `.verse-pill`, `.verse-step-btn` in `public/app.js` | **Supported** | Shown whenever a confirmed card covers a multi-verse range (`verseEnd > verse`). Clicking a tile or `<` / `>` updates the card preview and immediately presents that single verse to VerseVIEW. |
| **Keyboard shortcuts** | `keydown` handler in `public/app.js:763` | **Supported** | `Ctrl+1` / `Ctrl+2` / `Ctrl+3` present the 1st/2nd/3rd confirmed card. `←` / `→` arrows step backward/forward through the top range card's verse tiles (ignored while typing in an input field). |
| **Context badge, `Pin Anchor`, `Back to …`, `Reset`** | `#contextBadge`, `#pinContextBtn`, `#prevContextBtn`, `#clearContextBtn` | **Supported** | Shows active anchor. Brief side references stay provisional so main anchor is preserved. `Pin Anchor` locks the current chapter; `Back to …` returns to the previous anchor; `Reset` clears context. |
| **Live Preview** | `#speculativePreviewToggle` (on by default) | **Supported** | Enables fast Pass-1 preview cards; auto-pauses when `clipsPerMin > 10`, `snrDb < 8 dB`, or rolling flip rate > 10%. |
| **Follow Reading** | `#followReadingToggle` (on by default) | **Supported** | Enables verse-by-verse reading follower in the active chapter. |
| **Smart Deduplication** | `smartDedupe: true` default in `contextEngine.js` | **Supported** | Suppresses a repeat only if that verse is currently live in VerseVIEW or is the top card in the queue; otherwise shows it again. (API setting; no separate UI checkbox in v1.0.) |
| **`Why not?` trace** | `#whyNotToggle` | **Supported** | Shows top 3 rejected hypotheses per utterance with rounded scores and exact rejection reason (e.g., `non_bible_unit_after_num`, `below_threshold`). |
| **Feedback (`Wrong verse` / `Missed`)** | `POST /api/feedback`, `lib/supportLogs.js` | **Supported** | Appends structured JSONL record to `%LOCALAPPDATA%\VoiceAssistForVerseVIEW\logs\feedback.jsonl` (zero audio). |
| **Export Logs (`.zip`)** | `#exportLogsBtn`, `POST /api/export-logs` | **Supported** | Bundles `diagnostics.json` + recent `.jsonl` logs into a `.zip` in `%LOCALAPPDATA%\VoiceAssistForVerseVIEW\exports\` (zero audio). |
| **Export VTT / Export SRT** | `#exportVttBtn`, `#exportSrtBtn`, `POST /api/export` | **Supported** | Saves joined transcript with final `[Book Ch:Vs]` markers to `%LOCALAPPDATA%\VoiceAssistForVerseVIEW\exports\`. |
| **Audio sources** | `#audioDevice`, `service/audio_sources.py` | **Supported** | Windows WASAPI Mic / Line-In + zero-mic **WASAPI Loopback** (`pyaudiowpatch`). |
| **Status badges** | `#powerWarnBadge`, `#nonEngBadge` (`#pass1OnlyBadge`, `#engineBadge` are developer-only) | **Supported** | Warns when running on battery and when non-English speech is detected in English mode. The engine and `Pass-1 only` badges, the typed Detect box and the *Why not?* toggle are hidden in release builds (`VV_RELEASE=1`) and only shown in development builds. |
| **About & Check for Updates** | `#aboutBtn`, `#aboutModal`, `#checkUpdatesLink` | **Supported** | Shows version, parser (`v2`), detected VerseVIEW Bible versions, licences (Apache-2.0, CC-BY-4.0), and opens the GitHub Releases page in the browser (zero background network calls). |
| **VerseVIEW Screen Bar** | `Prev Verse`, `Next Verse`, `Blank`, `Logo`, `Theme` | **Supported** | Sends remote control actions directly to VerseVIEW HTTP API (`POST /api/verseview/control`). |
| **In-app `?` Help & First-Run Tour** | `#helpBtn`, `#helpModal`, `#tourOverlay` | **Supported** | Added in this branch; reads examples from `test/docs-examples.json` via `GET /api/help-examples`. |
| **Language list** | `#languageSelect`, `POST /api/settings` | **Supported** | *English* or *Malayalam + English (Beta)*; the choice is remembered. |
| **Model download banner** | `#modelBanner`, `POST /api/models/install`, `lib/modelInstaller.js` | **Supported** | Shown only when a speech model is missing: **Download** with a progress bar, **Retry** on failure; downloads are SHA-256 verified (`lib/modelDownload.js`). The Setup.exe does the same at install time. |
| **Worship mode (experimental)** | `#worshipEnableToggle` (About), `#worshipBar`, `public/worship.js`, `lib/songs/*`, `POST /api/worship/*` | **Experimental** | Off by default. Follows the songs of a chosen VerseVIEW event, shows song/slide tiles, and optionally switches slides (`command=54`). Pauses on **Ctrl+Shift+Space** or when the VerseVIEW screen is closed/blanked. Bible detection pauses while it runs. See the User Guide, section 8. |
| **Profanity masking** | `lib/profanity.js` | **Supported** | Rude words mis-heard by the speech engines are shown, logged and exported as `***`; scripture words (hell, ass, whore, bastard, damned...) are not touched; parsing uses the original text. |

---

## 3. Audit Findings & Naming Hygiene

- **Reachability / Dead code:** No unreachable UI controls found. Non-consecutive verse lists (e.g., `"verses 4 and 6"`) currently emit the first verse only rather than multi-tile chips; documented accurately as **Partial** above rather than over-promised.
- **Old product strings found and updated to `"Voice Assist for VerseVIEW"`:**
  - `server.js:193` (`Shutting down ...`) and `server.js:342` (startup console log) — updated.
  - `public/app.js:707` (stopped screen heading) — updated.
  - `lib/protocolValidator.js:104` (protocol mismatch error message) — updated.
  - `service/audio_sources.py:3` and `service/stream_asr.py:2` (file docstrings) — updated.
- **Data folder:**
  - `%LOCALAPPDATA%\VoiceAssistForVerseVIEW\` (runtime data/models/logs/exports folder). Builds before rc.2 used `%LOCALAPPDATA%\VerseVIEWListener\` (legacy name); it is moved to the new name automatically on first launch, so models are not downloaded again. All user-facing binaries, scripts (`VoiceAssist.exe`, `Install/Start/Stop/Uninstall Voice Assist.bat`), shortcuts, window titles, About box, and installer branding use **Voice Assist for VerseVIEW**.
