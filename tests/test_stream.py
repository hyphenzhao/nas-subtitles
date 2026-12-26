from pathlib import Path
import os,sys,unittest
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'server'))
from protocol import Channel
from segments import Segmenter,FRAME
from cryptography.exceptions import InvalidTag

class StreamTests(unittest.TestCase):
    def test_round_trip_and_counter(self):
        key,salt=os.urandom(32),os.urandom(32)
        c,s=Channel(key,salt,False),Channel(key,salt)
        packet=c.seal(b'pair')
        self.assertEqual(s.open(packet),b'pair')
        with self.assertRaises(InvalidTag): s.open(packet)
        with self.assertRaises(InvalidTag): c.open(packet)
        self.assertEqual(c.open(s.seal(b'ok')),b'ok')
        with self.assertRaises(InvalidTag): Channel(key,os.urandom(32)).open(packet)
    def test_vad_no_spurious_silence(self):
        s=Segmenter()
        self.assertFalse(list(s.feed(bytes(300*FRAME))))
    def test_segmentation(self):
        s=Segmenter()
        class Vad:
            def is_speech(self,frame,rate):return frame[0]>0
        s.vad=Vad()
        packet=(b'x'*FRAME*365)+(bytes(FRAME*20))
        clips=[]
        for i in range(0,len(packet),779):clips.extend(s.feed(packet[i:i+779]))
        self.assertEqual([(c.number,c.final) for c in clips],[(1,False),(1,False),(1,True),(2,True)])
        self.assertEqual(max(len(c.audio) for c in clips),300*FRAME)

if __name__=='__main__':unittest.main()
