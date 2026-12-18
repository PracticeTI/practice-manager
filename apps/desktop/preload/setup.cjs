/**
 * Preload bridge for the first-run setup window.
 */

const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('pmSetup', {
  getState: () => ipcRenderer.invoke('pm-setup:get-state'),
  setupLocal: (payload) => ipcRenderer.invoke('pm-setup:local', payload),
  setupAdvanced: (payload) => ipcRenderer.invoke('pm-setup:advanced', payload),
  testConnection: (payload) => ipcRenderer.invoke('pm-setup:test-connection', payload),
  finish: () => ipcRenderer.invoke('pm-setup:finish'),
  quit: () => ipcRenderer.invoke('pm-setup:quit'),
  openExternal: (url) => ipcRenderer.invoke('pm-setup:open-external', url),
  onProgress: (callback) => {
    const listener = (_event, message) => callback(message)
    ipcRenderer.on('pm-setup:progress', listener)
    return () => ipcRenderer.removeListener('pm-setup:progress', listener)
  },
})
