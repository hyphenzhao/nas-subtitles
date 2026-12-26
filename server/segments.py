"""Streaming English phrase segmentation for 16 kHz little-endian PCM16."""
from collections import deque
from dataclasses import dataclass
from struct import Struct

import webrtcvad

FRAME = 640  # 20 ms, mono, 16-bit
_SAMPLES = Struct("<320h")
_LIMIT = 400  # 8 s including pre-roll and any endpoint silence
_LOOKBACK = 80  # examine at most the last 1.6 s, only at the hard limit


@dataclass(frozen=True)
class Clip:
    number: int
    audio: bytes
    final: bool


def _boundary(frames, speech):
    """Choose a gap near the end of a long monologue. Never overlap the tail."""
    n = len(frames)
    start = n - _LOOKBACK
    # Prefer a genuine pause. With similar gaps, choose the more recent one.
    gap = 0
    candidates = []
    for i in range(start, n):
        if not speech[i]:
            gap += 1
        elif gap:
            if gap >= 3:
                candidates.append((gap, i - gap // 2))
            gap = 0
    if gap >= 3:
        return n  # speech has already stopped, no need to backtrack
    if candidates:
        return max(candidates)[1]

    # A VAD hangover can bridge a short inter-word pause. Search for a
    # low-energy pair straddling the cut, so isolated samples cannot win.
    power = [sum(x * x for x in _SAMPLES.unpack(f)) for f in frames[start:]]
    valleys = [a + b for a, b in zip(power, power[1:])]
    best = min(valleys)
    if best * 4 >= sorted(valleys)[len(valleys) // 2]:
        return n  # no distinct valley, use the whole available window
    for offset in range(len(valleys) - 1, -1, -1):
        if valleys[offset] == best:
            return start + offset + 1


class Segmenter:
    def __init__(self, pace="sentence"):
        self.pace = pace
        self.vad = webrtcvad.Vad(2)
        self.buf = bytearray()
        self.index = 0
        self._clear()

    @property
    def pace(self):
        return self._pace

    @pace.setter
    def pace(self, value):
        if value not in ("sentence", "live"):
            raise ValueError("Unknown subtitle pace")
        # Preserve any incomplete frame and the whole current phrase.
        self._pace = value

    def _clear(self):
        self.pre = deque(maxlen=10)
        self.votes = deque(maxlen=5)
        self.frames = []
        self.speech = []
        self.voiced = self.quiet = 0

    def _finish(self, cut):
        clip = None
        # 100 ms admits a brief "yes" or "no", but ignores isolated VAD spikes.
        if sum(self.speech[:cut]) >= 5:
            clip = Clip(self.index, b"".join(self.frames[:cut]), True)
        tail, speech = self.frames[cut:], self.speech[cut:]
        trailing = self.quiet
        self._clear()
        if tail:
            # These frames have already passed through the stateful VAD once.
            self.index += 1
            self.frames, self.speech = tail, speech
            self.voiced, self.quiet = sum(speech), min(trailing, len(tail))
        return clip

    def feed(self, data):
        self.buf.extend(data)
        while len(self.buf) >= FRAME:
            frame = bytes(self.buf[:FRAME])
            del self.buf[:FRAME]
            voice = self.vad.is_speech(frame, 16000)
            if not self.frames:
                self.pre.append((frame, voice))
                self.votes.append(voice)
                if sum(self.votes) < 3:
                    continue
                self.frames, self.speech = map(list, zip(*self.pre))
                self.voiced = sum(self.speech)
                self.index += 1
                continue
            self.frames.append(frame)
            self.speech.append(voice)
            self.voiced += int(voice)
            self.quiet = 0 if voice else self.quiet + 1
            n = len(self.frames)
            if self.pace == "live":
                if self.quiet >= 16 or (n >= 175 and self.quiet >= 6) or n >= 300:
                    clip = self._finish(n)
                else:
                    if n in (106, 203) and self.voiced > 15 and self.quiet < 5:
                        yield Clip(self.index, b"".join(self.frames), False)
                    continue
            else:
                # WebRTC already holds speech for roughly 100 ms after a word.
                # Allow quick turn-taking for short replies, and extra time for
                # a breath within a longer sentence. No interim hypotheses.
                pause = 15 if n <= 100 else 18
                if self.quiet >= pause:
                    clip = self._finish(n)
                elif n >= _LIMIT:
                    clip = self._finish(_boundary(self.frames, self.speech))
                else:
                    continue
            if clip is not None:
                yield clip
