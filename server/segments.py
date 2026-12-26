"""Streaming VAD and bounded English phrase segmentation at 16 kHz PCM16."""
from collections import deque
from dataclasses import dataclass

import webrtcvad

FRAME = 640  # 20 ms, mono, 16-bit


@dataclass(frozen=True)
class Clip:
    number: int
    audio: bytes
    final: bool


class Segmenter:
    def __init__(self):
        self.vad = webrtcvad.Vad(2)
        self.buf = bytearray()
        self.index = 0
        self._clear()

    def _clear(self):
        self.pre = deque(maxlen=10)
        self.votes = deque(maxlen=5)
        self.frames = []
        self.voiced = self.quiet = 0

    def feed(self, data):
        self.buf.extend(data)
        while len(self.buf) >= FRAME:
            frame = bytes(self.buf[:FRAME])
            del self.buf[:FRAME]
            voice = self.vad.is_speech(frame, 16000)
            if not self.frames:
                self.pre.append(frame)
                self.votes.append(voice)
                if sum(self.votes) < 3:
                    continue
                self.frames = list(self.pre)
                self.voiced = sum(self.votes)
                self.index += 1
                continue
            self.frames.append(frame)
            self.voiced += int(voice)
            self.quiet = 0 if voice else self.quiet + 1
            n = len(self.frames)
            # Prefer pauses. Partial hypotheses replace a phrase in place.
            if self.quiet >= 16 or (n >= 175 and self.quiet >= 6) or n >= 300:
                carry = self.frames[-5:] if n >= 300 else []
                if self.voiced >= 10:
                    yield Clip(self.index, b''.join(self.frames), True)
                self._clear()
                self.pre.extend(carry)
            elif n in (106, 203) and self.voiced > 15 and self.quiet < 5:
                yield Clip(self.index, b''.join(self.frames), False)
