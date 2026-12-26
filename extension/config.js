'use strict';
globalThis.LanConfig = {
  defaults: {url: 'ws://127.0.0.1:8421/v1/live', token: '', mode: 'both', pace: 'sentence', size: 24},
  validate(rawUrl, rawToken) {
    let url;
    try { url = new URL(rawUrl.trim()); } catch {}
    const host = url?.hostname || '';
    const local = /^(127|10)\.|^192\.168\.|^172\.(1[6-9]|2\d|3[01])\./.test(host) && /^\d+\.\d+\.\d+\.\d+$/.test(host);
    if (!url || !['ws:', 'wss:'].includes(url.protocol) || url.username || url.password ||
        url.search || url.hash || (!local && !['localhost', '[::1]'].includes(host))) {
      throw new Error('请填写局域网 IP 的 ws:// 或 wss:// 地址。');
    }
    if (url.pathname === '/') url.pathname = '/v1/live';
    const token = rawToken.trim();
    if (!/^[A-Za-z0-9_-]{43}$/.test(token)) throw new Error('配对码应为 43 个字符，请完整复制。');
    return {url: url.href, token};
  },
  preferences(data) {
    return {pace: data.pace === 'live' ? 'live' : 'sentence',
      mode: data.mode === 'zh' ? 'zh' : 'both', size: Math.min(40, Math.max(16, Number(data.size) || 24))};
  }
};
