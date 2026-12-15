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
- `sherpa-onnx-indicconformer-ml-int8` *(Experimental Malayalam, opt-in)*:
  - **Upstream weights:** `ai4bharat/indicconformer_stt_ml_hybrid_ctc_rnnt_large` — **MIT License**.
  - **AI4Bharat Hugging Face gated access terms (verified 2026-12-13):** Hugging Face displays the standard contact-sharing gate (*"You need to agree to share your contact information to access this model"* — sharing Hugging Face username/email with the authors for access tracking). It adds **no legal restrictions beyond MIT**.
  - **ONNX packaging:** `jeswinjestin/sherpa-onnx-nemo-ctc-indicconformer-malayalam` (**CC-BY-4.0**, crediting `sulabhkatiyar/indicconformer-120m-onnx` and `trysem/indicconformer-120m-onnx`). CC-BY-4.0 attribution and indication of changes carry through the chain.
  - **int8 build:** `akm9191/sherpa-onnx-indicconformer-ml-int8` pinned to commit `0ea74b1557da742520c68f0c9777bb4d0147c766` (MIT LICENSE, Malayalam 256-token slice, `subsampling_factor` 8→4 fix, dynamic int8 quantization).
  - **SHA-256 pins:** `model.int8.onnx` (`390b8f9e7092324d9da586829114db62f792e917d59e86e57771f058ff0d6733`, 137,677,591 bytes) and `tokens.txt` (`6b025c3055708763a952d21b73556ed02c9abd88cc706ff42e3cb94a984bdb88`, 2,823 bytes).
- `sherpa-onnx-sravaani-ml-ctc-int8` *(Optional second Malayalam engine, opt-in: `node scripts/download-malayalam-model.js --sravaani`)*:
  - **Upstream weights:** `ARTPARK-IISc/SraVaani-1.0` (SPIRE Lab / ARTPARK, IISc Bangalore) — **MIT License**.
  - **Packaging:** int8 encoder + `tokenizer.model` from `chrissmartin/sravaani-1.0-int8-onnx` (revision `f860704c4fc3fc6435cc975d2ccf306a6830691c`, MIT, dynamic int8 quantisation of the `killbanhar/sravaani-onnx` fp32 export) and the CTC head `ctc-sravaani.onnx` from the ARTPARK ONNX bundle. `scripts/build-sravaani-model.py` merges them into one NeMo-CTC ONNX file and writes `tokens.txt` (a derived work, hosted on our own release mirror).
  - **SHA-256 pins:** `model.int8.onnx` (`73f8150630391bbcb463270b7da9b9937f187c79847ac96a6bbf05e28360411a`, 658,095,319 bytes) and `tokens.txt` (`e1133fc9b001a038594b9f2e7424d517984d5f92ad36d4e509c0f6eeff2a3a0e`, 73,908 bytes).
  - **Evaluation:** see `docs/malayalam-model-evaluation.md`.

## Evaluation-Only Datasets (Out of Git, stored under `VV_BENCH_DIR`)
Never committed to git and never bundled into releases:
- **Google FLEURS (`ml_in` test split):**
  - **Source:** `https://huggingface.co/datasets/google/fleurs` (`data/ml_in/test.tsv` and `data/ml_in/audio/test.tar.gz`).
  - **Licence:** **CC-BY-4.0** (Conneau et al., *"FLEURS: Few-shot Learning Evaluation of Universal Representations of Speech"*).
  - **Use:** Evaluation-only benchmark for reproducing Malayalam WER, CER, RTF, and 4 E-core real-time latency. Cached locally outside git under `VV_BENCH_DIR`.
