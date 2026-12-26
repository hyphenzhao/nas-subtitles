"""A disposable, single-client inference worker. Never persist user content."""
import json
import os
from pathlib import Path
import struct
import sys
import time

from engine import Engine


def main():
    # Restrict only this worker, without changing the host scheduler.
    available = sorted(os.sched_getaffinity(0))
    os.sched_setaffinity(0, available[:3])
    root = Path(__file__).resolve().parent.parent / "models"
    model = Engine(str(root / 'asr'), str(root / 'mt'))
    model.warmup()
    print('READY', flush=True)
    while header := sys.stdin.buffer.read(4):
        (size,) = struct.unpack('!I', header)
        if not 0 < size <= 32000 * 10:
            raise ValueError('invalid audio length')
        audio = sys.stdin.buffer.read(size)
        if len(audio) != size:
            return
        t = time.monotonic()
        en = model.transcribe(audio)
        zh = model.translate(en) if en else ""
        print(json.dumps({'en': en, 'zh': zh, 'ms': round(1000 * (time.monotonic() - t))}), flush=True)


if __name__ == '__main__':
    main()
