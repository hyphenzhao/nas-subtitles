"""Measure speech-end delay of synthetic fixtures against a local, staged GPU worker."""
import asyncio
import json
from pathlib import Path
import sys
import time
import wave

HERE = Path(__file__).resolve().parent
FIXTURES = HERE if (HERE / 'v11-long.wav').exists() else HERE.parent / '.browser-test'
sys.path.insert(0, str(HERE.parent / 'server'))
from service import Inference
from segments import Segmenter


async def run():
    engine = Inference()
    try:
        init = time.monotonic()
        await engine.run()
        print('warmup:',round(time.monotonic()-init,2),flush=True)
        for name in ['v11-mixed','v11-long','v11-short']:
            info = json.loads((FIXTURES / (name + '.json')).read_text())
            with wave.open(str(FIXTURES / (name + '.wav')), 'rb') as f:
                data = f.readframes(f.getnframes())
            assert len(data) == int(32000 * info['duration'])
            speech = info['speech']
            s = Segmenter()
            seen = []
            for i in range(0, len(data), 3200):
                for clip in s.feed(data[i:i+3200]):
                    assert clip.final
                    t = time.monotonic()
                    line = await engine.run(clip.audio)
                    elapsed = time.monotonic() - t
                    lag = round((i+3200)/32000 - speech[len(seen)]['end'] + elapsed, 3)
                    print(name, clip.number, 'estimated_after_speech', lag, 'seconds', line, flush=True)
                    assert lag > 0 and line['en'] and line['zh'], (name,clip.number)
                    seen.append(clip.number)
                    # Avoid back-to-back GPU work on a shared NAS.
                    await asyncio.sleep(.4)
            assert seen == list(range(1,len(speech)+1))
    finally:
        await engine.stop()

if __name__ == '__main__':
    asyncio.run(run())
