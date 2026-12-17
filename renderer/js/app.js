import { $, h, icon, toast } from './util.js';
import { language, languages, setLanguage, t } from './i18n.js';
import { photosView, mediaView, albumsView, albumView, peopleView, personView } from './views/library.js';
import { TRANSITIONS } from './slideshow.js';
import { searchView, parseSearchArg, searchHref, loadSaved } from './views/search.js';
import { placesView, placeView } from './views/places.js';
import { memoriesView, memoryView } from './views/memories.js';
import { createView } from './views/create.js';
import { foldersView } from './views/folders.js';
import { cleanupHomeView, cleanupMonthView } from './views/cleanup.js';
import { studioView } from './views/studio.js';
import { photoEditorView } from './views/photoeditor.js';
import { videoCreatorView } from './views/videocreator.js';
import { reelView } from './views/reel.js';
import { timelapseView } from './views/timelapse.js';
import { yearView } from './views/yearreview.js';
import { junkView } from './views/junk.js';
import { quizView } from './views/quiz.js';

const NAV = [
  ['photos', 'Library', '#/photos'],
  ['memories', 'Memories', '#/memories'],
  ['play', 'New Slideshow', '#/create'],
  ['edit', 'Studio', '#/studio'],
  ['trash', 'Clean Up', '#/cleanup'],
  ['albums', 'Albums', '#/albums'],
  ['folder', 'Folders', '#/folders'],
  ['people', 'People', '#/people'],
  ['places', 'Places', '#/places'],
  ['search', 'Search', '#/search'],
  ['_', 'Discover'],
  ['calendar', 'Year in Review', '#/year'],
  ['quiz', 'Photo Quiz', '#/quiz'],
  ['_', 'Media'],
  ['heart', 'Favorites', '#/favorites'],
  ['film', 'Videos', '#/videos'],
  ['clock', 'Recently Added', '#/recent'],
];

const ROUTES = [
  [/^#\/photos$/, (el) => photosView(el)],
  [/^#\/favorites$/, (el) => photosView(el, { favorites: true })],
  [/^#\/videos$/, (el) => mediaView(el, 'videos')],
  [/^#\/recent$/, (el) => mediaView(el, 'recent')],
  [/^#\/create$/, (el) => createView(el)],
  [/^#\/studio$/, (el) => studioView(el)],
  [/^#\/studio\/photo(?:\/([\w-]+))?$/, (el, [id]) => photoEditorView(el, { id })],
  [/^#\/studio\/video$/, (el) => videoCreatorView(el)],
  [/^#\/studio\/reel$/, (el) => reelView(el)],
  [/^#\/studio\/timelapse$/, (el) => timelapseView(el)],
  [/^#\/year(?:\/(\d{4}))?$/, (el, [year]) => yearView(el, { year })],
  [/^#\/quiz$/, (el) => quizView(el)],
  [/^#\/cleanup$/, (el) => cleanupHomeView(el)],
  [/^#\/cleanup\/junk$/, (el) => junkView(el)],
  [/^#\/cleanup\/(\d{4}-\d{2})$/, (el, [key]) => cleanupMonthView(el, { key })],
  [/^#\/folders(?:\/(.*))?$/, (el, [key]) => foldersView(el, { key })],
  [/^#\/memories$/, (el) => memoriesView(el)],
  [/^#\/memories\/(.+)$/, (el, [id]) => memoryView(el, { id })],
  [/^#\/albums$/, (el) => albumsView(el)],
  [/^#\/albums\/([\w-]+)$/, (el, [id]) => albumView(el, { id })],
  [/^#\/people$/, (el) => peopleView(el)],
  [/^#\/people\/([\w-]+)$/, (el, [id]) => personView(el, { id })],
  [/^#\/places$/, (el) => placesView(el)],
  [/^#\/place\/([^/]*)\/([^/]*)$/, (el, [country, city]) => placeView(el, { country, city })],
  [/^#\/search(?:\/(.*))?$/, (el, [arg]) => searchView(el, { f: parseSearchArg(arg) })],
];

const content = $('#content');
let current = null;
let navToken = 0;

function buildChrome() {
  const nav = $('#nav');
  nav.replaceChildren(...NAV.map(([ic, label, href]) => ic === '_'
    ? h('div', { class: 'nav-label' }, label)
    : h('a', { class: 'nav-item', href, 'data-href': href, html: `${icon(ic, 18)}<span>${label}</span>` })));
  drawSavedNav();
  window.addEventListener('savedsearches', drawSavedNav);
  window.bridge.onOffline((off) => $('#offline').classList.toggle('on', off));
  $('#settings-btn').innerHTML = `${icon('gear', 18)}<span>Settings</span>`;
  $('#settings-btn').onclick = () => showSettings();
  const acct = h('button', { id: 'acct-btn', class: 'nav-item acct-btn', title: 'Switch account', onclick: (e) => { e.stopPropagation(); accountMenu(acct); } });
  $('#settings-btn').before(acct);
  drawAccountChip();
  $('#back-btn').innerHTML = icon('back', 18);
  $('#fs-btn').innerHTML = icon('expand', 17);
  $('#fs-btn').onclick = () => window.bridge.setFullscreen();
  window.bridge.onFullscreen((on) => document.body.classList.toggle('is-fs', on));
  $('#back-btn').onclick = () => history.back();
  $('#search-icon').innerHTML = icon('search', 15);
  $('#search-form').onsubmit = (e) => {
    e.preventDefault();
    const q = $('#search-input').value.trim();
    if (q) location.hash = searchHref({ query: q });
  };
}

function drawSavedNav() {
  const nav = $('#nav');
  nav.querySelectorAll('.nav-saved').forEach((n) => n.remove());
  const anchor = nav.querySelector('[data-href="#/search"]');
  if (!anchor) return;
  let after = anchor;
  for (const s of loadSaved()) {
    const a = h('a', { class: 'nav-item nav-saved', href: searchHref(s.filter), title: s.name, html: `<span class="nav-dot"></span><span></span>` });
    a.lastChild.textContent = s.name;
    after.after(a);
    after = a;
  }
}

async function route() {
  const hash = location.hash || '#/photos';
  const token = ++navToken;
  current?.destroy?.();
  current = null;
  content.replaceChildren();
  content.scrollTop = 0;
  const wrap = h('div', { class: 'page' });
  content.append(wrap);

  for (const a of document.querySelectorAll('#nav .nav-item')) {
    const base = a.dataset.href;
    a.classList.toggle('active', hash === base || hash.startsWith(base + '/') || (base === '#/places' && hash.startsWith('#/place/')));
  }

  for (const [re, fn] of ROUTES) {
    const m = hash.match(re);
    if (!m) continue;
    try {
      const res = await fn(wrap, m.slice(1));
      if (token !== navToken) { res?.destroy?.(); return; }
      current = res;
      $('#page-title').textContent = t(res?.title || '');
      $('#back-btn').style.visibility = res?.back ? 'visible' : 'hidden';
    } catch (e) {
      console.error('Page error:', e);
      wrap.replaceChildren(h('div', { class: 'error' }, h('h2', {}, 'Something went wrong'), h('p', {}, e?.message || String(e)), h('pre', { class: 'err-stack' }, String(e?.stack || '').split('\n').slice(0, 4).join('\n')),
        h('button', { class: 'btn', onclick: () => route() }, 'Try again')));
    }
    return;
  }
  location.hash = '#/photos';
}

// ---------- accounts ----------
const initials = (a) => (a?.name || a?.email || '?').split(/[\s@.]+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join('');
const hostOf = (u) => { try { return new URL(u).host; } catch { return u || ''; } };
async function accountsNow() {
  const s = await window.bridge.getSettings();
  if (s.web) return { web: true, list: [{ id: 'me', name: s.user?.name || 'You', email: s.user?.email || '', serverUrl: location.origin, current: true }] };
  return { web: false, list: s.accounts || [] };
}
async function drawAccountChip() {
  const btn = $('#acct-btn'); if (!btn) return;
  try {
    const { list } = await accountsNow();
    const cur = list.find((a) => a.current);
    btn.style.display = cur ? '' : 'none';
    if (cur) btn.innerHTML = `<span class="acct-av">${initials(cur)}</span><span class="acct-nm">${(cur.name || cur.email || 'Account').replace(/</g, '&lt;')}</span>`;
  } catch { btn.style.display = 'none'; }
}
async function switchTo(id) {
  try { await window.bridge.switchAccount(id); location.hash = '#/photos'; location.reload(); } // a fresh start, so nothing from the other library lingers
  catch (e) { toast(e.message || String(e)); }
}
async function accountMenu(anchor) {
  document.querySelector('.acct-menu')?.remove();
  const { web, list } = await accountsNow();
  const close = () => { menu.remove(); document.removeEventListener('click', away, true); };
  const away = (e) => { if (!menu.contains(e.target)) close(); };
  const row = (a) => h('button', { class: `acct-row${a.current ? ' on' : ''}`, disabled: a.current, onclick: () => { close(); switchTo(a.id); } },
    h('span', { class: 'acct-av' }, initials(a)),
    h('span', { class: 'acct-tx' }, h('b', {}, a.name || a.email || 'Account'), h('small', {}, [a.email, hostOf(a.serverUrl)].filter(Boolean).join(' · '))),
    a.current ? h('span', { class: 'acct-tick', html: icon('check', 16) }) : null);
  const menu = h('div', { class: 'acct-menu' },
    h('div', { class: 'acct-h' }, web ? 'Signed in' : 'Accounts on this PC'),
    ...list.map(row),
    web ? h('button', { class: 'acct-add', onclick: () => { close(); window.bridge.signOut(); } }, h('span', { html: icon('people', 16) }), 'Sign in as someone else')
      : h('button', { class: 'acct-add', onclick: () => { close(); showSettings({ addAccount: true }); } }, h('span', { html: icon('plus', 16) }), 'Add an account…'));
  document.body.append(menu);
  const r = anchor.getBoundingClientRect();
  menu.style.left = `${Math.max(8, r.left)}px`; menu.style.bottom = `${Math.max(8, window.innerHeight - r.top + 6)}px`;
  setTimeout(() => document.addEventListener('click', away, true));
}

// ---------- connection + settings ----------

function field(label, input, hint) {
  return h('label', { class: 'field' }, h('span', {}, label), input, hint ? h('small', {}, hint) : null);
}

async function showSettings({ firstRun = false, addAccount = false } = {}) {
  const s = await window.bridge.getSettings();
  const accounts = s.accounts || [];
  let adding = firstRun || addAccount || (!s.web && !accounts.length);
  const url = h('input', { type: 'url', placeholder: 'https://immich.example.com', value: s.serverUrl });
  const key = h('input', { type: 'password', placeholder: s.hasKey && !addAccount ? '•••••••• (saved — leave blank to keep)' : 'Paste an API key' });
  const secs = h('select', {}, [4, 6, 8, 12].map((n) => h('option', { value: n, selected: (s.prefs.slideSeconds || 6) === n }, `${n} seconds per photo`)));
  const music = h('input', { type: 'checkbox', checked: s.prefs.music !== false });
  const trans = h('select', {}, TRANSITIONS.map(([v, l]) => h('option', { value: v, selected: (s.prefs.slideTransition || 'fade') === v }, l)));
  const capt = h('input', { type: 'checkbox', checked: s.prefs.slideCaptions !== false });
  const vids = h('input', { type: 'checkbox', checked: s.prefs.slideVideos !== false });
  const upMsg = h('small', {}, 'Updates are checked for you every few hours.');
  const upBtn = h('button', { type: 'button', class: 'btn', html: `${icon('download', 16)} Check for updates`, onclick: async () => {
    upBtn.disabled = true; upMsg.textContent = 'Checking…';
    let r; try { r = await window.bridge.checkUpdate(); } catch (e) { r = { status: 'error', error: e.message }; }
    upBtn.disabled = false;
    upMsg.textContent = {
      current: 'You have the latest version.',
      declined: `Version ${r?.latest} is available. Check again when you want to install it.`,
      ready: `Version ${r?.latest} is downloaded. It installs when you close the app.`,
      downloaded: `Version ${r?.latest} is in your Downloads folder.`,
      installing: `Installing version ${r?.latest}…`,
      busy: 'Already checking or downloading an update…',
      dev: 'Updates are off when running from source.',
      error: `Could not check for updates: ${r?.error || 'no connection'}`,
    }[r?.status] || 'Could not check for updates.';
  } });
  const cacheLabel = h('small', {}, 'Calculating…');
  window.bridge.cacheStats().then((c) => { cacheLabel.textContent = `Saved on this PC: ${((c.thumbs + c.api) / 1048576).toFixed(0)} MB of thumbnails and lists (lets the app open instantly and work offline).`; });
  const perms = h('div', { class: 'perm-list' });
  const ver = h('span', {}, 'Librimmich');
  window.bridge.version().then((v) => { ver.textContent = `Librimmich v${v}`; });
  const theme = h('select', {}, [['dark', 'Dark'], ['light', 'Light'], ['system', 'Match Windows']].map(([v, l]) => h('option', { value: v, selected: (s.prefs.theme || 'dark') === v }, l)));
  const lang = h('select', { value: language, onchange: async (e) => { try { await setLanguage(e.target.value); } catch (error) { toast(error.message); } } },
    languages.map(({ code, name }) => h('option', { value: code, selected: language === code }, name)));
  const folderLabel = h('small', {}, s.musicFolder ? `Using ${s.musicFolder}` : 'No folder chosen — a gentle generated ambient soundtrack plays instead.');
  const msg = h('div', { class: 'form-msg' });
  const addBox = h('div', { class: 'acct-addbox' },
    !firstRun && (addAccount || accounts.length) ? h('div', { class: 'acct-h' }, 'Add an account') : null,
    !firstRun && (addAccount || accounts.length) ? h('small', { class: 'check-sub' }, 'Each person makes their own API key in Immich (Account Settings › API Keys). Your saved accounts stay; switch any time from the bottom of the sidebar.') : null,
    field('Server URL', url),
    field('API key', key, 'Needs read access to assets, albums, people, memories and maps.'));
  addBox.hidden = !adding && accounts.length > 0;

  const card = h('form', { class: 'modal-card', onsubmit: async (e) => {
    e.preventDefault();
    msg.textContent = 'Connecting…';
    try {
      const apiKey = key.value.trim() || (s.hasKey && url.value.trim() === s.serverUrl && !addAccount ? null : '');
      if (apiKey === '' && adding) throw new Error('Please enter an API key.');
      if (apiKey) { await window.bridge.testConnection(url.value.trim(), apiKey); }
      await window.bridge.saveSettings({ serverUrl: url.value.trim(), ...(apiKey ? { apiKey } : {}), prefs: { slideSeconds: Number(secs.value), slideTransition: trans.value, slideCaptions: capt.checked, slideVideos: vids.checked, music: music.checked, theme: theme.value } });
      applyTheme(theme.value);
      overlay.remove();
      if (apiKey && !firstRun) { location.hash = '#/photos'; location.reload(); return; } // another account: start fresh
      drawAccountChip();
      route();
    } catch (err) { msg.textContent = err.message || String(err); }
  } },
    h('h2', {}, firstRun ? 'Connect to Immich' : 'Settings'),
    s.web ? h('div', { class: 'upd-box' }, h('div', { class: 'upd-row' },
      h('div', {}, h('b', {}, `Signed in as ${s.user?.name || 'you'}`), h('small', {}, s.user?.email || '')),
      h('button', { type: 'button', class: 'btn', onclick: () => window.bridge.signOut() }, 'Sign out'))) : null,
    firstRun || s.web ? null : h('div', { class: 'upd-box' },
      h('div', { class: 'upd-row' }, h('div', {}, h('b', {}, ver), upMsg), upBtn),
      h('small', { class: 'check-sub' }, 'Librimmich looks for new versions every few hours and asks before downloading. Each download is checked against its published SHA-256 hash, then the installer opens for you to run.')),
    firstRun ? h('p', { class: 'lead' }, 'Enter your server address and an API key (Immich → Account Settings → API Keys). Your key is stored encrypted on this PC.') : null,
    !s.web && !firstRun && accounts.length ? h('div', { class: 'acct-box' },
      h('div', { class: 'acct-h' }, 'Accounts'),
      ...accounts.map((a) => h('div', { class: `acct-row${a.current ? ' on' : ''}` },
        h('span', { class: 'acct-av' }, initials(a)),
        h('span', { class: 'acct-tx' }, h('b', {}, a.name || a.email || 'Account'), h('small', {}, [a.email, hostOf(a.serverUrl)].filter(Boolean).join(' · '))),
        a.current ? h('span', { class: 'acct-in' }, 'In use')
          : h('span', { class: 'acct-btns' },
            h('button', { type: 'button', class: 'btn', onclick: () => switchTo(a.id) }, 'Switch'),
            h('button', { type: 'button', class: 'icon-btn', title: 'Remove this account from this PC', html: icon('close', 16), onclick: async (e) => { if (!confirm(t(`Remove ${a.name || a.email || 'this account'} from this PC? You can add it again with its API key.`))) return; try { await window.bridge.removeAccount(a.id); e.target.closest('.acct-row').remove(); drawAccountChip(); } catch (err) { toast(err.message); } } })))),
      adding ? null : h('button', { type: 'button', class: 'btn acct-addbtn', html: `${icon('plus', 16)} Add an account`, onclick: (e) => { adding = true; e.currentTarget.remove(); addBox.hidden = false; url.value = s.serverUrl; key.value = ''; key.placeholder = 'Paste the other person’s API key'; key.focus(); } })) : null,
    s.web ? null : addBox,
    s.web ? null : h('hr'),
    field('Slideshow speed', secs),
    field('Slideshow transition', trans),
    h('label', { class: 'check' }, capt, h('span', {}, 'Show captions (place and date) in slideshows')),
    h('label', { class: 'check' }, vids, h('span', {}, 'Include videos in slideshows')),
    field('Theme', theme),
    field('Language', lang),
    h('label', { class: 'check' }, music, h('span', {}, 'Play music during slideshows')),
    h('div', { class: 'field desk-only' }, h('button', { type: 'button', class: 'btn', html: `${icon('music', 16)} Choose music folder…`, onclick: async () => {
      const n = await window.bridge.pickMusicFolder();
      if (n != null) { folderLabel.textContent = n ? `Found ${n} tracks. They’ll shuffle during slideshows.` : 'No audio files found in that folder.'; }
    } }), folderLabel),
    firstRun ? null : h('div', { class: 'field desk-only' },
      h('div', { class: 'row-btns' },
        h('button', { type: 'button', class: 'btn', onclick: async () => {
          perms.textContent = 'Checking…';
          const res = await window.bridge.checkPermissions();
          perms.replaceChildren(...res.map((r) => h('div', { class: `perm ${r.ok ? 'ok' : 'bad'}` }, `${r.ok ? '✓' : '✗'} ${r.name}`, r.ok ? '' : h('small', {}, ` — ${r.msg || 'HTTP ' + r.status}`))),
            res.some((r) => !r.ok) ? h('small', {}, 'Create a new API key in Immich with all permissions enabled, then paste it above.') : '');
        } }, 'Check API key permissions'),
        h('button', { type: 'button', class: 'btn', onclick: async () => { await window.bridge.clearCache(); cacheLabel.textContent = 'Cache cleared.'; } }, 'Clear saved data')),
      perms, cacheLabel),
    msg,
    h('div', { class: 'modal-actions' },
      firstRun ? null : h('button', { type: 'button', class: 'btn', 'data-modal-close': true, onclick: () => overlay.remove() }, 'Close'),
      h('button', { type: 'submit', class: 'btn primary' }, firstRun ? 'Connect' : 'Save')));
  if (s.web) card.querySelectorAll('.desk-only').forEach((e) => e.remove()); // the web app has no folders or saved data on this device
  const overlay = h('div', { class: 'modal' }, card);
  $('#overlay-root').append(overlay);
  if (!s.web && adding) (addAccount ? key : url).focus();
}

function applyTheme(t) {
  document.documentElement.dataset.theme = t || 'dark';
  window.bridge.setTheme?.(t || 'dark');
}

// A thumbnail that fails (server busy, dropped request) is retried a few times instead of staying grey.
document.addEventListener('error', (e) => {
  const img = e.target;
  if (!(img instanceof HTMLImageElement) || !img.src.startsWith('immich:')) return;
  const n = Number(img.dataset.retry || 0);
  if (n >= 4) return;
  img.dataset.retry = String(n + 1);
  setTimeout(() => {
    if (!img.isConnected) return;
    const u = new URL(img.src);
    u.searchParams.set('r', String(n + 1));
    img.src = u.toString();
  }, 1000 * (n + 1));
}, true);

async function init() {
  buildChrome();
  const s = await window.bridge.getSettings();
  applyTheme(s.prefs.theme);
  window.addEventListener('hashchange', route);
  if (!s.serverUrl || !s.hasKey) { showSettings({ firstRun: true }); return; }
  route();
}

init().catch((e) => toast(e.message));
