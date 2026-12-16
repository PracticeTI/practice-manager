/**
 * Managed local PostgreSQL for the default desktop setup.
 *
 * Uses the `embedded-postgres` binaries (bundled per platform) to run a private cluster
 * under the app's userData directory, listening on loopback only. The cluster is created
 * once and reused on later launches; the shell starts and stops it with the app.
 */

import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

import { findFreePort } from '../main/launchPlan.js'
import { connectClient, quoteIdentifier } from './db.js'

export const LOCAL_DATABASE = 'practice_manager'
export const LOCAL_USER = 'practice_manager'
export const DEFAULT_LOCAL_PORT = 5432

export function localDataDir(configDir) {
  return path.join(configDir, 'postgres')
}

export function isLocalPostgresInitialised(dataDir) {
  return fs.existsSync(path.join(dataDir, 'PG_VERSION'))
}

export function generateLocalPassword() {
  return crypto.randomBytes(24).toString('base64url')
}

export function buildLocalConnectionString({ port, password, database = LOCAL_DATABASE, user = LOCAL_USER }) {
  return `postgresql://${encodeURIComponent(user)}:${encodeURIComponent(password)}@127.0.0.1:${port}/${encodeURIComponent(database)}`
}

export async function createLocalSettings({ configDir, findPort = findFreePort, startPort = DEFAULT_LOCAL_PORT, attempts = 100 } = {}) {
  const port = await findPort(startPort, { attempts })
  return {
    dataDir: localDataDir(configDir),
    port,
    user: LOCAL_USER,
    database: LOCAL_DATABASE,
    password: generateLocalPassword(),
  }
}

export function localPostgresOptions({ settings, onLog, onError }) {
  return {
    databaseDir: settings.dataDir,
    user: settings.user || LOCAL_USER,
    password: settings.password,
    port: settings.port,
    persistent: true,
    onLog: onLog || (() => {}),
    onError: onError || (() => {}),
    // Never expose the cluster beyond loopback.
    postgresFlags: ['-c', 'listen_addresses=127.0.0.1'],
  }
}

async function createEmbeddedInstance(options) {
  const [{ default: EmbeddedPostgres }, { default: AsyncExitHook }] = await Promise.all([
    import('embedded-postgres'),
    import('async-exit-hook'),
  ])

  // The shell stops the cluster itself in `before-quit`. embedded-postgres's exit hook
  // expects a callback that Node's `exit` event never passes, which breaks Electron's
  // shutdown with an unhandled rejection, so unregister it once the module is loaded.
  for (const event of ['exit', 'beforeExit', 'SIGHUP', 'SIGINT', 'SIGTERM', 'SIGBREAK', 'message']) {
    AsyncExitHook.unhookEvent?.(event)
  }

  return new EmbeddedPostgres(options)
}

async function ensureDatabase({ settings, connect }) {
  const database = settings.database || LOCAL_DATABASE
  const adminUrl = buildLocalConnectionString({
    port: settings.port,
    password: settings.password,
    database: 'postgres',
    user: settings.user || LOCAL_USER,
  })

  const client = await connect(adminUrl)
  try {
    const existing = await client.query('SELECT 1 FROM pg_database WHERE datname = $1', [database])
    if ((existing?.rowCount ?? existing?.rows?.length ?? 0) === 0) {
      await client.query(`CREATE DATABASE ${quoteIdentifier(database)}`)
    }
  } finally {
    await client.end?.().catch?.(() => {})
  }
}

/**
 * Start (and first-time initialise) the managed cluster.
 *
 * @returns {Promise<{ instance: any, connectionString: string }>}
 */
export async function startLocalPostgres({
  settings,
  onLog,
  onProgress = () => {},
  createInstance = createEmbeddedInstance,
  connect = connectClient,
} = {}) {
  if (!settings?.dataDir || !settings?.port || !settings?.password) {
    throw new Error('Local database settings are incomplete')
  }

  const options = localPostgresOptions({ settings, onLog })
  const instance = await createInstance(options)
  let started = false

  try {
    if (!isLocalPostgresInitialised(settings.dataDir)) {
      onProgress('Initialising local database…')
      await instance.initialise()
    }

    onProgress('Starting local PostgreSQL…')
    await instance.start()
    started = true

    onProgress('Preparing database…')
    await ensureDatabase({ settings, connect })
  } catch (error) {
    await stopLocalPostgres(instance)
    throw error
  }

  return {
    instance,
    started,
    connectionString: buildLocalConnectionString({
      port: settings.port,
      password: settings.password,
      database: settings.database || LOCAL_DATABASE,
      user: settings.user || LOCAL_USER,
    }),
  }
}

export async function stopLocalPostgres(instance) {
  if (!instance) return
  try {
    await instance.stop()
  } catch {
    // The cluster may already be stopped or the process may have exited.
  }
}
