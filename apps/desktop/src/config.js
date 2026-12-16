/**
 * Persistent desktop settings.
 *
 * Everything the first-run wizard collects lands in one JSON file under the app's
 * userData directory (or `PM_CONFIG_DIR` when set), written with owner-only permissions.
 * Callers may pass `encrypt`/`decrypt` hooks for OS-encrypted storage; the desktop shell
 * leaves them unset because Electron's safeStorage can block startup when the keychain
 * is locked or unavailable.
 */

import fs from 'node:fs'
import path from 'node:path'

export const CONFIG_FILE = 'settings.json'
export const LOCAL_SETTINGS_FILE = 'local-postgres.json'

function filePath(configDir, name) {
  return path.join(configDir, name)
}

/**
 * Read a stored JSON value. Files written with encryption are `{ encrypted: true, data }`;
 * unencrypted files are `{ encrypted: false, value }`.
 */
export async function readStoredJson(file, decrypt) {
  let raw
  try {
    raw = fs.readFileSync(file, 'utf8')
  } catch (error) {
    if (error?.code === 'ENOENT') return null
    throw error
  }

  const parsed = JSON.parse(raw)
  if (!parsed || typeof parsed !== 'object') return null

  if (parsed.encrypted === true) {
    if (typeof decrypt !== 'function') {
      throw new Error('Settings are encrypted but no decryptor is available on this machine')
    }
    return JSON.parse(await decrypt(Buffer.from(String(parsed.data), 'base64')))
  }

  if (parsed.encrypted === false) return parsed.value ?? null
  return parsed
}

export async function writeStoredJson(file, value, encrypt) {
  const json = JSON.stringify(value, null, 2)
  let payload

  if (typeof encrypt === 'function') {
    const encrypted = await encrypt(json)
    payload = JSON.stringify({ encrypted: true, data: Buffer.from(encrypted).toString('base64') })
  } else {
    payload = JSON.stringify({ encrypted: false, value }, null, 2)
  }

  fs.mkdirSync(path.dirname(file), { recursive: true })
  const temporary = `${file}.${process.pid}.tmp`
  fs.writeFileSync(temporary, payload, { mode: 0o600 })
  fs.renameSync(temporary, file)
  return file
}

export async function readConfig({ configDir, decrypt } = {}) {
  if (!configDir) throw new Error('configDir is required')
  return readStoredJson(filePath(configDir, CONFIG_FILE), decrypt)
}

export async function writeConfig({ configDir, config, encrypt } = {}) {
  if (!configDir) throw new Error('configDir is required')
  return writeStoredJson(filePath(configDir, CONFIG_FILE), config, encrypt)
}

export async function readLocalSettings({ configDir, decrypt } = {}) {
  if (!configDir) throw new Error('configDir is required')
  return readStoredJson(filePath(configDir, LOCAL_SETTINGS_FILE), decrypt)
}

export async function writeLocalSettings({ configDir, settings, encrypt } = {}) {
  if (!configDir) throw new Error('configDir is required')
  return writeStoredJson(filePath(configDir, LOCAL_SETTINGS_FILE), settings, encrypt)
}

/**
 * Environment overrides the desktop shell hands to the spawned core server.
 */
export function configToEnv(config) {
  const connectionString = String(config?.database?.connectionString || '').trim()
  if (!connectionString) throw new Error('Desktop settings do not include a database connection string')

  const env = { DATABASE_URL: connectionString }
  if (config.jwtSecret) env.JWT_SECRET = config.jwtSecret
  if (config.admin?.username) env.ADMIN_USERNAME = config.admin.username
  if (config.admin?.password) env.ADMIN_PASSWORD = config.admin.password
  return env
}
