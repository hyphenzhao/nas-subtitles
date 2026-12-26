"""Model-free checks. Run with python3 -B tests/test_engine.py."""
from pathlib import Path
from types import SimpleNamespace
import sys
import unittest
from unittest.mock import Mock

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "server"))
from engine import Engine, _clean_chinese


class EngineTest(unittest.TestCase):
    def setUp(self):
        self.engine = Engine.__new__(Engine)

    def test_no_audio(self):
        self.assertEqual(self.engine.transcribe(b""), "")
        self.assertEqual(self.engine.transcribe(bytes(250)), "")
        with self.assertRaises(ValueError):
            self.engine.transcribe(bytes(3201))
        self.assertEqual(self.engine.translate("  \n"), "")

    def test_segments(self):
        def segment(text, prob=0.02, score=-0.1):
            return SimpleNamespace(text=text, no_speech_prob=prob, avg_logprob=score)

        self.engine._asr = Mock()
        self.engine._asr.transcribe.return_value = (iter([
            segment(" [Music]"), segment(" I have"), segment(" more  news."),
            segment("...", 0.02), segment(" Thank you!", 0.88, -0.9),
            segment(" This line is unreliable", 0.03, -1.55),
        ]), None)
        self.assertEqual(self.engine._recognize(None), "I have more news.")
        args = self.engine._asr.transcribe.call_args.kwargs
        self.assertEqual(args["language"], "en")
        self.assertFalse(args["condition_on_previous_text"])
        self.assertFalse(args["vad_filter"])

    def test_language_and_eos_are_single_tokens(self):
        self.engine._source = Mock()
        self.engine._target = Mock()
        self.engine._mt = Mock()
        self.engine._prefix = [">>cmn_Hans<<"]
        self.engine._suffix = ["</s>"]
        self.engine._source.encode.return_value = ["▁Wonderful", "!"]
        self.engine._mt.translate_batch.return_value = [
            SimpleNamespace(hypotheses=[["<pad>", "太", "棒", "了", "！", "</s>"]])
        ]
        self.engine._target.decode.return_value = " 太 棒 了 ！"
        self.assertEqual(self.engine.translate("Wonderful!"), "太棒了！")
        self.assertEqual(self.engine._mt.translate_batch.call_args.args[0],
                         [[">>cmn_Hans<<", "▁Wonderful", "!", "</s>"]])
        self.engine._target.decode.assert_called_once_with(["太", "棒", "了", "！"])

    def test_complete_greetings_only(self):
        self.assertEqual(self.engine.translate("Good evening, everyone!"), "大家晚上好！")
        self.assertEqual(self.engine.translate("Good night."), "晚安。")
        self.engine._prefix = [">>cmn_Hans<<"]
        self.engine._suffix = ["</s>"]
        self.engine._source = Mock()
        self.engine._source.encode.return_value = ["word"]
        self.engine._decode = Mock(side_effect=["\ue6dd", "今天早上过得很愉快。"])
        self.assertEqual(self.engine.translate("It was a good morning."), "今天早上过得很愉快。")
        self.assertEqual(self.engine._decode.call_count, 2)
        self.engine._decode.assert_called_with(["word", "</s>"])
        self.engine._decode = Mock(return_value="\ufffd")
        self.assertEqual(self.engine.translate("Test."), "")

    def test_chinese_spacing(self):
        self.assertEqual(_clean_chinese("你好, 世界! 共 1,500 元。"), "你好，世界！共 1,500 元。")
        self.assertEqual(_clean_chinese(" 试 一 下 Mac OS ， 看 看 。"),
                         "试一下 Mac OS，看看。")


if __name__ == "__main__":
    unittest.main()
