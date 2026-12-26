"""Exercise the authenticated message stream without starting a GPU worker."""
import asyncio
from contextlib import suppress
import json
import os
from pathlib import Path
import sys
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'server'))
from protocol import Channel
from segments import FRAME
import service


class MemorySocket:
    def __init__(self):
        self.sent = asyncio.Queue()
        self.incoming = asyncio.Queue()
        self.receiving = asyncio.Event()

    async def send(self, data):
        self.sent.put_nowait(data)

    async def recv(self):
        self.receiving.set()
        return await self.incoming.get()


class TestVad:
    def __init__(self, mode):
        self.mode = mode

    def is_speech(self, frame, rate):
        return any(frame)


class StandIn:
    def __init__(self):
        self.started = asyncio.Event()
        self.release = asyncio.Event()
        self.release.set()

    async def run(self, audio=None):
        if audio is not None:
            self.started.set()
            await self.release.wait()
            return {'en': 'Test.', 'zh': '测试。', 'bytes': len(audio)}


class PaceTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.vad = patch('segments.webrtcvad.Vad', TestVad)
        self.vad.start()
        self.addCleanup(self.vad.stop)
        secret, salt = os.urandom(32), os.urandom(32)
        self.socket = MemorySocket()
        self.client = Channel(secret, salt, False)
        self.server = service.Server(secret)
        self.server.infer = StandIn()
        self.task = asyncio.create_task(self.server.stream(self.socket, Channel(secret, salt)))
        self.assertEqual((await self.read())['type'], 'loading')
        self.assertEqual((await self.read())['type'], 'model_ready')

    async def asyncTearDown(self):
        self.task.cancel()
        with suppress(asyncio.CancelledError):
            await self.task

    async def read(self):
        packet = await asyncio.wait_for(self.socket.sent.get(), 1)
        return json.loads(self.client.open(packet))

    async def write(self, payload):
        await asyncio.wait_for(self.socket.receiving.wait(), 1)
        self.socket.receiving.clear()
        self.socket.incoming.put_nowait(self.client.seal(payload))
        await asyncio.wait_for(self.socket.receiving.wait(), 1)

    async def audio(self, frames, voice=True):
        while frames > 0:
            n = min(40, frames)
            await self.write(b'\x01' + (b'\x01' if voice else b'\x00') * (FRAME * n))
            frames -= n

    async def test_legacy_defaults_to_one_final_without_drafts(self):
        await self.audio(111)
        self.assertFalse(self.server.infer.started.is_set())
        await self.audio(22, False)
        msg = await self.read()
        self.assertTrue(msg['final'])
        self.assertEqual(msg['epoch'], 0)
        self.assertTrue(self.socket.sent.empty())

    async def test_mode_change_preserves_audio_and_survives_seek(self):
        await self.audio(74)
        await self.write(b'\x03\x01')
        await self.audio(32)
        msg = await self.read()
        self.assertFalse(msg['final'])
        self.assertEqual(msg['bytes'], 106 * FRAME)
        await self.write(b'\x02')
        # A short phrase closes after 16 quiet frames in live mode, 15 in
        # sentence mode. The returned length also proves the seek dropped audio.
        await self.audio(10)
        await self.audio(17, False)
        msg = await self.read()
        self.assertEqual((msg['id'], msg['epoch'], msg['final']), (1, 1, True))
        self.assertEqual(msg['bytes'], 26 * FRAME)

    async def test_inflight_draft_is_suppressed_after_pace_change(self):
        self.server.infer.release.clear()
        await self.write(b'\x03\x01')
        await self.audio(106)
        await asyncio.wait_for(self.server.infer.started.wait(), 1)
        await self.write(b'\x03\x00')
        await self.audio(22, False)
        self.server.infer.release.set()
        msg = await self.read()
        self.assertTrue(msg['final'])
        self.assertGreater(msg['bytes'], 106 * FRAME)
        self.assertTrue(self.socket.sent.empty())


if __name__ == '__main__':
    unittest.main()
