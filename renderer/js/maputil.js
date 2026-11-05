// Shared Leaflet helpers.
// The base map is the same vector map Immich's own web app uses: we ask the server for its map style
// (so a custom style set in Immich is honoured) and render it with MapLibre inside Leaflet.
// If that can't load (no WebGL, tile host unreachable), we fall back to OpenStreetMap raster tiles.
export function isDark() {
  const t = document.documentElement.dataset.theme;
  return t === 'dark' || (t === 'system' && matchMedia('(prefers-color-scheme: dark)').matches);
}

async function styleFor(theme) {
  try {
    const s = await window.bridge.api(`/system-config/map/style.json?theme=${theme}`);
    if (s && s.layers) return s;
  } catch { /* older server */ }
  try {
    const c = await window.bridge.api('/server/config');
    const u = theme === 'dark' ? c.mapDarkStyleUrl : c.mapLightStyleUrl;
    if (u) return u;
  } catch { /* ignore */ }
  return `https://tiles.immich.cloud/v1/style/${theme}.json`;
}

function addOsm(map) {
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    attribution: '© OpenStreetMap contributors', maxZoom: 19, className: isDark() ? 'tiles-dark' : '',
  }).addTo(map);
}

export function addBaseLayer(map) {
  (async () => {
    const theme = isDark() ? 'dark' : 'light';
    let gl = null, done = false;
    const fallback = (why) => {
      if (done) return;
      done = true;
      console.warn('Map: falling back to OpenStreetMap —', why);
      try { if (gl) map.removeLayer(gl); } catch { /* ignore */ }
      if (map._container?.isConnected) addOsm(map);
    };
    try {
      if (!window.maplibregl || !L.maplibreGL) throw new Error('MapLibre not available');
      const style = await styleFor(theme);
      if (!map._container?.isConnected) return;
      gl = L.maplibreGL({ style, attribution: '© OpenStreetMap contributors · Immich map' });
      gl.addTo(map);
      const m = gl.getMaplibreMap();
      m.once('load', () => { done = true; map._container.dataset.base = 'vector'; });
      m.on('error', (e) => { if (!done && /style|Failed to fetch|AJAXError|WebGL/i.test(String(e.error?.message || e.error))) fallback(e.error?.message || 'style error'); });
      setTimeout(() => fallback('timed out loading the vector map'), 15000);
    } catch (e) { fallback(e.message); }
  })();
}

export const pinIcon = () => L.divIcon({ className: 'geo-pin', iconSize: [26, 34], iconAnchor: [13, 32], html: '<svg width="26" height="34" viewBox="0 0 26 34"><path d="M13 33C13 33 24 21 24 12.5A11 11 0 0 0 2 12.5C2 21 13 33 13 33Z" fill="#0a84ff" stroke="#fff" stroke-width="2.2"/><circle cx="13" cy="12.5" r="4" fill="#fff"/></svg>' });
