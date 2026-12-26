(() => {
  'use strict';
  // Re-injection is expected after an extension reload or a new recording.
  globalThis.__nasCaptionDispose?.();
  const host = document.createElement('div');
  host.id = 'nas-subtitles-overlay';
  const set = (key, value) => host.style.setProperty(key, value, 'important');
  set('all', 'initial');
  for (const [key, value] of Object.entries({
    display: 'none', position: 'fixed', 'z-index': '2147483647', 'pointer-events': 'none',
    margin: '0', padding: '0', border: 'none', inset: 'auto', background: 'transparent',
    'text-align': 'center', 'transform': 'translate(-50%,-100%)', 'box-sizing': 'border-box',
    height: 'auto', overflow: 'visible', isolation: 'isolate', direction: 'ltr'
  })) set(key, value);

  const shadow = host.attachShadow({mode: 'closed'});
  const sheet = document.createElement('style');
  sheet.textContent = `
    .box { display:inline-flex; flex-direction:column; align-items:center; gap:.17em;
      padding:.35em .72em .42em; border-radius:.42em; background:rgba(5,10,14,.82);
      color:#fff; box-sizing:border-box; max-width:100%; text-shadow:0 1px 2px #000;
      -webkit-font-smoothing:antialiased; overflow-wrap:anywhere; white-space:pre-wrap;
      font:600 24px/1.36 system-ui,"PingFang SC","Microsoft YaHei","Noto Sans CJK SC",sans-serif; }
    .en { font-size:.74em; font-weight:480; color:#e0e9ed; line-height:1.3; }
    .hint { font-size:15px; font-weight:530; padding:9px 15px; border-radius:20px; }
    .hint span:first-child::before { content:""; display:inline-block; height:8px; width:8px;
      border-radius:50%; background:#73e2b2; margin:0 8px 1px 0; }
    .error span:first-child::before { background:#f09e78; }
    [hidden] { display:none; }
  `;
  const box = document.createElement('div');
  const zh = document.createElement('span'), en = document.createElement('span');
  box.className = 'box';
  en.className = 'en';
  zh.lang = 'zh-CN'; en.lang = 'en';
  box.append(zh, en);
  shadow.append(sheet, box);

  let id, prefs, video, hideTimer, refresh, disposed = false, active = false, line = null;
  const events = new AbortController();
  const opts = {signal: events.signal};
  function send(type) {
    if (disposed || !id) return;
    try { chrome.runtime.sendMessage({target: 'worker', type, id}).catch(dispose); }
    catch { dispose(); }
  }
  function hide() {
    clearTimeout(hideTimer);
    active = false;
    line = null;
    host.dataset.state = 'hidden';
    if (host.matches(':popover-open')) host.hidePopover();
    set('display', 'none');
    zh.textContent = en.textContent = '';
  }
  function reset() {
    hide();
    send('reset');
  }
  function onPageHide() { send('gone'); dispose(); }
  function observeVideo(next) {
    if (next === video) return;
    if (video) {
      video.removeEventListener('seeking', reset);
      video.removeEventListener('emptied', reset);
    }
    video = next;
    if (!video) return;
    video.addEventListener('seeking', reset);
    video.addEventListener('emptied', reset);
  }
  function largestVideo() {
    let best = null, area = 0;
    for (const el of document.querySelectorAll('video')) {
      const rect = el.getBoundingClientRect();
      const w = Math.min(innerWidth, rect.right) - Math.max(0, rect.left);
      const h = Math.min(innerHeight, rect.bottom) - Math.max(0, rect.top);
      if (w < 96 || h < 54) continue;
      const score = w * h * (el.paused ? 1 : 2);
      if (score > area) { best = el; area = score; }
    }
    return best;
  }
  function position() {
    if (disposed) return;
    if (!chrome.runtime?.id) return dispose();
    observeVideo(largestVideo());
    if (!active) return;
    const full = document.fullscreenElement;
    if (!host.isConnected) document.documentElement.append(host);
    // Manual popovers join the top layer, including above native fullscreen video.
    if (full && 'showPopover' in host) {
      if (!host.hasAttribute('popover')) host.setAttribute('popover', 'manual');
      if (!host.matches(':popover-open')) {
        try { host.showPopover(); } catch {}
      }
    } else if (host.hasAttribute('popover')) {
      if (host.matches(':popover-open')) host.hidePopover();
      host.removeAttribute('popover');
    }
    const rect = video?.getBoundingClientRect();
    const left = Math.max(0, rect?.left || 0), right = Math.min(innerWidth, rect?.right || innerWidth);
    const bottom = Math.min(innerHeight, rect?.bottom || innerHeight);
    const height = bottom - Math.max(0, rect?.top || 0);
    const width = Math.max(100, right - left);
    set('width', Math.round(width * .93) + 'px');
    set('left', Math.round((left + right) / 2) + 'px');
    set('top', Math.round(bottom - Math.max(12, Math.min(86, height * .115))) + 'px');
    if (line) box.style.fontSize = Math.max(13, Math.min(prefs.size, width / 19, height / 6)) + 'px';
  }
  function show(kind, ms) {
    active = true;
    host.dataset.state = kind;
    set('display', 'block');
    position();
    clearTimeout(hideTimer);
    hideTimer = setTimeout(hide, ms);
  }
  function hint(text, error = false) {
    line = null;
    zh.textContent = text;
    zh.hidden = false;
    en.hidden = true;
    box.className = 'box hint' + (error ? ' error' : '');
    box.style.removeProperty('font-size');
    show('status', error ? 5000 : 2000);
  }
  function draw() {
    const text = String(line.zh || '').trim(), source = String(line.en || '').trim();
    if (!text && !source) return hide();
    zh.textContent = text;
    zh.hidden = !text;
    en.textContent = source;
    en.hidden = !source || (prefs.mode === 'zh' && !!text);
    box.className = 'box';
    show('subtitle', Math.min(10000, Math.max(4000, text.length * 200, source.length * 65)));
  }
  function receive(message, sender, reply) {
    if (message?.target !== 'overlay' || sender.id !== chrome.runtime.id) return;
    if (message.type === 'init') {
      id = message.id; prefs = message.prefs;
      document.documentElement.append(host);
      hint('正在连接翻译服务…');
      refresh = setInterval(position, 400);
      window.addEventListener('pagehide', onPageHide, opts);
      window.addEventListener('resize', position, opts);
      document.addEventListener('fullscreenchange', position, opts);
    } else if (id !== message.id) return;
    else if (message.type === 'warming') {
      hint('NAS 正在加载模型，请稍候…');
      clearTimeout(hideTimer);
      hideTimer = setTimeout(hide, 45000);
    }
    else if (message.type === 'ready') hint('声译已就绪 · 可以播放英语视频');
    else if (message.type === 'subtitle') { line = message.line; draw(); }
    else if (message.type === 'prefs') { prefs = message.prefs; if (line) draw(); }
    else if (message.type === 'end') {
      if (message.error) {
        hint(message.error, true);
        clearTimeout(hideTimer);
        hideTimer = setTimeout(dispose, 5000);
        observeVideo(null);
        clearInterval(refresh);
        events.abort();
      } else dispose();
    }
    reply({ok: true});
  }
  function dispose() {
    disposed = true;
    clearInterval(refresh);
    clearTimeout(hideTimer);
    observeVideo(null);
    events.abort();
    host.remove();
    try { chrome.runtime.onMessage.removeListener(receive); } catch {}
    if (globalThis.__nasCaptionDispose === dispose) delete globalThis.__nasCaptionDispose;
  }
  globalThis.__nasCaptionDispose = dispose;
  chrome.runtime.onMessage.addListener(receive);
})();
