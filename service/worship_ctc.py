"""
Closed-set PMI-Viterbi CTC worship song scorer for Voice Assist for VerseVIEW.

Uses IndicConformer-ml's existing model.int8.onnx (257-token CTC logprobs, zero extra
acoustic-model download) via onnxruntime to score scheduled Malayalam song slides directly,
plus produces a greedy Malayalam transcript from the SAME forward pass (zero extra ASR cost).

Zero CPU and RAM impact when Worship mode is off: onnxruntime and model.int8.onnx are
lazy-loaded only when Worship mode starts with Malayalam scheduled songs.
"""
import hashlib
import json
import os
import re
import sys
import time
import numpy as np

SAMPLE_RATE = 16000
BLANK_ID = 256
_NON_ML_RE = re.compile(r"[^\u0D00-\u0D7F\s]")
_SPACE_RE = re.compile(r"\s+")

# Tight Malayalam phonetic equivalence: folds aspirated/voiced consonant pairs and
# short/long vowel signs while keeping vowel identity distinct (best across Dec 20 ablations).
TIGHT_MAP = str.maketrans({
    "ഖ": "ക", "ഗ": "ക", "ഘ": "ക",
    "ഛ": "ച", "ജ": "ച", "ഝ": "ച",
    "ഠ": "ട", "ഡ": "ട", "ഢ": "ട",
    "ഥ": "ത", "ദ": "ത", "ധ": "ത",
    "ഫ": "പ", "ബ": "പ", "ഭ": "പ",
    "ശ": "സ", "ഷ": "സ",
    "ീ": "ി", "ൂ": "ു", "േ": "െ", "ോ": "ൊ",
    "ആ": "അ", "ഈ": "ഇ", "ഊ": "ഉ", "ഏ": "എ", "ഓ": "ഒ",
})


def _hz_to_mel(f):
    f_sp = 200.0 / 3.0
    m0 = 1000.0 / f_sp
    ls = np.log(6.4) / 27.0
    f = np.asarray(f, dtype=np.float64)
    return np.where(f >= 1000.0, m0 + np.log(np.maximum(f, 1e-10) / 1000.0) / ls, f / f_sp)


def _mel_to_hz(m):
    f_sp = 200.0 / 3.0
    m0 = 1000.0 / f_sp
    ls = np.log(6.4) / 27.0
    m = np.asarray(m, dtype=np.float64)
    return np.where(m >= m0, 1000.0 * np.exp(ls * (m - m0)), f_sp * m)


def _build_slaney_filterbank():
    hz = _mel_to_hz(np.linspace(_hz_to_mel(0.0), _hz_to_mel(8000.0), 82))
    ff = np.linspace(0.0, 8000.0, 257)
    fb = np.zeros((80, 257), dtype=np.float64)
    df = np.diff(hz)
    for i in range(80):
        fb[i] = np.maximum(0.0, np.minimum((ff - hz[i]) / df[i], (hz[i + 2] - ff) / df[i + 1]))
    return (fb * (2.0 / (hz[2:82] - hz[:80]))[:, None]).astype(np.float32)


_MEL_FB = _build_slaney_filterbank()
_HANN_400 = np.hanning(400).astype(np.float32)
_WIN_512 = np.zeros(512, dtype=np.float32)
_WIN_512[56:456] = _HANN_400


def compute_nemo_mel(wav):
    """NeMo per-feature normalized 80-bin Slaney log-mel matching IndicConformer-ml."""
    x = np.asarray(wav, dtype=np.float32)
    if len(x) < 512:
        x = np.pad(x, (0, 512 - len(x)))
    xp = np.empty_like(x)
    xp[0] = x[0]
    xp[1:] = x[1:] - 0.97 * x[:-1]
    xp = np.pad(xp, (256, 256), mode="reflect")
    nf = 1 + (len(xp) - 512) // 160
    fr = np.lib.stride_tricks.as_strided(
        xp, (nf, 512), (xp.strides[0] * 160, xp.strides[0])
    ).copy()
    sp = np.fft.rfft(fr * _WIN_512, n=512, axis=1)
    lm = np.log(((sp.real ** 2 + sp.imag ** 2) @ _MEL_FB.T) + 2.0 ** -24).T
    norm = (lm - lm.mean(1, keepdims=True)) / (lm.std(1, keepdims=True) + 1e-5)
    return norm[None].astype(np.float32), np.array([nf], dtype=np.int64)


def is_ort_available():
    try:
        import onnxruntime  # noqa: F401
        return True
    except Exception:
        return False


def default_ml_model_dir():
    local = os.environ.get("LOCALAPPDATA", "")
    return os.path.join(local, "VoiceAssistForVerseVIEW", "models", "sherpa-onnx-indicconformer-ml-int8")


def default_prior_path():
    return os.path.join(os.path.dirname(os.path.abspath(__file__)), "worship_ctc_prior.json")


def default_bias_cache_path():
    local = os.environ.get("LOCALAPPDATA", "")
    if not local:
        return None
    return os.path.join(local, "VoiceAssistForVerseVIEW", "cache", "worship_ctc_bias.json")


def compute_soft_pmi(logprobs, eps=1e-3):
    """Soft-floor PMI: log(P + eps) - mean_t(log(P + eps)).

    Eliminates noisy tail swings (-18 vs -12 logprobs) under heavy clapping/UVR blanking
    while still removing high-frequency common-token prior bias.
    """
    v = np.log(np.exp(np.asarray(logprobs, dtype=np.float32)) + np.float32(eps))
    return v - v.mean(axis=0, keepdims=True)


def _recency_ramp(T, alpha=1.0):
    """Normalized exponential recency ramp (mean=1.0) favoring newest CTC frames."""
    if T <= 1 or alpha <= 0.0:
        return None
    tau = np.arange(T, dtype=np.float32)
    w = np.exp(-np.float32(alpha) * (np.float32(T - 1) - tau) / np.float32(T - 1))
    return (w / np.mean(w)).astype(np.float32)[:, None]


def compute_var_db(raw_wav, uv_raw_wav, sr=SAMPLE_RATE, tail_sec=2.0):
    """Vocal-to-accompaniment ratio (dB) over 100-4500 Hz using residual a(t) = x(t) - v(t).

    Requires un-normalized raw UVR vocal stem on the same amplitude scale as raw_wav.
    Dry solo singing typically scores +10..+20 dB; spoken reading mangled by UVR drops below -15 dB.
    """
    if raw_wav is None or uv_raw_wav is None:
        return None
    n_tot = min(len(raw_wav), len(uv_raw_wav))
    if n_tot < sr:
        return None
    n_tail = min(n_tot, max(sr, int(round(tail_sec * sr))))
    x = np.asarray(raw_wav[-n_tail:], dtype=np.float32)
    v = np.asarray(uv_raw_wav[-n_tail:], dtype=np.float32)
    freqs = np.fft.rfftfreq(n_tail, 1.0 / sr)
    filt = (
        (1.0 / np.sqrt(1.0 + (100.0 / np.maximum(freqs, 1.0)) ** 6))
        * (1.0 / np.sqrt(1.0 + (freqs / 4500.0) ** 6))
    ).astype(np.float32)
    xb = np.fft.irfft(np.fft.rfft(x) * filt, n=n_tail)
    vb = np.fft.irfft(np.fft.rfft(v) * filt, n=n_tail)
    ab = xb - vb
    return float(10.0 * np.log10((np.mean(vb * vb) + 1e-10) / (np.mean(ab * ab) + 1e-10)))


def batch_viterbi_scores(em_tok, batch, stay_pen=0.15, onset_boost=1.0):
    """Grouped vectorized subsequence Viterbi matching viterbi_subseq_pmi() across all sequences at once."""
    T = em_tok.shape[0]
    Q = batch["Q"]
    L_max = batch["L_max"]
    lens = batch["lens"]
    grp_list = batch["grp_list"]
    if Q == 0:
        return np.zeros(0, dtype=np.float32)
    gp = np.empty((T, len(grp_list)), dtype=np.float32)
    for i, grp in enumerate(grp_list):
        if len(grp) == 1:
            gp[:, i] = em_tok[:, grp[0]]
        else:
            gp[:, i] = em_tok[:, grp].max(axis=1)
    em = gp[:, batch["gidx"]]
    if onset_boost != 1.0:
        w = np.ones((Q, L_max), dtype=np.float32)
        den = np.zeros(Q, dtype=np.float32)
        for q, L in enumerate(lens):
            w[q, :max(1, int(round(int(L) * 0.30)))] = np.float32(onset_boost)
            den[q] = float(w[q, :int(L)].sum())
        em *= w[None, :, :]
    else:
        den = lens.astype(np.float32)
    dp = np.full((Q, L_max), -1e9, dtype=np.float32)
    ndp = np.empty_like(dp)
    best = np.full(Q, -1e9, dtype=np.float32)
    qa = np.arange(Q, dtype=np.int32)
    last_idx = lens - 1
    sp = np.float32(stay_pen)
    for t in range(T):
        e = em[t]
        np.subtract(dp, sp, out=ndp)
        np.maximum(ndp[:, 0], e[:, 0], out=ndp[:, 0])
        np.maximum(dp[:, :-1] + e[:, 1:], ndp[:, 1:], out=ndp[:, 1:])
        dp, ndp = ndp, dp
        np.maximum(best, dp[qa, last_idx], out=best)
    out = best / den
    out[T < lens] = -1e9
    return out


def aggregate_slide_scores(seq_scores, slides, mode="mean"):
    out = np.empty(len(slides), dtype=np.float32)
    for i, sl in enumerate(slides):
        if mode == "full":
            out[i] = seq_scores[sl["fg_idx"]]
        elif mode == "mean":
            total = float(seq_scores[sl["fg_idx"]])
            n = 1
            for j in sl["lg_idxs"]:
                total += float(seq_scores[j])
                n += 1
            out[i] = total / n
        else:
            v = float(seq_scores[sl["fg_idx"]])
            for j in sl["lg_idxs"]:
                sv = float(seq_scores[j])
                if sv > v:
                    v = sv
            out[i] = v
    return out


def greedy_decode_ctc(logprobs, id2t, blank_id=BLANK_ID):
    """Zero-cost greedy Malayalam transcript directly from CTC logprobs."""
    ids = np.argmax(logprobs, axis=1)
    out = []
    prev = -1
    for tid in ids:
        t = int(tid)
        if t != blank_id and t != prev:
            tok = id2t.get(t, "")
            if tok and not tok.startswith("<"):
                out.append(tok)
        prev = t
    if not out:
        return ""
    return _SPACE_RE.sub(" ", "".join(out).replace("\u2581", " ")).strip()


def viterbi_subseq_pmi(pmi, groups, stay_pen=0.15, onset_boost=1.4):
    """Monotone subsequence PMI-Viterbi alignment over tight phonetic equivalence groups."""
    T = pmi.shape[0]
    L = len(groups)
    if L == 0 or T < L:
        return -1e9
    em = np.empty((T, L), dtype=np.float32)
    for k, grp in enumerate(groups):
        if len(grp) == 1:
            em[:, k] = pmi[:, grp[0]]
        else:
            em[:, k] = pmi[:, grp].max(axis=1)
    if onset_boost != 1.0:
        w = np.ones(L, dtype=np.float32)
        w[:max(1, int(round(L * 0.30)))] = np.float32(onset_boost)
        em *= w[None, :]
        denom = float(w.sum())
    else:
        denom = float(L)
    dp = np.full(L, -1e9, dtype=np.float32)
    best = -1e9
    sp = np.float32(stay_pen)
    for t in range(T):
        e = em[t]
        ndp = dp - sp
        if e[0] > ndp[0]:
            ndp[0] = e[0]
        adv = dp[:-1] + e[1:]
        ndp[1:] = np.where(adv > ndp[1:], adv, ndp[1:])
        dp = ndp
        v = float(dp[L - 1])
        if v > best:
            best = v
    return best / denom


class WorshipCtcScorer:
    """Lazy-loaded IndicConformer-ml raw-logprob scorer for scheduled Malayalam Worship songs."""

    def __init__(self, model_dir=None, prior_path=None, threads=4, bias_cache_path=None):
        self.model_dir = model_dir or default_ml_model_dir()
        self.prior_path = prior_path or default_prior_path()
        self.bias_cache_path = default_bias_cache_path() if bias_cache_path is None else bias_cache_path
        self.threads = max(1, int(threads))
        self.sess = None
        self.id2t = {}
        self.t2i = {}
        self.eq = {}
        self.max_tok_len = 1
        self.syn_em = []
        self.syn_em_trk = []
        self._prior_sig = ""
        self._bias_cache = {}
        self._bias_cache_loaded = False
        self.songs = []       # prepared slide records
        self._batch = None    # grouped batched Viterbi arrays
        self._on_batch = None # onset-aligned 45% batch for trailing 3.5 s suffix Q
        self._songs_sig = ""
        self._stay_pen = 0.15
        self._onset_boost = 1.0
        self._eps = 1e-3
        self._trk_stay_pen = 0.05
        self._trk_eps = 5e-3
        self._trk_ramp_alpha = 1.0
        self._onset_frames = 88  # trailing 3.5 s @ 25 Hz
        self._agg_mode = "mean"
        self.last_load_stats = {}

    def load(self):
        if self.sess is not None:
            return True
        model_path = os.path.join(self.model_dir, "model.int8.onnx")
        tok_path = os.path.join(self.model_dir, "tokens.txt")
        if not (os.path.isfile(model_path) and os.path.isfile(tok_path)):
            return False
        t0 = time.perf_counter()
        try:
            import onnxruntime as ort
        except Exception as exc:
            sys.stderr.write(f"[worship-ctc] onnxruntime unavailable: {exc}\n")
            return False
        try:
            opts = ort.SessionOptions()
            opts.intra_op_num_threads = self.threads
            opts.inter_op_num_threads = 1
            try:
                opts.add_session_config_entry("session.intra_op.allow_spinning", "0")
            except Exception:
                pass
            self.sess = ort.InferenceSession(model_path, sess_options=opts, providers=["CPUExecutionProvider"])
            t1 = time.perf_counter()
            self._load_tokens(tok_path)
            t2 = time.perf_counter()
            self._load_prior_sig()
            self._load_bias_cache()
            t3 = time.perf_counter()
            self.last_load_stats = {
                "ortMs": round((t1 - t0) * 1000.0, 1),
                "tokensMs": round((t2 - t1) * 1000.0, 1),
                "cacheLoadMs": round((t3 - t2) * 1000.0, 1),
                "synMs": 0.0,
            }
            sys.stderr.write(
                f"[worship-ctc] loaded ORT={self.last_load_stats['ortMs']:.0f}ms "
                f"tokens={self.last_load_stats['tokensMs']:.0f}ms "
                f"cache={self.last_load_stats['cacheLoadMs']:.0f}ms "
                f"(entries={len(self._bias_cache)}, threads={self.threads})\n"
            )
            return True
        except Exception as exc:
            sys.stderr.write(f"[worship-ctc] Failed to load CTC session: {exc}\n")
            self.sess = None
            return False

    def _load_prior_sig(self):
        if not os.path.isfile(self.prior_path):
            self._prior_sig = ""
            return
        try:
            with open(self.prior_path, "rb") as f:
                raw = f.read()
            self._prior_sig = hashlib.sha256(raw).hexdigest()[:16]
        except Exception:
            self._prior_sig = ""

    def _load_bias_cache(self):
        if self._bias_cache_loaded or not self.bias_cache_path or not self._prior_sig:
            self._bias_cache_loaded = True
            return
        self._bias_cache_loaded = True
        if not os.path.isfile(self.bias_cache_path):
            return
        try:
            with open(self.bias_cache_path, encoding="utf-8") as f:
                data = json.load(f)
            if isinstance(data, dict) and data.get("version") == 2 and data.get("priorSig") == self._prior_sig:
                vals = data.get("biases")
                if isinstance(vals, dict):
                    self._bias_cache = {str(k): float(v) for k, v in vals.items() if isinstance(v, (int, float))}
        except Exception:
            self._bias_cache = {}

    def _save_bias_cache(self):
        if not self.bias_cache_path or not self._prior_sig:
            return
        try:
            os.makedirs(os.path.dirname(self.bias_cache_path), exist_ok=True)
            tmp = self.bias_cache_path + ".tmp"
            payload = {"version": 2, "priorSig": self._prior_sig, "biases": self._bias_cache}
            with open(tmp, "w", encoding="utf-8") as f:
                json.dump(payload, f)
            os.replace(tmp, self.bias_cache_path)
        except Exception:
            pass

    def _slide_cache_key(self, fg, lgs, stay_pen=None, eps=None, tag=""):
        sp = self._stay_pen if stay_pen is None else stay_pen
        ep = self._eps if eps is None else eps
        h = hashlib.sha256()
        h.update(f"{self._prior_sig}|{sp}|{self._onset_boost}|{ep}|{self._agg_mode}|{tag}".encode("ascii"))
        h.update(json.dumps([fg, lgs], separators=(",", ":")).encode("ascii"))
        return h.hexdigest()[:20]

    def _build_syn_cohort(self, seed=7, rho=0.65, n_clips=12, frames=288):
        """Generate vectorized AR(1) synthetic soft-PMI emissions from 4.7 KB summary stats (no audio)."""
        if self.syn_em and self.syn_em_trk:
            return 0.0
        if not os.path.isfile(self.prior_path):
            self.syn_em = []
            self.syn_em_trk = []
            return 0.0
        t0 = time.perf_counter()
        try:
            with open(self.prior_path, encoding="utf-8") as f:
                pr = json.load(f)
            mu = np.asarray(pr["mu"], dtype=np.float32)
            sd = np.asarray(pr["sd"], dtype=np.float32)
            if len(mu) != 257 or len(sd) != 257:
                self.syn_em = []
                self.syn_em_trk = []
                return 0.0
        except Exception as exc:
            sys.stderr.write(f"[worship-ctc] Could not read prior {self.prior_path}: {exc}\n")
            self.syn_em = []
            self.syn_em_trk = []
            return 0.0
        rng = np.random.default_rng(seed)
        s = float(np.sqrt(1.0 - rho * rho))
        eps = rng.normal(0.0, 1.0, size=(n_clips, frames, 257)).astype(np.float32)
        x = np.empty_like(eps)
        x[:, 0, :] = eps[:, 0, :]
        for t in range(1, frames):
            x[:, t, :] = rho * x[:, t - 1, :] + s * eps[:, t, :]
        raw = [mu[None, :] + sd[None, :] * x[k] for k in range(n_clips)]
        self.syn_em = [compute_soft_pmi(r, eps=self._eps) for r in raw]
        self.syn_em_trk = [compute_soft_pmi(r, eps=self._trk_eps) for r in raw]
        return (time.perf_counter() - t0) * 1000.0

    def _load_tokens(self, tok_path):
        id2t, t2i, eq = {}, {}, {}
        with open(tok_path, encoding="utf-8") as f:
            for line in f:
                parts = line.rstrip("\n").split(" ")
                if len(parts) == 2:
                    tid = int(parts[1])
                    tok = parts[0]
                    id2t[tid] = tok
                    t2i[tok] = tid
        for tid, tok in id2t.items():
            if tok.startswith("<"):
                continue
            k = tok.replace("\u2581", "").translate(TIGHT_MAP)
            if k:
                eq.setdefault(k, []).append(tid)
        self.id2t = id2t
        self.t2i = t2i
        self.eq = eq
        self.max_tok_len = max((len(t) for t in t2i if not t.startswith("<")), default=1)

    def _encode_text(self, txt):
        c = _SPACE_RE.sub(" ", _NON_ML_RE.sub(" ", txt or "")).strip()
        if not c:
            return []
        sp = "\u2581" + c.replace(" ", "\u2581")
        ids, i = [], 0
        ml = self.max_tok_len
        t2i = self.t2i
        while i < len(sp):
            for L in range(min(ml, len(sp) - i), 0, -1):
                tok = sp[i:i + L]
                if tok in t2i:
                    ids.append(t2i[tok])
                    i += L
                    break
            else:
                i += 1
        return ids

    def _to_groups(self, ids):
        return [
            self.eq.get(self.id2t[tid].replace("\u2581", "").translate(TIGHT_MAP), [tid])
            for tid in ids
        ]

    def _build_batch(self, records):
        if not records:
            return None
        grp_map = {}
        grp_list = []

        def gid(grp):
            k = tuple(grp)
            idx = grp_map.get(k)
            if idx is None:
                idx = len(grp_list)
                grp_map[k] = idx
                grp_list.append(grp)
            return idx

        seqs = []
        for rec in records:
            rec["fg_idx"] = len(seqs)
            seqs.append([gid(g) for g in rec["fg"]])
            lg_idxs = []
            for lg in rec["lgs"]:
                lg_idxs.append(len(seqs))
                seqs.append([gid(g) for g in lg])
            rec["lg_idxs"] = lg_idxs
        Q = len(seqs)
        L_max = max(len(s) for s in seqs)
        gidx = np.zeros((Q, L_max), dtype=np.int32)
        lens = np.array([len(s) for s in seqs], dtype=np.int32)
        for q, seq in enumerate(seqs):
            gidx[q, :len(seq)] = seq
        return {"Q": Q, "L_max": L_max, "gidx": gidx, "lens": lens, "grp_list": grp_list}

    def _build_onset_batch(self, records):
        if not records:
            return None
        grp_map = {}
        grp_list = []

        def gid(grp):
            k = tuple(grp)
            idx = grp_map.get(k)
            if idx is None:
                idx = len(grp_list)
                grp_map[k] = idx
                grp_list.append(grp)
            return idx

        seqs = []
        for rec in records:
            rec["on_idx"] = len(seqs)
            fg = rec["on_fg"]
            seqs.append([gid(g) for g in fg])
        Q = len(seqs)
        L_max = max(len(s) for s in seqs)
        gidx = np.zeros((Q, L_max), dtype=np.int32)
        lens = np.array([len(s) for s in seqs], dtype=np.int32)
        for q, seq in enumerate(seqs):
            gidx[q, :len(seq)] = seq
        return {"Q": Q, "L_max": L_max, "gidx": gidx, "lens": lens, "grp_list": grp_list}

    def set_songs(self, raw_songs):
        """Prepare token groups and cached synthetic per-slide bias once per Worship event load."""
        if not raw_songs:
            self.songs = []
            self._batch = None
            self._on_batch = None
            self._songs_sig = ""
            return 0
        sig = json.dumps(raw_songs, ensure_ascii=False, sort_keys=True)
        if sig == self._songs_sig:
            return len(self.songs)
        if not self.load():
            return 0
        t0 = time.perf_counter()
        prepared = []
        missing = []
        cache_hits = 0
        for s_idx, song in enumerate(raw_songs):
            slides_in = song.get("slides") or []
            for sl in slides_in:
                ml_text = sl.get("mlText") or sl.get("text") or ""
                lines_in = sl.get("mlLines") or sl.get("lines") or []
                ft = self._encode_text(ml_text)
                if len(ft) < 6:
                    continue
                lt = [self._encode_text(ln) for ln in lines_in]
                lt = [x for x in lt if len(x) >= 6]
                fg = self._to_groups(ft)
                lgs = [self._to_groups(x) for x in lt]
                on_fg = fg[:max(5, int(round(len(fg) * 0.45)))]
                ckey = self._slide_cache_key(fg, lgs)
                tkey = self._slide_cache_key(fg, lgs, stay_pen=self._trk_stay_pen, eps=self._trk_eps)
                okey = self._slide_cache_key(on_fg, [], stay_pen=self._stay_pen, eps=self._eps, tag="on88")
                rec = {
                    "song": int(s_idx),
                    "slide": int(sl.get("index", 0)),
                    "group": int(sl.get("group", 0)),
                    "isChorus": bool(sl.get("isChorus", False)),
                    "fg": fg,
                    "lgs": lgs,
                    "on_fg": on_fg,
                    "cacheKey": ckey,
                    "trkCacheKey": tkey,
                    "onCacheKey": okey,
                    "bias": 0.0,
                    "trkBias": 0.0,
                    "onBias": 0.0,
                }
                miss = False
                if ckey in self._bias_cache:
                    rec["bias"] = self._bias_cache[ckey]
                else:
                    miss = True
                if tkey in self._bias_cache:
                    rec["trkBias"] = self._bias_cache[tkey]
                else:
                    miss = True
                if okey in self._bias_cache:
                    rec["onBias"] = self._bias_cache[okey]
                else:
                    miss = True
                if miss:
                    missing.append(rec)
                else:
                    cache_hits += 1
                prepared.append(rec)
        syn_ms = 0.0
        bias_ms = 0.0
        if missing and self._prior_sig:
            syn_ms = self._build_syn_cohort()
            t_b = time.perf_counter()
            if self.syn_em:
                miss_batch = self._build_batch(missing)
                miss_on_batch = self._build_onset_batch(missing)
                per_clip = [
                    aggregate_slide_scores(
                        batch_viterbi_scores(em, miss_batch, self._stay_pen, self._onset_boost),
                        missing,
                        self._agg_mode,
                    )
                    for em in self.syn_em
                ]
                means = np.mean(per_clip, axis=0)
                trk_means = (
                    np.mean(
                        [
                            aggregate_slide_scores(
                                batch_viterbi_scores(em, miss_batch, self._trk_stay_pen, self._onset_boost),
                                missing,
                                self._agg_mode,
                            )
                            for em in self.syn_em_trk
                        ],
                        axis=0,
                    )
                    if self.syn_em_trk
                    else means
                )
                on_means = (
                    np.mean(
                        [
                            batch_viterbi_scores(
                                em[-self._onset_frames:], miss_on_batch, self._stay_pen, 1.0
                            )
                            for em in self.syn_em
                        ],
                        axis=0,
                    )
                    if miss_on_batch is not None
                    else means
                )
                for i, rec in enumerate(missing):
                    val = float(means[i])
                    tval = float(trk_means[i])
                    oval = float(on_means[i])
                    rec["bias"] = val
                    rec["trkBias"] = tval
                    rec["onBias"] = oval
                    self._bias_cache[rec["cacheKey"]] = val
                    self._bias_cache[rec["trkCacheKey"]] = tval
                    self._bias_cache[rec["onCacheKey"]] = oval
                self._save_bias_cache()
            bias_ms = (time.perf_counter() - t_b) * 1000.0
            if syn_ms > 0:
                self.last_load_stats["synMs"] = round(syn_ms, 1)
        # Build final batch AFTER miss_batch so rec["fg_idx"]/["lg_idxs"]/["on_idx"] always index final batches!
        batch = self._build_batch(prepared)
        on_batch = self._build_onset_batch(prepared)
        total_ms = (time.perf_counter() - t0) * 1000.0
        self.last_load_stats["biasMs"] = round(bias_ms, 1)
        self.last_load_stats["setSongsMs"] = round(total_ms, 1)
        self.last_load_stats["slides"] = len(prepared)
        self.last_load_stats["biasCacheHits"] = cache_hits
        sys.stderr.write(
            f"[worship-ctc] prepared {len(prepared)} slides in {total_ms:.0f}ms "
            f"(syn={syn_ms:.0f}ms bias={bias_ms:.0f}ms cacheHits={cache_hits}/{len(prepared)})\n"
        )
        # Swap atomically so concurrent score_dual_branch() never observes half-prepared state
        self._batch = batch
        self._on_batch = on_batch
        self.songs = prepared
        self._songs_sig = sig
        return len(prepared)

    def has_songs(self):
        return bool(self.songs and self._batch is not None)

    def infer_logprobs(self, wav_16k):
        """Run IndicConformer-ml once and return raw [T, 257] logprobs."""
        mel, length = compute_nemo_mel(wav_16k)
        return self.sess.run(["logprobs"], {"audio_signal": mel, "length": length})[0][0]

    def score_dual_branch(
        self,
        uv_wav,
        bp_wav,
        used_uvr=False,
        lp_bp_precomputed=None,
        lp_uv_precomputed=None,
        uv_blank_precomputed=None,
        uv_text_precomputed=None,
    ):
        """Score scheduled slides on UVR-cleaned (if available) + bandpass audio via soft-floor PMI.

        Supports passing precomputed lp_uv_precomputed (from the decoupled async UVR worker) so the
        fast 1.5 s bandpass loop never waits on UVR or re-runs IndicConformer.
        """
        songs = self.songs
        batch = self._batch
        on_batch = self._on_batch
        if not songs or batch is None or not self.load():
            return None
        t0 = time.perf_counter()
        lp_bp = lp_bp_precomputed if lp_bp_precomputed is not None else self.infer_logprobs(bp_wav)
        em_bp = compute_soft_pmi(lp_bp, eps=self._eps)
        bp_blank = float(np.mean(np.exp(lp_bp[:, BLANK_ID])))
        bp_text = greedy_decode_ctc(lp_bp, self.id2t)

        if used_uvr and lp_uv_precomputed is not None:
            lp_uv = lp_uv_precomputed
            em_uv = compute_soft_pmi(lp_uv, eps=self._eps)
            uv_blank = float(uv_blank_precomputed) if uv_blank_precomputed is not None else float(np.mean(np.exp(lp_uv[:, BLANK_ID])))
            uv_text = uv_text_precomputed if uv_text_precomputed is not None else greedy_decode_ctc(lp_uv, self.id2t)
        elif used_uvr and uv_wav is not None and len(uv_wav) >= SAMPLE_RATE // 2:
            lp_uv = self.infer_logprobs(uv_wav)
            em_uv = compute_soft_pmi(lp_uv, eps=self._eps)
            uv_blank = float(np.mean(np.exp(lp_uv[:, BLANK_ID])))
            uv_text = greedy_decode_ctc(lp_uv, self.id2t)
        else:
            lp_uv = lp_bp
            em_uv = em_bp
            uv_blank = bp_blank
            uv_text = bp_text

        su_arr = aggregate_slide_scores(
            batch_viterbi_scores(em_uv, batch, self._stay_pen, self._onset_boost),
            songs,
            self._agg_mode,
        )
        sb_arr = (
            su_arr
            if em_uv is em_bp
            else aggregate_slide_scores(
                batch_viterbi_scores(em_bp, batch, self._stay_pen, self._onset_boost),
                songs,
                self._agg_mode,
            )
        )
        # Zero-extra-ORT v7 dual-head tracking scores on the exact same full-11.5s Conformer output:
        #   - trkUv/trkBp: eps=5e-3, stay_pen=0.05 WITH normalized exponential recency ramp (alpha=1.0)
        #     -> lifts #2798 EX +8.2%, GRP +11-13%, d50 -> 1-5 s; #2364 EX +10-16%, d50 -> 3-5 s!
        #   - bpT6: trailing 6.0 s slice of full 11.5 s bandpass output
        #   - onUv/onBp/onBias: onset-aligned 45% of slide on trailing 3.5 s suffix Q (88 frames)
        em_bp_t = compute_soft_pmi(lp_bp, eps=self._trk_eps)
        w_bp = _recency_ramp(em_bp_t.shape[0], self._trk_ramp_alpha)
        tb_arr = aggregate_slide_scores(
            batch_viterbi_scores(em_bp_t * w_bp if w_bp is not None else em_bp_t, batch, self._trk_stay_pen, self._onset_boost),
            songs,
            self._agg_mode,
        )
        if em_uv is em_bp:
            tu_arr = tb_arr
        else:
            em_uv_t = compute_soft_pmi(lp_uv, eps=self._trk_eps)
            w_uv = _recency_ramp(em_uv_t.shape[0], self._trk_ramp_alpha)
            tu_arr = aggregate_slide_scores(
                batch_viterbi_scores(em_uv_t * w_uv if w_uv is not None else em_uv_t, batch, self._trk_stay_pen, self._onset_boost),
                songs,
                self._agg_mode,
            )
        bp_t6_arr = (
            aggregate_slide_scores(
                batch_viterbi_scores(em_bp[-150:], batch, self._stay_pen, self._onset_boost),
                songs,
                self._agg_mode,
            )
            if em_bp.shape[0] >= 180
            else None
        )
        on_b_arr = None
        on_u_arr = None
        if on_batch is not None and em_bp.shape[0] >= 120:
            on_b_arr = batch_viterbi_scores(em_bp[-self._onset_frames:], on_batch, self._stay_pen, 1.0)
            on_u_arr = (
                on_b_arr
                if em_uv is em_bp
                else (
                    batch_viterbi_scores(em_uv[-self._onset_frames:], on_batch, self._stay_pen, 1.0)
                    if em_uv.shape[0] >= 120
                    else on_b_arr
                )
            )
        scores = []
        for i, sl in enumerate(songs):
            row = {
                "song": sl["song"],
                "slide": sl["slide"],
                "group": sl["group"],
                "isChorus": sl["isChorus"],
                "uv": round(float(su_arr[i]), 5),
                "bp": round(float(sb_arr[i]), 5),
                "bias": round(float(sl["bias"]), 5),
                "trkUv": round(float(tu_arr[i]), 5),
                "trkBp": round(float(tb_arr[i]), 5),
                "trkBias": round(float(sl.get("trkBias", 0.0)), 5),
            }
            if bp_t6_arr is not None:
                row["bpT6"] = round(float(bp_t6_arr[i]), 5)
            if on_b_arr is not None and on_u_arr is not None:
                row["onUv"] = round(float(on_u_arr[i]), 5)
                row["onBp"] = round(float(on_b_arr[i]), 5)
                row["onBias"] = round(float(sl.get("onBias", 0.0)), 5)
            scores.append(row)
        return {
            "text": bp_text if len(bp_text) >= len(uv_text) else uv_text,
            "uvText": uv_text,
            "bpText": bp_text,
            "scores": scores,
            "uvBlank": round(uv_blank, 4),
            "bpBlank": round(bp_blank, 4),
            "usedUvr": bool(used_uvr),
            "elapsedSec": round(time.perf_counter() - t0, 4),
        }


_LB_NFFT = 4096
_LB_HOP = 1600
_LB_BANDS = 24
_LB_WIN = np.hanning(_LB_NFFT).astype(np.float32)
_LB_FREQS = np.fft.rfftfreq(_LB_NFFT, 1.0 / SAMPLE_RATE)
_LB_EDGES = np.geomspace(100.0, 4500.0, _LB_BANDS + 1)
_LB_MASKS = [(_LB_FREQS >= _LB_EDGES[k]) & (_LB_FREQS < _LB_EDGES[k + 1]) for k in range(_LB_BANDS)]


def compute_logband_2hz_tail(wav, t_end, last_t=-1e9, max_frames=6):
    """Extract strictly new causal 2 Hz 24-band volume-invariant LogBand frames from wav tail.

    Returns (frames, new_last_t) where each frame is [t_sec, f0, ..., f23] rounded to 4 decimals.
    Pure NumPy (< 0.5 ms per hop); zero cost when Worship CTC is off.
    """
    x = np.asarray(wav, dtype=np.float32)
    if len(x) < _LB_NFFT + _LB_HOP * 5:
        return [], last_t
    nf = 1 + (len(x) - _LB_NFFT) // _LB_HOP
    n2 = nf // 5
    if n2 <= 0:
        return [], last_t
    # Only process the trailing window needed to cover new 2 Hz frames (saves CPU!)
    want = min(n2, max(1, int(max_frames)))
    # Frame index of tail start in 10 Hz steps
    k10_start = (n2 - want) * 5
    s_start = max(0, k10_start * _LB_HOP)
    xs = x[s_start:]
    nf_s = 1 + (len(xs) - _LB_NFFT) // _LB_HOP
    n2_s = nf_s // 5
    if n2_s <= 0:
        return [], last_t
    fr = np.lib.stride_tricks.as_strided(
        xs, (n2_s * 5, _LB_NFFT), (xs.strides[0] * _LB_HOP, xs.strides[0])
    ) * _LB_WIN
    mag = np.abs(np.fft.rfft(fr, n=_LB_NFFT, axis=1)).astype(np.float32)
    B = np.zeros((n2_s * 5, _LB_BANDS), dtype=np.float32)
    for k, m in enumerate(_LB_MASKS):
        if np.any(m):
            B[:, k] = np.log(mag[:, m].mean(axis=1) + 1e-6)
    B -= B.mean(axis=1, keepdims=True)
    B2 = B.reshape(n2_s, 5, _LB_BANDS).mean(axis=1)
    # Assign causal timestamp to each 0.5 s frame ending at t_end
    out = []
    new_last = last_t
    for i in range(n2_s):
        t_f = round(float(t_end - (n2_s - 1 - i) * 0.5), 3)
        if t_f > last_t + 0.25:
            out.append([t_f] + [round(float(v), 4) for v in B2[i]])
            new_last = t_f
    return out, new_last
