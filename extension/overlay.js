(() => {
  'use strict';
  // Re-injection is expected after an extension reload or a new recording.
  globalThis.__nasCaptionDispose?.();
  const timing = new NasCaptionTiming();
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

  // Only the isolated content script owns subtitle data. Text, timestamps and
  // draft status stay in memory or in the closed shadow tree.
  const shadow = host.attachShadow({mode: 'closed'});
  const sheet = document.createElement('style');
  sheet.textContent = `
    .box { display:inline-flex; flex-direction:column; align-items:center; gap:.17em;
      padding:.35em .72em .42em; border-radius:.42em; background:rgba(5,10,14,.82);
      color:#fff; box-sizing:border-box; max-width:100%; text-shadow:0 1px 2px #000;
      -webkit-font-smoothing:antialiased; overflow-wrap:anywhere; white-space:pre-wrap;
      font:600 24px/1.36 system-ui,"PingFang SC","Microsoft YaHei","Noto Sans CJK SC",sans-serif; }
    .box > span { max-width:100%; flex:none; }
    .previous { display:flex; flex-direction:column; justify-content:flex-end; overflow:hidden;
      font-size:.79em; line-height:1.3; max-height:2.6em; color:#c5d4db; font-weight:470;
      margin-bottom:.15em; }
    .previous > span { flex:none; }
    .en { font-size:.74em; font-weight:480; color:#e0e9ed; line-height:1.3; }
    .hint { font-size:15px; font-weight:530; padding:9px 15px; border-radius:20px; }
    .hint .zh::before { content:""; display:inline-block; height:8px; width:8px;
      border-radius:50%; background:#73e2b2; margin:0 8px 1px 0; }
    .error .zh::before { background:#f09e78; }
    [hidden] { display:none !important; }
  `;
  const box = document.createElement('div');
  const prior = document.createElement('span'), tail = document.createElement('span');
  const zh = document.createElement('span'), en = document.createElement('span');
  box.className = 'box';
  prior.className = 'previous'; prior.lang = 'zh-CN'; prior.hidden = true;
  prior.append(tail);
  zh.className = 'zh'; en.className = 'en';
  zh.lang = 'zh-CN'; en.lang = 'en';
  box.append(prior, zh, en);
  shadow.append(sheet, box);

  let id, prefs, video, hideTimer, refresh, disposed = false, active = false;
  let isCaption = false, havePrevious = false, measured = '';
  const events = new AbortController();
  const opts = {signal: events.signal};
  function send(type) {
    if (disposed || !id) return;
    try { chrome.runtime.sendMessage({target: 'worker', type, id}).catch(dispose); }
    catch { dispose(); }
  }
  function hide() {
    clearTimeout(hideTimer);
    active = isCaption = havePrevious = false;
    host.dataset.state = 'hidden';
    if (host.matches(':popover-open')) host.hidePopover();
    set('display', 'none');
    tail.textContent = zh.textContent = en.textContent = '';
    delete box.dataset.final;
  }
  function reset() {
    timing.reset();
    if (isCaption) hide();
    send('reset');
  }
  function onPageHide() { send('gone'); dispose(); }
  function syncPause() {
    const paused = !!video && video.paused && !video.ended;
    if (timing.setPaused(paused) && isCaption) draw();
  }
  function observeVideo(next) {
    if (next === video) return;
    if (video) {
      video.removeEventListener('seeking', reset);
      video.removeEventListener('emptied', reset);
      video.removeEventListener('pause', syncPause);
      video.removeEventListener('play', syncPause);
      video.removeEventListener('ended', syncPause);
      if (!disposed && !events.signal.aborted) reset();
    }
    video = next;
    if (video) {
      video.addEventListener('seeking', reset);
      video.addEventListener('emptied', reset);
      video.addEventListener('pause', syncPause);
      video.addEventListener('play', syncPause);
      video.addEventListener('ended', syncPause);
    }
    if (!disposed) syncPause();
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
  function fit(width, height) {
    // Prioritize the current bilingual line when the player is unusually small.
    const key = [Math.round(width), Math.round(height), prefs.size].join('/');
    if (measured === key) return;
    measured = key;
    const budget = Math.max(56, height * (height < 250 ? .62 : .48));
    let size = Math.max(13, Math.min(prefs.size, width / 19, height / 6));
    prior.hidden = !havePrevious;
    prior.style.maxHeight = '2.6em';
    box.style.fontSize = size + 'px';
    if (havePrevious && box.offsetHeight > budget) prior.style.maxHeight = '1.3em';
    if (havePrevious && box.offsetHeight > budget) prior.hidden = true;
    // Long captions wrap instead of being truncated. Only shrink if they still
    // exceed the available height after removing the secondary line.
    for (let i = 0; i < 3 && size > 12 && box.offsetHeight > budget; i++) {
      size = Math.max(12, Math.floor(size * Math.sqrt(budget / box.offsetHeight)));
      box.style.fontSize = size + 'px';
    }
  }
  function position() {
    if (disposed) return;
    if (!chrome.runtime?.id) return dispose();
    const visible = largestVideo();
    // Scrolling a video out of view is not a jump in playback.
    if (!events.signal.aborted) observeVideo(visible || (video?.isConnected ? video : null));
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
    const rect = visible?.getBoundingClientRect();
    const left = Math.max(0, rect?.left || 0), right = Math.min(innerWidth, rect?.right || innerWidth);
    const bottom = Math.min(innerHeight, rect?.bottom || innerHeight);
    const height = bottom - Math.max(0, rect?.top || 0);
    const width = Math.max(100, right - left);
    set('width', Math.round(width * .93) + 'px');
    set('left', Math.round((left + right) / 2) + 'px');
    set('top', Math.round(bottom - Math.max(12, Math.min(86, height * .115))) + 'px');
    if (isCaption) fit(width, height);
  }
  function show(kind) {
    clearTimeout(hideTimer);
    active = true;
    isCaption = kind === 'subtitle';
    host.dataset.state = kind;
    set('display', 'block');
    measured = '';
    position();
  }
  function hint(text, error = false, ms = 2000) {
    prior.hidden = true;
    tail.textContent = en.textContent = '';
    zh.textContent = text;
    zh.hidden = false;
    en.hidden = true;
    box.className = 'box hint' + (error ? ' error' : '');
    delete box.dataset.final;
    box.style.removeProperty('font-size');
    show('status');
    hideTimer = setTimeout(error ? dispose : hide, ms);
  }
  function draw() {
    const view = timing.view(prefs.pace);
    if (!view) {
      if (isCaption) hide();
      return;
    }
    const {line, previous, delay} = view;
    havePrevious = !!previous;
    tail.textContent = previous?.zh || '';
    zh.textContent = line.zh;
    zh.hidden = !line.zh;
    en.textContent = line.en;
    en.hidden = !line.en || (prefs.mode === 'zh' && !!line.zh);
    box.className = 'box';
    box.dataset.final = String(line.final);
    show('subtitle');
    if (isCaption && delay !== null) hideTimer = setTimeout(draw, delay);
  }
  function receive(message, sender, reply) {
    if (message?.target !== 'overlay' || sender.id !== chrome.runtime.id) return;
    if (message.type === 'init') {
      id = message.id; prefs = message.prefs;
      document.documentElement.append(host);
      hint('正在连接翻译服务…');
      refresh = setInterval(position, 400);
      // Catch navigation before page handlers can stop bubbling. pagehide is
      // also fired for documents entering the back/forward cache.
      window.addEventListener('pagehide', onPageHide, {...opts, capture: true});
      window.addEventListener('resize', position, opts);
      document.addEventListener('fullscreenchange', position, opts);
    } else if (id !== message.id) return;
    else if (message.type === 'check') {
      reply({ok: true, id, active: !disposed});
      return;
    }
    else if (message.type === 'warming') hint('NAS 正在加载模型，请稍候…', false, 45000);
    else if (message.type === 'ready') hint('声译已就绪 · 可以播放英语视频');
    else if (message.type === 'subtitle') {
      if (timing.push(message.line) && (message.line.final !== false || prefs.pace === 'live')) draw();
    } else if (message.type === 'prefs') {
      prefs = message.prefs;
      draw();
    } else if (message.type === 'end') {
      if (message.error) {
        events.abort();
        observeVideo(null);
        clearInterval(refresh);
        timing.reset();
        hint(message.error, true, 5000);
      } else dispose();
    }
    reply({ok: true});
  }
  function dispose() {
    disposed = true;
    clearInterval(refresh);
    clearTimeout(hideTimer);
    timing.reset();
    observeVideo(null);
    events.abort();
    host.remove();
    try { chrome.runtime.onMessage.removeListener(receive); } catch {}
    if (globalThis.__nasCaptionDispose === dispose) delete globalThis.__nasCaptionDispose;
  }
  globalThis.__nasCaptionDispose = dispose;
  chrome.runtime.onMessage.addListener(receive);
})();
