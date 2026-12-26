"""Private LAN endpoint. One active tab, bounded work, no audio or transcript logs."""
import asyncio
import base64
from contextlib import suppress
from collections import OrderedDict
import ipaddress
from http import HTTPStatus
import json
import logging
from pathlib import Path
import re
import secrets
import signal
import struct
import sys
import time

from cryptography.exceptions import InvalidTag
from websockets.asyncio.server import serve
from websockets.exceptions import ConnectionClosed

from segments import Segmenter
from protocol import Channel

APP = Path(__file__).resolve().parent
ROOT = APP.parent
# Deployment settings live beside the pairing file, outside source control.
NETWORK_FILE = ROOT / 'run' / 'network.json'
NETWORK = json.loads(NETWORK_FILE.read_text(encoding='utf-8')) if NETWORK_FILE.exists() else {}
HOST, PORT = str(ipaddress.IPv4Address(NETWORK.get('host', '127.0.0.1'))), 8421
LAN = ipaddress.IPv4Network(NETWORK.get('network', '127.0.0.1/32'))
if ipaddress.ip_address(HOST) not in LAN or not LAN.is_private or not LAN.prefixlen:
    raise ValueError('Select a local IP address and its private subnet')
ORIGIN = re.compile(r'chrome-extension://[a-p]{32}')
IDLE_SECONDS = 45
LOG = logging.getLogger('nas-subtitles')


def restrict_peer(ws, request):
    if (request.path != '/v1/live' or not ws.remote_address or
            ipaddress.ip_address(ws.remote_address[0]) not in LAN):
        return ws.respond(HTTPStatus.FORBIDDEN, 'Forbidden\n')
    return None


class Inference:
    def __init__(self):
        self.proc = None
        self.lock = asyncio.Lock()
        self.used = 0

    async def start(self):
        if self.proc is not None and self.proc.returncode is None:
            return
        # Leave room for other GPU users. Don't fall back to a busy CPU.
        probe = await asyncio.create_subprocess_exec(
            '/usr/bin/nvidia-smi', '-i', '0', '--query-gpu=memory.free', '--format=csv,noheader,nounits',
            stdout=asyncio.subprocess.PIPE)
        out, _ = await asyncio.wait_for(probe.communicate(), 6)
        if probe.returncode or int(out.strip()) < 3200:
            raise MemoryError()
        self.proc = await asyncio.create_subprocess_exec(
            sys.executable, '-B', '-u', str(APP / 'worker.py'),
            stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE)
        if await asyncio.wait_for(self.proc.stdout.readline(), 45) != b'READY\n':
            raise RuntimeError('model startup failed')
        LOG.info('Model worker ready')

    async def run(self, audio=None):
        async with self.lock:
            try:
                await self.start()
                if audio is None:
                    return
                self.proc.stdin.write(struct.pack('!I', len(audio)) + audio)
                await self.proc.stdin.drain()
                result = await asyncio.wait_for(self.proc.stdout.readline(), 16)
                if not result:
                    raise RuntimeError('worker exited')
                return json.loads(result)
            except BaseException:
                await self.stop()
                raise
            finally:
                self.used = time.monotonic()

    async def stop(self):
        proc, self.proc = self.proc, None
        if proc is not None and proc.returncode is None:
            with suppress(ProcessLookupError):
                proc.terminate()
            try:
                await asyncio.wait_for(proc.wait(), 4)
            except asyncio.TimeoutError:
                with suppress(ProcessLookupError):
                    proc.kill()
                await proc.wait()
            LOG.info('Model worker released')

    async def expire(self):
        while True:
            await asyncio.sleep(3)
            async with self.lock:
                if self.proc and time.monotonic() - self.used >= IDLE_SECONDS:
                    await self.stop()


class Server:
    def __init__(self, secret):
        self.secret = secret
        self.infer = Inference()
        self.active = False
        self.handshakes = 0

    async def pair(self, ws):
        nonce = secrets.token_bytes(16)
        await ws.send(nonce)
        packet = await asyncio.wait_for(ws.recv(), 6)
        if not isinstance(packet, bytes) or len(packet) != 36:
            raise ValueError()
        secure = Channel(self.secret, nonce + packet[:16])
        if secure.open(packet[16:]) != b'pair':
            raise ValueError()
        return secure

    async def connect(self, ws):
        if (ws.request.path != '/v1/live' or not ws.remote_address or
                ipaddress.ip_address(ws.remote_address[0]) not in LAN or self.handshakes >= 8):
            await ws.close(1008)
            return
        self.handshakes += 1
        try:
            secure = await self.pair(ws)
        except (InvalidTag, ValueError, asyncio.TimeoutError, ConnectionClosed):
            await ws.close(4003)
            return
        finally:
            self.handshakes -= 1
        if self.active:
            await ws.send(secure.seal(dict(type='error', message='NAS 正在翻译另一个标签页，请先停止该任务')))
            return
        self.active = True
        try:
            await ws.send(secure.seal(dict(type='ready', pace=True)))
            await self.stream(ws, secure)
        except (ConnectionClosed, InvalidTag, asyncio.TimeoutError, ValueError):
            await ws.close(1008)
        finally:
            self.active = False

    async def stream(self, ws, secure):
        segmenter = Segmenter(pace='sentence')
        epoch = 0
        # Only keep the latest hypothesis per sentence while the GPU warms up.
        pending = OrderedDict()
        available = asyncio.Event()

        async def warm():
            await ws.send(secure.seal(dict(type='loading')))
            await self.infer.run()
            await ws.send(secure.seal(dict(type='model_ready')))

        async def infer_loop():
            try:
                await warm()
                while True:
                    await available.wait()
                    if not pending:
                        available.clear()
                        continue
                    if getattr(self.infer, 'proc', True) is None:
                        await warm()
                        continue
                    (gen, _), clip = pending.popitem(last=False)
                    if gen != epoch:
                        continue
                    result = await self.infer.run(clip.audio)
                    if gen == epoch and result['en'] and (clip.final or segmenter.pace == 'live'):
                        await ws.send(secure.seal(dict(type='subtitle', epoch=gen, id=clip.number,
                                                       final=clip.final, **result)))
            except ConnectionClosed:
                return
            except Exception as exc:
                LOG.error('Model failure: %s', type(exc).__name__)
                msg = ('NAS 可用显存不足，请稍后再试' if isinstance(exc, MemoryError)
                       else 'NAS 推理服务暂不可用，请检查服务日志')
                with suppress(ConnectionClosed):
                    await ws.send(secure.seal(dict(type='error', message=msg)))
                    await ws.close(1011)

        task = asyncio.create_task(infer_loop())
        credit, last = 96000, time.monotonic()
        try:
            while True:
                packet = await asyncio.wait_for(ws.recv(), 40)
                if not isinstance(packet, bytes):
                    raise ValueError()
                data = secure.open(packet)
                now = time.monotonic()
                credit = min(96000, credit + (now-last)*40000) - max(80, len(data))
                last = now
                if credit < 0:
                    raise ValueError()
                if data == b'\x02':
                    epoch += 1
                    segmenter = Segmenter(pace=segmenter.pace)
                    pending.clear()
                    available.clear()
                elif data in (b'\x03\x00', b'\x03\x01'):
                    # A display preference should never discard the current phrase.
                    segmenter.pace = 'live' if data[1] else 'sentence'
                    if segmenter.pace == 'sentence':
                        for key in [k for k, c in pending.items() if not c.final]:
                            del pending[key]
                elif data[:1] == b'\x01' and len(data) % 2 and len(data) > 1:
                    for clip in segmenter.feed(data[1:]):
                        pending[epoch, clip.number] = clip
                        if len(pending) > 8:
                            pending.popitem(last=False)
                        available.set()
                else:
                    raise ValueError()
        finally:
            task.cancel()
            with suppress(asyncio.CancelledError, ConnectionClosed):
                await task


async def main():
    keyfile = ROOT / 'run' / 'pairing.txt'
    if keyfile.stat().st_mode & 0o077:
        raise PermissionError('Pairing file must be private')
    key = base64.urlsafe_b64decode(keyfile.read_bytes().strip() + b'=')
    if len(key) != 32:
        raise ValueError('Invalid secret')
    service = Server(key)
    stop = asyncio.Event()
    for sig in (signal.SIGINT, signal.SIGTERM):
        asyncio.get_running_loop().add_signal_handler(sig, stop.set)
    cleanup = asyncio.create_task(service.infer.expire())
    async with serve(service.connect, HOST, PORT, origins=[ORIGIN], compression=None,
                     process_request=restrict_peer,
                     max_size=32768, max_queue=12, open_timeout=7, close_timeout=2,
                     ping_interval=15, ping_timeout=18, server_header=None):
        LOG.info('Listening on %s:%d, single session', HOST, PORT)
        await stop.wait()
    cleanup.cancel()
    with suppress(asyncio.CancelledError):
        await cleanup
    await service.infer.stop()


if __name__ == '__main__':
    logging.basicConfig(level=logging.INFO, format='%(levelname)s %(message)s')
    logging.getLogger('websockets').setLevel(logging.CRITICAL)
    asyncio.run(main())
