#!/usr/bin/env node

// Copies every row in `admin_users` into the identity model:
//
//   users            - one row per admin, keyed back to the old row via
//                      `legacy_admin_user_id`, carrying username/role/domain/timezone
//   user_emails      - one primary, verified address; duplicate addresses keep one
//                      verified primary and leave the others unverified
//   user_credentials - the existing scrypt `salt:hash` unchanged when the legacy
//                      `admin_users.password_hash` column has not been dropped yet
//
// Dry run by default: the writes run inside a transaction and are rolled back.
// Pass `--apply` to commit. Re-running is idempotent.
//
//   node scripts/backfill-admin-users-identity.mjs
//   node scripts/backfill-admin-users-identity.mjs --apply
//
// A duplicate address needs a decision when the lowest admin_users.id is not the
// account that should own the verified address:
//
//   node scripts/backfill-admin-users-identity.mjs --apply --verify-admin 12

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { Client as PgClient } from 'pg'
import { analyzeAdminBackfill, buildBackfillReport } from '../src/lib/adminIdentityBackfill.js'
import {
    IDENTITY_COLUMN_STATEMENTS,
    IDENTITY_INDEX_STATEMENTS,
    IDENTITY_RLS_STATEMENTS,
    IDENTITY_TABLE_STATEMENTS,
} from '../src/lib/identitySchema.js'
import { buildPgClientConfig } from '../src/lib/pgClientConfig.js'

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)
const workspaceRoot = path.resolve(__dirname, '..')
const APPLY = process.argv.includes('--apply')

function loadEnvFile(filePath) {
    if (!fs.existsSync(filePath)) return
    const raw = fs.readFileSync(filePath, 'utf8')

    for (const line of raw.split(/\r?\n/)) {
        const trimmed = line.trim()
        if (!trimmed || trimmed.startsWith('#')) continue
        const eqIndex = trimmed.indexOf('=')
        if (eqIndex <= 0) continue

        const key = trimmed.slice(0, eqIndex).trim()
        let value = trimmed.slice(eqIndex + 1).trim()
        if (!key) continue

        if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
            value = value.slice(1, -1)
        }

        if (!(key in process.env)) process.env[key] = value
    }
}

function parseVerifiedAdminIds(argv) {
    const ids = []
    for (let index = 0; index < argv.length; index += 1) {
        const arg = argv[index]
        if (arg === '--verify-admin') {
            const value = argv[index + 1]
            if (value === undefined) throw new Error('--verify-admin requires an admin_users.id')
            ids.push(value)
            index += 1
        } else if (arg.startsWith('--verify-admin=')) {
            ids.push(arg.slice('--verify-admin='.length))
        }
    }
    return ids
}

async function readAdminUsers(client) {
    const present = await client.query(`SELECT to_regclass('public.admin_users') IS NOT NULL AS present`)
    if (present.rows[0]?.present !== true) {
        throw new Error('admin_users table does not exist. Start the application once or run npm run db:prepare first.')
    }

    const columns = await client.query(
        `SELECT column_name
         FROM information_schema.columns
         WHERE table_schema = 'public' AND table_name = 'admin_users'`
    )
    const names = new Set(columns.rows.map((row) => row.column_name))
    const passwordHashColumn = names.has('password_hash') ? 'password_hash' : 'NULL::text AS password_hash'
    const emailColumn = names.has('email') ? 'email' : 'NULL::text AS email'
    const timezoneColumn = names.has('timezone') ? 'timezone' : 'NULL::text AS timezone'

    const result = await client.query(
        `SELECT id, username, ${passwordHashColumn}, role, domain, ${emailColumn}, ${timezoneColumn}, created_at
         FROM admin_users
         ORDER BY id ASC`
    )
    return result.rows
}

function emptyCounts() {
    return {
        usersCreated: 0,
        usersUpdated: 0,
        usersUnchanged: 0,
        credentialsCreated: 0,
        credentialsUpdated: 0,
        credentialsUnchanged: 0,
        emailsCreated: 0,
        emailsUpdated: 0,
        emailsUnchanged: 0,
        emailsMissing: 0,
    }
}

async function backfillEntry(client, entry, counts) {
    const existingUser = await client.query(
        'SELECT id FROM users WHERE legacy_admin_user_id = $1',
        [entry.legacyAdminId]
    )

    let userId
    if (existingUser.rows.length > 0) {
        userId = existingUser.rows[0].id
        const updated = await client.query(
            `UPDATE users
                SET display_name = $2,
                    username = $3,
                    role = $4,
                    domain = $5,
                    timezone = $6,
                    updated_at = NOW()
              WHERE id = $1
                AND (display_name IS DISTINCT FROM $2
                  OR username IS DISTINCT FROM $3
                  OR role IS DISTINCT FROM $4
                  OR domain IS DISTINCT FROM $5
                  OR timezone IS DISTINCT FROM $6)`,
            [userId, entry.displayName, entry.username, entry.role, entry.domain, entry.timezone]
        )
        if ((updated.rowCount ?? 0) > 0) counts.usersUpdated += 1
        else counts.usersUnchanged += 1
    } else {
        const inserted = await client.query(
            `INSERT INTO users
                (display_name, username, role, domain, timezone, legacy_admin_user_id, created_at, updated_at)
             VALUES ($1, $2, $3, $4, $5, $6, COALESCE($7::timestamptz, NOW()), NOW())
             RETURNING id`,
            [
                entry.displayName,
                entry.username,
                entry.role,
                entry.domain,
                entry.timezone,
                entry.legacyAdminId,
                entry.createdAt,
            ]
        )
        userId = inserted.rows[0].id
        counts.usersCreated += 1
    }

    if (entry.passwordHash) {
        const credential = await client.query(
            'SELECT password_hash FROM user_credentials WHERE user_id = $1',
            [userId]
        )
        if (credential.rows.length === 0) {
            await client.query(
                'INSERT INTO user_credentials (user_id, password_hash) VALUES ($1, $2)',
                [userId, entry.passwordHash]
            )
            counts.credentialsCreated += 1
        } else if (credential.rows[0].password_hash !== entry.passwordHash) {
            await client.query(
                'UPDATE user_credentials SET password_hash = $2, updated_at = NOW() WHERE user_id = $1',
                [userId, entry.passwordHash]
            )
            counts.credentialsUpdated += 1
        } else {
            counts.credentialsUnchanged += 1
        }
    }

    if (!entry.email) {
        counts.emailsMissing += 1
        return
    }

    const desired = entry.email
    const activeEmails = await client.query(
        `SELECT id, address, is_primary, verified_at
         FROM user_emails
         WHERE user_id = $1 AND removed_at IS NULL
         ORDER BY is_primary DESC, created_at ASC, id ASC`,
        [userId]
    )
    const rows = activeEmails.rows
    let target = rows.find((row) => String(row.address || '').trim().toLowerCase() === desired.address)
    if (!target && rows.length > 0) target = rows[0]

    if (target) {
        const same =
            String(target.address || '').trim().toLowerCase() === desired.address &&
            Boolean(target.is_primary) === desired.isPrimary &&
            Boolean(target.verified_at) === desired.verified
        if (same) {
            counts.emailsUnchanged += 1
        } else {
            await client.query(
                `UPDATE user_emails
                    SET address = $2,
                        is_primary = $3,
                        verified_at = CASE WHEN $4 THEN COALESCE(verified_at, NOW()) ELSE NULL END
                  WHERE id = $1`,
                [target.id, desired.address, desired.isPrimary, desired.verified]
            )
            counts.emailsUpdated += 1
        }
        return
    }

    await client.query(
        `INSERT INTO user_emails (user_id, address, is_primary, verified_at, created_at)
         VALUES ($1, $2, $3, CASE WHEN $4 THEN NOW() ELSE NULL END, COALESCE($5::timestamptz, NOW()))`,
        [userId, desired.address, desired.isPrimary, desired.verified, entry.createdAt]
    )
    counts.emailsCreated += 1
}

async function main() {
    loadEnvFile(path.join(workspaceRoot, '.env.local'))
    loadEnvFile(path.join(workspaceRoot, '.env'))

    const connectionString = String(process.env.POSTGRES_URL || process.env.DATABASE_URL || '').trim()
    if (!connectionString) {
        throw new Error('Missing POSTGRES_URL or DATABASE_URL in environment.')
    }

    const verifiedAdminIds = parseVerifiedAdminIds(process.argv.slice(2))
    const client = new PgClient(buildPgClientConfig(connectionString))
    await client.connect()

    try {
        const adminRows = await readAdminUsers(client)
        const analysis = analyzeAdminBackfill(adminRows, { verifiedAdminIds })
        const counts = emptyCounts()

        await client.query('BEGIN')
        try {
            for (const statement of [
                ...IDENTITY_TABLE_STATEMENTS,
                ...IDENTITY_COLUMN_STATEMENTS,
                ...IDENTITY_INDEX_STATEMENTS,
                ...IDENTITY_RLS_STATEMENTS,
            ]) {
                await client.query(statement)
            }

            for (const entry of analysis.entries) {
                await backfillEntry(client, entry, counts)
            }

            if (APPLY) await client.query('COMMIT')
            else await client.query('ROLLBACK')
        } catch (error) {
            await client.query('ROLLBACK').catch(() => { })
            throw error
        }

        console.log(buildBackfillReport(analysis, counts, { apply: APPLY }))
    } finally {
        await client.end()
    }
}

main().catch((error) => {
    console.error(error.message)
    process.exitCode = 1
})
