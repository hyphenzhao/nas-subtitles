"""Local, repeatable speech for the subtitle smoke test. Requires libespeak-ng."""
from ctypes import CDLL, c_int, c_void_p, c_short, POINTER, CFUNCTYPE, string_at
from pathlib import Path
from array import array
import sys
import wave

DIR = Path(__file__).resolve().parent.parent / '.browser-test'
DIR.mkdir(exist_ok=True)
es = CDLL('libespeak-ng.so.1')
rate = es.espeak_Initialize(2, 80, None, 0)
assert rate > 0
samples = array('h')
@CFUNCTYPE(c_int, POINTER(c_short), c_int, c_void_p)
def collect(ptr, count, _):
    if ptr and count:
        samples.frombytes(string_at(ptr, 2 * count))
    return 0

es.espeak_SetSynthCallback(collect)
assert es.espeak_SetVoiceByName(b'en-us') == 0
es.espeak_SetParameter(1,148,0)
phrases = [
    "Good morning. Welcome to our English class.",
    "Today, we are going to talk about the weather.",
    "The weather is beautiful today.",
    "The sun is shining, and the sky is blue.",
    "Thank you for watching this video.",
]
for phrase in phrases:
    data = phrase.encode('utf-8')
    assert es.espeak_Synth(data, len(data)+1, 0, 1, 0, 1, None, None) == 0
    es.espeak_Synchronize()
    samples.extend(array('h',[0]) * (rate//2))
es.espeak_Terminate()
def get_sample(offset):
    pos = offset*rate / 16000
    j=int(pos)
    frac = pos-j
    return round(samples[j]*(1-frac) + samples[j+1]*frac)

output = array('h', (get_sample(i) for i in range(int((len(samples)-1)*16000/rate))))
if sys.byteorder != 'little': output.byteswap()
with wave.open(str(DIR/'english.wav'), 'wb') as f:
    f.setnchannels(1)
    f.setsampwidth(2)
    f.setframerate(16000)
    f.writeframes(output.tobytes())
print('Fixture', DIR/'english.wav', len(output)/16000, 'seconds')

# A local VP8/Opus clip exercises an ordinary video element and fullscreen.
import subprocess
subprocess.run([
    'gst-launch-1.0', '-q', 'webmmux', 'name=mux', '!', 'filesink',
    'location='+str(DIR/'english.webm'), 'filesrc', 'location='+str(DIR/'english.wav'),
    '!', 'wavparse', '!', 'audioconvert', '!', 'audioresample', '!', 'opusenc', '!', 'queue', '!', 'mux.',
    'videotestsrc', 'pattern=ball', 'background-color=0xff142344', 'foreground-color=0xff52b5e3',
    'num-buffers=225', '!', 'video/x-raw,width=800,height=450,framerate=15/1',
    '!', 'vp8enc', 'deadline=1', '!', 'queue', '!', 'mux.'
],check=True,timeout=30)
