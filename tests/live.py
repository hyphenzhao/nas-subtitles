"""Run only against the intended NAS, using a local private pairing file and an English WAV."""
from pathlib import Path
import asyncio, base64, json, secrets, sys, time, wave
from websockets.asyncio.client import connect
from websockets.exceptions import ConnectionClosed, InvalidStatus
ROOT=Path(__file__).resolve().parent.parent
sys.path.insert(0,str(ROOT/'server'))
from protocol import Channel

site = ROOT / '.private' / 'network.json'
host = json.loads(site.read_text())['host'] if site.exists() else '127.0.0.1'
URL = f'ws://{host}:8421/v1/live'
ORIGIN='chrome-extension://' + 'a'*32
KEY=base64.urlsafe_b64decode((ROOT/'.private/pairing.txt').read_bytes().strip()+b'=')
def dial(origin=ORIGIN):
    return connect(URL,origin=origin,compression=None,open_timeout=5,proxy=None)
async def pair(ws,key=KEY):
    nonce=await ws.recv()
    rnd=secrets.token_bytes(16)
    ch=Channel(key, nonce+rnd,False)
    await ws.send(rnd+ch.seal(b'pair'))
    return ch,json.loads(ch.open(await ws.recv()))

async def main():
    try:
        async with dial('https://example.org/'): raise RuntimeError('website origin accepted')
    except InvalidStatus as e:
        assert e.response.status_code == 403
        print('Non-extension origin refused')
    async with dial() as ws:
        try:
            await pair(ws,secrets.token_bytes(32))
            raise RuntimeError('wrong key accepted')
        except ConnectionClosed as e:
            assert e.rcvd.code==4003
            print('Unpaired connection refused')
    async with dial() as ws:
        ch,msg=await pair(ws)
        assert msg['type']=='ready',msg
        async with dial() as second:
            _,response=await pair(second)
            assert response['type']=='error' and '另一个' in response['message']
            print('Concurrent client refused')
        with wave.open(str(ROOT/'.browser-test/english.wav'),'rb') as f:
            assert (f.getframerate(),f.getsampwidth(),f.getnchannels())==(16000,2,1)
            audio=f.readframes(f.getnframes())+bytes(32000)
        init=time.monotonic()
        for expected in ['loading','model_ready']:
            info=json.loads(ch.open(await asyncio.wait_for(ws.recv(),55)))
            assert info['type']==expected,info
        print('Model ready (s):',round(time.monotonic()-init,2),flush=True)
        start=time.monotonic()
        lines=[]
        async def listen():
            async for packet in ws:
                obj=json.loads(ch.open(packet))
                if obj['type']=='error': raise RuntimeError(obj['message'])
                assert obj['type']=='subtitle' and obj['epoch']==1
                lines.append(obj)
                print(round(time.monotonic()-start,2),obj,flush=True)
        reader=asyncio.create_task(listen())
        await ws.send(ch.seal(b'\x02'))
        for i in range(0,len(audio),3200):
            if reader.done(): await reader
            await ws.send(ch.seal(b'\x01'+audio[i:i+3200]))
            await asyncio.sleep(max(0,start+(i+3200)/32000-time.monotonic()))
        await asyncio.sleep(2)
        await ws.close()
        await reader
        assert sum(l['final'] for l in lines)>=2
        assert any(any('\u4e00'<=c<='\u9fff' for c in l['zh']) for l in lines)
        print('Live encrypted translation OK')
asyncio.run(main())
