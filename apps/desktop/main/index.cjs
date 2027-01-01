/**
 * Electron main process.
 *
 * Thin on purpose: it decides *whether* the app may start, then hands the work to the
 * launch plan. The core server runs on Electron's embedded Node 24 runtime (spawned with
 * `ELECTRON_RUN_AS_NODE=1`), so no system Node.js is required.
 *
 * CommonJS because Electron's ESM main-process support still has rough edges; the shared
 * modules are ESM and are loaded with dynamic `import()`.
 */

const path = require('node:path')
const fs = require('node:fs')

const { app, BrowserWindow, dialog, ipcMain, shell } = require('electron')
const { autoUpdater } = require('electron-updater')

const launched = { child: null, baseUrl: null, localPostgres: null, adminToken: '', adminUsername: '' }
let mainWindow = null
let setupWindow = null
let closingSetupForBoot = false
let shuttingDown = false
let exportTimer = null
let exportRunning = false
let exportState = null
const updateState = {
  state: 'idle',
  currentVersion: app.getVersion(),
  availableVersion: '',
  message: '',
  percent: 0,
}

autoUpdater.autoDownload = false
autoUpdater.allowPrerelease = false
autoUpdater.setFeedURL({
  provider: 'generic',
  url: 'https://storage.googleapis.com/practice-manager-releases/latest',
  channel: 'latest',
})

const SUPPORTED_SETUP_PLATFORMS = new Set(['darwin', 'win32'])

function configDir() {
  return process.env.PM_CONFIG_DIR || app.getPath('userData')
}

function formatChecks(checks) {
  return checks
    .map((check) => {
      const mark = check.ok ? '✔' : '✖'
      const fix = !check.ok && check.fix ? `\n     → ${check.fix}` : ''
      return `${mark} ${check.name}: ${check.detail}${fix}`
    })
    .join('\n')
}

async function stopWithError(title, message) {
  console.error(`[shell] ${title}: ${message}`)
  await dialog.showMessageBox({ type: 'error', title, message: title, detail: message, buttons: ['Quit'] })

  const postgres = launched.localPostgres
  launched.localPostgres = null
  if (postgres) {
    try {
      const { stopLocalPostgres } = await import('../src/localPostgres.js')
      await stopLocalPostgres(postgres)
    } catch {
      // Exiting anyway; the cluster may already be stopped.
    }
  }
  await stopServer()
  app.exit(1)
}

function stopServer() {
  const child = launched.child
  launched.child = null
  if (!child || child.exitCode !== null || child.signalCode !== null) return Promise.resolve()

  return new Promise((resolve) => {
    let settled = false
    const finish = () => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve()
    }
    const timer = setTimeout(() => {
      try { child.kill('SIGKILL') } catch {}
      finish()
    }, 2000)
    child.once('exit', finish)
    try {
      child.kill('SIGTERM')
    } catch {
      finish()
    }
  })
}

function publishUpdateStatus(patch) {
  Object.assign(updateState, patch)
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('pm:update-status', { ...updateState })
  }
  return { ...updateState }
}

function normalizeExportSchedule(schedule = {}) {
  return {
    enabled: schedule.enabled === true,
    frequency: schedule.frequency === 'weekly' ? 'weekly' : 'daily',
    time: /^[0-2][0-9]:[0-5][0-9]$/.test(String(schedule.time || ''))
      ? String(schedule.time)
      : '02:00',
    weeklyDay: Math.min(6, Math.max(0, Number.parseInt(String(schedule.weeklyDay ?? 1), 10) || 0)),
    destination: String(schedule.destination || '').trim(),
    retention: [7, 30, 90, 0].includes(Number(schedule.retention))
      ? Number(schedule.retention)
      : 30,
    domain: String(schedule.domain || '').trim().toLowerCase(),
    lastRunAt: String(schedule.lastRunAt || ''),
    installedAt: String(schedule.installedAt || ''),
    lastCheckedAt: String(schedule.lastCheckedAt || ''),
    lastBackupAt: String(schedule.lastBackupAt || ''),
    lastBackupFingerprint: String(schedule.lastBackupFingerprint || ''),
    lastError: String(schedule.lastError || ''),
  }
}

function nextExportRun(schedule, from = new Date()) {
  if (!schedule.enabled) return null
  const [hour, minute] = String(schedule.time).split(':').map((value) => Number.parseInt(value, 10))
  const next = new Date(from)
  next.setSeconds(0, 0)
  next.setHours(hour, minute, 0, 0)

  if (schedule.frequency === 'weekly') {
    const difference = (schedule.weeklyDay - next.getDay() + 7) % 7
    next.setDate(next.getDate() + (difference === 0 && next <= from ? 7 : difference))
  } else if (next <= from) {
    next.setDate(next.getDate() + 1)
  }
  return next
}

function isExportDue(schedule, now = new Date()) {
  if (!schedule.enabled) return false
  const [hour, minute] = String(schedule.time).split(':').map((value) => Number.parseInt(value, 10))
  if (schedule.frequency === 'weekly' && now.getDay() !== schedule.weeklyDay) return false

  const due = new Date(now)
  due.setHours(hour, minute, 0, 0)
  if (now < due) return false

  const lastCheck = schedule.lastCheckedAt || schedule.lastRunAt
  const lastRun = lastCheck ? new Date(lastCheck) : null
  if (lastRun && !Number.isNaN(lastRun.getTime()) && lastRun >= due) return false
  return true
}

async function readExportSchedule() {
  const { readConfig } = await import('../src/config.js')
  const config = await readConfig({ configDir: configDir() })
  return normalizeExportSchedule({
    ...(config?.exportSchedule || {}),
    installedAt: String(config?.createdAt || config?.exportSchedule?.installedAt || ''),
  })
}

async function writeExportSchedule(schedule) {
  const { readConfig, writeConfig } = await import('../src/config.js')
  const config = await readConfig({ configDir: configDir() }) || {}
  config.exportSchedule = normalizeExportSchedule({
    ...schedule,
    installedAt: String(schedule.installedAt || config.createdAt || ''),
  })
  await writeConfig({ configDir: configDir(), config })
  exportState = config.exportSchedule
  return config.exportSchedule
}

function exportFileName(date = new Date()) {
  const pad = (value) => String(value).padStart(2, '0')
  return `practice-export-${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}.zip`
}

async function pruneExportFiles(destination, retention) {
  if (!retention || !destination) return
  const entries = fs.readdirSync(destination, { withFileTypes: true })
    .filter((entry) => entry.isFile() && /^practice-export-.*\.zip$/i.test(entry.name))
    .map((entry) => ({
      name: entry.name,
      fullPath: path.join(destination, entry.name),
      mtime: fs.statSync(path.join(destination, entry.name)).mtimeMs,
    }))
    .sort((a, b) => b.mtime - a.mtime)

  for (const oldFile of entries.slice(retention)) {
    fs.rmSync(oldFile.fullPath, { force: true })
  }
}

async function runScheduledExport(options = {}) {
  if (exportRunning) return { ok: false, error: 'An export is already running.' }
  exportRunning = true
  try {
    const schedule = await readExportSchedule()
    const destination = String(options.destination || schedule.destination || '').trim()
    if (!destination) throw new Error('Choose an export destination first.')
    if (!launched.baseUrl) throw new Error('Practice Manager is not running.')

    const response = await fetch(`${launched.baseUrl}/api/database/export`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(launched.adminToken ? { authorization: `Bearer ${launched.adminToken}` } : {}),
      },
      body: JSON.stringify({
        domain: String(options.domain || schedule.domain || '').trim().toLowerCase(),
        backup: true,
        previousBackupFingerprint: schedule.lastBackupFingerprint || null,
        includeCases: true,
        includeAppointments: true,
        includeNotes: true,
        includeFiles: true,
        includeTranscripts: true,
      }),
    })
    if (!response.ok) {
      const body = await response.json().catch(() => ({}))
      throw new Error(body.error || `Export failed (${response.status})`)
    }
    if ((response.headers.get('content-type') || '').includes('application/json')) {
      const body = await response.json()
      if (body.skipped) {
        const updated = await writeExportSchedule({
          ...schedule,
          lastCheckedAt: new Date().toISOString(),
          lastBackupFingerprint: body.fingerprint || schedule.lastBackupFingerprint,
          lastError: '',
        })
        return { ok: true, skipped: true, schedule: updated }
      }
    }

    fs.mkdirSync(destination, { recursive: true })
    const buffer = Buffer.from(await response.arrayBuffer())
    const filePath = path.join(destination, exportFileName())
    fs.writeFileSync(filePath, buffer, { mode: 0o600 })
    await pruneExportFiles(destination, schedule.retention)

    const backupFingerprint = response.headers.get('x-record-fingerprint') || ''
    const updated = await writeExportSchedule({
      ...schedule,
      lastRunAt: new Date().toISOString(),
      lastCheckedAt: new Date().toISOString(),
      lastBackupAt: new Date().toISOString(),
      lastBackupFingerprint: backupFingerprint || schedule.lastBackupFingerprint,
      lastError: '',
    })
    return { ok: true, filePath, schedule: updated }
  } catch (error) {
    const schedule = await readExportSchedule().catch(() => null)
    if (schedule) {
      await writeExportSchedule({ ...schedule, lastError: error?.message || 'Export failed.' })
    }
    return { ok: false, error: error?.message || 'Export failed.' }
  } finally {
    exportRunning = false
  }
}

async function configureExportScheduler() {
  exportState = await readExportSchedule().catch(() => normalizeExportSchedule())
  if (exportTimer) clearInterval(exportTimer)
  exportTimer = setInterval(async () => {
    const schedule = await readExportSchedule().catch(() => normalizeExportSchedule())
    if (!schedule.enabled) return
    if (isExportDue(schedule, new Date())) {
      await runScheduledExport({ destination: schedule.destination, domain: schedule.domain })
    }
  }, 60 * 1000)
}

function isTrustedDesktopOrigin(event) {
  if (!launched.baseUrl) return false
  try {
    const senderOrigin = new URL(event.senderFrame?.url || '').origin
    return senderOrigin === new URL(launched.baseUrl).origin
  } catch {
    return false
  }
}

function configureUpdater() {
  autoUpdater.on('checking-for-update', () => {
    publishUpdateStatus({ state: 'checking', message: 'Checking for updates…', percent: 0 })
  })
  autoUpdater.on('update-available', (updateInfo) => {
    publishUpdateStatus({
      state: 'available',
      availableVersion: updateInfo?.version || '',
      message: updateInfo?.version ? `Version ${updateInfo.version} is available.` : 'A new version is available.',
      percent: 0,
    })
  })
  autoUpdater.on('update-not-available', () => {
    publishUpdateStatus({
      state: 'up-to-date',
      availableVersion: '',
      message: 'Practice Manager is up to date.',
      percent: 100,
    })
  })
  autoUpdater.on('download-progress', (progress) => {
    publishUpdateStatus({
      state: 'downloading',
      message: 'Downloading update…',
      percent: Number.isFinite(progress?.percent) ? Math.round(progress.percent) : 0,
    })
  })
  autoUpdater.on('update-downloaded', () => {
    publishUpdateStatus({
      state: 'downloaded',
      message: 'Update ready. Restart Practice Manager to finish.',
      percent: 100,
    })
  })
  autoUpdater.on('error', (error) => {
    publishUpdateStatus({
      state: 'error',
      message: error?.message ? `Update failed: ${error.message}` : 'Update failed.',
      percent: 0,
    })
  })
}

async function restartDesktopAfterBackup(config) {
  const { configToEnv } = await import('../src/config.js')
  const { embeddedNodeEnv, resolveStandaloneDir, startCoreServer } = await import('./launchPlan.js')

  const connectionString = await ensureLocalDatabase(config)
  const envOverrides = configToEnv({ ...config, database: { ...config.database, connectionString } })
  const standaloneDir = resolveStandaloneDir({
    resourcesPath: app.isPackaged ? process.resourcesPath : undefined,
  })
  if (!standaloneDir) throw new Error('The desktop application build is missing.')

  const started = await startCoreServer({
    standaloneDir,
    nodePath: process.execPath,
    env: embeddedNodeEnv({ ...process.env, ...envOverrides }),
    onOutput: (line) => console.log(`[core] ${line}`),
  })
  if (!started.ok) throw new Error(started.error || 'The local server did not restart.')

  launched.child = started.child
  launched.baseUrl = started.baseUrl
  if (config.admin?.email && config.admin?.password) {
    try {
      const signedIn = await signInForDesktop(started.baseUrl, config.admin)
      launched.adminToken = signedIn.token
      launched.adminUsername = signedIn.username
    } catch (error) {
      console.error(`[shell] automatic sign-in failed: ${error?.message || error}`)
    }
  }
  if (mainWindow && !mainWindow.isDestroyed()) {
    await mainWindow.loadURL(`${started.baseUrl}/admin/tools`)
  }
}

async function backupManagedDatabase() {
  const { readConfig } = await import('../src/config.js')
  const { stopLocalPostgres } = await import('../src/localPostgres.js')
  const config = await readConfig({ configDir: configDir() })
  if (config?.database?.mode !== 'local') {
    return { ok: true, skipped: true, message: 'External database backup is not managed by the desktop app.' }
  }

  const settings = config.database.local
  if (!settings?.dataDir) throw new Error('Managed database settings are incomplete.')

  await stopServer()
  const postgres = launched.localPostgres
  launched.localPostgres = null
  if (postgres) await stopLocalPostgres(postgres)

  const timestamp = new Date().toISOString().replace(/[:.]/g, '-')
  const backupDir = path.join(configDir(), 'backups', `postgres-${timestamp}`)
  let copyError = null
  try {
    fs.mkdirSync(path.dirname(backupDir), { recursive: true })
    fs.cpSync(settings.dataDir, backupDir, { recursive: true, dereference: false })
  } catch (error) {
    copyError = error
  }

  await restartDesktopAfterBackup(config)
  if (copyError) throw new Error(`Database backup failed: ${copyError.message || String(copyError)}`)
  return { ok: true, skipped: false, path: backupDir }
}

async function createWindow(baseUrl) {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1024,
    minHeight: 700,
    title: 'Practice Manager',
    backgroundColor: '#ffffff',
    show: false,
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload', 'index.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  })

  mainWindow.once('ready-to-show', () => mainWindow.show())
  mainWindow.on('closed', () => {
    mainWindow = null
  })

  // Anything that is not the local server belongs in the user's browser.
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (!url.startsWith(baseUrl)) shell.openExternal(url)
    return { action: 'deny' }
  })

  if (launched.adminToken) {
    try {
      await mainWindow.webContents.session.cookies.set({
        url: baseUrl,
        name: 'admin_presence_v1',
        value: '1',
        path: '/',
        sameSite: 'lax',
      })
    } catch (error) {
      console.error(`[shell] could not set admin presence cookie: ${error?.message || error}`)
    }
  }

  await mainWindow.loadURL(baseUrl)
  console.log(`[shell] window loaded ${baseUrl}`)

  // Used by the automated smoke test; harmless in normal use.
  const smokeExitMs = Number(process.env.PM_SMOKE_EXIT_MS || 0)
  if (Number.isFinite(smokeExitMs) && smokeExitMs > 0) {
    setTimeout(() => app.quit(), smokeExitMs)
  }
}

async function applyDatabaseSchema(connectionString) {
  const { applySchema } = await import('../src/schema.js')
  const { resolveStandaloneDir } = await import('./launchPlan.js')
  const dir = resolveStandaloneDir({
    resourcesPath: app.isPackaged ? process.resourcesPath : undefined,
  })
  return applySchema({
    connectionString,
    standaloneDir: dir,
    log: (line) => console.log(`[schema] ${line}`),
  })
}

async function ensureLocalDatabase(config) {
  if (launched.localPostgres) {
    return config.database.connectionString
  }

  const { startLocalPostgres } = await import('../src/localPostgres.js')
  const started = await startLocalPostgres({
    settings: config.database.local,
    onLog: (line) => {
      const text = String(line).trim()
      if (text) console.log(`[pg] ${text}`)
    },
  })
  launched.localPostgres = started.instance
  return started.connectionString
}

async function boot() {
  const { configToEnv, readConfig, writeConfig } = await import('../src/config.js')
  const { runPreflight } = await import('../src/preflight.js')
  const { embeddedNodeEnv, resolveStandaloneDir, startCoreServer } = await import('./launchPlan.js')

  let config
  try {
    config = await readConfig({ configDir: configDir() })
  } catch (error) {
    await stopWithError(
      'Settings could not be read',
      `${error?.message || String(error)}\n\nDelete the settings file and reopen Practice Manager to run setup again.`
    )
    return
  }

  // Development escape hatch: a checkout that exports DATABASE_URL can skip the wizard.
  if (!config && process.env.DATABASE_URL) {
    const { buildConfig } = await import('../src/firstRun.js')
    config = buildConfig({
      database: { mode: 'external', connectionString: process.env.DATABASE_URL },
      jwtSecret: process.env.JWT_SECRET,
    })
  }

  if (!config) {
    openSetupWindow()
    return
  }

  let settingsNeedWrite = false
  if (config.admin && (!config.admin.email || !config.admin.username || !config.admin.password)) {
    const { upgradeLegacyAdminCredentials } = await import('../src/firstRun.js')
    const upgraded = upgradeLegacyAdminCredentials(config)
    if (upgraded?.admin?.email && upgraded?.admin?.username && upgraded?.admin?.password) {
      config = upgraded
      settingsNeedWrite = true
    }
  }

  if (!config.admin?.email || !config.admin?.username || !config.admin?.password) {
    await stopWithError(
      'Settings need updating',
      'This settings file is missing administrator sign-in details. Delete the settings file and reopen Practice Manager to run setup again.'
    )
    return
  }

  let envOverrides
  try {
    let connectionString = config.database?.connectionString
    if (config.database?.mode === 'local') {
      connectionString = await ensureLocalDatabase(config)
    }
    envOverrides = configToEnv({ ...config, database: { ...config.database, connectionString } })
    await applyDatabaseSchema(connectionString)
    const { ensureDesktopSuperadmin } = await import('../src/adminAccount.js')
    await ensureDesktopSuperadmin({ connectionString, admin: config.admin })
    if (settingsNeedWrite) {
      await writeConfig({ configDir: configDir(), config })
    }
  } catch (error) {
    await stopWithError('The database is not ready', error?.message || String(error))
    return
  }

  const preflight = await runPreflight({ nodeVersion: process.versions.node, env: { ...process.env, ...envOverrides } })
  if (!preflight.ok) {
    await stopWithError('Setup is incomplete', formatChecks(preflight.checks))
    return
  }

  const appStandaloneDir = resolveStandaloneDir({
    resourcesPath: app.isPackaged ? process.resourcesPath : undefined,
  })

  if (!appStandaloneDir) {
    await stopWithError(
      'Build missing',
      'The application has not been built yet.\n\nRun: npm run build, then npm run prepare:standalone --workspace @practice-manager/desktop'
    )
    return
  }

  console.log(`[shell] server root ${appStandaloneDir}`)

  const started = await startCoreServer({
    standaloneDir: appStandaloneDir,
    // Run the core server on Electron's embedded Node 24 runtime instead of a system node.
    nodePath: process.execPath,
    env: embeddedNodeEnv({ ...process.env, ...envOverrides }),
    onOutput: (line) => console.log(`[core] ${line}`),
  })
  if (!started.ok) {
    await stopWithError('The app did not start', started.error || 'The local server did not answer.')
    return
  }

  launched.child = started.child
  launched.baseUrl = started.baseUrl
  launched.adminToken = ''
  launched.adminUsername = ''

  if (config.admin?.email && config.admin?.password) {
    try {
      const signedIn = await signInForDesktop(started.baseUrl, config.admin)
      launched.adminToken = signedIn.token
      launched.adminUsername = signedIn.username
      console.log('[shell] automatic sign-in ready')
    } catch (error) {
      console.error(`[shell] automatic sign-in failed: ${error?.message || error}`)
    }
  }

  await createWindow(started.baseUrl)
}

async function signInForDesktop(baseUrl, admin, { attempts = 20, delayMs = 500 } = {}) {
  let lastError = null

  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      const response = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: admin.email, password: admin.password }),
      })
      if (!response.ok) throw new Error(`login returned HTTP ${response.status}`)
      const payload = await response.json()
      if (!payload?.token) throw new Error('login response did not include a token')
      return {
        token: payload.token,
        username: payload.username || admin.username || '',
      }
    } catch (error) {
      lastError = error
      if (attempt < attempts - 1) {
        await new Promise((resolve) => setTimeout(resolve, delayMs))
      }
    }
  }

  throw lastError || new Error('login failed')
}

function sendSetupProgress(message) {
  if (setupWindow && !setupWindow.isDestroyed()) {
    setupWindow.webContents.send('pm-setup:progress', message)
  }
}

function openSetupWindow() {
  if (setupWindow && !setupWindow.isDestroyed()) {
    setupWindow.focus()
    return
  }

  setupWindow = new BrowserWindow({
    width: 760,
    height: 720,
    minWidth: 680,
    minHeight: 600,
    title: 'Practice Manager — Setup',
    backgroundColor: '#f2f5f8',
    show: false,
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload', 'setup.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  })

  setupWindow.setMenuBarVisibility(false)
  setupWindow.once('ready-to-show', () => setupWindow?.show())
  setupWindow.on('closed', () => {
    setupWindow = null
    if (closingSetupForBoot) {
      closingSetupForBoot = false
      return
    }
    if (!mainWindow && !launched.baseUrl) app.quit()
  })

  setupWindow.loadFile(path.join(__dirname, '..', 'setup', 'index.html'))
}

function closeSetupWindow() {
  if (!setupWindow || setupWindow.isDestroyed()) return
  closingSetupForBoot = true
  setupWindow.close()
  setupWindow = null
}

async function handleLocalSetup(payload) {
  let startedLocal = false
  try {
    const { readLocalSettings, writeConfig, writeLocalSettings } = await import('../src/config.js')
    const { createLocalSettings, startLocalPostgres, stopLocalPostgres } = await import('../src/localPostgres.js')
    const { buildConfig } = await import('../src/firstRun.js')

    const dir = configDir()

    let settings = await readLocalSettings({ configDir: dir })
    if (!settings) {
      settings = await createLocalSettings({ configDir: dir })
      await writeLocalSettings({ configDir: dir, settings })
    }

    sendSetupProgress('Preparing local PostgreSQL…')
    const started = await startLocalPostgres({
      settings,
      onProgress: sendSetupProgress,
      onLog: (line) => {
        const text = String(line).trim()
        if (text) console.log(`[pg] ${text}`)
      },
    })
    launched.localPostgres = started.instance
    startedLocal = true

    sendSetupProgress('Applying database schema…')
    await applyDatabaseSchema(started.connectionString)

    const config = buildConfig({
      database: { mode: 'local', connectionString: started.connectionString, local: settings },
    })

    sendSetupProgress('Creating your administrator account…')
    const { ensureDesktopSuperadmin } = await import('../src/adminAccount.js')
    await ensureDesktopSuperadmin({ connectionString: started.connectionString, admin: config.admin })

    sendSetupProgress('Saving settings…')
    await writeConfig({ configDir: dir, config })
    sendSetupProgress('Setup complete')
    return { ok: true }
  } catch (error) {
    if (startedLocal) {
      const { stopLocalPostgres } = await import('../src/localPostgres.js')
      await stopLocalPostgres(launched.localPostgres)
      launched.localPostgres = null
    }
    return { ok: false, error: error?.message || String(error) }
  }
}

async function handleAdvancedSetup(payload) {
  try {
    const { writeConfig } = await import('../src/config.js')
    const { stopLocalPostgres } = await import('../src/localPostgres.js')
    const { buildConfig, prepareExternalDatabase } = await import('../src/firstRun.js')

    const mode = payload?.mode === 'supabase' ? 'supabase' : 'external'
    const connectionString = String(payload?.connectionString || '').trim()
    if (!connectionString) throw new Error('Paste a database connection string.')

    sendSetupProgress('Checking database connection…')
    await prepareExternalDatabase({
      connectionString,
      mode,
      createDatabase: Boolean(payload?.createDatabase),
      log: sendSetupProgress,
    })

    sendSetupProgress('Applying database schema…')
    await applyDatabaseSchema(connectionString)

    const config = buildConfig({ database: { mode, connectionString } })

    sendSetupProgress('Creating your administrator account…')
    const { ensureDesktopSuperadmin } = await import('../src/adminAccount.js')
    await ensureDesktopSuperadmin({ connectionString, admin: config.admin })

    if (launched.localPostgres) {
      await stopLocalPostgres(launched.localPostgres)
      launched.localPostgres = null
    }

    sendSetupProgress('Saving settings…')
    await writeConfig({ configDir: configDir(), config })
    sendSetupProgress('Setup complete')
    return { ok: true }
  } catch (error) {
    return { ok: false, error: error?.message || String(error) }
  }
}

function registerSetupIpc() {
  ipcMain.handle('pm:info', () => ({ baseUrl: launched.baseUrl, version: app.getVersion() }))

  ipcMain.handle('pm:export-choose-folder', async (event) => {
    if (!isTrustedDesktopOrigin(event)) return { ok: false, error: 'Blocked origin' }
    const result = await dialog.showOpenDialog(mainWindow, {
      title: 'Choose Patient Export Folder',
      properties: ['openDirectory', 'createDirectory'],
    })
    if (result.canceled || !result.filePaths?.[0]) return { ok: false, canceled: true }
    return { ok: true, folder: result.filePaths[0] }
  })

  ipcMain.handle('pm:export-get-schedule', async (event) => {
    if (!isTrustedDesktopOrigin(event)) return { ok: false, error: 'Blocked origin' }
    const schedule = await readExportSchedule()
    return { ok: true, schedule, nextRunAt: nextExportRun(schedule)?.toISOString() || null }
  })

  ipcMain.handle('pm:export-save-schedule', async (event, schedule) => {
    if (!isTrustedDesktopOrigin(event)) return { ok: false, error: 'Blocked origin' }
    const saved = await writeExportSchedule(schedule)
    return { ok: true, schedule: saved, nextRunAt: nextExportRun(saved)?.toISOString() || null }
  })

  ipcMain.handle('pm:export-run-now', async (event, options) => {
    if (!isTrustedDesktopOrigin(event)) return { ok: false, error: 'Blocked origin' }
    return runScheduledExport(options)
  })

  ipcMain.handle('pm:export-save-file', async (event, options) => {
    if (!isTrustedDesktopOrigin(event)) return { ok: false, error: 'Blocked origin' }
    try {
      let fileName = String(options?.fileName || exportFileName()).replace(/[^A-Za-z0-9._-]+/g, '-')
      let destination = String(options?.destination || '').trim()
      if (!destination) {
        const schedule = await readExportSchedule()
        destination = schedule.destination
      }
      if (!destination) {
        const result = await dialog.showSaveDialog(mainWindow, {
          title: 'Save Patient Export',
          defaultPath: fileName,
          filters: [{ name: 'ZIP Archive', extensions: ['zip'] }],
        })
        if (result.canceled || !result.filePath) return { ok: false, canceled: true }
        destination = path.dirname(result.filePath)
        fileName = path.basename(result.filePath)
      }
      fs.mkdirSync(destination, { recursive: true })
      const filePath = path.join(destination, fileName)
      fs.writeFileSync(filePath, Buffer.from(String(options?.base64 || ''), 'base64'), { mode: 0o600 })
      return { ok: true, filePath }
    } catch (error) {
      return { ok: false, error: error?.message || 'Unable to save export.' }
    }
  })

  ipcMain.on('pm:info-sync', (event) => {
    event.returnValue = {
      baseUrl: launched.baseUrl || '',
      version: app.getVersion(),
      adminToken: launched.adminToken || '',
      adminUsername: launched.adminUsername || '',
    }
  })

  ipcMain.handle('pm:update-status', () => ({ ...updateState }))

  ipcMain.handle('pm:update-check', async (event) => {
    if (!isTrustedDesktopOrigin(event)) {
      return { ok: false, ...publishUpdateStatus({ state: 'error', message: 'Blocked origin.' }) }
    }
    if (!app.isPackaged) {
      return { ok: false, ...publishUpdateStatus({ state: 'error', message: 'Updates are unavailable in a development build.' }) }
    }
    try {
      await autoUpdater.checkForUpdates()
      return { ok: true, ...updateState }
    } catch (error) {
      return { ok: false, ...publishUpdateStatus({ state: 'error', message: error?.message || 'Update check failed.' }) }
    }
  })

  ipcMain.handle('pm:update-download', async (event) => {
    if (!isTrustedDesktopOrigin(event)) {
      return { ok: false, error: 'Blocked origin' }
    }
    if (!app.isPackaged) {
      return { ok: false, error: 'Updates are unavailable in a development build.' }
    }

    try {
      publishUpdateStatus({ state: 'backing-up', message: 'Creating a database backup…', percent: 0 })
      const backup = await backupManagedDatabase()
      if (backup.skipped) {
        publishUpdateStatus({ state: 'available', message: 'External database is not backed up by the app. Back it up separately.' })
      } else {
        publishUpdateStatus({ state: 'available', message: 'Database backup created. Downloading update…' })
      }
      await autoUpdater.downloadUpdate()
      return { ok: true, ...updateState }
    } catch (error) {
      return { ok: false, ...publishUpdateStatus({ state: 'error', message: error?.message || 'Update download failed.' }) }
    }
  })

  ipcMain.handle('pm:update-install', (event) => {
    if (!isTrustedDesktopOrigin(event)) {
      return { ok: false, error: 'Blocked origin' }
    }
    if (updateState.state !== 'downloaded') {
      return { ok: false, error: 'No downloaded update is ready.' }
    }
    autoUpdater.quitAndInstall(false, true)
    return { ok: true }
  })

  ipcMain.handle('pm:relogin-admin', async (event) => {
    const senderUrl = event.senderFrame?.url || ''
    if (!launched.baseUrl || !senderUrl.startsWith(launched.baseUrl)) {
      return { ok: false, error: 'Blocked origin' }
    }

    try {
      const { readConfig } = await import('../src/config.js')
      const config = await readConfig({ configDir: configDir() })
      if (!config?.admin?.email || !config.admin.password) {
        return { ok: false, error: 'No desktop administrator credentials' }
      }

      const signedIn = await signInForDesktop(launched.baseUrl, config.admin)
      launched.adminToken = signedIn.token
      launched.adminUsername = signedIn.username

      if (mainWindow && !mainWindow.isDestroyed()) {
        await mainWindow.webContents.session.cookies.set({
          url: launched.baseUrl,
          name: 'admin_presence_v1',
          value: '1',
          path: '/',
          sameSite: 'lax',
        })
      }

      return {
        ok: true,
        token: signedIn.token,
        username: signedIn.username,
      }
    } catch (error) {
      return { ok: false, error: error?.message || 'Automatic sign-in failed' }
    }
  })

  ipcMain.handle('pm:admin-credentials', async (event, updates) => {
    const senderUrl = event.senderFrame?.url || ''
    if (!launched.baseUrl || !senderUrl.startsWith(launched.baseUrl)) {
      return { ok: false, error: 'Blocked origin' }
    }
    try {
      const { readConfig, writeConfig } = await import('../src/config.js')
      const current = await readConfig({ configDir: configDir() })
      if (!current?.admin) return { ok: false, error: 'No desktop administrator settings' }
      if (typeof updates?.password === 'string' && updates.password) {
        current.admin.password = updates.password
      }
      if (typeof updates?.email === 'string' && updates.email.trim()) {
        current.admin.email = updates.email.trim().toLowerCase()
      }
      await writeConfig({ configDir: configDir(), config: current })
      return { ok: true }
    } catch (error) {
      return { ok: false, error: error?.message || String(error) }
    }
  })

  ipcMain.handle('pm-setup:get-state', async () => {
    const { localDataDir } = await import('../src/localPostgres.js')
    return {
      platform: process.platform,
      supported: SUPPORTED_SETUP_PLATFORMS.has(process.platform),
      dataDir: localDataDir(configDir()),
    }
  })

  ipcMain.handle('pm-setup:test-connection', async (_event, payload) => {
    const { testDatabaseConnection } = await import('../src/firstRun.js')
    return testDatabaseConnection({ connectionString: payload?.connectionString })
  })

  ipcMain.handle('pm-setup:local', async (_event, payload) => handleLocalSetup(payload))
  ipcMain.handle('pm-setup:advanced', async (_event, payload) => handleAdvancedSetup(payload))

  ipcMain.handle('pm-setup:open-external', async (_event, url) => {
    try {
      const parsed = new URL(String(url))
      if (parsed.protocol !== 'https:' || parsed.hostname !== 'supabase.com') {
        return { ok: false, error: 'Blocked URL' }
      }
      await shell.openExternal(parsed.toString())
      return { ok: true }
    } catch {
      return { ok: false, error: 'Blocked URL' }
    }
  })

  ipcMain.handle('pm-setup:finish', async () => {
    closeSetupWindow()
    boot().catch((error) => {
      stopWithError('The app could not start', error?.message || String(error))
    })
    return { ok: true }
  })

  ipcMain.handle('pm-setup:quit', () => {
    app.quit()
    return { ok: true }
  })
}

if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.on('second-instance', () => {
    const target = mainWindow || setupWindow
    if (target && !target.isDestroyed()) {
      if (target.isMinimized()) target.restore()
      target.focus()
    }
  })

  app.whenReady().then(() => {
    configureUpdater()
    registerSetupIpc()
    configureExportScheduler()
    boot().catch((error) => {
      stopWithError('The app could not start', error?.message || String(error))
    })
  })

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0 && launched.baseUrl) {
      createWindow(launched.baseUrl)
    }
  })

  app.on('window-all-closed', () => {
    if (!shuttingDown) app.quit()
  })

  app.on('before-quit', (event) => {
    if (shuttingDown) return
    shuttingDown = true
    event.preventDefault()

    // Close the renderer first so the core server can drain its open connections.
    for (const window of BrowserWindow.getAllWindows()) {
      if (!window.isDestroyed()) window.destroy()
    }

    const postgres = launched.localPostgres
    launched.localPostgres = null
    const serverStopped = stopServer()
    const databaseStopped = postgres
      ? import('../src/localPostgres.js')
          .then(({ stopLocalPostgres }) => stopLocalPostgres(postgres))
          .catch((error) => console.error(`[shell] local database shutdown failed: ${error?.message || error}`))
      : Promise.resolve()

    Promise.all([serverStopped, databaseStopped]).finally(() => {
      // Windows, the core server and the cluster are all down; exit directly because the
      // original quit was interrupted by preventDefault above.
      app.exit(0)
    })
  })
}
