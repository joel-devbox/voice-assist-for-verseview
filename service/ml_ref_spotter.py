"""
2-Stage Sermon-Calibrated Malayalam Bible-Reference CTC Spotter for Voice Assist for VerseVIEW.

Uses IndicConformer-ml's existing model.int8.onnx (257-token CTC logprobs, zero extra ASR download)
to spot explicit spoken Malayalam Bible announcements that greedy ASR mangles (e.g. 'yashayaamaresama'
-> Isaiah, 'ebralanaththil' -> Hebrews, 'samgeethaththil' -> Psalm).

Validated across 14.79 h of clean Malayalam church audio (13 DEV corpora, 10+ pastors, 10,536 items,
frozen holdout untouched): 3.1 ms/utt spotter cost, 16/19 verified explicit book anchors, and 42/43
non-overlapping genuine explicit Bible announcements with 0 standalone false books after veto/m2 gates.

Zero CPU and RAM impact when disabled or when Worship/EN-only mode is active: ONNX session is
lazy-loaded only when invoked in ml-service mode.
"""
import hashlib
import json
import os
import re
import sys
import time
import numpy as np

try:
    import worship_ctc
except ImportError:
    worship_ctc = None

_ML_RE = re.compile(r"[\u0D00-\u0D7F]")
_NUM_STEM_RE = re.compile(r"^[123]\s+")
_FRAME_SEC = 0.040


def default_lexicon_path():
    return os.path.join(os.path.dirname(os.path.abspath(__file__)), "ml_ref_spotter_lexicon.json")


def default_prior_path():
    return os.path.join(os.path.dirname(os.path.abspath(__file__)), "ml_ref_spotter_prior.json")


def _compile_batch(entries):
    gm, gl = {}, []

    def gid(g):
        k = tuple(g)
        idx = gm.get(k)
        if idx is None:
            idx = len(gl)
            gm[k] = idx
            gl.append(g)
        return idx

    seqs = [[gid(g) for g in e[-1]] for e in entries]
    if not seqs:
        return None
    Q = len(seqs)
    L_max = max(len(s) for s in seqs)
    gidx = np.zeros((Q, L_max), dtype=np.int32)
    lens = np.array([len(s) for s in seqs], dtype=np.int32)
    for q, s in enumerate(seqs):
        gidx[q, :len(s)] = s
    return {"Q": Q, "L_max": L_max, "gidx": gidx, "lens": lens, "grp_list": gl}


def _viterbi_span(em_tok, batch, stay_pen=0.35, track_end=False):
    T = em_tok.shape[0]
    Q, L_max = batch["Q"], batch["L_max"]
    lens = batch["lens"]
    gl = batch["grp_list"]
    gp = np.empty((T, len(gl)), dtype=np.float32)
    for i, grp in enumerate(gl):
        gp[:, i] = em_tok[:, grp[0]] if len(grp) == 1 else em_tok[:, grp].max(axis=1)
    em = gp[:, batch["gidx"]]
    dp = np.full((Q, L_max), -1e9, dtype=np.float32)
    ndp = np.empty_like(dp)
    best = np.full(Q, -1e9, dtype=np.float32)
    best_t = np.zeros(Q, dtype=np.int32)
    qa = np.arange(Q, dtype=np.int32)
    last_idx = lens - 1
    sp = np.float32(stay_pen)
    for t in range(T):
        e = em[t]
        np.subtract(dp, sp, out=ndp)
        np.maximum(ndp[:, 0], e[:, 0], out=ndp[:, 0])
        if L_max > 1:
            np.maximum(dp[:, :-1] + e[:, 1:], ndp[:, 1:], out=ndp[:, 1:])
        dp, ndp = ndp, dp
        cur = dp[qa, last_idx]
        if track_end:
            imp = cur > best
            best_t[imp] = t
            best[imp] = cur[imp]
        else:
            np.maximum(best, cur, out=best)
    out = best / lens.astype(np.float32)
    out[T < lens] = -1e9
    return (out, best_t) if track_end else out


class MlRefSpotter:
    """Lazy-loaded 2-stage Malayalam Bible-reference spotter over IndicConformer-ml CTC logprobs."""

    def __init__(self, model_dir=None, lexicon_path=None, prior_path=None, threads=2, shared_scorer=None):
        self.model_dir = model_dir or (worship_ctc.default_ml_model_dir() if worship_ctc else "")
        self.lexicon_path = lexicon_path or default_lexicon_path()
        self.prior_path = prior_path or default_prior_path()
        self.threads = max(1, int(threads))
        self._scorer = shared_scorer  # Optional shared WorshipCtcScorer (reuses ORT session & tokens!)
        self._owns_scorer = shared_scorer is None
        self._ready = False
        self._lex = None
        self._alpha = 0.20
        self._stay = 0.35
        self._log_prior = None
        self._b_bias = None
        self._c_bias = None
        self._n_bias = None
        self._o_bias = None
        self._book_entries = []
        self._book_batch = None
        self._c_items = []
        self._c_batch = None
        self._n_items = []
        self._n_batch = None
        self._o_items = []
        self._o_batch = None
        self._gnames = []
        self._g2i = {}
        self._e_gidx = None
        self._e_bnums = []
        self._e_syn = []
        self._g_maxch = None
        self._ch_counts = []
        self._short_books = set()
        self._nt_gospels = set()
        self._ot_only = set()
        self._numbered_stems = set()
        self._last_tail_lp = None

    def _encode_groups(self, text):
        ids = self._scorer._encode_text(text)
        return ids, (self._scorer._to_groups(ids) if ids else [])

    def load(self):
        if self._ready:
            return True
        if worship_ctc is None:
            return False
        if not (os.path.isfile(self.lexicon_path) and os.path.isfile(self.prior_path)):
            return False
        try:
            with open(self.lexicon_path, "rb") as f:
                raw_lex = f.read()
            lex_sig = hashlib.sha256(raw_lex).hexdigest()[:16]
            lex = json.loads(raw_lex.decode("utf-8"))
            with open(self.prior_path, encoding="utf-8") as f:
                pri = json.load(f)
            if pri.get("lexSig") != lex_sig:
                sys.stderr.write("[ml-ref-spotter] prior lexSig mismatch; disabling spotter\n")
                return False
            if self._scorer is None:
                sc = worship_ctc.WorshipCtcScorer(model_dir=self.model_dir, threads=self.threads, bias_cache_path="")
                if not sc.load():
                    return False
                self._scorer = sc
            elif self._scorer.sess is None and not self._scorer.load():
                return False
            self._compile_from_lex_and_prior(lex, pri)
            self._ready = True
            return True
        except Exception as exc:
            sys.stderr.write(f"[ml-ref-spotter] init failed: {exc}\n")
            return False

    def load_tables_only(self, id2t, t2i, eq, max_tok_len):
        """Unit-test helper: compile lexicon/prior tables without loading onnxruntime."""
        if worship_ctc is None:
            return False
        with open(self.lexicon_path, "rb") as f:
            raw_lex = f.read()
        lex_sig = hashlib.sha256(raw_lex).hexdigest()[:16]
        lex = json.loads(raw_lex.decode("utf-8"))
        with open(self.prior_path, encoding="utf-8") as f:
            pri = json.load(f)
        if pri.get("lexSig") != lex_sig:
            raise ValueError("ml_ref_spotter prior lexSig mismatch")
        sc = worship_ctc.WorshipCtcScorer(threads=1, bias_cache_path="")
        sc.id2t, sc.t2i, sc.eq, sc.max_tok_len = id2t, t2i, eq, max_tok_len
        self._scorer = sc
        self._compile_from_lex_and_prior(lex, pri)
        self._ready = True
        return True

    def _compile_from_lex_and_prior(self, lex, pri):
        self._lex = lex
        self._alpha = float(pri.get("alpha", 0.20))
        self._stay = float(pri.get("stay", 0.35))
        lp = np.zeros(257, dtype=np.float32)
        lp[:256] = np.asarray(pri["logPrior"], dtype=np.float32)
        self._log_prior = lp
        self._b_bias = np.asarray(pri["bookBias"], dtype=np.float32)
        self._c_bias = np.asarray(pri["cueBias"], dtype=np.float32)
        self._n_bias = np.asarray(pri["numBias"], dtype=np.float32)
        self._o_bias = np.asarray(pri["ordBias"], dtype=np.float32)

        names = lex["BOOK_NAMES"]
        self._ch_counts = lex["CHAPTER_VERSE_COUNTS"]
        drop_bare = set(lex.get("DROP_BARE_ALIASES") or [])
        self._short_books = set(lex.get("SHORT_TIER_BOOKS") or [])
        self._nt_gospels = set(lex.get("NT_GOSPELS") or [])
        self._ot_only = set(lex.get("OT_ONLY") or [])

        entries, seen = [], set()

        def add_book(gname, bnums, is_num, alias, is_syn=False):
            if alias in drop_bare or not _ML_RE.search(alias):
                return
            ids, grps = self._encode_groups(alias)
            if len(ids) < 3:
                return
            k = (gname, tuple(ids))
            if k not in seen:
                seen.add(k)
                entries.append((gname, tuple(bnums), is_num, is_syn, alias, grps))

        for b_str, alist in lex["ML_BOOK_ALIASES"].items():
            bnum = int(b_str)
            gname = names[bnum - 1]
            for a in alist:
                if re.match(r"^[123]\s+", a):
                    continue
                if re.match(r"^(ഒന്ന്|രണ്ട്|മൂന്ന്)\s+", a) and bnum in (9, 10, 11, 12, 13, 14, 46, 47, 52, 53, 54, 55, 60, 61, 62, 63, 64):
                    continue
                add_book(gname, (bnum,), False, a)
        for a in lex.get("PSALM_SYN") or []:
            add_book("Psalm", (19,), False, a, is_syn=True)
        numbered_stems = set()
        for stem, bnums in lex["ML_NUMBERED_BASE_ALIASES"].items():
            base_label = _NUM_STEM_RE.sub("", names[bnums[0] - 1])
            numbered_stems.add(base_label)
            add_book(base_label, bnums, True, stem)
        self._numbered_stems = numbered_stems
        self._book_entries = entries
        self._book_batch = _compile_batch(entries)

        gnames = sorted(set(e[0] for e in entries))
        self._gnames = gnames
        self._g2i = {g: i for i, g in enumerate(gnames)}
        self._e_gidx = np.array([self._g2i[e[0]] for e in entries], dtype=np.int32)
        self._e_bnums = [e[1] for e in entries]
        self._e_syn = [e[3] for e in entries]
        g_bnums = {g: () for g in gnames}
        for e in entries:
            if not g_bnums[e[0]]:
                g_bnums[e[0]] = e[1]
        self._g_maxch = np.array([max(len(self._ch_counts[b - 1]) for b in g_bnums[g]) for g in gnames], dtype=np.int32)

        def build_items(groups):
            items = []
            for kind, val, words in groups:
                for w in words:
                    ids, grps = self._encode_groups(w)
                    if len(ids) >= 2:
                        items.append((kind, val, w, grps))
            return items, _compile_batch(items)

        cue_groups = [
            ("CUE_CH", 0, lex["CUE_CH_WORDS"]),
            ("CUE_VS", 0, lex["CUE_VS_WORDS"]),
            ("CUE_BK", 0, lex["CUE_BK_WORDS"]),
            ("CUE_GSP", 0, lex["CUE_GOSPEL_WORDS"]),
            ("VETO", 0, lex["VETO_WORDS"]),
        ]
        num_groups = []
        for k, ws in lex["NUM_UNITS"].items():
            num_groups.append(("U", int(k), ws))
        for k, ws in lex["NUM_TEENS"].items():
            num_groups.append(("T", int(k), ws))
        for k, ws in lex["NUM_TENS_EXACT"].items():
            num_groups.append(("X", int(k), ws))
        for k, ws in lex["NUM_TENS_PREFIX"].items():
            num_groups.append(("P", int(k), ws))
        num_groups.append(("H", 100, lex["HUNDRED_PREFIX"]))
        for k, ws in lex["NUM_EN_LOAN"].items():
            num_groups.append(("E", int(k), ws))
        ord_groups = [("ORD", int(k), ws) for k, ws in lex["ORD_WORDS"]]
        self._c_items, self._c_batch = build_items(cue_groups)
        self._n_items, self._n_batch = build_items(num_groups)
        self._o_items, self._o_batch = build_items(ord_groups)

        if (
            len(self._book_entries) != len(self._b_bias)
            or len(self._c_items) != len(self._c_bias)
            or len(self._n_items) != len(self._n_bias)
            or len(self._o_items) != len(self._o_bias)
        ):
            raise ValueError("ml_ref_spotter bias vector size mismatch vs lexicon/tokens")

    def _make_emit(self, lp):
        arr = np.asarray(lp, dtype=np.float32)
        r = np.maximum(arr - np.max(arr, axis=1, keepdims=True), np.float32(-12.0))
        if self._alpha > 0.0:
            r = r - np.float32(self._alpha) * self._log_prior[None, :]
        return r

    def _book_vec(self, em, gsp_val=-9.0):
        sc_raw, te = _viterbi_span(em, self._book_batch, self._stay, True)
        sc = sc_raw - self._b_bias
        gmax = np.full(len(self._gnames), -1e9, dtype=np.float32)
        gbest = np.zeros(len(self._gnames), dtype=np.int32)
        for j in range(len(self._book_entries)):
            gi = self._e_gidx[j]
            if sc[j] > gmax[gi]:
                gmax[gi] = sc[j]
                gbest[gi] = j
        if gsp_val >= 3.2:
            for gn in self._nt_gospels:
                if gn in self._g2i:
                    gmax[self._g2i[gn]] += 0.65
            for gn in self._ot_only:
                if gn in self._g2i:
                    gmax[self._g2i[gn]] -= 0.40
        return gmax, gbest, te

    def _pick_canon(self, gmax, gbest, te, ch_opt):
        gv = np.where(self._g_maxch >= ch_opt, gmax, -1e9) if (ch_opt is not None and ch_opt >= 1) else gmax
        order = np.argsort(-gv)
        t1, t2 = int(order[0]), int(order[1])
        s1, s2 = float(gv[t1]), float(gv[t2])
        p90_src = gmax[gmax > -100]
        p90 = float(np.percentile(p90_src, 90)) if len(p90_src) else s2
        if int(np.sum(gv > -100)) <= 1:
            # Single canonically valid book (e.g. Psalm 73..150): compare vs full 66-book cohort
            s2_all = float(np.sort(gmax)[::-1][1]) if len(gmax) > 1 else s2
            m2_val = s1 - s2_all
        else:
            m2_val = s1 - s2
        ei = int(gbest[t1])
        return {
            "gname": self._gnames[t1],
            "bnums": self._e_bnums[ei],
            "is_syn": self._e_syn[ei],
            "score": s1,
            "m2": m2_val,
            "m90": s1 - p90,
            "t_end_f": int(te[ei]),
            "is_short": self._gnames[t1] in self._short_books,
        }

    def _decode_nums(self, em_win, allow_hundred, max_val):
        if em_win.shape[0] < 4:
            return {}
        sc_raw, te = _viterbi_span(em_win, self._n_batch, self._stay, True)
        sc = sc_raw - self._n_bias
        best_kind = {}
        for idx, (kind, val, _, grps) in enumerate(self._n_items):
            s = float(sc[idx])
            prev = best_kind.get((kind, val))
            if prev is None or s > prev[0]:
                best_kind[(kind, val)] = (s, int(te[idx]), len(grps))
        vals = {}
        masked_u = set()

        def put(n, s, t_e, is_sh=False):
            if 1 <= n <= max_val and (n not in vals or s > vals[n][0]):
                vals[n] = (s, t_e, is_sh)

        for ten in range(20, 100, 10):
            if ("X", ten) in best_kind:
                s, t_e, _ = best_kind[("X", ten)]
                put(ten, s + 0.08, t_e)
            if ("E", ten) in best_kind:
                s, t_e, _ = best_kind[("E", ten)]
                put(ten, s - 0.10, t_e)
            if ("P", ten) in best_kind:
                ps, pte, _ = best_kind[("P", ten)]
                if ps > -1.0:
                    for u in range(1, 10):
                        if ("U", u) in best_kind:
                            us, ute, _ = best_kind[("U", u)]
                            if 2 <= (ute - pte) <= 28:
                                put(ten + u, 0.55 * ps + 0.45 * us + 0.25, ute)
                                if ps >= -0.3:
                                    masked_u.add((u, ute))
        for t in range(10, 20):
            if ("T", t) in best_kind:
                s, t_e, _ = best_kind[("T", t)]
                put(t, s + 0.10, t_e)
            if ("E", t) in best_kind:
                s, t_e, _ = best_kind[("E", t)]
                put(t, s - 0.10, t_e)
        for u in range(1, 10):
            if ("U", u) in best_kind:
                s, ute, ln = best_kind[("U", u)]
                put(u, s - (0.70 if (u, ute) in masked_u else 0.0), ute, is_sh=(ln <= 3))
            if ("E", u) in best_kind:
                s, ute, ln = best_kind[("E", u)]
                put(u, s - 0.15, ute, is_sh=(ln <= 3))
        if allow_hundred and ("H", 100) in best_kind:
            hs, _, _ = best_kind[("H", 100)]
            if hs > -1.0:
                for tail in range(1, min(77, max_val - 99)):
                    if tail in vals:
                        put(100 + tail, 0.45 * hs + 0.55 * vals[tail][0] + 0.25, vals[tail][1])
        return vals

    def spot_logprobs_detailed(self, lp, next_head_lp=None):
        """Return (standalone_spot_or_None, quote_candidate_or_None) from one [T, 257] logprob matrix.

        standalone_spot satisfies strict explicit gates (0 standalone false books across 14.79 h).
        quote_candidate relaxes margin/cue slightly for cross-modal promotion ONLY when a rolling
        +-30 s BibleQuoteMatcher top-3 hypothesis agrees on (bookNum, chapter).
        """
        if not self._ready or lp is None or lp.shape[0] < 16:
            return None, None
        t0 = time.perf_counter()
        em = self._make_emit(lp)
        gmax, gbest, te = self._book_vec(em)
        ord_raw = np.sort(gmax)[::-1]
        if float(ord_raw[0]) < 2.6 or (float(ord_raw[0]) - float(ord_raw[3])) < 0.80:
            return None, None

        em_ext = np.vstack([em, self._make_emit(next_head_lp[:100])]) if (next_head_lp is not None and next_head_lp.shape[0] >= 4) else em
        cs_raw, ct = _viterbi_span(em_ext, self._c_batch, self._stay, True)
        cs = cs_raw - self._c_bias
        cue_ch = cue_vs = cue_bk = cue_gsp = veto = -9.0
        t_ch = t_vs = -1
        for idx, (kind, _, _, _) in enumerate(self._c_items):
            v = float(cs[idx])
            tf = int(ct[idx])
            if kind == "CUE_CH" and v > cue_ch:
                cue_ch, t_ch = v, tf
            elif kind == "CUE_VS" and v > cue_vs:
                cue_vs, t_vs = v, tf
            elif kind == "CUE_BK" and v > cue_bk:
                cue_bk = v
            elif kind == "CUE_GSP" and v > cue_gsp:
                cue_gsp = v
            elif kind == "VETO" and v > veto:
                veto = v
        if veto >= 3.95:
            return None, None

        if cue_gsp >= 3.2:
            gmax, gbest, te = self._book_vec(em, cue_gsp)
        s1_raw = self._pick_canon(gmax, gbest, te, None)

        prox_cfg = None
        if cue_ch >= 2.5 and t_ch >= 0:
            w0 = max(0, t_ch - 52)
            w1 = min(em_ext.shape[0], t_ch + 8)
            ch_vals = self._decode_nums(em_ext[w0:w1], s1_raw["gname"] == "Psalm", 150)
            # Proximity to CUE_CH avoids consuming preceding "2nd Epistle" (e.g. 2 Cor 6 -> 2)
            prox_cfg = (max(0, (t_ch - w0) - 8), 0.025, False)
        elif s1_raw["gname"] == "Psalm":
            w0 = max(0, s1_raw["t_end_f"] - 90)
            w1 = max(w0 + 8, s1_raw["t_end_f"] - 2)
            ch_vals = self._decode_nums(em_ext[w0:w1], True, 150)
            # Proximity to 'sankeerthanam' avoids consuming previous verse (e.g. Ps 49:1 -> 1)
            prox_cfg = (max(0, (s1_raw["t_end_f"] - w0) - 12), 0.025, False)
            pre_best = max((v[0] for v in ch_vals.values()), default=-1e9)
            if pre_best < 3.5:
                w0_post = max(0, s1_raw["t_end_f"] - 4)
                w1_post = min(em_ext.shape[0], s1_raw["t_end_f"] + 84)
                if w1_post - w0_post >= 8:
                    post_vals = self._decode_nums(em_ext[w0_post:w1_post], True, 150)
                    post_best = max((v[0] for v in post_vals.values()), default=-1e9)
                    if post_best >= 2.5 and post_best > pre_best:
                        ch_vals = post_vals
                        prox_cfg = (min(max(0, w1_post - w0_post - 1), 48), 0.020, True)
        else:
            w0 = max(0, s1_raw["t_end_f"] - 8)
            w1 = min(em_ext.shape[0], s1_raw["t_end_f"] + 90)
            ch_vals = self._decode_nums(em_ext[w0:w1], False, 150)
            # Mild preference for first strong number after book end (e.g. Prov 15:8 -> 15 over trailing 8)
            prox_cfg = (min(max(0, w1 - w0 - 1), 48), 0.020, True)
        if not ch_vals:
            return None, None

        def _prox_rank(item):
            _, (s_val, t_e, _) = item
            if prox_cfg is None:
                return s_val
            anchor_f, prox_w, prefer_early = prox_cfg
            dist = max(0, (t_e - anchor_f) if prefer_early else (anchor_f - t_e))
            return s_val - min(1.80, prox_w * dist)

        # Rank by proximity-adjusted score while keeping raw score as cs1 for downstream gates.
        sv = sorted(ch_vals.items(), key=lambda kv: -_prox_rank(kv))
        c1, (cs1, _, _) = sv[0]
        if cs1 < 2.5:
            return None, None

        s1_c = self._pick_canon(gmax, gbest, te, c1)
        bnum = s1_c["bnums"][0]
        mch = len(self._ch_counts[bnum - 1])
        if c1 > mch:
            vf = [(k, v) for k, v in ch_vals.items() if 1 <= k <= mch]
            if not vf:
                return None, None
            vf.sort(key=lambda kv: -_prox_rank(kv))
            c1, (cs1, _, _) = vf[0]

        def _build_payload(branch_tag, extra_bnum, extra_label, vs_val):
            return {
                "book": extra_label,
                "bookNum": int(extra_bnum),
                "chapter": int(c1),
                "verse": int(vs_val) if vs_val is not None else None,
                "branch": branch_tag,
                "previewOnly": True,
                "bookScore": round(float(s1_c["score"]), 3),
                "bookM2": round(float(s1_c["m2"]), 3),
                "bookM90": round(float(s1_c["m90"]), 3),
                "chScore": round(float(cs1), 3),
                "cueCh": round(float(cue_ch), 3),
                "cueVs": round(float(cue_vs), 3),
                "cueBk": round(float(cue_bk), 3),
                "veto": round(float(veto), 3),
                "elapsedMs": round((time.perf_counter() - t0) * 1000.0, 2),
            }

        def _resolve_verse_and_num():
            vs_best = None
            if cue_vs >= 2.5 and t_vs >= 0 and 1 <= c1 <= mch:
                max_v = self._ch_counts[bnum - 1][c1 - 1]
                vw0 = max(0, t_vs - 50)
                if s1_c["gname"] == "Psalm" and s1_c["t_end_f"] < t_vs:
                    vw0 = max(vw0, s1_c["t_end_f"] - 4)
                vw1 = min(em_ext.shape[0], t_vs + 8)
                vv = self._decode_nums(em_ext[vw0:vw1], (bnum == 19 and c1 == 119), max_v)
                if vv:
                    vs_best = int(max(vv.items(), key=lambda kv: kv[1][0])[0])
            b_lbl = s1_c["gname"]
            b_out = bnum
            if len(s1_c["bnums"]) > 1:
                ow0 = max(0, s1_c["t_end_f"] - 55)
                ow1 = min(em.shape[0], s1_c["t_end_f"] + 5)
                if ow1 - ow0 >= 5:
                    os_, _ = _viterbi_span(em[ow0:ow1], self._o_batch, self._stay, True)
                    os_b = os_ - self._o_bias
                    ov = {}
                    for ii, (_, val, _, _) in enumerate(self._o_items):
                        fv = float(os_b[ii])
                        if val not in ov or fv > ov[val]:
                            ov[val] = fv
                    o_ord = sorted(ov.items(), key=lambda kv: -kv[1])
                    if o_ord and o_ord[0][1] >= 2.5 and (len(o_ord) < 2 or o_ord[0][1] - o_ord[1][1] >= 0.8):
                        n_pref = int(o_ord[0][0])
                        if n_pref <= len(s1_c["bnums"]):
                            b_lbl = f"{n_pref} {b_lbl}"
                            b_out = s1_c["bnums"][n_pref - 1]
            return b_out, b_lbl, vs_best

        min_bs = 3.8 if s1_c["is_short"] else 3.4
        if s1_c["gname"] in self._numbered_stems:
            min_m2 = 1.35
        elif s1_c["is_short"]:
            min_m2 = 1.10
        else:
            min_m2 = 0.85

        branch = None
        if s1_c["m90"] >= 1.6 and s1_c["score"] >= min_bs and s1_c["m2"] >= min_m2:
            if cue_ch >= 3.4 and cs1 >= 3.5:
                branch = "A"
            elif cue_vs >= 4.0 and cue_bk >= 2.2 and cs1 >= 3.8:
                branch = "B"
            elif s1_c["gname"] == "Psalm" and s1_c["score"] >= 4.6 and cs1 >= 4.2 and (not s1_c["is_syn"] or s1_c["score"] >= 5.0):
                branch = "C"

        if branch is not None:
            b_out, b_lbl, vs_best = _resolve_verse_and_num()
            return _build_payload(branch, b_out, b_lbl, vs_best), None

        # Sub-threshold quote-agreement candidate (promoted ONLY by Node when rolling +-30s QuoteMatcher agrees)
        if (
            s1_c["score"] >= 3.0
            and s1_c["m2"] >= 0.45
            and cs1 >= 3.0
            and (cue_ch >= 2.4 or cue_vs >= 3.0 or (s1_c["gname"] == "Psalm" and cs1 >= 3.5))
        ):
            b_out, b_lbl, vs_best = _resolve_verse_and_num()
            return None, _build_payload("Q", b_out, b_lbl, vs_best)
        return None, None

    def spot_logprobs(self, lp, next_head_lp=None):
        """Spot an explicit Malayalam Bible reference in one [T, 257] CTC logprob matrix.

        Returns a JSON-serializable dict (never contains Malayalam script) or None.
        """
        spot, _ = self.spot_logprobs_detailed(lp, next_head_lp)
        return spot

    def infer_and_spot(self, wav_16k):
        """Run IndicConformer-ml once on a 16 kHz utterance and return (spot_dict_or_None, infer_ms)."""
        if not self._ready and not self.load():
            return None, 0.0
        t0 = time.perf_counter()
        lp = self._scorer.infer_logprobs(wav_16k)
        spot = self.spot_logprobs(lp)
        return spot, round((time.perf_counter() - t0) * 1000.0, 2)
