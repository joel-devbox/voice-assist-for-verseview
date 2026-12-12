# Data Sources & Provenance (`data/`)

The `data/` directory is excluded from git (`.gitignore`) so Bible databases are never committed to the repository.

## Required Files

| File | Purpose | Source / Provenance | How a Fresh Checkout Obtains It | Licence Status |
|---|---|---|---|---|
| `kjv.db` | English Bible text (King James Version) for verse lookup & Reading Follower | Copied from the local **VerseVIEW 10 / 11** installation (`%APPDATA%\VerseVIEW10\vvdata\bible\kjv.db`) | On startup, [bibleStore.js](../lib/bibleStore.js) automatically reads from `%APPDATA%\VerseVIEW10\vvdata\bible\kjv.db` (if VerseVIEW is installed) and caches a fast read-only copy in `%LOCALAPPDATA%\VoiceAssistForVerseVIEW\data\kjv.db`. | Public Domain (KJV 1769). |
| `municode.db` | Malayalam Unicode Bible text for dual-language operator preview cards | Copied from the local **VerseVIEW 10 / 11** installation (`%APPDATA%\VerseVIEW10\vvdata\bible\municode.db`) | Automatically copied on startup from `%APPDATA%\VerseVIEW10\vvdata\bible\municode.db` into `%LOCALAPPDATA%\VoiceAssistForVerseVIEW\data\municode.db` when VerseVIEW is installed. | **OPEN CHECK (#7):** Redistribution licence for `municode.db` must be verified before bundling or external distribution. At church runtime, reading it directly from the church laptop's existing VerseVIEW install avoids redistributing it. |
| `version.json` | VerseVIEW Bible version metadata & canonical English/Malayalam book names (e.g. `"Psalm"` for book 19) | Read directly from `%APPDATA%\VerseVIEW10\vvdata\bible\version.json` | Read on startup from the local VerseVIEW install; if absent, `bibleStore.js` falls back to the `configuration.booknames` table inside `kjv.db` / `municode.db`. | Local VerseVIEW install metadata (not redistributed). |

## Offline ASR Models (`%LOCALAPPDATA%\VoiceAssistForVerseVIEW\models\`)
Also excluded from git and stored on the local SSD:
- `sherpa-onnx-streaming-zipformer-en-2023-06-26` (Pass-1 streaming English ASR, Apache-2.0)
- `sherpa-onnx-nemo-parakeet-tdt-0.6b-v2-int8` (Pass-2 offline refinement ASR, CC-BY-4.0)
