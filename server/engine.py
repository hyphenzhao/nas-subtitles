"""Local English speech recognition and Simplified Chinese translation.

Both models live on one device. The service serializes calls to this class and
owns the lifetime of the instance. Audio and recognized text are never logged.
"""
from __future__ import annotations

import json
import os
from pathlib import Path
import re


def _language_token(directory: Path) -> list[str]:
    """Read the actual CT2 vocabulary instead of tokenizing a language tag."""
    for name in ("shared_vocabulary.json", "source_vocabulary.json", "vocab.json"):
        path = directory / name
        if path.is_file():
            tokens = set(json.loads(path.read_text(encoding="utf-8")))
            for tag in (">>cmn_Hans<<", ">>cmn<<", ">>zh_CN<<", ">>zh<<"):
                if tag in tokens:
                    return [tag]
            # Some bilingual conversions use no leading language token.
            if any(t.startswith(">>") and t.endswith("<<") for t in tokens):
                raise ValueError("No Mandarin source tag in multilingual MT vocabulary")
            return []
    raise FileNotFoundError("Missing CT2 shared/source vocabulary or Marian vocab.json")


_CJK = r"\u3400-\u9fff\uf900-\ufaff"
_MARKER = re.compile(
    r"^\s*[\[(](?:music|applause|laughter|silence|inaudible|background noise)[\])]\s*[.!]?\s*$",
    re.I,
)


# The multilingual OPUS checkpoint can turn isolated salutations into
# unrelated phrases. Only match complete greetings, never part of a sentence.
_PUNCTUATION = str.maketrans(",!?;:", "，！？；：")
_GREETING = re.compile(
    r"^(good (?:morning|afternoon|evening|night)|goodbye|bye|hello|hi|hey)"
    r"(?:,? (everyone|everybody|all|folks))?[.!]*$", re.I)
_GREETINGS = {
    "good morning": "早上好", "good afternoon": "下午好", "good evening": "晚上好",
    "good night": "晚安", "goodbye": "再见", "bye": "再见",
    "hi": "你好", "hello": "你好", "hey": "嗨",
}
_BAD_TEXT = re.compile(r"[\ue000-\uf8ff\ufffd]")


def _greeting(en: str) -> str:
    match = _GREETING.fullmatch(en)
    if match is None:
        return ""
    phrase = _GREETINGS[match[1].casefold()]
    if match[2]:
        phrase = "大家好" if phrase in ("你好", "嗨") else "大家" + phrase
    return phrase + ("！" if en.endswith("!") else "。")


def _clean_chinese(text: str) -> str:
    """Join CJK pieces, preserving spaces within embedded Latin phrases."""
    text = " ".join(text.split())
    text = re.sub(rf"(?<=[{_CJK}]) +(?=[{_CJK}])", "", text)
    text = re.sub(r" +(?=[，。！？；：、）》】」』,.!?;:])", "", text)
    text = re.sub(r"(?<=[（《【「『]) +", "", text)
    text = re.sub(rf"(?<=[{_CJK}])([,!?;:])",
                  lambda m: m[1].translate(_PUNCTUATION), text)
    return re.sub(rf"(?<=[，。！？；：、]) +(?=[{_CJK}])", "", text)


class Engine:
    def __init__(self, asr_path: str, mt_path: str):
        # Importing or checking the service should not initialize a GPU.
        import ctranslate2
        from faster_whisper import WhisperModel
        import numpy as np
        import sentencepiece as spm

        self._np = np
        asr, mt = Path(asr_path), Path(mt_path)
        for path in (asr / "model.bin", asr / "tokenizer.json", mt / "model.bin"):
            if not path.is_file():
                raise FileNotFoundError(path)

        self._prefix = _language_token(mt)
        config = mt / "config.json"
        # Transformers-converted Marian models expect the source EOS explicitly.
        cfg = json.loads(config.read_text(encoding="utf-8")) if config.is_file() else {}
        self._suffix = [] if cfg.get("add_source_eos") else [cfg.get("eos_token", "</s>")]
        self._source = spm.SentencePieceProcessor(model_file=str(mt / "source.spm"))
        self._target = spm.SentencePieceProcessor(model_file=str(mt / "target.spm"))
        device = os.environ.get("SUBTITLE_DEVICE", "cuda")
        if device not in {"cuda", "cpu"}:
            raise ValueError("SUBTITLE_DEVICE must be cuda or cpu")
        compute = "int8_float16" if device == "cuda" else "int8"
        self._asr = WhisperModel(
            str(asr), device=device, compute_type=compute, local_files_only=True,
            cpu_threads=1, num_workers=1,
        )
        self._mt = ctranslate2.Translator(
            str(mt), device=device, compute_type=compute, inter_threads=1, intra_threads=1,
        )

    def warmup(self) -> None:
        self._recognize(self._np.zeros(16_000, dtype=self._np.float32))
        if not self.translate("It is a sunny day."):
            raise RuntimeError("The translation model returned an empty warmup result")

    def transcribe(self, pcm: bytes) -> str:
        """Accept a speech segment in 16 kHz mono little-endian signed PCM16."""
        if len(pcm) % 2:
            raise ValueError("Truncated PCM16 sample")
        if len(pcm) < 3200:
            return ""
        np = self._np
        audio = np.frombuffer(pcm, dtype="<i2").astype(np.float32)
        if np.max(np.abs(audio)) < 12:
            return ""
        audio *= 1.0 / 32768.0
        return self._recognize(audio)

    def _recognize(self, audio) -> str:
        segments, _ = self._asr.transcribe(
            audio, language="en", task="transcribe", beam_size=2, best_of=1,
            temperature=0.0, condition_on_previous_text=False, without_timestamps=True,
            vad_filter=False, word_timestamps=False, no_speech_threshold=0.55,
            log_prob_threshold=-1.0, no_repeat_ngram_size=4, max_new_tokens=96,
        )
        pieces = []
        for segment in segments:
            if segment.avg_logprob < -1.4 or (
                segment.no_speech_prob > 0.75 and segment.avg_logprob < -0.55
            ):
                continue
            text = segment.text.strip()
            if text and not _MARKER.fullmatch(text) and any(c.isalnum() for c in text):
                pieces.append(text)
        return " ".join(" ".join(pieces).split())

    def translate(self, en: str) -> str:
        en = " ".join(en.split())
        if not en:
            return ""
        if greeting := _greeting(en):
            return greeting
        tokens = self._source.encode(en, out_type=str) + self._suffix
        text = self._decode(self._prefix + tokens)
        # Try the bilingual default only for a damaged result. Never show
        # private-use glyphs. The overlay can fall back to the English source.
        if self._prefix and (not text or _BAD_TEXT.search(text)):
            text = self._decode(tokens)
        return "" if _BAD_TEXT.search(text) else text

    def _decode(self, source: list[str]) -> str:
        result = self._mt.translate_batch(
            [source], beam_size=3, num_hypotheses=1, max_input_length=512,
            max_decoding_length=min(192, max(24, 3 * len(source) + 8)),
            no_repeat_ngram_size=4, disable_unk=True,
        )[0]
        pieces = [
            t for t in result.hypotheses[0]
            if t not in {"<s>", "</s>", "<pad>"} and not (t.startswith(">>") and t.endswith("<<"))
        ]
        return _clean_chinese(self._target.decode(pieces)) if pieces else ""
