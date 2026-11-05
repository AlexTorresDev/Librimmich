import { h, icon, plural } from '../util.js';
import { api, thumbUrl, shuffle } from '../api.js';
import { heroBanner, pageHeader } from '../components.js';
import { staticTimeline } from '../grid.js';

// Immich's folder view: /view/folder/unique-paths lists every folder that directly holds assets,
// and /view/folder?path=… returns the assets in one folder.
let pathsP = null;
const uniquePaths = () => {
  if (!pathsP) pathsP = api('/view/folder/unique-paths').then((a) => (Array.isArray(a) ? a : [])).catch((e) => { pathsP = null; throw e; });
  return pathsP;
};
const folderAssets = (path) => api(`/view/folder?path=${encodeURIComponent(path)}`).then((r) => (Array.isArray(r) ? r : r?.assets || []));

const segs = (p) => p.split('/').filter(Boolean);
const keyHref = (key) => (key ? `#/folders/${encodeURIComponent(key)}` : '#/folders');

// Folder tree helpers built from the flat list of paths.
function buildTree(paths) {
  const items = paths.map((p) => ({ p, s: segs(p) }));
  const byKey = new Map(items.map((i) => [i.s.join('/'), i.p])); // key -> the exact path string the API wants
  return {
    items, byKey,
    under: (curSegs) => items.filter((i) => i.s.length > curSegs.length && curSegs.every((x, k) => i.s[k] === x)),
  };
}

// The folders directly below `cur`, with single-child chains folded ("upload / library / abc") like a file explorer would.
function childFolders(tree, curSegs) {
  const groups = new Map();
  for (const i of tree.under(curSegs)) {
    const name = i.s[curSegs.length];
    if (!groups.has(name)) groups.set(name, []);
    groups.get(name).push(i);
  }
  const out = [];
  for (const [name, members] of groups) {
    let key = [...curSegs, name];
    const label = [name];
    for (;;) {
      if (tree.byKey.has(key.join('/'))) break; // this folder holds photos itself – stop folding
      const nexts = new Set(members.filter((m) => m.s.length > key.length).map((m) => m.s[key.length]));
      if (nexts.size !== 1) break;
      const nx = [...nexts][0];
      key = [...key, nx]; label.push(nx);
    }
    out.push({ key: key.join('/'), label: label.join(' / '), members, leaf: members[0].p });
  }
  return out.sort((a, b) => a.label.localeCompare(b.label, undefined, { numeric: true }));
}

async function allBeneath(tree, curSegs, direct) {
  const paths = [...tree.under(curSegs).map((i) => i.p)];
  const out = [...direct];
  let idx = 0;
  const worker = async () => {
    while (idx < paths.length && out.length < 4000) {
      const p = paths[idx++];
      try { out.push(...(await folderAssets(p))); } catch { /* skip an unreadable folder */ }
    }
  };
  await Promise.all([worker(), worker(), worker(), worker()]);
  return out;
}

export async function foldersView(el, { key = '' } = {}) {
  key = decodeURIComponent(key || '');
  const cur = segs(key);
  const wrap = h('div', {}, h('div', { class: 'stream-status' }, 'Loading folders…'));
  el.append(wrap);

  let paths;
  try { paths = await uniquePaths(); } catch (e) {
    wrap.replaceChildren(h('div', { class: 'error' }, h('h2', {}, 'Folders couldn’t load'), h('p', {}, e.message)));
    return { title: 'Folders' };
  }
  if (!paths.length) {
    wrap.replaceChildren(pageHeader('Folders', ''), h('p', { class: 'empty' }, 'No folders found. Immich lists folders once it has indexed your library’s file paths.'));
    return { title: 'Folders' };
  }

  const tree = buildTree(paths);
  const children = childFolders(tree, cur);
  const ownPath = tree.byKey.get(cur.join('/'));
  const direct = ownPath ? await folderAssets(ownPath).catch(() => []) : [];
  let view = null;
  const observers = [];

  // ----- breadcrumb -----
  const crumbs = h('nav', { class: 'crumbs' }, h('a', { href: '#/folders' }, 'Folders'),
    ...cur.flatMap((s, i) => [h('span', {}, '›'), h('a', { href: keyHref(cur.slice(0, i + 1).join('/')) }, s)]));

  // ----- hero (when there's something to play) -----
  let hero = null;
  const beneath = tree.under(cur);
  if (cur.length && (direct.length || beneath.length)) {
    let preview = direct;
    if (!preview.length && beneath.length) preview = await folderAssets(beneath[0].p).catch(() => []);
    const n = direct.length;
    hero = heroBanner({
      kicker: 'Folder', title: cur[cur.length - 1],
      subtitle: `${n ? plural(n, 'item') : ''}${n && children.length ? ' · ' : ''}${children.length ? plural(children.length, 'folder') : ''}`,
      assets: preview.length ? preview : [],
      load: () => allBeneath(tree, cur, direct),
      slideshowTitle: cur[cur.length - 1],
    });
  }

  // ----- sub-folder cards -----
  let grid = null;
  if (children.length) {
    grid = h('div', { class: 'card-grid fold-grid' }, children.map((c) => {
      const card = h('a', { class: 'card', href: keyHref(c.key) },
        h('div', { class: 'card-cover fold-cover' }, h('div', { class: 'fold-ico', html: icon('folder', 38) })),
        h('div', { class: 'card-title' }, c.label),
        h('div', { class: 'card-sub' }, `${plural(c.members.length, 'folder')} inside`));
      const io = new IntersectionObserver(async (es) => {
        if (!es.some((e) => e.isIntersecting)) return;
        io.disconnect();
        try {
          const items = await folderAssets(c.leaf);
          const pick = shuffle(items.filter((a) => a.type !== 'VIDEO'))[0] || items[0];
          if (!pick) return;
          const img = h('img', { src: thumbUrl(pick.id), alt: '', draggable: 'false' });
          img.onload = () => card.querySelector('.fold-cover').classList.add('has-img');
          card.querySelector('.fold-cover').prepend(img);
        } catch { /* keep the folder icon */ }
      }, { root: document.getElementById('content'), rootMargin: '400px 0px' });
      io.observe(card);
      observers.push(io);
      return card;
    }));
  }

  // ----- photos directly in this folder, with the timeline -----
  const photos = direct.length ? h('div', { class: 'fold-photos' }, h('h2', { class: 'section-h' }, 'Photos in this folder')) : null;
  if (photos) { view = staticTimeline(direct, { order: 'desc' }); photos.append(view.el); }

  wrap.replaceChildren(...[
    crumbs,
    hero || pageHeader(cur.length ? cur[cur.length - 1] : 'Folders', `${plural(paths.length, 'folder')} in your library`),
    grid ? h('div', {}, cur.length ? h('h2', { class: 'section-h' }, 'Folders') : null, grid) : null,
    photos,
    !children.length && !direct.length ? h('p', { class: 'empty' }, 'This folder is empty.') : null].filter(Boolean));

  const parent = cur.length > 1 ? keyHref(cur.slice(0, -1).join('/')) : '#/folders';
  return { title: cur.length ? cur[cur.length - 1] : 'Folders', back: cur.length ? parent : undefined, destroy: () => { view?.destroy(); observers.forEach((o) => o.disconnect()); } };
}
