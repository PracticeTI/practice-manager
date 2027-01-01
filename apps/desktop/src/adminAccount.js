/**
 * Desktop administrator account in the shared identity model.
 *
 * Solo uses the same authentication tables as a hosted deployment: the first-run
 * wizard creates a real superadmin identity (`admin_users` profile row + `users` +
 * `user_emails` + `user_credentials`) and the shell signs in with the generated
 * email and password. Passwords live only in `user_credentials`.
 */

import crypto from 'node:crypto'
import { promisify } from 'node:util'

import { connectClient } from './db.js'

const scryptAsync = promisify(crypto.scrypt)

/** Matches `hashPassword` in apps/core/src/lib/adminUsers.js. */
export async function hashAdminPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex')
  const derivedKey = await scryptAsync(password, salt, 64)
  return `${salt}:${derivedKey.toString('hex')}`
}

function describeEmailConflict(email) {
  return `The administrator email ${email} is already used by another account.`
}

/**
 * Ensure the desktop settings' administrator exists as a real superadmin identity.
 *
 * Idempotent: if the address already belongs to a superadmin, returns that account.
 *
 * @param {{
 *   connectionString?: string,
 *   admin?: { username?: string, email?: string, password?: string },
 *   connect?: (connectionString: string) => Promise<{ query: Function, end?: Function }>,
 * }} options
 */
export async function ensureDesktopSuperadmin({ connectionString, admin, connect = connectClient } = {}) {
  const normalizedConnection = String(connectionString || '').trim()
  if (!normalizedConnection) throw new Error('A database connection string is required')

  const email = String(admin?.email || '').trim().toLowerCase()
  const username = String(admin?.username || '').trim()
  const password = admin?.password
  if (!email || !username || typeof password !== 'string' || !password) {
    throw new Error('Desktop administrator credentials are incomplete')
  }

  const client = await connect(normalizedConnection)
  try {
    await client.query('BEGIN')
    try {
      const existing = await client.query(
        `SELECT u.id, u.username, u.role, u.legacy_admin_user_id, lower(e.address) AS email
         FROM users u
         JOIN user_emails e ON e.user_id = u.id
         WHERE lower(e.address) = $1
           AND e.verified_at IS NOT NULL
           AND e.is_primary = TRUE
           AND e.removed_at IS NULL
         ORDER BY u.created_at ASC, u.id ASC
         LIMIT 1`,
        [email]
      )
      if (existing.rows?.length) {
        const row = existing.rows[0]
        if (String(row.role || '').toLowerCase() === 'superadmin') {
          const passwordHash = await hashAdminPassword(password)
          await client.query(
            `INSERT INTO user_credentials (user_id, password_hash, updated_at)
             VALUES ($1, $2, NOW())
             ON CONFLICT (user_id) DO UPDATE
                SET password_hash = EXCLUDED.password_hash, updated_at = NOW()`,
            [row.id, passwordHash]
          )
          await client.query('COMMIT')
          return {
            created: false,
            adminId: row.legacy_admin_user_id,
            userId: row.id,
            username: row.username,
            email,
          }
        }
        throw new Error(describeEmailConflict(email))
      }

      const emailConflict = await client.query(
        `SELECT 1 FROM user_emails
         WHERE lower(address) = $1 AND verified_at IS NOT NULL
         LIMIT 1`,
        [email]
      )
      if (emailConflict.rows?.length) {
        await client.query('ROLLBACK')
        throw new Error(describeEmailConflict(email))
      }

      const handleUsed = await client.query(
        `SELECT 1 FROM admin_users WHERE lower(username) = lower($1)
         UNION ALL
         SELECT 1 FROM users WHERE lower(username) = lower($1)
         LIMIT 1`,
        [username]
      )
      if (handleUsed.rows?.length) {
        await client.query('ROLLBACK')
        throw new Error(`The administrator handle ${username} is already in use.`)
      }

      const passwordHash = await hashAdminPassword(password)
      const insertedAdmin = await client.query(
        `INSERT INTO admin_users (username, role, domain, email, timezone)
         VALUES ($1, 'superadmin', NULL, $2, NULL)
         RETURNING id, username, role, domain, email, timezone, created_at`,
        [username, email]
      )
      const adminRow = insertedAdmin.rows[0]

      const insertedUser = await client.query(
        `INSERT INTO users
            (display_name, username, role, domain, timezone, legacy_admin_user_id, created_at, updated_at)
         VALUES ($1, $2, 'superadmin', NULL, NULL, $3, NOW(), NOW())
         RETURNING id`,
        [username, username, adminRow.id]
      )
      const userId = insertedUser.rows[0].id

      await client.query(
        `INSERT INTO user_credentials (user_id, password_hash, updated_at)
         VALUES ($1, $2, NOW())`,
        [userId, passwordHash]
      )
      await client.query(
        `INSERT INTO user_emails (user_id, address, is_primary, verified_at)
         VALUES ($1, $2, TRUE, NOW())`,
        [userId, email]
      )

      await client.query('COMMIT')
      return {
        created: true,
        adminId: adminRow.id,
        userId,
        username,
        email,
      }
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {})
      throw error
    }
  } finally {
    await client.end?.().catch?.(() => {})
  }
}
