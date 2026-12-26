const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('tracker', {
  get: () => ipcRenderer.invoke('get'),
  login: (e, p) => ipcRenderer.invoke('login', e, p),
  start: () => ipcRenderer.invoke('start'),
  stop: () => ipcRenderer.invoke('stop'),
  logout: () => ipcRenderer.invoke('logout'),
  onState: cb => ipcRenderer.on('state', (_e, s) => cb(s)),
});
