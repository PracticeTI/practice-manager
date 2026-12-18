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

/** Stable subject for a decoded token, preferring the `users.id` `sub` claim. */
export function resolveAdminSubject(user) {
    const sub = typeof user?.sub === 'string' ? user.sub.trim() : ''
    if (sub) return sub
    const username = typeof user?.username === 'string' ? user.username.trim() : ''
    return username || null
}

export async function getAdminIdentityByUsername(username) {
    const normalized = String(username || '').trim()
    if (!normalized || detectDatabaseType() !== 'postgresql') {
        return { sub: null, sessionVersion: 1 }
    }

    const connection = await getDatabaseConnection()
    try {
        const result = await connection.query(
            'SELECT id, session_version FROM users WHERE lower(username) = lower($1) LIMIT 1',
            [normalized]
        )
        const row = result.rows?.[0]
        const version = Number(row?.session_version)
        return {
            sub: row?.id ? String(row.id) : null,
            sessionVersion: Number.isInteger(version) && version > 0 ? version : 1,
        }
    } catch (error) {
        console.warn('[admin-sessions] failed to read admin identity:', error?.message || error)
        return { sub: null, sessionVersion: 1 }
    } finally {
        try {
            await connection.end()
        } catch {
            // Ignore close errors
        }
    }
}

export async function getAdminIdentityBySub(sub) {
    const value = typeof sub === 'string' ? sub.trim() : ''
    if (!value || detectDatabaseType() !== 'postgresql') return null

    const connection = await getDatabaseConnection()
    try {
        const result = await connection.query(
            `SELECT id, username, session_version
             FROM users
             WHERE id::text = $1
             LIMIT 1`,
            [value]
        )
        const row = result.rows?.[0]
        if (!row) return null
        const version = Number(row.session_version)
        return {
            sub: String(row.id),
            username: row.username || null,
            sessionVersion: Number.isInteger(version) && version > 0 ? version : 1,
        }
    } catch (error) {
        console.warn('[admin-sessions] failed to read admin identity by sub:', error?.message || error)
        return null
    } finally {
        try {
            await connection.end()
        } catch {
            // Ignore close errors
        }
    }
}

export async function getAdminSessionVersionByUsername(username) {
    const identity = await getAdminIdentityByUsername(username)
    return identity.sessionVersion
}

/**
 * Resolve the internal username a token acts as. Tokens carry both `sub` and
 * `username`; a sub-only token falls back to the identity row.
 */
export async function resolveAdminUsernameForToken(user) {
    const username = typeof user?.username === 'string' ? user.username.trim() : ''
    if (username) return username
    const sub = typeof user?.sub === 'string' ? user.sub.trim() : ''
    if (!sub) return ''
    const identity = await getAdminIdentityBySub(sub)
    return identity?.username || ''
}

/**
 * True when the token's session generation still matches the account's. A user
 * without an identity row (env superadmin, legacy record, bypass) has no
 * revocation state and stays valid.
 */
export async function isAdminSessionVersionValid(payload) {
    const sub = typeof payload?.sub === 'string' ? payload.sub.trim() : ''
    const username = typeof payload?.username === 'string' ? payload.username.trim() : ''
    if ((!sub && !username) || detectDatabaseType() !== 'postgresql') return true

    const connection = await getDatabaseConnection()
    try {
        const result = sub
            ? await connection.query(
                'SELECT session_version FROM users WHERE id::text = $1 LIMIT 1',
                [sub]
            )
            : await connection.query(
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
