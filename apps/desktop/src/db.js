/**
 * Connect a `pg` client using the same TLS rules the rest of the project uses.
 */

import { buildClientOptions } from './preflight.js'

export async function connectClient(connectionString) {
  const { default: pg } = await import('pg')
  const client = new pg.Client(buildClientOptions(connectionString))
  await client.connect()
  return client
}

export function quoteIdentifier(name) {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) {
    throw new Error(`"${name}" is not a safe PostgreSQL identifier`)
  }
  return `"${name}"`
}
