'use strict';
importScripts('config.js');

const trusted = chrome.storage.local.setAccessLevel({accessLevel: 'TRUSTED_CONTEXTS'});
const offscreenUrl = chrome.runtime.getURL('offscreen.html');
const popupUrl = chrome.runtime.getURL('popup.html');
const state = async () => (await chrome.storage.session.get('session')).session;
const options = async () => {
  await trusted;
  return chrome.storage.local.get(LanConfig.defaults);
};
async function tellTab(s, type, data = {}) {
  // A previous document may be frozen in the back/forward cache. Probe the
  // current top frame without a transcript. Subtitle payloads remain pinned
  // to the document where the user explicitly requested audio capture.
  const probe = type === 'check';
  const target = probe ? {frameId: 0} : {documentId: s.documentId};
  let timer;
  try {
    const reply = await Promise.race([
      chrome.tabs.sendMessage(s.tabId, {target: 'overlay', id: s.id, type, ...data}, target),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(Error('原视频页没有响应')), type === 'end' ? 500 : 1800);
      })
    ]);
    if (probe && (!reply?.active || reply.id !== s.id)) throw Error('视频页面已切换');
    return reply;
  } finally {
    clearTimeout(timer);
  }
}
const engine = (s, type, data = {}) =>
  chrome.runtime.sendMessage({target: 'engine', id: s.id, type, ...data});

// Session mutations must be ordered even when stop arrives during startup.
let pending = Promise.resolve();
function ordered(fn) {
  const done = pending.then(fn);
  pending = done.catch(() => {});
  return done;
}
async function setBadge(label, color) {
  await chrome.action.setBadgeBackgroundColor({color});
  await chrome.action.setBadgeText({text: label});
}
async function hasEngine() {
  return (await chrome.runtime.getContexts({
    contextTypes: ['OFFSCREEN_DOCUMENT'], documentUrls: [offscreenUrl]
  })).length > 0;
}
async function finish(s, error = '') {
  if (s) {
    await Promise.allSettled([
      tellTab(s, 'end', {error}),
      engine(s, 'stop')
    ]);
  }
  if (await hasEngine()) await chrome.offscreen.closeDocument().catch(() => {});
  await chrome.storage.session.set({session: null, lastError: error});
  await setBadge(error ? '!' : '', '#ba3d2d');
}
async function start(tabId) {
  const old = await state();
  if (old?.tabId === tabId) return;
  const data = await options();
  if (!data.token) throw new Error('请先打开声译，填写 NAS 配对码。');
  const {url, token} = LanConfig.validate(data.url, data.token);
  if (!Number.isInteger(tabId) || tabId < 0) throw new Error('请在要翻译的视频页打开插件。');
  const tab = await chrome.tabs.get(tabId);
  if (!tab.active) throw new Error('请切回要翻译的视频标签页再试。');
  const s = {id: crypto.randomUUID(), tabId, status: 'starting'};
  // Validate the new page before interrupting translation on the old tab.
  try {
    const [frame] = await chrome.scripting.executeScript({target: {tabId}, files: ['caption-timing.js', 'overlay.js']});
    s.documentId = frame.documentId;
  } catch {
    throw new Error('此页面不允许添加字幕。请在普通网页打开视频，再点击工具栏的声译图标。');
  }
  if (old) await finish(old);
  await chrome.storage.session.set({session: s, lastError: ''});
  try {
    await setBadge('···', '#56716f');
    await tellTab(s, 'init', {prefs: LanConfig.preferences(data)});
    if (await hasEngine()) await chrome.offscreen.closeDocument();
    await chrome.offscreen.createDocument({
      url: 'offscreen.html', reasons: ['USER_MEDIA'],
      justification: '取用当前网页的音频，保留原声并生成实时字幕。'
    });
    let streamId;
    try {
      streamId = await chrome.tabCapture.getMediaStreamId({targetTabId: tabId});
    } catch {
      throw new Error('无法获取此页音频。请关闭其他取音插件，回到视频页并重新点击声译。');
    }
    const reply = await engine(s, 'start', {url, token, streamId, pace: LanConfig.preferences(data).pace});
    if (!reply?.ok) throw new Error('音频处理未启动，请重新打开插件。');
  } catch (e) {
    await finish(s, e.message);
    throw e;
  }
}
async function handle(message, sender) {
  const {type, id, tabId} = message;
  const s = await state();
  if (sender.url === popupUrl) {
    if (type === 'start') return start(tabId);
    if (type === 'stop') return finish(s);
    if (type === 'check' && s && !(await hasEngine())) return finish(s, '音频会话已结束，请重新开始。');
    return;
  }
  if (!s || s.id !== id) return;
  if (sender.url === offscreenUrl) {
    if (type === 'closed') return finish(s, message.error || '');
    if (type === 'warming') {
      await chrome.storage.session.set({session: {...s, status: 'warming'}});
      await setBadge('···', '#56716f');
      await tellTab(s, 'warming').catch(() => finish(s));
    }
    if (type === 'ready') {
      await chrome.storage.session.set({session: {...s, status: 'live'}});
      await setBadge('译', '#077462');
      await tellTab(s, 'ready').catch(() => finish(s));
    }
    if (type === 'subtitle') {
      await tellTab(s, 'subtitle', {line: message.line}).catch(() => finish(s));
    }
    return;
  }
  if (sender.tab?.id !== s.tabId || sender.documentId !== s.documentId) return;
  if (type === 'gone') return finish(s);
  if (type === 'reset') await engine(s, 'reset').catch(() => finish(s, '与音频处理的连接已断开。'));
}
chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (message?.target !== 'worker' || sender.id !== chrome.runtime.id) return;
  ordered(() => handle(message, sender)).then(
    () => reply({ok: true}), e => reply({ok: false, error: e.message})
  );
  return true;
});
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local') return;
  ordered(async () => {
    const s = await state();
    if (!s) return;
    if (changes.url || changes.token) return finish(s);
    if (changes.mode || changes.size || changes.pace) {
      const prefs = LanConfig.preferences(await options());
      if (changes.pace) {
        try { await engine(s, 'pace', {pace: prefs.pace}); }
        catch { return finish(s, '与音频处理的连接已断开。'); }
      }
      await tellTab(s, 'prefs', {prefs}).catch(() => finish(s));
    }
  });
});
chrome.tabs.onRemoved.addListener(tabId => ordered(async () => {
  const s = await state();
  if (s?.tabId === tabId) await finish(s);
}));
// A renderer crash or a replaced tab may not deliver pagehide. Never forward
// text to a new document, even if the tab ID and the origin are unchanged.
chrome.tabs.onReplaced.addListener((_, removed) => ordered(async () => {
  const s = await state();
  if (s?.tabId === removed) await finish(s);
}));
chrome.tabs.onUpdated.addListener((tabId, change) => {
  if (!change.status && !change.discarded) return;
  ordered(async () => {
    const s = await state();
    if (s?.tabId !== tabId) return;
    if (change.discarded) return finish(s);
    await tellTab(s, 'check').catch(() => finish(s));
  });
});
chrome.commands.onCommand.addListener((command, tab) => {
  if (command !== 'toggle-translation') return;
  ordered(async () => {
    const current = tab || (await chrome.tabs.query({active: true, lastFocusedWindow: true}))[0];
    const s = await state();
    if (s && current?.id === s.tabId) await finish(s);
    else await start(current?.id);
  }).catch(async e => {
    await chrome.storage.session.set({lastError: e.message});
    if (!(await state())) await setBadge('!', '#ba3d2d');
  });
});
