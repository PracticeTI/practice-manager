/**
 * Resolve the PostgreSQL connection used by operator-initiated migrations.
 *
 * A deployment may keep its normal runtime connection on a constrained role that
 * cannot run DDL. The superadmin Dev Tools migration action can use a separate
 * server-only owner credential when one is configured; otherwise it falls back
 * to the deployment's existing database connection.
 *
 * The database-environment guard runs before any connection is returned so a
 * preview deployment cannot migrate a production database.
 */

import { assertDatabaseEnvironment } from './databaseEnvironmentGuard.js'

export const MIGRATION_CONNECTION_ENV_VARS = [
    'DATABASE_MIGRATION_URL',
    'SUPABASE_OWNER_URL',
    'POSTGRES_URL',
    'DATABASE_URL',
]

function isPostgresConnectionString(value) {
    try {
        const protocol = new URL(value).protocol.toLowerCase()
        return protocol === 'postgres:' || protocol === 'postgresql:'
    } catch {
        return false
    }
}

/**
 * @param {Record<string, string|undefined>} [env]
 * @returns {{ connectionString: string, source: string } | null}
 */
export function configuredMigrationConnection(env = process.env) {
    assertDatabaseEnvironment(env)

    for (const name of MIGRATION_CONNECTION_ENV_VARS) {
        const value = String(env[name] || '').trim()
        if (value && isPostgresConnectionString(value)) {
            return { connectionString: value, source: name }
        }
    }

    return null
}

/**
 * @param {Record<string, string|undefined>} [env]
 * @returns {string}
 */
export function resolveMigrationConnectionString(env = process.env) {
    const configured = configuredMigrationConnection(env)
    if (!configured) {
        throw new Error(
            'No PostgreSQL connection is configured for migrations. Set DATABASE_MIGRATION_URL, SUPABASE_OWNER_URL, POSTGRES_URL, or DATABASE_URL.'
        )
    }
    return configured.connectionString
}

/** User/host/database label for the confirmation warning; never includes the password. */
export function describeDatabaseTarget(connectionString) {
    try {
        const url = new URL(connectionString)
        const username = url.username ? `${decodeURIComponent(url.username)}@` : ''
        const database = url.pathname.replace(/^\/+/, '')
        return `${username}${url.host}${database ? `/${database}` : ''}`
    } catch {
        return null
    }
}

export function formatMigrationError(error) {
    const message = String(error?.message || 'Failed to apply database migrations')
    if (error?.code === '42501' || /permission denied|must be owner|insufficient privilege/i.test(message)) {
        return `${message}. The migration connection needs schema-owner privileges; configure DATABASE_MIGRATION_URL (or SUPABASE_OWNER_URL) with an owner credential for this deployment.`
    }
    return message
}
