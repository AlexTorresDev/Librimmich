import { h, icon, plural } from '../util.js';
import { api, thumbUrl, timelineMonths } from '../api.js';
import { assetGrid, assetStream } from '../grid.js';
import { heroBanner, coverCard, pageHeader } from '../components.js';
import { openViewer } from '../viewer.js';
import { startSlideshow } from '../slideshow.js';
import { addBaseLayer } from '../maputil.js';

const markerCache = new Map();
// Throws if the server refuses (most often an API key without map access) so the page can say why.
export function loadMarkers(query = '') {
  if (!markerCache.has(query)) {
    const p = api(`/map/markers${query}`);
    markerCache.set(query, p);
    p.catch(() => markerCache.delete(query));
  }
  return markerCache.get(query);
}

export async function placesView(el) {
  const mapEl = h('div', { class: 'map' });
  const toolbar = h('div', { class: 'map-bar' });
  const strip = h('div', { class: 'inview' });
  const cards = h('div', { class: 'card-grid' });
  const head = pageHeader('Places', 'Every photo with a location, on the map');
  el.append(head, toolbar, mapEl, strip, h('h2', { class: 'section-h' }, 'Top places'), cards);

  let markers;
  try { markers = await loadMarkers(); } catch (e) {
    mapEl.replaceChildren(h('div', { class: 'error' }, h('h2', {}, 'The map couldn’t load'),
      h('p', {}, e.message),
      h('p', {}, /permission|forbidden|403|api key|401/i.test(e.message)
        ? 'Your Immich API key doesn’t include map access. In Immich, create a new API key with all permissions, then paste it in Settings.'
        : 'Check that your server is reachable and supports the map API.')));
    mapEl.style.height = 'auto';
    return { title: 'Places' };
  }
  if (!markers.length) {
    mapEl.replaceChildren(h('p', { class: 'empty' }, 'No geotagged photos found.'));
    mapEl.style.height = 'auto';
    return { title: 'Places' };
  }

  const map = L.map(mapEl, { zoomControl: true, worldCopyJump: true, minZoom: 2, maxZoom: 18, preferCanvas: true }).setView([30, 10], 2);
  addBaseLayer(map);
  const ro = new ResizeObserver(() => map.invalidateSize());
  ro.observe(mapEl);

  let year = '';
  let view = 'clusters';
  let selecting = false;
  let selection = null; // { rect, ids }
  let cluster = null, heat = null;
  let moveT;

  const plainIcon = L.divIcon({ className: 'pin', iconSize: [54, 54], html: '' });
  const thumbIcon = (id, count) => L.divIcon({
    className: 'pin', iconSize: [54, 54],
    html: `<div class="pin-in"><img src="${thumbUrl(id)}" draggable="false">${count > 1 ? `<b>${count > 999 ? '999+' : count}</b>` : ''}</div>`,
  });

  function buildLayers() {
    if (cluster) map.removeLayer(cluster);
    if (heat) map.removeLayer(heat);
    cluster = L.markerClusterGroup({
      chunkedLoading: true, showCoverageOnHover: false, maxClusterRadius: 70,
      iconCreateFunction: (c) => { const k = c.getAllChildMarkers(); return thumbIcon(k[Math.floor(k.length / 2)].options.assetId, c.getChildCount()); },
    });
    // A cheap shared icon until a marker is actually drawn; only then is its thumbnail icon built.
    cluster.addLayers(markers.map((m) => {
      const mk = L.marker([m.lat, m.lon], { icon: plainIcon, assetId: m.id });
      mk.once('add', () => mk.setIcon(thumbIcon(m.id, 1)));
      mk.on('click', () => openViewer([{ id: m.id }], 0));
      return mk;
    }));
    heat = null; // built on demand (see heatLayer())
    map.addLayer(view === 'heat' ? heatLayer() : cluster);
  }

  function heatLayer() {
    if (!heat) {
      heat = L.heatLayer(markers.map((m) => [m.lat, m.lon, 0.6]), { radius: 16, blur: 22, maxZoom: 9, minOpacity: 0.35, gradient: { 0.2: '#4facfe', 0.45: '#5ee7a0', 0.7: '#ffd86f', 1: '#ff5e62' } });
    }
    return heat;
  }

  function fit() { try { map.fitBounds(L.latLngBounds(markers.map((m) => [m.lat, m.lon])).pad(0.15), { maxZoom: 6 }); } catch { /* single point */ } }

  function refreshStrip() {
    clearTimeout(moveT);
    moveT = setTimeout(() => {
      let ids, title;
      if (selection) { ids = selection.ids; title = `${plural(ids.length, 'photo')} in selected area`; }
      else {
        const b = map.getBounds();
        ids = markers.filter((m) => b.contains([m.lat, m.lon])).map((m) => m.id);
        title = `${plural(ids.length, 'photo')} in view`;
      }
      if (!ids.length || (!selection && ids.length > 4000)) { strip.replaceChildren(); return; }
      const list = ids.slice(0, 300).map((id) => ({ id }));
      strip.replaceChildren(
        h('div', { class: 'strip-head' }, h('h2', { class: 'section-h' }, title),
          h('div', { class: 'row-btns' },
            h('button', { class: 'btn', html: `${icon('shuffle', 15)} Slideshow`, onclick: () => startSlideshow({ title: selection ? 'Selected area' : 'On the map', subtitle: title, assets: ids.map((id) => ({ id })) }) }),
            selection ? h('button', { class: 'btn', onclick: clearSelection }, 'Clear selection') : null)),
        h('div', { class: 'strip-row' }, list.slice(0, 80).map((a, i) => h('a', { class: 'strip-tile', onclick: () => openViewer(list, i) },
          h('img', { src: thumbUrl(a.id), loading: 'lazy', alt: '', draggable: 'false' }))),
          list.length > 80 || ids.length > 300 ? h('div', { class: 'strip-more' }, `+${(ids.length - 80).toLocaleString()} more — zoom in or use Slideshow`) : null));
    }, 300);
  }

  // ----- toolbar -----
  const yearSel = h('select', { class: 'sel', onchange: async (e) => { year = e.target.value; await reload(); } }, h('option', { value: '' }, 'All years'));
  const viewSeg = h('div', { class: 'seg' });
  const selBtn = h('button', { class: 'btn', onclick: () => setSelecting(!selecting) });
  const count = h('span', { class: 'map-count' });
  function drawBar() {
    viewSeg.replaceChildren(
      h('button', { class: view === 'clusters' ? 'on' : '', onclick: () => setView('clusters') }, 'Photos'),
      h('button', { class: view === 'heat' ? 'on' : '', html: `${icon('flame', 14)} Heat map`, onclick: () => setView('heat') }));
    selBtn.innerHTML = `${icon('select', 15)} ${selecting ? 'Drag on the map…' : 'Select area'}`;
    selBtn.classList.toggle('primary', selecting);
    count.textContent = plural(markers.length, 'geotagged photo');
  }
  toolbar.append(yearSel, viewSeg, selBtn, count);
  drawBar();
  timelineMonths().then((ms) => {
    const years = [...new Set(ms.map((m) => m.key.slice(0, 4)))];
    yearSel.append(...years.map((y) => h('option', { value: y }, y)));
  }).catch(() => {});

  function setView(v) {
    view = v;
    map.removeLayer(cluster); if (heat) map.removeLayer(heat);
    map.addLayer(v === 'heat' ? heatLayer() : cluster);
    drawBar();
  }

  async function reload() {
    clearSelection();
    const q = year ? `?fileCreatedAfter=${new Date(Date.UTC(+year, 0, 1)).toISOString()}&fileCreatedBefore=${new Date(Date.UTC(+year + 1, 0, 1)).toISOString()}` : '';
    try { markers = await loadMarkers(q); } catch (e) { count.textContent = e.message; return; }
    buildLayers(); drawBar(); fit(); drawCards(); refreshStrip();
  }

  // ----- draw-a-region selection -----
  let start = null, rect = null;
  function setSelecting(on) {
    selecting = on;
    mapEl.classList.toggle('selecting', on);
    if (on) map.dragging.disable(); else map.dragging.enable();
    drawBar();
  }
  function clearSelection() {
    if (selection) { map.removeLayer(selection.rect); selection = null; }
    if (rect) { map.removeLayer(rect); rect = null; }
    if (selecting) setSelecting(false);
    refreshStrip();
  }
  map.on('mousedown', (e) => {
    if (!selecting) return;
    if (selection) { map.removeLayer(selection.rect); selection = null; }
    start = e.latlng;
    rect = L.rectangle([start, start], { color: '#0a84ff', weight: 2, fillOpacity: 0.12, interactive: false }).addTo(map);
  });
  map.on('mousemove', (e) => { if (selecting && start && rect) rect.setBounds([start, e.latlng]); });
  map.on('mouseup', (e) => {
    if (!selecting || !start || !rect) return;
    const b = L.latLngBounds(start, e.latlng);
    start = null;
    const ids = markers.filter((m) => b.contains([m.lat, m.lon])).map((m) => m.id);
    selection = { rect, ids };
    rect = null;
    setSelecting(false);
    refreshStrip();
  });

  map.on('moveend', () => { if (!selection) refreshStrip(); });

  // ----- place cards -----
  function drawCards() {
    const by = new Map();
    for (const m of markers) {
      const k = `${m.country || ''}|${m.city || m.state || ''}`;
      const e = by.get(k) || { country: m.country || '', city: m.city || m.state || '', n: 0, id: m.id };
      e.n++;
      by.set(k, e);
    }
    const top = [...by.values()].filter((p) => p.city || p.country).sort((a, b) => b.n - a.n).slice(0, 36);
    cards.replaceChildren(...top.map((p) => coverCard({
      cover: p.id, title: p.city || p.country, sub: `${p.city ? p.country + ' · ' : ''}${plural(p.n, 'photo')}`,
      href: `#/place/${encodeURIComponent(p.country)}/${encodeURIComponent(p.city)}`,
    })));
  }

  buildLayers(); fit(); drawCards(); refreshStrip();
  setTimeout(() => map.invalidateSize(), 50);
  return { title: 'Places', destroy: () => { ro.disconnect(); map.remove(); clearTimeout(moveT); } };
}

export async function placeView(el, { country, city }) {
  country = decodeURIComponent(country || '');
  city = decodeURIComponent(city || '');
  const filter = {};
  if (city) filter.city = city;
  if (country) filter.country = country;
  const s = assetStream(filter);
  el.append(
    heroBanner({ kicker: 'Place', title: city || country, subtitle: city ? country : '', filter }),
    s.el);
  return { title: city || country, back: '#/places', destroy: s.destroy };
}
