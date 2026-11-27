const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('turjo', {
  saveVideo: (buf, ext) => ipcRenderer.invoke('save-video', buf, ext)
});
