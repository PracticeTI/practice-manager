import { NextResponse } from 'next/server'
import { requestPasswordReset } from '@/lib/adminPasswords.js'
import { resolveRequestOrigin } from '@/lib/identityEmails.js'

export async function POST(request) {
    try {
        const body = await request.json().catch(() => ({}))
        const result = await requestPasswordReset({
            email: body?.email,
            origin: resolveRequestOrigin(request),
        })
        if (result.error) {
            const response = NextResponse.json({ error: result.error }, { status: result.status || 400 })
            if (result.retryAfterSeconds) {
                response.headers.set('Retry-After', String(result.retryAfterSeconds))
            }
            return response
        }
    } catch (error) {
        console.error('Forgot password error:', error)
    }

    return NextResponse.json({
        success: true,
        message: 'If that address matches an account, a reset link has been sent.',
    })
}
