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


if __name__ == "__main__":
    unittest.main()
