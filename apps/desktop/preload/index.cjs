/**
 * Preload bridge.
 *
 * The renderer is the ordinary Next.js app, so it needs almost nothing from the shell:
 * only where the local server is and which build it is talking to. Everything else stays
 * behind `contextIsolation`.
 *
 * The shell also seeds the admin session token before the app's scripts run, so the
 * desktop window opens signed in. The origin check keeps the token from being written
 * into any other site the window might navigate to; the login page remains the gate for
 * ordinary browser access to the loopback server.
 */

const { contextBridge, ipcRenderer } = require('electron')

const info = ipcRenderer.sendSync('pm:info-sync') || {}

try {
  if (info.adminToken && window.location.origin === info.baseUrl) {
    window.localStorage.setItem('adminToken', info.adminToken)
    if (info.adminUsername) window.localStorage.setItem('adminUsername', info.adminUsername)
    window.localStorage.removeItem('adminBypassDomain')
  }
} catch {
  // Storage may be unavailable during early navigation; the app falls back to /login.
}

contextBridge.exposeInMainWorld('practiceManager', {
  info: () => ipcRenderer.invoke('pm:info'),
  reloginAdmin: () => ipcRenderer.invoke('pm:relogin-admin'),
  updateAdminCredentials: (values) => ipcRenderer.invoke('pm:admin-credentials', values),
  updateStatus: () => ipcRenderer.invoke('pm:update-status'),
  checkForUpdate: () => ipcRenderer.invoke('pm:update-check'),
  downloadUpdate: () => ipcRenderer.invoke('pm:update-download'),
  installUpdate: () => ipcRenderer.invoke('pm:update-install'),
  exportChooseFolder: () => ipcRenderer.invoke('pm:export-choose-folder'),
  exportGetSchedule: () => ipcRenderer.invoke('pm:export-get-schedule'),
  exportSaveSchedule: (schedule) => ipcRenderer.invoke('pm:export-save-schedule', schedule),
  exportRunNow: (options) => ipcRenderer.invoke('pm:export-run-now', options),
  exportSaveFile: (options) => ipcRenderer.invoke('pm:export-save-file', options),
  onUpdateStatus: (callback) => {
    if (typeof callback !== 'function') return () => {}
    const listener = (_event, status) => callback(status)
    ipcRenderer.on('pm:update-status', listener)
    return () => ipcRenderer.removeListener('pm:update-status', listener)
  },
})
