/**
 * First-run setup: make a database usable.
 *
 * Two steps, in the order the operator experiences them: create the database if it is
 * missing, then apply the schema migrations. The desktop setup wizard runs the same
 * schema runner from `schema.js`, and this module remains the CLI path.
 */

import { quoteIdentifier } from './db.js'
import { buildClientOptions, describeConnectionString } from './preflight.js'
import { applySchema } from './schema.js'

/** Point a connection string at another database on the same server. */
export function withDatabaseName(connectionString, databaseName) {
  const url = new URL(connectionString)
  url.pathname = `/${databaseName}`
  return url.toString()
}

async function connect(connectionString) {
  const { default: pg } = await import('pg')
  const client = new pg.Client(buildClientOptions(connectionString))
  await client.connect()
  return client
}

async function defaultRunBootstrap(connectionString, log) {
  log('applying schema…')
  const result = await applySchema({ connectionString, log })
  const applied = result?.applied?.length || 0
  const adopted = result?.adopted?.length || 0
  log(`schema up to date (${applied} applied, ${adopted} adopted)`)
}

/**
 * Create the database when missing and apply the schema.
 *
 * @param {{
 *   connectionString?: string,
 *   log?: (message: string) => void,
 *   runBootstrap?: (connectionString: string, log: (message: string) => void) => Promise<void>,
 *   connect?: (connectionString: string) => Promise<{ query: Function, end: Function }>,
 * }} [options]
 * @returns {Promise<{ database: string, createdDatabase: boolean, bootstrapped: boolean }>}
 */
export async function provisionDatabase(options = {}) {
  const log = typeof options.log === 'function' ? options.log : () => {}
  const runBootstrap = options.runBootstrap || defaultRunBootstrap
  const openConnection = options.connect || connect
  const connectionString = String(options.connectionString || process.env.DATABASE_URL || process.env.POSTGRES_URL || '').trim()

  const described = describeConnectionString(connectionString)
  if (!described.ok) {
    throw new Error(`${described.detail}. ${described.fix || ''}`.trim())
  }

  const { database } = described
  log(`target database: ${database}`)

  let createdDatabase = false
  let admin = null
  try {
    admin = await openConnection(withDatabaseName(connectionString, 'postgres'))
    const existing = await admin.query('SELECT 1 FROM pg_database WHERE datname = $1', [database])

    if (existing.rowCount === 0) {
      log(`creating database ${database}`)
      await admin.query(`CREATE DATABASE ${quoteIdentifier(database)}`)
      createdDatabase = true
    } else {
      log(`database ${database} already exists`)
    }
  } finally {
    await admin?.end?.().catch?.(() => {})
  }

  await runBootstrap(connectionString, log)
  log('schema applied')

  return { database, createdDatabase, bootstrapped: true }
}
