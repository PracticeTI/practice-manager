/**
 * Admin session tokens and revocation.
 *
 * Tokens are stateless JWTs, so revocation uses a per-user session generation
 * (`users.session_version`) carried in the `sv` claim. A password reset or
 * password change increments the generation, invalidating every outstanding
 * token for that account. Tokens minted before `sv` existed are treated as
 * generation 1 so deploying this does not force-expire existing sessions.
 */

import { SignJWT } from 'jose'
import { detectDatabaseType, getDatabaseConnection } from './database.js'

const JWT_SECRET = new TextEncoder().encode(
    process.env.JWT_SECRET || 'your-secret-key-change-in-production'
)

export function readTokenSessionVersion(payload) {
    const value = payload?.sv
    if (value === undefined || value === null) return 1
    const version = Number(value)
    return Number.isInteger(version) && version > 0 ? version : 1
}

export async function issueAdminToken(claims) {
    return new SignJWT(claims)
        .setProtectedHeader({ alg: 'HS256' })
        .setIssuedAt()
        .setExpirationTime('24h')
        .sign(JWT_SECRET)
}

export async function getAdminSessionVersionByUsername(username) {
    const normalized = String(username || '').trim()
    if (!normalized || detectDatabaseType() !== 'postgresql') return 1

    const connection = await getDatabaseConnection()
    try {
        const result = await connection.query(
            'SELECT session_version FROM users WHERE lower(username) = lower($1) LIMIT 1',
            [normalized]
        )
        const value = Number(result.rows?.[0]?.session_version)
        return Number.isInteger(value) && value > 0 ? value : 1
    } catch (error) {
        console.warn('[admin-sessions] failed to read session version:', error?.message || error)
        return 1
    } finally {
        try {
            await connection.end()
        } catch {
            // Ignore close errors
        }
    }
}

/**
 * True when the token's session generation still matches the account's. A user
 * without an identity row (env superadmin, legacy record, bypass) has no
 * revocation state and stays valid.
 */
export async function isAdminSessionVersionValid(payload) {
    const username = typeof payload?.username === 'string' ? payload.username.trim() : ''
    if (!username || detectDatabaseType() !== 'postgresql') return true

    const connection = await getDatabaseConnection()
    try {
        const result = await connection.query(
            'SELECT session_version FROM users WHERE lower(username) = lower($1) LIMIT 1',
            [username]
        )
        if (!result.rows?.length) return true
        const current = Number(result.rows[0].session_version)
        const expected = Number.isInteger(current) && current > 0 ? current : 1
        return readTokenSessionVersion(payload) === expected
    } catch (error) {
        console.warn('[admin-sessions] failed to validate session version:', error?.message || error)
        return true
    } finally {
        try {
            await connection.end()
        } catch {
            // Ignore close errors
        }
    }
}
