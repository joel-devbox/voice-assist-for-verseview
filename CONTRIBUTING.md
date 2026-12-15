# Contributing to Voice Assist for VerseVIEW

Thank you for your interest in **Voice Assist for VerseVIEW**!

## Reporting Issues (Welcome!)
- **Wrong verse or missed reference?** Use the **"Wrong verse detected"** issue template and attach the zip from **Export Logs** (it contains text diagnostics only — no audio).
- **Installation or startup issue?** Use the **"Won't start"** issue template with your Windows version, CPU/RAM, and the error text.

## Pull Requests (By Arrangement)
To avoid wasted effort on conflicting designs or unverified parser patches, please **open an issue first** to discuss any proposed change before submitting a Pull Request.

### Development Guidelines
- Parser fixes should start with a text-level regression fixture in `test/corpus/fixtures.json` (prefer data/lexicon/confusion updates over phrase-specific code branches).
- All changes must keep `npm test` and `npm run test:docs` (unit tests, docs examples, security tests, schema tests, and invariants) passing at 100%.
- Never commit Bible databases (`*.db`), audio recordings (`*.wav`), model files (`*.onnx`), `.env*`, or personal session logs (`*.jsonl`).
- **Private benchmark data (`VV_BENCH_DIR`):** Local audio benchmarks and caches live outside git. By default they are read from `%LOCALAPPDATA%\VoiceAssistForVerseVIEW`, or you can set the `VV_BENCH_DIR` environment variable to any local folder outside the repository (for example `C:\VoiceAssist-bench`).
