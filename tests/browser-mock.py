"""Exercise actual browser capture, pairing, VAD and display without a GPU or LAN server."""
import asyncio
import base64
import ipaddress
from pathlib import Path
import secrets
import sys
from tempfile import NamedTemporaryFile

from websockets.asyncio.server import serve

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'server'))
import service


class StandIn:
    """Vary the rendering load by the duration of the real detected utterance."""

    def __init__(self):
        self.count = 0

    async def run(self, audio=None):
        if not audio:
            return None
        self.count += 1
        seconds = len(audio) / 32000
        if seconds >= 4.5:
            return {
                'en': f'Before we leave the house, please check the weather and take everything we need for trip {self.count}.',
                'zh': f'出门前请查看天气，带好第 {self.count} 次旅行需要的所有物品。',
            }
        if seconds >= 2:
            return {'en': f'Today we will discuss topic {self.count}.', 'zh': f'今天我们来讨论第 {self.count} 个话题。'}
        return {'en': f'Question {self.count}?', 'zh': f'问题 {self.count}？'}


async def test():
    token = secrets.token_bytes(32)
    service.LAN = ipaddress.ip_network('127.0.0.0/8')
    endpoint = service.Server(token)
    endpoint.infer = StandIn()
    async with serve(endpoint.connect, '127.0.0.1', 0, origins=[service.ORIGIN], compression=None) as ws:
        port = ws.sockets[0].getsockname()[1]
        with NamedTemporaryFile(dir=ROOT / '.browser-test', prefix='mock-') as key:
            key.write(base64.urlsafe_b64encode(token).rstrip(b'='))
            key.flush()
            child = await asyncio.create_subprocess_exec(
                str(ROOT / 'tests/browser-run.sh'), key.name, f'ws://127.0.0.1:{port}/v1/live', cwd=ROOT)
            code = await child.wait()
            assert code == 0 and endpoint.infer.count >= 4, (code, endpoint.infer.count)


if __name__ == '__main__':
    asyncio.run(test())
