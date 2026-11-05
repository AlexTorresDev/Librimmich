import { h, icon, shuffle } from './util.js';
import { thumbUrl, searchAssets, spreadPick } from './api.js';
import { startSlideshow } from './slideshow.js';

/**
 * The banner at the top of every album / person / place: a slowly crossfading preview of the
 * collection with a big "Shuffle Slideshow" button. Provide either `assets` or a search `filter`.
 */
export function heroBanner({ title, subtitle, kicker, assets, filter, avatar, slideshowTitle, load }) {
  const stack = h('div', { class: 'hero-stack' });
  const el = h('section', { class: 'hero' },
    stack,
    h('div', { class: 'hero-shade' }),
    h('div', { class: 'hero-body' },
      avatar ? h('img', { class: 'hero-avatar', src: avatar }) : null,
      h('div', { class: 'hero-text' },
        kicker ? h('div', { class: 'kicker' }, kicker) : null,
        h('h1', {}, title),
        subtitle ? h('p', {}, subtitle) : null),
      h('button', {
        class: 'btn primary hero-play',
        html: `${icon('shuffle', 18)} Shuffle Slideshow`,
        onclick: () => startSlideshow({ title: slideshowTitle || title, subtitle, assets: load ? undefined : assets, filter, loadAssets: load }),
      })));

  let timer = null;
  let ids = [];
  let k = 0;
  const layer = (id) => {
    const l = h('img', { class: 'hero-img', src: thumbUrl(id, 'preview'), alt: '' });
    stack.append(l);
    l.decode().catch(() => {}).then(() => requestAnimationFrame(() => l.classList.add('on')));
    setTimeout(() => { while (stack.children.length > 2) stack.firstChild.remove(); }, 2400);
  };
  const tick = () => { layer(ids[k++ % ids.length]); };

  (async () => {
    try {
      let pool = assets;
      if (!pool) pool = (await searchAssets(filter, 1, 60)).items;
      pool = pool.filter((a) => a.type !== 'VIDEO');
      ids = shuffle(spreadPick(pool, Math.min(8, pool.length))).map((a) => a.id);
      if (!ids.length) return;
      tick();
      if (ids.length > 1) timer = setInterval(() => { if (!document.body.contains(el)) clearInterval(timer); else tick(); }, 5200);
    } catch { /* hero is decorative */ }
  })();
  return el;
}

// A caption block below a cover image — used for albums, places.
export function coverCard({ cover, title, sub, href, onclick }) {
  return h('a', { class: 'card', href, onclick },
    h('div', { class: 'card-cover' }, cover ? h('img', { src: thumbUrl(cover, 'thumbnail'), loading: 'lazy', alt: '', draggable: 'false' }) : null),
    h('div', { class: 'card-title' }, title),
    sub ? h('div', { class: 'card-sub' }, sub) : null);
}

export function pageHeader(title, sub, right) {
  return h('div', { class: 'page-head' }, h('div', {}, h('h1', {}, title), sub ? h('p', {}, sub) : null), right || null);
}

export function skeletons(n, cls) {
  return Array.from({ length: n }, () => h('div', { class: `skeleton ${cls || ''}` }));
}
