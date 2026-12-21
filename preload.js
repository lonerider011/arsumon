const { contextBridge, ipcRenderer, webUtils } = require('electron');
contextBridge.exposeInMainWorld('turjo', {
  saveVideo: (buf, ext) => ipcRenderer.invoke('save-video', buf, ext),
  listMusic: () => ipcRenderer.invoke('list-music'),
  readMusic: n => ipcRenderer.invoke('read-music', n),
  chunkStart: ext => ipcRenderer.invoke('chunk-start', ext),
  chunk: buf => ipcRenderer.invoke('chunk', buf),
  chunkEnd: () => ipcRenderer.invoke('chunk-end'),
  chunkAbort: () => ipcRenderer.invoke('chunk-abort'),
  pathOf: f => webUtils.getPathForFile(f),
  fastExport: job => ipcRenderer.invoke('fast-export', job),
  cancelExport: () => ipcRenderer.invoke('cancel-export'),
  onProgress: cb => ipcRenderer.on('fast-progress', (e, v) => cb(v))
});
