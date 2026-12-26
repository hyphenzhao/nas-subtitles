// A filtered, mono input is provided by the Web Audio graph. Preserve the
// fractional position and previous sample across render quanta, including 44.1 kHz.
class Pcm16 extends AudioWorkletProcessor {
  constructor() {
    super();
    this.stride = sampleRate / 16000;
    this.pos = 0;
    this.count = 0;
    this.last = 0;
    this.quietFrames = 0;
    this.nonzero = false;
    this.frame = new DataView(new ArrayBuffer(3200)); // 100 ms
    this.port.onmessage = () => {
      this.count = this.pos = this.last = this.quietFrames = 0;
      this.nonzero = false;
    };
  }
  process(inputs) {
    const x = inputs[0][0];
    if (!x?.length) return true;
    while (this.pos < x.length - 1) {
      const i = Math.floor(this.pos);
      const a = i < 0 ? this.last : x[i];
      const v = a + (x[i + 1] - a) * (this.pos - i);
      const pcm = Math.max(-32768, Math.min(32767, Math.round(v * 32768)));
      if (pcm) this.nonzero = true;
      this.frame.setInt16(this.count * 2, pcm, true);
      if (++this.count === 1600) {
        // Keep the sentence-ending silence, then suppress purely digital zero
        // frames from paused players. Never gate quiet speech or background audio.
        this.quietFrames = this.nonzero ? 0 : this.quietFrames + 1;
        if (this.quietFrames <= 12) {
          const data = this.frame.buffer;
          this.port.postMessage(data, [data]);
          this.frame = new DataView(new ArrayBuffer(3200));
        }
        this.nonzero = false;
        this.count = 0;
      }
      this.pos += this.stride;
    }
    this.pos -= x.length;
    this.last = x[x.length - 1];
    return true;
  }
}
registerProcessor('nas-pcm16', Pcm16);
