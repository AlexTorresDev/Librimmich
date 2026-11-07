// Fire TV stand-in for the Electron preload: the same window.bridge the pages already use, backed by the
// Android app (window.Native for settings, and the /_immich/ proxy for everything that needs the API key).
(function () {
  const N = window.Native;
  const NOT_ON_TV = 'This isn’t available on Fire TV.';

  // ---- API ----
  const TTL = 5 * 60 * 1000;
  const memo = new Map(); // key -> { t, data }; lists are reused for a few minutes so moving around is quick
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const b64 = (s) => btoa(unescape(encodeURIComponent(s))).replace(/\+/g, '-').replace(/\//g, '_');

  async function once(path, opts) {
    const method = opts.method || 'GET';
    let url = '/_immich/api' + path;
    if (method !== 'GET') url += (path.includes('?') ? '&' : '?') + '_m=' + method + '&_b=' + b64(JSON.stringify(opts.body || {}));
    const res = await fetch(url, { cache: 'no-store' });
    if (!res.ok) {
      let msg = '';
      try { msg = (await res.json()).message || ''; } catch { /* no body */ }
      const err = new Error(`${res.status} ${msg || res.statusText} - ${path.split('?')[0]}`);
      err.status = res.status >= 502 && res.status <= 504 ? 0 : res.status; // proxy hiccup: same as a network error
      throw err;
    }
    const text = await res.text();
    return text ? JSON.parse(text) : null;
  }

  async function api(path, opts = {}) {
    const method = opts.method || 'GET';
    const readOnly = method === 'GET' || path.startsWith('/search/');
    const key = readOnly ? method + path + (opts.body ? JSON.stringify(opts.body) : '') : null;
    if (key) {
      const hit = memo.get(key);
      if (hit && Date.now() - hit.t < TTL) return hit.data;
    }
    let lastErr;
    for (let attempt = 0; attempt < (readOnly ? 2 : 1); attempt++) {
      try {
        const data = await once(path, opts);
        if (key) { memo.set(key, { t: Date.now(), data }); if (memo.size > 300) memo.delete(memo.keys().next().value); }
        return data;
      } catch (e) {
        lastErr = e;
        if (e.status) throw e; // a real answer from the server (401, 404, ...): don't retry
      }
      if (attempt === 0) await sleep(500);
    }
    throw lastErr;
  }

  window.bridge = {
    api,
    testConnection: async (url, key) => {
      const res = await fetch('/_immich/test?server=' + encodeURIComponent(url) + '&key=' + encodeURIComponent(key));
      if (!res.ok) throw new Error(res.status === 401 ? 'The API key was rejected.' : `Server answered ${res.status}.`);
      return res.json();
    },
    checkPermissions: async () => {
      const checks = [['Library & search', '/search/metadata', { method: 'POST', body: { size: 1 } }], ['Albums', '/albums'], ['People', '/people?size=1'], ['Memories', '/memories'], ['Map', '/map/markers'], ['Timeline', '/timeline/buckets?size=MONTH']];
      const out = [];
      for (const [name, p, o] of checks) {
        try { await once(p, o || {}); out.push({ name, ok: true, status: 200, msg: '' }); }
        catch (e) { out.push({ name, ok: false, status: e.status || 0, msg: e.message }); }
      }
      return out;
    },
    getSettings: async () => JSON.parse(N.getSettings()),
    saveSettings: async (s) => { memo.clear(); N.saveSettings(JSON.stringify(s)); return true; },
    setTheme: () => {},
    pickMusicFolder: async () => null,      // the generated ambient soundtrack is used
    listMusic: async () => [],
    cacheStats: async () => ({ thumbs: N.cacheSize(), api: 0 }),
    clearCache: async () => { memo.clear(); N.clearCache(); return true; },
    saveFile: async () => { throw new Error(NOT_ON_TV); },
    downloadOriginal: async () => { throw new Error(NOT_ON_TV); },
    openOriginal: async () => { throw new Error(NOT_ON_TV); },
    onDownloadProgress: () => {},
    setFullscreen: async () => true,
    onFullscreen: () => {},
    version: async () => N.version(),
    reveal: () => {},
    onOffline: () => {},
  };
})();
