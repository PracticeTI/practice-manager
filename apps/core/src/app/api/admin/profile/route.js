import { NextResponse } from 'next/server'
import { verifyAdminToken, unauthorizedResponse } from '@/lib/auth.js'
import { findAdminUserForTokenUser, updateAdminUser, normalizeAdminUserProfile } from '@/lib/adminUsers.js'
import { ADMIN_ROLE_SUPERADMIN, normalizeAdminRole } from '@/lib/adminRoles.js'
import { getDomainBoundConnection, getSuperAdminConnection } from '@/lib/domainScopedConnection.js'
import {
    applyAdminEmailState,
    getAdminEmailState,
    requestAdminEmailChange,
    resolveRequestOrigin,
} from '@/lib/identityEmails.js'

/**
 * User-level settings for the signed-in admin.
 *
 * A database-managed admin may read and edit their own contact details (email and
 * timezone) here. The record is resolved from the verified token's username, never
 * from the request, so this route can only ever touch the caller's own row.
 *
 * Role, domain, and every other admin's record stay in the superadmin-only
 * `/api/auth/users` routes. Domain-level configuration stays in `/api/settings/*`.
 */

function isPresent(source, key) {
    return Object.prototype.hasOwnProperty.call(source, key)
}

async function resolveProfileRecord(request) {
    const auth = request.headers.get('Authorization')
    if (!auth?.startsWith('Bearer ')) return { response: unauthorizedResponse() }

    const user = await verifyAdminToken(auth.replace('Bearer ', ''))
    if (!user) return { response: unauthorizedResponse('Invalid or missing auth token') }

    // The primary superadmin (ADMIN_USERNAME / ADMIN_PASSWORD) and the bypass
    // principals authenticate without an `admin_users` row. Prefer the stable
    // `sub` claim and fall back to `username` for older tokens.
    const record = await findAdminUserForTokenUser(user)
    if (!record) return { error: 'This session has no stored profile', status: 404 }

    return { user, record }
}

function toProfile(record, emailState = null) {
    const decorated = emailState ? applyAdminEmailState(record, emailState) : record
    return {
        username: decorated.username,
        role: decorated.role,
        domain: decorated.domain,
        email: decorated.email,
        emailStatus: decorated.emailStatus ?? null,
        pendingEmail: decorated.pendingEmail ?? null,
        emails: decorated.emails ?? [],
        timezone: decorated.timezone,
        created_at: decorated.created_at,
    }
}

export async function GET(request) {
    try {
        const resolved = await resolveProfileRecord(request)
        if (resolved.response) return resolved.response
        if (resolved.error) {
            return NextResponse.json({ error: resolved.error }, { status: resolved.status })
        }

        const emailState = await getAdminEmailState(resolved.record).catch(() => null)
        return NextResponse.json({ profile: toProfile(resolved.record, emailState) })
    } catch (error) {
        console.error('Load admin profile error:', error)
        return NextResponse.json({ error: error.message }, { status: 500 })
    }
}

export async function PATCH(request) {
    try {
        const resolved = await resolveProfileRecord(request)
        if (resolved.response) return resolved.response
        if (resolved.error) {
            return NextResponse.json({ error: resolved.error }, { status: resolved.status })
        }

        const body = await request.json().catch(() => ({}))
        const input = {}
        if (isPresent(body, 'email')) input.email = body.email
        if (isPresent(body, 'timezone')) input.timezone = body.timezone

        const profile = normalizeAdminUserProfile(input)
        if (profile.error) {
            return NextResponse.json({ error: profile.error }, { status: 400 })
        }
        if (Object.keys(profile).length === 0) {
            return NextResponse.json({ error: 'No profile fields to update' }, { status: 400 })
        }

        let emailChange = null
        if (isPresent(profile, 'email')) {
            if (!profile.email) {
                return NextResponse.json({ error: 'Email address is required' }, { status: 400 })
            }

            const change = await requestAdminEmailChange({
                admin: resolved.record,
                newEmail: profile.email,
                origin: resolveRequestOrigin(request),
            })
            if (change.error) {
                return NextResponse.json({ error: change.error }, { status: change.status || 400 })
            }
            if (change.pending) {
                emailChange = {
                    status: 'pending',
                    address: change.address,
                    expiresAt: change.expiresAt,
                    message: `Verification sent to ${change.address}. Your current address stays active until the new one is verified.`,
                }
            }
        }

        const fields = {}
        if (isPresent(profile, 'timezone')) fields.timezone = profile.timezone

        let updated = resolved.record
        if (Object.keys(fields).length > 0) {
            const isSuperAdminRecord = normalizeAdminRole(resolved.record.role) === ADMIN_ROLE_SUPERADMIN
            if (!isSuperAdminRecord && !resolved.record.domain) {
                return NextResponse.json({ error: 'Admin account has no domain scope' }, { status: 403 })
            }

            const connection = isSuperAdminRecord
                ? await getSuperAdminConnection()
                : await getDomainBoundConnection(resolved.record.domain, {
                    username: resolved.record.username,
                    userId: resolved.user?.sub || null,
                })
            try {
                updated = await updateAdminUser(resolved.record.id, fields, { connection })
            } finally {
                await connection.end?.().catch(() => { })
            }
            if (!updated) {
                return NextResponse.json({ error: 'This session has no stored profile' }, { status: 404 })
            }
        }

        const emailState = await getAdminEmailState(updated).catch(() => null)
        return NextResponse.json({
            profile: toProfile(updated, emailState),
            ...(emailChange ? { emailChange } : {}),
        })
    } catch (error) {
        console.error('Update admin profile error:', error)
        return NextResponse.json({ error: error.message }, { status: 500 })
    }
}
