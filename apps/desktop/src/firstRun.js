/**
 * First-run wizard operations shared by the Electron IPC handlers and tests.
 *
 * The wizard's default path is a managed local database; the Advanced flow connects to an
 * operator-managed PostgreSQL server or a Supabase project (Sydney region recommended).
 * All paths end with a validated connection string and a saved settings file.
 */

import crypto from 'node:crypto'

import { connectClient, quoteIdentifier } from './db.js'
import { describeConnectionString } from './preflight.js'
import { applySchema } from './schema.js'
import { withDatabaseName } from './setup.js'

export const DEFAULT_ADMIN_USERNAME = 'admin'

export function generateJwtSecret() {
  return crypto.randomBytes(48).toString('base64url')
}

/** Random superadmin password for the desktop install; the shell signs itself in. */
export function generateAdminCredentials() {
  return {
    username: DEFAULT_ADMIN_USERNAME,
    password: crypto.randomBytes(24).toString('base64url'),
  }
}

export function buildConfig({
  database,
  admin = generateAdminCredentials(),
  jwtSecret = generateJwtSecret(),
  now = new Date(),
} = {}) {
  if (!database?.connectionString) throw new Error('A database connection string is required')
  return {
    version: 1,
    createdAt: now.toISOString(),
    database,
    admin,
    jwtSecret,
  }
}

function connectionError(error, described) {
  const code = error?.code
  if (code === 'ECONNREFUSED' || code === 'ENOTFOUND' || code === 'ETIMEDOUT') {
    return `could not reach PostgreSQL at ${described.url.host}: ${error.message || code}`
  }
  if (code === '28P01' || code === '28000') {
    return `PostgreSQL rejected those credentials. Check the username and password in the connection string.`
  }
  if (code === '3D000') {
    return `database "${described.database}" does not exist on that server`
  }
  return `could not connect to PostgreSQL at ${described.url.host}: ${error?.message || 'connection failed'}`
}

/**
 * Test a connection string without changing anything.
 *
 * @returns {Promise<{ ok: boolean, detail?: string, database?: string, missingDatabase?: boolean, error?: string }>}
 */
export async function testDatabaseConnection({ connectionString, connect = connectClient } = {}) {
  const described = describeConnectionString(String(connectionString || '').trim())
  if (!described.ok) {
    return { ok: false, error: `${described.detail}. ${described.fix || ''}`.trim() }
  }

  let client = null
  try {
    client = await connect(String(connectionString).trim())
    await client.query?.('SELECT 1')
    return { ok: true, detail: described.detail, database: described.database }
  } catch (error) {
    if (error?.code === '3D000') {
      return {
        ok: false,
        missingDatabase: true,
        database: described.database,
        error: `Database "${described.database}" does not exist on that server yet.`,
      }
    }
    return { ok: false, error: connectionError(error, described) }
  } finally {
    await client?.end?.().catch?.(() => {})
  }
}

async function createDatabaseOnServer({ connectionString, database, connect }) {
  const admin = await connect(withDatabaseName(connectionString, 'postgres'))
  try {
    await admin.query(`CREATE DATABASE ${quoteIdentifier(database)}`)
  } finally {
    await admin.end?.().catch?.(() => {})
  }
}

/**
 * Verify an external/Supabase database exists (creating it for the "existing server"
 * option when asked) so the schema runner can connect to it.
 */
export async function prepareExternalDatabase({
  connectionString,
  mode = 'external',
  createDatabase = false,
  connect = connectClient,
} = {}) {
  const normalized = String(connectionString || '').trim()
  const described = describeConnectionString(normalized)
  if (!described.ok) throw new Error(`${described.detail}. ${described.fix || ''}`.trim())

  let client = null
  try {
    client = await connect(normalized)
  } catch (error) {
    if (error?.code !== '3D000') throw new Error(connectionError(error, described))

    if (mode !== 'external' || !createDatabase) {
      throw new Error(
        `database "${described.database}" does not exist on ${described.url.host}. ` +
        (mode === 'external' ? 'Tick "Create the database if it does not exist" or create it yourself.' : 'Create it in your Supabase project first.')
      )
    }

    await createDatabaseOnServer({ connectionString: normalized, database: described.database, connect })
  } finally {
    await client?.end?.().catch?.(() => {})
  }

  return { connectionString: normalized, database: described.database }
}

export { applySchema }
