import { NextResponse } from 'next/server'
import { verifyAdminToken, isSuperAdmin, unauthorizedResponse } from '@/lib/auth.js'
import { deleteAdminUser, findAdminUserById, updateAdminUser, normalizeAdminUserProfile } from '@/lib/adminUsers.js'
import { normalizeAdminRole, resolveAdminRoleAssignment } from '@/lib/adminRoles.js'
import { detectDatabaseType } from '@/lib/database.js'
import { getSuperAdminConnection } from '@/lib/domainScopedConnection.js'
import {
    decorateAdminUsersWithEmailStates,
    requestAdminEmailChange,
    resolveRequestOrigin,
} from '@/lib/identityEmails.js'

async function requireSuperAdmin(request) {
    const auth = request.headers.get('Authorization')
    if (!auth?.startsWith('Bearer ')) return { response: unauthorizedResponse() }

    const user = await verifyAdminToken(auth.replace('Bearer ', ''))
    if (!isSuperAdmin(user)) return { response: unauthorizedResponse('Superadmin access required') }

    return { user }
}

function parseUserId(id) {
    const numericId = parseInt(id, 10)
    return Number.isNaN(numericId) ? null : numericId
}

async function withAdminUsersWriteConnection(operation) {
    if (detectDatabaseType() !== 'postgresql') return operation(null)
    const connection = await getSuperAdminConnection()
    try {
        return await operation(connection)
    } finally {
        await connection.end?.().catch(() => { })
    }
}

export async function PATCH(request, { params }) {
    const guard = await requireSuperAdmin(request)
    if (guard.response) return guard.response

    try {
        const { id } = await params
        const numericId = parseUserId(id)
        if (numericId === null) {
            return NextResponse.json({ error: 'Invalid user ID' }, { status: 400 })
        }

        const body = await request.json().catch(() => ({}))
        const profile = normalizeAdminUserProfile(body)
        if (profile.error) {
            return NextResponse.json({ error: profile.error }, { status: 400 })
        }

        const hasEmail = Object.prototype.hasOwnProperty.call(profile, 'email')
        const changesRole = Object.prototype.hasOwnProperty.call(body, 'role')
            || Object.prototype.hasOwnProperty.call(body, 'domain')
        if (!changesRole && !hasEmail && Object.keys(profile).length === 0) {
            return NextResponse.json({ error: 'No profile fields to update' }, { status: 400 })
        }
        if (hasEmail && !profile.email) {
            return NextResponse.json({ error: 'Email address is required' }, { status: 400 })
        }

        let currentUser = null
        if (changesRole || hasEmail) {
            currentUser = await findAdminUserById(numericId)
            if (!currentUser) {
                return NextResponse.json({ error: 'User not found' }, { status: 404 })
            }
        }
        if (changesRole && normalizeAdminRole(currentUser?.role) === 'superadmin') {
            return NextResponse.json(
                { error: 'The superadmin role is seeded as a real account and is not assignable here' },
                { status: 400 }
            )
        }

        const fields = {}
        if (Object.prototype.hasOwnProperty.call(profile, 'timezone')) {
            fields.timezone = profile.timezone
        }
        if (changesRole) {
            // The role decides whether a domain applies, so both are written as
            // one pair: a role that does not use a domain clears it.
            const assignment = resolveAdminRoleAssignment(body, currentUser)
            if (assignment.error) {
                return NextResponse.json({ error: assignment.error }, { status: 400 })
            }
            fields.role = assignment.role
            fields.domain = assignment.domain
        }

        let updatedUser = currentUser
        if (Object.keys(fields).length > 0) {
            updatedUser = await withAdminUsersWriteConnection((connection) =>
                updateAdminUser(numericId, fields, { connection })
            )
            if (!updatedUser) {
                return NextResponse.json({ error: 'User not found' }, { status: 404 })
            }
        }

        let emailChange = null
        if (hasEmail) {
            const change = await requestAdminEmailChange({
                admin: updatedUser || currentUser,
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
                    message: `Verification sent to ${change.address}. The current address stays active until the new one is verified.`,
                }
            }
        }

        if (!updatedUser) {
            updatedUser = await findAdminUserById(numericId)
            if (!updatedUser) {
                return NextResponse.json({ error: 'User not found' }, { status: 404 })
            }
        }

        const [user] = await decorateAdminUsersWithEmailStates([updatedUser])
        return NextResponse.json({
            user,
            ...(emailChange ? { emailChange } : {}),
        })
    } catch (error) {
        console.error('Update admin user error:', error)
        return NextResponse.json({ error: error.message }, { status: 500 })
    }
}

export async function DELETE(request, { params }) {
    const guard = await requireSuperAdmin(request)
    if (guard.response) return guard.response

    try {
        const { id } = await params
        const numericId = parseUserId(id)
        if (numericId === null) {
            return NextResponse.json({ error: 'Invalid user ID' }, { status: 400 })
        }

        const current = await findAdminUserById(numericId)
        if (!current) {
            return NextResponse.json({ error: 'User not found' }, { status: 404 })
        }
        if (normalizeAdminRole(current.role) === 'superadmin') {
            return NextResponse.json(
                { error: 'The superadmin account cannot be deleted here' },
                { status: 400 }
            )
        }

        const deleted = await withAdminUsersWriteConnection((connection) =>
            deleteAdminUser(numericId, { connection })
        )
        if (!deleted) {
            return NextResponse.json({ error: 'User not found' }, { status: 404 })
        }
        return NextResponse.json({ success: true })
    } catch (error) {
        console.error('Delete admin user error:', error)
        return NextResponse.json({ error: error.message }, { status: 500 })
    }
}
