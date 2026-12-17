/**
 * Verified email changes for admin accounts.
 *
 * `users.id` is the identity and `user_emails` holds addresses with a
 * verification state. Changing an address never edits a raw column: the new
 * address is a pending claim (`verified_at = NULL`) with a single-use token,
 * both the new and old address are emailed, and only verifying the new address
 * flips it to the verified primary and retires the old row in one transaction.
 */

import { createHash, randomBytes } from 'node:crypto'
import { detectDatabaseType, getDatabaseConnection } from './database.js'
import { consumeRateLimit } from './rateLimits.js'
import { queueEmail } from './emailQueueClient.js'

export const EMAIL_CHANGE_TOKEN_TTL_HOURS = 24
export const EMAIL_CHANGE_REVERT_PURPOSE = 'email_change_revert'
export const EMAIL_STATUS = {
    VERIFIED: 'verified',
    PENDING: 'pending',
    UNVERIFIED: 'unverified',
}

export const EMAIL_CHANGE_RATE_LIMITS = {
    account: { limit: 5, windowSeconds: 60 * 60 },
    address: { limit: 10, windowSeconds: 60 * 60 },
}

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

export function normalizeEmailAddress(value) {
    if (typeof value !== 'string') return null
    const address = value.trim().toLowerCase()
    return address || null
}

export function isValidEmailAddress(value) {
    const address = normalizeEmailAddress(value)
    return Boolean(address) && EMAIL_PATTERN.test(address)
}

export function hashEmailToken(token) {
    const value = typeof token === 'string' ? token.trim() : ''
    if (!value) return null
    return createHash('sha256').update(value).digest('hex')
}

export function generateEmailToken() {
    return randomBytes(32).toString('base64url')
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

export function resolveRequestOrigin(request) {
    const headers = request?.headers
    const forwardedHost = headers?.get?.('x-forwarded-host') || headers?.get?.('host')
    if (forwardedHost) {
        const proto = headers?.get?.('x-forwarded-proto') || 'http'
        return `${proto}://${String(forwardedHost).split(',')[0].trim()}`
    }
    try {
        return new URL(request.url).origin
    } catch {
        return resolveOrigin('')
    }
}

export function classifyEmailRow(row) {
    const verified = Boolean(row?.verified_at)
    const hasToken = row?.has_verification_token === true || Boolean(row?.verification_token_hash)
    return {
        id: row?.id ?? null,
        address: normalizeEmailAddress(row?.address) || '',
        isPrimary: Boolean(row?.is_primary),
        status: verified ? EMAIL_STATUS.VERIFIED : hasToken ? EMAIL_STATUS.PENDING : EMAIL_STATUS.UNVERIFIED,
        verifiedAt: toIsoString(row?.verified_at),
        expiresAt: toIsoString(row?.verification_expires_at),
        createdAt: toIsoString(row?.created_at),
    }
}

/**
 * Build the visible email state for one admin from its active `user_emails`
 * rows. Retired rows (`removed_at`) are not passed here.
 */
export function buildAdminEmailState(admin, emailRows = []) {
    const activeRows = (Array.isArray(emailRows) ? emailRows : []).filter((row) => !row?.removed_at)
    const rank = new Map([
        [EMAIL_STATUS.VERIFIED, 0],
        [EMAIL_STATUS.PENDING, 1],
        [EMAIL_STATUS.UNVERIFIED, 2],
    ])
    const emails = activeRows
        .map(classifyEmailRow)
        .filter((email) => email.address)
        .map((email, index) => ({ email, index }))
        .sort((a, b) => (rank.get(a.email.status) - rank.get(b.email.status)) || (a.index - b.index))
        .map(({ email }) => email)

    const primary = emails.find((email) => email.status === EMAIL_STATUS.VERIFIED && email.isPrimary)
        || emails.find((email) => email.status === EMAIL_STATUS.VERIFIED)
        || null
    const pending = emails.find((email) => email.status === EMAIL_STATUS.PENDING) || null
    const unverified = emails.find((email) => email.status === EMAIL_STATUS.UNVERIFIED) || null
    const legacyEmail = normalizeEmailAddress(admin?.email)
    const currentEmail = primary?.address || legacyEmail || null

    return {
        emails,
        email: currentEmail,
        emailStatus: primary
            ? EMAIL_STATUS.VERIFIED
            : pending
                ? EMAIL_STATUS.PENDING
                : unverified
                    ? EMAIL_STATUS.UNVERIFIED
                    : currentEmail
                        ? EMAIL_STATUS.UNVERIFIED
                        : null,
        pendingEmail: pending?.address || null,
    }
}

export function applyAdminEmailState(admin, state) {
    return {
        ...admin,
        email: state.email,
        emailStatus: state.emailStatus,
        pendingEmail: state.pendingEmail,
        emails: state.emails,
    }
}

export function buildEmailChangeVerificationMessage({
    toEmail,
    username,
    domain = null,
    verifyUrl,
    expiresAt,
}) {
    const expiry = toIsoString(expiresAt)
    const subject = 'Verify your new admin email address'
    const text = [
        `A request was made to use ${toEmail} as the admin email address for "${username}".`,
        '',
        `Verify this address: ${verifyUrl}`,
        '',
        'The link is single-use and expires in 24 hours. Your current address stays active until this one is verified.',
    ].join('\n')
    const html = [
        `<p>A request was made to use <strong>${escapeHtml(toEmail)}</strong> as the admin email address for "${escapeHtml(username)}".</p>`,
        `<p><a href="${escapeHtml(verifyUrl)}">Verify this email address</a></p>`,
        `<p>The link is single-use and expires in 24 hours. Your current address stays active until this one is verified.</p>`,
    ].join('\n')

    return {
        toEmail,
        category: 'email_change',
        subject,
        text,
        html,
        payload: {
            domain: domain || null,
            source: 'one:admin-email-change',
            kind: 'verify',
            username,
            expiresAt: expiry,
        },
    }
}

export function buildEmailChangeNoticeMessage({
    toEmail,
    username,
    newAddress,
    revertUrl,
    expiresAt,
}) {
    const expiry = toIsoString(expiresAt)
    const subject = 'Email change requested for your admin account'
    const text = [
        `A request was made to change the admin email address for "${username}" to ${newAddress}.`,
        '',
        'The new address must be verified before it becomes the primary address. Your current address keeps working until then.',
        '',
        `If you did not request this, cancel the change: ${revertUrl}`,
        '',
        'The cancellation link is single-use and expires in 24 hours.',
    ].join('\n')
    const html = [
        `<p>A request was made to change the admin email address for "${escapeHtml(username)}" to <strong>${escapeHtml(newAddress)}</strong>.</p>`,
        '<p>The new address must be verified before it becomes the primary address. Your current address keeps working until then.</p>',
        `<p>If you did not request this, <a href="${escapeHtml(revertUrl)}">cancel the change</a>.</p>`,
        '<p>The cancellation link is single-use and expires in 24 hours.</p>',
    ].join('\n')

    return {
        toEmail,
        category: 'email_change_notice',
        subject,
        text,
        html,
        payload: {
            domain: null,
            source: 'one:admin-email-change',
            kind: 'revert',
            username,
            expiresAt: expiry,
        },
    }
}

function requireDatabase() {
    const dbType = detectDatabaseType()
    if (dbType !== 'postgresql') {
        throw new Error('Database not configured or unsupported type for admin email changes')
    }
}

async function withConnection(operation) {
    requireDatabase()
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

async function findIdentityUser(connection, admin) {
    const legacyId = Number(admin?.id)
    if (Number.isInteger(legacyId)) {
        const result = await connection.query(
            'SELECT id, username FROM users WHERE legacy_admin_user_id = $1 LIMIT 1',
            [legacyId]
        )
        if (result.rows?.[0]) return result.rows[0]
    }

    const username = String(admin?.username || '').trim()
    if (!username) return null
    const result = await connection.query(
        'SELECT id, username FROM users WHERE lower(username) = lower($1) LIMIT 1',
        [username]
    )
    return result.rows?.[0] || null
}

async function loadActiveEmailRows(connection, userId) {
    const result = await connection.query(
        `SELECT id, address, is_primary, verified_at, verification_token_hash,
                verification_token_hash IS NOT NULL AS has_verification_token,
                verification_expires_at, removed_at, created_at
         FROM user_emails
         WHERE user_id = $1 AND removed_at IS NULL
         ORDER BY created_at ASC, id ASC`,
        [userId]
    )
    return result.rows || []
}

async function ensureLegacyPrimaryEmail(connection, userId, admin) {
    const existing = await connection.query(
        'SELECT 1 FROM user_emails WHERE user_id = $1 AND removed_at IS NULL LIMIT 1',
        [userId]
    )
    if (existing.rows?.length) return

    const address = normalizeEmailAddress(admin?.email)
    if (!isValidEmailAddress(address)) return

    const conflict = await connection.query(
        `SELECT 1 FROM user_emails
         WHERE lower(address) = $1 AND verified_at IS NOT NULL AND user_id <> $2
         LIMIT 1`,
        [address, userId]
    )
    const verified = conflict.rows?.length === 0
    await connection.query(
        `INSERT INTO user_emails (user_id, address, is_primary, verified_at)
         VALUES ($1, $2, $3, CASE WHEN $3 THEN NOW() ELSE NULL END)`,
        [userId, address, verified]
    )
}

async function loadLegacyPasswordHash(connection, legacyId, username) {
    const result = await connection.query(
        `SELECT password_hash
         FROM admin_users
         WHERE id = $1 OR lower(username) = lower($2)
         ORDER BY (id = $1) DESC
         LIMIT 1`,
        [legacyId, username]
    )
    return result.rows?.[0]?.password_hash || null
}

/**
 * Ensure an `admin_users` row has a `users` identity row (plus a credential and
 * any legacy address) before an email change touches it. New admins and
 * deployments that have not run the backfill both converge to the same shape.
 */
export async function ensureAdminIdentity(connection, admin) {
    const legacyId = Number(admin?.id)
    const username = String(admin?.username || '').trim()
    if (!Number.isInteger(legacyId) || !username) {
        throw new Error('An admin record with id and username is required')
    }

    let user = await findIdentityUser(connection, admin)
    if (!user) {
        const inserted = await connection.query(
            `INSERT INTO users
                (display_name, username, role, domain, timezone, legacy_admin_user_id, created_at, updated_at)
             VALUES ($1, $2, $3, $4, $5, $6, COALESCE($7::timestamptz, NOW()), NOW())
             RETURNING id, username`,
            [
                username,
                username,
                admin.role || null,
                admin.domain || null,
                admin.timezone || null,
                legacyId,
                admin.created_at || null,
            ]
        )
        user = inserted.rows[0]
    } else {
        await connection.query(
            `UPDATE users
                SET legacy_admin_user_id = $2
              WHERE id = $1
                AND legacy_admin_user_id IS NULL
                AND NOT EXISTS (SELECT 1 FROM users other WHERE other.legacy_admin_user_id = $2)`,
            [user.id, legacyId]
        )
    }

    const passwordHash = admin.password_hash
        || await loadLegacyPasswordHash(connection, legacyId, username)
    if (passwordHash) {
        await connection.query(
            `INSERT INTO user_credentials (user_id, password_hash)
             VALUES ($1, $2)
             ON CONFLICT (user_id) DO NOTHING`,
            [user.id, passwordHash]
        )
    }

    await ensureLegacyPrimaryEmail(connection, user.id, admin)
    return user
}

export async function getAdminEmailState(admin) {
    return withConnection(async (connection) => {
        const user = await findIdentityUser(connection, admin)
        if (!user) return buildAdminEmailState(admin, [])
        const rows = await loadActiveEmailRows(connection, user.id)
        return buildAdminEmailState(admin, rows)
    })
}

export async function decorateAdminUsersWithEmailStates(adminRows) {
    const admins = Array.isArray(adminRows) ? adminRows : []
    if (admins.length === 0) return []

    return withConnection(async (connection) => {
        const result = await connection.query(
            `SELECT a.id AS admin_id,
                    e.id, e.address, e.is_primary, e.verified_at,
                    e.verification_token_hash IS NOT NULL AS has_verification_token,
                    e.verification_expires_at, e.removed_at, e.created_at
             FROM admin_users a
             LEFT JOIN LATERAL (
                 SELECT u.id
                 FROM users u
                 WHERE u.legacy_admin_user_id = a.id
                    OR lower(u.username) = lower(a.username)
                 ORDER BY (u.legacy_admin_user_id = a.id) DESC, u.created_at ASC
                 LIMIT 1
             ) matched ON TRUE
             LEFT JOIN user_emails e
               ON e.user_id = matched.id AND e.removed_at IS NULL
             ORDER BY a.id ASC, e.created_at ASC NULLS LAST`
        )

        const rowsByAdminId = new Map()
        for (const row of result.rows || []) {
            const id = Number(row.admin_id)
            if (!rowsByAdminId.has(id)) rowsByAdminId.set(id, [])
            if (row.id) rowsByAdminId.get(id).push(row)
        }

        return admins.map((admin) =>
            applyAdminEmailState(admin, buildAdminEmailState(admin, rowsByAdminId.get(Number(admin.id)) || []))
        )
    })
}

/**
 * Start an email change for an admin. The old verified primary stays untouched
 * until the new address verifies.
 *
 * @param {object} options
 * @param {{ id: number, username: string, email?: string|null, domain?: string|null, password_hash?: string, role?: string, timezone?: string|null, created_at?: string|Date|null }} options.admin
 * @param {string} options.newEmail
 * @param {string} [options.origin]
 * @param {(message: object) => Promise<unknown>} [options.sendEmail]
 */
export async function requestAdminEmailChange({ admin, newEmail, origin = '', sendEmail = null } = {}) {
    if (!admin?.id || !admin?.username) {
        return { error: 'An admin account is required', status: 400 }
    }

    const address = normalizeEmailAddress(newEmail)
    if (!isValidEmailAddress(address)) {
        return { error: 'Email address is not valid', status: 400 }
    }

    return withConnection(async (connection) => {
        const accountLimit = await consumeRateLimit(connection, {
            bucketKey: `email-change:account:${admin.id}`,
            limit: EMAIL_CHANGE_RATE_LIMITS.account.limit,
            windowSeconds: EMAIL_CHANGE_RATE_LIMITS.account.windowSeconds,
        })
        const addressLimit = await consumeRateLimit(connection, {
            bucketKey: `email-change:address:${address}`,
            limit: EMAIL_CHANGE_RATE_LIMITS.address.limit,
            windowSeconds: EMAIL_CHANGE_RATE_LIMITS.address.windowSeconds,
        })
        if (!accountLimit.allowed || !addressLimit.allowed) {
            return { error: 'Too many email change requests. Please try again later.', status: 429 }
        }

        let outcome
        await connection.query('BEGIN')
        try {
            const user = await ensureAdminIdentity(connection, admin)
            await connection.query('SELECT id FROM users WHERE id = $1 FOR UPDATE', [user.id])

            const activeRows = await loadActiveEmailRows(connection, user.id)
            const currentPrimary = activeRows.find((row) => row.verified_at && row.is_primary)
                || activeRows.find((row) => row.verified_at)
                || null
            const currentAddress = normalizeEmailAddress(currentPrimary?.address)

            if (currentAddress === address) {
                await connection.query('ROLLBACK')
                return {
                    pending: false,
                    unchanged: true,
                    address,
                    emailState: buildAdminEmailState(admin, activeRows),
                }
            }

            const conflict = await connection.query(
                `SELECT 1 FROM user_emails
                 WHERE lower(address) = $1 AND verified_at IS NOT NULL AND user_id <> $2
                 LIMIT 1`,
                [address, user.id]
            )
            if (conflict.rows?.length) {
                await connection.query('ROLLBACK')
                return { error: 'That email address is not available.', status: 409 }
            }

            const verifyToken = generateEmailToken()
            const revertToken = generateEmailToken()
            const verifyHash = hashEmailToken(verifyToken)
            const revertHash = hashEmailToken(revertToken)

            // Only one pending claim per account: retire earlier claims and
            // invalidate their revert links before writing the replacement.
            await connection.query(
                `UPDATE user_emails
                    SET removed_at = NOW(),
                        verification_token_hash = NULL,
                        verification_expires_at = NULL,
                        is_primary = FALSE
                  WHERE user_id = $1
                    AND verified_at IS NULL
                    AND removed_at IS NULL
                    AND verification_token_hash IS NOT NULL`,
                [user.id]
            )
            await connection.query(
                `UPDATE user_tokens
                    SET consumed_at = NOW()
                  WHERE user_id = $1 AND purpose = $2 AND consumed_at IS NULL`,
                [user.id, EMAIL_CHANGE_REVERT_PURPOSE]
            )

            const existingUnverified = await connection.query(
                `SELECT id
                 FROM user_emails
                 WHERE user_id = $1
                   AND verified_at IS NULL
                   AND removed_at IS NULL
                   AND lower(address) = $2
                 ORDER BY created_at ASC, id ASC
                 LIMIT 1
                 FOR UPDATE`,
                [user.id, address]
            )

            let pendingEmailId
            let expiresAt
            if (existingUnverified.rows?.length) {
                const updated = await connection.query(
                    `UPDATE user_emails
                        SET address = $2,
                            is_primary = FALSE,
                            verified_at = NULL,
                            verification_token_hash = $3,
                            verification_expires_at = NOW() + make_interval(hours => $4::int)
                      WHERE id = $1
                      RETURNING id, verification_expires_at`,
                    [existingUnverified.rows[0].id, address, verifyHash, EMAIL_CHANGE_TOKEN_TTL_HOURS]
                )
                pendingEmailId = updated.rows[0].id
                expiresAt = updated.rows[0].verification_expires_at
            } else {
                const inserted = await connection.query(
                    `INSERT INTO user_emails
                        (user_id, address, is_primary, verified_at, verification_token_hash, verification_expires_at)
                     VALUES ($1, $2, FALSE, NULL, $3, NOW() + make_interval(hours => $4::int))
                     RETURNING id, verification_expires_at`,
                    [user.id, address, verifyHash, EMAIL_CHANGE_TOKEN_TTL_HOURS]
                )
                pendingEmailId = inserted.rows[0].id
                expiresAt = inserted.rows[0].verification_expires_at
            }

            await connection.query(
                `INSERT INTO user_tokens (user_id, purpose, token_hash, expires_at, meta)
                 VALUES ($1, $2, $3, $4, $5)`,
                [
                    user.id,
                    EMAIL_CHANGE_REVERT_PURPOSE,
                    revertHash,
                    expiresAt,
                    JSON.stringify({
                        pendingEmailId,
                        newAddress: address,
                        oldAddress: currentAddress,
                        username: user.username,
                    }),
                ]
            )

            await connection.query('COMMIT')
            outcome = {
                user,
                pendingEmailId,
                expiresAt,
                verifyToken,
                revertToken,
                currentAddress,
            }
        } catch (error) {
            await connection.query('ROLLBACK').catch(() => { })
            throw error
        }

        const normalizedOrigin = resolveOrigin(origin)
        const verifyUrl = `${normalizedOrigin}/admin/email-change?action=verify&token=${encodeURIComponent(outcome.verifyToken)}`
        const revertUrl = `${normalizedOrigin}/admin/email-change?action=revert&token=${encodeURIComponent(outcome.revertToken)}`
        const messages = [
            buildEmailChangeVerificationMessage({
                toEmail: address,
                username: outcome.user.username,
                domain: admin.domain || null,
                verifyUrl,
                expiresAt: outcome.expiresAt,
            }),
        ]
        if (outcome.currentAddress) {
            messages.push(
                buildEmailChangeNoticeMessage({
                    toEmail: outcome.currentAddress,
                    username: outcome.user.username,
                    newAddress: address,
                    revertUrl,
                    expiresAt: outcome.expiresAt,
                })
            )
        }

        const dispatch = typeof sendEmail === 'function'
            ? sendEmail
            : (message) => queueEmail(connection, message)
        const failed = []
        for (const message of messages) {
            try {
                await dispatch(message)
            } catch (error) {
                failed.push({ toEmail: message.toEmail, error: error?.message || String(error) })
                console.warn(`Failed to queue email change message to ${message.toEmail}:`, error?.message || error)
            }
        }

        return {
            pending: true,
            address,
            expiresAt: expiresAtIso(outcome.expiresAt),
            oldAddress: outcome.currentAddress,
            pendingEmailId: outcome.pendingEmailId,
            messagesSent: messages.length - failed.length,
            failedDeliveries: failed,
        }
    })
}

function expiresAtIso(value) {
    return toIsoString(value)
}

/**
 * Verify a pending email change. Marks the new address verified primary and
 * retires the previous primary in one transaction.
 */
export async function verifyAdminEmailChange(token) {
    const tokenHash = hashEmailToken(token)
    if (!tokenHash) return { error: 'This verification link is invalid or has expired.', status: 400 }

    return withConnection(async (connection) => {
        await connection.query('BEGIN')
        try {
            const pending = await connection.query(
                `SELECT e.id, e.user_id, e.address, e.verification_expires_at,
                        u.username, u.legacy_admin_user_id
                 FROM user_emails e
                 JOIN users u ON u.id = e.user_id
                 WHERE e.verification_token_hash = $1
                   AND e.verified_at IS NULL
                   AND e.removed_at IS NULL
                   AND e.verification_expires_at IS NOT NULL
                   AND e.verification_expires_at > NOW()
                 FOR UPDATE OF e`,
                [tokenHash]
            )
            if (!pending.rows?.length) {
                await connection.query('ROLLBACK')
                return { error: 'This verification link is invalid or has expired.', status: 400 }
            }

            const claim = pending.rows[0]
            const address = normalizeEmailAddress(claim.address)
            if (!isValidEmailAddress(address)) {
                await connection.query('ROLLBACK')
                return { error: 'This verification link is invalid or has expired.', status: 400 }
            }

            const conflict = await connection.query(
                `SELECT 1 FROM user_emails
                 WHERE lower(address) = $1 AND verified_at IS NOT NULL AND user_id <> $2
                 LIMIT 1`,
                [address, claim.user_id]
            )
            if (conflict.rows?.length) {
                await connection.query('ROLLBACK')
                return { error: 'That email address is no longer available.', status: 409 }
            }

            await connection.query('SELECT id FROM users WHERE id = $1 FOR UPDATE', [claim.user_id])
            await connection.query(
                `UPDATE user_emails
                    SET is_primary = FALSE, removed_at = NOW()
                  WHERE user_id = $1
                    AND verified_at IS NOT NULL
                    AND is_primary = TRUE
                    AND removed_at IS NULL`,
                [claim.user_id]
            )
            await connection.query(
                `UPDATE user_emails
                    SET is_primary = TRUE,
                        verified_at = NOW(),
                        verification_token_hash = NULL,
                        verification_expires_at = NULL
                  WHERE id = $1`,
                [claim.id]
            )
            await connection.query(
                `UPDATE user_tokens
                    SET consumed_at = NOW()
                  WHERE user_id = $1 AND purpose = $2 AND consumed_at IS NULL`,
                [claim.user_id, EMAIL_CHANGE_REVERT_PURPOSE]
            )
            await connection.query(
                'UPDATE users SET updated_at = NOW() WHERE id = $1',
                [claim.user_id]
            )

            // The single-use token authorises this change, so bind the identity's
            // username to satisfy admin_users' self-update RLS policy; without it
            // the legacy column sync matches zero rows on a constrained role.
            await connection.query(
                `SELECT set_config('app.current_username', $1, true)`,
                [claim.username]
            )

            if (claim.legacy_admin_user_id !== null && claim.legacy_admin_user_id !== undefined) {
                await connection.query(
                    'UPDATE admin_users SET email = $2 WHERE id = $1',
                    [claim.legacy_admin_user_id, address]
                )
            } else {
                await connection.query(
                    'UPDATE admin_users SET email = $2 WHERE lower(username) = lower($1)',
                    [claim.username, address]
                )
            }

            await connection.query('COMMIT')
            return { success: true, address, username: claim.username }
        } catch (error) {
            await connection.query('ROLLBACK').catch(() => { })
            throw error
        }
    })
}

/**
 * Cancel a pending email change from the heads-up link sent to the old
 * verified address.
 */
export async function revertAdminEmailChange(token) {
    const tokenHash = hashEmailToken(token)
    if (!tokenHash) return { error: 'This cancellation link is invalid or has expired.', status: 400 }

    return withConnection(async (connection) => {
        await connection.query('BEGIN')
        try {
            const stored = await connection.query(
                `SELECT t.id, t.user_id, t.meta, u.username
                 FROM user_tokens t
                 JOIN users u ON u.id = t.user_id
                 WHERE t.purpose = $1
                   AND t.token_hash = $2
                   AND t.consumed_at IS NULL
                   AND t.expires_at > NOW()
                 FOR UPDATE OF t`,
                [EMAIL_CHANGE_REVERT_PURPOSE, tokenHash]
            )
            if (!stored.rows?.length) {
                await connection.query('ROLLBACK')
                return { error: 'This cancellation link is invalid or has expired.', status: 400 }
            }

            const entry = stored.rows[0]
            await connection.query(
                `UPDATE user_emails
                    SET removed_at = NOW(),
                        verification_token_hash = NULL,
                        verification_expires_at = NULL,
                        is_primary = FALSE
                  WHERE user_id = $1
                    AND verified_at IS NULL
                    AND removed_at IS NULL
                    AND verification_token_hash IS NOT NULL`,
                [entry.user_id]
            )
            await connection.query(
                `UPDATE user_tokens
                    SET consumed_at = NOW()
                  WHERE user_id = $1 AND purpose = $2 AND consumed_at IS NULL`,
                [entry.user_id, EMAIL_CHANGE_REVERT_PURPOSE]
            )

            const primary = await connection.query(
                `SELECT lower(address) AS address
                 FROM user_emails
                 WHERE user_id = $1
                   AND verified_at IS NOT NULL
                   AND is_primary = TRUE
                   AND removed_at IS NULL
                 ORDER BY verified_at DESC
                 LIMIT 1`,
                [entry.user_id]
            )
            await connection.query('COMMIT')
            return {
                success: true,
                username: entry.username,
                address: normalizeEmailAddress(primary.rows?.[0]?.address) || null,
            }
        } catch (error) {
            await connection.query('ROLLBACK').catch(() => { })
            throw error
        }
    })
}

/**
 * The verified primary address for an admin, read from the identity model only.
 * Used by notification delivery and password reset.
 */
export async function getVerifiedPrimaryEmailByUsername(username) {
    const normalizedUsername = String(username || '').trim().toLowerCase()
    if (!normalizedUsername) return null

    return withConnection(async (connection) => {
        const result = await connection.query(
            `SELECT lower(e.address) AS email
             FROM users u
             JOIN user_emails e ON e.user_id = u.id
             WHERE lower(u.username) = $1
               AND e.verified_at IS NOT NULL
               AND e.is_primary = TRUE
               AND e.removed_at IS NULL
             ORDER BY e.verified_at DESC
             LIMIT 1`,
            [normalizedUsername]
        )
        const email = normalizeEmailAddress(result.rows?.[0]?.email)
        return isValidEmailAddress(email) ? email : null
    }).catch(() => null)
}

export async function listVerifiedPrimaryEmailsForDomain(domain, connection = null) {
    const normalizedDomain = String(domain || '').trim().toLowerCase()
    if (!normalizedDomain) return []

    const run = async (activeConnection) => {
        const result = await activeConnection.query(
            `SELECT DISTINCT lower(e.address) AS email
             FROM admin_users a
             JOIN users u ON lower(u.username) = lower(a.username)
             JOIN user_emails e ON e.user_id = u.id
             WHERE lower(a.domain) = $1
               AND e.verified_at IS NOT NULL
               AND e.is_primary = TRUE
               AND e.removed_at IS NULL`,
            [normalizedDomain]
        )
        return [...new Set((result.rows || [])
            .map((row) => normalizeEmailAddress(row.email))
            .filter((email) => isValidEmailAddress(email)))]
    }

    try {
        return connection ? await run(connection) : await withConnection(run)
    } catch (error) {
        console.warn('Failed to load domain admin emails:', error?.message || error)
        return []
    }
}
