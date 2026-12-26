'use strict';
const $ = id => document.getElementById(id);
const message = (type, extra = {}) => chrome.runtime.sendMessage({target:'worker', type, ...extra});
let cfg, tabId, session = null, editing = false, clickedForget = false;
function alertUser(text = '') {
  $('error').textContent = text;
  $('error').hidden = !text;
}
function showForm(visible) {
  editing = visible;
  clickedForget = false;
  $('forget').textContent = '移除配对';
  $('pair').hidden = !visible;
  $('home').hidden = visible;
  $('settings').hidden = visible;
  $('editActions').hidden = !cfg.token;
  if (visible) {
    $('url').value = cfg.url;
    $('token').value = '';
    $('token').placeholder = cfg.token ? '已保存，留空即可保留' : '粘贴 43 位配对码';
    $('pairTitle').textContent = cfg.token ? '连接设置' : '连接你的 NAS';
    $('pairIntro').textContent = session ? '修改配对后，当前翻译将停止。' : cfg.token ?
      '下次开始翻译时将使用新设置。' : '首次使用，请粘贴服务器生成的配对码。';
    $('save').textContent = cfg.token ? '保存设置' : '保存配对';
  }
  alertUser();
  render();
}
function render() {
  const mine = session?.tabId === tabId && !!session;
  const warming = session?.status === 'warming';
  const starting = session?.status === 'starting' || warming;
  $('status').textContent = warming ? '加载模型' : starting ? '连接中' : session ? '翻译中' : cfg.token ? '待启动' : '未配对';
  $('status').className = 'status' + (session ? ' live' : '');
  $('description').textContent = !session ? '翻译当前标签页的音频，保留原声。' :
    !mine ? '另一标签页正在翻译，切换后将停止原会话。' :
    warming ? 'NAS 正在加载模型，等显示“翻译中”再播放。' :
    starting ? '正在连接局域网翻译服务…' : '正在听取此页音频，可以关闭这个窗口。';
  $('toggleLabel').textContent = mine ? (starting ? '取消连接' : '停止翻译') :
    session ? '切换到此页' : '开始翻译';
  $('play').toggleAttribute('hidden', mine);
  $('stopIcon').toggleAttribute('hidden', !mine);
  $('toggle').classList.toggle('stop', mine);
  $('stopOther').hidden = !session || mine;
  $('size').value = cfg.size;
  $('sizeLabel').textContent = cfg.size + ' px';
  for (const key of ['pace', 'mode']) {
    for (const b of document.querySelectorAll('[data-' + key + ']')) {
      b.setAttribute('aria-pressed', String(b.dataset[key] === cfg[key]));
    }
  }
  $('paceHelp').textContent = cfg.pace === 'live' ?
    '先显示初稿，听完后再修订。' : '等自然停顿再显示，长句分段翻译。';
  $('footerText').textContent = editing ? '配对码仅保存在此浏览器' :
    '加密传输  ·  ' + new URL(cfg.url).host;
}
async function syncState() {
  const result = await chrome.storage.session.get(['session', 'lastError']);
  session = result.session;
  render();
  if (!editing) alertUser(result.lastError);
}
async function run(type) {
  $('toggle').disabled = true;
  alertUser();
  try {
    const result = await message(type, {tabId});
    await syncState();
    if (!result?.ok) alertUser(result?.error || '无法启动，请重试。');
  } catch { alertUser('扩展连接已中断，请重新打开。'); }
  finally { $('toggle').disabled = false; }
}
$('toggle').onclick = () => run(session?.tabId === tabId ? 'stop' : 'start');
$('stopOther').onclick = () => run('stop');
$('settings').onclick = () => showForm(true);
$('back').onclick = () => showForm(false);
$('forget').onclick = async () => {
  if (!clickedForget) {
    clickedForget = true;
    $('forget').textContent = '确认移除';
    return;
  }
  await message('stop');
  await chrome.storage.local.remove(['url', 'token']);
  Object.assign(cfg, {url: LanConfig.defaults.url, token: ''});
  showForm(true);
};
$('pair').onsubmit = async e => {
  e.preventDefault();
  try {
    const next = LanConfig.validate($('url').value, $('token').value.trim() || cfg.token);
    if (next.url !== cfg.url || next.token !== cfg.token) {
      await message('stop');
      await chrome.storage.local.set(next);
      Object.assign(cfg, next);
    }
    $('token').value = '';
    showForm(false);
    $('toggle').focus();
  } catch (e) { alertUser(e.message); }
};
for (const key of ['pace', 'mode']) {
  for (const button of document.querySelectorAll('[data-' + key + ']')) {
    button.onclick = () => {
      cfg[key] = button.dataset[key];
      render();
      chrome.storage.local.set({[key]: cfg[key]});
    };
  }
}
$('size').oninput = () => {
  cfg.size = Number($('size').value);
  $('sizeLabel').textContent = cfg.size + ' px';
  chrome.storage.local.set({size: cfg.size});
};
(async () => {
  await chrome.storage.local.setAccessLevel({accessLevel: 'TRUSTED_CONTEXTS'});
  cfg = await chrome.storage.local.get(LanConfig.defaults);
  tabId = (await chrome.tabs.query({active: true, currentWindow: true}))[0]?.id;
  await message('check');
  showForm(!cfg.token);
  chrome.storage.onChanged.addListener((_, area) => {
    if (area === 'session') void syncState();
  });
  await syncState();
  if (!cfg.token) $('token').focus();
})().catch(() => alertUser('扩展未能初始化，请重新打开。'));
