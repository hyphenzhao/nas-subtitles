"""Drive the real browser, pairing, encryption, and VAD without a GPU or a LAN server."""
import asyncio
import ipaddress
import secrets
from pathlib import Path
from tempfile import NamedTemporaryFile
import sys
sys.path.insert(0,str(Path(__file__).resolve().parent.parent/'server'))
import service
from websockets.asyncio.server import serve

class StandIn:
    count=0
    async def run(self,audio=None):
        if audio:
            self.count+=1
            return {'en':'This is the English sentence number '+str(self.count)+'.',
                    'zh':'这是第 '+str(self.count)+' 条英语测试字幕。'}
async def test():
    token=secrets.token_bytes(32)
    service.LAN=ipaddress.ip_network('127.0.0.0/8')
    endpoint=service.Server(token)
    endpoint.infer=StandIn()
    async with serve(endpoint.connect,'127.0.0.1',0,origins=[service.ORIGIN],compression=None) as ws:
        port=ws.sockets[0].getsockname()[1]
        with NamedTemporaryFile(dir='.browser-test',prefix='mock-') as key:
            import base64
            key.write(base64.urlsafe_b64encode(token).rstrip(b'='))
            key.flush()
            child=await asyncio.create_subprocess_exec('tests/browser-run.sh',key.name,f'ws://127.0.0.1:{port}/v1/live')
            code=await child.wait()
            assert code==0 and endpoint.infer.count>=2,(code,endpoint.infer.count)

if __name__=='__main__':asyncio.run(test())
