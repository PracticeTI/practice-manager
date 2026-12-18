/**
 * Admin login resolution and throttling.
 *
 * Email is the primary login identifier, resolved through the verified primary
 * `user_emails` row and then `user_credentials`. The legacy `admin_users`
 * username lookup stays as a fallback for one release while existing bookmarks
 * and the env-configured superadmin transition.
 */

import { detectDatabaseType, getDatabaseConnection } from './database.js'
import { consumeRateLimit } from './rateLimits.js'
import { findAdminUserByUsername } from './adminUsers.js'

export const LOGIN_RATE_LIMITS = {
    ip: { limit: 20, windowSeconds: 15 * 60 },
    account: { limit: 10, windowSeconds: 15 * 60 },
}

export function normalizeLoginIdentifier(value) {
    return typeof value === 'string' ? value.trim().toLowerCase() : ''
}

export function buildLoginRateLimitBuckets({ identifier, ip }) {
    const account = normalizeLoginIdentifier(identifier) || 'unknown'
    const address = String(ip || '').trim() || 'unknown'
    return {
        ip: { bucketKey: `login:ip:${address}`, ...LOGIN_RATE_LIMITS.ip },
        account: { bucketKey: `login:account:${account}`, ...LOGIN_RATE_LIMITS.account },
    }
}

/**
 * Resolve a database-managed admin by verified primary email, returning the
 * credential hash and the claims needed to mint a session token.
 */
export async function findAdminLoginByEmail(identifier) {
    const normalized = normalizeLoginIdentifier(identifier)
    if (!normalized || !normalized.includes('@')) return null
    if (detectDatabaseType() !== 'postgresql') return null

    const connection = await getDatabaseConnection()
    try {
        const result = await connection.query(
            `SELECT u.id AS user_id,
                    u.username,
                    COALESCE(a.role, u.role) AS role,
                    COALESCE(a.domain, u.domain) AS domain,
                    c.password_hash,
                    lower(e.address) AS email
             FROM users u
             JOIN user_emails e ON e.user_id = u.id
             JOIN user_credentials c ON c.user_id = u.id
             LEFT JOIN LATERAL (
                 SELECT au.role, au.domain
                 FROM admin_users au
                 WHERE au.id = u.legacy_admin_user_id
                    OR lower(au.username) = lower(u.username)
                 ORDER BY (au.id = u.legacy_admin_user_id) DESC
                 LIMIT 1
             ) a ON TRUE
             WHERE lower(e.address) = $1
               AND e.verified_at IS NOT NULL
               AND e.is_primary = TRUE
               AND e.removed_at IS NULL
             LIMIT 1`,
            [normalized]
        )
        const row = result.rows?.[0]
        if (!row) return null
        return {
            user_id: row.user_id,
            username: row.username,
            role: row.role,
            domain: row.domain || null,
            password_hash: row.password_hash,
            email: row.email,
        }
    } finally {
        try {
            await connection.end()
        } catch {
            // Ignore close errors
        }
    }
}

export async function resolveAdminLoginCandidate(identifier) {
    const byEmail = await findAdminLoginByEmail(identifier).catch(() => null)
    if (byEmail) return { ...byEmail, authMethod: 'email' }

    const byUsername = await findAdminUserByUsername(identifier).catch(() => null)
    if (byUsername) return { ...byUsername, authMethod: 'username' }
    return null
}

export async function checkLoginRateLimits({ identifier, ip }) {
    if (detectDatabaseType() !== 'postgresql') return { allowed: true }

    const buckets = buildLoginRateLimitBuckets({ identifier, ip })
    const connection = await getDatabaseConnection()
    try {
        const ipLimit = await consumeRateLimit(connection, buckets.ip)
        const accountLimit = await consumeRateLimit(connection, buckets.account)
        return {
            allowed: ipLimit.allowed && accountLimit.allowed,
            retryAfterSeconds: Math.max(LOGIN_RATE_LIMITS.ip.windowSeconds, LOGIN_RATE_LIMITS.account.windowSeconds),
        }
    } catch (error) {
        console.warn('[admin-login] rate limiting unavailable:', error?.message || error)
        return { allowed: true }
    } finally {
        try {
            await connection.end()
        } catch {
            // Ignore close errors
        }
    }
}
