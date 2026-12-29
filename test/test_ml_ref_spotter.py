import json
import os
import sys
import unittest
import numpy as np

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "service"))

import ml_ref_spotter  # noqa: E402
import worship_ctc  # noqa: E402


class TestMlRefSpotter(unittest.TestCase):
    def _make_spotter_with_real_tokens_if_available(self):
        tok_path = os.path.join(worship_ctc.default_ml_model_dir(), "tokens.txt")
        if not os.path.isfile(tok_path):
            self.skipTest("IndicConformer tokens.txt not present in LOCALAPPDATA")
        sc = worship_ctc.WorshipCtcScorer(threads=1, bias_cache_path="")
        sc._load_tokens(tok_path)
        sp = ml_ref_spotter.MlRefSpotter()
        self.assertTrue(sp.load_tables_only(sc.id2t, sc.t2i, sc.eq, sc.max_tok_len))
        return sp

    def test_lexicon_and_prior_assets_valid_and_no_scripture(self):
        lex_p = ml_ref_spotter.default_lexicon_path()
        pri_p = ml_ref_spotter.default_prior_path()
        self.assertTrue(os.path.isfile(lex_p))
        self.assertTrue(os.path.isfile(pri_p))
        with open(lex_p, encoding="utf-8") as f:
            lex = json.load(f)
        with open(pri_p, encoding="utf-8") as f:
            pri = json.load(f)
        self.assertEqual(len(lex["BOOK_NAMES"]), 66)
        self.assertEqual(len(lex["CHAPTER_VERSE_COUNTS"]), 66)
        self.assertEqual(len(pri["logPrior"]), 256)
        self.assertTrue(os.path.getsize(pri_p) < 20000)

    def test_single_valid_book_psalm73_and_canon_promotion(self):
        sp = self._make_spotter_with_real_tokens_if_available()
        # Synthetic emission: strongly fire "സങ്കീർത്തനം" + "എഴുപത്തി" + "മൂന്ന്" (Psalm 73)
        def paint(lp, text, start_f, step=4):
            ids = sp._scorer._encode_text(text)
            for k, tid in enumerate(ids):
                f = start_f + k * step
                if f + 2 < lp.shape[0]:
                    lp[f:f + 2, tid] = -0.1
                    lp[f:f + 2, 256] = -6.0
            return start_f + len(ids) * step

        lp = np.full((160, 257), -8.0, dtype=np.float32)
        lp[:, 256] = -0.1
        t = paint(lp, "എഴുപത്തി മൂന്നാം", 12, step=3)
        paint(lp, "സങ്കീർത്തനം", max(t + 4, 48), step=3)
        res = sp.spot_logprobs(lp)
        self.assertIsNotNone(res)
        self.assertEqual(res["book"], "Psalm")
        self.assertEqual(res["chapter"], 73)
        self.assertEqual(res["branch"], "C")
        self.assertTrue(res["previewOnly"])
        self.assertGreater(res["bookM90"], 1.6)

        # Veto suppresses year/age noise even on strong book+number
        lp_veto = lp.copy()
        paint(lp_veto, "വർഷം", 100, step=3)
        self.assertIsNone(sp.spot_logprobs(lp_veto))

        # Blank/silent frames return None quickly
        silent = np.full((80, 257), -10.0, dtype=np.float32)
        silent[:, 256] = -0.01
        self.assertIsNone(sp.spot_logprobs(silent))

    def test_psalm_proximity_prefers_adjacent_chapter_and_detailed_returns_tuple(self):
        sp = self._make_spotter_with_real_tokens_if_available()

        def paint(lp, text, start_f, step=3):
            ids = sp._scorer._encode_text(text)
            for k, tid in enumerate(ids):
                f = start_f + k * step
                if f + 2 < lp.shape[0]:
                    lp[f:f + 2, tid] = -0.1
                    lp[f:f + 2, 256] = -6.0
            return start_f + len(ids) * step

        # Earlier "1" far before "sankeerthanam" (simulating previous verse) vs "49" right before "sankeerthanam"
        lp = np.full((180, 257), -8.0, dtype=np.float32)
        lp[:, 256] = -0.1
        paint(lp, "ഒന്ന്", 12, step=3)
        t = paint(lp, "നാൽപ്പത്തി ഒൻപത്", 58, step=3)
        paint(lp, "സങ്കീർത്തനം", max(t + 4, 96), step=3)
        spot, qcand = sp.spot_logprobs_detailed(lp)
        chosen = spot or qcand
        self.assertIsNotNone(chosen)
        self.assertEqual(chosen["book"], "Psalm")
        self.assertEqual(chosen["chapter"], 49)
        self.assertTrue(chosen["previewOnly"])

        # Sub-threshold tuple contract on silent frame
        s0, q0 = sp.spot_logprobs_detailed(np.full((80, 257), -10.0, dtype=np.float32))
        self.assertIsNone(s0)
        self.assertIsNone(q0)

    def test_post_book_psalm_chapter_spotted_bidirectionally(self):
        sp = self._make_spotter_with_real_tokens_if_available()

        def paint(lp, text, start_f, step=3):
            ids = sp._scorer._encode_text(text)
            for k, tid in enumerate(ids):
                f = start_f + k * step
                if f + 2 < lp.shape[0]:
                    lp[f:f + 2, tid] = -0.1
                    lp[f:f + 2, 256] = -6.0
            return start_f + len(ids) * step

        # Post-book Psalm order: "sankeerthanam 73" (book BEFORE number)
        lp = np.full((180, 257), -8.0, dtype=np.float32)
        lp[:, 256] = -0.1
        t = paint(lp, "\u0D38\u0D19\u0D4D\u0D15\u0D40\u0D7C\u0D24\u0D4D\u0D24\u0D28\u0D02", 14, step=3)
        paint(lp, "\u0D0E\u0D34\u0D41\u0D2A\u0D24\u0D4D\u0D24\u0D3F \u0D2E\u0D42\u0D28\u0D4D\u0D28\u0D4D", max(t + 6, 56), step=3)
        spot, qcand = sp.spot_logprobs_detailed(lp)
        chosen = spot or qcand
        self.assertIsNotNone(chosen)
        self.assertEqual(chosen["book"], "Psalm")
        self.assertEqual(chosen["chapter"], 73)
        self.assertTrue(chosen["previewOnly"])

    def test_no_malayalam_script_in_emitted_payload(self):
        sp = self._make_spotter_with_real_tokens_if_available()
        lp = np.full((160, 257), -8.0, dtype=np.float32)
        lp[:, 256] = -0.1
        ids = sp._scorer._encode_text("നാൽപ്പത്തി ഒൻപത് സങ്കീർത്തനം")
        for k, tid in enumerate(ids):
            f = 16 + k * 3
            if f + 2 < lp.shape[0]:
                lp[f:f + 2, tid] = -0.1
                lp[f:f + 2, 256] = -6.0
        spot, qcand = sp.spot_logprobs_detailed(lp)
        for obj in (spot, qcand):
            if obj is not None:
                raw = json.dumps(obj, ensure_ascii=False)
                self.assertFalse(any(0x0D00 <= ord(ch) <= 0x0D7F for ch in raw))


if __name__ == "__main__":
    unittest.main()
