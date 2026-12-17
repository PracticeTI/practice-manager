/**
 * Seed the real superadmin identity.
 *
 * The superadmin is an ordinary identity-model account with the `superadmin`
 * role and a verified primary address. First deploy prefers an invite token so
 * no password lives in an environment variable; accepting the invite uses the
 * same reset-password route as a normal password setup.
 */

import { randomBytes } from 'node:crypto'
import { detectDatabaseType, getDatabaseConnection } from './database.js'
import { queueEmail } from './emailQueueClient.js'
import { generateAdminUsername, hashPassword } from './adminUsers.js'
import {
    ensureAdminIdentity,
    generateEmailToken,
    hashEmailToken,
    isValidEmailAddress,
    normalizeEmailAddress,
} from './identityEmails.js'
import { INVITE_PURPOSE } from './adminPasswords.js'

export const SUPERADMIN_INVITE_TTL_HOURS = 24 * 7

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
        throw new Error('Database not configured or unsupported type for superadmin seed')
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

export function buildSuperadminInviteMessage({ toEmail, username, inviteUrl, expiresAt }) {
    const expiry = toIsoString(expiresAt)
    const subject = 'Set up your Practice Manager superadmin password'
    const text = [
        'A Practice Manager superadmin account has been created for this address.',
        '',
        `Set your password: ${inviteUrl}`,
        '',
        'The link is single-use and expires in 7 days.',
    ].join('\n')
    const html = [
        '<p>A Practice Manager superadmin account has been created for this address.</p>',
        `<p><a href="${escapeHtml(inviteUrl)}">Set your superadmin password</a></p>`,
        '<p>The link is single-use and expires in 7 days.</p>',
    ].join('\n')

    return {
        toEmail,
        category: INVITE_PURPOSE,
        subject,
        text,
        html,
        payload: {
            domain: null,
            source: 'one:superadmin-invite',
            kind: 'invite',
            username,
            expiresAt: expiry,
        },
    }
}

export async function hasSuperadminAccount() {
    if (detectDatabaseType() !== 'postgresql') return false

    const connection = await getDatabaseConnection()
    try {
        const result = await connection.query(
            `SELECT 1 FROM users WHERE role = 'superadmin' LIMIT 1`
        )
        return (result.rows?.length || 0) > 0
    } catch {
        return false
    } finally {
        try {
            await connection.end()
        } catch {
            // Ignore close errors
        }
    }
}

export async function seedSuperadminAccount({
    email,
    username = null,
    password = null,
    origin = '',
    sendEmail = null,
} = {}) {
    const address = normalizeEmailAddress(email)
    if (!isValidEmailAddress(address)) {
        return { error: 'A valid email address is required', status: 400 }
    }

    const hasPassword = password !== null && password !== undefined
    if (hasPassword && (typeof password !== 'string' || password.length < 6)) {
        return { error: 'Password must be at least 6 characters', status: 400 }
    }

    const requestedUsername = typeof username === 'string' ? username.trim() : ''
    if (requestedUsername && requestedUsername.length < 3) {
        return { error: 'Username must be at least 3 characters', status: 400 }
    }

    const inviteMode = !hasPassword
    const initialSecret = hasPassword ? password : randomBytes(32).toString('hex')
    const passwordHash = await hashPassword(initialSecret)

    return withConnection(async (connection) => {
        let outcome
        await connection.query('BEGIN')
        try {
            const existingSuperadmin = await connection.query(
                `SELECT u.id, u.username, u.legacy_admin_user_id,
                        (SELECT lower(e.address)
                         FROM user_emails e
                         WHERE e.user_id = u.id
                           AND e.verified_at IS NOT NULL
                           AND e.is_primary = TRUE
                           AND e.removed_at IS NULL
                         ORDER BY e.verified_at DESC
                         LIMIT 1) AS email
                 FROM users u
                 WHERE u.role = 'superadmin'
                 ORDER BY u.created_at ASC, u.id ASC
                 LIMIT 1`
            )
            if (existingSuperadmin.rows?.length) {
                const existing = existingSuperadmin.rows[0]
                await connection.query('ROLLBACK')
                if (normalizeEmailAddress(existing.email) === address) {
                    return {
                        existing: true,
                        userId: existing.id,
                        adminId: existing.legacy_admin_user_id,
                        username: existing.username,
                        email: address,
                        invite: false,
                    }
                }
                return { error: 'A superadmin account already exists', status: 409 }
            }

            const emailConflict = await connection.query(
                `SELECT 1 FROM user_emails
                 WHERE lower(address) = $1 AND verified_at IS NOT NULL
                 LIMIT 1`,
                [address]
            )
            if (emailConflict.rows?.length) {
                await connection.query('ROLLBACK')
                return { error: 'That email address is not available.', status: 409 }
            }

            let handle = requestedUsername
            if (handle) {
                const used = await connection.query(
                    `SELECT 1 FROM admin_users WHERE lower(username) = lower($1)
                     UNION ALL
                     SELECT 1 FROM users WHERE lower(username) = lower($1)
                     LIMIT 1`,
                    [handle]
                )
                if (used.rows?.length) {
                    await connection.query('ROLLBACK')
                    return { error: 'Username already exists', status: 409 }
                }
            } else {
                for (let attempt = 0; attempt < 5 && !handle; attempt += 1) {
                    const candidate = generateAdminUsername({ email: address })
                    const used = await connection.query(
                        `SELECT 1 FROM admin_users WHERE lower(username) = lower($1)
                         UNION ALL
                         SELECT 1 FROM users WHERE lower(username) = lower($1)
                         LIMIT 1`,
                        [candidate]
                    )
                    if (!used.rows?.length) handle = candidate
                }
                if (!handle) {
                    await connection.query('ROLLBACK')
                    return { error: 'Could not generate a unique superadmin handle', status: 500 }
                }
            }

            const insertedAdmin = await connection.query(
                `INSERT INTO admin_users (username, password_hash, role, domain, email, timezone)
                 VALUES ($1, $2, 'superadmin', NULL, $3, NULL)
                 RETURNING id, username, password_hash, role, domain, email, timezone, created_at`,
                [handle, passwordHash, address]
            )
            const adminRow = insertedAdmin.rows[0]
            const user = await ensureAdminIdentity(connection, adminRow)

            let inviteToken = null
            let expiresAt = null
            if (inviteMode) {
                inviteToken = generateEmailToken()
                const tokenHash = hashEmailToken(inviteToken)
                await connection.query(
                    `UPDATE user_tokens
                        SET consumed_at = NOW()
                      WHERE user_id = $1 AND purpose = $2 AND consumed_at IS NULL`,
                    [user.id, INVITE_PURPOSE]
                )
                const tokenRow = await connection.query(
                    `INSERT INTO user_tokens (user_id, purpose, token_hash, expires_at, meta)
                     VALUES ($1, $2, $3, NOW() + make_interval(hours => $4::int), $5)
                     RETURNING expires_at`,
                    [
                        user.id,
                        INVITE_PURPOSE,
                        tokenHash,
                        SUPERADMIN_INVITE_TTL_HOURS,
                        JSON.stringify({ email: address, username: user.username }),
                    ]
                )
                expiresAt = tokenRow.rows?.[0]?.expires_at
            }

            await connection.query('COMMIT')
            outcome = {
                adminId: adminRow.id,
                userId: user.id,
                username: user.username,
                email: address,
                invite: inviteMode,
                inviteToken,
                expiresAt,
            }
        } catch (error) {
            await connection.query('ROLLBACK').catch(() => { })
            throw error
        }

        let inviteUrl = null
        let inviteSent = false
        if (outcome.invite && outcome.inviteToken) {
            inviteUrl = `${resolveOrigin(origin)}/reset-password?token=${encodeURIComponent(outcome.inviteToken)}&invite=1`
            const message = buildSuperadminInviteMessage({
                toEmail: address,
                username: outcome.username,
                inviteUrl,
                expiresAt: outcome.expiresAt,
            })
            const dispatch = typeof sendEmail === 'function'
                ? sendEmail
                : (outbound) => queueEmail(connection, outbound)
            try {
                await dispatch(message)
                inviteSent = true
            } catch (error) {
                console.warn('Failed to queue superadmin invite email:', error?.message || error)
            }
        }

        return {
            created: true,
            adminId: outcome.adminId,
            userId: outcome.userId,
            username: outcome.username,
            email: outcome.email,
            invite: outcome.invite,
            inviteUrl,
            expiresAt: toIsoString(outcome.expiresAt),
            inviteSent,
        }
    })
}
