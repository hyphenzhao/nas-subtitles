// The 256-bit pairing secret stays in the extension. Each connection has fresh
// keys in both directions. AES-GCM authenticates the implicit message counter.
(() => {
  const enc = new TextEncoder(), dec = new TextDecoder();
  const iv = n => {
    const a = new Uint8Array(12);
    new DataView(a.buffer).setBigUint64(4, BigInt(n));
    return a;
  };
  const join = (a, b) => {
    const data = new Uint8Array(a.byteLength + b.byteLength);
    data.set(new Uint8Array(a)); data.set(new Uint8Array(b), a.byteLength);
    return data;
  };
  class NasTransport {
    constructor({url, token, onMessage, onClose}) {
      Object.assign(this, {url, token, onMessage, onClose});
      this.out = this.inc = this.epoch = 0;
      this.receiveQueue = this.sendQueue = Promise.resolve();
      this.pending = 0;
    }
    async connect() {
      if (!/^[\w-]{43}$/.test(this.token)) throw Error('配对码格式不正确');
      if (!crypto.subtle) throw Error('浏览器不支持安全配对');
      const raw = Uint8Array.from(atob(this.token.replaceAll('-', '+').replaceAll('_', '/') + '='), c => c.charCodeAt(0));
      this.key = await crypto.subtle.importKey('raw', raw, 'HKDF', false, ['deriveKey']);
      if (this.closed) throw Error('连接已取消');
      return new Promise((resolve,reject) => {
        this.accept = resolve; this.reject = reject;
        const socket = this.socket = new WebSocket(this.url);
        socket.binaryType = 'arraybuffer';
        this.timer = setTimeout(() => this.fail('连接超时，请检查 NAS 地址或配对码'), 12000);
        socket.onmessage = e => {
          this.receiveQueue = this.receiveQueue.then(() => this.receive(e.data))
            .catch(() => this.fail('无法验证 NAS，请检查配对码'));
        };
        socket.onclose = e => {
          const msg = e.code === 4003 ? '配对码错误，请重新配对' :
            this.ready ? '翻译服务已断开，请重新开始' : '连接失败，请确认设备在同一局域网、服务已启动';
          this.receiveQueue.finally(() => this.fail(msg));
        };
      });
    }
    async receive(data) {
      if (this.closed) return;
      if (!(data instanceof ArrayBuffer)) throw Error();
      if (!this.sendKey) {
        if (data.byteLength !== 16) throw Error();
        const cr = crypto.getRandomValues(new Uint8Array(16));
        const salt = join(data, cr);
        const derive = (dir,usage) => crypto.subtle.deriveKey(
          {name:'HKDF',hash:'SHA-256',salt,info:enc.encode('nas-subtitles/v1/' + dir)},
          this.key,{name:'AES-GCM',length:256},false,[usage]);
        this.sendKey = await derive('client','encrypt');
        this.recvKey = await derive('server','decrypt');
        this.socket.send(join(cr, await this.encrypt(enc.encode('pair'))));
        return;
      }
      const bytes = await crypto.subtle.decrypt({name:'AES-GCM',iv:iv(this.inc++)},this.recvKey,data);
      const msg = JSON.parse(dec.decode(bytes));
      if (this.closed) return;
      if (!this.ready) {
        if (msg.type !== 'ready') return this.fail(msg.message || '服务暂不可用');
        this.supportsPace = msg.pace === true;
        clearTimeout(this.timer); this.ready = true; this.accept(); return;
      }
      if (msg.type === 'subtitle' && msg.epoch !== this.epoch) return;
      if (msg.type === 'error') { this.fail(msg.message || '推理服务不可用'); return; }
      this.onMessage(msg);
    }
    encrypt(bytes) {
      return crypto.subtle.encrypt({name:'AES-GCM',iv:iv(this.out++)},this.sendKey,bytes);
    }
    send(payload) {
      if (!this.ready || this.closed) return;
      if (this.pending > 64 || this.socket.bufferedAmount > 128000) return this.fail('网络拥堵，已暂停翻译');
      ++this.pending;
      this.sendQueue = this.sendQueue.then(async () => {
        if (!this.closed) this.socket.send(await this.encrypt(payload));
      }).catch(() => this.fail('音频传输中断')).finally(() => --this.pending);
    }
    sendAudio(buffer) { this.send(join(new Uint8Array([1]),buffer)); }
    setPace(pace) {
      // Older NAS versions can still be used. Their drafts are hidden in the overlay.
      if (this.supportsPace) this.send(new Uint8Array([3, pace === 'live' ? 1 : 0]));
    }
    reset() {
      if (this.ready && !this.closed) { ++this.epoch; this.send(new Uint8Array([2])); }
    }
    fail(reason) {
      if (this.closed) return;
      this.close(reason);
      if (this.ready) this.onClose(reason);
    }
    close(reason) {
      if (this.closed) return;
      this.closed = true;
      clearTimeout(this.timer); this.socket?.close();
      if (!this.ready) this.reject?.(Error(reason || '连接已取消'));
    }
  }
  globalThis.NasTransport = NasTransport;
})();
