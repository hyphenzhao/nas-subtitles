"""Rebuild the local subtitle fixtures. No external media or user recordings."""
from array import array
from ctypes import CDLL, CFUNCTYPE, POINTER, c_int, c_short, c_void_p, string_at
import json
import math
from pathlib import Path
import subprocess
import sys
import wave

OUT = Path(__file__).resolve().parents[1] / '.browser-test'
OUT.mkdir(exist_ok=True)
# Text, speaking rate in words per minute, trailing silence in seconds.
CLIPS = {
    'v11-mixed': [
        ('Good morning.', 145, .58),
        ('Welcome to our English class.', 148, .65),
        ('The sun is shining today.', 150, .55),
        ('Before we leave the house, please check the weather and make sure you have everything you need for the trip.', 153, .72),
        ('Are you ready?', 151, .52),
        ('Yes, I am ready.', 145, .60),
        ('Our train will arrive at the station in ten minutes and then we can walk to the park together.', 156, .73),
        ('Thank you for watching this video.', 140, 1.0),
    ],
    'v11-short': [
        ('Hello.', 152, .42), ('Good morning.', 149, .46), ('How are you?', 156, .43),
        ('I am fine.', 142, .55), ('Look at the sky.', 148, .6),
        ('It is beautiful.', 143, .52), ('See you tomorrow.', 147, 1.0),
    ],
    'v11-long': [
        ('The best time to visit the city is in the early morning when the streets are quiet and the shops are just starting to open.', 161, .62),
        ('After breakfast we are going to take the train to the mountains to see the river and have lunch with our friends before we come home.', 160, 1.0),
    ],
    # Retain the original smoke-test sample used by tests/live.py.
    'english': [
        ('Good morning. Welcome to our English class.', 148, .5),
        ('Today, we are going to talk about the weather.', 148, .5),
        ('The weather is beautiful today.', 148, .5),
        ('The sun is shining, and the sky is blue.', 148, .5),
        ('Thank you for watching this video.', 148, .5),
    ],
}


def synthesize(es, rate, name, phrases):
    samples = array('h', [0]) * (0 if name == 'english' else rate // 5)

    @CFUNCTYPE(c_int, POINTER(c_short), c_int, c_void_p)
    def collect(ptr, count, _):
        if ptr and count:
            samples.frombytes(string_at(ptr, 2 * count))
        return 0

    es.espeak_SetSynthCallback(collect)
    timing = []
    for text, speed, gap in phrases:
        ts = len(samples) / rate
        es.espeak_SetParameter(1, speed, 0)
        data = text.encode('utf8')
        if es.espeak_Synth(data, len(data) + 1, 0, 1, 0, 1, None, None) != 0:
            raise RuntimeError('Speech synthesis failed')
        es.espeak_Synchronize()
        timing.append(dict(start=round(ts, 3), end=round(len(samples) / rate, 3), text=text))
        samples.extend(array('h', [0]) * round(rate * gap))

    def resample(i):
        pos = i * rate / 16000
        j = int(pos)
        f = pos - j
        return round(samples[j] * (1 - f) + samples[j + 1] * f)

    pcm = array('h', (resample(i) for i in range(int((len(samples) - 1) * 16000 / rate))))
    if sys.byteorder != 'little':
        pcm.byteswap()
    with wave.open(str(OUT / f'{name}.wav'), 'wb') as out:
        out.setnchannels(1)
        out.setsampwidth(2)
        out.setframerate(16000)
        out.writeframes(pcm.tobytes())
    duration = len(pcm) / 16000
    (OUT / f'{name}.json').write_text(json.dumps(dict(duration=duration, speech=timing), indent=2) + '\n')
    return duration


def mux(name, duration):
    subprocess.run([
        'gst-launch-1.0', '-q', 'webmmux', 'name=mux', '!', 'filesink',
        'location=' + str(OUT / f'{name}.webm'), 'filesrc', 'location=' + str(OUT / f'{name}.wav'),
        '!', 'wavparse', '!', 'audioconvert', '!', 'audioresample', '!', 'opusenc', '!', 'queue', '!', 'mux.',
        'videotestsrc', 'pattern=ball', 'background-color=0xff142344', 'foreground-color=0xff52b5e3',
        f'num-buffers={math.ceil(duration * 15)}', '!', 'video/x-raw,width=800,height=450,framerate=15/1',
        '!', 'vp8enc', 'deadline=1', '!', 'queue', '!', 'mux.',
    ], check=True, timeout=45)


def main():
    es = CDLL('libespeak-ng.so.1')
    rate = es.espeak_Initialize(2, 80, None, 0)
    if rate <= 0 or es.espeak_SetVoiceByName(b'en-us') != 0:
        raise RuntimeError('libespeak-ng with the en-us voice is required')
    try:
        for name, phrases in CLIPS.items():
            duration = synthesize(es, rate, name, phrases)
            mux(name, duration)
            print(f'{name}: {duration:.3f}s, {len(phrases)} utterances')
    finally:
        es.espeak_Terminate()


if __name__ == '__main__':
    main()
