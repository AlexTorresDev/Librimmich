const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('bridge', {
  api: (path, opts) => ipcRenderer.invoke('api', path, opts),
  testConnection: (url, key) => ipcRenderer.invoke('api:test', url, key),
  checkPermissions: () => ipcRenderer.invoke('api:permissions'),
  getSettings: () => ipcRenderer.invoke('settings:get'),
  saveSettings: (s) => ipcRenderer.invoke('settings:save', s),
  setTheme: (t) => ipcRenderer.invoke('theme:set', t),
  pickMusicFolder: () => ipcRenderer.invoke('music:pick'),
  listMusic: () => ipcRenderer.invoke('music:list'),
  cacheStats: () => ipcRenderer.invoke('cache:stats'),
  clearCache: () => ipcRenderer.invoke('cache:clear'),
  saveFile: (opts) => ipcRenderer.invoke('file:save', opts),
  downloadOriginal: (id, name) => ipcRenderer.invoke('asset:download', { id, name }),
  openOriginal: (id, name) => ipcRenderer.invoke('asset:open', { id, name }),
  onDownloadProgress: (cb) => ipcRenderer.on('download:progress', (_e, v) => cb(v)),
  setFullscreen: (want) => ipcRenderer.invoke('window:fullscreen', want),
  onFullscreen: (cb) => ipcRenderer.on('fullscreen', (_e, v) => cb(v)),
  uploadAsset: (opts) => ipcRenderer.invoke('asset:upload', opts),
  version: () => ipcRenderer.invoke('app:version'),
  reveal: (p) => ipcRenderer.invoke('shell:reveal', p),
  onOffline: (cb) => ipcRenderer.on('offline', (_e, v) => cb(v)),
});
