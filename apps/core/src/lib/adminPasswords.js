/**
 * Password reset and password change for admin accounts.
 *
 * Reset tokens live in `user_tokens` with purpose `password_reset`, hashed at
 * rest and valid for one hour. Reset and change both bump the account's
 * `session_version`, revoking every outstanding session; a profile change mints
 * a fresh token for the current session so it stays signed in.
 */

import { detectDatabaseType, getDatabaseConnection } from './database.js'
import { consumeRateLimit } from './rateLimits.js'
import { queueEmail } from './emailQueueClient.js'
import { hashPassword, verifyPassword } from './adminUsers.js'
import { ensureAdminIdentity } from './identityEmails.js'
import { generateEmailToken, hashEmailToken, isValidEmailAddress, normalizeEmailAddress } from './identityEmails.js'

export const PASSWORD_RESET_PURPOSE = 'password_reset'
export const INVITE_PURPOSE = 'invite'
export const PASSWORD_SETUP_PURPOSES = [PASSWORD_RESET_PURPOSE, INVITE_PURPOSE]
export const PASSWORD_RESET_TOKEN_TTL_MINUTES = 60
export const PASSWORD_MIN_LENGTH = 6

export const PASSWORD_RESET_RATE_LIMITS = {
    address: { limit: 5, windowSeconds: 60 * 60 },
    account: { limit: 5, windowSeconds: 60 * 60 },
}

function escapeHtml(value) {
    return String(value || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
}

function toIsoString(value) {
    if (!value) return null
    const date = value instanceof Date ? value : new Date(value)
    return Number.isFinite(date.getTime()) ? date.toISOString() : null
}

function resolveOrigin(origin = '') {
    const explicit = String(origin || '').trim().replace(/\/+$/, '')
    if (explicit) return explicit
    const configured = String(
        process.env.NEXT_PUBLIC_SITE_URL
        || process.env.NEXT_PUBLIC_BACKEND_URL
        || process.env.SCHEDULING_PUBLIC_URL
        || ''
    ).trim()
    if (configured) return configured.replace(/\/+$/, '')
    return 'http://localhost:3000'
}

async function withConnection(operation) {
    if (detectDatabaseType() !== 'postgresql') {
        throw new Error('Database not configured or unsupported type for admin passwords')
    }
    const connection = await getDatabaseConnection()
    try {
        return await operation(connection)
    } finally {
        try {
            await connection.end()
        } catch {
            // Ignore close errors
        }
    }
}

export function buildPasswordResetMessage({ toEmail, username, resetUrl, expiresAt }) {
    const expiry = toIsoString(expiresAt)
    const subject = 'Reset your admin password'
    const text = [
        `A password reset was requested for the admin account "${username}".`,
        '',
        `Reset your password: ${resetUrl}`,
        '',
        'The link is single-use and expires in 1 hour. If you did not request this, you can ignore this email.',
    ].join('\n')
    const html = [
        `<p>A password reset was requested for the admin account "${escapeHtml(username)}".</p>`,
        `<p><a href="${escapeHtml(resetUrl)}">Reset your password</a></p>`,
        '<p>The link is single-use and expires in 1 hour. If you did not request this, you can ignore this email.</p>',
    ].join('\n')

    return {
        toEmail,
        category: PASSWORD_RESET_PURPOSE,
        subject,
        text,
        html,
        payload: {
            domain: null,
            source: 'one:admin-password-reset',
            kind: 'reset',
            username,
            expiresAt: expiry,
        },
    }
}

async function findVerifiedAccountByEmail(connection, address) {
    const result = await connection.query(
        `SELECT u.id, u.username, lower(e.address) AS email
         FROM users u
         JOIN user_emails e ON e.user_id = u.id
         WHERE lower(e.address) = $1
           AND e.verified_at IS NOT NULL
           AND e.is_primary = TRUE
           AND e.removed_at IS NULL
         LIMIT 1`,
        [address]
    )
    return result.rows?.[0] || null
}

export async function requestPasswordReset({ email, origin = '', sendEmail = null } = {}) {
    const address = normalizeEmailAddress(email)
    const normalizedOrigin = resolveOrigin(origin)

    return withConnection(async (connection) => {
        const addressLimit = await consumeRateLimit(connection, {
            bucketKey: `password-reset:address:${address || 'unknown'}`,
            ...PASSWORD_RESET_RATE_LIMITS.address,
        })
        if (!addressLimit.allowed) {
            return {
                error: 'Too many password reset requests. Please try again later.',
                status: 429,
                retryAfterSeconds: PASSWORD_RESET_RATE_LIMITS.address.windowSeconds,
            }
        }

        if (!address || !isValidEmailAddress(address)) {
            return { ok: true, sent: false }
        }

        const account = await findVerifiedAccountByEmail(connection, address)
        if (!account) return { ok: true, sent: false }

        const accountLimit = await consumeRateLimit(connection, {
            bucketKey: `password-reset:account:${account.id}`,
            ...PASSWORD_RESET_RATE_LIMITS.account,
        })
        if (!accountLimit.allowed) {
            return {
                error: 'Too many password reset requests. Please try again later.',
                status: 429,
                retryAfterSeconds: PASSWORD_RESET_RATE_LIMITS.account.windowSeconds,
            }
        }

        const token = generateEmailToken()
        const tokenHash = hashEmailToken(token)
        let expiresAt

        await connection.query('BEGIN')
        try {
            await connection.query(
                `UPDATE user_tokens
                    SET consumed_at = NOW()
                  WHERE user_id = $1 AND purpose = $2 AND consumed_at IS NULL`,
                [account.id, PASSWORD_RESET_PURPOSE]
            )
            const inserted = await connection.query(
                `INSERT INTO user_tokens (user_id, purpose, token_hash, expires_at, meta)
                 VALUES ($1, $2, $3, NOW() + make_interval(mins => $4::int), $5)
                 RETURNING expires_at`,
                [
                    account.id,
                    PASSWORD_RESET_PURPOSE,
                    tokenHash,
                    PASSWORD_RESET_TOKEN_TTL_MINUTES,
                    JSON.stringify({ email: address, username: account.username }),
                ]
            )
            expiresAt = inserted.rows?.[0]?.expires_at
            await connection.query('COMMIT')
        } catch (error) {
            await connection.query('ROLLBACK').catch(() => { })
            throw error
        }

        const resetUrl = `${normalizedOrigin}/reset-password?token=${encodeURIComponent(token)}`
        const message = buildPasswordResetMessage({
            toEmail: account.email,
            username: account.username,
            resetUrl,
            expiresAt,
        })
        const dispatch = typeof sendEmail === 'function'
            ? sendEmail
            : (outbound) => queueEmail(connection, outbound)
        try {
            await dispatch(message)
        } catch (error) {
            console.warn('Failed to queue password reset email:', error?.message || error)
        }

        return {
            ok: true,
            sent: true,
            address: account.email,
            expiresAt: toIsoString(expiresAt),
        }
    })
}

export async function resetPasswordWithToken({ token, password, confirmPassword } = {}) {
    if (typeof password !== 'string' || password.length < PASSWORD_MIN_LENGTH) {
        return { error: `Password must be at least ${PASSWORD_MIN_LENGTH} characters`, status: 400 }
    }
    if (confirmPassword !== undefined && confirmPassword !== password) {
        return { error: 'Passwords do not match', status: 400 }
    }

    const tokenHash = hashEmailToken(token)
    if (!tokenHash) {
        return { error: 'This reset link is invalid or has expired.', status: 400 }
    }

    const newHash = await hashPassword(password)

    return withConnection(async (connection) => {
        await connection.query('BEGIN')
        try {
            const stored = await connection.query(
                `SELECT t.id, t.user_id, t.purpose, u.username, u.legacy_admin_user_id
                 FROM user_tokens t
                 JOIN users u ON u.id = t.user_id
                 WHERE t.purpose = ANY($2::text[])
                   AND t.token_hash = $1
                   AND t.consumed_at IS NULL
                   AND t.expires_at > NOW()
                 FOR UPDATE OF t`,
                [tokenHash, PASSWORD_SETUP_PURPOSES]
            )
            if (!stored.rows?.length) {
                await connection.query('ROLLBACK')
                return { error: 'This reset link is invalid or has expired.', status: 400 }
            }

            const entry = stored.rows[0]
            await connection.query('SELECT id FROM users WHERE id = $1 FOR UPDATE', [entry.user_id])
            await connection.query(
                `INSERT INTO user_credentials (user_id, password_hash, updated_at)
                 VALUES ($1, $2, NOW())
                 ON CONFLICT (user_id) DO UPDATE
                    SET password_hash = EXCLUDED.password_hash, updated_at = NOW()`,
                [entry.user_id, newHash]
            )
            if (entry.legacy_admin_user_id !== null && entry.legacy_admin_user_id !== undefined) {
                await connection.query(
                    'UPDATE admin_users SET password_hash = $2 WHERE id = $1',
                    [entry.legacy_admin_user_id, newHash]
                )
            } else {
                await connection.query(
                    'UPDATE admin_users SET password_hash = $2 WHERE lower(username) = lower($1)',
                    [entry.username, newHash]
                )
            }
            const versioned = await connection.query(
                `UPDATE users
                    SET session_version = COALESCE(session_version, 1) + 1,
                        updated_at = NOW()
                  WHERE id = $1
                  RETURNING session_version`,
                [entry.user_id]
            )
            await connection.query(
                `UPDATE user_tokens
                    SET consumed_at = NOW()
                  WHERE user_id = $1 AND purpose = ANY($2::text[]) AND consumed_at IS NULL`,
                [entry.user_id, PASSWORD_SETUP_PURPOSES]
            )

            await connection.query('COMMIT')
            return {
                success: true,
                username: entry.username,
                purpose: entry.purpose,
                sessionVersion: Number(versioned.rows?.[0]?.session_version || 1),
            }
        } catch (error) {
            await connection.query('ROLLBACK').catch(() => { })
            throw error
        }
    })
}

/**
 * Change the signed-in admin's own password. All outstanding sessions are
 * revoked by bumping `session_version`; the caller mints a fresh token with the
 * returned version so this session stays signed in.
 */
export async function changeAdminPassword({ admin, currentPassword, newPassword, confirmPassword } = {}) {
    if (!admin?.id || !admin?.username) {
        return { error: 'An admin account is required', status: 400 }
    }
    if (typeof currentPassword !== 'string' || !currentPassword) {
        return { error: 'Current password is required', status: 400 }
    }
    if (typeof newPassword !== 'string' || newPassword.length < PASSWORD_MIN_LENGTH) {
        return { error: `Password must be at least ${PASSWORD_MIN_LENGTH} characters`, status: 400 }
    }
    if (confirmPassword !== undefined && confirmPassword !== newPassword) {
        return { error: 'Passwords do not match', status: 400 }
    }

    const newHash = await hashPassword(newPassword)

    return withConnection(async (connection) => {
        await connection.query('BEGIN')
        try {
            const user = await ensureAdminIdentity(connection, admin)
            await connection.query('SELECT id FROM users WHERE id = $1 FOR UPDATE', [user.id])

            const credential = await connection.query(
                'SELECT password_hash FROM user_credentials WHERE user_id = $1',
                [user.id]
            )
            const storedHash = credential.rows?.[0]?.password_hash || admin.password_hash || ''
            if (!(await verifyPassword(currentPassword, storedHash))) {
                await connection.query('ROLLBACK')
                return { error: 'Current password is incorrect', status: 400 }
            }

            await connection.query(
                `INSERT INTO user_credentials (user_id, password_hash, updated_at)
                 VALUES ($1, $2, NOW())
                 ON CONFLICT (user_id) DO UPDATE
                    SET password_hash = EXCLUDED.password_hash, updated_at = NOW()`,
                [user.id, newHash]
            )
            await connection.query(
                'UPDATE admin_users SET password_hash = $2 WHERE id = $1',
                [admin.id, newHash]
            )
            const versioned = await connection.query(
                `UPDATE users
                    SET session_version = COALESCE(session_version, 1) + 1,
                        updated_at = NOW()
                  WHERE id = $1
                  RETURNING session_version`,
                [user.id]
            )
            await connection.query('COMMIT')
            return {
                success: true,
                username: user.username,
                sessionVersion: Number(versioned.rows?.[0]?.session_version || 1),
            }
        } catch (error) {
            await connection.query('ROLLBACK').catch(() => { })
            throw error
        }
    })
}
