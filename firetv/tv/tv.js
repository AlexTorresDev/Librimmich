// Remote-control support for the desktop pages: arrow keys move a focus ring from tile to tile (spatial
// navigation), OK clicks, Back / Menu / Play-Pause come from the Android app (MainActivity -> window.__tvKey).
(function () {
  document.documentElement.classList.add('tv');
  document.addEventListener('DOMContentLoaded', () => document.body.classList.add('is-fs', 'tv'));

  const SEL = 'a[href], .jitem, .card, .memory, .year-card, .month-card, .person, .strip-tile, .v-face, button, input, select, textarea, summary, [tabindex]';
  const NATIVE = 'a[href], button, input, select, textarea, summary, [tabindex]';
  let last = null;

  const $ = (s) => document.querySelector(s);
  const visible = (el) => {
    if (el.disabled || el.closest('[hidden], .v-nav')) return false;
    const r = el.getBoundingClientRect();
    if (r.width < 4 || r.height < 4 || r.bottom < -innerHeight || r.top > innerHeight * 2) return false;
    const cs = getComputedStyle(el);
    return cs.visibility !== 'hidden' && cs.display !== 'none' && cs.pointerEvents !== 'none';
  };
  const press = (key) => document.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));

  // ---- focus ring ----
  document.addEventListener('focusin', (e) => {
    const t = e.target;
    last = t;
    if (!(t instanceof Element) || t.matches('input, select, textarea')) return;
    t.classList.add('tv-focus');
    if (t.classList.contains('jitem')) t.dispatchEvent(new MouseEvent('mouseenter')); // video tiles play their muted preview
  }, true);
  document.addEventListener('focusout', (e) => {
    const t = e.target;
    if (!(t instanceof Element)) return;
    t.classList.remove('tv-focus');
    if (t.classList.contains('jitem')) t.dispatchEvent(new MouseEvent('mouseleave'));
  }, true);

  function focusEl(el) {
    if (!el.matches(NATIVE)) el.tabIndex = -1;
    el.focus({ preventScroll: true });
    const r = el.getBoundingClientRect();
    if (r.top < 90 || r.bottom > innerHeight - 30) el.scrollIntoView({ block: 'center', inline: 'nearest' });
  }

  const scopeRoot = () => $('.modal') || $('#app');

  function move(dir) {
    const root = scopeRoot();
    let cur = document.activeElement;
    if (!cur || cur === document.body || !root.contains(cur) || !visible(cur)) cur = last && last.isConnected && root.contains(last) && visible(last) ? last : null;
    const list = [...root.querySelectorAll(SEL)].filter((el) => el !== cur && visible(el));
    if (!cur) {
      // nothing focused yet: start at the first thing in the page
      const inContent = list.filter((el) => el.closest('#content'));
      const pool = inContent.length ? inContent : list;
      let best = null, bs = Infinity;
      for (const el of pool) {
        const r = el.getBoundingClientRect();
        if (r.bottom < 0 || r.top > innerHeight) continue;
        const s = r.top * 4 + r.left;
        if (s < bs) { bs = s; best = el; }
      }
      if (best) focusEl(best);
      return;
    }
    const a = cur.getBoundingClientRect();
    const acx = a.left + a.width / 2, acy = a.top + a.height / 2;
    let best = null, bs = Infinity;
    for (const el of list) {
      const r = el.getBoundingClientRect();
      const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
      let p, s;
      if (dir === 'ArrowRight') { if (cx <= acx + 1) continue; p = Math.max(0, r.left - a.right); s = Math.abs(cy - acy); }
      else if (dir === 'ArrowLeft') { if (cx >= acx - 1) continue; p = Math.max(0, a.left - r.right); s = Math.abs(cy - acy); }
      else if (dir === 'ArrowDown') { if (cy <= acy + 1) continue; p = Math.max(0, r.top - a.bottom); s = Math.abs(cx - acx); }
      else { if (cy >= acy - 1) continue; p = Math.max(0, a.top - r.bottom); s = Math.abs(cx - acx); }
      const score = p + s * 2;
      if (score < bs) { bs = score; best = el; }
    }
    if (best) { focusEl(best); return; }
    // nothing further that way: keep scrolling so more of a long page loads
    const content = $('#content');
    if (content && (dir === 'ArrowDown' || dir === 'ArrowUp') && cur.closest('#content')) content.scrollBy(0, dir === 'ArrowDown' ? innerHeight * 0.7 : -innerHeight * 0.7);
  }

  // ---- keys ----
  document.addEventListener('keydown', (e) => {
    if (e.isTrusted === false) return;                        // our own synthetic keys go straight to the pages
    const k = e.key;
    const t = e.target;
    const typing = t instanceof Element && t.matches('input:not([type=checkbox]):not([type=button]), textarea');
    const viewer = $('.viewer'), show = $('.slideshow');

    if (viewer || show) {
      const map = viewer ? { ArrowUp: 'i', ArrowDown: 'shuffle', Enter: 'ok' } : { ArrowUp: 'c', ArrowDown: 'm', Enter: ' ' };
      const act = map[k];
      if (!act) return;                                       // left/right and the rest are the pages' own
      e.preventDefault(); e.stopPropagation();
      if (viewer) {
        const vid = $('.viewer video');
        if (act === 'shuffle') { const b = $('.v-top .icon-btn[title="Shuffle slideshow"]'); b?.click(); }
        else if (act === 'ok') {
          if (vid) vid.paused ? vid.play().catch(() => {}) : vid.pause();
          else { const live = $('.v-live'); if (live && live.style.display !== 'none') live.click(); else press('i'); }
        } else press(act);
      } else press(act);
      return;
    }

    if (k === 'ArrowUp' || k === 'ArrowDown' || k === 'ArrowLeft' || k === 'ArrowRight') {
      // inside a text box left/right move the caret; up/down leave it
      if (typing && (k === 'ArrowLeft' || k === 'ArrowRight')) return;
      e.preventDefault();
      move(k);
    } else if (k === 'Enter' && t instanceof Element && !typing && !t.matches('select, textarea')) {
      if (t !== document.body) { e.preventDefault(); t.click(); }
    }
  }, true);

  // ---- from the Android app ----
  let lastBack = 0;
  function toast(msg) {
    let el = $('#tv-toast');
    if (!el) { el = document.createElement('div'); el.id = 'tv-toast'; document.body.append(el); }
    el.textContent = msg; el.classList.add('on');
    clearTimeout(el._t); el._t = setTimeout(() => el.classList.remove('on'), 2000);
  }

  function goBack() {
    const modal = $('.modal');
    if (modal) {
      const close = [...modal.querySelectorAll('.btn')].find((b) => b.textContent.trim() === 'Close');
      if (close) { close.click(); return null; }
    } else if ($('.viewer') || $('.slideshow')) { press('Escape'); return null; }
    else {
      const back = $('#back-btn');
      if (back && getComputedStyle(back).visibility !== 'hidden') { back.click(); return null; }
      const hash = location.hash || '#/photos';
      if (hash !== '#/photos') { location.hash = '#/photos'; return null; }
      const cur = document.activeElement;
      if (cur && cur.closest && cur.closest('#content')) { const nav = $('#nav .nav-item.active') || $('#nav .nav-item'); if (nav) { focusEl(nav); return null; } }
    }
    if (Date.now() - lastBack < 2000) return 'exit';
    lastBack = Date.now();
    toast('Press Back again to exit');
    return null;
  }

  window.__tvKey = (name) => {
    const vid = $('.viewer video, .slideshow video');
    switch (name) {
      case 'back': return goBack();
      case 'menu':
        if ($('.viewer')) press('i');
        else if (!$('.modal')) $('#settings-btn')?.click();
        return null;
      case 'playpause':
        if ($('.slideshow')) press(' ');
        else if (vid) vid.paused ? vid.play().catch(() => {}) : vid.pause();
        return null;
      case 'ffwd': case 'rewind': {
        const v = $('.viewer video');
        if (v) v.currentTime = Math.max(0, v.currentTime + (name === 'ffwd' ? 10 : -10));
        else press(name === 'ffwd' ? 'ArrowRight' : 'ArrowLeft');
        return null;
      }
    }
    return null;
  };
})();
