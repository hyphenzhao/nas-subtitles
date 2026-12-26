"""Send a browser accelerator only to a dedicated, temporary Xvfb instance."""
import ctypes as ct
import os
import sys
import time
from pathlib import Path

display = os.environ['DISPLAY']
auth = Path(os.environ['XAUTHORITY'])
assert display.startswith(':') and display[1:].isdecimal() and int(display[1:]) >= 99
assert auth.parent.name.startswith('xvfb-run.') and auth.name == 'Xauthority'
pid = int(Path('/tmp/.X'+display[1:]+'-lock').read_text().strip())
assert Path('/proc/'+str(pid)+'/exe').resolve().name == 'Xvfb'
assert str(auth).encode() in Path('/proc/'+str(pid)+'/cmdline').read_bytes().split(b'\0')
x = ct.CDLL('libX11.so.6')
test = ct.CDLL('libXtst.so.6')
x.XOpenDisplay.restype = ct.c_void_p
x.XKeysymToKeycode.argtypes = [ct.c_void_p,ct.c_ulong]
x.XKeysymToKeycode.restype = ct.c_ubyte
x.XStringToKeysym.restype = ct.c_ulong
d = ct.c_void_p(x.XOpenDisplay(None))
assert d
keys = sys.argv[1].split('+')
codes = [x.XKeysymToKeycode(d, x.XStringToKeysym(k.encode())) for k in keys]
assert all(codes)
for down, seq in ((1,codes),(0,codes[::-1])):
    for c in seq:
        assert test.XTestFakeKeyEvent(d,c,down,0)
        x.XFlush(d)
        time.sleep(.04)
x.XSync(d,0)
x.XCloseDisplay(d)
