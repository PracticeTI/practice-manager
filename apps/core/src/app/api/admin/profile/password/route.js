import { NextResponse } from 'next/server'
import { verifyAdminToken, unauthorizedResponse } from '@/lib/auth.js'
import { findAdminUserForTokenUser } from '@/lib/adminUsers.js'
import { changeAdminPassword } from '@/lib/adminPasswords.js'
import { getAdminIdentityByUsername, issueAdminToken } from '@/lib/adminSessions.js'

export async function POST(request) {
    try {
        const auth = request.headers.get('Authorization')
        if (!auth?.startsWith('Bearer ')) return unauthorizedResponse()

        const user = await verifyAdminToken(auth.replace('Bearer ', ''))
        if (!user) return unauthorizedResponse('Invalid or missing auth token')

        const record = await findAdminUserForTokenUser(user)
        if (!record) {
            return NextResponse.json({ error: 'This session has no stored profile' }, { status: 404 })
        }

        const body = await request.json().catch(() => ({}))
        const result = await changeAdminPassword({
            admin: record,
            currentPassword: body?.currentPassword,
            newPassword: body?.newPassword,
            confirmPassword: body?.confirmPassword,
        })
        if (result.error) {
            return NextResponse.json({ error: result.error }, { status: result.status || 400 })
        }

        const identity = await getAdminIdentityByUsername(record.username)
        const claims = {
            username: record.username,
            role: record.role,
            sv: result.sessionVersion,
        }
        if (identity.sub) claims.sub = identity.sub
        if (record.domain) claims.domain = record.domain
        const token = await issueAdminToken(claims)

        return NextResponse.json({
            success: true,
            token,
            username: record.username,
            message: 'Password updated. Other sessions have been signed out.',
        })
    } catch (error) {
        console.error('Change admin password error:', error)
        return NextResponse.json({ error: error.message }, { status: 500 })
    }
}
