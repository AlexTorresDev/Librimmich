// Browser stand-in for the Electron preload: the same window.bridge the pages already use, backed by the
// Librimmich web server (the /_immich/ pass-through adds the signed-in person's Immich token).
(function () {
  const PREFS_KEY = 'librimmich.prefs';
  const HEAD = { 'X-Requested-With': 'librimmich' }; // the server only accepts changes that carry this
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const toLogin = () => { location.href = '/login'; };

  // ---- who is signed in (asked once; the answer also carries the app version) ----
  const me = fetch('/auth/me', { cache: 'no-store' }).then((r) => (r.ok ? r.json() : null)).catch(() => null);

  // ---- API ----
  const TTL = 5 * 60 * 1000;
  const memo = new Map(); // key -> { t, data }: lists are reused for a few minutes so moving around is quick
  let offline = false, offlineCb = null, failures = 0;
  const setOffline = (v) => { if (offline !== v) { offline = v; offlineCb?.(v); } };
  window.addEventListener('online', () => { failures = 0; setOffline(false); });
  window.addEventListener('offline', () => setOffline(true));

  async function once(path, opts) {
    const method = opts.method || 'GET';
    const res = await fetch('/_immich/api' + path, {
      method, cache: 'no-store',
      headers: { ...HEAD, Accept: 'application/json', ...(opts.body ? { 'Content-Type': 'application/json' } : {}) },
      body: opts.body ? JSON.stringify(opts.body) : undefined,
    });
    if (res.status === 401) { toLogin(); throw Object.assign(new Error('Please sign in again.'), { status: 401 }); }
    if (!res.ok) {
      let msg = '';
      try { msg = (await res.json()).message || ''; } catch { /* no body */ }
      const err = new Error(`${res.status} ${msg || res.statusText} - ${path.split('?')[0]}`);
      err.status = res.status >= 502 && res.status <= 504 ? 0 : res.status; // server unreachable: same as a network error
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
    } else memo.clear(); // something is being changed: every saved list is now out of date
    let lastErr;
    for (let attempt = 0; attempt < (readOnly ? 2 : 1); attempt++) {
      try {
        const data = await once(path, opts);
        failures = 0; setOffline(false);
        if (key) { memo.set(key, { t: Date.now(), data }); if (memo.size > 300) memo.delete(memo.keys().next().value); }
        return data;
      } catch (e) {
        lastErr = e;
        if (e.status) throw e; // a real answer from the server (403, 404, ...): don't retry
      }
      if (attempt === 0) await sleep(500);
    }
    if (++failures >= 2) setOffline(true);
    throw lastErr;
  }

  // ---- saving files: the Share sheet on phones (so a video can go straight to Photos), a normal download elsewhere ----
  const touch = matchMedia('(pointer: coarse)').matches;
  function clickDownload(href, name) {
    const a = document.createElement('a');
    a.href = href; a.download = name || ''; a.rel = 'noopener'; a.style.display = 'none';
    document.body.append(a); a.click(); setTimeout(() => a.remove(), 1000);
  }
  async function saveBlob(blob, name) {
    const file = new File([blob], name, { type: blob.type || 'application/octet-stream' });
    if (touch && navigator.canShare?.({ files: [file] })) {
      try { await navigator.share({ files: [file] }); return name; } catch (e) { if (e.name === 'AbortError') return null; /* otherwise fall through to a download */ }
    }
    const url = URL.createObjectURL(blob);
    clickDownload(url, name); setTimeout(() => URL.revokeObjectURL(url), 60000);
    return name;
  }
  const originalHref = (id, name) => `/_immich/asset/${id}/original?download=${encodeURIComponent(name || id)}`;

  const readPrefs = () => { try { return JSON.parse(localStorage.getItem(PREFS_KEY) || '{}') || {}; } catch { return {}; } };
  let bulkCb = null, fsCb = null;
  document.addEventListener('fullscreenchange', () => fsCb?.(!!document.fullscreenElement));

  window.bridge = {
    web: true,
    api,
    testConnection: async () => (await me) || {},
    checkPermissions: async () => {
      const checks = [['Library & search', '/search/metadata', { method: 'POST', body: { size: 1 } }], ['Albums', '/albums'], ['People', '/people?size=1'], ['Memories', '/memories'], ['Map', '/map/markers'], ['Timeline', '/timeline/buckets?size=MONTH']];
      const out = [];
      for (const [name, p, o] of checks) {
        try { await once(p, o || {}); out.push({ name, ok: true, status: 200, msg: '' }); }
        catch (e) { out.push({ name, ok: false, status: e.status || 0, msg: e.message }); }
      }
      return out;
    },
    getSettings: async () => { const u = await me; if (!u) toLogin(); return { serverUrl: location.origin, hasKey: true, musicFolder: '', prefs: { theme: 'system', ...readPrefs() }, web: true, user: u || {} }; },
    saveSettings: async (s) => { try { localStorage.setItem(PREFS_KEY, JSON.stringify({ ...readPrefs(), ...(s.prefs || {}) })); } catch { /* private mode */ } return true; },
    signOut: async () => { try { await fetch('/auth/logout', { method: 'POST', headers: HEAD }); } catch { /* signed out on this device anyway */ } memo.clear(); toLogin(); },
    setTheme: (t) => { document.querySelector('meta[name=theme-color]')?.setAttribute('content', t === 'light' ? '#fbfbfc' : '#121214'); },
    pickMusicFolder: async () => null,      // a browser can't read a folder: songs are picked one at a time
    listMusic: async () => [],
    cacheStats: async () => ({ thumbs: 0, api: 0 }),
    clearCache: async () => { memo.clear(); return true; },
    saveFile: async ({ name, data }) => saveBlob(new Blob([data]), name),
    downloadOriginal: async (id, name) => { clickDownload(originalHref(id, name), name); return name || id; },
    downloadMany: async (items) => {
      let done = 0;
      for (const it of items) { clickDownload(originalHref(it.id, it.name), it.name); done++; bulkCb?.({ done, total: items.length }); await sleep(700); }
      return { dir: 'your downloads', done, failed: 0 };
    },
    onBulkProgress: (cb) => { bulkCb = cb; },
    openOriginal: async (id) => { window.open(`/_immich/asset/${id}/original`, '_blank', 'noopener'); return id; },
    // 'dv', 'hlg', 'hdr10', 'sdr', or null when the file doesn't say
    videoKind: async (id) => {
      try { const r = await fetch(`/_immich/asset/${id}/kind`); return r.ok ? (await r.json()).kind : null; } catch { return null; }
    },
    // links to a video that a TV can open by itself (AirPlay): the original, and Immich's lighter copy
    castLinks: async (id, name) => {
      try { const r = await fetch(`/_immich/asset/${id}/cast?name=${encodeURIComponent(name || '')}`, { cache: 'no-store' }); return r.ok ? await r.json() : null; } catch { return null; }
    },
    onDownloadProgress: () => {},
    setFullscreen: async (want) => {
      const el = document.documentElement, on = !!document.fullscreenElement;
      const go = typeof want === 'boolean' ? want : !on;
      try { if (go && !on) await el.requestFullscreen?.(); else if (!go && on) await document.exitFullscreen?.(); } catch { /* not allowed here (iPhone): the home-screen app is already full screen */ }
      return !!document.fullscreenElement;
    },
    onFullscreen: (cb) => { fsCb = cb; },
    uploadAsset: async ({ name, data, mime, createdAt }) => {
      const form = new FormData();
      form.append('deviceAssetId', `librimmich-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
      form.append('deviceId', 'librimmich-web');
      form.append('fileCreatedAt', new Date(createdAt || Date.now()).toISOString());
      form.append('fileModifiedAt', new Date().toISOString());
      form.append('assetData', new Blob([data], { type: mime || 'application/octet-stream' }), name);
      const res = await fetch('/_immich/api/assets', { method: 'POST', headers: { ...HEAD, Accept: 'application/json' }, body: form });
      if (!res.ok) { let msg = ''; try { msg = (await res.json()).message || ''; } catch { /* no body */ } throw new Error(`${res.status} ${msg || res.statusText}`); }
      memo.clear();
      return res.json();
    },
    checkUpdate: async () => ({ status: 'current' }),
    onUpdateReady: () => {},
    version: async () => (await me)?.version || '',
    reveal: () => {},
    onOffline: (cb) => { offlineCb = cb; },
  };

  // ---- phone and tablet touches ----
  document.documentElement.classList.add('web');
  if (touch) document.documentElement.classList.add('touch');
  if (navigator.standalone || matchMedia('(display-mode: standalone)').matches) document.documentElement.classList.add('standalone');
  document.addEventListener('DOMContentLoaded', () => {
    // ---- tab bar (phones): the four main places, plus "More" which slides the rest up as a sheet ----
    const TABS = [['#/photos', 'Library'], ['#/memories', 'Memories'], ['#/albums', 'Albums'], ['#/search', 'Search']];
    const bar = document.createElement('nav'); bar.id = 'tabbar';
    const shade = document.createElement('div'); shade.id = 'menu-shade';
    const setMenu = (on) => document.body.classList.toggle('menu-open', on);
    const tabs = TABS.map(([href, label]) => {
      const item = document.querySelector(`#nav .nav-item[data-href="${href}"]`);
      item?.classList.add('in-tabs');
      const b = document.createElement('button');
      b.dataset.href = href; b.innerHTML = `${item?.querySelector('svg')?.outerHTML || ''}<span>${label}</span>`;
      b.onclick = () => { setMenu(false); if (location.hash === href) document.getElementById('content')?.scrollTo({ top: 0, behavior: 'smooth' }); else location.hash = href; };
      bar.append(b); return b;
    });
    const more = document.createElement('button');
    more.innerHTML = '<svg class="ico" width="25" height="25" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="12" cy="12" r="9"/><circle cx="8" cy="12" r=".9" fill="currentColor"/><circle cx="12" cy="12" r=".9" fill="currentColor"/><circle cx="16" cy="12" r=".9" fill="currentColor"/></svg><span>More</span>';
    more.onclick = () => setMenu(!document.body.classList.contains('menu-open'));
    bar.append(more);
    const markTab = () => {
      const at = location.hash || '#/photos';
      const hit = tabs.find((b) => at === b.dataset.href || at.startsWith(b.dataset.href + '/'));
      tabs.forEach((b) => b.classList.toggle('on', b === hit)); more.classList.toggle('on', !hit);
    };
    shade.onclick = () => setMenu(false);
    document.body.append(bar, shade);
    window.addEventListener('hashchange', () => { setMenu(false); markTab(); });
    markTab(); setTimeout(markTab, 300); // the first page sets the address a moment after start
    document.querySelector('.sidebar')?.addEventListener('click', (e) => { if (e.target.closest('.nav-item')) setMenu(false); });

    // ---- the small title in the top bar shows once the big title has scrolled away (or when a page has none) ----
    const content = document.getElementById('content');
    const titleState = () => {
      document.body.classList.toggle('scrolled', content.scrollTop > 44);
      document.body.classList.toggle('no-big-title', !content.querySelector('.page-head h1'));
    };
    let scFrame = 0;
    content?.addEventListener('scroll', () => { if (!scFrame) scFrame = requestAnimationFrame(() => { scFrame = 0; titleState(); }); }, { passive: true });
    let tsFrame = 0; // at most once a frame, however many photos are being added
    if (content) new MutationObserver(() => { if (!tsFrame) tsFrame = requestAnimationFrame(() => { tsFrame = 0; titleState(); }); }).observe(content, { childList: true, subtree: true });

    // ---- swipe in from the left edge = back, as in any iOS app ----
    let ex = -1, ey = 0;
    document.addEventListener('touchstart', (e) => { const t = e.touches[0]; ex = e.touches.length === 1 && t.clientX < 24 && !e.target.closest('.viewer, .slideshow, .modal, .vc-tls') ? t.clientX : -1; ey = t.clientY; }, { passive: true });
    document.addEventListener('touchend', (e) => {
      if (ex < 0) return; const t = e.changedTouches[0], dx = t.clientX - ex, dy = Math.abs(t.clientY - ey); ex = -1;
      if (dx > 70 && dy < 60 && getComputedStyle(document.getElementById('back-btn')).visibility !== 'hidden') history.back();
    }, { passive: true });

    // swipe left / right in slideshows = the arrow keys
    let sx = 0, sy = 0, st = 0, area = null;
    document.addEventListener('touchstart', (e) => {
      area = e.touches.length === 1 ? e.target.closest('.slideshow') : null; // the photo viewer has its own swipe
      if (area) { sx = e.touches[0].clientX; sy = e.touches[0].clientY; st = Date.now(); }
    }, { passive: true });
    document.addEventListener('touchend', (e) => {
      if (!area || e.target.closest('video, input, .v-info, .ss-pop')) return;
      const t = e.changedTouches[0], dx = t.clientX - sx, dy = t.clientY - sy;
      area = null;
      if (Date.now() - st > 600 || Math.abs(dx) < 60 || Math.abs(dx) < Math.abs(dy) * 1.5) return;
      document.dispatchEvent(new KeyboardEvent('keydown', { key: dx < 0 ? 'ArrowRight' : 'ArrowLeft', bubbles: true }));
    }, { passive: true });
  });
})();
