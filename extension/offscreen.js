'use strict';
let current = null;
function notify(s, type, data = {}) {
  return chrome.runtime.sendMessage({target: 'worker', id: s.id, type, ...data});
}
function stop(s) {
  if (!s || s !== current) return;
  current = null;
  clearInterval(s.keepalive);
  if (s.tap) s.tap.port.onmessage = null;
  s.stream?.getTracks().forEach(t => t.stop());
  s.context?.close().catch(() => {});
  try { s.transport?.close(); } catch {}
}
function failed(s, error) {
  if (current !== s) return;
  stop(s);
  notify(s, 'closed', {error: String(error || '已与 NAS 断开，请重新开始。')}).catch(() => {});
}
function consume(s, method, ...args) {
  if (!s.ready || s !== current) return;
  try {
    const result = s.transport[method](...args);
    result?.catch?.(e => failed(s, e.message));
  } catch (e) { failed(s, e.message); }
}
async function begin(s, {streamId, url, token}) {
  let step = 'capture';
  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: {mandatory: {chromeMediaSource: 'tab', chromeMediaSourceId: streamId}},
      video: false
    });
    if (s !== current) {
      stream.getTracks().forEach(t => t.stop());
      return;
    }
    s.stream = stream;
    stream.getAudioTracks()[0].onended = () => failed(s, '标签页已停止提供音频。');
    const context = s.context = new AudioContext();
    const source = context.createMediaStreamSource(stream);
    // tabCapture consumes the original sound. Only this unfiltered branch is audible.
    source.connect(context.destination);
    await context.resume();
    step = 'audio';
    await context.audioWorklet.addModule(chrome.runtime.getURL('pcm.js'));
    if (s !== current) return;
    const tap = s.tap = new AudioWorkletNode(context, 'nas-pcm16', {
      numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1],
      channelCount: 1, channelCountMode: 'explicit', channelInterpretation: 'speakers'
    });
    tap.onprocessorerror = () => failed(s, '音频处理已中断，请重新开始。');
    tap.port.onmessage = e => {
      s.lastAudio = performance.now();
      consume(s, 'sendAudio', e.data);
    };
    // Four-pole low-pass filter before downsampling. The worklet outputs only silence.
    let branch = source;
    for (const q of [0.541196, 1.306563]) {
      const filter = context.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.value = Math.min(6800, context.sampleRate * 0.42);
      filter.Q.value = 20 * Math.log10(q);
      branch.connect(filter);
      branch = filter;
    }
    branch.connect(tap).connect(context.destination);
    step = 'server';
    s.transport = new NasTransport({
      url, token,
      onMessage(line) {
        if (s !== current) return;
        if (line.type === 'error') failed(s, line.message);
        if (line.type === 'loading' || line.type === 'model_ready') {
          notify(s, line.type === 'loading' ? 'warming' : 'ready').catch(() => stop(s));
        }
        if (line.type === 'subtitle') {
          const {en, zh, final, id} = line;
          notify(s, 'subtitle', {line: {en, zh, final, id}}).catch(() => stop(s));
        }
      },
      onClose: reason => failed(s, reason)
    });
    await s.transport.connect();
    if (s !== current) return;
    s.ready = true;
    consume(s, 'setPace', s.pace);
    s.lastAudio = performance.now();
    // While paused, keep the connection open without continuously sending silence.
    s.keepalive = setInterval(() => {
      if (performance.now() - s.lastAudio > 5000) consume(s, 'sendAudio', new ArrayBuffer(640));
    }, 10000);
  } catch (e) {
    const error = step === 'capture' ? '未能捕获音频。请关闭其他取音插件，再点击开始。' :
      step === 'audio' ? '无法处理音频，请更新 Chrome 或 Edge。' :
      e.message || '无法连接 NAS，请检查地址和配对码。';
    failed(s, error);
  }
}
chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (sender.id !== chrome.runtime.id || sender.url !== chrome.runtime.getURL('worker.js') ||
      message?.target !== 'engine') return;
  if (message.type === 'start') {
    stop(current);
    current = {id: message.id, ready: false, pace: message.pace};
    void begin(current, message);
  } else if (current && current.id === message.id) {
    if (message.type === 'stop') stop(current);
    if (message.type === 'pace') {
      current.pace = message.pace;
      consume(current, 'setPace', current.pace);
    }
    if (message.type === 'reset') {
      current.tap?.port.postMessage('reset');
      consume(current, 'reset');
    }
  }
  reply({ok: true});
});
