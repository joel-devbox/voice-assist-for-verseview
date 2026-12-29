import concurrent.futures
import os
import sys
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "service"))

import stream_asr  # noqa: E402
from malayalam_asr import is_clearly_english  # noqa: E402

ENGLISH = "open your bibles to the book of romans and read with me"
AUDIO = [0.0] * 16000


def en_ok(audio, p1):
    return "thudu rominu ettu irupathettu", 0.1


def en_boom(audio, p1):
    raise RuntimeError("parakeet failed")


def ml_ok(audio):
    return "റോമർ എട്ടാം അധ്യായം", 0.1


def ml_boom(audio):
    raise RuntimeError("indic failed")


def run(decode_en, decode_ml, parallel, p1="", realtime=False, ep_wait=0.0, q_wait=0.0, deadline=1.5, decode_sv=None):
    pool = concurrent.futures.ThreadPoolExecutor(max_workers=3) if parallel else None
    try:
        return stream_asr.ml_service_decode_utterance(
            AUDIO, p1, decode_en, decode_ml, pool, ep_wait, q_wait, 1.0, realtime, deadline, False, "", decode_sv, "",
        )
    finally:
        if pool:
            pool.shutdown(wait=True)


def sv_ok(audio):
    return "റോമർ എട്ട് ഇരുപത്തെട്ട്", 0.05


def sv_boom(audio):
    raise RuntimeError("sravaani failed")


class EndpointHold(unittest.TestCase):
    def test_verse_keyword_alone_is_not_a_complete_reference(self):
        # closing at "verse" splits "Romans chapter eight verse | twenty eight" and the short leftover is misheard
        self.assertFalse(stream_asr._has_complete_ref_hint("ROMANS CHAPTER EIGHT VERSE"))
        self.assertTrue(stream_asr._has_complete_ref_hint("ROMANS CHAPTER EIGHT VERSE TWENTY EIGHT"))
        self.assertTrue(stream_asr._has_complete_ref_hint("JOHN 3 16"))
        self.assertTrue(stream_asr._has_complete_ref_hint("JOHN CHAPTER 3 VERSE 16"))

    def test_hold_while_a_reference_is_unfinished_and_the_pause_is_short(self):
        for text in ("ROMANS CHAPTER EIGHT VERSE", "open to john chapter 3.", "SOME CHAPTER ETTA", "read the verses"):
            self.assertTrue(stream_asr._hold_for_incomplete_ref(text, 0.6), text)
            self.assertFalse(stream_asr._hold_for_incomplete_ref(text, 2.0), text)  # never waits forever
        for text in ("so it says", "John 3 16", "", None):
            self.assertFalse(stream_asr._hold_for_incomplete_ref(text, 0.6), text)
        self.assertEqual(stream_asr._cap_extension_frames("ROMANS CHAPTER EIGHT VERSE"), 15)
        self.assertEqual(stream_asr._cap_extension_frames("so it says"), 0)


class MlServiceDecode(unittest.TestCase):
    def test_second_engine_runs_beside_ml_and_failure_is_contained(self):
        for parallel in (False, True):
            r = run(en_ok, ml_ok, parallel, p1="garbled text", decode_sv=sv_ok)
            self.assertEqual(r["alt_text2"], "റോമർ എട്ട് ഇരുപത്തെട്ട്", parallel)
            self.assertEqual(r["alt_lang2"], "ml", parallel)
            self.assertTrue(r["alt_text"], parallel)
            r = run(en_ok, ml_ok, parallel, p1="garbled text", decode_sv=sv_boom)
            self.assertEqual(r["sv_errors"], 1, parallel)
            self.assertIsNone(r["alt_text2"], parallel)
            self.assertTrue(r["text"] and r["alt_text"], parallel)

    def test_second_engine_skipped_with_ml_for_english_and_deadline(self):
        for parallel in (False, True):
            r = run(lambda a, p: (ENGLISH, 0.1), ml_ok, parallel, p1=ENGLISH, decode_sv=sv_boom)
            self.assertIsNone(r["alt_text2"], parallel)
            self.assertEqual(r["sv_errors"], 0, parallel)
        r = run(en_ok, ml_ok, True, p1="garbled text", realtime=True, q_wait=5.0, decode_sv=sv_ok)
        self.assertIsNone(r["alt_text2"])

    def test_sravaani_drops_other_indic_scripts(self):
        class Rec:
            def create_stream(self):
                return self
            def accept_waveform(self, sr, a):
                pass
            def decode_stream(self, s):
                pass
            @property
            def result(self):
                class R:
                    text = "ലൂക്കോസ് தாவி मराठी ഒന്ന്"
                return R
        import malayalam_asr
        text, _ = malayalam_asr.decode_sravaani_utterance(Rec(), [0.5] * 16000)
        self.assertEqual(text, "ലൂക്കോസ് ഒന്ന്")

    def test_clearly_english_detection(self):
        self.assertTrue(is_clearly_english(ENGLISH))
        self.assertFalse(is_clearly_english(""))
        self.assertFalse(is_clearly_english("റോമർ എട്ടാം അധ്യായം"))

    def test_ml_failure_keeps_english_result(self):
        for parallel in (False, True):
            r = run(lambda a, p: ("romans eight", 0.1), ml_boom, parallel, p1="garbled text")
            self.assertEqual(r["text"], "romans eight", parallel)
            self.assertEqual(r["ml_errors"], 1, parallel)
            self.assertIsNone(r["alt_text"], parallel)
            self.assertEqual(r["decode_ml_sec"], 0.0, parallel)

    def test_english_failure_keeps_ml_result(self):
        for parallel in (False, True):
            r = run(en_boom, ml_ok, parallel, p1="garbled text")
            self.assertEqual(r["en_errors"], 1, parallel)
            self.assertEqual(r["alt_lang"], "ml", parallel)

    def test_parakeet_never_skipped_ml_only_on_deadline(self):
        # Sequential: high ep_wait skips ML; Parallel: high q_wait skips ML, high ep_wait alone does NOT
        r_seq = run(en_ok, ml_ok, False, p1="garbled text", realtime=True, ep_wait=5.0)
        self.assertTrue(r_seq["text"])
        self.assertTrue(r_seq["ml_skipped"])
        self.assertEqual(r_seq["skip_reason"], "deadline_ml_skipped")
        self.assertIsNone(r_seq["alt_text"])
        self.assertEqual(r_seq["decode_ml_sec"], 0.0)

        r_par_ep = run(en_ok, ml_ok, True, p1="garbled text", realtime=True, ep_wait=5.0, q_wait=0.0)
        self.assertFalse(r_par_ep["ml_skipped"])
        self.assertEqual(r_par_ep["route"], "both")
        self.assertGreater(r_par_ep["decode_ml_sec"], 0.0)

        r_par_q = run(en_ok, ml_ok, True, p1="garbled text", realtime=True, ep_wait=0.0, q_wait=5.0)
        self.assertTrue(r_par_q["text"])
        self.assertTrue(r_par_q["ml_skipped"])
        self.assertEqual(r_par_q["skip_reason"], "deadline_ml_skipped")
        self.assertIsNone(r_par_q["alt_text"])
        self.assertEqual(r_par_q["decode_ml_sec"], 0.0)

    def test_clearly_english_skips_ml_without_counting_a_deadline_skip(self):
        r = run(lambda a, p: (ENGLISH, 0.1), ml_boom, True, p1=ENGLISH, realtime=True, ep_wait=5.0)
        self.assertFalse(r["ml_skipped"])
        self.assertEqual(r["route"], "en")
        r = run(lambda a, p: (ENGLISH, 0.1), ml_boom, False, p1="x", realtime=True)
        self.assertFalse(r["ml_skipped"])
        self.assertEqual(r["ml_errors"], 0)

    def test_both_engines_route_both(self):
        for parallel in (False, True):
            r = run(en_ok, ml_ok, parallel, p1="garbled text")
            self.assertEqual(r["route"], "both", parallel)
            self.assertTrue(r["text"] and r["alt_text"], parallel)
            self.assertGreater(r["decode_ml_sec"], 0.0, parallel)


class VocalIsoTests(unittest.TestCase):
    def test_clean_worship_audio_cuts_sub300_boom(self):
        import numpy as np
        import vocal_iso
        sr = 16000
        t = np.arange(sr * 2, dtype=np.float32) / sr
        # Loud 80 Hz kick drum boom + quieter 1000 Hz vocal tone
        sig = 0.8 * np.sin(2 * np.pi * 80.0 * t) + 0.1 * np.sin(2 * np.pi * 1000.0 * t)
        out = vocal_iso.clean_worship_audio(sig, sr=sr)
        spec_in = np.abs(np.fft.rfft(sig)) ** 2
        spec_out = np.abs(np.fft.rfft(out)) ** 2
        freqs = np.fft.rfftfreq(len(sig), 1.0 / sr)
        low_in = float(spec_in[freqs < 150].sum() / spec_in.sum())
        low_out = float(spec_out[freqs < 150].sum() / spec_out.sum())
        self.assertGreater(low_in, 0.90)
        self.assertLess(low_out, 0.05)

    def test_rolling_worship_buffer_emits_sliding_windows(self):
        import numpy as np
        import vocal_iso
        buf = vocal_iso.RollingWorshipBuffer(window_sec=8.0, hop_sec=3.0, sr=16000)
        emits = []
        # Feed 15 s in 200 ms chunks
        for i in range(75):
            w = buf.push(np.zeros(3200, dtype=np.float32))
            if w is not None:
                emits.append(round(len(w) / 16000.0, 1))
        # Expect first window at 6.0 s (after 2nd 3 s hop once >=4 s), then 9 s, 12 s, 15 s
        self.assertGreaterEqual(len(emits), 3)
        self.assertEqual(emits[-1], 8.0)

    def test_preprocess_falls_back_cleanly_without_separator(self):
        import numpy as np
        import vocal_iso
        t = np.arange(16000 * 2, dtype=np.float32) / 16000.0
        sig = 0.2 * np.sin(2 * np.pi * 600.0 * t)
        out, dt, used_uvr = vocal_iso.preprocess_worship_audio(sig, sep=None)
        self.assertFalse(used_uvr)
        self.assertEqual(len(out), len(sig))
        self.assertGreaterEqual(dt, 0.0)

    def test_resample_fft_preserves_tone_and_length(self):
        import numpy as np
        import vocal_iso
        t = np.arange(16000, dtype=np.float32) / 16000.0
        sig = 0.5 * np.sin(2 * np.pi * 1000.0 * t)
        up = vocal_iso._resample_fft(sig, 16000, 44100)
        down = vocal_iso._resample_fft(up, 44100, 16000)
        self.assertEqual(len(up), 44100)
        self.assertEqual(len(down), 16000)
        # Round-trip should match tightly away from edge
        err = float(np.max(np.abs(down[200:-200] - sig[200:-200])))
        self.assertLess(err, 0.02)

    def test_worship_ctc_mel_viterbi_and_greedy_decode(self):
        import numpy as np
        import worship_ctc
        wav = np.zeros(16000, dtype=np.float32)
        mel, length = worship_ctc.compute_nemo_mel(wav)
        self.assertEqual(mel.shape[0], 1)
        self.assertEqual(mel.shape[1], 80)
        self.assertEqual(int(length[0]), mel.shape[2])
        # Synthetic CTC logprobs matching sequence [1, 2, 3, 4, 5, 6] strongly beat unrelated sequence
        id2t = {i: chr(0x0D15 + i) for i in range(1, 20)}
        id2t[256] = "<blk>"
        lp = np.full((60, 257), -10.0, dtype=np.float32)
        lp[:, 256] = -0.1
        for k, tid in enumerate([1, 2, 3, 4, 5, 6]):
            lp[5 + k * 6, tid] = -0.05
            lp[5 + k * 6, 256] = -6.0
        pmi = np.clip(lp - lp.mean(axis=0, keepdims=True), -8.0, 8.0)
        sc_match = worship_ctc.viterbi_subseq_pmi(pmi, [[1], [2], [3], [4], [5], [6]])
        sc_miss = worship_ctc.viterbi_subseq_pmi(pmi, [[10], [11], [12], [13], [14], [15]])
        self.assertGreater(sc_match, sc_miss + 2.0)
        dec = worship_ctc.greedy_decode_ctc(lp, id2t)
        self.assertEqual(len(dec), 6)

    def test_worship_ctc_prior_json_shape(self):
        import json
        import worship_ctc
        with open(worship_ctc.default_prior_path(), encoding="utf-8") as f:
            pr = json.load(f)
        self.assertEqual(len(pr["mu"]), 257)
        self.assertEqual(len(pr["sd"]), 257)

    def test_worship_ctc_batch_viterbi_matches_scalar_and_soft_pmi(self):
        import numpy as np
        import worship_ctc
        rng = np.random.default_rng(3)
        lp = rng.normal(-5.0, 2.0, size=(80, 257)).astype(np.float32)
        lp = lp - np.log(np.sum(np.exp(lp), axis=1, keepdims=True))
        em = worship_ctc.compute_soft_pmi(lp, eps=1e-3)
        self.assertEqual(em.shape, lp.shape)
        sc = worship_ctc.WorshipCtcScorer(bias_cache_path="")
        rec0 = {"fg": [[1, 2], [3], [4], [5], [6], [7]], "lgs": [[[1, 2], [3], [4]]]}
        rec1 = {"fg": [[10], [11], [12], [13], [14], [15], [16]], "lgs": []}
        batch = sc._build_batch([rec0, rec1])
        b_out = worship_ctc.batch_viterbi_scores(em, batch, stay_pen=0.15, onset_boost=1.0)
        s0 = worship_ctc.viterbi_subseq_pmi(em, rec0["fg"], stay_pen=0.15, onset_boost=1.0)
        s1 = worship_ctc.viterbi_subseq_pmi(em, rec1["fg"], stay_pen=0.15, onset_boost=1.0)
        self.assertAlmostEqual(float(b_out[rec0["fg_idx"]]), s0, places=5)
        self.assertAlmostEqual(float(b_out[rec1["fg_idx"]]), s1, places=5)

    def test_worship_ctc_bias_disk_cache_and_adaptive_hop(self):
        import tempfile
        import numpy as np
        import vocal_iso
        import worship_ctc
        with tempfile.TemporaryDirectory() as td:
            cache_p = os.path.join(td, "bias.json")
            sc = worship_ctc.WorshipCtcScorer(bias_cache_path=cache_p)
            sc.sess = object()  # avoid loading ONNX in unit test
            sc.id2t = {i: chr(0x0D15 + i) for i in range(1, 30)}
            sc.t2i = {v: k for k, v in sc.id2t.items()}
            sc.eq = {v: [k] for k, v in sc.id2t.items()}
            sc.max_tok_len = 1
            sc._load_prior_sig()
            sc._load_bias_cache()
            word = "".join(sc.id2t[i] for i in range(1, 10))
            raw = [{"slides": [{"index": 0, "group": 0, "isChorus": True, "mlText": word, "mlLines": [word]}]}]
            n1 = sc.set_songs(raw)
            self.assertEqual(n1, 1)
            self.assertEqual(sc.last_load_stats["biasCacheHits"], 0)
            self.assertTrue(os.path.isfile(cache_p))
            # Second instance hits disk cache with zero AR(1) / bias recomputation
            sc2 = worship_ctc.WorshipCtcScorer(bias_cache_path=cache_p)
            sc2.sess = object()
            sc2.id2t, sc2.t2i, sc2.eq, sc2.max_tok_len = sc.id2t, sc.t2i, sc.eq, 1
            sc2._load_prior_sig()
            sc2._load_bias_cache()
            n2 = sc2.set_songs(raw)
            self.assertEqual(n2, 1)
            self.assertEqual(sc2.last_load_stats["biasCacheHits"], 1)
            self.assertEqual(len(sc2.syn_em), 0)
            # Partial cache hit (1 cached + 1 new) must keep fg_idx aligned with final _batch!
            word2 = "".join(sc.id2t[i] for i in range(10, 19))
            raw2 = [
                {"slides": [{"index": 0, "group": 0, "isChorus": True, "mlText": word, "mlLines": [word]}]},
                {"slides": [{"index": 0, "group": 0, "isChorus": True, "mlText": word2, "mlLines": [word2]}]},
            ]
            n3 = sc2.set_songs(raw2)
            self.assertEqual(n3, 2)
            self.assertEqual(sc2.last_load_stats["biasCacheHits"], 1)
            self.assertEqual(sc2.songs[0]["fg_idx"], 0)
            self.assertEqual(sc2.songs[1]["fg_idx"], 2)
        buf = vocal_iso.RollingWorshipBuffer(window_sec=11.5, hop_sec=4.0, sr=16000)
        self.assertEqual(buf.set_hop_sec(6.0), 6.0)
        self.assertEqual(buf.set_hop_sec(99.0), 8.0)
        self.assertEqual(buf.set_hop_sec(0.5), 1.5)

    def test_incremental_uvr_buffer_1chunk_and_stitch(self):
        import types
        import numpy as np
        import vocal_iso
        calls = []

        class _FakeSep:
            def process(self, sr, stereo):
                calls.append(stereo.shape[1] / float(sr))
                return types.SimpleNamespace(
                    sample_rate=sr,
                    stems=[types.SimpleNamespace(data=stereo.copy())],
                )

        sep = _FakeSep()
        inc = vocal_iso.IncrementalUvrBuffer(sr=16000)
        t = np.linspace(0, 15.5, int(15.5 * 16000), endpoint=False, dtype=np.float32)
        sig = 0.5 * np.sin(2.0 * np.pi * 440.0 * t).astype(np.float32)
        win_n = int(11.5 * 16000)
        v0, _ = inc.isolate(sep, sig[:win_n], 11.5)
        self.assertEqual(len(v0), win_n)
        self.assertAlmostEqual(calls[-1], 11.5, delta=0.05)
        # Incremental 2.0 s hop must process only 5.8 s (1 MDX chunk: 5.3 s core + 0.5 s reflect pad)
        v1, _ = inc.isolate(sep, sig[int(2.0 * 16000):int(13.5 * 16000)], 13.5)
        self.assertEqual(len(v1), win_n)
        self.assertAlmostEqual(calls[-1], 5.8, delta=0.05)
        self.assertTrue(np.all(np.isfinite(v1)))
        # Reset forces fresh full pass
        inc.reset()
        inc.isolate(sep, sig[int(4.0 * 16000):int(15.5 * 16000)], 15.5)
        self.assertAlmostEqual(calls[-1], 11.5, delta=0.05)

    def test_ort_uvr_separator_disables_cpu_arena_and_matches_chunk_contract(self):
        import os
        import numpy as np
        import vocal_iso
        mp = os.path.join(vocal_iso.default_vocal_model_dir(), vocal_iso.VOCAL_MODEL_FILENAME)
        if not os.path.isfile(mp):
            self.skipTest("UVR_MDXNET_1_9703.onnx not present in LOCALAPPDATA")
        sep = vocal_iso.build_vocal_separator(threads=2)
        self.assertIsInstance(sep, vocal_iso.OrtUvrSeparator)
        so = sep.sess.get_session_options()
        self.assertFalse(so.enable_cpu_mem_arena)
        self.assertFalse(so.enable_mem_pattern)
        x = np.zeros((2, 44100), dtype=np.float32)
        res = sep.process(44100, x)
        self.assertEqual(res.sample_rate, 44100)
        self.assertEqual(res.stems[0].data.shape, x.shape)
        self.assertTrue(np.all(np.isfinite(res.stems[0].data)))

    def test_compute_var_db_and_dual_head_scores(self):
        import numpy as np
        import worship_ctc

        sr = 16000
        t = np.linspace(0, 2.5, int(2.5 * sr), endpoint=False, dtype=np.float32)
        vox = 0.5 * np.sin(2.0 * np.pi * 440.0 * t).astype(np.float32)
        # Clean solo singing (tiny residual) -> strongly positive VAR_dB
        solo_var = worship_ctc.compute_var_db(vox + 0.02 * np.sin(2.0 * np.pi * 880.0 * t), vox, sr=sr)
        self.assertGreater(solo_var, 15.0)
        # UVR-attenuated speech (tiny stem vs raw) -> strongly negative VAR_dB
        read_var = worship_ctc.compute_var_db(vox, 0.04 * vox, sr=sr)
        self.assertLess(read_var, -15.0)
        self.assertIsNone(worship_ctc.compute_var_db(vox[:8000], vox[:8000], sr=sr))

        # Primary soft-PMI + trailing 6.0 s bpT6 scoring (regressive trk/on heads removed)
        sc = worship_ctc.WorshipCtcScorer(threads=1, bias_cache_path="")
        sc.sess = object()  # bypass lazy load()
        sc.id2t = {i: f"t{i}" for i in range(10)}
        sc.t2i = {v: k for k, v in sc.id2t.items()}
        sc.songs = [{
            "song": 0, "slide": 0, "group": 0, "isChorus": True,
            "fg": [[1], [2], [3]], "lgs": [],
            "bias": 0.123,
            "fg_idx": 0, "lg_idxs": [],
        }]
        sc._batch = {
            "Q": 1, "L_max": 3,
            "gidx": np.array([[0, 1, 2]], dtype=np.int32),
            "lens": np.array([3], dtype=np.int32),
            "grp_list": [[1], [2], [3]],
        }
        lp = np.full((220, 257), -8.0, dtype=np.float32)
        lp[:, 256] = -0.1
        lp[50:70, 1] = -0.2
        lp[100:120, 2] = -0.2
        lp[160:180, 3] = -0.2
        res = sc.score_dual_branch(
            None,
            np.zeros(sr, dtype=np.float32),
            used_uvr=True,
            lp_bp_precomputed=lp,
            lp_uv_precomputed=lp,
            uv_blank_precomputed=0.91,
            uv_text_precomputed="test",
        )
        self.assertEqual(len(res["scores"]), 1)
        row = res["scores"][0]
        for k in ("uv", "bp", "bias", "bpT6"):
            self.assertIn(k, row)
            self.assertTrue(np.isfinite(row[k]))
        for k in ("trkUv", "trkBp", "trkBias", "onUv", "onBp", "onBias"):
            self.assertNotIn(k, row)
        self.assertAlmostEqual(row["bias"], 0.123, places=3)
        self.assertAlmostEqual(res["uvBlank"], 0.91, places=3)
        self.assertEqual(res["uvText"], "test")

    def test_worship_logband_2hz_tail_volume_invariant_and_causal(self):
        import numpy as np
        import worship_ctc

        sr = 16000
        t = np.arange(sr * 6, dtype=np.float32) / sr
        wav = 0.2 * np.sin(2 * np.pi * 440.0 * t) + 0.1 * np.sin(2 * np.pi * 880.0 * t)
        fr1, lt1 = worship_ctc.compute_logband_2hz_tail(wav, t_end=6.0, last_t=-1e9, max_frames=4)
        self.assertTrue(1 <= len(fr1) <= 4)
        self.assertEqual(len(fr1[0]), 25)
        self.assertAlmostEqual(lt1, 6.0, places=2)
        # Per-frame mean stripped -> zero mean across 24 bands
        self.assertAlmostEqual(float(np.mean(fr1[-1][1:])), 0.0, places=3)
        # Volume invariance: 5x louder signal produces nearly identical normalized band profile
        fr_loud, _ = worship_ctc.compute_logband_2hz_tail(wav * 5.0, t_end=6.0, last_t=-1e9, max_frames=4)
        self.assertTrue(np.allclose(fr1[-1][1:], fr_loud[-1][1:], atol=1e-2))
        # Causal deduplication: querying again at same t_end emits 0 duplicate frames
        fr_dup, lt_dup = worship_ctc.compute_logband_2hz_tail(wav, t_end=6.0, last_t=lt1, max_frames=4)
        self.assertEqual(fr_dup, [])
        self.assertEqual(lt_dup, lt1)

    def test_uvr_gain_norm_and_physical_core_count(self):
        import os
        from unittest import mock
        import numpy as np
        import stream_asr
        import vocal_iso

        # Physical core detection returns sane positive count <= logical CPUs
        phys = stream_asr._get_physical_core_count()
        self.assertGreaterEqual(phys, 1)
        self.assertLessEqual(phys, os.cpu_count() or 1)

        # Quiet signal (-34 dBFS) gets boosted toward -18 dBFS, never exceeding -1 dBFS peak or +24 dB
        t = np.arange(16000, dtype=np.float32) / 16000.0
        quiet = (0.02 * np.sqrt(2.0) * np.sin(2 * np.pi * 440.0 * t)).astype(np.float32)
        g_q, rms_q, _ = vocal_iso._compute_uvr_gain(quiet)
        self.assertGreater(g_q, 4.0)
        self.assertLessEqual(g_q, 16.0)
        self.assertLess(rms_q, -30.0)

        # Loud normal-level signal (-14 dBFS) is NEVER attenuated (g == 1.0 exact)
        loud = (0.20 * np.sqrt(2.0) * np.sin(2 * np.pi * 440.0 * t)).astype(np.float32)
        g_l, _, _ = vocal_iso._compute_uvr_gain(loud)
        self.assertEqual(g_l, 1.0)

        # IncrementalUvrBuffer rescales raw stem back by 1/g so amplitude matches un-gained input
        inc = vocal_iso.IncrementalUvrBuffer(sr=16000, max_step_sec=4.6)
        seen_peaks = []

        def fake_uvr(sep, x, sr=16000):
            seen_peaks.append(float(np.max(np.abs(x))))
            return np.asarray(x, dtype=np.float32) * 0.5

        with mock.patch.object(vocal_iso, "_raw_uvr_16k", side_effect=fake_uvr):
            win = np.tile(quiet, 12)[: int(11.5 * 16000)]
            inc.isolate(object(), win, 11.5)
            self.assertGreater(seen_peaks[-1], float(np.max(np.abs(win))) * 4.0)
            # Raw stem stays on original input amplitude scale (0.5x quiet)
            self.assertAlmostEqual(float(np.max(np.abs(inc.last_raw_stem()))), float(np.max(np.abs(win))) * 0.5, places=4)
            self.assertGreater(inc.last_stats()["uvGainDb"], 10.0)
            # Step <= 4.6 s uses incremental 5.5 s chunk; gap > 4.6 s resets cleanly to full 11.5 s
            seen_lens = []
            def fake_uvr_len(sep, x, sr=16000):
                seen_lens.append(len(x))
                return np.asarray(x, dtype=np.float32) * 0.5
            with mock.patch.object(vocal_iso, "_raw_uvr_16k", side_effect=fake_uvr_len):
                inc.isolate(object(), win, 11.5 + 3.2)
                self.assertEqual(seen_lens[-1], int(round(5.8 * 16000)))
                inc.isolate(object(), win, 11.5 + 3.2 + 5.0)
                self.assertEqual(seen_lens[-1], len(win))

    def test_parallel_recovers_ml_when_zipformer_hallucinates_english_but_parakeet_empty(self):
        import concurrent.futures
        import numpy as np
        ml_calls = []

        def _en_empty(a, t):
            return "", 0.05

        def _ml_ok(a):
            ml_calls.append(1)
            return "ml_recovered", 0.04

        pool = concurrent.futures.ThreadPoolExecutor(max_workers=2)
        res = stream_asr.ml_service_decode_utterance(
            np.zeros(16000 * 3, dtype=np.float32),
            "I FOUND IT YOU WOULD BE THE LEND US AVOID YOU",
            _en_empty, _ml_ok,
            pool, 0.0, 0.0, 3.0, True, 1.5, False, "",
        )
        pool.shutdown(wait=True)
        self.assertEqual(len(ml_calls), 1)
        self.assertEqual(res["alt_text"], "ml_recovered")
        self.assertEqual(res["route"], "both")

    def test_incremental_uvr_single_chunk_only_prevents_full_reset_loop(self):
        from unittest import mock
        import numpy as np
        import vocal_iso

        sr = 16000
        inc = vocal_iso.IncrementalUvrBuffer(sr=sr, chunk_core_sec=5.5, rpad_sec=0.30, fade_sec=0.25, max_step_sec=4.95)
        win = (0.2 * np.sin(2 * np.pi * 440.0 * np.arange(int(11.5 * sr), dtype=np.float32) / sr)).astype(np.float32)
        seen_lens = []

        def fake_uvr(sep, x, sr=16000):
            seen_lens.append(len(x))
            return np.asarray(x, dtype=np.float32) * 0.5

        with mock.patch.object(vocal_iso, "_raw_uvr_16k", side_effect=fake_uvr):
            # 1. Cold start under single_chunk_only=True must run exactly 1 chunk (<= core_n + rpad_n)
            out1, _ = inc.isolate(object(), win, 11.5, single_chunk_only=True)
            self.assertEqual(len(out1), len(win))
            self.assertEqual(seen_lens[-1], int(round(5.8 * sr)))
            self.assertFalse(inc.last_stats()["uvFull"])
            # 2. Normal incremental hop (2.2s <= 4.95s) stays 1 chunk
            out2, _ = inc.isolate(object(), win, 11.5 + 2.2, single_chunk_only=True)
            self.assertEqual(len(out2), len(win))
            self.assertEqual(seen_lens[-1], int(round(5.8 * sr)))
            self.assertFalse(inc.last_stats()["uvFull"])
            # 3. Large gap (6.6s > 4.95s, e.g. dropped K=2 hop) MUST stay 1 chunk instead of 2-chunk uvFull loop
            out3, _ = inc.isolate(object(), win, 11.5 + 2.2 + 6.6, single_chunk_only=True)
            self.assertEqual(len(out3), len(win))
            self.assertEqual(seen_lens[-1], int(round(5.8 * sr)))
            self.assertFalse(inc.last_stats()["uvFull"])
            # 4. Subsequent incremental hop resumes cleanly with 1 chunk
            out4, _ = inc.isolate(object(), win, 11.5 + 2.2 + 6.6 + 2.2, single_chunk_only=True)
            self.assertEqual(len(out4), len(win))
            self.assertEqual(seen_lens[-1], int(round(5.8 * sr)))
            self.assertFalse(inc.last_stats()["uvFull"])
            # 5. Fast-CPU mode (single_chunk_only=False) still performs full 11.5s reset on large gap
            out5, _ = inc.isolate(object(), win, 11.5 + 2.2 + 6.6 + 2.2 + 6.6, single_chunk_only=False)
            self.assertEqual(len(out5), len(win))
            self.assertEqual(seen_lens[-1], len(win))
            self.assertTrue(inc.last_stats()["uvFull"])

    def test_incremental_uvr_step_6s_battery_hop30(self):
        from unittest import mock
        import numpy as np
        import vocal_iso

        sr = 16000
        inc = vocal_iso.IncrementalUvrBuffer(sr=sr, chunk_core_sec=5.5, rpad_sec=0.30, fade_sec=0.30, max_step_sec=4.95)
        win = (0.25 * np.sin(2 * np.pi * 440.0 * np.arange(int(11.5 * sr), dtype=np.float32) / sr)).astype(np.float32)
        seen_lens = []

        def fake_uvr(sep, x, sr=16000):
            seen_lens.append(len(x))
            return np.asarray(x, dtype=np.float32) * 0.5

        with mock.patch.object(vocal_iso, "_raw_uvr_16k", side_effect=fake_uvr):
            inc.isolate(object(), win, 11.5, single_chunk_only=True)
            # K=2 at hop=3.0s -> 6.0s gap (> 4.95s max_step_sec) stays 1 chunk, finite, non-zero on newest 5.5s core
            out, _ = inc.isolate(object(), win, 11.5 + 6.0, single_chunk_only=True)
            self.assertEqual(len(out), len(win))
            self.assertEqual(seen_lens[-1], int(round(5.8 * sr)))
            self.assertFalse(inc.last_stats()["uvFull"])
            self.assertTrue(np.all(np.isfinite(out)))
            core_rms = float(np.sqrt(np.mean(out[-int(5.5 * sr):] ** 2)))
            self.assertGreater(core_rms, 0.01)

    def test_downsample_to_16k_rejects_above_nyquist_aliasing(self):
        import numpy as np
        import audio_sources

        for sr in (44100, 48000):
            t = np.arange(sr, dtype=np.float32) / sr
            hi = 0.5 * np.sin(2 * np.pi * 12000.0 * t)
            out_hi = audio_sources.downsample_to_16k(hi, sr, 16000)
            self.assertEqual(len(out_hi), 16000)
            self.assertLess(float(np.sqrt(np.mean(out_hi ** 2))), 0.005)
            lo = 0.5 * np.sin(2 * np.pi * 440.0 * t)
            out_lo = audio_sources.downsample_to_16k(lo, sr, 16000)
            ref = 0.5 * np.sin(2 * np.pi * 440.0 * (np.arange(16000, dtype=np.float32) / 16000.0))
            self.assertLess(float(np.sqrt(np.mean((out_lo - ref) ** 2))), 0.005)

    def test_sravaani_preserved_when_english_empty_and_1s_overlap_dedup(self):
        # 1. When Parakeet returns empty, ml_service_decode_utterance still returns both alt_text and alt_text2
        for parallel in (False, True):
            r = run(lambda a, p: ("", 0.05), ml_ok, parallel, p1="", decode_sv=sv_ok)
            self.assertEqual(r["text"], "", parallel)
            self.assertTrue(r["alt_text"], parallel)
            self.assertEqual(r["alt_text2"], sv_ok(AUDIO)[0], parallel)
            self.assertEqual(r["alt_lang2"], "ml", parallel)
            # Live/WAV parity payload attribution: lang is "ml" whenever English text is empty
            lang_attr = "en" if r["text"] else "ml"
            self.assertEqual(lang_attr, "ml", parallel)

        # 2. dedupe_overlap_words strips 4-5 overlapped Malayalam words from a 1.0 s forced split
        #    and recovers a cut trailing word cleanly
        import malayalam_asr
        prev_txt = " ".join([
            "\u0D28\u0D2E\u0D4D\u0D2E\u0D41\u0D1F\u0D46",
            "\u0D0E\u0D2C\u0D4D\u0D30\u0D3E\u0D2F",
            "\u0D32\u0D47\u0D16\u0D28\u0D02",
            "\u0D2A\u0D24\u0D3F\u0D2E\u0D42\u0D28\u0D4D\u0D28\u0D3E\u0D02",
            "\u0D05\u0D27\u0D4D\u0D2F\u0D3E",
        ])
        curr_txt = " ".join([
            "\u0D0E\u0D2C\u0D4D\u0D30\u0D3E\u0D2F",
            "\u0D32\u0D47\u0D16\u0D28\u0D02",
            "\u0D2A\u0D24\u0D3F\u0D2E\u0D42\u0D28\u0D4D\u0D28\u0D3E\u0D02",
            "\u0D05\u0D27\u0D4D\u0D2F\u0D3E\u0D2F\u0D02",
            "\u0D06\u0D31\u0D3E\u0D02",
        ])
        deduped = malayalam_asr.dedupe_overlap_words(prev_txt, curr_txt)
        self.assertEqual(deduped, "\u0D05\u0D27\u0D4D\u0D2F\u0D3E\u0D2F\u0D02 \u0D06\u0D31\u0D3E\u0D02")


if __name__ == "__main__":
    unittest.main()
