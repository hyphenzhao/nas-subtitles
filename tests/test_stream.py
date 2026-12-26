from pathlib import Path
import os
import sys
import unittest
import wave

from cryptography.exceptions import InvalidTag

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "server"))
from protocol import Channel
from segments import Segmenter, FRAME


LOUD = b"x" * FRAME
QUIET = bytes(FRAME)
SOFT = b"\x14\x00" * (FRAME // 2)


class FakeVad:
    def is_speech(self, frame, rate):
        return frame[0] > 0


def segmenter(pace="sentence"):
    s = Segmenter(pace)
    s.vad = FakeVad()
    return s


def stream(s, data, size=779):
    for i in range(0, len(data), size):
        yield from s.feed(data[i:i + size])


class StreamTests(unittest.TestCase):
    def test_round_trip_and_counter(self):
        key, salt = os.urandom(32), os.urandom(32)
        c, s = Channel(key, salt, False), Channel(key, salt)
        packet = c.seal(b"pair")
        self.assertEqual(s.open(packet), b"pair")
        with self.assertRaises(InvalidTag):
            s.open(packet)
        with self.assertRaises(InvalidTag):
            c.open(packet)
        self.assertEqual(c.open(s.seal(b"ok")), b"ok")
        with self.assertRaises(InvalidTag):
            Channel(key, os.urandom(32)).open(packet)

    def test_vad_no_spurious_silence(self):
        self.assertFalse(list(Segmenter().feed(bytes(300 * FRAME))))

    def test_live_progressive_previews(self):
        clips = list(stream(segmenter("live"), LOUD * 365 + QUIET * 20))
        self.assertEqual([(c.number, c.final) for c in clips],
                         [(1, False), (1, False), (1, True), (2, True)])
        self.assertEqual([len(c.audio) // FRAME for c in clips[:3]], [106, 203, 300])

    def test_sentence_waits_through_breaths_without_previews(self):
        s = segmenter()
        audio = LOUD * 110 + QUIET * 12 + LOUD * 115 + QUIET * 14 + LOUD * 80
        self.assertEqual(list(stream(s, audio)), [])
        clips = list(s.feed(QUIET * 20))
        self.assertEqual([(c.number, c.final) for c in clips], [(1, True)])
        self.assertTrue(clips[0].audio.startswith(audio))

    def test_short_replies_and_vad_spikes(self):
        audio = LOUD * 3 + QUIET * 25 + LOUD * 5 + QUIET * 16 + LOUD * 7 + QUIET * 20
        clips = list(stream(segmenter(), audio))
        self.assertEqual([c.audio.count(LOUD) for c in clips], [5, 7])

    def test_eight_second_limit_no_duplicates(self):
        audio = LOUD * 865 + QUIET * 20
        clips = list(stream(segmenter(), audio))
        self.assertEqual([c.number for c in clips], [1, 2, 3])
        self.assertEqual([len(c.audio) // FRAME for c in clips[:2]], [400, 400])
        self.assertEqual(sum(c.audio.count(LOUD) for c in clips), 865)
        self.assertTrue(all(c.final for c in clips))

    def test_limit_looks_back_and_preserves_unprocessed_tail(self):
        for gap in [QUIET, SOFT]:
            with self.subTest(vad_quiet=(gap == QUIET)):
                audio = LOUD * 346 + gap * 8 + LOUD * 79 + QUIET * 20
                clips = list(stream(segmenter(), audio))
                self.assertEqual([c.number for c in clips], [1, 2])
                cut = len(clips[0].audio) // FRAME
                self.assertGreater(cut, 346)
                self.assertLess(cut, 354)
                combined = clips[0].audio + clips[1].audio
                self.assertTrue(combined.startswith(audio[:-20 * FRAME]))
                self.assertTrue(audio.startswith(combined))

    def test_mode_change_keeps_partial_frame_and_phrase(self):
        s = segmenter()
        self.assertEqual(list(s.feed(LOUD * 105 + LOUD[:42])), [])
        s.pace = "live"
        preview, = s.feed(LOUD[42:])
        self.assertFalse(preview.final)
        s.pace = "sentence"
        final, = s.feed(LOUD * 105 + QUIET * 20)
        self.assertEqual(final.number, preview.number)
        self.assertTrue(final.audio.startswith(LOUD * 211))
        self.assertTrue(final.final)
        with self.assertRaises(ValueError):
            s.pace = "unknown"
        self.assertEqual(s.pace, "sentence")

    def test_local_speech_fixtures(self):
        """Optional integration checks on the developer's local reference WAVs."""
        expected = {"v11-long": 2, "v11-mixed": 8, "v11-short": 7, "english": 5}
        for name, count in expected.items():
            with self.subTest(name=name):
                path = ROOT / ".browser-test" / (name + ".wav")
                if not path.exists():
                    self.skipTest("local speech fixture unavailable")
                with wave.open(str(path), "rb") as f:
                    self.assertEqual((f.getframerate(), f.getnchannels(), f.getsampwidth()),
                                     (16000, 1, 2))
                    audio = f.readframes(f.getnframes())
                clips = list(stream(Segmenter(), audio))
                self.assertEqual(len(clips), count)
                self.assertTrue(all(c.final and len(c.audio) <= 400 * FRAME for c in clips))


if __name__ == "__main__":
    unittest.main()
